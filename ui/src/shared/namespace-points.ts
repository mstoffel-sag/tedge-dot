/**
 * From a namespace file to points: which proposed points are ticked, the ID the user gave them,
 * which nodes a device reads already, and the namespace numbering they land in.
 *
 * A proposed point is addressed by its key `<node id>#<n>`: the n-th point of that node (a
 * structure proposes one per field). Points are matched with a target's by their address, read
 * through each side's namespace table, so `ns=2;s=X` in the file and `ns=4;s=X` in a library
 * with another table are the same node.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import type { Config } from '../generated/config-builder';
import { type NamespaceIndex, type NamespaceNode, subtree } from './namespace-file';
import { emitLibraryToml } from './toml-write';

const OPCUA_NS = 'http://opcfoundation.org/UA/';

/** What the user changed on a ticked point: its ID. Unset, the point keeps the proposed one. */
export interface PointChange {
  id?: string;
}

/** Checked point keys and the changes made to them. */
export type Selection = ReadonlyMap<string, PointChange>;

export function pointKey(nodeId: string, n: number): string {
  return `${nodeId}#${n}`;
}

export function nodeOfKey(key: string): string {
  return key.slice(0, key.lastIndexOf('#'));
}

const NO_KEYS: readonly string[] = [];

/** A file's tree as arrays by place in tree order, where a node's subtree is the places from its own up to `end`. */
interface FlatTree {
  at: Map<string, number>;
  nodes: NamespaceNode[];
  parent: Int32Array;
  end: Int32Array;
  keys: (readonly string[])[];
  /** The place of the `Server` object, or -1. */
  server: number;
}

const FLAT = new WeakMap<NamespaceIndex, FlatTree>();

/**
 * The tree as arrays, made once per file: a tick on a folder walks 200 000 nodes, and in arrays,
 * with each key made and hashed once, that takes a fraction of the time maps and new keys take.
 */
function flat(index: NamespaceIndex): FlatTree {
  let tree = FLAT.get(index);
  if (!tree) {
    const n = index.order.length;
    const at = new Map<string, number>();
    index.order.forEach((id, i) => at.set(id, i));
    const nodes = index.order.map(id => index.byId.get(id)!);
    const parent = new Int32Array(n);
    const end = new Int32Array(n);
    for (let i = n - 1; i >= 0; i--) {
      const up = nodes[i].parent;
      parent[i] = up === undefined ? -1 : (at.get(up) ?? -1);
      end[i] = Math.max(end[i], i + 1);
      if (parent[i] >= 0) {
        end[parent[i]] = Math.max(end[parent[i]], end[i]);
      }
    }
    const keys = nodes.map(node => (node.points?.length ? node.points.map((_, k) => pointKey(node.id, k)) : NO_KEYS));
    tree = { at, nodes, parent, end, keys, server: at.get(SERVER_OBJECT) ?? -1 };
    FLAT.set(index, tree);
  }
  return tree;
}

/** The keys of the points proposed for one node. */
export function pointKeysOf(index: NamespaceIndex, nodeId: string): readonly string[] {
  const tree = flat(index);
  const i = tree.at.get(nodeId);
  if (i !== undefined) {
    return tree.keys[i];
  }
  return (index.byId.get(nodeId)?.points ?? []).map((_, n) => pointKey(nodeId, n));
}

/**
 * OPC UA's `Server` object (Part 5): the server's own diagnostics, capabilities and state, which
 * a tick on a folder above it doesn't take.
 */
export const SERVER_OBJECT = 'i=2253';

/** Whether a node is the `Server` object or below it. */
export function inServerObject(index: NamespaceIndex, nodeId: string): boolean {
  for (let at: string | undefined = nodeId; at !== undefined; at = index.byId.get(at)?.parent) {
    if (at === SERVER_OBJECT) {
      return true;
    }
  }
  return false;
}

/** The ids of a node and those below it, without the `Server` object's when the node is above it. */
function takenSubtree(index: NamespaceIndex, nodeId: string): string[] {
  const below = subtree(index, nodeId);
  if (!index.byId.has(SERVER_OBJECT) || inServerObject(index, nodeId)) {
    return below;
  }
  const server = new Set(subtree(index, SERVER_OBJECT));
  return below.filter(id => !server.has(id));
}

/**
 * The points ticking a node takes: a variable's or method's own; for an object, the points of the
 * variables below it, not its methods, which are actions to pick one by one. An object with
 * nothing but methods below it takes those. Above the `Server` object, its points are left out.
 */
