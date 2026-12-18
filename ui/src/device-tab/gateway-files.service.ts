import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  EventBinaryService,
  EventService,
  FetchClient,
  IEvent,
  IManagedObject,
  IOperation,
  InventoryBinaryService,
  InventoryService,
  OperationService,
} from '@c8y/client';
import { AppStateService, OperationRealtimeService } from '@c8y/ngx-components';
import { RepositoryService } from '@c8y/ngx-components/repository/shared';

import { type Config, parseToml } from '../generated/config-builder';
import { type ConfirmRegistration, ConnectorOperationsService, type Progress, RegistrationCancelled } from '../shared/connector-operations.service';
import { type Draft, DraftStore, draftAfterRemoval } from '../shared/drafts';
import type { OtherFile } from '../shared/gateway-checks';
import {
  type ConfigOp,
  type ContentSource,
  type GatewayFile,
  type GatewayInputs,
  type Snapshot,
  connectorProtocol,
  gatewayFiles,
  isAfter,
  lastSend,
  libraryNeed,
  timeOf,
} from '../shared/gateway-files';
import { type Request, childIdOf, childRequest, gatewaySerialRequest, serialOf } from '../shared/last-values';
import type { InstallResult, InstallSteps, LibraryToSend, Step } from '../shared/install-flow';
import { type KnownLibrary, LibraryCatalog, referencedLibraryFiles } from '../shared/libraries';
import { type ManagedFile, REGISTRATION_TYPE, fileOfType, isConnectorType, isLibraryType } from '../shared/naming';
import { type LibraryUser, devicesUsing } from '../shared/namespace-match';
import { INSTALL_BINARY_TYPE, type SendRecord, binaryIdOf, uploadsToDelete } from '../shared/uploads';
import { waitFor } from '../shared/wait';

/** A snapshot of a file, for the History view. */
export interface HistoryEntry {
  id: string;
  time: string;
}

/** An install started on the tab: its steps as they change, and its result once it ended. */
export interface InstallRun {
  /** When it started, as an ISO time. */
  started: string;
  steps: Step[];
  running: boolean;
  result?: InstallResult;
}

/** How many versions History shows. */
export const HISTORY_SIZE = 50;

const FINISHED = new Set(['SUCCESSFUL', 'FAILED']);

/** How far back a finished send still gets its uploads cleaned up when the tab sees it. */
const CLEAN_UP_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The names of a connector file's devices. */
function deviceNames(config: Config | undefined): string[] {
  const devices = config?.['device'];
  return Array.isArray(devices) ? (devices as Config[]).map(d => String(d['name'] ?? '')) : [];
}

/**
 * The files a gateway manages, as its OT connectors tab shows them: the gateway, its newest
 * configuration operations and snapshots, the user's unsent drafts, and the files' contents, kept
 * current from the gateway's operations. Provided by the tab, one per gateway.
 */
@Injectable()
export class GatewayFilesService {
  private readonly inventory = inject(InventoryService);
  private readonly operationService = inject(OperationService);
  private readonly events = inject(EventService);
  private readonly eventBinaries = inject(EventBinaryService);
  private readonly binaries = inject(InventoryBinaryService);
  private readonly repository = inject(RepositoryService);
  private readonly ops = inject(ConnectorOperationsService);
  private readonly realtime = inject(OperationRealtimeService, { optional: true });
  private readonly appState = inject(AppStateService);
  private readonly fetchClient = inject(FetchClient);
  private readonly destroyRef = inject(DestroyRef);

  readonly device = signal<IManagedObject>({ id: '' } as IManagedObject);
  readonly operations = signal<ConfigOp[]>([]);
  readonly snapshots = signal<ReadonlyMap<string, Snapshot>>(new Map());
  readonly drafts = signal<ReadonlyMap<string, Draft>>(new Map());
  /** For a type whose newest snapshot is newer than its last send: whether both hold the same text. */
  readonly sameAsSent = signal<ReadonlyMap<string, boolean>>(new Map());
  /** Loaded texts, by content key (see keyOf). */
  readonly texts = signal<ReadonlyMap<string, string>>(new Map());
  /** Content keys whose text could not be loaded, such as a sent file whose binary is gone. */
  readonly unreadable = signal<ReadonlySet<string>>(new Set());
  /** The installs started on the tab, by type: each keeps its steps while another file is selected. */
  readonly installs = signal<ReadonlyMap<string, InstallRun>>(new Map());
  /** The type whose install runs: the tab installs one file at a time, as declaring edits one list. */
  readonly installing = computed(() => [...this.installs()].find(([, run]) => run.running)?.[0]);
  /** The declaration being removed, with its step: it edits the list, so no install runs meanwhile. */
  readonly removal = signal<{ type: string; step: string } | undefined>(undefined);
  /** The type whose declaration is being removed. */
  readonly removing = computed(() => this.removal()?.type);
  /** The repository's and the packaged libraries. */
  private readonly baseCatalog = signal<LibraryCatalog | undefined>(undefined);
  readonly loaded = signal(false);

