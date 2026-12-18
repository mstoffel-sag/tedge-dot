import { Component, computed, inject, signal } from '@angular/core';
import { EventBinaryService, IIdentified, IManagedObject, OperationService } from '@c8y/client';
import { AlertService, CoreModule } from '@c8y/ngx-components';
import { RepositoryService, SharedRepositoryModule } from '@c8y/ngx-components/repository/shared';
import { BsModalRef, BsModalService } from 'ngx-bootstrap/modal';

import { PROTOCOL_IDS, emitToml, newConfig, protocolInfo, type ProtocolId } from '../generated/config-builder';
import { Latest, stillListed } from '../shared/choices';
import { ConnectorOperationsService, RegistrationCancelled } from '../shared/connector-operations.service';
import { alertFailure } from '../shared/errors';
import { newLibrary } from '../shared/form-model';
import { type FileKind, type ManagedFile, fileOfType, managedFile } from '../shared/naming';
import type { EntryScope } from '../shared/queries';
import { followFileName, serviceNameOf } from '../shared/service-name';
import { emitLibraryToml } from '../shared/toml-write';
import { nameAfterUpload } from '../shared/upload-name';
import { ConfirmInstallComponent } from './confirm-install.component';
import { EntryListComponent } from './entry-list.component';

type Start = 'example' | 'entry' | 'upload' | 'copy' | 'gateway';

/** Where a new file's content came from, when it is a repository entry. */
export interface EntrySource {
  entryId: string;
  name: string;
}

/**
 * Add file on a gateway's OT connectors tab: the kind, the name, the protocol, and what to start
 * from. Create adds the file as an unsent change; nothing changes on the gateway until Install.
 * *File already on the gateway* declares the file and reads it instead.
 *
 * With `fixed`, it gives content to a managed file that is missing on the gateway.
 */
