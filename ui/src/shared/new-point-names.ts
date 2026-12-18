/**
 * The names a new point gets in Cumulocity, what keeps it from being added and what may surprise,
 * and what Add creates, for the rows and the Preview of Browse server (design.md of
 * browse-server-drawer, D12):
 *
 * - a measurement's type, fragment and series by contract §5.5 (in-force.ts), as Cumulocity stores
 *   them (doc/measurement-output.md);
 * - each alarm's and event's type, severity and condition, with ot-alarm's and ot-event's defaults;
 * - a parameter's set and key, or its literal fragment (§5.2), held in a fragment of the device.
 *
 * A set name or literal fragment the flows would skip is to fix. Two points with one series in
 * grouped output, as `seriesProblems` compares them, or with one key in a set, are warnings, as is
 * an alarm or event without the value of its condition.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import type { Config } from '../generated/config-builder';
import { isTable, tablesOf } from './grouping-check';
import { type InForce, isGrouped, measurementNamesInForce } from './in-force';
import type { LibraryCatalog } from './libraries';
import {
  type AlarmSpec,
  type CardKind,
  type Condition,
  type EventSpec,
  VALUE_NEEDED,
  alarmDefaults,
  alarmsOf,
  dottedSet,
  eventDefaults,
  eventsOf,
  isMethod,
  isSetName,
  measurementCard,
  namesIn,
  needsValue,
  parameterCard,
  parameterPaths,
  valueKind,
} from './point-meta';
import { contextOf } from './point-views';
import { deviceRows } from './points-model';

/** What the names of new points depend on: the file, and the device they go to (none in a library or a new device). */
export interface NamesContext {
  config: Config;
  device?: number;
  /** The device type in force, which names parameter sets. */
  deviceType?: string;
  protocol: string;
  /** For `{device}` in the text of an alarm or event. */
  deviceName?: string;
}

/** One name of a line: the point's own, or inherited or a default. */
export interface NamePart {
  text: string;
  own: boolean;
}

export type LineKind = CardKind | 'method' | 'none';

/** A line of a row: a kind and the names it gets, with what is wrong with them. */
export interface NameLine {
  kind: LineKind;
  /** The alarm's or event's place among the point's. */
  index?: number;
  parts: NamePart[];
  /** Keeps the point from being added. */
  error?: string;
  warning?: string;
}

/** The names of one new point, before they are compared with the others. */
export interface PointNames {
  lines: NameLine[];
  /** Type, fragment and series as one key, where the point's value is a series of grouped output. */
  series?: string;
  /** Where its parameter goes: `<set>.<key>`, or a literal fragment. */
  keys: string[];
  /** Why it can't be added as it is. */
  error?: string;
}

/** A row's lines, with the warnings of names the device or another new point has too. */
export interface RowNames {
  lines: NameLine[];
  error?: string;
  warnings: number;
}

/** The series and parameter keys of the device's points, with the first point that has each. */
export interface UsedNames {
  series: ReadonlyMap<string, string>;
  keys: ReadonlyMap<string, string>;
}

export const NO_NAMES: UsedNames = { series: new Map(), keys: new Map() };

/** A set name or literal fragment the flows would skip. */
export const SET_NAME_PROBLEM = 'Set: letters, digits and _ only';
export const FRAGMENT_NAME_PROBLEM = 'Fragment: letters, digits and _ only';
/** A key the flows can't publish under, so they take the point's ID (ot-parameter-state `keyName`). */
export const KEY_NAME_PROBLEM = 'Key: letters, digits and _, or set.key';

const OP_TEXT: Readonly<Record<Condition['op'], string>> = {
  true: 'while true',
  above: 'above',
  below: 'below',
  equals: 'equals',
  not_equals: 'not equals',
};

/**
 * "above 280", "equals 1, 2", "while true"; an event without a condition is raised "on change".
 * An event with `every` is raised for each sample that meets its condition (flows/ot-event `onSample`):
 * "every sample", "every sample above 280".
 */
export function conditionText(when: Condition | undefined, event = false, every = false): string {
  if (event && every) {
    return when ? `every sample ${conditionText(when)}` : 'every sample';
  }
  if (!when) {
    return 'on change';
  }
  if (when.op === 'true') {
    return event ? 'becomes true' : 'while true';
  }
  if ('value' in when && when.value !== undefined) {
    return `${OP_TEXT[when.op]} ${when.value}`;
  }
  if ('values' in when && when.values.length) {
    return `${OP_TEXT[when.op]} ${when.values.join(', ')}`;
  }
  return OP_TEXT[when.op];
}

