/**
 * What a point becomes in Cumulocity, read from and written to its `meta` as the flows read it:
 * the kinds the points table shows and the cards of the point drawer's In Cumulocity section.
 *
 * The source of truth is flows/README.md and the headers of the flows' main.js (ot-measurement,
 * ot-alarm, ot-event, ot-parameter-state), with contract §3.1 (access), §4 and §4.3 (the value a
 * point's samples carry after its map) and §5.2 (parameters and their set names, as
 * impl/rust/crates/sdk/src/descriptor.rs derives them). A write changes only the keys its card
 * sets: every other key of `meta`, of `meta.measurement`, of `meta.parameter` and of each alarm
 * and event table stays, and a table left without keys goes, an empty `meta` included.
 *
 * A point that overrides a library's gets that library point's keys where it has none (contract
 * §3.4), so the writes take the library point as `library` and write against it: nothing where it
 * gives the result already, else only what differs, and an explicit `false` or `true` where leaving
 * the key out would bring the library's back.
 */
import { type Config } from '../generated/config-builder';
import { mergePoint } from './libraries';
import type { ChoiceMemory, SwitchMemory } from './switch-memory';
import { parseDuration } from './transmit';
import { NOT_A_DURATION } from './validation';

/** What a point becomes in Cumulocity; a point with none is Not sent. */
export type PointKind = 'measurement' | 'alarm' | 'event' | 'parameter' | 'method';

/** The kinds in the order the table's tags and filters show them. */
export const KIND_ORDER: readonly PointKind[] = ['measurement', 'alarm', 'event', 'parameter', 'method'];

/** What a point's samples carry as `value` (contract §5, `value_repr`). */
export type ValueKind = 'number' | 'boolean' | 'string';

const NUMBER_DATATYPES = ['int8', 'uint8', 'int16', 'uint16', 'int32', 'uint32', 'int64', 'uint64', 'float32', 'float64'];

/** The keys of `meta` the cards write. */
const CARD_META_KEYS = ['measurement', 'alarm', 'event', 'parameter'];

const isTable = (value: unknown): value is Config =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
const tableOf = (value: unknown): Config => (isTable(value) ? value : {});
const listOf = (value: unknown): unknown[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);
/** A non-empty string, else undefined: an empty field writes no key. */
const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const metaOf = (point: Config | undefined): Config => tableOf(point?.['meta']);
/** `access` as the SDK parses it (connector.rs `Access::parse`): case-insensitive, `read` when absent. */
const accessOf = (point: Config | undefined): string => (typeof point?.['access'] === 'string' ? point['access'].toLowerCase() : 'read');

/** Whether the point is a method (`access = "call_method"`): called, never read or written. */
export function isMethod(point: Config | undefined): boolean {
  return accessOf(point) === 'call_method';
}

/** Whether the connector may write the point (`write` or `read_write`), which makes it a parameter by default (§5.2). */
export function isWritable(point: Config | undefined): boolean {
  const access = accessOf(point);
  return access === 'write' || access === 'read_write' || access === 'readwrite';
}

/** The point as the device gets it: `point` on top of the library point it overrides, if any. */
const inForce = (point: Config, library: Config | undefined): Config => (library ? mergePoint(library, point) : point);

/** The point with `meta[key]` set, or removed for undefined; a `meta` left empty goes. */
function withMetaKey(point: Config, key: string, value: unknown): Config {
  const meta: Config = { ...metaOf(point) };
  if (value === undefined) {
    delete meta[key];
  } else {
    meta[key] = value;
  }
  const next: Config = { ...point };
  if (Object.keys(meta).length) {
    next['meta'] = meta;
  } else {
    delete next['meta'];
  }
  return next;
}

/**
 * `base` with each key of `updates` set, or removed when its update is undefined. A value the card
 * cannot show (`shows` false) stays when the card leaves its key empty, as the card never saw it.
 */
function patched(base: Config, updates: Record<string, unknown>, shows: (key: string, value: unknown) => boolean): Config {
  const next: Config = { ...base };
  for (const [key, value] of Object.entries(updates)) {
    if (value !== undefined) {
      next[key] = value;
    } else if (shows(key, base[key])) {
      delete next[key];
    }
  }
  return next;
}

/** A JSON-like value as text, whatever the order of its keys, to compare two values. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (isTable(value)) {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/**
 * The table that gives `value` when it is merged over `base`, key by key as tables merge, with only
 * what differs. Undefined when none does: a merge can't take a key of `base` away.
 */
function tableOver(base: Config, value: Config): Config | undefined {
  if (Object.keys(base).some(key => base[key] !== undefined && value[key] === undefined)) {
    return undefined;
  }
  const over: Config = {};
  for (const [key, wanted] of Object.entries(value)) {
    if (wanted === undefined || same(wanted, base[key])) {
      continue;
    }
    const written = isTable(wanted) && isTable(base[key]) ? tableOver(base[key], wanted) : wanted;
    if (written === undefined) {
      return undefined;
    }
    over[key] = written;
  }
  return over;
}

/** `names` without the ones that `given`, the library's table, has the same. */
function differing(names: Config, given: Config, keys: readonly string[]): Config {
  return Object.fromEntries(Object.entries(names).filter(([key, value]) => !keys.includes(key) || !same(value, given[key])));
}

// --- the value and the kinds ------------------------------------------------------------------

function kindOfValue(value: unknown): ValueKind | undefined {
  switch (typeof value) {
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'string':
      return 'string';
    default:
      return undefined;
  }
}

/** A map's output type as map.rs `output_kind` reads it: `as`, else the first case's `to`, else `default`. */
function mapKind(map: unknown): ValueKind | undefined {
  if (!isTable(map) || !Object.keys(map).length) {
    return undefined; // `map = {}` is no map (§4.3)
  }
  if (map['as'] === 'number' || map['as'] === 'string') {
    return map['as'];
  }
  if (map['as'] === 'bool') {
    return 'boolean';
  }
  const first = Array.isArray(map['cases']) ? map['cases'][0] : undefined;
  return kindOfValue(isTable(first) ? first['to'] : undefined) ?? kindOfValue(map['default']);
}

