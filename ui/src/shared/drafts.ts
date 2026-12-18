/**
 * Unsent changes to a gateway's files, kept in the browser until they are installed or discarded,
 * so that a reload or a visit to another page doesn't lose them. One draft per tenant, user,
 * gateway and configuration type; it remembers the gateway's content the edit started from.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import type { FileKind } from './naming';

export interface Draft {
  /** The edited content. */
  text: string;
  /** The gateway's content the edit started from; '' for a new file. */
  base: string;
  /** When the edit started, as an ISO time. */
  started: string;
  kind: FileKind;
  /** For a library: its protocol. */
  protocol?: string;
  /** A file the gateway doesn't have yet, added on the tab. */
  isNew?: boolean;
  /** The repository entry the content was loaded from. */
  source?: { entryId: string; name: string };
  /** The name of the file the content was uploaded from. */
  uploaded?: string;
}

/** The part of `localStorage` the store uses. */
export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length: number;
  key(index: number): string | null;
}

const PREFIX = 'tdot-draft';

/**
 * The drafts of one user on one tenant. A storage that refuses (full, or blocked in a private
 * window) doesn't stop the editor: the drafts are then kept for as long as the page is open.
 */
export class DraftStore {
  /** Drafts the storage refused, by key. */
  private readonly memory = new Map<string, string>();

  constructor(
    private readonly storage: DraftStorage,
    private readonly scope: { tenant: string; user: string }
  ) {}

  get(gatewayId: string, type: string): Draft | undefined {
    const key = this.key(gatewayId, type);
    return parseDraft(this.read(key) ?? this.memory.get(key) ?? null);
  }

  /** Keeps `draft`; a draft of an existing file that equals the gateway's content is dropped instead. */
  set(gatewayId: string, type: string, draft: Draft): void {
    if (!draft.isNew && draft.text === draft.base) {
      this.drop(gatewayId, type);
      return;
    }
    const key = this.key(gatewayId, type);
    const value = JSON.stringify(draft);
    try {
      this.storage.setItem(key, value);
      this.memory.delete(key);
    } catch {
      this.memory.set(key, value);
      // An older value in the storage would hide the new one.
      this.remove(key);
    }
  }

  drop(gatewayId: string, type: string): void {
    const key = this.key(gatewayId, type);
    this.memory.delete(key);
    this.remove(key);
  }

  /** The gateway's drafts, by configuration type. */
  all(gatewayId: string): Map<string, Draft> {
    const prefix = this.key(gatewayId, '');
    const drafts = new Map<string, Draft>();
    for (const key of [...this.keys(), ...this.memory.keys()]) {
      if (!key.startsWith(prefix) || drafts.has(decodeURIComponent(key.slice(prefix.length)))) {
        continue;
      }
      const draft = parseDraft(this.read(key) ?? this.memory.get(key) ?? null);
      if (draft) {
        drafts.set(decodeURIComponent(key.slice(prefix.length)), draft);
      }
    }
    return drafts;
  }

  private key(gatewayId: string, type: string): string {
    const { tenant, user } = this.scope;
    return [PREFIX, tenant, user, gatewayId, type].map((part, i) => (i ? encodeURIComponent(part) : part)).join(':');
  }

  private read(key: string): string | null {
    try {
      return this.storage.getItem(key);
    } catch {
      return null;
    }
  }

  private remove(key: string): void {
    try {
      this.storage.removeItem(key);
    } catch {
      // Nothing to keep consistent: the memory copy is gone already, or holds the newer value.
    }
  }

  private keys(): string[] {
    try {
      const keys: string[] = [];
      for (let i = 0; i < this.storage.length; i++) {
        const key = this.storage.key(i);
        if (key !== null) {
          keys.push(key);
        }
      }
      return keys;
    } catch {
      return [];
    }
  }
}

/** A stored draft, or undefined for a value that isn't one. */
function parseDraft(value: string | null): Draft | undefined {
  if (value === null) {
    return undefined;
  }
  let data: unknown;
  try {
    data = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!data || typeof data !== 'object') {
    return undefined;
  }
  const d = data as Record<string, unknown>;
  if (typeof d['text'] !== 'string' || typeof d['base'] !== 'string' || typeof d['started'] !== 'string') {
    return undefined;
  }
  if (d['kind'] !== 'connector' && d['kind'] !== 'library') {
    return undefined;
  }
  const draft: Draft = { text: d['text'], base: d['base'], started: d['started'], kind: d['kind'] };
  if (typeof d['protocol'] === 'string') {
    draft.protocol = d['protocol'];
  }
  if (d['isNew'] === true) {
    draft.isNew = true;
  }
  const source = d['source'] as Record<string, unknown> | undefined;
  if (source && typeof source === 'object' && typeof source['entryId'] === 'string' && typeof source['name'] === 'string') {
    draft.source = { entryId: source['entryId'], name: source['name'] };
  }
  if (typeof d['uploaded'] === 'string') {
    draft.uploaded = d['uploaded'];
  }
  return draft;
}

/**
 * What stays of a file's draft once its declaration has been removed: a change made while the
 * removal ran (Remove declaration is offered only without one) becomes a new file, which Install
 * declares again. None when there was no change.
 */
export function draftAfterRemoval(draft: Draft | undefined): Draft | undefined {
  return draft ? { ...draft, base: '', isNew: true } : undefined;
}

/** Whether the gateway's content is known and is no longer the one the edit started from. */
export function movedOn(draft: Draft, current: string | undefined): boolean {
  return !draft.isNew && current !== undefined && current !== draft.base;
}
