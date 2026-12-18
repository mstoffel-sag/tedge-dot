/**
 * The rows of the points table: a device's own points and the points it inherits from its point
 * libraries, in the order the gateway resolves them, with what each becomes in Cumulocity, its
 * address in a few characters, the counts of the kind filters and the search; and the edits on
 * the table: deleting points and overriding an inherited one.
 *
 * Resolution is libraries.ts's (`resolveDevice`, `mergePoint`), which follows tedge-dot's own
 * (contract §3.4, impl/rust/crates/sdk/src/library.rs): the libraries in the order the device
 * lists them, then the device's own points, where a point whose id exists patches it in place.
 * The address forms follow the connector specs (doc/connectors/, site/src/data/protocols.json).
 */
import { type Config, getAt, setAt } from '../generated/config-builder';
import { type InheritedPoint, type LibraryCatalog, mergePoint, resolveDevice } from './libraries';
import { translatePoint } from './namespace-points';
import { KIND_ORDER, type PointKind, isMethod, kindsOf } from './point-meta';

export interface PointRow {
  /** Unique in the table: `own:<index>` or `lib:<library>:<id>`. */
  key: string;
  id: string;
  /** The point as the device gets it: an override is the library point patched by the own point (mergePoint). */
  point: Config;
  /** JSON pointer of the own point (`/device/0/point/3`, or `/point/3` in a library); undefined for an inherited row. */
  path?: string;
  /** Index in the own `point` array. */
  index?: number;
  inherited: boolean;
  /** The library an inherited row comes from, or the library an own point overrides. */
  library?: string;
  overrides: boolean;
  kinds: PointKind[];
  /**
   * The address in a few characters: `holding 7 (2)`, `ns=2;s=Flow`, `1.3.6.1.2.1.1.3.0`,
   * `trap 1.3.6.1.6.3.1.1.5.3`, `EngineData.EngineSpeed`, `method ns=2;s=Start`.
   */
  address: string;
  /** `enabled = false`. */
  disabled: boolean;
  name?: string;
  /** The own point as the file holds it (for an override, only what it patches); undefined for an inherited row. */
  own?: Config;
  /** For an inherited or overriding row: the library point, resolved over every library the device lists. */
  libraryPoint?: Config;
}

/** A filter of the points table: a kind, or `none` for the points that become nothing (Not sent). */
export type KindFilter = PointKind | 'none';

/** The filters in the order the table shows them: the kinds, then Not sent. */
export const FILTER_ORDER: readonly KindFilter[] = [...KIND_ORDER, 'none'];

const isTable = (value: unknown): value is Config =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
const tableOf = (value: unknown): Config => (isTable(value) ? value : {});
const pointsOf = (table: Config | undefined): unknown[] => (Array.isArray(table?.['point']) ? table['point'] : []);
const devicesOf = (config: Config): unknown[] => (Array.isArray(config['device']) ? config['device'] : []);
/** A string or a number as text, else undefined. */
const textOf = (value: unknown): string | undefined =>
  (typeof value === 'string' && value !== '') || typeof value === 'number' ? String(value) : undefined;

// --- addresses --------------------------------------------------------------------------------

/** `table address`, then `.bit` or `.first-last` for a bit field, then `(count)` for more than one register. */
function modbusAddress(a: Config): string {
  let text = [textOf(a['table']), textOf(a['address'])].filter(Boolean).join(' ');
  const start = a['start_bit'];
  if (typeof start === 'number') {
    const bits = typeof a['bit_count'] === 'number' ? a['bit_count'] : 1;
    text += bits > 1 ? `.${start}-${start + bits - 1}` : `.${start}`;
  }
  if (typeof a['count'] === 'number' && a['count'] > 1) {
    text += ` (${a['count']})`;
  }
  return text;
}

/** The node id (or `ns=<namespace>;s=|i=<identifier>`), an array element as `[n]`, a structure field after `›`. */
function opcuaAddress(a: Config): string {
  let node = textOf(a['node_id']) ?? '';
  if (!node && a['identifier'] !== undefined) {
    const id = `${typeof a['identifier'] === 'number' ? 'i' : 's'}=${a['identifier']}`;
    node = typeof a['namespace'] === 'number' && a['namespace'] > 0 ? `ns=${a['namespace']};${id}` : id;
  }
  if (typeof a['index'] === 'number') {
    node += `[${a['index']}]`;
  }
  const field = textOf(a['field']);
  return field ? `${node} › ${field}` : node;
}

