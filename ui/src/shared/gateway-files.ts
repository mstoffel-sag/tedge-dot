/**
 * The files of a gateway's OT connectors tab and the status of each, from what Cumulocity already
 * holds: the types the gateway supports, its `c8y_Configuration_<type>` records of the last send,
 * the newest snapshot of each type, its newest configuration operations, and the unsent drafts.
 * Cumulocity is the only writer of these files, so the last send, or a newer snapshot with other
 * content, is the file on the gateway; nothing here asks the gateway.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import { parseToml } from '../generated/config-builder';
import type { Draft } from './drafts';
import { type FileChange, fileChanges } from './file-changes';
import type { LibraryCatalog } from './libraries';
import { missingOnGateway } from './missing-file';
import { type ManagedFile, fileOfType } from './naming';

/** The part of a `c8y_UploadConfigFile` or `c8y_DownloadConfigFile` operation the list needs. */
export interface ConfigOp {
  id?: string;
  creationTime?: string;
  status?: string;
  failureReason?: string;
  c8y_UploadConfigFile?: { type?: string };
  c8y_DownloadConfigFile?: { type?: string; url?: string };
}

/** The newest snapshot event of a type. */
export interface Snapshot {
  id: string;
  time: string;
}

export interface GatewayInputs {
  /** The gateway's managed object. */
  device: object;
  /** The gateway's newest configuration operations, in any order. */
  operations: readonly ConfigOp[];
  /** The newest snapshot of each type. */
  snapshots: ReadonlyMap<string, Snapshot>;
  /** The unsent drafts, by type. */
  drafts: ReadonlyMap<string, Draft>;
  /**
   * For a type whose newest snapshot is newer than its last send: whether both hold the same
   * text, false also when the sent file can't be read. Absent while it is not known.
   */
  sameAsSent?: ReadonlyMap<string, boolean>;
  /** The loaded text behind a content source. */
  textOf?: (source: ContentSource) => string | undefined;
  /** The libraries, for the words of the changes. */
  catalog?: LibraryCatalog;
}

export type FileStatus =
  | { kind: 'written'; time: string }
  | { kind: 'read'; time: string }
  | { kind: 'reading' }
  | { kind: 'installing'; status: string }
  | { kind: 'failed'; time: string; reason: string }
  | { kind: 'missing' }
  | { kind: 'new' }
  | { kind: 'unknown' };

/** Where the content of a file comes from: the file last sent, or a snapshot. */
export type ContentSource = { kind: 'sent'; url: string; time: string } | { kind: 'snapshot'; id: string; time: string };

export interface GatewayFile {
  file: ManagedFile;
  status: FileStatus;
  source?: ContentSource;
  /** The places where the draft differs from the gateway's content, or its base while that isn't loaded. */
  changes: readonly FileChange[];
  draft?: Draft;
  /**
   * The gateway has no file at its path: it is Not on gateway, or is being read again after it was,
   * so its change is a new file also while the read runs.
   */
  absent?: true;
}

const RUNNING = new Set(['PENDING', 'EXECUTING']);

/**
 * The protocol in a connector file's `[connector]` table. A file that doesn't parse, such as a draft
 * with a syntax error, still says it when that table has its line, so that it keeps its protocol in
 * the list. A `protocol` of another table never counts.
 */
export function connectorProtocol(text: string): string | undefined {
  try {
    const protocol: unknown = parseToml(text)['connector']?.['protocol'];
    return typeof protocol === 'string' && protocol ? protocol : undefined;
  } catch {
    let table = '';
    for (const line of text.split('\n')) {
      table = /^\s*\[+\s*([^\]]*?)\s*\]/.exec(line)?.[1] ?? table;
      const protocol = table === 'connector' ? /^\s*protocol\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(line) : null;
      if (protocol) {
        return protocol[1] ?? protocol[2];
      }
    }
    return undefined;
  }
}

