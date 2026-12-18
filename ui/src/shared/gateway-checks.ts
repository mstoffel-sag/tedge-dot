/**
 * Checks of a connector file against the gateway it goes to: its other connector files, from their
 * newest content in Cumulocity, and the gateway's software and availability.
 *
 * Two connectors with one service name keep knocking each other off the broker, so a clash stops
 * an install. Two files with a device of the same name publish into one child device, which may
 * be intended, so that is a warning. tedge-dot before 0.0.13 applies a changed file only after a
 * restart, and thin-edge.io before 2.1 doesn't create the folder of a protocol's first library.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import { type Config, parseToml } from '../generated/config-builder';
import { referencedLibraries } from './libraries';
import type { ManagedFile } from './naming';

/** Another connector file of the gateway, with its newest content. */
export interface OtherFile {
  /** The file name without `.toml`. */
  name: string;
  text: string;
}

/** The packages tedge-dot ships under, newest naming first; `tedge-dot` is the old package. */
const TEDGE_DOT_PACKAGES = ['tedge-dot-c', 'tedge-dot-rs', 'tedge-dot'];

/** The first tedge-dot release that applies a changed file on its own. */
const APPLIES_CHANGES = '0.0.13';

/** The first thin-edge.io release whose file plugin creates a missing parent folder. */
const CREATES_FOLDERS = '2.1';

/** The last tedge-dot without alarms on a device's connection: its ot-alarm reads only the points'. */
const NO_CONNECTION_ALARMS = '0.1.0';

function isTable(value: unknown): value is Config {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parse(text: string): Config | undefined {
  try {
    return parseToml(text);
  } catch {
    return undefined;
  }
}

/** The service name a connector file runs under: its `service_name`, else `tedge-dot-<protocol>`. */
export function effectiveServiceName(text: string): string | undefined {
  const connector = parse(text)?.['connector'];
  if (!isTable(connector)) {
    return undefined;
  }
  const name = typeof connector['service_name'] === 'string' ? connector['service_name'].trim() : '';
  const protocol = typeof connector['protocol'] === 'string' ? connector['protocol'].trim() : '';
  return name || (protocol ? `tedge-dot-${protocol}` : undefined);
}

/** The name of another file that runs under `serviceName`, if one does. */
export function serviceNameClash(serviceName: string | undefined, others: readonly OtherFile[]): string | undefined {
  const name = serviceName?.trim();
  return name ? others.find(other => effectiveServiceName(other.text) === name)?.name : undefined;
}

/** The names of a file's enabled devices; a disabled device publishes nothing. */
function deviceNames(text: string): string[] {
  const devices = parse(text)?.['device'];
  return (Array.isArray(devices) ? devices : [])
    .filter(d => isTable(d) && d['enabled'] !== false && typeof d['name'] === 'string' && d['name'])
    .map(d => d['name'] as string);
}

/** The devices of `text` that another file also has, one entry per device and file. */
export function deviceNameClashes(text: string, others: readonly OtherFile[]): { device: string; file: string }[] {
  const names = [...new Set(deviceNames(text))];
  const theirs = others.map(other => ({ file: other.name, devices: new Set(deviceNames(other.text)) }));
  return names.flatMap(device => theirs.filter(t => t.devices.has(device)).map(t => ({ device, file: t.file })));
}

/** Debian's order of the characters of a version's non-digit part: `~` before everything, then the end. */
function order(c: string | undefined): number {
  if (c === undefined) {
    return 0;
  }
  if (c === '~') {
    return -1;
  }
  return /[A-Za-z]/.test(c) ? c.charCodeAt(0) : c.charCodeAt(0) + 256;
}

function compareText(a: string, b: string): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = order(a[i]) - order(b[i]);
    if (diff) {
      return diff;
    }
  }
  return 0;
}

/** Compares two upstream versions or revisions the way dpkg does: text and numbers in turn. */
function compareParts(a: string, b: string): number {
  while (a || b) {
    const at = /^\D*/.exec(a)![0];
    const bt = /^\D*/.exec(b)![0];
    const text = compareText(at, bt);
    if (text) {
      return text;
    }
    a = a.slice(at.length);
    b = b.slice(bt.length);
    const an = /^\d*/.exec(a)![0];
    const bn = /^\d*/.exec(b)![0];
    const number = Number(an || 0) - Number(bn || 0);
    if (number) {
      return number;
    }
    a = a.slice(an.length);
    b = b.slice(bn.length);
  }
  return 0;
}

function split(version: string): { epoch: number; upstream: string; revision: string } {
  let rest = version.trim();
  let epoch = 0;
  const withEpoch = /^(\d+):(.*)$/.exec(rest);
  if (withEpoch) {
    epoch = Number(withEpoch[1]);
    rest = withEpoch[2];
  }
  const dash = rest.lastIndexOf('-');
  return dash > 0 ? { epoch, upstream: rest.slice(0, dash), revision: rest.slice(dash + 1) } : { epoch, upstream: rest, revision: '' };
}

