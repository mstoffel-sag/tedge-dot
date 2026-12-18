/**
 * The address of a point that overrides a library's. An address counts as a whole (contract §3.4):
 * with one of its own, nothing of the library's is left. So the first field that is changed starts
 * from the library's address, a field that is emptied takes the library's value again, and an
 * address that says nothing new goes out of the file.
 *
 * In OPC UA the two can be numbered differently: the library's node IDs in the library's namespace
 * table, the point's own in the device's (OPC UA connector spec §3.9).
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import { type Config, getAt, setAt } from '../generated/config-builder';
import { addressFaults, namingKeys, otherForms } from './address-check';
import { type LibraryCatalog } from './libraries';
import { translateNodeId, translatePoint } from './namespace-points';
import { deviceRows } from './points-model';
import { sameConfig } from './toml-write';

const isTable = (value: unknown): value is Config => typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
const tableOf = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.map(String) : undefined);
/** One trap is written as a text or as a list of one. */
const same = (a: unknown, b: unknown) => sameConfig(Array.isArray(a) && a.length === 1 ? a[0] : a, Array.isArray(b) && b.length === 1 ? b[0] : b);

/** The point whose address is edited, and what its library has for it. */
export interface OverriddenAddress {
  protocol: string;
  /** The device's index and the point's path. */
  device: number;
  path: string;
  /** The library's address, and the namespace table it is numbered in. */
  address: Config;
  namespaces?: readonly string[];
  catalog?: LibraryCatalog;
}

/** The namespace table of the library a device's point has its address from: the last one that gives it. */
export function libraryNamespaces(config: Config, device: number, id: unknown, protocol: string, catalog: LibraryCatalog | undefined): string[] | undefined {
  return typeof id === 'string' ? libraryTables(config, device, protocol, catalog).get(id) : undefined;
}

/**
 * For each point ID that a library of device `device` gives an address, the namespace table of the
 * last such library (undefined where it has none): one pass over the libraries, for all points.
 */
export function libraryTables(config: Config, device: number, protocol: string, catalog: LibraryCatalog | undefined): Map<string, string[] | undefined> {
  const refs: unknown = getAt(config, `/device/${device}/points_from`);
  const out = new Map<string, string[] | undefined>();
  for (const ref of Array.isArray(refs) ? refs : []) {
    const library = catalog?.get(protocol, String(ref))?.config;
    const points: unknown = library?.['point'];
    const table = tableOf(library?.['library']?.namespaces);
    for (const p of Array.isArray(points) ? (points as Config[]) : []) {
      if (typeof p?.['id'] === 'string' && p['address'] !== undefined) {
        out.set(p['id'], table);
      }
    }
  }
  return out;
}

/** An address in another numbering; one that its own table doesn't cover stays as it is. */
function translated(address: Config, from: readonly string[], to: string[]): Config {
  const table = [...to];
  try {
    const next = translatePoint({ address }, from, table)['address'] as Config;
    if (Number.isInteger(next['namespace'])) {
      next['namespace'] = Number(/^ns=(\d+);/.exec(translateNodeId(`ns=${next['namespace']};i=0`, from, table))?.[1] ?? 0);
    }
    to.splice(0, to.length, ...table);
    return next;
  } catch {
    return address;
  }
}

/** Whether an address names a namespace by its number, other than OPC UA's own. */
const isNumbered = (address: unknown): boolean =>
  isTable(address) && (['node_id', 'object_id', 'method_id'].some(key => /^ns=[1-9]/.test(String(address[key] ?? ''))) || Number(address['namespace'] ?? 0) > 0);