/** The kind a datatype decodes to (§4), or the one the address implies without a datatype (§3.3). */
function datatypeKind(point: Config): ValueKind | undefined {
  const datatype = point['datatype'];
  if (datatype === 'bool') {
    return 'boolean';
  }
  if (datatype === 'string' || datatype === 'bytes') {
    return 'string';
  }
  if (NUMBER_DATATYPES.includes(datatype)) {
    return 'number';
  }
  if (datatype !== undefined) {
    return undefined;
  }
  const address = tableOf(point['address']);
  if (address['table'] === 'coil' || address['table'] === 'discrete_input') {
    return 'boolean'; // a Modbus coil or discrete input is a bool
  }
  if (typeof address['bit_offset'] === 'number') {
    // A PROFIBUS bit field: a bool, or a number for more than one bit.
    return typeof address['bit_count'] === 'number' && address['bit_count'] > 1 ? 'number' : 'boolean';
  }
  return undefined;
}

/**
 * What the point's samples carry as `value`: its value map's output type (§4.3), else its
 * datatype's (§4), else the one its address implies. Undefined when they carry none: a method, a
 * write-only point (never read, §3.1), a raw-mode point (§5.1) or a point without a known datatype.
 */
export function valueKind(point: Config): ValueKind | undefined {
  const access = accessOf(point);
  if (access === 'call_method' || access === 'write' || point['mode'] === 'raw') {
    return undefined;
  }
  return mapKind(point['map']) ?? datatypeKind(point);
}

/**
 * Whether the value can be a measurement: a number or boolean datatype, or a text with a value
 * map to numbers. The flows send booleans as 1 and 0 and skip text; a point the connector never
 * reads (write-only, a method) or reads raw has no value to send.
 */
export function measurable(point: Config): boolean {
  const kind = valueKind(point);
  return kind === 'number' || kind === 'boolean';
}

/** Why the Measurement card cannot be on, in a few words; undefined when it can. */
function measurementReason(point: Config): string | undefined {
  const access = accessOf(point);
  if (access === 'call_method') {
    return 'A method has no value';
  }
  if (access === 'write') {
    return 'Write-only points are not read';
  }
  if (point['mode'] === 'raw') {
    return 'Raw values are not measurements';
  }
  const kind = valueKind(point);
  if (kind === 'string') {
    return 'Text is not sent as a measurement';
  }
  return kind === undefined ? 'No data type' : undefined;
}

/** Whether `meta[key]` declares at least one alarm or event table. */
function declares(point: Config, key: 'alarm' | 'event'): boolean {
  return listOf(metaOf(point)[key]).some(isTable);
}

/**
 * The kinds a point has, in KIND_ORDER, by design.md's table "What a point becomes in
 * Cumulocity". A call_method point is only ['method']. No kinds is Not sent.
 */
export function kindsOf(point: Config): PointKind[] {
  if (isMethod(point)) {
    return ['method'];
  }
  const kinds: PointKind[] = [];
  if (measurementCard(point).on) {
    kinds.push('measurement');
  }
  if (declares(point, 'alarm')) {
    kinds.push('alarm');
  }
  if (declares(point, 'event')) {
    kinds.push('event');
  }
  if (parameterCard(point).on) {
    kinds.push('parameter');
  }
  return kinds;
}

// --- Measurement ------------------------------------------------------------------------------

/** The Measurement card: whether the point becomes a measurement, and the names it sets itself. */
export interface MeasurementCard {
  /** Whether the point becomes a measurement. */
  on: boolean;
  /** On or off only because of the point's value, with no meta.measurement. */
  implicit: boolean;
  /** Whether the card can be on at all (measurable). */
  available: boolean;
  type?: string;
  fragment?: string;
  series?: string;
  /** The deprecated meta.measurement.group: shown as the type and fragment it sets. */
  group?: string;
  /** Why the card cannot be on, such as "Text is not sent as a measurement"; undefined when available. */
  reason?: string;
}

const NAME_KEYS = ['type', 'fragment', 'series', 'group'] as const;
type NameKey = (typeof NAME_KEYS)[number];

/**
 * The Measurement card: on unless `meta.measurement = false` (a boolean: a string is not a
 * switch) or the value is not measurable. The names are the ones the point sets itself; `group`
 * is the deprecated name that the flows read as the type and fragment the point does not set.
 */
export function measurementCard(point: Config): MeasurementCard {
  const available = measurable(point);
  const value = metaOf(point)['measurement'];
  const names = tableOf(value);
  const card: MeasurementCard = { on: available && value !== false, implicit: value === undefined || value === null, available };
  for (const key of NAME_KEYS) {
    const name = textOf(names[key]);
    if (name !== undefined) {
      card[key] = name;
    }
  }
  const reason = measurementReason(point);
  if (reason) {
    card.reason = reason;
  }
  return card;
}

/**
 * The point with meta.measurement for `card`: off writes `false`; on removes `false`; names write
 * only the keys set; setting type or fragment removes group. A type or fragment counts as set when
 * it differs from the point's own: then both are written as the card shows them (the one not set
 * takes the group's name), so the flows still publish what they did under `group`. Other keys of
 * the table stay. The names of `card` are the point's own: over a `library` point, one that is left
 * out or the same is the library's, and on writes `true` where the library says `false`.
 */
export function withMeasurement(
  point: Config,
  card: { on: boolean; type?: string; fragment?: string; series?: string; group?: string },
  library?: Config
): Config {
  const given = metaOf(library)['measurement'];
  if (!card.on) {
    return withMetaKey(point, 'measurement', given === false ? undefined : false);
  }
  const value = metaOf(point)['measurement'];
  const names = tableOf(value);
  const want: Record<NameKey, string | undefined> = {
    type: textOf(card.type),
    fragment: textOf(card.fragment),
    series: textOf(card.series),
    group: textOf(card.group),
  };
  const setsAnew = (key: 'type' | 'fragment') => want[key] !== undefined && want[key] !== textOf(names[key]);
  if (want.group !== undefined && (setsAnew('type') || setsAnew('fragment'))) {
    want.type ??= want.group;
    want.fragment ??= want.group;
    want.group = undefined;
  }
  const next = differing(patched(names, want, (_, name) => typeof name === 'string'), tableOf(given), NAME_KEYS);
  if (Object.keys(next).length) {
    return withMetaKey(point, 'measurement', next);
  }
  if (given === false) {
    return withMetaKey(point, 'measurement', true);
  }
  // On without names is the default: no key, unless the point says so in its own way (`true`).
  return isTable(value) || value === false ? withMetaKey(point, 'measurement', undefined) : point;
}

// --- Alarm and Event --------------------------------------------------------------------------