/**
 * Negative when `a` is older than `b`, positive when newer, 0 when equal, comparing as dpkg does:
 * the epoch (`1:`), the upstream version, then the revision (`-1`).
 */
export function compareVersions(a: string, b: string): number {
  const x = split(a);
  const y = split(b);
  return Math.sign(x.epoch - y.epoch || compareParts(x.upstream, y.upstream) || compareParts(x.revision, y.revision));
}

/** The version of the first of `names` in the gateway's software list. */
function softwareVersion(device: object, names: readonly string[]): string | undefined {
  const list: unknown = (device as Config)['c8y_SoftwareList'];
  const software = Array.isArray(list) ? list.filter(isTable) : [];
  for (const name of names) {
    const version = software.find(s => s['name'] === name)?.['version'];
    if (typeof version === 'string' && version.trim()) {
      return version.trim();
    }
  }
  return undefined;
}

/** The tedge-dot version from the gateway's software list. */
export function tedgeDotVersion(device: object): string | undefined {
  return softwareVersion(device, TEDGE_DOT_PACKAGES);
}

/** The thin-edge.io version the gateway's agent reports, else that of its `tedge` package. */
export function thinEdgeVersion(device: object): string | undefined {
  const agent: unknown = (device as Config)['c8y_Agent'];
  if (isTable(agent) && agent['name'] === 'thin-edge.io' && typeof agent['version'] === 'string' && agent['version'].trim()) {
    return agent['version'].trim();
  }
  return softwareVersion(device, ['tedge']);
}

/**
 * Warnings about the gateway's software for an install: tedge-dot older than 0.0.13, or without
 * connection alarms when the file declares one, and, when the install declares the first library of
 * a protocol, thin-edge.io older than 2.1. A version the gateway doesn't report gives no warning.
 */
export function versionWarnings(device: object, options: { firstLibraryOfProtocol?: boolean; connectionAlarm?: boolean } = {}): string[] {
  const warnings: string[] = [];
  const tedgeDot = tedgeDotVersion(device);
  if (tedgeDot && compareVersions(tedgeDot, APPLIES_CHANGES) < 0) {
    warnings.push(`tedge-dot ${tedgeDot} applies a changed file only after a restart.`);
  }
  // Without the package's revision: 0.1.0-1 is 0.1.0.
  if (options.connectionAlarm && tedgeDot && compareVersions(split(tedgeDot).upstream, NO_CONNECTION_ALARMS) <= 0) {
    warnings.push(`tedge-dot ${tedgeDot} has no connection alarms yet.`);
  }
  const thinEdge = thinEdgeVersion(device);
  if (options.firstLibraryOfProtocol && thinEdge && compareVersions(thinEdge, CREATES_FOLDERS) < 0) {
    warnings.push(`thin-edge.io ${thinEdge} doesn't create a library's folder. Needs ${CREATES_FOLDERS}.`);
  }
  return warnings;
}

/** A file on the gateway's tab, as far as the first-library check needs it. */
export interface TabFile {
  file: ManagedFile;
  /** Whether the file is only a change on the tab, not yet on the gateway. */
  isNew: boolean;
}

/**
 * Whether Install of `file` would declare the first point library of its protocol on the gateway:
 * a new library, or a connector file that references a library the gateway doesn't have, while no
 * library of that protocol is on the gateway yet. A packaged library is on the gateway with its
 * package, so the connector file's reference to one declares nothing.
 */
export function declaresFirstLibrary(file: ManagedFile, config: Config | undefined, onTab: readonly TabFile[], packaged: readonly { protocol: string; name: string }[] = []): boolean {
  const protocol = file.kind === 'library' ? file.protocol : config?.['connector']?.protocol;
  if (typeof protocol !== 'string') {
    return false;
  }
  const present = onTab.filter(t => t.file.kind === 'library' && t.file.protocol === protocol && !t.isNew);
  if (present.length) {
    return false;
  }
  if (file.kind === 'library') {
    return onTab.some(t => t.file.type === file.type && t.isNew);
  }
  const isPackaged = (name: string) => packaged.some(p => p.protocol === protocol && p.name === name);
  return referencedLibraries(config ?? {}).some(name => !isPackaged(name));
}

/** When Cumulocity reports the gateway as unavailable: the time of its last message. */
export function offlineSince(device: object): string | undefined {
  const availability: unknown = (device as Config)['c8y_Availability'];
  if (!isTable(availability) || availability['status'] !== 'UNAVAILABLE') {
    return undefined;
  }
  return typeof availability['lastMessage'] === 'string' ? availability['lastMessage'] : undefined;
}