/** An ISO time in milliseconds, 0 for a missing or unreadable one. */
export function timeOf(value: string | undefined): number {
  const t = Date.parse(value ?? '');
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Whether the time `a` is after `b`. ISO times are compared as times, not as text: `10:33:36.500Z`
 * is after `10:33:36Z`, and `11:00:00+01:00` is before `10:30:00Z`.
 */
export function isAfter(a: string | undefined, b: string | undefined): boolean {
  return timeOf(a) > timeOf(b);
}

/** The newest of `operations`; for equal times, the one with the higher id. */
function newest(operations: Iterable<ConfigOp>): ConfigOp | undefined {
  let found: ConfigOp | undefined;
  for (const op of operations) {
    if (
      !found ||
      timeOf(op.creationTime) > timeOf(found.creationTime) ||
      (timeOf(op.creationTime) === timeOf(found.creationTime) && (Number(op.id) || 0) > (Number(found.id) || 0))
    ) {
      found = op;
    }
  }
  return found;
}

function supportedTypes(device: object): string[] {
  const types = (device as { c8y_SupportedConfigurations?: unknown }).c8y_SupportedConfigurations;
  return Array.isArray(types) ? types.filter((t): t is string => typeof t === 'string') : [];
}

const sends = (operations: readonly ConfigOp[], type: string) =>
  operations.filter(op => op.c8y_DownloadConfigFile?.type === type);

/**
 * The last successful send of `type`: the newest successful `c8y_DownloadConfigFile` operation
 * among the operations, otherwise the gateway's `c8y_Configuration_<type>` record, which it keeps
 * only for a type it still supports.
 */
export function lastSend(inputs: Pick<GatewayInputs, 'device' | 'operations'>, type: string): { time: string; url: string } | undefined {
  const op = newest(sends(inputs.operations, type).filter(o => o.status === 'SUCCESSFUL' && o.c8y_DownloadConfigFile?.url));
  if (op) {
    return { time: op.creationTime ?? '', url: op.c8y_DownloadConfigFile!.url! };
  }
  if (!supportedTypes(inputs.device).includes(type)) {
    return undefined;
  }
  const record = (inputs.device as Record<string, unknown>)[`c8y_Configuration_${type}`] as { time?: unknown; url?: unknown } | undefined;
  if (record && typeof record === 'object' && typeof record.url === 'string' && record.url) {
    return { time: typeof record.time === 'string' ? record.time : '', url: record.url };
  }
  return undefined;
}

function sourceOf(
  send: { time: string; url: string } | undefined,
  snapshot: Snapshot | undefined,
  sameAsSent: boolean | undefined
): ContentSource | undefined {
  if (send && (!snapshot || !isAfter(snapshot.time, send.time) || sameAsSent !== false)) {
    return { kind: 'sent', url: send.url, time: send.time };
  }
  return snapshot ? { kind: 'snapshot', id: snapshot.id, time: snapshot.time } : undefined;
}

function statusOf(
  type: string,
  operations: readonly ConfigOp[],
  send: { time: string } | undefined,
  source: ContentSource | undefined
): FileStatus {
  const typeSends = sends(operations, type);
  const lastSendOp = newest(typeSends);
  if (lastSendOp && RUNNING.has(lastSendOp.status ?? '')) {
    return { kind: 'installing', status: lastSendOp.status! };
  }
  const lastRequest = newest(operations.filter(op => op.c8y_UploadConfigFile?.type === type));
  if (lastRequest && RUNNING.has(lastRequest.status ?? '')) {
    return { kind: 'reading' };
  }
  if (missingOnGateway(operations, type)) {
    return { kind: 'missing' };
  }
  const finished = newest(typeSends.filter(op => op.status === 'SUCCESSFUL' || op.status === 'FAILED'));
  if (finished?.status === 'FAILED' && (!send || isAfter(finished.creationTime, send.time))) {
    return { kind: 'failed', time: finished.creationTime ?? '', reason: finished.failureReason ?? '' };
  }
  if (source?.kind === 'sent') {
    return { kind: 'written', time: source.time };
  }
  if (source?.kind === 'snapshot') {
    return { kind: 'read', time: source.time };
  }
  return { kind: 'unknown' };
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Connector files first, then point libraries, each by file name. */
function compareFiles(a: ManagedFile, b: ManagedFile): number {
  if (a.kind !== b.kind) {
    return a.kind === 'connector' ? -1 : 1;
  }
  return compareText(a.name, b.name) || compareText(a.protocol ?? '', b.protocol ?? '');
}

/**
 * The gateway's managed files with their status, and the new files drafted on the tab that the
 * gateway doesn't support yet. Connector files come first, then point libraries, each by name.
 */
export function gatewayFiles(inputs: GatewayInputs): GatewayFile[] {
  const supported = new Set(supportedTypes(inputs.device));
  const files: ManagedFile[] = [];
  for (const type of supported) {
    const file = fileOfType(type);
    if (file) {
      files.push(file);
    }
  }
  // A change of a type the gateway doesn't support is a new file, also when the type was declared
  // before, such as after a removal whose wait for the gateway failed: it stays until installed or discarded.
  for (const [type] of inputs.drafts) {
    const file = !supported.has(type) ? fileOfType(type) : undefined;
    if (file) {
      files.push(file);
    }
  }
  return files.sort(compareFiles).map(file => {
    const draft = inputs.drafts.get(file.type);
    if (!supported.has(file.type)) {
      const before = draft?.isNew ? draft.base : '';
      return { file, status: { kind: 'new' }, changes: draft ? fileChanges(before, draft.text, inputs.catalog) : [], draft };
    }
    const send = lastSend(inputs, file.type);
    const source = sourceOf(send, inputs.snapshots.get(file.type), inputs.sameAsSent?.get(file.type));
    const status = statusOf(file.type, inputs.operations, send, source);
    // A file that is Not on gateway is one change, a new file, whatever content the tab has of it,
    // also while a read of it runs: until the read says otherwise, the gateway still lacks it.
    const absent =
      status.kind === 'missing' ||
      (status.kind === 'reading' && missingOnGateway(inputs.operations.filter(op => !RUNNING.has(op.status ?? '')), file.type));
    const before = absent ? '' : ((source && inputs.textOf?.(source)) ?? draft?.base ?? '');
    const changes = draft ? fileChanges(before, draft.text, inputs.catalog) : [];
    return { file, status, ...(source ? { source } : {}), changes, ...(draft ? { draft } : {}), ...(absent ? { absent: true as const } : {}) };
  });
}

/**
 * Whether Discard should read `file` from the gateway: it is declared, but the tab has none of its
 * content, such as after a first install that declared it and then failed. Then the gateway says
 * whether the file is there. Not for a new file, which Discard takes off the list, nor for one
 * being read or installed, or known to be Not on gateway. Discard needs a change, so it reads once.
 */
export function readsOnDiscard(file: GatewayFile): boolean {
  return !file.source && !['new', 'missing', 'reading', 'installing'].includes(file.status.kind);
}

/**
 * Whether `file`'s draft is on the gateway now, so the change is done: its text is `current`, the
 * gateway's content as the tab knows it, and the newest operation of the file, a send or a read that
 * succeeded, says the gateway has it. Not while the file is Not on gateway, being read or installed,
 * or after a failure: the tab may know its content from an earlier send or snapshot only.
 */
export function draftIsInstalled(file: GatewayFile, current: string | undefined): boolean {
  const confirmed = file.status.kind === 'written' || file.status.kind === 'read';
  return !!file.draft && current !== undefined && file.draft.text === current && confirmed;
}

/** What an install does about a repository library the file references. */
export type LibraryNeed = { kind: 'has' } | { kind: 'send' } | { kind: 'follow'; operationId: string };

/**
 * Whether the gateway has a library an install needs, as far as Cumulocity knows, from the tab's
 * file of its type (undefined when the gateway doesn't support the type). It has it when a send or
 * a snapshot holds its content and the gateway hasn't reported it missing since. Otherwise, such as
 * after a declaration whose send failed or never ran, it needs a send, or a send of it that hasn't
 * finished is followed instead of repeated.
 */
export function libraryNeed(file: GatewayFile | undefined, operations: readonly ConfigOp[]): LibraryNeed {
  if (!file || file.status.kind === 'new' || file.status.kind === 'missing') {
    return { kind: 'send' };
  }
  if (file.source) {
    return { kind: 'has' };
  }
  const running = newest(sends(operations, file.file.type));
  return running?.id && RUNNING.has(running.status ?? '') ? { kind: 'follow', operationId: String(running.id) } : { kind: 'send' };
}