  private readonly inputs = computed<GatewayInputs>(() => ({
    device: this.device(),
    operations: this.operations(),
    snapshots: this.snapshots(),
    drafts: new Map(),
    sameAsSent: this.sameAsSent(),
    textOf: source => this.textOf(source),
  }));
  readonly files = computed<GatewayFile[]>(() => gatewayFiles({ ...this.inputs(), drafts: this.drafts(), catalog: this.catalog() }));

  /** The connector files' protocols by type, from their newest texts: the list asks for them all the time. */
  private readonly protocols = computed<ReadonlyMap<string, string | undefined>>(
    () =>
      new Map(
        this.files().flatMap(f => {
          const text = f.file.kind === 'connector' ? (f.draft?.text ?? this.textOf(f.source)) : undefined;
          return text === undefined ? [] : [[f.file.type, connectorProtocol(text)] as const];
        })
      )
  );

  /** The libraries a file on this gateway may reference: the catalog plus the gateway's own. */
  readonly catalog = computed<LibraryCatalog | undefined>(() => {
    const base = this.baseCatalog();
    if (!base) {
      return undefined;
    }
    const own: KnownLibrary[] = [];
    // Without the drafts, whose changes are told with this catalog.
    for (const f of gatewayFiles(this.inputs())) {
      if (f.file.kind !== 'library' || !f.source) {
        continue;
      }
      const text = this.textOf(f.source);
      let config;
      try {
        config = text === undefined ? undefined : parseToml(text);
      } catch {
        config = undefined;
      }
      own.push({ protocol: f.file.protocol!, name: f.file.name, source: 'gateway', config });
    }
    return base.with(own);
  });

  private store?: DraftStore;
  private readonly cleaned = new Set<string>();
  /** Snapshot and send pairs already compared, as `<type> <snapshot id> <send url>`. */
  private readonly compared = new Set<string>();
  /** The update for each operation that ended, by id (see onOperation). */
  private readonly ended = new Map<string, Promise<void>>();
  private loadingTexts = new Map<string, Promise<string | undefined>>();

  /** The child device the gateway registered for `name`; undefined when Cumulocity doesn't know it, or can't say. */
  async childDeviceId(name: string): Promise<string | undefined> {
    const get = async (request: Request) => {
      const res = await this.fetchClient.fetch(request.path, { params: request.params, headers: { accept: 'application/json' } });
      return res.status === 200 ? await res.json() : undefined;
    };
    try {
      const serial = serialOf(await get(gatewaySerialRequest(String(this.device().id))));
      return serial ? childIdOf(await get(childRequest(serial, name))) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Starts with `device` and follows its operations until the tab goes away. */
  start(device: IManagedObject): void {
    this.device.set(device);
    const tenant = this.appState.currentTenant.value?.name ?? '';
    const user = this.appState.currentUser.value?.userName ?? '';
    this.store = new DraftStore(localStorage, { tenant, user });
    this.drafts.set(this.store.all(String(device.id)));
    this.realtime
      ?.onAll$(device.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ data }) => void this.onOperation(data as IOperation).catch(() => undefined));
    void this.ops.catalog().then(
      catalog => this.baseCatalog.set(catalog),
      () => this.baseCatalog.set(new LibraryCatalog([]))
    );
    void this.reload();
  }

  /** Reads the gateway, its operations and its snapshots again. */
  async reload(): Promise<void> {
    const deviceId = this.device().id;
    const [{ data: device }, operations] = await Promise.all([this.inventory.detail(deviceId), this.loadOperations()]);
    this.device.set(device);
    this.operations.set(operations);
    const types = this.managedTypes(device);
    const snapshots = new Map<string, Snapshot>();
    await Promise.all(
      types.map(async type => {
        const event = await this.repository.getLatestConfigurationEvent(deviceId, type).catch(() => undefined);
        if (event) {
          snapshots.set(type, { id: String(event.id), time: String(event['time'] ?? event['creationTime'] ?? '') });
        }
      })
    );
    this.snapshots.set(snapshots);
    this.loaded.set(true);
    void this.loadAllTexts();
    void this.cleanUpRecent();
  }