const seriesKey = (names: { type: InForce<string>; fragment: InForce<string>; series: InForce<string> }): string =>
  JSON.stringify([names.type.value, names.fragment.value, names.series.value]);

/** Whether the point's values are a series of grouped output: typed, on, and in a file that groups. */
function isSeries(ctx: NamesContext, point: Config): boolean {
  if (!isGrouped(ctx.config) || !measurementCard(point).on) {
    return false;
  }
  const device = ctx.device === undefined ? {} : (tablesOf(ctx.config['device'])[ctx.device] ?? {});
  return (point['mode'] ?? (isTable(device) ? device['default_mode'] : undefined) ?? 'typed') === 'typed';
}

/** The key a parameter has in its sets: a dotted key's part after the dot, else the key, else the point's id. */
function keyInSet(options: { key?: string }, id: string): string {
  const key = options.key || id;
  return dottedSet(key) === undefined ? key : key.slice(key.indexOf('.') + 1);
}

/**
 * The field of the point's parameter with a name the flows skip, and why: a literal fragment, the
 * set a dotted key names, or a set, that isn't a plain identifier.
 */
export function parameterNameProblem(point: Config): { field: 'set' | 'key' | 'fragment'; message: string } | undefined {
  const card = parameterCard(point);
  if (!card.on) {
    return undefined;
  }
  if (card.fragment !== undefined) {
    return isSetName(card.fragment) ? undefined : { field: 'fragment', message: FRAGMENT_NAME_PROBLEM };
  }
  const dotted = card.key === undefined ? undefined : dottedSet(card.key);
  if (dotted !== undefined && !isSetName(dotted)) {
    return { field: 'key', message: SET_NAME_PROBLEM };
  }
  if (card.key !== undefined) {
    // The part after the set of a key that names it, else the whole key: one dot more, or none
    // after it, and the flows publish under the point's ID instead.
    const name = dotted !== undefined ? String(card.key).slice(dotted.length + 1) : String(card.key);
    if (!isSetName(name)) {
      return { field: 'key', message: KEY_NAME_PROBLEM };
    }
  }
  if (dotted !== undefined) {
    return undefined;
  }
  return namesIn(card.set).some(name => !isSetName(name)) ? { field: 'set', message: SET_NAME_PROBLEM } : undefined;
}

/**
 * Where the point's parameter goes, as entered: a set name the flows skip is shown as it is, with
 * the problem; otherwise as the flows publish it (`parameterPaths`).
 */
function parameterLine(ctx: NamesContext, point: Config, id: string): { paths: string[]; error?: string } {
  const card = parameterCard(point);
  const problem = parameterNameProblem(point);
  if (!problem) {
    return { paths: parameterPaths(point, ctx.deviceType, ctx.protocol, id) };
  }
  const paths = problem.field === 'fragment' ? [card.fragment!] : problem.field === 'key' ? [card.key!] : namesIn(card.set).map(set => `${set}.${keyInSet(card, id)}`);
  return { paths, error: problem.message };
}

/** Whether the point names its parameter's set or key itself. */
function ownParameter(point: Config): boolean {
  const card = parameterCard(point);
  return card.set !== undefined || card.group !== undefined || card.key !== undefined || card.fragment !== undefined;
}