/** When an alarm stands or an event is raised: one condition of the `when` table, as the cards edit it. */
export type Condition = (
  | { op: 'true' } // an alarm without `when` (while the value is true), an event `when = { equals = true }`
  | { op: 'above' | 'below'; value?: number; hysteresis?: number } // without a value: not entered yet
  | { op: 'equals' | 'not_equals'; values: (string | number | boolean)[] }
) & {
  /** Keys of the `when` table this condition does not cover, such as a second limit, kept. */
  extra?: Config;
};

/** The durations of an alarm. */
const ALARM_DURATIONS = ['after', 'repeat_after', 'repeat_max'] as const;
export type AlarmDuration = (typeof ALARM_DURATIONS)[number];

/** Why the flows skip an alarm or event. */
type Skippable = Pick<AlarmSpec, 'problem' | 'badDurations'>;

/** One alarm of `meta.alarm`, as its card edits it. */
export interface AlarmSpec {
  type?: string;
  severity?: string;
  text?: string;
  when: Condition;
  /** How long the condition must hold before the alarm is raised. */
  after?: string | number;
  /** How long it is not raised again after that, twice as long each time. */
  repeat_after?: string | number;
  /** keys of this alarm table no field covers, kept */
  extra?: Config;
  /** Why the flows skip this alarm, such as "Severity not valid"; read only, never written. */
  problem?: string;
  /** The keys of its durations that are none, for which the flow skips it too; read only, never written. */
  badDurations?: readonly AlarmDuration[];
  /** What the condition never or always does with the point's value; read only, never written. */
  warning?: string;
}

/** One event of `meta.event`, as its card edits it. */
export interface EventSpec {
  type?: string;
  text?: string;
  /** undefined: on every change */
  when?: Condition;
  /** true: an event for every reading, not only on a change. */
  every?: boolean;
  extra?: Config;
  /** Why the flows skip this event, such as "Condition not valid"; read only, never written. */
  problem?: string;
  /** What the condition never or always does with the point's value; read only, never written. */
  warning?: string;
}

/** The operators of a condition, in the order the cards offer them. */
const OPS: readonly Condition['op'][] = ['true', 'above', 'below', 'equals', 'not_equals'];

/** The operators a value can meet: the flows compare by type, so a number is never `true`. */
const OPS_OF: Readonly<Record<ValueKind, readonly Condition['op'][]>> = {
  boolean: ['true', 'equals', 'not_equals'],
  number: ['above', 'below', 'equals', 'not_equals'],
  string: ['equals', 'not_equals'],
};

/** The operators to offer for a value of `kind`, all when that isn't known, with the one the file has. */
export function conditionOps(kind: ValueKind | undefined, current?: Condition['op']): Condition['op'][] {
  return OPS.filter(op => !kind || OPS_OF[kind].includes(op) || op === current);
}

/** What a new alarm starts with: the first operator the value can meet, with nothing entered. */
export function startCondition(kind: ValueKind | undefined): Condition {
  return withOp(undefined, conditionOps(kind)[0]);
}

/**
 * A condition with another operator, keeping the value where the operators share one. The old
 * operator's key goes, and so does one that would be read in place of the new one. The other keys of
 * the `when` stay, and one the new operator has there already, such as the second limit of a band,
 * becomes its value. "While true" has no `when`.
 */
export function withOp(when: Condition | undefined, op: Condition['op']): Condition {
  if (op === 'true') {
    return { op };
  }
  if (when?.op === op) {
    return when;
  }
  const rest: Config = { ...when?.extra };
  const kept = readCondition(op in rest ? { [op]: rest[op] } : undefined);
  for (const key of READ_ORDER.slice(0, READ_ORDER.indexOf(op) + 1)) {
    delete rest[key];
  }
  let hysteresis = when && 'hysteresis' in when ? when.hysteresis : undefined;
  const values = kept ?? when;
  if (op === 'above' || op === 'below') {
    if (typeof rest['hysteresis'] === 'number') {
      hysteresis ??= rest['hysteresis'];
      delete rest['hysteresis'];
    }
    const value = values && 'values' in values ? values.values.find(v => typeof v === 'number') : values && 'value' in values ? values.value : undefined;
    return {
      op,
      ...(typeof value === 'number' ? { value } : {}),
      ...(hysteresis !== undefined ? { hysteresis } : {}),
      ...(Object.keys(rest).length ? { extra: rest } : {}),
    };
  }
  if (hysteresis !== undefined && LIMITS.some(limit => limit in rest)) {
    rest['hysteresis'] = hysteresis; // it is the other limit's, too
  }
  return {
    op,
    values: values && 'values' in values ? values.values : values && 'value' in values && values.value !== undefined ? [values.value] : [],
    ...(Object.keys(rest).length ? { extra: rest } : {}),
  };
}

const LIMITS = ['above', 'below'] as const;
/** With several in one `when`, the first is the card's operator and the others are "Also …". */
const READ_ORDER = ['equals', 'not_equals', ...LIMITS] as const;

/** What the choices of When hold: the condition, or a `when` that the flows can't use. */
export interface HeldWhen {
  when?: Condition;
  unusable?: unknown;
}
export type WhenMemory = ChoiceMemory<HeldWhen>;

const heldWhen = (spec: { when?: Condition; extra?: Config }): HeldWhen => ({ when: spec.when, unusable: spec.extra?.['when'] });

/**
 * The alarm or event after its When went from one choice to another: with the condition that choice
 * had before, while nothing of the condition was edited since, else with a `fresh` one.
 */
export function withWhen<S extends { when?: Condition; extra?: Config }>(spec: S, from: string, to: string, memory: WhenMemory, fresh: () => Condition | undefined): S {
  const { when, unusable } = memory.turn(from, heldWhen(spec), to, () => ({ when: fresh() }));
  const { extra: before, ...rest } = spec;
  const extra = { ...without(before ?? {}, ['when']), ...(unusable === undefined ? {} : { when: unusable }) };
  return { ...rest, when, ...(Object.keys(extra).length ? { extra } : {}) } as S;
}

/** The alarm or event as it was with another choice of When, while that would bring it back. */
export function formerWhen<S extends { when?: Condition; extra?: Config }>(spec: S, choice: string, memory: WhenMemory): Pick<S, 'when' | 'extra'> | undefined {
  const held = memory.recall(choice, heldWhen(spec));
  return held && { when: held.when, ...(held.unusable === undefined ? {} : { extra: { when: held.unusable } }) };
}