  /** The text behind a content source, if loaded. */
  textOf(source: ContentSource | undefined): string | undefined {
    return source ? this.texts().get(keyOf(source)) : undefined;
  }

  /** Loads the text behind a content source. */
  loadText(source: ContentSource): Promise<string | undefined> {
    const key = keyOf(source);
    const known = this.texts().get(key);
    if (known !== undefined) {
      return Promise.resolve(known);
    }
    let loading = this.loadingTexts.get(key);
    if (!loading) {
      loading = this.download(source).then(
        text => {
          this.texts.update(m => new Map(m).set(key, text));
          this.markUnreadable(key, false);
          return text;
        },
        () => {
          this.markUnreadable(key, true);
          return undefined;
        }
      );
      this.loadingTexts.set(key, loading);
      void loading.finally(() => this.loadingTexts.delete(key));
    }
    return loading;
  }

  /** The text of a snapshot event, for History. */
  snapshotText(id: string): Promise<string | undefined> {
    return this.loadText({ kind: 'snapshot', id, time: '' });
  }

  /** The file's newest snapshots on this gateway, newest first: one more than History shows, to compare its last one with. */
  async history(type: string): Promise<HistoryEntry[]> {
    const { data } = await this.events.list({ source: this.device().id, type, pageSize: HISTORY_SIZE + 1 });
    return (data as IEvent[])
      .map(e => ({ id: String(e.id), time: String(e.time ?? e['creationTime'] ?? '') }))
      .sort((a, b) => timeOf(b.time) - timeOf(a.time));
  }

  /** Asks the gateway for a snapshot of `file`; resolves with the operation id. */
  async requestSnapshot(file: ManagedFile): Promise<string> {
    const request = this.repository.getUploadConfigurationFileOperation(this.device(), file.type);
    const { data } = await this.operationService.create(request);
    this.upsert(data as ConfigOp);
    return String(data.id);
  }

  /** Asks the gateway for a snapshot of `file`, resolving once the request exists, and follows it. */
  async read(file: ManagedFile): Promise<void> {
    this.followRead(await this.requestSnapshot(file));
  }

  /** Follows the snapshot request `id` for a minute, so that its end shows also when a realtime message is missed. */
  followRead(id: string): void {
    void waitFor(
      async () => {
        const op = await this.poll(id);
        return FINISHED.has(op.status ?? '') ? op : undefined;
      },
      'the snapshot',
      { timeoutMs: 60 * 1000 }
    ).catch(() => undefined);
  }

  /** Changes the tab's install of `type`; undefined forgets it. */
  updateInstall(type: string, change: Partial<InstallRun> | undefined): void {
    this.installs.update(m => {
      const next = new Map(m);
      if (change === undefined) {
        next.delete(type);
      } else {
        next.set(type, { started: new Date().toISOString(), steps: [], running: false, ...m.get(type), ...change });
      }
      return next;
    });
  }

  /**
   * The devices here that use the library `f`, unsent changes included: Browse opens their servers'
   * namespace files. Each says whether the gateway's files have it, which a scan needs.
   */
  devicesOfLibrary(f: GatewayFile): LibraryUser[] {
    if (f.file.kind !== 'library') {
      return [];
    }
    const connectors = this.files().filter(o => o.file.kind === 'connector');
    const configs = connectors.map(o => this.configOf(o) ?? {});
    const installed = new Set(connectors.flatMap(o => deviceNames(this.installedConfigOf(o))));
    return devicesUsing(configs, f.file.protocol, f.file.name, installed);
  }

  /** A file as the gateway has it, parsed; undefined when it has none or it can't be read. */
  private installedConfigOf(f: GatewayFile): Config | undefined {
    const text = this.textOf(f.source);
    try {
      return text === undefined ? undefined : parseToml(text);
    } catch {
      return undefined;
    }
  }