/** The names of a new point for each kind it has, in the order of the toggles. */
export function pointNames(ctx: NamesContext, point: Config): PointNames {
  const id = String(point['id'] ?? '');
  if (isMethod(point)) {
    return { lines: [{ kind: 'method', parts: [] }], keys: [] };
  }
  const lines: NameLine[] = [];
  let series: string | undefined;
  if (measurementCard(point).on) {
    const names = measurementNamesInForce({ config: ctx.config, device: ctx.device, point });
    lines.push({ kind: 'measurement', parts: [names.type, names.fragment, names.series].map(n => ({ text: String(n.value ?? ''), own: n.source === 'point' })) });
    if (isSeries(ctx, point)) {
      series = seriesKey(names);
    }
  }
  alarmsOf(point).forEach((alarm, index) => {
    const defaults = alarmDefaults(id);
    const line: NameLine = {
      kind: 'alarm',
      index,
      parts: [
        { text: alarm.type ?? defaults.type, own: alarm.type !== undefined },
        { text: alarm.severity ?? defaults.severity, own: alarm.severity !== undefined },
        { text: conditionText(alarm.when), own: true },
      ],
    };
    const warning = alarmWarning(alarm);
    if (warning) {
      line.warning = warning;
    }
    lines.push(line);
  });
  eventsOf(point).forEach((event, index) => {
    const line: NameLine = {
      kind: 'event',
      index,
      parts: [
        { text: event.type ?? eventDefaults(id, event.when).type, own: event.type !== undefined },
        { text: conditionText(event.when, true, event.every === true), own: event.when !== undefined || event.every === true },
      ],
    };
    const warning = eventWarning(event);
    if (warning) {
      line.warning = warning;
    }
    lines.push(line);
  });
  let keys: string[] = [];
  let error: string | undefined;
  if (parameterCard(point).on) {
    const parameter = parameterLine(ctx, point, id);
    const own = ownParameter(point);
    const line: NameLine = { kind: 'parameter', parts: parameter.paths.map(text => ({ text, own })) };
    if (parameter.error) {
      line.error = error = parameter.error;
    } else {
      keys = parameter.paths;
    }
    lines.push(line);
  }
  if (!lines.length) {
    lines.push({ kind: 'none', parts: [] });
  }
  return { lines, keys, ...(series ? { series } : {}), ...(error ? { error } : {}) };
}

/** What an alarm misses or does that the user should know: the value of its condition, or why the flow skips it. */
function alarmWarning(alarm: AlarmSpec): string | undefined {
  return needsValue(alarm.when) ? VALUE_NEEDED : (alarm.problem ?? alarm.warning);
}

function eventWarning(event: EventSpec): string | undefined {
  return needsValue(event.when) ? VALUE_NEEDED : (event.problem ?? event.warning);
}

/**
 * The series and parameter keys device `ctx.device` has already, through its points and libraries:
 * as `seriesProblems` reads them, the points that are on, typed and not disabled.
 */
export function usedNames(ctx: NamesContext, catalog: LibraryCatalog | undefined): UsedNames {
  const d = ctx.device;
  const device = d === undefined ? undefined : tablesOf(ctx.config['device'])[d];
  if (d === undefined || !isTable(device) || device['enabled'] === false) {
    return NO_NAMES;
  }
  const series = new Map<string, string>();
  const keys = new Map<string, string>();
  for (const row of deviceRows(ctx.config, d, catalog)) {
    if (row.disabled) {
      continue;
    }
    if (isSeries(ctx, row.point)) {
      const key = seriesKey(measurementNamesInForce(contextOf(ctx.config, d, row)));
      if (!series.has(key)) {
        series.set(key, row.id);
      }
    }
    if (parameterCard(row.point).on) {
      for (const path of parameterPaths(row.point, ctx.deviceType, ctx.protocol, row.id)) {
        if (!keys.has(path)) {
          keys.set(path, row.id);
        }
      }
    }
  }
  return { series, keys };
}

/** "x", "x and y", "x, y and 3 more". */
function others(ids: readonly string[]): string {
  if (ids.length <= 2) {
    return ids.join(' and ');
  }
  return `${ids.slice(0, 2).join(', ')} and ${ids.length - 2} more`;
}

/**
 * The lines of each new point with the warnings of a series or key that the device or another new
 * point has too, at every point that has it, by key.
 */
export function rowNames(entries: readonly { key: string; id: string; names: PointNames }[], used: UsedNames): Map<string, RowNames> {
  const bySeries = new Map<string, string[]>();
  const byKey = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, name: string, id: string) => {
    const ids = map.get(name);
    if (ids) {
      ids.push(id);
    } else {
      map.set(name, [id]);
    }
  };
  for (const [name, id] of used.series) {
    add(bySeries, name, id);
  }
  for (const [name, id] of used.keys) {
    add(byKey, name, id);
  }
  for (const { id, names } of entries) {
    if (names.series) {
      add(bySeries, names.series, id);
    }
    for (const key of names.keys) {
      add(byKey, key, id);
    }
  }
  const rows = new Map<string, RowNames>();
  for (const { key, id, names } of entries) {
    const sameSeries = names.series ? bySeries.get(names.series)!.filter(other => other !== id) : [];
    const sameKey = [...new Set(names.keys.flatMap(k => byKey.get(k)!.filter(other => other !== id)))];
    const lines = names.lines.map(line => {
      if (line.kind === 'measurement' && sameSeries.length) {
        return { ...line, warning: `Same series as ${others(sameSeries)}` };
      }
      if (line.kind === 'parameter' && sameKey.length) {
        return { ...line, warning: `Same key as ${others(sameKey)}` };
      }
      return line;
    });
    rows.set(key, { lines, warnings: lines.filter(line => line.warning).length, ...(names.error ? { error: names.error } : {}) });
  }
  return rows;
}