/** A point's alarm with another operator of its condition. */
export const withAlarmOp = (alarm: AlarmSpec, op: Condition['op'], memory: WhenMemory): AlarmSpec => withWhen(alarm, alarm.when.op, op, memory, () => withOp(alarm.when, op));

/** A point's event with another operator, or raised on every change. */
export const withEventOp = (event: EventSpec, op: Condition['op'] | 'change', memory: WhenMemory): EventSpec =>
  withWhen(event, event.when?.op ?? 'change', op, memory, () => (op === 'change' ? undefined : withOp(event.when, op)));

const ALSO: Readonly<Record<string, string>> = { above: 'above', below: 'below', equals: 'equals', not_equals: 'not equals' };

/**
 * What else the `when` of a condition holds, in a few words: another condition, which raises as
 * well ("Also below 10"), and the keys the flows don't know ("Also set: foo"). Undefined for none.
 */
export function alsoText(when: Condition | undefined): string | undefined {
  const extra = Object.entries(when?.extra ?? {}).filter(([key]) => key !== 'hysteresis');
  const known = extra.filter(([key]) => ALSO[key]).map(([key, value]) => `${ALSO[key]} ${listOf(value).join(', ')}`.trim());
  const other = extra.filter(([key]) => !ALSO[key]).map(([key]) => key);
  return [...(known.length ? [`Also ${known.join(', ')}`] : []), ...(other.length ? [`Also set: ${other.join(', ')}`] : [])].join('. ') || undefined;
}

/** Values typed as a list, each of the type the point's value has where it can be, as the flows compare by type. */
export function parseValues(text: string, kind?: ValueKind): (string | number | boolean)[] {
  return text
    .split(',')
    .map(v => v.trim())
    .filter(Boolean)
    .map(v => {
      if (kind !== 'number' && kind !== 'string' && (v === 'true' || v === 'false')) {
        return v === 'true';
      }
      return kind !== 'boolean' && kind !== 'string' && Number.isFinite(Number(v)) ? Number(v) : v;
    });
}

/** Whether the condition still needs its limit or values. */
export function needsValue(when: Condition | undefined): boolean {
  return when?.op === 'above' || when?.op === 'below'
    ? when.value === undefined || !Number.isFinite(when.value)
    : when?.op === 'equals' || when?.op === 'not_equals'
      ? !when.values.length
      : false;
}

/** What the field of a condition says while its limit or values are missing. */
export const VALUE_NEEDED = 'Value needed';

/** Whether one of the point's alarms still needs its limit or values. */
export function alarmNeedsValue(point: Config): boolean {
  return alarmsOf(point).some(a => needsValue(a.when));
}

/** The severities ot-alarm accepts, as written. */
export const ALARM_SEVERITIES: readonly string[] = ['critical', 'major', 'minor', 'warning'];

/** A value usable as one MQTT topic level, as the flows require of an alarm or event type. */
const isTopicLevel = (value: unknown): boolean => typeof value === 'string' && /^[^/+#]+$/.test(value);

/** What is left of `table` without `keys`, or undefined when nothing is. */
function without(table: Config, keys: readonly string[]): Config | undefined {
  const rest: Config = { ...table };
  for (const key of keys) {
    delete rest[key];
  }
  return Object.keys(rest).length ? rest : undefined;
}

/**
 * A `when` table as a condition, or undefined when it names none the flows know (ot-alarm
 * `conditionOf`): `equals` or `not_equals` with a value or a list, `above` or `below` with a
 * number, or with the empty text of a limit not entered yet. The flows raise while ANY of its
 * conditions holds; the first of these, in the flows' order, is the condition, and the other keys
 * stay in its `extra`.
 */
function readCondition(when: unknown): Condition | undefined {
  if (!isTable(when)) {
    return undefined;
  }
  for (const op of READ_ORDER) {
    const value = when[op];
    if (value === undefined) {
      continue;
    }
    if (op === 'equals' || op === 'not_equals') {
      const extra = without(when, [op]);
      return { op, values: listOf(value) as (string | number | boolean)[], ...(extra ? { extra } : {}) };
    }
    if (value === '' || (typeof value === 'number' && Number.isFinite(value))) {
      const hysteresis = typeof when['hysteresis'] === 'number' ? (when['hysteresis'] as number) : undefined;
      const extra = without(when, hysteresis === undefined ? [op] : [op, 'hysteresis']);
      return { op, ...(value === '' ? {} : { value }), ...(hysteresis !== undefined ? { hysteresis } : {}), ...(extra ? { extra } : {}) };
    }
  }
  return undefined;
}

/**
 * The `when` table of a condition, or undefined for none. An alarm's "while the value is true" is
 * no `when`; an event's is `equals = true` (raised when the value becomes true). `equals` and
 * `not_equals` write a single value when there is one, a list otherwise. A limit not entered yet is
 * written as an empty text, which the flows skip: the file keeps the operator, and its checks ask
 * for the value.
 */
function conditionTable(condition: Condition | undefined, event: boolean): Config | undefined {
  if (!condition) {
    return undefined;
  }
  const table: Config = {};
  switch (condition.op) {
    case 'true':
      if (!event) {
        return undefined;
      }
      table['equals'] = true;
      break;
    case 'above':
    case 'below':
      table[condition.op] = needsValue(condition) ? '' : condition.value;
      if (typeof condition.hysteresis === 'number' && Number.isFinite(condition.hysteresis)) {
        table['hysteresis'] = condition.hysteresis;
      }
      break;
    case 'equals':
    case 'not_equals':
      table[condition.op] = condition.values.length === 1 ? condition.values[0] : [...condition.values];
      break;
  }
  return withExtra(table, condition.extra);
}

/** `table` with the keys of `extra` it does not set itself. */
function withExtra(table: Config, extra: Config | undefined): Config {
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (!(key in table) && value !== undefined) {
      table[key] = value;
    }
  }
  return table;
}

/** The alarm or event tables `meta[key]` declares: one table or a list of them. */
function entriesOf(point: Config, key: 'alarm' | 'event'): Config[] {
  return listOf(metaOf(point)[key]).filter(isTable);
}

