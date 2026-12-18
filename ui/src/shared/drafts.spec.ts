import { type Draft, type DraftStorage, DraftStore, draftAfterRemoval, movedOn } from './drafts';

/** localStorage as a Map. */
class MemoryStorage implements DraftStorage {
  readonly items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

/** A storage that refuses everything, as in some private windows. */
class BrokenStorage implements DraftStorage {
  get length(): number {
    throw new Error('SecurityError');
  }
  key(): string | null {
    throw new Error('SecurityError');
  }
  getItem(): string | null {
    throw new Error('SecurityError');
  }
  setItem(): void {
    throw new Error('QuotaExceededError');
  }
  removeItem(): void {
    throw new Error('SecurityError');
  }
}

const SCOPE = { tenant: 't100', user: 'pat@example.com' };
const TYPE = 'tedge-dot-opcua-pump';
const draft = (text: string, base = 'measurement = "flow"\n', extra: Partial<Draft> = {}): Draft => ({
  text,
  base,
  started: '2026-12-12T09:00:00.000Z',
  kind: 'connector',
  ...extra,
});

describe('DraftStore', () => {
  it('keeps a draft per gateway and type', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage, SCOPE);
    const changed = draft('measurement = "flowRate"\n', undefined, { source: { entryId: '42', name: 'Pump, hall 2' } });
    store.set('7081', TYPE, changed);
    expect(store.get('7081', TYPE)).toEqual(changed);
    expect(store.get('7082', TYPE)).toBeUndefined();
    expect([...storage.items.keys()]).toEqual(['tdot-draft:t100:pat%40example.com:7081:tedge-dot-opcua-pump']);
    // A reload: a new store on the same storage.
    expect(new DraftStore(storage, SCOPE).get('7081', TYPE)).toEqual(changed);
  });

  it('keeps the name of an uploaded file over a reload', () => {
    const storage = new MemoryStorage();
    const uploaded = draft('measurement = "flowRate"\n', undefined, { uploaded: 'press.toml' });
    new DraftStore(storage, SCOPE).set('7081', TYPE, uploaded);
    expect(new DraftStore(storage, SCOPE).get('7081', TYPE)).toEqual(uploaded);
  });

  it('keeps drafts apart by tenant and user', () => {
    const storage = new MemoryStorage();
    new DraftStore(storage, SCOPE).set('7081', TYPE, draft('a'));
    expect(new DraftStore(storage, { ...SCOPE, user: 'sam' }).get('7081', TYPE)).toBeUndefined();
    expect(new DraftStore(storage, { ...SCOPE, tenant: 't200' }).all('7081').size).toBe(0);
  });

  it('drops a draft that equals the gateway content, unless the file is new', () => {
    const store = new DraftStore(new MemoryStorage(), SCOPE);
    store.set('7081', TYPE, draft('b'));
    store.set('7081', TYPE, draft('base', 'base'));
    expect(store.get('7081', TYPE)).toBeUndefined();
    const added = draft('', '', { isNew: true });
    store.set('7081', 'tedge-dot-line2-press', added);
    expect(store.get('7081', 'tedge-dot-line2-press')).toEqual(added);
  });

  it('drops a draft', () => {
    const store = new DraftStore(new MemoryStorage(), SCOPE);
    store.set('7081', TYPE, draft('b'));
    store.drop('7081', TYPE);
    expect(store.get('7081', TYPE)).toBeUndefined();
  });

  it('lists the drafts of one gateway by type', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage, SCOPE);
    store.set('7081', TYPE, draft('a'));
    store.set('7081', 'tedge-dot-points.modbus.energy-meter', draft('b', 'c', { kind: 'library', protocol: 'modbus' }));
    store.set('70811', TYPE, draft('other gateway'));
    storage.setItem('unrelated', 'x');
    const all = store.all('7081');
    expect([...all.keys()].sort()).toEqual(['tedge-dot-opcua-pump', 'tedge-dot-points.modbus.energy-meter']);
    expect(all.get('tedge-dot-points.modbus.energy-meter')?.protocol).toBe('modbus');
  });

  it('ignores values that are not drafts', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage, SCOPE);
    const key = (type: string) => `tdot-draft:t100:pat%40example.com:7081:${type}`;
    storage.setItem(key('tedge-dot-a'), '{not json');
    storage.setItem(key('tedge-dot-b'), JSON.stringify({ text: 'x', base: 'y', started: 'z', kind: 'other' }));
    storage.setItem(key('tedge-dot-c'), JSON.stringify({ text: 1, base: 'y', started: 'z', kind: 'connector' }));
    storage.setItem(key('tedge-dot-d'), 'null');
    expect(store.get('7081', 'tedge-dot-a')).toBeUndefined();
    expect(store.get('7081', 'tedge-dot-b')).toBeUndefined();
    expect(store.all('7081').size).toBe(0);
  });

  it('keeps drafts for the page when the storage refuses', () => {
    const store = new DraftStore(new BrokenStorage(), SCOPE);
    expect(() => store.set('7081', TYPE, draft('a'))).not.toThrow();
    expect(store.get('7081', TYPE)?.text).toBe('a');
    expect([...store.all('7081').keys()]).toEqual([TYPE]);
    expect(() => store.drop('7081', TYPE)).not.toThrow();
    expect(store.get('7081', TYPE)).toBeUndefined();
  });

  it('does not let an older stored value hide a newer one the storage refused', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage, SCOPE);
    store.set('7081', TYPE, draft('old'));
    storage.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    store.set('7081', TYPE, draft('new'));
    expect(store.get('7081', TYPE)?.text).toBe('new');
    expect(store.all('7081').get(TYPE)?.text).toBe('new');
  });
});

describe('movedOn', () => {
  it('is true when the gateway content is known and differs from the base', () => {
    expect(movedOn(draft('x', 'a'), 'b')).toBe(true);
    expect(movedOn(draft('x', 'a'), 'a')).toBe(false);
    expect(movedOn(draft('x', 'a'), undefined)).toBe(false);
  });

  it('is false for a new file', () => {
    expect(movedOn(draft('x', '', { isNew: true }), 'something')).toBe(false);
  });
});

describe('draftAfterRemoval', () => {
  it('keeps a change made during the removal as a new file', () => {
    const change: Draft = { text: '[connector]\nprotocol = "opcua"\n', base: 'cached', started: '2026-12-18T12:00:00.000Z', kind: 'connector', source: { entryId: '7', name: 'Line 2' } };
    expect(draftAfterRemoval(change)).toEqual({ ...change, base: '', isNew: true });
  });

  it('keeps nothing without a change', () => {
    expect(draftAfterRemoval(undefined)).toBeUndefined();
  });
});