/** The library's address as the device's own points are numbered, and the device's table with what it lacks. */
function inDevice(config: Config, of: OverriddenAddress): { address: Config; table?: string[] } {
  const table = tableOf(getAt(config, `/device/${of.device}/protocol_address/namespaces`));
  if (of.protocol !== 'opcua' || !of.namespaces || !isNumbered(of.address)) {
    return { address: of.address, table };
  }
  if (table) {
    return { address: translated(of.address, of.namespaces, table), table };
  }
  // Without a table, the device's own points have the server's numbers, which no one knows here. The
  // library's table can be the device's as long as no other point depends on those.
  const tables = libraryTables(config, of.device, of.protocol, of.catalog);
  const others = deviceRows(config, of.device, of.catalog).some(
    row => row.path !== of.path && isNumbered(row.point['address']) && (row.own?.['address'] !== undefined || !tables.get(row.id))
  );
  return { address: of.address, table: others ? undefined : [...of.namespaces] };
}

/**
 * The config after the address field `key` was set in `next`, which was `before`: with the rest of
 * the library's address, when the point had none of its own, with the library's value for a field
 * that was emptied, and without an address that has nothing but what the library's has. `start` is
 * the file as the drawer opened it: what it had there stays, and the namespaces that only this
 * address needed go with it.
 */
export function withOverriddenAddress(next: Config, before: Config, start: Config, key: string, of: OverriddenAddress): Config {
  const at = `${of.path}/address`;
  const tableAt = `/device/${of.device}/protocol_address/namespaces`;
  const library = inDevice(next, of);
  const own: unknown = getAt(next, at);
  let keys: string[] = [];
  if (getAt(before, at) === undefined) {
    keys = keysBeside(key, library.address, of.protocol);
  } else if (isTable(own) && own[key] === undefined) {
    keys = keysBack(key, own, getAt(start, at), of.protocol);
  }
  const kept = Object.fromEntries(Object.entries(library.address).filter(([k]) => keys.includes(k)));
  let config = next;
  if (Object.keys(kept).length) {
    config = setAt(next, at, { ...structuredClone(kept), ...getAt(next, at) });
    if (isNumbered(kept) && !sameConfig(library.table, getAt(next, tableAt))) {
      config = setAt(config, tableAt, library.table);
    }
  }
  return withoutRepeated(config, start, of, address => Object.entries(address).every(([k, value]) => same(value, library.address[k])));
}

/** What goes along from the library when `key` is the first field of the address that is set: all but the other ways to name the point. */
function keysBeside(key: string, library: Config, protocol: string): string[] {
  return Object.keys(library).filter(k => k !== key && !otherForms(protocol, key).includes(k));
}

/**
 * What comes back from the library when `key` was emptied in the point's `own` address: its value
 * for the key, or its way to name the point when nothing names it any more. Nothing while another
 * way is in use, or when the file had the address without the key (`first`) and it needs none.
 */
function keysBack(key: string, own: Config, first: unknown, protocol: string): string[] {
  if (sameConfig(own, first)) {
    return [];
  }
  const names = namingKeys(protocol);
  const isSet = (k: string) => own[k] !== undefined;
  if (names.includes(key) && !names.some(isSet)) {
    return names;
  }
  const wasWithout = isTable(first) && first[key] === undefined && !addressFaults(protocol, own).some(f => f.key === key);
  return wasWithout || otherForms(protocol, key).some(isSet) ? [] : [key];
}

/** The config after Browse gave the point the address of a node: without it, when the library has the same. */
export function withBrowsedAddress(next: Config, start: Config, of: OverriddenAddress): Config {
  const library = inDevice(next, of).address;
  return withoutRepeated(next, start, of, address => sameConfig(address, library));
}

function withoutRepeated(config: Config, start: Config, of: OverriddenAddress, isLibrarys: (address: Config) => boolean): Config {
  const address: unknown = getAt(config, `${of.path}/address`);
  const first: unknown = getAt(start, `${of.path}/address`);
  if ((isTable(address) && !isLibrarys(address)) || (first !== undefined && sameConfig(address, first))) {
    return config;
  }
  const tableAt = `/device/${of.device}/protocol_address/namespaces`;
  return setAt(setAt(config, `${of.path}/address`, undefined), tableAt, getAt(start, tableAt));
}