export function pointKeysTaken(index: NamespaceIndex, nodeId: string): readonly string[] {
  const nodeClass = index.byId.get(nodeId)?.node_class;
  if (nodeClass === 'Variable' || nodeClass === 'Method') {
    return pointKeysOf(index, nodeId);
  }
  const tree = flat(index);
  const i = tree.at.get(nodeId);
  if (i !== undefined) {
    const skip = tree.server > i && tree.server < tree.end[i] ? tree.server : -1;
    const values: string[] = [];
    const methods: string[] = [];
    for (let j = i; j < tree.end[i]; j++) {
      if (j === skip) {
        j = tree.end[skip] - 1;
        continue;
      }
      for (const key of tree.keys[j]) {
        (tree.nodes[j].node_class === 'Method' ? methods : values).push(key);
      }
    }
    return values.length ? values : methods;
  }
  const below = takenSubtree(index, nodeId);
  const variables = below.filter(id => index.byId.get(id)?.node_class !== 'Method').flatMap(id => pointKeysOf(index, id));
  return variables.length ? variables : below.flatMap(id => pointKeysOf(index, id));
}

/** Whether a point is a method (`access = "call_method"`), which takes no value settings. */
export function isMethodPoint(point: Config | undefined): boolean {
  return point?.['access'] === 'call_method';
}

/** The order point keys are written in, as the docs and packaged files write them. */
const KEY_ORDER = ['id', 'name', 'description', 'datatype', 'access', 'unit', 'subscribe', 'poll_interval', 'sampling_interval', 'address', 'map', 'meta'];

/**
 * A point with its keys in the order files are written in; others keep their order after those.
 * opcua-scan's JSON lists keys alphabetically, which would put `address` first.
 */
export function orderPointKeys(point: Config): Config {
  const known = KEY_ORDER.filter(k => k in point);
  const rest = Object.keys(point).filter(k => !KEY_ORDER.includes(k));
  return Object.fromEntries([...known, ...rest].map(k => [k, point[k]]));
}

/** The point a key stands for, as proposed, in the file's namespace numbering. */
export function proposedPoint(index: NamespaceIndex, key: string): Config | undefined {
  const node = index.byId.get(nodeOfKey(key));
  const n = Number(key.slice(key.lastIndexOf('#') + 1));
  const point = node?.points?.[n];
  if (!point) {
    return undefined;
  }
  // Some servers set a node's Description to its name, which says nothing about the point.
  const { description, ...rest } = point;
  return orderPointKeys(description === undefined || description === point['name'] ? rest : point);
}

export type CheckState = 'none' | 'some' | 'all';

/** A node's checkbox: its state, and how many points a tick on it takes and how many of them are read already. */
export interface NodeCheck {
  state: CheckState;
  taken: number;
  read: number;
}

/** Every node's checkbox, by node id. */
export interface NodeChecks {
  get(id: string): NodeCheck | undefined;
}

/** Points the device reads already: ticked, and not to be taken again. */
export type ReadKeys = { has(key: string): boolean };
const NONE_READ: ReadKeys = new Set<string>();

/**
 * The checkbox of every node, in one pass from the leaves up: all when every point a tick on it
 * takes is ticked or read, none when no point at or below it is, else some (also when only methods
 * below an object are ticked). A row asks for its own, so a change costs one pass, not one per row.
 */
export function checkStates(index: NamespaceIndex, selection: Selection, read: ReadKeys = NONE_READ): NodeChecks {
  const { at, nodes, parent, keys, server } = flat(index);
  const n = nodes.length;
  // Per place: whether a point at or below is on, and the sums of points a tick takes (values:
  // without methods) with how many are on and read; own: the node's own points.
  const any = new Uint8Array(n);
  const [values, valuesOn, valuesRead, all, allOn, allRead, own, ownOn, ownRead] = Array.from({ length: 9 }, () => new Int32Array(n));
  for (let i = n - 1; i >= 0; i--) {
    for (const key of keys[i]) {
      const isRead = read.has(key);
      own[i]++;
      if (isRead || selection.has(key)) ownOn[i]++;
      if (isRead) ownRead[i]++;
    }
    if (ownOn[i]) any[i] = 1;
    all[i] += own[i];
    allOn[i] += ownOn[i];
    allRead[i] += ownRead[i];
    if (nodes[i].node_class !== 'Method') {
      values[i] += own[i];
      valuesOn[i] += ownOn[i];
      valuesRead[i] += ownRead[i];
    }
    // Its children came later in tree order, so their sums are in; now it adds its own to its parent's.
    const p = parent[i];
    if (p < 0) continue;
    any[p] |= any[i];
    // Above the Server object, a tick doesn't take its points.
    if (i === server) continue;
    values[p] += values[i];
    valuesOn[p] += valuesOn[i];
    valuesRead[p] += valuesRead[i];
    all[p] += all[i];
    allOn[p] += allOn[i];
    allRead[p] += allRead[i];
  }
  return {
    get(id: string): NodeCheck | undefined {
      const i = at.get(id);
      if (i === undefined) {
        return undefined;
      }
      const leaf = nodes[i].node_class === 'Variable' || nodes[i].node_class === 'Method';
      const [taken, on, isRead] = leaf ? [own[i], ownOn[i], ownRead[i]] : values[i] ? [values[i], valuesOn[i], valuesRead[i]] : [all[i], allOn[i], allRead[i]];
      return { state: !any[i] ? 'none' : taken && on === taken ? 'all' : 'some', taken, read: isRead };
    },
  };
}

