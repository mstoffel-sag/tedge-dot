import { Component, Injectable, OnInit, computed, inject, input, signal } from '@angular/core';
import type { IManagedObject } from '@c8y/client';
import { CoreModule, Permissions } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';
import { BsModalService } from 'ngx-bootstrap/modal';

import { Latest, LatestLoad, OpenIntents } from '../../shared/choices';
import { errorText } from '../../shared/errors';
import { type NamespaceIndex, indexNamespace } from '../../shared/namespace-file';
import { type ScanChoice, sameEndpoint, scanChoices } from '../../shared/namespace-match';
import { canScan } from '../../shared/namespace-scan';
import { NamespaceService } from '../../shared/namespace.service';
import { canAddEntries } from '../../shared/permissions';
import { ScanDialogComponent } from '../../namespaces/scan-dialog.component';
import { UploadNamespaceComponent } from '../../namespaces/upload-namespace.component';

/**
 * Which namespace file is open where nodes are picked (design.md of browse-server-drawer, D3): the
 * list of the protocol's files, the device's server first, newest first, the open file and its
 * index, and their errors. Each drawer provides its own, so that a part shown again, such as Add
 * device's Browse server after Library, finds it as it was. Late answers are dropped.
 */
@Injectable()
export class ScanChoiceState {
  private readonly files = inject(NamespaceService);
  private readonly loads = new Latest();
  private readonly lists = new Latest();
  private readonly openings = new LatestLoad();
  private readonly intents = new OpenIntents();
  /** What the list was read for: it is read again only for other servers. */
  private listedFor?: string;
  /** The IDs of every stored file at the last read: a file a newer scan replaced is not one of them. */
  private stored: ReadonlySet<string> = new Set();

  readonly protocol = signal('opcua');
  /** The servers whose files come first, in this order. */
  readonly endpoints = signal<readonly string[]>([]);
  /** On a gateway's tab: a scan another gateway made is not one of these servers. */
  readonly gatewayId = signal<string | undefined>(undefined);

  readonly loading = signal(false);
  /** Why there is no list. */
  readonly listError = signal<string | undefined>(undefined);
  /** Why the open file can't be read; another one can still be chosen. */
  readonly fileError = signal<string | undefined>(undefined);
  readonly choices = signal<ScanChoice[]>([]);
  readonly fileId = signal<string | undefined>(undefined);
  readonly index = signal<NamespaceIndex | undefined>(undefined);
  readonly openChoice = computed(() => this.choices().find(c => c.id === this.fileId()));

  /** For these servers, and on the tab of this gateway; a list read for others is read again. */
  configure(protocol: string, endpoints: readonly string[], gatewayId?: string): void {
    this.protocol.set(protocol);
    this.endpoints.set(endpoints);
    this.gatewayId.set(gatewayId);
  }

  /** Reads the list, once for the servers it is configured for, and opens `id` or the first file. */
  async load(id?: string): Promise<void> {
    const key = `${this.protocol()}|${this.endpoints().join(' ')}|${this.gatewayId() ?? ''}`;
    if (this.listedFor === key && id === undefined) {
      return;
    }
    this.listedFor = key;
    // Another load, such as for the endpoint typed next, takes over the list's state.
    const latest = this.loads.next();
    const counts = this.intents.next();
    this.loading.set(true);
    this.listError.set(undefined);
    try {
      if ((await this.list()) && latest() && counts()) {
        await this.open(id ?? this.choices()[0]?.id);
      }
    } catch (e) {
      if (latest()) {
        this.listedFor = undefined; // the next try reads it again
        this.listError.set(errorText(e));
      }
    } finally {
      if (latest()) {
        this.loading.set(false);
      }
    }
  }

  /** Reads the list; the open file stays in it, also when a newer scan replaced it. Resolves with whether this answer is the latest. */
  private async list(): Promise<boolean> {
    const latest = this.lists.next();
    // Every file, not only the gateway's scans: an uploaded one names no gateway.
    const entries = await this.files.list();
    if (!latest()) {
      return false;
    }
    const stored = entries.map(e => ({ id: String(e.mo.id), meta: e.meta, lastUpdated: e.mo['lastUpdated'] }));
    this.stored = new Set(stored.map(s => s.id));
    const choices = scanChoices(stored, this.protocol(), this.endpoints(), this.gatewayId());
    const open = this.openChoice();
    this.choices.set(open && !choices.some(c => c.id === open.id) ? [open, ...choices] : choices);
    return true;
  }

