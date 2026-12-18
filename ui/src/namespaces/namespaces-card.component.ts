import { Component, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AlertService, CoreModule, ModalService, Permissions, Status } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';
import { BsModalService } from 'ngx-bootstrap/modal';

import { protocolInfo } from '../generated/config-builder';
import { newLibraryRoute } from '../shared/editor-context';
import { scanProtocol } from '../shared/namespace-match';
import { newLibraryText } from '../shared/namespace-points';
import { type NamespaceEntry, NamespaceService } from '../shared/namespace.service';
import { fileNameFrom } from '../shared/naming';
import { PendingFileService } from '../shared/pending-file.service';
import { canAddEntries } from '../shared/permissions';
import { ScanDialogComponent } from './scan-dialog.component';
import { UploadNamespaceComponent } from './upload-namespace.component';

/**
 * The namespace files: scans of OPC UA address spaces stored in Cumulocity, on the OT connectors
 * page. A gateway's tab has none: Browse server lists and scans there (browse-server-drawer).
 */
@Component({
  selector: 'tdot-namespaces-card',
  imports: [CoreModule],
  template: `
    <div class="card">
      <div class="card-header separator d-flex a-i-center flex-wrap">
        <!-- On a phone the actions wrap below the title rather than squeeze it. -->
        <div class="card-title flex-grow text-nowrap">{{ 'Namespaces' | translate }}</div>
        @if (scanAllowed) {
          <button class="btn btn-link btn-sm" type="button" (click)="scan()">
            <i c8yIcon="search"></i> {{ 'Scan address space' | translate }}
          </button>
        }
        @if (canAdd) {
          <button class="btn btn-link btn-sm" type="button" (click)="upload()">
            <i c8yIcon="upload"></i> {{ 'Upload namespace file' | translate }}
          </button>
        }
      </div>
      @if (!loading() && entries().length === 0) {
        <c8y-ui-empty-state
          [icon]="'sitemap'"
          [title]="'No namespace files.' | translate"
          [subtitle]="emptyText | translate"
          [horizontal]="true"
        ></c8y-ui-empty-state>
      } @else {
        <div class="table-responsive">
          <table class="table large-padding">
            <thead>
              <tr>
                <th>{{ 'Device' | translate }}</th>
                <th>{{ 'Protocol' | translate }}</th>
                <th>{{ 'Server' | translate }}</th>
                <th>{{ 'Gateway' | translate }}</th>
                <th class="text-right">{{ 'Nodes' | translate }}</th>
                <th class="text-right">{{ 'Points' | translate }}</th>
                <th>{{ 'Scanned' | translate }}</th>
                <th class="text-right">{{ 'Actions' | translate }}</th>
              </tr>
            </thead>
            <tbody>
              @for (e of entries(); track e.mo.id) {
                <tr>
                  <td>
                    {{ e.meta?.device ?? e.mo['name'] }}
                    @if (e.meta?.connectorFile) {
                      <span class="text-muted small"> · {{ e.meta?.connectorFile }}.toml</span>
                    }
                  </td>
                  <td>{{ protocolLabel(e.meta?.protocol) }}</td>
                  <td>
                    {{ e.meta?.endpoint }}
                    @if (e.meta?.productName) {
                      <div class="text-muted small">{{ e.meta?.productName }}</div>
                    }
                  </td>
                  <td>{{ e.meta?.gateway }}</td>
                  <td class="text-right">
                    {{ e.meta?.nodes }}
                    @if (e.meta?.truncated) {
                      <span class="tag tag--warning m-l-4" [title]="'The scan did not browse every branch.' | translate">{{ 'truncated' | translate }}</span>
                    }
                  </td>
                  <td class="text-right">{{ e.meta?.points }}</td>
                  <td>{{ (e.meta?.scannedAt ?? e.mo['lastUpdated']) | c8yDate }}</td>
                  <td class="text-right text-nowrap">
                    @if (canAdd) {
                      <button class="btn btn-default btn-xs m-r-4" type="button" [class.btn-pending]="creating() === e.mo.id" [disabled]="!!creating()" (click)="createLibrary(e)">
                        {{ 'Create library' | translate }}
                      </button>
                    }
                    <button class="btn btn-default btn-xs m-r-4" type="button" (click)="download(e)">{{ 'Download' | translate }}</button>
                    <button class="btn btn-danger btn-xs" type="button" (click)="remove(e)">{{ 'Delete' | translate }}</button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class NamespacesCardComponent implements OnInit {
  private readonly namespaces = inject(NamespaceService);
  private readonly router = inject(Router);
  private readonly pending = inject(PendingFileService);
  private readonly bsModal = inject(BsModalService);
  private readonly modal = inject(ModalService);
  private readonly alert = inject(AlertService);
  private readonly permissions = inject(Permissions);

  readonly entries = signal<NamespaceEntry[]>([]);
  readonly loading = signal(true);
  /** The namespace file Create library is reading. */
  readonly creating = signal<string | number | undefined>(undefined);
  readonly canAdd = canAddEntries(roles => this.permissions.hasAnyRole(roles));
  readonly scanAllowed = this.permissions.hasAnyRole(['ROLE_DEVICE_CONTROL_ADMIN']);
  readonly emptyText = gettext('Scan an OPC UA device from a gateway, or upload a file from opcua-scan, then pick nodes to build a point library.');

  /** The protocol's name as the forms show it, e.g. "OPC UA"; files without metadata are OPC UA scans. */
  protocolLabel(protocol: string | undefined): string {
    return protocolInfo(protocol ?? 'opcua').label;
  }

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.entries.set(await this.namespaces.list());
    } catch (e) {
      this.alert.addServerFailure(e);
    } finally {
      this.loading.set(false);
    }
  }

  /**
   * Create library: a new library in the editor, not saved, with the namespace file's protocol and
   * namespace table, named after the scanned device, and Browse server open on the file
   * (design.md of browse-server-drawer, D9). For the scan's gateway, so that Save offers to send
   * it there; Cancel leads back to where it started.
   */
  async createLibrary(entry: NamespaceEntry | string): Promise<void> {
    const id = typeof entry === 'string' ? entry : String(entry.mo.id);
    this.creating.set(id);
    try {
      const listed = typeof entry === 'string' ? (await this.namespaces.list()).find(e => String(e.mo.id) === id) : entry;
      const file = await this.namespaces.read(id);
      const protocol = scanProtocol(listed?.meta);
      const fileName = fileNameFrom(listed?.meta?.device ?? file.server.product_name ?? '') || 'library';
      this.pending.hand({ kind: 'library', fileName, text: newLibraryText([], file.namespaces, { protocol }), browse: id });
      const route = newLibraryRoute(listed?.meta?.gatewayId, true);
      void this.router.navigate(route.commands, { queryParams: route.queryParams });
    } catch (e) {
      this.alert.addServerFailure(e);
    } finally {
      this.creating.set(undefined);
    }
  }

  scan(): void {
    this.bsModal.show(ScanDialogComponent, {
      initialState: {
        onScanned: () => void this.load(),
        openLabel: gettext('Create library'),
        onOpen: this.canAdd ? (id: string) => void this.createLibrary(id) : undefined,
      },
      class: 'modal-lg',
      ignoreBackdropClick: true,
    });
  }

  upload(): void {
    this.bsModal.show(UploadNamespaceComponent, {
      initialState: { onFinished: () => void this.load() },
      ignoreBackdropClick: true,
    });
  }

  async download(entry: NamespaceEntry): Promise<void> {
    try {
      const bytes = await this.namespaces.bytes(String(entry.mo.id));
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/gzip' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(entry.meta?.device ?? 'namespace').replace(/[^A-Za-z0-9._-]/g, '_')}-${String(entry.meta?.scannedAt ?? '').replace(/[:]/g, '')}.json.gz`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      this.alert.addServerFailure(e);
    }
  }

  async remove(entry: NamespaceEntry): Promise<void> {
    const confirmed = await this.modal
      .confirm(
        gettext('Delete namespace file'),
        `The scan of ${entry.meta?.device ?? entry.mo['name']} from ${entry.meta?.scannedAt ?? entry.mo['lastUpdated']} is deleted. Point libraries made from it stay.`,
        Status.DANGER,
        { ok: gettext('Delete'), cancel: gettext('Cancel') }
      )
      .catch(() => false);
    if (!confirmed) {
      return;
    }
    try {
      await this.namespaces.delete(String(entry.mo.id));
      this.alert.success(gettext('Namespace file deleted.'));
      await this.load();
    } catch (e) {
      this.alert.addServerFailure(e);
    }
  }
}