/**
 * Ticks the points a tick on a node takes and that are not read already, or unticks them when all
 * are ticked. What the user changed at a point goes with its tick.
 */
export function toggleNode(index: NamespaceIndex, selection: Selection, nodeId: string, read: ReadKeys = NONE_READ): Map<string, PointChange> {
  const next = new Map(selection);
  const keys = pointKeysTaken(index, nodeId).filter(k => !read.has(k));
  if (keys.length && keys.every(k => next.has(k))) {
    keys.forEach(k => next.delete(k));
  } else {
    keys.forEach(k => next.has(k) || next.set(k, UNCHANGED));
  }
  return next;
}

/** A tick without a change, shared by all: a folder can take 200 000. */
const UNCHANGED: PointChange = Object.freeze({});

/** A point with the ID the user gave it. */
export function applyChange(point: Config, change: PointChange | undefined): Config {
  const out: Config = structuredClone(point);
  if (change?.id !== undefined) {
    out['id'] = change.id;
  }
  return out;
}

/**
 * Where points of `before` are in another scan of the same server, by key in each: the point with
 * the same address, node and field, as a structure's fields can come in another order or go. Keys
 * of points the new scan doesn't have are left out.
 */
export function keptIn(before: NamespaceIndex, index: NamespaceIndex, keys: Iterable<string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const key of keys) {
    const old = proposedPoint(before, key);
    const address = old && addressKey(old, before.file.namespaces);
    const node = index.byId.get(nodeOfKey(key));
    const n = address ? (node?.points?.findIndex(p => addressKey(p, index.file.namespaces) === address) ?? -1) : -1;
    if (node && n >= 0) {
      out.set(key, pointKey(node.id, n));
    }
  }
  return out;
}

/** A map by the new keys of `moved`, without the entries whose key has none. */
export function rekeyed<T>(map: ReadonlyMap<string, T>, moved: ReadonlyMap<string, string>): Map<string, T> {
  const out = new Map<string, T>();
  for (const [key, value] of map) {
    const next = moved.get(key);
    if (next !== undefined) out.set(next, value);
  }
  return out;
}

// --- namespace numbering -------------------------------------------------------------------

const NS_ID = /^ns=(\d+);(.+)$/s;

/** An id without its namespace index: the namespace URI (undefined for 0) and the rest. */
export function splitNodeId(id: string, table: readonly string[] | undefined): { uri?: string; rest: string } {
  const m = NS_ID.exec(id);
  if (!m) {
    return { rest: id };
  }
  const n = Number(m[1]);
  if (n === 0) {
    return { rest: m[2] };
  }
  // Without a table the index is the server's: keep it as it is.
  return { uri: table ? table[n] ?? `#${n}` : `#${n}`, rest: m[2] };
}

/** An id in another table's numbering; a namespace the table lacks is appended to `to`. */
export function translateNodeId(id: string, from: readonly string[], to: string[]): string {
  const m = NS_ID.exec(id);
  if (!m || m[1] === '0') {
    return id;
  }
  const uri = from[Number(m[1])];
  if (uri === undefined) {
    throw new Error(`${id}: namespace index ${m[1]} is not in the namespace table (${from.length} entries)`);
  }
  const rest = m[2];
  if (uri === OPCUA_NS) {
    return `ns=0;${rest}`;
  }
  let n = to.indexOf(uri);
  if (n < 0) {
    to.push(uri);
    n = to.length - 1;
  }
  return `ns=${n};${rest}`;
}

const ID_FIELDS = ['node_id', 'object_id', 'method_id'];

/**
 * `table` with the namespaces that the points of `keys` need and it lacks, in the order Add meets
 * them (withScannedPoints translates the points in tree order): each row then shows the number Add
 * writes, also a row shown before the ones above it, such as with only the IDs to change. It reads
 * the nodes' addresses without making the points, and stops once every namespace is in.
 */
