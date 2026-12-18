/**
 * What the points table, the point's drawer and the device's line show: the tags of In Cumulocity,
 * the data reporting in force in a few words, the line under a point's id, the lookup that
 * last-values.ts matches a point by, and where a device connects.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import { getAt, type Config } from '../generated/config-builder';
import { addressSummary } from './form-model';
import { type InForce, type PointContext, deviceTypeInForce, groupingInForce, isGrouped, measurementNamesInForce, pollInterval, reportInForce, samplingInterval } from './in-force';
import type { PointLookup } from './last-values';
import type { LibraryCatalog } from './libraries';
import { pairOf } from './opcua-security';
import { type PointKind, alarmDefaults, alarmsOf, eventDefaults, eventsOf, everyEvent, parameterCard, parameterSets } from './point-meta';
import { scaleOf } from './point-list';
import type { PointRow } from './points-model';
import { type Transmit, formatDuration, isOff, parseDuration, readByOf, transmitInForce } from './transmit';

export interface PointTag {
  kind: PointKind;
  text: string;
  /** For one alarm: its severity. */
  severity?: string;
}

/** A row of the points table with what its cells show. */
export interface PointView extends PointRow {
  /** Under the id, after the address: the data type and unit. */
  sub: string;
  tags: PointTag[];
  /** Data reporting, first line: how the value is read. */
  read: string;
  /** Data reporting, second line: what is transmitted. */
  transmit: string;
}

/**
 * The context the in-force rules resolve a row's fields in: an own point with the library point it
 * overrides (the row's, resolved over the device's libraries), or an inherited row as its library
 * point with nothing of its own.
 */
export function contextOf(config: Config, device: number | undefined, row: PointRow): PointContext {
  if (row.inherited) {
    return { config, device, point: {}, libraryPoint: row.libraryPoint ?? row.point, library: row.library };
  }
  const own: Config = (row.path ? getAt(config, row.path) : undefined) ?? row.own ?? row.point;
  return row.overrides && row.libraryPoint ? { config, device, point: own, libraryPoint: row.libraryPoint, library: row.library } : { config, device, point: own };
}

/** A duration as people read it ("2 s"), or the text as it is when it is none. */
export function durationText(value: unknown): string {
  const ms = parseDuration(value);
  return ms === undefined ? (value === undefined ? '' : String(value)) : formatDuration(ms);
}

/** The data type and unit, as the line under a point's id shows them. A method has none, and its address says what it is. */
export function pointSub(point: Config): string {
  if (point['access'] === 'call_method') {
    return '';
  }
  return [point['datatype'], point['unit']].filter(v => typeof v === 'string' && v).join(' · ');
}

/** The same with the scale, for a point that is not in the file yet. */
export function newPointSub(point: Config): string {
  const scale = scaleOf(point['transform']);
  return [pointSub(point), scale && `× ${scale}`].filter(Boolean).join(' · ');
}

/** What In Cumulocity shows for a point, one tag a kind. */
export function pointTags(ctx: PointContext, point: Config, kinds: readonly PointKind[]): PointTag[] {
  const id = String(point['id'] ?? '');
  return kinds.map(kind => {
    switch (kind) {
      case 'measurement': {
        const names = measurementNamesInForce(ctx);
        return { kind, text: [names.fragment.value, names.series.value].filter(Boolean).join('.') || id };
      }
      case 'alarm': {
        const alarms = alarmsOf(point);
        if (alarms.length !== 1) {
          return { kind, text: `${alarms.length} alarms` };
        }
        const defaults = alarmDefaults(id);
        return { kind, text: alarms[0].type ?? defaults.type, severity: alarms[0].severity ?? defaults.severity };
      }
      case 'event': {
        const events = eventsOf(point);
        return { kind, text: events.length === 1 ? (events[0].type ?? eventDefaults(id).type) : `${events.length} events` };
      }
      case 'parameter':
        return { kind, text: 'Parameter' };
      default:
        return { kind, text: 'Method' };
    }
  });
}

/** The transmit choice in force for a point, own keys included. */
export function transmitOf(ctx: PointContext): Transmit {
  return transmitInForce(reportInForce(ctx), groupingInForce(ctx));
}

/** The interval a point is read at: the sampling interval for a subscription, else the poll interval. */
export function readInterval(protocol: string, ctx: PointContext, point: Config): InForce<string> | undefined {
  const by = readByOf(protocol, point);
  if (by === 'received') {
    return undefined;
  }
  return by === 'subscription' ? samplingInterval(ctx) : pollInterval(ctx);
}

/** Data reporting in a few words: how the value is read, then what is transmitted. */
export function reportingText(protocol: string, ctx: PointContext, point: Config, grouped: boolean): { read: string; transmit: string } {
  const access = point['access'];
  if (access === 'call_method') {
    return { read: 'Not read', transmit: 'Called on request' };
  }
  if (access === 'write') {
    return { read: 'Not read', transmit: 'Written on request' };
  }
  const by = readByOf(protocol, point);
  const interval = readInterval(protocol, ctx, point);
  const read = by === 'received' ? 'Received' : `${by === 'subscription' ? 'Subscription' : 'Cyclic read'} · ${durationText(interval?.value)}`;
  return { read, transmit: transmitText(transmitOf(ctx), grouped ? groupingInForce(ctx) : undefined) };
}