// --- Preview ----------------------------------------------------------------------------------

/** A value of the JSON that the namespace file doesn't have: written as `…`. */
export const NO_VALUE = undefined;

export interface PreviewSeries {
  name: string;
  unit?: string;
  points: string[];
  value: unknown;
}

export interface PreviewFragment {
  name: string;
  series: PreviewSeries[];
}

export interface PreviewMeasurement {
  type: string;
  fragments: PreviewFragment[];
  series: number;
  /** Series that more than one point writes. */
  warnings: number;
}

export interface PreviewKey {
  key: string;
  points: string[];
  value: unknown;
}

export interface PreviewSet {
  name: string;
  /** A literal fragment, whose value is the fragment itself. */
  literal: boolean;
  keys: PreviewKey[];
  error?: string;
  warnings: number;
}

export interface PreviewAlarm {
  type: string;
  severity: string;
  condition: string;
  text: string;
  points: string[];
}

export interface PreviewEvent {
  type: string;
  condition: string;
  text: string;
  points: string[];
}

export interface Preview {
  /** One measurement per reading of a device, else one per point. */
  grouped: boolean;
  measurements: PreviewMeasurement[];
  sets: PreviewSet[];
  alarms: PreviewAlarm[];
  events: PreviewEvent[];
}

/** A new point for the Preview: as Add writes it, with its node's value when scanned. */
export interface PreviewPoint {
  id: string;
  point: Config;
  scanned?: string;
}

/** The value a sample carries, from the text the scan has: a number, 1 or 0 for a boolean measurement, else the text. */
export function sampleValue(point: Config, scanned: string | undefined, measurement = false): unknown {
  if (scanned === undefined) {
    return NO_VALUE;
  }
  const kind = valueKind(point);
  if (kind === 'number') {
    const n = Number(scanned);
    return Number.isFinite(n) && scanned.trim() !== '' ? n : NO_VALUE;
  }
  if (kind === 'boolean') {
    const truth = /^(true|1)$/i.test(scanned.trim());
    return measurement ? (truth ? 1 : 0) : truth;
  }
  return scanned;
}

/** ot-alarm's and ot-event's text: `{point}`, `{value}`, `{unit}` and `{device}` filled in. */
export function renderText(text: string, id: string, value: unknown, unit: string | undefined, device: string | undefined): string {
  const vars: Record<string, string> = { point: id, value: value === NO_VALUE ? '…' : String(value), unit: unit ?? '', device: device ?? '{device}' };
  return text.replace(/\{(point|value|unit|device)\}/g, (_m, key: string) => vars[key]);
}

function pushTo<T>(map: Map<string, T>, key: string, make: () => T): T {
  let entry = map.get(key);
  if (!entry) {
    entry = make();
    map.set(key, entry);
  }
  return entry;
}