export function scanTable(index: NamespaceIndex, keys: Iterable<string>, table: readonly string[]): string[] {
  const to = [...table];
  const from = index.file.namespaces;
  const missing = new Set(from.filter(uri => uri !== OPCUA_NS && !to.includes(uri)));
  for (const key of keys) {
    if (!missing.size) {
      break;
    }
    const n = Number(key.slice(key.lastIndexOf('#') + 1));
    const address = index.byId.get(nodeOfKey(key))?.points?.[n]?.['address'];
    if (!address || typeof address !== 'object') {
      continue;
    }
    for (const field of ID_FIELDS) {
      const m = typeof address[field] === 'string' ? NS_ID.exec(address[field]) : null;
      const uri = m ? from[Number(m[1])] : undefined;
      if (uri !== undefined && missing.delete(uri)) {
        to.push(uri);
      }
    }
  }
  return to;
}

/** A point with its address ids in another table's numbering. */
export function translatePoint(point: Config, from: readonly string[], to: string[]): Config {
  const out: Config = structuredClone(point);
  const address = out['address'];
  if (address && typeof address === 'object') {
    for (const field of ID_FIELDS) {
      if (typeof address[field] === 'string') {
        address[field] = translateNodeId(address[field], from, to);
      }
    }
  }
  return out;
}

/** What a point addresses, independent of namespace numbering; undefined without an address. */
export function addressKey(point: Config, table: readonly string[] | undefined): string | undefined {
  const address = point['address'];
  if (!address || typeof address !== 'object') {
    return undefined;
  }
  const part = (field: string) => {
    if (typeof address[field] !== 'string') {
      return '';
    }
    const { uri, rest } = splitNodeId(address[field], table);
    return `${uri ?? ''}|${rest}`;
  };
  if (typeof address['method_id'] === 'string') {
    return `method:${part('object_id')}:${part('method_id')}`;
  }
  if (typeof address['node_id'] === 'string') {
    return `node:${part('node_id')}:${address['field'] ?? ''}`;
  }
  // The other form of a node ID: `namespace` and `identifier`, a number for i=, a text for s=.
  const identifier = address['identifier'];
  if (typeof identifier === 'string' || typeof identifier === 'number') {
    const ns = Number(address['namespace'] ?? 0);
    const id = `${typeof identifier === 'number' ? 'i' : 's'}=${identifier}`;
    const { uri, rest } = splitNodeId(ns > 0 ? `ns=${ns};${id}` : id, table);
    return `node:${uri ?? ''}|${rest}:${address['field'] ?? ''}`;
  }
  return undefined;
}

// --- targets -------------------------------------------------------------------------------

/** The points a target already has and the namespace table they are written against. */
export interface TargetPoints {
  points: Config[];
  namespaces?: string[];
}

/** Where a target's points meet the file's: target point index by file point key. */
export interface TargetMatch {
  /** File point key → index of the target point with the same address. */
  existing: Map<string, number>;
}

export function matchTarget(index: NamespaceIndex, target: TargetPoints): TargetMatch {
  const byAddress = new Map<string, string>();
  for (const node of index.file.nodes) {
    node.points?.forEach((p, n) => {
      const key = addressKey(p, index.file.namespaces);
      if (key) byAddress.set(key, pointKey(node.id, n));
    });
  }
  const existing = new Map<string, number>();
  target.points.forEach((p, i) => {
    // Without a table a target's indexes are the server's, which the file recorded.
    const key = addressKey(p, target.namespaces ?? index.file.namespaces);
    const fileKey = key ? byAddress.get(key) : undefined;
    if (fileKey && !existing.has(fileKey)) existing.set(fileKey, i);
  });
  return { existing };
}

/** The ticked points in tree order, each key with the ID the file proposes, without making the points. */
export function checkedIds(index: NamespaceIndex, selection: Selection): { key: string; id: string }[] {
  const out: { key: string; id: string }[] = [];
  if (!selection.size) {
    return out;
  }
  const { nodes, keys } = flat(index);
  for (let i = 0; i < nodes.length; i++) {
    keys[i].forEach((key, k) => {
      if (selection.has(key)) out.push({ key, id: String(nodes[i].points![k]['id'] ?? '') });
    });
  }
  return out;
}

/** Point ids used more than once among the result's points. */
export function clashingIds(points: readonly Config[]): Set<string> {
  const seen = new Set<string>();
  const clash = new Set<string>();
  for (const p of points) {
    const id = String(p['id'] ?? '');
    if (seen.has(id)) clash.add(id);
    seen.add(id);
  }
  return clash;
}

// --- writing -------------------------------------------------------------------------------

/** A new library of the scan's protocol (OPC UA unless given) with the given points and namespace table. */
export function newLibraryText(
  points: readonly Config[],
  namespaces: readonly string[],
  options: { type?: string; description?: string; protocol?: string } = {}
): string {
  const library: Config = { protocol: options.protocol ?? 'opcua' };
  if (options.type) library['type'] = options.type;
  if (options.description) library['description'] = options.description;
  library['namespaces'] = [...namespaces];
  return emitLibraryToml({ library, point: [...points] });
}