function readAlarm(entry: Config): AlarmSpec {
  const spec: AlarmSpec = { when: { op: 'true' } };
  const extra: Config = {};
  for (const [key, value] of Object.entries(entry)) {
    const condition = key === 'when' ? readCondition(value) : undefined;
    if ((key === 'type' || key === 'severity' || key === 'text') && typeof value === 'string') {
      spec[key] = value;
    } else if ((key === 'after' || key === 'repeat_after') && (typeof value === 'string' || typeof value === 'number')) {
      spec[key] = value;
    } else if (condition) {
      spec.when = condition;
    } else {
      extra[key] = value; // an unknown key, or a value no field can show (a `when` the flows cannot use)
    }
  }
  if (Object.keys(extra).length) {
    spec.extra = extra;
  }
  return spec;
}

/** The keys of an alarm that no field shows; its durations have fields only with `durations`. A condition that can't be used is told on its own. */
export function keptKeys(alarm: AlarmSpec, durations: boolean): string[] {
  const hidden = durations ? [] : (['after', 'repeat_after'] as const).filter(key => alarm[key] !== undefined);
  return [...hidden, ...Object.keys(alarm.extra ?? {}).filter(key => key !== 'when')];
}

/** `equals = true` alone is an event's "when the value becomes true", which writes it. */
const isTrue = (c: Condition): boolean => c.op === 'equals' && c.values.length === 1 && c.values[0] === true && !c.extra;

function readEvent(entry: Config): EventSpec {
  const spec: EventSpec = {};
  const extra: Config = {};
  for (const [key, value] of Object.entries(entry)) {
    const condition = key === 'when' ? readCondition(value) : undefined;
    if ((key === 'type' || key === 'text') && typeof value === 'string') {
      spec[key] = value;
    } else if (condition) {
      spec.when = isTrue(condition) ? { op: 'true' } : condition;
    } else if (key === 'every' && value === true) {
      spec.every = true;
    } else {
      extra[key] = value;
    }
  }
  if (Object.keys(extra).length) {
    spec.extra = extra;
  }
  return spec;
}

function alarmTable(spec: AlarmSpec): Config {
  const table: Config = {};
  for (const key of ['type', 'severity', 'text'] as const) {
    const value = textOf(spec[key]);
    if (value !== undefined) {
      table[key] = value;
    }
  }
  const when = conditionTable(spec.when, false);
  if (when) {
    table['when'] = when;
  }
  for (const key of ['after', 'repeat_after'] as const) {
    const value = spec[key];
    if (value !== undefined && value !== '') {
      table[key] = value;
    }
  }
  return withExtra(table, spec.extra);
}

function eventTable(spec: EventSpec): Config {
  const table: Config = {};
  for (const key of ['type', 'text'] as const) {
    const value = textOf(spec[key]);
    if (value !== undefined) {
      table[key] = value;
    }
  }
  const when = conditionTable(spec.when, true);
  if (when) {
    table['when'] = when;
  }
  if (spec.every === true) {
    table['every'] = true;
  }
  return withExtra(table, spec.extra);
}

/** A duration as ot-alarm reads it (`durationOf`): as the connectors do, or a number, in seconds. */
export const isAlarmDuration = (value: unknown): boolean =>
  typeof value === 'number' ? Number.isFinite(value) && value >= 0 : parseDuration(value) !== undefined;

/** The durations of an alarm that are none. */
const badDurationsOf = (entry: Config): AlarmDuration[] =>
  ALARM_DURATIONS.filter(key => entry[key] !== undefined && entry[key] !== null && !isAlarmDuration(entry[key]));

/** Whether the flows skip the alarm or event. */
export const isSkipped = (spec: Skippable): boolean => !!spec.problem || !!spec.badDurations?.length;

/**
 * Why the flows skip an entry, as ot-alarm and ot-event check it: a type that is not one topic
 * level (default `<point>_alarm`), an unknown severity, or a `when` with no condition they know.
 * The durations are told on their own.
 */
function entryProblem(entry: Config, defaultType: string, alarm: boolean): string | undefined {
  if (!isTopicLevel(entry['type'] === undefined ? defaultType : entry['type'])) {
    return 'Type not valid';
  }
  if (alarm && entry['severity'] !== undefined && !ALARM_SEVERITIES.includes(entry['severity'])) {
    return 'Severity not valid';
  }
  if (entry['when'] !== undefined && !readCondition(entry['when'])) {
    return 'Condition not valid';
  }
  return undefined;
}

const VALUE_TEXT: Readonly<Record<ValueKind, string>> = { number: 'a number', boolean: 'a boolean', string: 'text' };

/**
 * Whether a `when` table, or an alarm without one, can never hold for a value of `kind`, or always
 * does: the flows compare with `===` and take limits only for numbers (ot-alarm `evaluate`), so
 * `equals = "1"` never meets the number 1 and `not_equals = "1"` always does. Undefined when it
 * depends on the value, or the value's kind isn't known. An event that is raised `onChange`, when
 * its condition starts to hold (ot-event takes the first reading as the baseline), is never raised
 * for one that always holds.
 */
function conditionWarning(when: unknown, kind: ValueKind | undefined, onChange: boolean): string | undefined {
  if (!kind || !isTable(when)) {
    return undefined;
  }
  const lists = (key: string) => listOf(when[key]).some(value => kindOfValue(value) === kind);
  if (when['not_equals'] !== undefined) {
    return lists('not_equals') ? undefined : onChange ? 'Never raised: the condition always holds' : `Always raised: the value is ${VALUE_TEXT[kind]}`;
  }
  const limited = kind === 'number' && (typeof when['above'] === 'number' || typeof when['below'] === 'number');
  return limited || lists('equals') ? undefined : `Never raised: the value is ${VALUE_TEXT[kind]}`;
}

/**
 * The specs of `meta[key]` with the problem of each entry: its own, or a type an earlier usable
 * entry of the point has, as the flows keep only the first declaration of a type. An entry without
 * one, whose condition has its value, gets the warning of a condition that never or always holds.
 */
function specsOf<S extends Skippable & { when?: Condition; warning?: string }>(
  point: Config,
  key: 'alarm' | 'event',
  read: (entry: Config) => S,
  defaultType = `${String(point['id'] ?? '')}_${key}`,
  kind = valueKind(point)
): S[] {
  const taken = new Set<string>();
  return entriesOf(point, key).map(entry => {
    // A copy, so a spec's lists and tables are not the point's.
    const spec = read(structuredClone(entry));
    let problem = entryProblem(entry, defaultType, key === 'alarm');
    const bad = key === 'alarm' ? badDurationsOf(entry) : [];
    if (bad.length) {
      spec.badDurations = bad;
    } else if (!problem) {
      const type = String(entry['type'] ?? defaultType);
      problem = taken.has(type) ? `Same type as another ${key}` : undefined;
      taken.add(type);
    }
    if (problem) {
      spec.problem = problem;
    } else if (!needsValue(spec.when)) {
      const warning = conditionWarning(entry['when'] ?? (key === 'alarm' ? { equals: true } : undefined), kind, key === 'event' && entry['every'] !== true);
      if (warning) {
        spec.warning = warning;
      }
    }
    return spec;
  });
}