  /**
   * Opens a file in place of the last one. Of the same server, the ticks of nodes it still has stay.
   * The same file asked for again while it opens, such as a new scan the dialog offers while it opens
   * by itself, joins that opening, which knows what the file was opened for.
   */
  async open(id: string | undefined): Promise<void> {
    if (!id || (id === this.fileId() && this.index())) {
      if (id) {
        this.intents.done(id);
      }
      return;
    }
    return this.openings.start(id, latest => this.readFile(id, latest));
  }

  private async readFile(id: string, latest: () => boolean): Promise<void> {
    const before = this.index();
    // The file left stays listed only while it is stored: one a newer scan replaced is deleted, and
    // opening it again would fail.
    this.choices.update(choices => choices.filter(c => c.id === id || this.stored.has(c.id)));
    this.fileId.set(id);
    this.index.set(undefined);
    this.fileError.set(undefined);
    try {
      const index = indexNamespace(await this.files.read(id));
      if (latest()) {
        const same = !!before && sameEndpoint(before.file.server.endpoint, index.file.server.endpoint) && this.intents.isRescan(id);
        this.opened(index, same ? before : undefined);
        this.index.set(index);
      }
    } catch (e) {
      if (latest()) {
        this.opened(undefined, undefined);
        this.fileError.set(errorText(e));
      }
    } finally {
      this.intents.done(id);
    }
  }

  /** A file picked from the list: it wins over every file still waiting for the list to open. */
  choose(id: string): Promise<void> {
    this.intents.pick();
    return this.open(id);
  }

  /**
   * A scan made a new file: it opens when the user still watched the dialog or no file is open or
   * opening; else it is only listed, and the open file, or the one opening, stays.
   */
  async scanned(id: string, watching: boolean): Promise<void> {
    // Watched, the file opens as a new scan, also when the dialog's button asks for it meanwhile.
    const counts = watching ? this.intents.scanned(id) : this.intents.unchanged();
    if (!(await this.list().catch(() => false)) || !counts()) {
      return;
    }
    if (watching || !this.occupied()) {
      await this.open(id);
    }
  }

  /** Whether a file is open, or opening: one that failed to open leaves room for another. */
  private occupied(): boolean {
    return !!this.index() || (!!this.fileId() && !this.fileError());
  }

  /** An uploaded file, or one the scan dialog offers instead: listed and opened. */
  async show(id: string): Promise<void> {
    const counts = this.intents.next();
    if ((await this.list().catch(() => false)) && counts()) {
      await this.open(id);
    }
  }

  /** A file opened, with the one before when it is a new scan of that file's server: what was ticked there stays. */
  protected opened(_index: NamespaceIndex | undefined, _before: NamespaceIndex | undefined): void {}
}

/**
 * The choice of the namespace file where nodes are picked, in Browse, Browse server and Add device:
 * the list with each file's device, endpoint and local date, what is missing, and Upload. On a
 * gateway's tab, Scan the device, or Scan again beside the open file; or why there is no scan.
 * The state is the host's `ScanChoiceState`.
 */