  /** A file's newest text parsed, the unsent change first; undefined when there is none or it can't be read. */
  private configOf(f: GatewayFile): Config | undefined {
    const text = f.draft?.text ?? this.textOf(f.source);
    try {
      return text === undefined ? undefined : parseToml(text);
    } catch {
      return undefined;
    }
  }

  /** A library Add device's Save as library created: the files' checks know it at once. */
  addLibrary(library: KnownLibrary): void {
    this.baseCatalog.update(c => (c ?? new LibraryCatalog([])).with([library]));
  }

  /** A file's protocol: a library's from its type, a connector file's from its newest text. */
  protocolOfFile(f: GatewayFile): string | undefined {
    return f.file.kind === 'library' ? f.file.protocol : this.protocols().get(f.file.type);
  }

  draft(type: string): Draft | undefined {
    return this.drafts().get(type);
  }

  saveDraft(type: string, draft: Draft): void {
    this.store?.set(String(this.device().id), type, draft);
    this.drafts.set(this.store?.all(String(this.device().id)) ?? new Map());
  }

  dropDraft(type: string): void {
    this.store?.drop(String(this.device().id), type);
    this.drafts.set(this.store?.all(String(this.device().id)) ?? new Map());
  }

  /**
   * The gateway's other connector files with their newest content, loaded first, for the checks
   * against them; `unread` names those without content to check. Files the gateway doesn't have,
   * new or Not on gateway, are left out.
   */
  async otherConnectorFiles(except: string): Promise<{ files: OtherFile[]; unread: string[] }> {
    const others = this.files().filter(f => f.file.kind === 'connector' && f.file.type !== except && isOnGateway(f));
    const texts = await Promise.all(others.map(f => (f.source ? this.loadText(f.source) : Promise.resolve(undefined))));
    return {
      files: others.flatMap((f, i) => (texts[i] === undefined ? [] : [{ name: f.file.name, text: texts[i]! }])),
      unread: others.filter((_, i) => texts[i] === undefined).map(f => f.file.name),
    };
  }

  /** The platform calls of an install on this gateway; `confirm` asks the user. */
  installSteps(confirm: InstallSteps['confirm'], progress: Progress): InstallSteps {
    return {
      missingTypes: async types => {
        const { data } = await this.inventory.detail(this.device().id);
        this.device.set(data);
        return types.filter(type => !this.ops.offers(data, type));
      },
      missingLibraries: text => this.missingLibraries(text),
      declare: async (files, confirmBlock) => {
        const device = await this.ops.register(this.device(), files, confirmBlock, progress);
        this.device.set(device);
      },
      confirm,
      upload: async (file, text) => {
        const name = `${file.name}.toml`;
        const { data } = await this.binaries.create(new File([text], name, { type: 'text/plain' }), { name, type: INSTALL_BINARY_TYPE });
        return String(data.self);
      },
      send: async (file, url, name) => {
        const operation = this.repository.getDownloadConfigurationFileOperation(this.device(), file.type, {
          name,
          time: new Date().toISOString(),
          binaryUrl: url,
        });
        const { data } = await this.operationService.create(operation);
        this.upsert(data as ConfigOp);
        return String(data.id);
      },
      operation: async id => {
        const op = await this.poll(id);
        return { status: op.status === undefined ? undefined : String(op.status), failureReason: op.failureReason };
      },
      requestSnapshot: file => this.requestSnapshot(file),
      cleanUp: file => this.cleanUp(file.type),
    };
  }

  /**
   * Removes the declaration of `file`, a file the gateway has no file for, after `confirm` (see
   * register-flow.ts). The file leaves the list with whatever the tab kept of it, unless a change
   * was made while the removal ran: that stays, as a new file. Resolves with false when the user
   * cancelled.
   */
  async removeDeclaration(file: ManagedFile, confirm: ConfirmRegistration): Promise<boolean> {
    this.removal.set({ type: file.type, step: '' });
    try {
      const device = await this.ops.unregister(this.device(), file, confirm, step => this.removal.set({ type: file.type, step }));
      this.device.set(device);
      const kept = draftAfterRemoval(this.draft(file.type));
      if (kept) {
        this.saveDraft(file.type, kept);
      } else {
        this.dropDraft(file.type);
      }
      this.updateInstall(file.type, undefined);
      return true;
    } catch (e) {
      if (e instanceof RegistrationCancelled) {
        return false;
      }
      throw e;
    } finally {
      this.removal.set(undefined);
    }
  }