/** The alarms the point declares (a table or a list of tables), in order, each with its problem if the flows skip it. */
export function alarmsOf(point: Config): AlarmSpec[] {
  return specsOf(point, 'alarm', readAlarm);
}

/** The events the point declares (a table or a list of tables), in order, each with its problem if the flows skip it. */
export function eventsOf(point: Config): EventSpec[] {
  return specsOf(point, 'event', readEvent);
}

/**
 * The alarms a device declares on its connection, in its own `meta`: ot-alarm evaluates them on the
 * link status, a text. One without `when` stands while that is not "connected".
 */
export function connectionAlarmsOf(device: Config): AlarmSpec[] {
  return specsOf(device, 'alarm', readAlarm, CONNECTION_ALARM_TYPE, 'string').map(spec => {
    const { warning, ...rest } = spec;
    return warning && spec.when.op !== 'true' ? spec : rest;
  });
}

/** The type of a connection alarm that names none. */
export const CONNECTION_ALARM_TYPE = 'link_alarm';

/** What the file's checks say about an alarm or event, at its path below the point. */
export interface MetaFinding {
  path: string;
  message: string;
  /** A missing value and a delay that is no duration are problems; what the flows skip otherwise, and a condition that never or always holds, warnings. */
  blocks: boolean;
}

/** The durations of the alarm at `place` that are none. */
export const durationFindings = (place: string, spec: Skippable): MetaFinding[] =>
  (spec.badDurations ?? []).map(key => ({ path: `${place}/${key}`, message: NOT_A_DURATION, blocks: true }));

/** The point's alarms and events that the flows skip, or whose condition needs a value, or never or always holds. */
export function metaFindings(point: Config): MetaFinding[] {
  const findings: MetaFinding[] = [];
  for (const key of ['alarm', 'event'] as const) {
    const specs = key === 'alarm' ? alarmsOf(point) : eventsOf(point);
    const list = metaOf(point)[key];
    // A spec per table: where the list holds something else too, its index differs.
    const places = Array.isArray(list) ? list.flatMap((entry, i) => (isTable(entry) ? [`/meta/${key}/${i}`] : [])) : [`/meta/${key}`];
    specs.forEach((spec, i) => {
      findings.push(...durationFindings(places[i], spec));
      if (needsValue(spec.when)) {
        findings.push({ path: `${places[i]}/when/${spec.when!.op}`, message: VALUE_NEEDED, blocks: true });
      } else if (spec.problem) {
        findings.push({ path: places[i], message: `${spec.problem}: the ${key} is skipped`, blocks: false });
      } else if (spec.warning) {
        findings.push({ path: places[i], message: spec.warning, blocks: false });
      }
    });
  }
  return findings;
}

/**
 * The point with `meta[key]` holding `tables`. A table equal to one the point holds (read the
 * same) keeps that entry as written, so a list changes only where its specs did. None removes
 * the key, one writes a table (a list of one when the point holds a list), more a list.
 *
 * Over a `library` point that has alarms or events itself, none writes `false` (an empty list would
 * keep the samples coming, measure.rs `publishes_sample`), the library's own write nothing, and one
 * writes the table that gives it on top of the library's, since the connectors read `event.every`
 * only from a table. Where no table does, the list replaces the library's.
 */
function withEntries(point: Config, key: 'alarm' | 'event', tables: Config[], readBack: (entry: Config) => Config, library?: Config): Config {
  const own = metaOf(point)[key];
  const given = metaOf(library)[key];
  const current = metaOf(inForce(point, library))[key];
  const originals = listOf(current).filter(isTable);
  const keys = originals.map(entry => canonical(readBack(entry)));
  const used = new Set<number>();
  const written = tables.map(table => {
    const want = canonical(table);
    const at = keys.findIndex((k, i) => !used.has(i) && k === want);
    if (at < 0) {
      return table;
    }
    used.add(at);
    return originals[at];
  });
  if (written.length === originals.length && written.every((table, i) => table === originals[i])) {
    return point;
  }
  if (!written.length) {
    return withMetaKey(point, key, given === undefined || given === null || given === false ? undefined : false);
  }
  const inherited = listOf(given).filter(isTable);
  if (written.length === inherited.length && written.every((table, i) => same(readBack(table), readBack(inherited[i])))) {
    return withMetaKey(point, key, undefined);
  }
  if (written.length > 1) {
    return withMetaKey(point, key, written);
  }
  if (isTable(given)) {
    return withMetaKey(point, key, tableOver(given, written[0]) ?? written);
  }
  return withMetaKey(point, key, Array.isArray(own) && !inherited.length ? written : written[0]);
}

/**
 * 0 alarms removes meta.alarm, 1 writes a table, more write a list of tables; extra keys stay. Over
 * a `library` point, `alarms` are the ones in force and only what differs is written.
 */
export function withAlarms(point: Config, alarms: readonly AlarmSpec[], library?: Config): Config {
  return withEntries(point, 'alarm', alarms.map(alarmTable), entry => alarmTable(readAlarm(entry)), library);
}

/** As withAlarms, for meta.event. */
export function withEvents(point: Config, events: readonly EventSpec[], library?: Config): Config {
  return withEntries(point, 'event', events.map(eventTable), entry => eventTable(readEvent(entry)), library);
}

/** ot-alarm's defaults, for placeholders: type "<point>_alarm", severity "major", text "{point} is {value}". */
export function alarmDefaults(pointId: string): { type: string; severity: string; text: string } {
  return { type: `${pointId}_alarm`, severity: 'major', text: '{point} is {value}' };
}

/** ot-event's defaults: type "<point>_event", text "{point} changed to {value}", or "{point} is {value}" with a condition. */
export function eventDefaults(pointId: string, when?: Condition): { type: string; text: string } {
  return { type: `${pointId}_event`, text: when ? '{point} is {value}' : '{point} changed to {value}' };
}

// --- Parameter --------------------------------------------------------------------------------

