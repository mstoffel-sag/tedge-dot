/**
 * The namespace files a device's or library's points can come from: the scans of the protocol,
 * those of the device's endpoint first, newest first (design.md "Add device", Browse server, and
 * "The point's drawer", Browse).
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import { getAt, setAt, type Config } from '../generated/config-builder';
import { timeOf } from './gateway-files';
import { referencedLibraries } from './libraries';
import type { NamespaceMetadata, NamespaceNode } from './namespace-file';
import { addressKey, translatePoint } from './namespace-points';

export interface StoredScan {
  id: string;
  meta?: NamespaceMetadata;
  lastUpdated?: string;
}

export interface ScanChoice {
  id: string;
  /** The scanned device, or the server's product name. */
  name: string;
  endpoint: string;
  scannedAt?: string;
  /** Whether the scan is of an endpoint asked for. */
  matches: boolean;
  /** The device and the gateway that made the scan; neither for an uploaded file. */
  device?: string;
  gatewayId?: string;
}

/** The protocol of a stored namespace file; files without metadata are OPC UA scans (format 1). */
export function scanProtocol(meta: Pick<NamespaceMetadata, 'protocol'> | undefined): string {
  return meta?.protocol ?? 'opcua';
}

/** An endpoint as servers are compared: no case in the scheme and host, no trailing slash. */
export function sameEndpoint(a: string | undefined, b: string | undefined): boolean {
  const norm = (e: string | undefined) => (e ?? '').trim().replace(/\/+$/, '').replace(/^([a-z.]+:\/\/[^/]+)/i, m => m.toLowerCase());
  return !!a && !!b && norm(a) === norm(b);
}

/**
 * The scans of `protocol`: those of the first of `endpoints` first, then of the second and so on,
 * then the others, each group newest first, and one without a readable time last. With `gatewayId`, a scan another gateway made matches
 * no endpoint: the same address can be another server there. A file uploaded by hand names none.
 */
export function scanChoices(stored: readonly StoredScan[], protocol: string, endpoints: readonly string[], gatewayId?: string): ScanChoice[] {
  const time = (s: StoredScan) => timeOf(s.meta?.scannedAt ?? s.lastUpdated);
  const rank = (s: StoredScan) => {
    const elsewhere = gatewayId !== undefined && s.meta?.gatewayId !== undefined && s.meta.gatewayId !== gatewayId;
    const at = elsewhere ? -1 : endpoints.findIndex(e => sameEndpoint(s.meta?.endpoint, e));
    return at < 0 ? endpoints.length : at;
  };
  return stored
    .filter(s => scanProtocol(s.meta) === protocol)
    .map(s => ({ s, at: rank(s) }))
    .sort((a, b) => a.at - b.at || time(b.s) - time(a.s))
    .map(({ s, at }) => ({
      id: s.id,
      name: s.meta?.device ?? s.meta?.productName ?? s.id,
      endpoint: s.meta?.endpoint ?? '',
      scannedAt: s.meta?.scannedAt ?? s.lastUpdated,
      matches: at < endpoints.length,
      ...(s.meta?.device ? { device: s.meta.device } : {}),
      ...(s.meta?.gatewayId ? { gatewayId: s.meta.gatewayId } : {}),
    }));
}

/** A device that uses a point library. */
export interface LibraryUser {
  name: string;
  endpoint?: string;
  /** On a gateway's tab: whether the gateway's files have the device, which a scan needs; false for one only in an unsent change. */
  installed?: boolean;
}

/**
 * The devices that use the library `name` of `protocol`, in the order of the connector files
 * `configs` and their devices. With `installed`, the names of the devices the gateway has, each
 * says whether it is one of them.
 */
export function devicesUsing(configs: readonly Config[], protocol: string | undefined, name: string, installed?: ReadonlySet<string>): LibraryUser[] {
  return configs
    .filter(c => c['connector']?.['protocol'] === protocol)
    .flatMap(c => (Array.isArray(c['device']) ? (c['device'] as Config[]) : []))
    .filter(d => referencedLibraries({ device: [d] }).includes(name))
    .map(d => {
      const endpoint = d['protocol_address']?.['endpoint'];
      const device = String(d['name'] ?? '');
      return { name: device, ...(typeof endpoint === 'string' && endpoint ? { endpoint } : {}), ...(installed ? { installed: installed.has(device) } : {}) };
    });
}

/** Whether a scan can find `devices`' only device: not when it is only in an unsent change. */
export function scanInstalled(devices: readonly LibraryUser[]): boolean {
  return devices.length !== 1 || devices[0].installed !== false;
}

/** The devices' endpoints, in their order and without repeats. */
export function endpointsOf(devices: readonly LibraryUser[]): string[] {
  return [...new Set(devices.flatMap(d => d.endpoint ?? []))];
}

/**
 * The point at `pointPath` with the node Browse picked: the node's address and data type, and its
 * unit when the point has none. A unit equal to the one of `former`, the node the point had, goes
 * with that node: the new node's unit takes its place, or none. With a namespace table at
 * `namespacesPath`, the address is written in its numbering, and a namespace the table lacks is
 * appended to it; without one, the scan's numbering is the server's.
 */
export function withBrowsedNode(
  config: Config,
  pointPath: string,
  namespacesPath: string,
  picked: Config,
  scanNamespaces: readonly string[] | undefined,
  former?: Config
): Config {
  const table: unknown = getAt(config, namespacesPath);
  const to = Array.isArray(table) ? table.map(String) : undefined;
  const point = to && scanNamespaces ? translatePoint(picked, scanNamespaces, to) : picked;
  let next = setAt(config, `${pointPath}/address`, point['address']);
  if (point['datatype'] !== undefined) {
    next = setAt(next, `${pointPath}/datatype`, point['datatype']);
  }
  const unit = getAt(config, `${pointPath}/unit`);
  if (unit === undefined ? point['unit'] !== undefined : unit === former?.['unit']) {
    next = setAt(next, `${pointPath}/unit`, point['unit']);
  }
  return to && Array.isArray(table) && to.length !== table.length ? setAt(next, namespacesPath, to) : next;
}

/** A data type without a name is its node ID, which says nothing to the user. */
const NODE_ID = /^(ns=\d+;|nsu=.*;)?[isgb]=/;

/**
 * The data type Browse shows for a picked point: the server's name of the node's type, or, for a
 * field of a structure, the field's type; undefined when there is no name for it.
 */
export function serverTypeOf(node: Pick<NamespaceNode, 'datatype'> | undefined, point: Config): string | undefined {
  const type: unknown = point['address']?.['field'] === undefined ? node?.datatype : point['datatype'];
  return typeof type === 'string' && type && !NODE_ID.test(type) ? type : undefined;
}

/**
 * What a data type the server reported belongs to: the node the point reads on the server at
 * `endpoint` (none in a library). Not the point's row, whose place another point or node can take.
 * `namespaces` is the table the address is numbered in. Undefined for a point without a node.
 */
export function serverTypeKey(endpoint: unknown, point: Config | undefined, namespaces: readonly string[] | undefined): string | undefined {
  const node = point && addressKey(point, namespaces);
  return node && `${typeof endpoint === 'string' ? endpoint : ''}\n${node}`;
}
