import { Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NgModel } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { BsModalService } from 'ngx-bootstrap/modal';
import { combineLatest, take } from 'rxjs';
import { IManagedObject, InventoryService } from '@c8y/client';
import { AlertService, CoreModule, Permissions } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';
import { RepositoryService, RepositoryType, SharedRepositoryModule } from '@c8y/ngx-components/repository/shared';

import { PROTOCOL_IDS, emitToml, newConfig, type ProtocolId } from '../generated/config-builder';
import { Latest } from '../shared/choices';
import { ConnectorOperationsService } from '../shared/connector-operations.service';
import { type EditorContext, type Route, cancelRoute, gatewayTabRoute, readEditorContext } from '../shared/editor-context';
import { type FileCheckOptions, type FileChecks, checkFile } from '../shared/file-checks';
import { newLibrary } from '../shared/form-model';
import type { LibraryCatalog } from '../shared/libraries';
import {
  type FileKind,
  fileOfType,
  isValidConnectorName,
  isValidName,
  isValidProtocol,
  libraryPathOf,
  libraryTypeOf,
  normalizeName,
  pathOf,
  typeOf,
} from '../shared/naming';
import { PendingFileService } from '../shared/pending-file.service';
import { followFileName, serviceNameOf } from '../shared/service-name';
import { emitLibraryToml } from '../shared/toml-write';
import { isValid } from '../shared/validation';
import { canAddEntries } from '../shared/permissions';
import { FileEditorComponent, type FormEdit } from './file-editor.component';
import { SendToGatewayComponent } from './send-to-gateway.component';
import { ValidIfDirective } from './valid-if.directive';

/**
 * Adds or edits one connector file or point library in the configuration repository. A connector
 * file may only reference point libraries that exist; a library's protocol and name are fixed
 * once it is saved, because its type and its path on gateways name them.
 *
 * Opened from a gateway's OT connectors tab (see editor-context.ts), it offers to send the saved
 * entry to that gateway and returns to the tab; for a type the gateway already lists, the new
 * file's name, and a library's protocol, are fixed.
 *
 * A new connector file's service name follows its file name until the user sets another one, and
 * any connector file that uses a packaged example file's service name gets a warning (see
 * service-name.ts).
 */