  /** Deletes the uploads the sends of `type` no longer need (see uploads.ts). */
  async cleanUp(type: string): Promise<void> {
    const sends: SendRecord[] = (await this.loadOperations('c8y_DownloadConfigFile'))
      .filter(op => op.c8y_DownloadConfigFile?.type === type && op.id)
      .map(op => ({ id: String(op.id), creationTime: op.creationTime ?? '', status: op.status ?? '', url: op.c8y_DownloadConfigFile?.url }));
    const candidates = uploadsToDelete(sends, new Set(sends.map(s => binaryIdOf(s.url)).filter((id): id is string => !!id)));
    const installBinaries = new Set<string>();
    await Promise.all(
      candidates.map(async id => {
        try {
          const { data } = await this.inventory.detail(id);
          if (data.type === INSTALL_BINARY_TYPE) {
            installBinaries.add(id);
          }
        } catch {
          // Already gone, or not readable: nothing to delete.
        }
      })
    );
    for (const id of uploadsToDelete(sends, installBinaries)) {
      await this.binaries.delete(id).catch(() => undefined);
    }
  }

  private async missingLibraries(text: string): Promise<LibraryToSend[]> {
    let config;
    try {
      config = parseToml(text);
    } catch {
      return [];
    }
    const entries = await this.ops.libraryEntries();
    const byType = new Map(entries.map(e => [String(e['configurationType']), e]));
    // A declared library counts only once Cumulocity knows its file is there (see libraryNeed).
    const onTab = new Map(this.files().map(f => [f.file.type, f]));
    return referencedLibraryFiles(config, byType.keys()).flatMap(file => {
      const need = libraryNeed(this.ops.offers(this.device(), file.type) ? onTab.get(file.type) : undefined, this.operations());
      if (need.kind === 'has') {
        return [];
      }
      const entry = byType.get(file.type)!;
      const ref = { id: String(entry.id), name: String(entry['name'] ?? file.name), url: String(entry['url']) };
      return [{ file, entry: ref, ...(need.kind === 'follow' ? { running: need.operationId } : {}) }];
    });
  }

  /** An operation as Cumulocity has it now; one that ended updates the tab as a realtime message does. */
  private async poll(id: string): Promise<ConfigOp> {
    const { data } = await this.operationService.detail(id);
    await this.onOperation(data).catch(() => undefined);
    return data as ConfigOp;
  }

  private markUnreadable(key: string, unreadable: boolean): void {
    if (this.unreadable().has(key) !== unreadable) {
      this.unreadable.update(set => {
        const next = new Set(set);
        if (unreadable) {
          next.add(key);
        } else {
          next.delete(key);
        }
        return next;
      });
    }
  }

  /** The gateway's newest configuration operations: 50 of each fragment, as the API can't filter by type. */
  private async loadOperations(only?: 'c8y_UploadConfigFile' | 'c8y_DownloadConfigFile'): Promise<ConfigOp[]> {
    const deviceId = this.device().id;
    const newest = (fragmentType: string) =>
      this.operationService
        .list({ deviceId, fragmentType, dateFrom: '1970-01-01T00:00:00.000Z', revert: true, pageSize: 50 })
        .then(r => r.data as ConfigOp[]);
    const fragments = only ? [only] : ['c8y_UploadConfigFile', 'c8y_DownloadConfigFile'];
    return (await Promise.all(fragments.map(newest))).flat();
  }

  private managedTypes(device: IManagedObject): string[] {
    const types: unknown = device['c8y_SupportedConfigurations'];
    return Array.isArray(types) ? types.filter(t => isConnectorType(t) || isLibraryType(t)) : [];
  }

  /**
   * An operation of the gateway changed: update the list, and once it ended, what it changes. The
   * end is applied once, whether realtime or polling sees it first; both wait for the same update.
   */
  private onOperation(operation: IOperation): Promise<void> {
    const op = operation as ConfigOp;
    if (!op.c8y_UploadConfigFile && !op.c8y_DownloadConfigFile) {
      return Promise.resolve();
    }
    this.upsert(op);
    if (!FINISHED.has(op.status ?? '')) {
      return Promise.resolve();
    }
    const id = op.id === undefined ? undefined : String(op.id);
    const known = id === undefined ? undefined : this.ended.get(id);
    if (known) {
      return known;
    }
    const applied = this.applyEnd(op);
    if (id !== undefined) {
      this.ended.set(id, applied);
      // A failed update is tried again the next time the operation is seen.
      applied.catch(() => this.ended.delete(id));
    }
    return applied;
  }