@Component({
  selector: 'tdot-add-file',
  imports: [CoreModule, SharedRepositoryModule, EntryListComponent],
  providers: [ConnectorOperationsService],
  template: `
    <div class="modal-header dialog-header">
      <i c8yIcon="plus-circle"></i>
      <h4 class="modal-title">{{ fixed ? fixed.name + '.toml' : ('Add file' | translate) }}</h4>
    </div>
    <div class="modal-inner-scroll">
      <div class="modal-body">
        @if (!fixed) {
          <c8y-form-group>
            <label>{{ 'Kind' | translate }}</label>
            <div class="d-flex gap-16">
              <label class="c8y-radio">
                <input type="radio" name="kind" [checked]="kind() === 'connector'" (change)="setKind('connector')" />
                <span></span><span>{{ 'Connector file' | translate }}</span>
              </label>
              <label class="c8y-radio">
                <input type="radio" name="kind" [checked]="kind() === 'library'" (change)="setKind('library')" />
                <span></span><span>{{ 'Point library' | translate }}</span>
              </label>
            </div>
          </c8y-form-group>
          <div class="row">
            <div class="col-sm-7">
              <c8y-form-group [status]="nameError() ? 'error' : ''">
                <label for="tdot-add-name">{{ 'Name' | translate }}</label>
                <div class="input-group">
                  <input id="tdot-add-name" class="form-control" [ngModel]="name()" (ngModelChange)="name.set($event)" [placeholder]="('e.g.' | translate) + ' ' + nameExample()" />
                  <span class="input-group-addon">.toml</span>
                </div>
                <c8y-messages [helpMessage]="nameError() ? '' : (file()?.path ?? '')">
                  @if (nameError(); as e) {
                    <c8y-message>{{ e }}</c8y-message>
                  }
                </c8y-messages>
              </c8y-form-group>
            </div>
            <div class="col-sm-5">
              <ng-container [ngTemplateOutlet]="protocolField" />
            </div>
          </div>
        } @else if (fixed.kind === 'connector') {
          <ng-container [ngTemplateOutlet]="protocolField" />
        }
        <ng-template #protocolField>
          <c8y-form-group>
            <label for="tdot-add-protocol">{{ 'Protocol' | translate }}</label>
            <div class="c8y-select-wrapper">
              <select id="tdot-add-protocol" class="form-control" [ngModel]="protocol()" (ngModelChange)="setProtocol($event)">
                @for (p of protocols; track p) {
                  <option [ngValue]="p">{{ protocolLabel(p) }}</option>
                }
              </select>
            </div>
          </c8y-form-group>
        </ng-template>

        <c8y-form-group>
          <label>{{ 'Start from' | translate }}</label>
          @for (s of starts(); track s.id) {
            <div class="m-b-8">
              <label class="c8y-radio">
                <input type="radio" name="start" [checked]="start() === s.id" (change)="chooseStart(s.id)" />
                <span></span>
                <span>
                  {{ s.label | translate }}
                  @if (s.text; as text) {
                    <span class="d-block text-muted small">{{ text | translate }}</span>
                  }
                </span>
              </label>
              @if (start() === s.id) {
                <div class="p-l-24 p-t-4">
                  @switch (s.id) {
                    @case ('entry') {
                      <tdot-entry-list [scope]="entryScope()" [selectedId]="entry()?.id" maxHeight="200px" (picked)="entry.set($event)" (listed)="onEntriesListed($event)" />
                    }
                    @case ('upload') {
                      <input type="file" accept=".toml,text/plain" class="form-control" [attr.aria-label]="'File' | translate" (change)="onUpload($any($event.target))" />
                    }
                    @case ('copy') {
                      <div class="d-flex gap-8">
                        <input class="form-control" style="flex: 1 1 0" [ngModel]="gatewayTerm()" (ngModelChange)="findGateways($event)" [placeholder]="'Gateway name' | translate" [attr.aria-label]="'Gateway name' | translate" />
                        <div class="c8y-select-wrapper" style="flex: 1 1 0">
                          <select class="form-control" [ngModel]="otherGatewayId()" (ngModelChange)="pickGateway($event)" [attr.aria-label]="'Gateway' | translate">
                            @for (g of gateways(); track g.id) {
                              <option [ngValue]="g.id">{{ g['name'] }}</option>
                            }
                          </select>
                        </div>
                      </div>
                      <div class="c8y-select-wrapper m-t-8">
                        <select class="form-control" [ngModel]="copyType()" (ngModelChange)="copyType.set($event)" [attr.aria-label]="'File' | translate">
                          @for (t of copyTypes(); track t.type) {
                            <option [ngValue]="t.type">{{ t.name }}.toml</option>
                          } @empty {
                            <option [ngValue]="undefined" disabled>{{ (copyLoading() ? 'Loading' : 'No file read') | translate }}</option>
                          }
                        </select>
                      </div>
                    }
                  }
                </div>
              }
            </div>
          }
        </c8y-form-group>

        @if (file(); as f) {
          @if (!fixed) {
            <div class="alert alert-info m-b-0" role="status">
              @if (start() === 'gateway') {
                {{ 'Declares' | translate }} {{ f.type }} {{ 'and reads the file.' | translate }}
              } @else {
                {{ f.type }} {{ 'is new on this gateway. Install declares it first.' | translate }}
              }
            </div>
          }
        }
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-default" type="button" (click)="ref.hide()">{{ 'Cancel' | translate }}</button>
      <button class="btn btn-primary" type="button" [class.btn-pending]="busy()" [disabled]="!canCreate() || busy()" (click)="create()">
        {{ (start() === 'gateway' ? 'Declare' : 'Create') | translate }}
      </button>
    </div>
  `,
})
export class AddFileComponent {
  readonly ref = inject(BsModalRef);
  private readonly bsModal = inject(BsModalService);
  private readonly ops = inject(ConnectorOperationsService);
  private readonly operations = inject(OperationService);
  private readonly repository = inject(RepositoryService);
  private readonly eventBinaries = inject(EventBinaryService);
  private readonly alert = inject(AlertService);