/** What a transmit choice sends, in a few words. */
export function transmitText(t: Transmit, grouping?: Record<string, InForce>): string {
  if (t.mode === 'interval') {
    const names = t.aggregates ?? [];
    if (t.every === undefined) {
      return 'Every interval'; // without its duration yet
    }
    const every = durationText(t.every);
    return names.length ? `${capitalize(names.join(', '))} per ${every}` : `Grouped per ${every}`;
  }
  const heartbeat = parseDuration(t.max_interval) ? ` or every ${durationText(t.max_interval)}` : '';
  if (t.mode === 'change') {
    return (!isOff('deadband', t.deadband) ? `Deadband ${t.deadband}` : 'On change') + heartbeat;
  }
  if (grouping?.['by']?.value === 'frame' && grouping['window']?.value !== undefined) {
    return `Grouped within ${durationText(grouping['window'].value)}`;
  }
  return parseDuration(t.min_interval) ? `At most every ${durationText(t.min_interval)}` : 'Every reading';
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A row with what its cells show. */
export function pointView(row: PointRow, ctx: PointContext, protocol: string, grouped: boolean): PointView {
  return { ...row, sub: pointSub(row.point), tags: pointTags(ctx, row.point, row.kinds), ...reportingText(protocol, ctx, row.point, grouped) };
}

/** What last-values.ts matches a point's data by: the names, types and keys in force. */
export function lookupOf(ctx: PointContext, point: Config, kinds: readonly PointKind[], deviceType: string | undefined, protocol: string): PointLookup {
  const id = String(point['id'] ?? '');
  const names = measurementNamesInForce(ctx);
  const card = parameterCard(point);
  const parameter = kinds.includes('parameter')
    ? card.fragment
      ? { fragment: card.fragment }
      : { sets: parameterSets(point, deviceType, protocol), key: card.key ?? id }
    : undefined;
  // Grouped output publishes a list of aggregates as suffixed series; a single one keeps the name.
  // They count only by sample, and not for a point whose event takes every reading.
  const grouping = isGrouped(ctx.config) && !everyEvent(point) ? groupingInForce(ctx) : undefined;
  const aggregate = grouping?.by.value === 'sample' ? grouping.aggregate.value : undefined;
  const aggregates = Array.isArray(aggregate) ? aggregate.filter((a): a is string => typeof a === 'string') : [];
  return {
    id,
    kinds,
    fragment: names.fragment.value,
    series: names.series.value,
    ...(aggregates.length ? { aggregates } : {}),
    alarmTypes: alarmsOf(point).map(a => a.type ?? alarmDefaults(id).type),
    eventTypes: eventsOf(point).map(e => e.type ?? eventDefaults(id).type),
    parameter,
  };
}

const MODE_LABELS: Record<string, string> = { none: 'None', sign: 'Sign', sign_and_encrypt: 'Sign and encrypt' };

/** How a device signs in to an OPC UA server, from the keys its address sets. */
export type SignIn = 'anonymous' | 'user' | 'certificate';

export function signInOf(address: Config | undefined): SignIn {
  if (address?.['user_certificate'] !== undefined || address?.['user_private_key'] !== undefined) {
    return 'certificate';
  }
  return address?.['user'] !== undefined || address?.['password'] !== undefined || address?.['password_file'] !== undefined ? 'user' : 'anonymous';
}

/** The device's line: where it connects, then a few details, such as Disabled, its security and type. */
export function deviceLine(config: Config, d: number, catalog: LibraryCatalog | undefined): { address: string; details: string[] } {
  const protocol = config['connector']?.protocol ?? '';
  const device: Config = config['device']?.[d] ?? {};
  const address: Config = device['protocol_address'] ?? {};
  // A disabled device (`enabled = false`) is kept in the file but not connected: said first.
  const details: string[] = device['enabled'] === false ? ['Disabled'] : [];
  if (protocol === 'opcua') {
    const pair = pairOf(address) ?? pairOf(config['connection']);
    if (pair) {
      details.push(pair.policy === 'None' && pair.mode === 'none' ? 'No security' : `${MODE_LABELS[pair.mode] ?? pair.mode} · ${pair.policy}`);
    }
    const signIn = signInOf(address);
    details.push(signIn === 'user' ? `User ${address['user'] ?? ''}`.trim() : signIn === 'certificate' ? 'Certificate' : 'Anonymous');
  }
  const type = deviceTypeInForce(config, d, catalog).value;
  if (type) {
    details.push(`Type ${type}`);
  }
  return { address: addressSummary(protocol, address) ?? '', details };
}

/** The keys each sign-in choice of OPC UA uses; Apply removes those of the choices not taken. */
export const SIGN_IN_KEYS: Record<SignIn, readonly string[]> = {
  anonymous: [],
  user: ['user', 'password', 'password_file'],
  certificate: ['user_certificate', 'user_private_key'],
};
/** The keys each Modbus transport uses. */
export const TRANSPORT_KEYS: Record<'tcp' | 'rtu', readonly string[]> = {
  tcp: ['host', 'port'],
  rtu: ['serial_port', 'baudrate', 'parity', 'stopbits', 'databits'],
};

/** The address without the keys of the sign-in and transport choices not taken, and with the Modbus transport, which a file must name. */
export function withoutOtherChoices(protocol: string, address: Config, choice: { signIn?: SignIn; transport?: 'tcp' | 'rtu' }): Config {
  let keys: readonly string[] = [];
  if (protocol === 'opcua' && choice.signIn) {
    keys = (Object.keys(SIGN_IN_KEYS) as SignIn[]).filter(k => k !== choice.signIn).flatMap(k => SIGN_IN_KEYS[k]);
  } else if (protocol === 'modbus' && choice.transport) {
    keys = TRANSPORT_KEYS[choice.transport === 'tcp' ? 'rtu' : 'tcp'];
  }
  const kept: Config = Object.fromEntries(Object.entries(address).filter(([k]) => !keys.includes(k)));
  if (protocol !== 'modbus' || !choice.transport) {
    return kept;
  }
  return 'transport' in kept ? { ...kept, transport: choice.transport } : { transport: choice.transport, ...kept };
}