@Component({
  selector: 'tdot-connector-editor',
  imports: [CoreModule, SharedRepositoryModule, FileEditorComponent, ValidIfDirective],
  providers: [ConnectorOperationsService],
  template: `
    <!-- c8y-title sets the browser tab title only when it is created: a new one per heading
         keeps the tab title right when the router reuses this editor for another file. -->
    @for (h of [heading()]; track h) {
      <c8y-title>{{ h | translate }}</c8y-title>
    }

    <div class="card card--fullpage">
      <div class="card-header separator">
        <div class="card-title">
          {{ isNew() ? ((isLibrary() ? 'New point library' : 'New connector file') | translate) : entry()?.['name'] }}
        </div>
      </div>
      <div class="inner-scroll">
        <div class="card-block">
          @if (copyNote(); as note) {
            <div class="alert alert-info" role="status">{{ note }}</div>
          }
          @if (gatewayNote(); as note) {
            <div class="alert alert-info" role="status">{{ note }}</div>
          }
          <div class="row">
            <div class="col-md-3">
              <c8y-form-group>
                <label for="tdot-name">{{ 'Name' | translate }}</label>
                <input
                  id="tdot-name"
                  name="name"
                  class="form-control"
                  required
                  [placeholder]="('e.g.' | translate) + ' Line 3 pumps'"
                  #nameModel="ngModel"
                  [(ngModel)]="name"
                  [tdotValidIf]="nameCheck"
                  (blur)="nameTouched.set(true)"
                />
                <!-- The messages are our own: c8y-messages fills in its own ones after a delay that,
                     without zone.js, is not drawn until something else changes. -->
                <c8y-messages [defaults]="noDefaultMessages">
                  @if (nameError()) {
                    <c8y-message>{{ nameRule | translate }}</c8y-message>
                  }
                </c8y-messages>
              </c8y-form-group>
            </div>
            <div class="col-md-3">
              <c8y-form-group>
                <label for="tdot-file">{{ (isLibrary() ? 'Library name' : 'File name') | translate }}</label>
                <div class="input-group">
                  <input
                    id="tdot-file"
                    name="fileName"
                    class="form-control"
                    required
                    aria-describedby="tdot-file-msg"
                    [placeholder]="('e.g.' | translate) + (isLibrary() ? ' acme-meter' : ' opcua-pump')"
                    #fileModel="ngModel"
                    [(ngModel)]="fileName"
                    [tdotValidIf]="fileNameCheck()"
                    [disabled]="!isNew() || !!fixedFile()"
                    (blur)="fileTouched.set(true)"
                  />
                  <span class="input-group-addon">.toml</span>
                </div>
                <c8y-messages id="tdot-file-msg" [defaults]="noDefaultMessages" [helpMessage]="fileError() ? '' : gatewayPath()">
                  @if (fileError()) {
                    <c8y-message>{{ fileNameRule() | translate }}</c8y-message>
                  }
                </c8y-messages>
              </c8y-form-group>
            </div>
            <div class="col-md-3">
              <c8y-form-group>
                <label for="tdot-device-type">{{ 'Device type' | translate }}</label>
                <input id="tdot-device-type" name="deviceType" class="form-control" [(ngModel)]="deviceType" [placeholder]="('e.g.' | translate) + ' thin-edge.io'" />
                <c8y-messages [helpMessage]="'Empty: offered to every device type' | translate"></c8y-messages>
              </c8y-form-group>
            </div>
            @if (isNew()) {
              <div class="col-md-3">
                <c8y-form-group>
                  <label for="tdot-start">{{ 'Start from' | translate }}</label>
                  <div class="c8y-select-wrapper">
                    <select id="tdot-start" name="startFrom" class="form-control" [(ngModel)]="startFrom" (ngModelChange)="useTemplate($event)" [disabled]="isLibrary() && !!fixedFile()">
                      @for (p of protocols; track p) {
                        <option [ngValue]="p">{{ p }}</option>
                      }
                    </select>
                  </div>
                  <c8y-messages [helpMessage]="'Replaces the content with a template' | translate"></c8y-messages>
                </c8y-form-group>
              </div>
            }
            <div class="col-md-12">
              <c8y-form-group>
                <label for="tdot-description">{{ 'Description' | translate }}</label>
                <input id="tdot-description" name="description" class="form-control" [(ngModel)]="description" />
                <c8y-messages></c8y-messages>
              </c8y-form-group>
            </div>
          </div>

          <div class="btn-group btn-group-sm m-b-16" role="group" [attr.aria-label]="'View' | translate">
            <button type="button" class="btn btn-default" [class.active]="view() === 'form'" [attr.aria-pressed]="view() === 'form'" (click)="showForm()">
              {{ 'Form' | translate }}
            </button>
            <button type="button" class="btn btn-default" [class.active]="view() === 'toml'" [attr.aria-pressed]="view() === 'toml'" (click)="showToml()">
              TOML
            </button>
          </div>

          <tdot-file-editor
            [kind]="kind()"
            [file]="shownFile()"
            [(text)]="content"
            [checks]="result()"
            [catalog]="catalog()"
            [protocolFixed]="!isNew() || !!fixedFile()"
            [fileName]="fileName()"
            [(view)]="view"
            [checkOptions]="checkOptions()"
            [canAddEntries]="canAddEntries"
            [browse]="browse()"
            (browsed)="browse.set(undefined)"
            (formEdit)="onFormEdit($event)"
            (libraryCreated)="catalog.set(catalog()?.with([$event]))"
            (serviceNameSet)="onServiceNameSet($event)"
          />
        </div>
      </div>
      <div class="card-footer separator d-flex a-i-center">
        @if (!canSave() && !saving()) {
          <span class="text-muted small">
            {{ (isLibrary()
              ? 'To save, give the entry a name and a valid library name, and fix the problems listed above.'
              : 'To save, give the entry a name and a valid file name, and fix the problems listed above.') | translate }}
          </span>
        } @else if (canSaveAndSend()) {
          <span class="text-muted small">
            {{ 'Save stores the file in the repository only: gateways keep their copy until you send it.' | translate }}
          </span>
        }
        <div class="m-l-auto">
          <button class="btn btn-default" type="button" [title]="'Cancel' | translate" (click)="cancel()">{{ 'Cancel' | translate }}</button>
          <button
            class="btn"
            type="button"
            [class.btn-default]="canSaveAndSend()"
            [class.btn-primary]="!canSaveAndSend()"
            [class.btn-pending]="saving()"
            [attr.aria-busy]="saving()"
            [title]="'Save' | translate"
            [disabled]="!canSave() || saving()"
            (click)="save()"
          >
            {{ 'Save' | translate }}
          </button>
          @if (canSaveAndSend()) {
            <button
              class="btn btn-primary"
              type="button"
              [class.btn-pending]="saving()"
              [attr.aria-busy]="saving()"
              [title]="'Save and send…' | translate"
              [disabled]="!canSave() || saving()"
              (click)="save(true)"
            >
              {{ 'Save and send…' | translate }}
            </button>
          }
        </div>
      </div>
    </div>
  `,
})
export class ConnectorEditorComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly inventory = inject(InventoryService);
  private readonly repository = inject(RepositoryService);
  private readonly permissions = inject(Permissions);
  /** Whether the user may add repository entries, for Add device's Save as library. */
  readonly canAddEntries = canAddEntries(roles => this.permissions.hasAnyRole(roles));
  private readonly alert = inject(AlertService);
  private readonly pending = inject(PendingFileService);
  private readonly ops = inject(ConnectorOperationsService);
  private readonly bsModal = inject(BsModalService);

  readonly protocols = PROTOCOL_IDS;

  readonly kind = signal<FileKind>('connector');
  readonly isLibrary = computed(() => this.kind() === 'library');
  /** The point libraries a connector file may reference; undefined until they are loaded. */
  readonly catalog = signal<LibraryCatalog | undefined>(undefined);
  /** For a saved library: the protocol its type names, which the file must keep. */
  readonly savedProtocol = signal<string | undefined>(undefined);
  readonly isNew = signal(true);
  readonly entry = signal<IManagedObject | undefined>(undefined);
  /** What the editor shows, for the form: an entry by its id, or a new file. */
  readonly shownFile = computed(() => (this.isNew() ? `new ${this.kind()}` : String(this.entry()?.id ?? '')));
  private readonly loads = new Latest();
  readonly name = signal('');
  readonly description = signal('');
  readonly fileName = signal('');
  readonly deviceType = signal('');
  readonly startFrom = signal<ProtocolId>('opcua');
  readonly content = signal('');
  readonly nameTouched = signal(false);
  /** Also set for an uploaded file, whose name is checked before the user touches the field. */
  readonly fileTouched = signal(false);
  readonly saving = signal(false);
  /** For a copy: the name of the entry it was made from. */
  readonly copyOf = signal<string | undefined>(undefined);
  /** What a copy is, until it is saved. */
  readonly copyNote = computed(() => {
    const original = this.copyOf();
    if (!original) {
      return undefined;
    }
    const service = this.isLibrary() ? undefined : this.result().config?.['connector']?.service_name;
    return (
      `A copy of ${original}, not saved yet.` +
      (service ? ` Its service name is ${service}, so it can run next to the original on the same gateway.` : '')
    );
  });
  /** Create library: the namespace file whose nodes Browse server shows once the library is open. */
  readonly browse = signal<string | undefined>(undefined);
  readonly view = signal<'form' | 'toml'>('form');
  /** Where the editor was opened from: a gateway's tab, and for a new file maybe a fixed file. */
  readonly context = signal<EditorContext>({});
  /** The gateway whose tab opened the editor, once loaded, for its name. */
  readonly gateway = signal<IManagedObject | undefined>(undefined);
  /** Whether the service name follows the file name: new connector files, but not uploads. */
  private serviceFollows = false;
  /** The service name this editor set last, so a name typed letter by letter keeps following. */
  private followedService?: string;
  /** For a new entry of a type the gateway already lists: the file it has to be. */
  readonly fixedFile = computed(() => (this.isNew() ? this.context().file : undefined));
  readonly gatewayNote = computed(() => {
    const gatewayId = this.context().gatewayId;
    if (!gatewayId) {
      return undefined;
    }
    const name = this.gateway()?.['name'] ?? gatewayId;
    const fixed = this.fixedFile();
    return (
      `After saving, you can send this file to ${name}.` +
      (fixed ? ` ${name} lists ${fixed.path}, so ${fixed.kind === 'library' ? 'the protocol and library name stay as they are' : 'the file name stays as it is'}.` : '')
    );
  });
  /** Without a gateway from the tab, Save and send asks for one. */
  readonly canSaveAndSend = computed(() => !this.context().gatewayId);

  readonly heading = computed(() =>
    this.isNew()
      ? this.isLibrary()
        ? 'Add point library'
        : 'Add connector file'
      : this.isLibrary()
        ? 'Edit point library'
        : 'Edit connector file'
  );
  readonly checkOptions = computed<FileCheckOptions>(() => ({ catalog: this.catalog(), protocol: this.savedProtocol() }));
  readonly result = computed<FileChecks>(() => checkFile(this.kind(), this.content() ?? '', this.checkOptions()));
  /** A library's protocol: the one its type names once saved, else the file's. */
  readonly libraryProtocol = computed<string>(() => this.savedProtocol() ?? this.result().config?.['library']?.protocol ?? '');
  /**
   * The checks of the name and file name fields. ValidIfDirective makes a field that fails its
   * check invalid, so c8y-form-group marks it red once it is touched; the messages are our own.
   */
  readonly nameCheck = (value: string) => !!value.trim();
  readonly nameRule = gettext('Enter a name for the repository entry.');
  readonly nameError = computed(() => this.nameTouched() && !this.nameCheck(this.name()));
  /** A library name, or a connector name that does not start with "points.". */
  readonly fileNameCheck = computed(() =>
    this.isLibrary()
      ? (value: string) => isValidName(normalizeName(value))
      : (value: string) => isValidConnectorName(normalizeName(value))
  );
  readonly fileError = computed(() => this.fileTouched() && !this.fileValid());
  /** No built-in texts, such as "This field is required.": the fields above show their own. */
  readonly noDefaultMessages = {};
  readonly fileNameRule = computed(() =>
    this.isLibrary()
      ? gettext('Letters, digits, ".", "_" and "-" only, starting with a letter or digit.')
      : gettext('Letters, digits, ".", "_" and "-" only, starting with a letter or digit. It may not start with "points.", which point libraries use.')
  );
  readonly fileValid = computed(() => this.fileNameCheck()(this.fileName()));
  private readonly nameModel = viewChild('nameModel', { read: NgModel });
  private readonly fileModel = viewChild('fileModel', { read: NgModel });
  /** Where the file lands on a gateway, shown under the file name. */
  readonly gatewayPath = computed(() => {
    const name = this.fileValid() ? normalizeName(this.fileName()) : '<name>';
    if (!this.isLibrary()) {
      return pathOf(name);
    }
    const protocol = this.libraryProtocol();
    return libraryPathOf(isValidProtocol(protocol) ? protocol : '<protocol>', name);
  });
  readonly canSave = computed(
    () =>
      !!this.name().trim() &&
      this.fileValid() &&
      isValid(this.result()) &&
      (!this.isLibrary() || isValidProtocol(this.libraryProtocol()))
  );

  constructor() {
    // The service name of a new connector file follows its file name.
    effect(() => {
      this.fileName();
      untracked(() => this.followServiceName());
    });
    // An uploaded file's name is checked at once: c8y-form-group marks only a touched field.
    effect(() => {
      if (this.fileTouched()) {
        this.fileModel()?.control.markAsTouched();
      }
    });
    void this.loadCatalog();
    // The router keeps this component when only the id changes, e.g. from an entry to "new".
    combineLatest([this.route.paramMap, this.route.queryParamMap])
      .pipe(takeUntilDestroyed())
      .subscribe(([params]) => void this.load(params.get('id')));
  }

  private async load(id: string | null): Promise<void> {
    const latest = this.loads.next();
    // Another file in the same editor: its fields start untouched, without red marks.
    this.nameModel()?.control.markAsUntouched();
    this.fileModel()?.control.markAsUntouched();
    this.nameTouched.set(false);
    this.fileTouched.set(false);
    this.browse.set(undefined);
    if (!id || id === 'new' || id === 'new-library') {
      const kind = id === 'new-library' ? 'library' : 'connector';
      this.setContext(readEditorContext(kind, this.route.snapshot.queryParamMap));
      this.showForm();
      this.isNew.set(true);
      this.kind.set(kind);
      this.savedProtocol.set(undefined);
      this.entry.set(undefined);
      this.name.set('');
      this.description.set('');
      this.deviceType.set('');
      this.fileName.set('');
      // An uploaded file that needs fixing, or a copy of an entry, comes here from the page.
      const uploaded = this.pending.take();
      this.copyOf.set(uploaded?.copyOf);
      // An uploaded file keeps its own service name; a copy's was set from its file name.
      this.serviceFollows = kind === 'connector' && (!uploaded || !!uploaded.copyOf);
      this.followedService = uploaded?.copyOf ? serviceNameOf(uploaded.fileName) : undefined;
      if (uploaded) {
        this.kind.set(uploaded.kind);
        this.name.set(uploaded.name ?? uploaded.fileName);
        this.description.set(uploaded.description ?? '');
        this.deviceType.set(uploaded.deviceType ?? '');
        this.fileName.set(uploaded.fileName);
        this.fileTouched.set(true);
        this.content.set(uploaded.text ?? '');
        this.browse.set(uploaded.browse);
        if (!this.result().config) {
          this.showToml();
        }
      } else {
        this.startFixedFile();
        this.useTemplate(this.startFrom());
      }
      return;
    }
    if (this.isNew() || String(this.entry()?.id) !== id) {
      // Until the entry is read, nothing of the last file can be saved under its address.
      this.entry.set(undefined);
      this.name.set('');
      this.fileName.set('');
      this.content.set('');
    }
    this.isNew.set(false);
    this.copyOf.set(undefined);
    this.serviceFollows = false;
    // A file handed for a new entry is not for this one.
    this.pending.take();
    try {
      const { data } = await this.inventory.detail(id);
      let unread: unknown;
      const saved = data['url'] ? await this.repository.getBinaryText(data['url'], { allowExternal: false }).catch(e => ((unread = e), '')) : '';
      // Another entry is open by now.
      if (!latest()) {
        return;
      }
      if (unread) {
        this.alert.addServerFailure(unread);
      }
      const file = fileOfType(data['configurationType']);
      this.setContext({ gatewayId: readEditorContext(file?.kind ?? 'connector', this.route.snapshot.queryParamMap).gatewayId });
      this.kind.set(file?.kind ?? 'connector');
      this.savedProtocol.set(file?.protocol);
      this.entry.set(data);
      this.name.set(data['name'] ?? '');
      this.description.set(data['description'] ?? '');
      this.deviceType.set(data['deviceType'] ?? '');
      this.fileName.set(file?.name ?? '');
      this.content.set(saved);
      // A file the form cannot read opens as TOML, where the problem is marked.
      if (this.result().config) {
        this.showForm();
      } else {
        this.showToml();
      }
    } catch (e) {
      if (latest()) {
        this.alert.addServerFailure(e);
      }
    }
  }

  /** Takes the editor's context, and loads the gateway it names for its name. */
  private setContext(context: EditorContext): void {
    this.context.set(context);
    if (context.gatewayId !== this.gateway()?.id) {
      this.gateway.set(undefined);
    }
    if (context.gatewayId && !this.gateway()) {
      const gatewayId = context.gatewayId;
      this.inventory.detail(gatewayId).then(
        ({ data }) => {
          if (this.context().gatewayId === gatewayId) {
            this.gateway.set(data);
          }
        },
        () => undefined
      );
    }
  }

  /** A new file of a type the gateway lists: its name, and a library's protocol and template. */
  private startFixedFile(): void {
    const file = this.context().file;
    if (!file) {
      return;
    }
    this.fileName.set(file.name);
    this.name.set(file.name);
    if (file.protocol) {
      this.savedProtocol.set(file.protocol);
      if ((PROTOCOL_IDS as readonly string[]).includes(file.protocol)) {
        this.startFrom.set(file.protocol as ProtocolId);
      }
    }
  }

  useTemplate(protocol: ProtocolId): void {
    this.content.set(this.isLibrary() ? emitLibraryToml(newLibrary(protocol)) : emitToml(newConfig(protocol)));
    this.followServiceName();
  }

  /** The shared editor set the service name the file name gives. */
  onServiceNameSet(serviceName: string): void {
    this.followedService = serviceName;
  }

  /** A new connector file's service name, `tedge-dot-<file name>`, while it is not the user's own. */
  private followServiceName(): void {
    if (!this.serviceFollows || !this.isNew() || this.isLibrary()) {
      return;
    }
    const followed = followFileName(this.content(), this.fileName(), this.followedService);
    if (followed) {
      this.content.set(followed.text);
      this.followedService = followed.serviceName;
    }
  }

  private async loadCatalog(): Promise<void> {
    try {
      this.catalog.set(await this.ops.catalog());
    } catch (e) {
      this.alert.addServerFailure(e);
    }
  }

  showForm(): void {
    this.view.set('form');
  }

  showToml(): void {
    this.view.set('toml');
  }

  /** After a form edit: "Start from" names the file's protocol, and a switched protocol may bring back a template's service name. */
  onFormEdit({ config, protocolChanged }: FormEdit): void {
    const protocol = config['connector']?.protocol ?? config['library']?.protocol;
    if ((PROTOCOL_IDS as readonly string[]).includes(protocol)) {
      this.startFrom.set(protocol);
    }
    // Other edits, a service name being typed among them, leave it alone.
    if (protocolChanged) {
      this.followServiceName();
    }
  }

  cancel(): void {
    this.navigate(cancelRoute(this.context()));
  }

  private navigate(route: Route): void {
    void this.router.navigate(route.commands, { queryParams: route.queryParams });
  }

  /** The send dialog for the saved entry and the gateway; back to the gateway's tab once it closes. */
  private async offerSend(entryId: string | number, gatewayId: string): Promise<void> {
    const back = () => this.navigate(gatewayTabRoute(gatewayId));
    try {
      const [{ data: entry }, { data: device }] = await Promise.all([this.inventory.detail(entryId), this.inventory.detail(gatewayId)]);
      const ref = this.bsModal.show(SendToGatewayComponent, {
        initialState: { entry, device },
        class: 'modal-lg',
        ignoreBackdropClick: true,
      });
      ref.onHidden?.pipe(take(1)).subscribe(back);
    } catch (e) {
      this.alert.addServerFailure(e);
      back();
    }
  }

  /**
   * Stores the file in the repository. With `send`, then puts it on the editor's gateway, or asks
   * for one: saving alone changes no gateway.
   */
  async save(send = false): Promise<void> {
    if (!this.canSave()) {
      return;
    }
    this.saving.set(true);
    const name = normalizeName(this.fileName());
    const library = this.isLibrary();
    const type = this.entry()?.['configurationType'] ?? (library ? libraryTypeOf(this.libraryProtocol(), name) : typeOf(name));
    try {
      const file = new File([this.content()], `${name}.toml`, { type: 'text/plain' });
      const saved = (await this.repository.create(
        {
          version: this.name().trim(),
          description: this.description().trim(),
          deviceType: this.deviceType().trim() || undefined,
          configurationType: type,
          binary: { file },
        },
        RepositoryType.CONFIGURATION,
        this.entry()
      )) as unknown as IManagedObject;
      this.alert.success(library ? gettext('Point library saved.') : gettext('Connector file saved.'));
      const gatewayId = this.context().gatewayId;
      const entryId = saved?.id ?? this.entry()?.id;
      if (gatewayId && entryId !== undefined) {
        await this.offerSend(entryId, gatewayId);
      } else if (send && saved) {
        this.navigate({ commands: ['/ot-connectors'], queryParams: {} });
        this.bsModal.show(SendToGatewayComponent, { initialState: { entry: saved }, class: 'modal-lg', ignoreBackdropClick: true });
      } else {
        this.navigate({ commands: ['/ot-connectors'], queryParams: {} });
      }
    } catch (e) {
      this.alert.addServerFailure(e);
    } finally {
      this.saving.set(false);
    }
  }
}