  /** The gateway. */
  device = { id: '' } as IManagedObject;
  /** The types the gateway manages, and new files not installed yet. */
  existing: string[] = [];
  /** A managed file missing on the gateway, to give content to. */
  fixed?: ManagedFile;
  /** A file to add, with its content. */
  onCreated: (text: string, source?: EntrySource, file?: ManagedFile, uploaded?: string) => void = () => undefined;
  /** A file declared as one that is already on the gateway, with the snapshot request for it. */
  onDeclared: (file: ManagedFile, operationId: string) => void = () => undefined;

  readonly protocols = PROTOCOL_IDS;
  readonly kind = signal<FileKind>('connector');
  readonly name = signal('');
  readonly protocol = signal<ProtocolId>('opcua');
  readonly start = signal<Start>('example');
  readonly busy = signal(false);
  readonly entry = signal<IManagedObject | undefined>(undefined);
  readonly uploaded = signal<string | undefined>(undefined);
  /** The name of the uploaded file, which the pane shows as where the content came from. */
  private uploadedName?: string;
  readonly gatewayTerm = signal('');
  readonly gateways = signal<IManagedObject[]>([]);
  readonly otherGatewayId = signal<string | undefined>(undefined);
  readonly copyTypes = signal<{ type: string; name: string; eventId: string }[]>([]);
  readonly copyType = signal<string | undefined>(undefined);
  readonly copyLoading = signal(false);
  /** The name the upload set, which goes with it. */
  private nameFromUpload?: string;
  private readonly uploads = new Latest();
  private readonly searches = new Latest();
  private readonly copyLoads = new Latest();