/** An object's OID; a trap point as `trap <OIDs>`, and a varbind of it with its OID after `›`. */
function snmpAddress(a: Config): string {
  const traps = (Array.isArray(a['trap']) ? a['trap'] : [a['trap']]).filter((t: unknown) => typeof t === 'string' && t);
  const oid = textOf(a['oid']);
  if (!traps.length) {
    return oid ?? '';
  }
  return `trap ${traps.join(', ')}${oid ? ` › ${oid}` : ''}`;
}

/** CANopen: the object's index in hex and its subindex, `0x6041:0`. */
function canopenAddress(a: Config): string {
  if (typeof a['index'] !== 'number') {
    return [textOf(a['index']), textOf(a['subindex'])].filter(Boolean).join(':');
  }
  const index = `0x${a['index'].toString(16).toUpperCase().padStart(4, '0')}`;
  return typeof a['subindex'] === 'number' ? `${index}:${a['subindex']}` : index;
}

/** PROFIBUS: `direction byte`, then `.bit` or `.first-last` for a bit field. */
function profibusAddress(a: Config): string {
  let text = [textOf(a['direction']), textOf(a['byte_offset'])].filter(Boolean).join(' ');
  const bit = a['bit_offset'];
  if (typeof bit === 'number') {
    const bits = typeof a['bit_count'] === 'number' ? a['bit_count'] : 1;
    text += bits > 1 ? `.${bit}-${bit + bits - 1}` : `.${bit}`;
  }
  return text;
}

/** Any other protocol's address: its values in order, lists joined with commas. */
function genericAddress(a: Config): string {
  return Object.values(a)
    .map(v => (Array.isArray(v) ? v.map(textOf).filter(Boolean).join(', ') : textOf(v)))
    .filter(Boolean)
    .join(' ');
}

/** The point's address in a few characters, as the table shows it and the search matches it. */
export function pointAddress(protocol: string, point: Config): string {
  const a = tableOf(point?.['address']);
  if (isMethod(point)) {
    const method = protocol === 'opcua' ? (textOf(a['method_id']) ?? textOf(a['object_id'])) : genericAddress(a);
    return method ? `method ${method}` : 'method';
  }
  switch (protocol) {
    case 'modbus':
      return modbusAddress(a);
    case 'opcua':
      return opcuaAddress(a);
    case 'snmp':
      return snmpAddress(a);
    case 'canbus':
      return [textOf(a['message_name']), textOf(a['signal_name'])].filter(Boolean).join('.');
    case 'canopen':
      return canopenAddress(a);
    case 'profibus':
      return profibusAddress(a);
    case 'aveva-pi':
      return textOf(a['tag']) ?? textOf(a['path']) ?? textOf(a['web_id']) ?? '';
    default:
      return genericAddress(a);
  }
}

// --- rows -------------------------------------------------------------------------------------

/** A row of `point`, with what the point itself decides: id, kinds, address, disabled, name. */
function rowOf(protocol: string, key: string, point: Config, rest: Partial<PointRow>): PointRow {
  const id = point['id'];
  const name = point['name'];
  return {
    key,
    id: typeof id === 'string' ? id : String(id ?? ''),
    point,
    inherited: false,
    overrides: false,
    kinds: kindsOf(point),
    address: pointAddress(protocol, point),
    disabled: point['enabled'] === false,
    ...(typeof name === 'string' && name ? { name } : {}),
    ...rest,
  };
}

/** A device's or library's own point at `index`, overriding `inherited` when it has its id. */
function ownRow(protocol: string, point: Config, index: number, path: string, inherited?: InheritedPoint): PointRow {
  if (!inherited) {
    return rowOf(protocol, `own:${index}`, point, { path, index, own: point });
  }
  return rowOf(protocol, `own:${index}`, mergePoint(inherited.point, point), {
    path,
    index,
    own: point,
    library: inherited.library,
    overrides: true,
    libraryPoint: inherited.point,
  });
}

/**
 * Rows in the order the gateway resolves: library points (an override in its library point's
 * place), then the device's own new points. Without a catalog, only own points. An own point that
 * repeats the id of an earlier one (a problem the checks report) follows the new points.
 */