  /** What an operation that ended changes: the gateway's types, a file's snapshot or send, the texts. */
  private async applyEnd(op: ConfigOp): Promise<void> {
    const type = op.c8y_UploadConfigFile?.type ?? op.c8y_DownloadConfigFile?.type;
    if (type === REGISTRATION_TYPE) {
      // A new list of managed files changes the gateway's types.
      const { data } = await this.inventory.detail(this.device().id);
      this.device.set(data);
      return;
    }
    if (!type || !fileOfType(type)) {
      return;
    }
    if (op.c8y_UploadConfigFile && op.status === 'SUCCESSFUL') {
      const event = await this.repository.getLatestConfigurationEvent(this.device().id, type).catch(() => undefined);
      if (event) {
        this.snapshots.update(m => new Map(m).set(type, { id: String(event.id), time: String(event['time'] ?? event['creationTime'] ?? '') }));
      }
    }
    if (op.c8y_DownloadConfigFile) {
      const { data } = await this.inventory.detail(this.device().id);
      this.device.set(data);
      // Also for sends this tab didn't start, such as one still pending at a reload.
      void this.cleanUp(type).catch(() => undefined);
    }
    await this.loadAllTexts();
  }

  private upsert(op: ConfigOp): void {
    if (!op.id) {
      return;
    }
    this.operations.update(list => {
      const i = list.findIndex(o => String(o.id) === String(op.id));
      return i < 0 ? [...list, op] : list.map((o, j) => (j === i ? { ...o, ...op } : o));
    });
  }

  /** Loads every file's content, and compares a newer snapshot with the last send. */
  private async loadAllTexts(): Promise<void> {
    await Promise.all(
      this.files().map(async f => {
        if (!f.source) {
          return;
        }
        await this.loadText(f.source);
        const snapshot = this.snapshots().get(f.file.type);
        const sent = lastSend({ device: this.device(), operations: this.operations() }, f.file.type);
        const pair = `${f.file.type} ${snapshot?.id} ${sent?.url}`;
        if (snapshot && sent && isAfter(snapshot.time, sent.time) && !this.compared.has(pair)) {
          this.compared.add(pair);
          const [a, b] = await Promise.all([
            this.loadText({ kind: 'snapshot', id: snapshot.id, time: snapshot.time }),
            this.loadText({ kind: 'sent', url: sent.url, time: sent.time }),
          ]);
          if (a === undefined) {
            // Compared again next time.
            this.compared.delete(pair);
          } else {
            // A sent file that can't be read, such as a deleted entry's, gives way to the snapshot.
            this.sameAsSent.update(m => new Map(m).set(f.file.type, a === b));
          }
        }
      })
    );
  }

  /** Cleans up after sends that finished recently, e.g. while the tab was closed. */
  private async cleanUpRecent(): Promise<void> {
    const now = Date.now();
    const types = new Set(
      this.operations()
        .filter(op => op.c8y_DownloadConfigFile?.type && fileOfType(op.c8y_DownloadConfigFile.type))
        .filter(op => (op.status === 'SUCCESSFUL' || op.status === 'FAILED') && now - Date.parse(op.creationTime ?? '') < CLEAN_UP_WINDOW_MS)
        .map(op => op.c8y_DownloadConfigFile!.type!)
    );
    for (const type of types) {
      if (!this.cleaned.has(type)) {
        this.cleaned.add(type);
        await this.cleanUp(type).catch(() => undefined);
      }
    }
  }

  private async download(source: ContentSource): Promise<string> {
    if (source.kind === 'snapshot') {
      const response = await this.eventBinaries.download(source.id);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.text();
    }
    const id = binaryIdOf(source.url);
    if (id) {
      const response = await this.binaries.download(id);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.text();
    }
    return this.repository.getBinaryText(source.url, { allowExternal: false });
  }
}

/** Whether the gateway has the file, as far as the tab knows: it is neither new nor Not on gateway. */
function isOnGateway(f: GatewayFile): boolean {
  return f.status.kind !== 'new' && f.status.kind !== 'missing';
}

/** The key of a content source's text: an upload or entry by URL, a snapshot by event id. */
export function keyOf(source: ContentSource): string {
  return source.kind === 'sent' ? `sent:${source.url}` : `snapshot:${source.id}`;
}