/** The Parameter card: whether the point is a parameter, and the options that name its sets and key. */
export interface ParameterCard {
  on: boolean;
  /** On or off only because of `access`, with no meta.parameter. */
  implicit: boolean;
  writable: boolean;
  set?: string | string[];
  group?: string | string[];
  key?: string;
  fragment?: string;
}

/** Whether a `set` or `group` value is one the card shows: a string or a list of strings. */
const isNames = (value: unknown): value is string | string[] =>
  typeof value === 'string' || (Array.isArray(value) && value.every(v => typeof v === 'string'));

/** A card's set or group as written: a non-empty string, the non-empty strings of a list, else undefined. */
function namesToWrite(value: string | string[] | undefined): string | string[] | undefined {
  if (Array.isArray(value)) {
    const names = value.filter(v => typeof v === 'string' && v !== '');
    return names.length ? names : undefined;
  }
  return textOf(value);
}

/**
 * The Parameter card (§5.2): a writable point is a parameter unless `meta.parameter = false`, a
 * read-only one only with `meta.parameter = true`, a table or a set name (any other value counts
 * as on, as the flow reads it). A method never is. A bare string `meta.parameter = "x"` reads as
 * the set `x`.
 */
export function parameterCard(point: Config): ParameterCard {
  const writable = isWritable(point);
  const value = metaOf(point)['parameter'];
  const implicit = value === undefined || value === null;
  const card: ParameterCard = { on: !isMethod(point) && value !== false && (writable || !implicit), implicit, writable };
  if (typeof value === 'string' && value) {
    card.set = value;
  }
  const options = tableOf(value);
  for (const key of ['set', 'group'] as const) {
    const names = options[key];
    if (isNames(names) && names.length) {
      card[key] = Array.isArray(names) ? [...names] : names;
    }
  }
  for (const key of ['key', 'fragment'] as const) {
    const text = textOf(options[key]);
    if (text !== undefined) {
      card[key] = text;
    }
  }
  return card;
}

/**
 * Writable and on with no options removes meta.parameter; writable and off writes false;
 * read-only and on writes true; options write a table (a bare string meta.parameter = "x" reads as
 * set). The table keeps its other keys (`title`, `min`, `max` and the like), and a point with
 * such keys stays a table when on; a set alone that the point writes as a bare string stays one.
 * A method point is left alone: it is never a parameter.
 *
 * The options of `card` are the point's own: over a `library` point, one that is left out or the
 * same is the library's. A library's set name alone is different: a table of the point hides it. Off and on write `false` and `true` only where the point without
 * meta.parameter of its own is the other.
 */
export function withParameter(
  point: Config,
  card: { on: boolean; set?: string | string[]; group?: string | string[]; key?: string; fragment?: string },
  library?: Config
): Config {
  if (isMethod(inForce(point, library))) {
    return point;
  }
  const byItself = parameterCard(inForce(withMetaKey(point, 'parameter', undefined), library)).on;
  if (!card.on) {
    return withMetaKey(point, 'parameter', byItself ? false : undefined);
  }
  const current = metaOf(point)['parameter'];
  const given = metaOf(library)['parameter'];
  const wanted = patched(
    tableOf(current),
    { set: namesToWrite(card.set), group: namesToWrite(card.group), key: textOf(card.key), fragment: textOf(card.fragment) },
    (key, value) => (key === 'set' || key === 'group' ? isNames(value) : typeof value === 'string')
  );
  if (typeof given === 'string' && given) {
    // The library's set name: a table replaces it instead of adding to it, so the table has to name
    // it where it was in force before, and only there.
    const hidden = isTable(current) || current === true;
    const options = hidden || typeof current === 'string' ? wanted : { set: given, ...wanted };
    const only = Object.keys(options).length === 1 ? options['set'] : undefined;
    if (!Object.keys(options).length) {
      return withMetaKey(point, 'parameter', hidden ? true : undefined);
    }
    return withMetaKey(point, 'parameter', only !== undefined && only === current ? current : only === given ? undefined : options);
  }
  const options = differing(wanted, tableOf(given), OPTION_KEYS);
  if (!Object.keys(options).length) {
    return withMetaKey(point, 'parameter', byItself ? undefined : true);
  }
  const bare = typeof current === 'string' && Object.keys(options).length === 1 && options['set'] === current;
  return withMetaKey(point, 'parameter', bare ? current : options);
}

/** The options of meta.parameter that the card has fields for. */
const OPTION_KEYS = ['set', 'group', 'key', 'fragment'];

// --- the cards' switches ----------------------------------------------------------------------

/** The kinds whose card is a switch. */
export type CardKind = 'measurement' | 'alarm' | 'event' | 'parameter';

/**
 * The point with a card switched on or off. On brings back the library's own alarms or events, else
 * starts an alarm on the first condition its value can meet, and an event on every change. With
 * `memory`, switching back gives the point as it was before the switch.
 */
export function withCard(point: Config, kind: CardKind, on: boolean, library?: Config, memory?: SwitchMemory): Config {
  const fresh = (): Config => {
    switch (kind) {
      case 'measurement':
        return withMeasurement(point, { ...measurementCard(point), on }, library);
      case 'parameter':
        return withParameter(point, { ...parameterCard(point), on }, library);
      case 'alarm':
        return withAlarms(point, on ? orElse(alarmsOf(library ?? {}), { when: startCondition(valueKind(inForce(point, library))) }) : [], library);
      case 'event':
        return withEvents(point, on ? orElse(eventsOf(library ?? {}), {}) : [], library);
    }
  };
  if (!memory) {
    return fresh();
  }
  const means = (value: unknown) => kindsOf(inForce(withMetaKey(point, kind, value), library)).includes(kind);
  return withMetaKey(point, kind, memory.turn(on, metaOf(point)[kind], means, () => metaOf(fresh())[kind]));
}

/** `list`, or a list of `one` when it is empty. */
const orElse = <T>(list: T[], one: T): T[] => (list.length ? list : [one]);

// --- samples ----------------------------------------------------------------------------------

/**
 * Whether the point's event is raised on every sample, which keeps its readings out of aggregates
 * (measure.rs `every_event`). The connectors read it only from a table, not from a list of events.
 */
export function everyEvent(point: Config): boolean {
  return metaOf(point)['event']?.every === true;
}

/**
 * Whether the point publishes its samples in grouped output, as the connectors decide (measure.rs
 * `publishes_sample`): `sample` where it is set, else for an alarm, an event or a parameter in
 * `meta`, and for a point that can be written.
 */