  readonly file = computed<ManagedFile | undefined>(() => this.fixed ?? managedFile(this.kind(), this.name(), this.protocol()));
  /** The entries *Repository entry* offers: of the kind (a library's of its protocol), for the gateway's device type or none. */
  readonly entryScope = computed<EntryScope>(
    () => {
      const kind = this.fixed?.kind ?? this.kind();
      const type = this.device['type'];
      const deviceType = typeof type === 'string' ? type : undefined;
      return kind === 'library' ? { kind, protocol: this.fixed?.protocol ?? this.protocol(), deviceType } : { kind, deviceType };
    },
    // A connector's protocol change gives the same scope; the list need not load again.
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) }
  );
  readonly nameError = computed(() => {
    if (this.fixed || !this.name().trim()) {
      return undefined;
    }
    const file = this.file();
    if (!file) {
      return 'Letters, digits, ".", "_" and "-", starting with a letter or digit.';
    }
    return this.existing.includes(file.type) ? `Already managed: ${file.name}.toml` : undefined;
  });
  /**
   * A connector file is named after where its devices are, a library after the device type it
   * describes. A file already on the gateway has a name somebody else gave it.
   */
  readonly nameExample = computed(() => {
    const library = this.kind() === 'library';
    return this.start() === 'gateway' ? (library ? 'opcua-demo-pump' : 'modbus') : library ? 'hydraulic-press' : 'line2-press';
  });
  readonly starts = computed(() => {
    const kindOf = this.fixed?.kind ?? this.kind();
    const protocol = this.fixed?.protocol ?? this.protocol();
    const all: { id: Start; label: string; text?: string }[] = [
      { id: 'example', label: `${this.protocolLabel(kindOf === 'library' ? protocol : this.protocol())} example` },
      { id: 'entry', label: 'Repository entry' },
      { id: 'upload', label: 'Upload a file' },
      { id: 'copy', label: 'Copy from another gateway' },
      { id: 'gateway', label: 'File already on the gateway', text: 'Declares the file. Its content stays as it is.' },
    ];
    return this.fixed ? all.filter(s => s.id !== 'gateway') : all;
  });
  readonly canCreate = computed(() => {
    if (!this.file() || this.nameError()) {
      return false;
    }
    switch (this.start()) {
      case 'entry':
        return !!this.entry();
      case 'upload':
        return this.uploaded() !== undefined;
      case 'copy':
        return this.copyTypes().some(t => t.type === this.copyType());
      default:
        return true;
    }
  });

  constructor() {
    queueMicrotask(() => {
      if (this.fixed) {
        this.kind.set(this.fixed.kind);
        if (this.fixed.protocol && (PROTOCOL_IDS as readonly string[]).includes(this.fixed.protocol)) {
          this.protocol.set(this.fixed.protocol as ProtocolId);
        }
      }
    });
  }

  setKind(kind: FileKind): void {
    this.kind.set(kind);
    this.entry.set(undefined);
    void this.loadCopyTypes();
  }

  /** The protocol's name, such as OPC UA, or its id when it has none. */
  protocolLabel(protocol: string | undefined): string {
    return (protocol && protocolInfo(protocol)?.label) || protocol || '';
  }

  setProtocol(protocol: ProtocolId): void {
    this.protocol.set(protocol);
    if (this.kind() === 'library') {
      this.entry.set(undefined);
      void this.loadCopyTypes();
    }
  }

  /** The picked file in place of the last one, or none when the field was emptied. */
  async onUpload(input: HTMLInputElement): Promise<void> {
    const picked = input.files?.[0];
    const latest = this.uploads.next();
    this.setUpload(picked?.name, undefined);
    try {
      const text = await picked?.text();
      if (latest()) {
        this.uploaded.set(text);
      }
    } catch (e) {
      if (latest()) {
        this.alert.addServerFailure(e);
      }
    }
  }

  private setUpload(fileName: string | undefined, text: string | undefined): void {
    this.uploadedName = fileName;
    const { name, fromUpload } = nameAfterUpload({ name: this.name(), fromUpload: this.nameFromUpload }, fileName);
    this.name.set(name);
    this.nameFromUpload = fromUpload;
    this.uploaded.set(text);
  }

  /** The entry picked, while the search still lists it. */
  onEntriesListed(entries: IIdentified[]): void {
    this.entry.update(entry => stillListed(entry, entries as { id: unknown }[]));
  }

  chooseStart(start: Start): void {
    // The file field and the entries' search start empty when the user comes back to them.
    this.uploads.next();
    this.setUpload(undefined, undefined);
    this.entry.set(undefined);
    this.start.set(start);
    if (start === 'copy' && !this.gateways().length) {
      void this.findGateways(this.gatewayTerm());
    }
  }

  /** Gateways whose name contains the term; an empty term lists the first ones. */
  async findGateways(term: string): Promise<void> {
    this.gatewayTerm.set(term);
    const latest = this.searches.next();
    if (term.trim().length === 1) {
      return;
    }
    try {
      const found = (await this.ops.findGateways(term.trim())).filter(g => String(g.id) !== String(this.device.id));
      if (!latest()) {
        return;
      }
      this.gateways.set(found);
      if (!found.some(g => String(g.id) === this.otherGatewayId())) {
        await this.pickGateway(found.length ? String(found[0].id) : undefined);
      }
    } catch (e) {
      if (latest()) {
        this.gateways.set([]);
        void this.pickGateway(undefined);
        this.alert.addServerFailure(e);
      }
    }
  }

  async pickGateway(id: string | undefined): Promise<void> {
    this.otherGatewayId.set(id);
    await this.loadCopyTypes();
  }

  async create(): Promise<void> {
    const file = this.file();
    if (!file) {
      return;
    }
    this.busy.set(true);
    try {
      if (this.start() === 'gateway') {
        await this.declareOnGateway(file);
        return;
      }
      const content = await this.content(file);
      if (content === undefined) {
        return;
      }
      this.onCreated(content.text, content.source, file, content.uploaded);
      this.ref.hide();
    } catch (e) {
      alertFailure(this.alert, e);
    } finally {
      this.busy.set(false);
    }
  }

  /** The new file's text, and the entry it came from; a copy's service name follows the new name. */
  private async content(file: ManagedFile): Promise<{ text: string; source?: EntrySource; uploaded?: string } | undefined> {
    const follow = (text: string, from?: string) =>
      file.kind === 'connector' ? (followFileName(text, file.name, from ? serviceNameOf(from) : undefined)?.text ?? text) : text;
    switch (this.start()) {
      case 'example': {
        const protocol = (file.protocol ?? this.protocol()) as ProtocolId;
        return { text: file.kind === 'library' ? emitLibraryToml(newLibrary(protocol)) : follow(emitToml(newConfig(protocol))) };
      }
      case 'entry': {
        const entry = this.entry();
        if (!entry) return undefined;
        const text = await this.ops.entryText(entry);
        return { text: follow(text, fileOfType(entry['configurationType'])?.name), source: { entryId: String(entry.id), name: String(entry['name'] ?? '') } };
      }
      case 'upload':
        return this.uploaded() === undefined ? undefined : { text: this.uploaded()!, uploaded: this.uploadedName };
      case 'copy': {
        const picked = this.copyTypes().find(t => t.type === this.copyType());
        if (!picked) return undefined;
        const response = await this.eventBinaries.download(picked.eventId);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return { text: follow(await response.text(), picked.name) };
      }
      default:
        return undefined;
    }
  }

  /** Declares a file that is already on the gateway, and asks for a snapshot of it. */
  private async declareOnGateway(file: ManagedFile): Promise<void> {
    const confirm = (block: string) =>
      new Promise<boolean>(resolve => {
        const ref = this.bsModal.show(ConfirmInstallComponent, {
          initialState: { action: 'Declare', fileName: `${file.name}.toml`, question: { block, warnings: [], measurementChanges: [] }, answer: resolve },
          class: 'modal-lg',
          ignoreBackdropClick: true,
        });
        ref.onHidden?.subscribe(() => resolve(false));
      });
    try {
      this.device = await this.ops.register(this.device, [file], confirm, () => undefined);
    } catch (e) {
      if (e instanceof RegistrationCancelled) return;
      throw e;
    }
    const { data } = await this.operations.create(this.repository.getUploadConfigurationFileOperation(this.device, file.type));
    this.onDeclared(file, String(data.id));
    this.ref.hide();
  }

  /**
   * The other gateway's files of the kind that have a snapshot. Nothing is requested from it. Until
   * they are there, none is chosen: Create would copy the last gateway's.
   */
  private async loadCopyTypes(): Promise<void> {
    const latest = this.copyLoads.next();
    const id = this.otherGatewayId();
    const gateway = this.gateways().find(g => String(g.id) === id);
    this.copyTypes.set([]);
    this.copyType.set(undefined);
    this.copyLoading.set(!!gateway);
    if (!gateway) {
      return;
    }
    const kind = this.fixed?.kind ?? this.kind();
    const protocol = this.fixed?.protocol ?? this.protocol();
    const types: unknown = gateway['c8y_SupportedConfigurations'];
    const files = (Array.isArray(types) ? types : [])
      .map(t => fileOfType(String(t)))
      .filter((f): f is ManagedFile => !!f && f.kind === kind && (kind !== 'library' || f.protocol === protocol));
    const withSnapshot = await Promise.all(
      files.map(async f => {
        const event = await this.repository.getLatestConfigurationEvent(gateway.id, f.type).catch(() => undefined);
        return event ? { type: f.type, name: f.name, eventId: String(event.id) } : undefined;
      })
    );
    const found = withSnapshot.filter((t): t is { type: string; name: string; eventId: string } => !!t);
    if (latest()) {
      this.copyTypes.set(found);
      this.copyType.set(found[0]?.type);
      this.copyLoading.set(false);
    }
  }
}