export function deviceRows(config: Config, d: number, catalog: LibraryCatalog | undefined): PointRow[] {
  const device = devicesOf(config)[d];
  if (!isTable(device)) {
    return [];
  }
  const protocol = String(config['connector']?.['protocol'] ?? '');
  const own = pointsOf(device);
  const path = (p: number) => `/device/${d}/point/${p}`;
  if (!catalog) {
    return own.flatMap((point, p) => (isTable(point) ? [ownRow(protocol, point, p, path(p))] : []));
  }

  // Every library point, overridden or not, in order: the device without its own points.
  const library = resolveDevice({ ...device, point: [] }, protocol, catalog).inherited;
  const byId = new Map<string, number>();
  library.forEach((l, i) => {
    const id = l.point['id'];
    if (typeof id === 'string' && !byId.has(id)) {
      byId.set(id, i);
    }
  });
  // The first own point of an id takes its library point's place.
  const placed = new Map<number, number>();
  own.forEach((point, p) => {
    const at = isTable(point) && typeof point['id'] === 'string' ? byId.get(point['id']) : undefined;
    if (at !== undefined && !placed.has(at)) {
      placed.set(at, p);
    }
  });
  const claimed = new Set(placed.values());

  const rows = library.map((l, i): PointRow => {
    const p = placed.get(i);
    if (p !== undefined) {
      return ownRow(protocol, own[p] as Config, p, path(p), l);
    }
    const id = l.point['id'];
    const key = typeof id === 'string' ? `lib:${l.library}:${id}` : `lib:${l.library}:#${i}`;
    return rowOf(protocol, key, l.point, { inherited: true, library: l.library, libraryPoint: l.point });
  });
  own.forEach((point, p) => {
    if (isTable(point) && !claimed.has(p)) {
      const at = typeof point['id'] === 'string' ? byId.get(point['id']) : undefined;
      rows.push(ownRow(protocol, point, p, path(p), at === undefined ? undefined : library[at]));
    }
  });
  return rows;
}

/** The rows of a point library: its own points, in its order. */
export function libraryRows(library: Config): PointRow[] {
  const protocol = String(library['library']?.['protocol'] ?? '');
  return pointsOf(library).flatMap((point, p) => (isTable(point) ? [ownRow(protocol, point, p, `/point/${p}`)] : []));
}

// --- filters and search -----------------------------------------------------------------------

/** The number of rows of each kind, and under `none` the rows that become nothing (Not sent). */
export function kindCounts(rows: readonly PointRow[]): Record<KindFilter, number> {
  const counts: Record<KindFilter, number> = { measurement: 0, alarm: 0, event: 0, parameter: 0, method: 0, none: 0 };
  for (const row of rows) {
    if (!row.kinds.length) {
      counts.none++;
    }
    for (const kind of row.kinds) {
      counts[kind]++;
    }
  }
  return counts;
}

/** What the search looks in: id, name and address, on lines of their own so that no text spans two. */
export function searchText(row: Pick<PointRow, 'id' | 'name' | 'address'>): string {
  return [row.id, row.name, row.address].filter(Boolean).join('\n');
}

/** Whether the grid's search shows the row: its text contains `term`, whatever the case. */
export function matchesSearch(row: PointRow, term: string): boolean {
  return searchText(row).toLowerCase().includes(term.toLowerCase());
}

/** The rows of `kind` (all for undefined, Not sent for `none`) that match the search. */
export function filterRows(rows: readonly PointRow[], kind: KindFilter | undefined, term: string): PointRow[] {
  return rows.filter(
    row => (kind === undefined || (kind === 'none' ? !row.kinds.length : row.kinds.includes(kind))) && matchesSearch(row, term)
  );
}

// --- edits ------------------------------------------------------------------------------------

/** The most points a confirmation names; the others it counts. */
const NAMED = 8;

/** The ids as a list: "a", "a and b", "a, b and 3 more". */
function listed(rows: readonly PointRow[]): string {
  const names = rows.slice(0, rows.length > NAMED ? NAMED : undefined).map(r => r.id || 'a point without an id');
  const last = rows.length > names.length ? `${rows.length - names.length} more` : names.pop()!;
  return names.length ? `${names.join(', ')} and ${last}` : last;
}

/** What Delete says before it removes the own points among `rows` from `place`; inherited ones stay. */
export function removalText(rows: readonly PointRow[], place: string): string {
  const own = rows.filter(r => !r.inherited);
  const inherited = rows.filter(r => r.inherited);
  const leave = `${listed(own)} ${own.length === 1 ? 'leaves' : 'leave'} ${place}.`;
  return inherited.length ? `${leave} ${listed(inherited)} ${inherited.length === 1 ? 'stays' : 'stay'}, from a library.` : leave;
}

/** `table` without the points at `indexes`, in one edit; without points it loses its `point` key. */
function withoutPointsOf(table: Config, indexes: readonly number[]): Config {
  const points = pointsOf(table);
  const drop = new Set(indexes);
  if (!points.some((_, i) => drop.has(i))) {
    return table;
  }
  const kept = points.filter((_, i) => !drop.has(i));
  const next: Config = { ...table };
  if (kept.length) {
    next['point'] = kept;
  } else {
    delete next['point'];
  }
  return next;
}