export function publishesSamples(point: Config): boolean {
  if (typeof point['sample'] === 'boolean') {
    return point['sample'];
  }
  const meta = metaOf(point);
  const declared = (value: unknown) => value !== undefined && value !== null && value !== false;
  return isWritable(point) || ['alarm', 'event', 'parameter'].some(key => declared(meta[key]));
}

/** Whether the point publishes its samples without a `sample` of its own: what its switch falls back to. */
export function samplesByDefault(point: Config, library?: Config): boolean {
  return publishesSamples(inForce(without(point, ['sample']) ?? {}, library));
}

/** The kinds of the point that are made from its samples, which go missing when it publishes none. */
export function kindsFromSamples(point: Config): PointKind[] {
  return kindsOf(point).filter(kind => kind === 'alarm' || kind === 'event' || kind === 'parameter');
}

/** A set name or key the flows use verbatim: a plain identifier (ot-parameter-state `isValidSet`). */
const SET_NAME = /^[A-Za-z0-9_]+$/;

/** Whether the flows take `name` as a set name or literal fragment; they skip any other. */
export const isSetName = (name: string): boolean => SET_NAME.test(name);

/** Trimmed as the SDKs trim a device type: C's whitespace, not JavaScript's. */
const trimC = (text: string): string => text.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, '');

/** The names a `set` or `group` option holds: one string or a list, without empty or repeated ones. */
export function namesIn(value: unknown): string[] {
  const names: string[] = [];
  for (const name of Array.isArray(value) ? value : [value]) {
    if (typeof name === 'string' && name && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

/** The set a key `<set>.<key>` names: split at its only dot, both halves non-empty (descriptor.rs `dotted_key`). */
export function dottedSet(key: unknown): string | undefined {
  if (typeof key !== 'string') {
    return undefined;
  }
  const dot = key.indexOf('.');
  return dot > 0 && dot < key.length - 1 && !key.includes('.', dot + 1) ? key.slice(0, dot) : undefined;
}

/**
 * The set names the flows derive for a point (contract §5.2), for the placeholder; [] for a
 * literal fragment. As ot-parameter-state derives them, whether or not the point is a parameter
 * now: a key `<set>.<key>` names its set, then `set` (verbatim), then for each `group` (default
 * "control") `<device type, else protocol>_<group>_parameters` with every run of characters
 * outside [A-Za-z0-9] folded to one `_`. A name that is not a plain identifier is skipped, as the
 * flow skips it.
 */
export function parameterSets(point: Config, deviceType: string | undefined, protocol: string): string[] {
  const value = metaOf(point)['parameter'];
  const options = typeof value === 'string' ? { set: value } : tableOf(value);
  const fragment = options['fragment'];
  if (typeof fragment === 'string' && SET_NAME.test(fragment)) {
    return [];
  }
  const named = dottedSet(options['key']);
  if (named !== undefined && SET_NAME.test(named)) {
    return [named];
  }
  const absolute = namesIn(options['set']).filter(name => SET_NAME.test(name));
  if (absolute.length) {
    return absolute;
  }
  const qualifier = trimC(deviceType ?? '') || protocol;
  const groups = namesIn(options['group']);
  const sets = (groups.length ? groups : ['control']).map(group => `${qualifier}_${group}_parameters`.replace(/[^A-Za-z0-9]+/g, '_'));
  return [...new Set(sets)];
}

/**
 * Where the flows publish a parameter (contract §5.2), for the Parameter card: `<set>.<key>` for
 * each set, with the key's part after a dot for a dotted key, else the key or the point's `id`; or
 * the literal fragment alone.
 */
export function parameterPaths(point: Config, deviceType: string | undefined, protocol: string, id: string): string[] {
  const value = metaOf(point)['parameter'];
  const options = typeof value === 'string' ? { set: value } : tableOf(value);
  const fragment = options['fragment'];
  if (typeof fragment === 'string' && SET_NAME.test(fragment)) {
    return [fragment];
  }
  const key = typeof options['key'] === 'string' && options['key'] ? options['key'] : id;
  const inSet = dottedSet(key) === undefined ? key : key.slice(key.indexOf('.') + 1);
  // A key the flows can't publish under gives way to the point's ID (ot-parameter-state `keyName`).
  return parameterSets(point, deviceType, protocol).map(set => `${set}.${SET_NAME.test(inSet) ? inSet : id}`);
}

/** What each field of the Parameter card is for. */
export const PARAMETER_FIELD_HINTS = {
  set: 'Parameter set on the device',
  group: 'Part of the set name',
  key: 'Name in the set',
  fragment: 'Instead of set and key',
} as const;

/**
 * Why a field of the Parameter card doesn't apply, as the flows read the options (contract §5.2):
 * a fragment leaves out set, group and key, a dotted key names the set, and a set wins over group.
 */
export function parameterFieldUnused(field: keyof typeof PARAMETER_FIELD_HINTS, card: ParameterCard): string | undefined {
  if (field === 'fragment') {
    return undefined;
  }
  if (card.fragment !== undefined && SET_NAME.test(card.fragment)) {
    return 'Not used with a fragment';
  }
  if (field === 'key') {
    return undefined;
  }
  const named = card.key === undefined ? undefined : dottedSet(card.key);
  if (named !== undefined && SET_NAME.test(named)) {
    return 'The key names the set';
  }
  return field === 'group' && namesIn(card.set).some(name => SET_NAME.test(name)) ? 'Not used with a set' : undefined;
}

// --- Also set ---------------------------------------------------------------------------------

/** meta.on_change, deadband, min_interval and debounce: deprecated, listed under Also set. */
export const DEPRECATED_META_KEYS: readonly string[] = ['on_change', 'deadband', 'min_interval', 'debounce'];

/** The deprecated reporting keys the point's `meta` sets, in its order (ot-measurement: use `report`). */
export function deprecatedMetaKeys(point: Config): string[] {
  return Object.keys(metaOf(point)).filter(key => DEPRECATED_META_KEYS.includes(key));
}

/**
 * Keys of meta that no card covers (not measurement, alarm, event, parameter, nor deprecated ones),
 * in order. A method shows no cards, so for one these are every key but the deprecated ones.
 */
export function otherMetaKeys(point: Config): string[] {
  const covered = isMethod(point) ? DEPRECATED_META_KEYS : [...CARD_META_KEYS, ...DEPRECATED_META_KEYS];
  return Object.keys(metaOf(point)).filter(key => !covered.includes(key));
}