@Component({
  selector: 'tdot-scan-choice',
  imports: [CoreModule],
  host: { class: 'd-block' },
  template: `
    @if (state.loading()) {
      <c8y-loading />
    } @else if (state.listError(); as e) {
      <div class="alert alert-danger" role="alert">{{ e }}</div>
    } @else {
      <div class="d-flex flex-wrap a-i-end gap-8 m-b-8">
        @if (state.choices().length) {
          <div class="form-group m-b-0 flex-grow" style="min-width: 240px; max-width: 720px">
            <label [for]="selectId">{{ 'Namespace file' | translate }}</label>
            <div class="c8y-select-wrapper">
              <select class="form-control" [id]="selectId" (change)="state.choose($any($event.target).value)">
                @for (c of state.choices(); track c.id) {
                  <option [value]="c.id" [selected]="c.id === state.fileId()">{{ c.name }} · {{ c.endpoint }}{{ c.scannedAt ? ' · ' : '' }}{{ c.scannedAt | c8yDate }}</option>
                }
              </select>
            </div>
          </div>
        }
        @if (scanOffered()) {
          @if (!gatewayScans()) {
            <span class="text-muted p-b-4">{{ "This gateway can't scan." | translate }}</span>
          } @else if (!installed()) {
            <span class="text-warning-dark p-b-4">{{ 'Install' | translate }} {{ device() }} {{ 'first.' | translate }}</span>
          } @else {
            <button type="button" class="btn btn-default" (click)="scan()"><i c8yIcon="search"></i> {{ (ofServer() ? 'Scan again' : 'Scan the device') | translate }}</button>
          }
        }
        @if (canAdd) {
          <button type="button" class="btn btn-default" (click)="upload()"><i c8yIcon="upload"></i> {{ 'Upload' | translate }}</button>
        }
      </div>
      @if (missing(); as m) {
        <p class="m-b-8">
          <span class="text-warning-dark">{{ m | translate }}</span>
          <ng-content />
        </p>
      }
      @if (state.fileError(); as e) {
        <div class="alert alert-danger" role="alert">{{ e }}</div>
      }
    }
  `,
})
export class ScanChoiceComponent implements OnInit {
  private readonly bsModal = inject(BsModalService);
  private readonly permissions = inject(Permissions);
  readonly state = inject(ScanChoiceState);

  /** On a gateway's tab: the gateway, which can scan its devices. Without it, no scan is offered. */
  readonly gateway = input<IManagedObject>();
  /** The open device, or the only one that uses the open library. */
  readonly device = input<string>();
  /** Whether the gateway's file has `device`: a scan reads its connection from there. */
  readonly installed = input(true);
  readonly ofLibrary = input(false);
  /** The scan dialog's button after a scan, which leads to the new file's nodes here. */
  readonly openLabel = input<string>(gettext('Browse server'));

  readonly selectId = `tdot-scan-choice-${nextChoiceId++}`;
  readonly canAdd = canAddEntries(roles => this.permissions.hasAnyRole(roles));
  /** A scan needs a gateway, and the role to send it operations. */
  readonly scanOffered = computed(() => !!this.gateway() && this.permissions.hasAnyRole(['ROLE_DEVICE_CONTROL_ADMIN']));
  readonly gatewayScans = computed(() => !!this.gateway() && canScan(this.gateway()!));
  /** Whether the open file is of the device's server: then a scan is Scan again. */
  readonly ofServer = computed(() => !!this.state.openChoice()?.matches);
  readonly missing = computed(() => {
    const choices = this.state.choices();
    if (!choices.length) {
      return gettext('No namespace file yet.');
    }
    if (!this.state.endpoints().length || choices[0].matches) {
      return undefined;
    }
    return this.ofLibrary() ? gettext('No namespace file of a device that uses this library.') : gettext('No namespace file of this endpoint.');
  });
  /**
   * The device the dialog starts with: the open file's, when this gateway made it of the open device's server (in a
   * library, of a device that uses it), else the open device. Another server's file doesn't choose: Scan the device scans this one.
   */
  readonly scanDevice = computed(() => {
    const open = this.state.openChoice();
    const gatewayId = this.gateway()?.id;
    return open?.matches && open.device && gatewayId !== undefined && open.gatewayId === String(gatewayId) ? open.device : this.device();
  });

  ngOnInit(): void {
    void this.state.load();
  }

  scan(): void {
    this.bsModal.show(ScanDialogComponent, {
      initialState: {
        gateway: this.gateway(),
        preferredDevice: this.scanDevice(),
        chooseDevice: true,
        openLabel: this.openLabel(),
        onScanned: (id: string, watching: boolean) => void this.state.scanned(id, watching),
        onOpen: (id: string) => void this.state.show(id),
      },
      class: 'modal-lg',
      ignoreBackdropClick: true,
    });
  }

  upload(): void {
    this.bsModal.show(UploadNamespaceComponent, { initialState: { onStored: (id: string) => void this.state.show(id) }, ignoreBackdropClick: true });
  }
}

let nextChoiceId = 0;