/** Device d without the own points at `indexes` (one edit; a device without points loses its `point` key). */
export function withoutPoints(config: Config, d: number, indexes: readonly number[]): Config {
  const devices = devicesOf(config);
  const device = devices[d];
  if (!isTable(device)) {
    return config;
  }
  const next = withoutPointsOf(device, indexes);
  return next === device ? config : { ...config, device: devices.map((dev, i) => (i === d ? next : dev)) };
}

/** A point library without its points at `indexes`, in one edit. */
export function withoutLibraryPoints(library: Config, indexes: readonly number[]): Config {
  return withoutPointsOf(library, indexes);
}

/** Device d with `points` after its own ones, in one edit. */
export function withNewPoints(config: Config, d: number, points: readonly Config[]): Config {
  const device = devicesOf(config)[d];
  return isTable(device) && points.length ? setAt(config, `/device/${d}/point`, [...pointsOf(device), ...structuredClone(points)]) : config;
}

/** A point library with `points` after its own ones, in one edit. */
export function withNewLibraryPoints(library: Config, points: readonly Config[]): Config {
  return points.length ? setAt(library, '/point', [...pointsOf(library), ...structuredClone(points)]) : library;
}

/**
 * Device `d`, or the library without `d`, with `points` from a namespace file after its own ones,
 * in one edit. The points are numbered as the scan's table `scan`: they are written in the numbering
 * of the device's or library's table, which gets the namespaces it lacks at its end. Without a
 * table, it gets the scan's, whose numbers are the server's, as those of its points are.
 */
export function withScannedPoints(config: Config, d: number | undefined, points: readonly Config[], scan: readonly string[]): Config {
  if (!points.length || (d !== undefined && !isTable(devicesOf(config)[d]))) {
    return config;
  }
  const pointsAt = d === undefined ? '/point' : `/device/${d}/point`;
  const tableAt = d === undefined ? '/library/namespaces' : `/device/${d}/protocol_address/namespaces`;
  const table = namespaceTable(config, d);
  const to = [...(table ?? scan)];
  const added = table ? points.map(p => translatePoint(p, scan, to)) : structuredClone([...points]);
  const own: unknown = getAt(config, pointsAt);
  const next = setAt(config, pointsAt, [...(Array.isArray(own) ? own : []), ...added]);
  return table && to.length === table.length ? next : setAt(next, tableAt, to);
}

/** The namespace table of device d, or of the library without d; undefined when there is none. */
export function namespaceTable(config: Config, d: number | undefined): string[] | undefined {
  const table: unknown = getAt(config, d === undefined ? '/library/namespaces' : `/device/${d}/protocol_address/namespaces`);
  return Array.isArray(table) ? table.map(String) : undefined;
}

/** The names device d lists in `points_from`, in order. */
export function libraryRefs(config: Config, d: number): string[] {
  const device = devicesOf(config)[d];
  const refs = isTable(device) ? device['points_from'] : undefined;
  return Array.isArray(refs) ? refs.map(String) : [];
}

/** Device d with the library `name` last in its `points_from`, as Device settings add one. */
export function withLibraryRef(config: Config, d: number, name: string): Config {
  const refs = libraryRefs(config, d);
  return isTable(devicesOf(config)[d]) && !refs.includes(name) ? setAt(config, `/device/${d}/points_from`, [...refs, name]) : config;
}

/**
 * What another library changes at a point the device has already, by id: the device's own point
 * goes on top of the new library's, and the new library's on top of an earlier library's
 * (contract §3.4).
 */
export function libraryClashes(rows: readonly PointRow[]): Map<string, string> {
  return new Map(rows.map(r => [r.id, r.inherited ? `Changes the point of ${r.library}` : "Overridden by the device's own"]));
}

/**
 * Override: a new own point `{ id }` at the end of device d; returns the config and the new point's
 * index. It patches nothing yet, so the device gets the library point as before. When the device
 * already has a point of that id, the config stays as it is and the index is that point's; -1 when
 * there is no device d.
 */
export function overridePoint(config: Config, d: number, id: string): { config: Config; index: number } {
  const device = devicesOf(config)[d];
  if (!isTable(device)) {
    return { config, index: -1 };
  }
  const points = pointsOf(device);
  const existing = points.findIndex(p => isTable(p) && p['id'] === id);
  if (existing >= 0) {
    return { config, index: existing };
  }
  return { config: setAt(config, `/device/${d}/point/${points.length}`, { id }), index: points.length };
}