/** What Add creates in Cumulocity from `points`, nested as Cumulocity stores it, in the order of the points. */
export function previewOf(ctx: NamesContext, points: readonly PreviewPoint[]): Preview {
  const measurements = new Map<string, { type: string; fragments: Map<string, Map<string, PreviewSeries>> }>();
  const sets = new Map<string, PreviewSet & { byKey: Map<string, PreviewKey> }>();
  const alarms = new Map<string, PreviewAlarm>();
  const events = new Map<string, PreviewEvent>();
  for (const { id, point, scanned } of points) {
    if (isMethod(point)) {
      continue;
    }
    const unit = typeof point['unit'] === 'string' && point['unit'] ? point['unit'] : undefined;
    if (measurementCard(point).on) {
      const names = measurementNamesInForce({ config: ctx.config, device: ctx.device, point });
      const type = String(names.type.value ?? '');
      const fragments = pushTo(measurements, type, () => ({ type, fragments: new Map() })).fragments;
      const series = pushTo(fragments, String(names.fragment.value ?? ''), () => new Map<string, PreviewSeries>());
      const name = String(names.series.value ?? '');
      const entry = pushTo<PreviewSeries>(series, name, () => ({ name, ...(unit ? { unit } : {}), points: [], value: sampleValue(point, scanned, true) }));
      entry.points.push(id);
    }
    for (const alarm of alarmsOf(point)) {
      const defaults = alarmDefaults(id);
      const type = alarm.type ?? defaults.type;
      const entry = pushTo<PreviewAlarm>(alarms, type, () => ({
        type,
        severity: alarm.severity ?? defaults.severity,
        condition: conditionText(alarm.when),
        text: renderText(alarm.text ?? defaults.text, id, sampleValue(point, scanned), unit, ctx.deviceName),
        points: [],
      }));
      entry.points.push(id);
    }
    for (const event of eventsOf(point)) {
      const defaults = eventDefaults(id, event.when);
      const type = event.type ?? defaults.type;
      const entry = pushTo<PreviewEvent>(events, type, () => ({
        type,
        condition: conditionText(event.when, true, event.every === true),
        text: renderText(event.text ?? defaults.text, id, sampleValue(point, scanned), unit, ctx.deviceName),
        points: [],
      }));
      entry.points.push(id);
    }
    if (parameterCard(point).on) {
      const parameter = parameterLine(ctx, point, id);
      const literal = parameterCard(point).fragment !== undefined;
      for (const path of parameter.paths) {
        const dot = literal ? -1 : path.indexOf('.');
        const name = dot < 0 ? path : path.slice(0, dot);
        const set = pushTo<PreviewSet & { byKey: Map<string, PreviewKey> }>(sets, name, () => ({ name, literal, keys: [], byKey: new Map(), warnings: 0 }));
        if (parameter.error) {
          set.error = parameter.error;
        }
        const keyName = dot < 0 ? name : path.slice(dot + 1);
        const key = pushTo(set.byKey, keyName, () => {
          const created: PreviewKey = { key: keyName, points: [], value: sampleValue(point, scanned) };
          set.keys.push(created);
          return created;
        });
        key.points.push(id);
      }
    }
  }
  return {
    grouped: isGrouped(ctx.config),
    measurements: [...measurements.values()].map(m => {
      const fragments = [...m.fragments].map(([name, series]) => ({ name, series: [...series.values()] }));
      const all = fragments.flatMap(f => f.series);
      return { type: m.type, fragments, series: all.length, warnings: all.filter(s => s.points.length > 1).length };
    }),
    sets: [...sets.values()].map(({ byKey: _byKey, ...set }) => ({ ...set, warnings: set.keys.filter(k => k.points.length > 1).length })),
    alarms: [...alarms.values()],
    events: [...events.values()],
  };
}

/** JSON text with `…` for each value the namespace file doesn't have. */
function jsonText(value: unknown): string {
  const MARK = '\u0000';
  const text = JSON.stringify(value, (_key, v) => (v === NO_VALUE ? MARK : v), 2);
  return text.split(JSON.stringify(MARK)).join('…');
}

const seriesBody = (s: PreviewSeries) => ({ value: s.value, ...(s.unit ? { unit: s.unit } : {}) });

/**
 * A measurement as Cumulocity stores it: in grouped output one reading with all its fragments and
 * series; else the measurement of its first series, as each point sends its own.
 */
export function measurementJson(m: PreviewMeasurement, grouped: boolean): string {
  const body: Config = { type: m.type };
  if (grouped) {
    for (const f of m.fragments) {
      body[f.name] = Object.fromEntries(f.series.map(s => [s.name, seriesBody(s)]));
    }
  } else {
    const f = m.fragments[0];
    const s = f?.series[0];
    if (f && s) {
      body[f.name] = { [s.name]: seriesBody(s) };
    }
  }
  return jsonText(body);
}

/** An alarm as Cumulocity stores it: its type, severity in capitals and text. */
export function alarmJson(a: PreviewAlarm): string {
  return jsonText({ type: a.type, severity: a.severity.toUpperCase(), text: a.text });
}

export function eventJson(e: PreviewEvent): string {
  return jsonText({ type: e.type, text: e.text });
}

/** A set as the fragment of the device that holds its keys; a literal fragment holds its value. */
export function setJson(s: PreviewSet): string {
  return jsonText(s.literal ? { [s.name]: s.keys[0]?.value } : { [s.name]: Object.fromEntries(s.keys.map(k => [k.key, k.value])) });
}
