import { parseToml, setAt, type Config } from '../generated/config-builder';
import { commentLines } from './form-model';
import {
  ALARM_SEVERITIES,
  KIND_ORDER,
  type AlarmSpec,
  type Condition,
  alarmDefaults,
  alarmNeedsValue,
  alarmsOf,
  metaFindings,
  conditionOps,
  deprecatedMetaKeys,
  eventDefaults,
  eventsOf,
  kindsOf,
  measurable,
  measurementCard,
  otherMetaKeys,
  parameterCard,
  parameterFieldUnused,
  parameterPaths,
  parameterSets,
  valueKind,
  withAlarms,
  withEvents,
  withMeasurement,
  withParameter,
  needsValue,
  parseValues,
  startCondition,
  withOp,
} from './point-meta';
import { writeKeepingLayout } from './toml-write';

/** The points of `[[point]]` tables, as a library holds them. */
const points = (toml: string): Config[] => parseToml(toml)['point'];
const point = (toml: string): Config => points(toml)[0];
/** A point of `datatype` whose meta is the inline table `meta`. */
const metaPoint = (datatype: string, meta: string, id = 't'): Config =>
  point(`[[point]]\nid = "${id}"\ndatatype = "${datatype}"\nmeta = ${meta}\n`);

/** `value` and everything in it frozen, so a write that mutates its input throws. */
function frozen<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}

// The shapes of flows/README.md.
const README = points(`
[[point]]
id       = "firmwareVersion"
datatype = "string"
address  = { node_id = "ns=1;s=FirmwareVersion" }
meta     = { parameter = { key = "firmware.version" }, measurement = false }

[[point]]
id       = "pumpSpeed"
datatype = "uint16"
access   = "read_write"
address  = { table = "holding", address = 1, count = 1 }
meta     = { parameter = { fragment = "pump_speed", max = 3000 } }

[[point]]
id       = "pump_state"
datatype = "string"
address  = { node_id = "ns=2;s=PumpState" }
meta.measurement = false
meta.alarm       = { type = "pump_fault", severity = "critical", when = { equals = "FAULT" } }
meta.event       = { type = "pump_state_changed", text = "Pump is {value}" }
`);
const [FIRMWARE, PUMP_SPEED, PUMP_STATE] = README;

describe('kindsOf', () => {
  it('reads the shapes of the flows README', () => {
    expect(kindsOf(FIRMWARE)).toEqual(['parameter']);
    expect(kindsOf(PUMP_SPEED)).toEqual(['measurement', 'parameter']);
    expect(kindsOf(PUMP_STATE)).toEqual(['alarm', 'event']);
    expect(KIND_ORDER).toEqual(['measurement', 'alarm', 'event', 'parameter', 'method']);
  });

  it('makes a call_method point only a method', () => {
    const start = point(`[[point]]
id      = "startPump"
access  = "call_method"
address = { object_id = "ns=2;s=Pump01", method_id = "ns=2;s=Pump01.Start" }
meta    = { alarm = { type = "started" } }
`);
    expect(kindsOf(start)).toEqual(['method']);
    expect(measurable(start)).toBe(false);
    expect(parameterCard(start).on).toBe(false);
    expect(measurementCard(start).reason).toBe('A method has no value');
  });

  it('sends a text as nothing, unless its value map gives numbers', () => {
    const [text, asNumber, toNumbers, toLabels, toBools, noMap] = points(`
[[point]]
id       = "mode"
datatype = "string"
address  = { node_id = "ns=2;s=Mode" }

[[point]]
id       = "level_text"
datatype = "string"
address  = { node_id = "ns=2;s=LevelText" }
map      = { as = "number" }

[[point]]
id        = "switch_text"
datatype  = "string"
address   = { node_id = "ns=2;s=Switch" }
map.cases = [{ eq = "on", to = 1 }, { eq = "off", to = 0 }]

[[point]]
id          = "boiler_state"
datatype    = "uint16"
address     = { table = "holding", address = 3, count = 1 }
map.cases   = [{ max = 9999, to = "standby" }, { min = 10000, max = 19999, to = "heating" }, { min = 20000, to = "overheat" }]
map.default = "unknown"

[[point]]
id        = "running"
datatype  = "uint16"
address   = { table = "holding", address = 4, count = 1 }
map.cases = [{ eq = 1, to = true }]
map.default = false

[[point]]
id       = "plain"
datatype = "uint16"
address  = { table = "holding", address = 5, count = 1 }
map      = {}
`);
    expect(kindsOf(text)).toEqual([]);
    expect(measurementCard(text)).toEqual({ on: false, implicit: true, available: false, reason: 'Text is not sent as a measurement' });
    expect(valueKind(asNumber)).toBe('number');
    expect(kindsOf(asNumber)).toEqual(['measurement']);
    expect(measurable(toNumbers)).toBe(true);
    expect(valueKind(toLabels)).toBe('string');
    expect(kindsOf(toLabels)).toEqual([]);
    expect(valueKind(toBools)).toBe('boolean');
    expect(measurable(toBools)).toBe(true);
    expect(measurable(noMap)).toBe(true);
  });

  it('takes the datatype an address implies, and no value from raw, bytes or write-only points', () => {
    const [coil, input, bit, bits, bytes, raw, writeOnly, none] = points(`
[[point]]
id      = "pump_run"
address = { table = "coil", address = 1 }

[[point]]
id      = "door_open"
address = { table = "discrete_input", address = 0 }

[[point]]
id      = "di_bit3"
address = { direction = "input", byte_offset = 0, bit_offset = 3 }

[[point]]
id      = "di_nibble"
address = { direction = "input", byte_offset = 0, bit_offset = 4, bit_count = 4 }

[[point]]
id       = "serial"
datatype = "bytes"
address  = { table = "holding", address = 10, count = 4 }

[[point]]
id      = "pump_raw"
mode    = "raw"
address = { node_id = "ns=2;s=Pump1.Status" }

[[point]]
id       = "setpoint"
datatype = "float32"
access   = "write"
address  = { table = "holding", address = 20, count = 2 }

[[point]]
id      = "unknown"
address = { table = "holding", address = 30 }
`);
    expect([coil, input, bit].map(valueKind)).toEqual(['boolean', 'boolean', 'boolean']);
    expect(valueKind(bits)).toBe('number');
    expect(measurable(bytes)).toBe(false);
    expect(measurementCard(raw).reason).toBe('Raw values are not measurements');
    expect(kindsOf(writeOnly)).toEqual(['parameter']);
    expect(measurementCard(writeOnly).reason).toBe('Write-only points are not read');
    expect(measurementCard(none)).toEqual({ on: false, implicit: true, available: false, reason: 'No data type' });
  });
});

describe('Measurement card', () => {
  const flow = point(`[[point]]
id       = "flow"
datatype = "float64"
address  = { node_id = "ns=2;s=Pump01.Flow" }
meta     = { measurement = { group = "process", series = "flow" } }
`);

  it('writes false when off and removes it when on, keeping the rest of meta', () => {
    const p = point(`[[point]]
id       = "pumpSpeed"
datatype = "uint16"
access   = "read_write"
address  = { table = "holding", address = 1, count = 1 }
meta     = { owner = "line 3" }
`);
    const off = withMeasurement(p, { on: false });
    expect(off['meta']).toEqual({ owner: 'line 3', measurement: false });
    expect(measurementCard(off)).toEqual({ on: false, implicit: false, available: true });
    // On with no entry in the file: the card says that this is the default.
    expect(measurementCard(p)).toEqual({ on: true, implicit: true, available: true });
    // The spec's "Parameter without a measurement": a writable point stays a parameter only.
    expect(kindsOf(off)).toEqual(['parameter']);
    expect(withMeasurement(off, { on: true })['meta']).toEqual({ owner: 'line 3' });
    const bare = withMeasurement(point('[[point]]\nid = "a"\ndatatype = "bool"\nmeta = { measurement = false }\n'), { on: true });
    expect(bare).toEqual({ id: 'a', datatype: 'bool' });
  });

  it('writes only the names set and keeps the keys it does not know', () => {
    const p = point('[[point]]\nid = "t"\ndatatype = "float32"\nmeta = { measurement = { series = "temp", note = "from the PLC" } }\n');
    const named = withMeasurement(p, { on: true, type: 'c8y_Temperature', series: 'temp' });
    expect(named['meta']['measurement']).toEqual({ series: 'temp', note: 'from the PLC', type: 'c8y_Temperature' });
    expect(withMeasurement(named, { on: true, type: 'c8y_Temperature', series: '' })['meta']['measurement']).toEqual({
      note: 'from the PLC',
      type: 'c8y_Temperature',
    });
    const plain = point('[[point]]\nid = "t"\ndatatype = "float32"\nmeta = { measurement = { series = "temp" } }\n');
    expect(withMeasurement(plain, { on: true })).toEqual({ id: 't', datatype: 'float32' });
  });

  it('shows the deprecated group as its own name and keeps it until a type or fragment is set', () => {
    const card = measurementCard(flow);
    expect(card).toEqual({ on: true, implicit: false, available: true, group: 'process', series: 'flow' });
    // Changing the id keeps the series the point names.
    expect(measurementCard({ ...flow, id: 'flowRate' }).series).toBe('flow');
    expect(withMeasurement(flow, { ...card, series: 'rate' })['meta']['measurement']).toEqual({ group: 'process', series: 'rate' });
    // A type set: both names are written as the card shows them, and group goes.
    expect(withMeasurement(flow, { ...card, type: 'c8y_Flow' })['meta']['measurement']).toEqual({
      series: 'flow',
      type: 'c8y_Flow',
      fragment: 'process',
    });
    expect(withMeasurement(flow, { ...card, fragment: 'c8y_Flow' })['meta']['measurement']).toEqual({
      series: 'flow',
      type: 'process',
      fragment: 'c8y_Flow',
    });
    // A type the point already sets is not a new one: group stays.
    const typed = point('[[point]]\nid = "f"\ndatatype = "float64"\nmeta = { measurement = { type = "t", group = "g" } }\n');
    const renamed = withMeasurement(typed, { ...measurementCard(typed), series: 's' });
    expect(renamed['meta']['measurement']).toEqual({ type: 't', group: 'g', series: 's' });
  });

  it('keeps `measurement = true` and names it cannot show', () => {
    const on = point('[[point]]\nid = "a"\ndatatype = "bool"\nmeta = { measurement = true }\n');
    expect(measurementCard(on).on).toBe(true);
    expect(withMeasurement(on, { on: true })).toBe(on);
    const odd = point('[[point]]\nid = "a"\ndatatype = "bool"\nmeta = { measurement = { type = 5 } }\n');
    expect(withMeasurement(odd, { on: true, series: 's' })['meta']['measurement']).toEqual({ type: 5, series: 's' });
  });
});

describe('Alarm cards', () => {
  const bearing = point(`[[point]]
id       = "bearingTemperature"
datatype = "float64"
unit     = "°C"
address  = { node_id = "ns=2;s=Pump01.BearingTemperature" }
meta     = { measurement = { type = "c8y_Temperature" } }
`);

  it('reads one alarm as a table and several as a list of tables', () => {
    expect(alarmsOf(PUMP_STATE)).toEqual([{ type: 'pump_fault', severity: 'critical', when: { op: 'equals', values: ['FAULT'] } }]);
    const listed = point(`[[point]]
id       = "temp"
datatype = "float32"
meta.alarm = [
  { when = { above = 80, hysteresis = 2 } },
  { type = "too_cold", severity = "minor", text = "{point} at {value}", when = { below = 5 } },
  { when = { not_equals = [1, 2] } },
]
`);
    expect(alarmsOf(listed)).toEqual([
      { when: { op: 'above', value: 80, hysteresis: 2 } },
      { type: 'too_cold', severity: 'minor', text: '{point} at {value}', when: { op: 'below', value: 5 } },
      { when: { op: 'not_equals', values: [1, 2] }, problem: 'Same type as another alarm' },
    ]);
    expect(kindsOf(listed)).toEqual(['measurement', 'alarm']);
  });

  it('writes a new alarm with only the keys set, next to the measurement', () => {
    // The spec's "New alarm".
    const hot: AlarmSpec = { severity: 'critical', text: 'Bearing at {value} °C', when: { op: 'above', value: 80, hysteresis: 2 } };
    const next = withAlarms(bearing, [hot]);
    expect(next['meta']).toEqual({
      measurement: { type: 'c8y_Temperature' },
      alarm: { severity: 'critical', text: 'Bearing at {value} °C', when: { above: 80, hysteresis: 2 } },
    });
    expect(kindsOf(next)).toEqual(['measurement', 'alarm']);
    expect(alarmsOf(next)).toEqual([hot]);
  });

  it('maps the conditions to `when`', () => {
    const fault = point('[[point]]\nid = "pump_fault"\ndatatype = "bool"\n');
    // While the value is true: no `when`, and with every default an empty table.
    expect(withAlarms(fault, [{ when: { op: 'true' } }])['meta']).toEqual({ alarm: {} });
    expect(alarmsOf(withAlarms(fault, [{ when: { op: 'true' } }]))).toEqual([{ when: { op: 'true' } }]);
    const when = (condition: Condition) => withAlarms(fault, [{ when: condition }])['meta']['alarm']['when'];
    expect(when({ op: 'equals', values: ['FAULT'] })).toEqual({ equals: 'FAULT' });
    expect(when({ op: 'equals', values: ['fault', 'tripped'] })).toEqual({ equals: ['fault', 'tripped'] });
    expect(when({ op: 'not_equals', values: [0] })).toEqual({ not_equals: 0 });
    expect(when({ op: 'below', value: 5 })).toEqual({ below: 5 });
    // A limit not entered yet: the flows skip it rather than read "while true".
    expect(when({ op: 'above' })).toEqual({ above: '' });
    expect(when({ op: 'below', value: Number.NaN, hysteresis: 2 })).toEqual({ below: '', hysteresis: 2 });
    // A list of one reads as a value.
    expect(alarmsOf(point('[[point]]\nid = "s"\ndatatype = "string"\nmeta.alarm = { when = { equals = ["FAULT"] } }\n'))[0].when).toEqual({
      op: 'equals',
      values: ['FAULT'],
    });
  });

  it('keeps the keys no field covers, in meta and in an alarm table', () => {
    // The spec's "Unknown key": a meta key no card covers stays when the alarm is switched on.
    const owned = point('[[point]]\nid = "t"\ndatatype = "float32"\nmeta = { owner = "line 3" }\n');
    expect(withAlarms(owned, [{ when: { op: 'above', value: 80 } }])['meta']).toEqual({ owner: 'line 3', alarm: { when: { above: 80 } } });
    const extra = metaPoint('float32', '{ alarm = { type = "hot", point = "other", when = { above = 80 } } }');
    const [spec] = alarmsOf(extra);
    expect(spec).toEqual({ type: 'hot', when: { op: 'above', value: 80 }, extra: { point: 'other' } });
    expect(withAlarms(extra, alarmsOf(extra))).toEqual(extra);
    expect(withAlarms(extra, [{ ...spec, severity: 'minor' }])['meta']['alarm']).toEqual({
      type: 'hot',
      severity: 'minor',
      when: { above: 80 },
      point: 'other',
    });
  });

  it('removes meta.alarm with the last alarm, and a meta left empty', () => {
    const one = point('[[point]]\nid = "t"\ndatatype = "float32"\nmeta = { alarm = { when = { above = 80 } } }\n');
    expect(withAlarms(one, [])).toEqual({ id: 't', datatype: 'float32' });
    const more = metaPoint('float32', '{ owner = "line 3", alarm = [{ type = "a" }, { type = "b" }] }');
    expect(withAlarms(more, [])['meta']).toEqual({ owner: 'line 3' });
  });

  it('writes a list for more than one alarm, keeps a list a list, and leaves unchanged alarms as written', () => {
    const one = point('[[point]]\nid = "t"\ndatatype = "float32"\nmeta.alarm = { type = "hot", when = { above = 80 } }\n');
    const two = withAlarms(one, [...alarmsOf(one), { type: 'cold', when: { op: 'below', value: 5 } }]);
    expect(two['meta']['alarm']).toEqual([
      { type: 'hot', when: { above: 80 } },
      { type: 'cold', when: { below: 5 } },
    ]);
    expect(withAlarms(two, alarmsOf(two).slice(1))['meta']['alarm']).toEqual([{ type: 'cold', when: { below: 5 } }]);
    // An alarm whose spec did not change keeps its own spelling, such as a list of one value.
    const listed = metaPoint('string', '{ alarm = [{ type = "a", when = { equals = ["X"] } }, { type = "b" }] }', 's');
    const [a, b] = alarmsOf(listed);
    expect(withAlarms(listed, [a, { ...b, severity: 'warning' }])['meta']['alarm']).toEqual([
      { type: 'a', when: { equals: ['X'] } },
      { type: 'b', severity: 'warning' },
    ]);
  });

  it('keeps a second limit of the same `when`', () => {
    const band = point('[[point]]\nid = "t"\ndatatype = "float32"\nmeta.alarm = { when = { above = 80, below = 10, hysteresis = 2 } }\n');
    const [spec] = alarmsOf(band);
    expect(spec.when).toEqual({ op: 'above', value: 80, hysteresis: 2, extra: { below: 10 } });
    expect(withAlarms(band, [{ ...spec, when: { ...spec.when, value: 85 } as typeof spec.when }])['meta']['alarm']).toEqual({
      when: { above: 85, hysteresis: 2, below: 10 },
    });
  });

  it('keeps a limit that is not entered yet, with its operator', () => {
    const open = metaPoint('float32', '{ alarm = [{ when = { above = "" } }, { type = "low", when = { below = "", hysteresis = 1 } }] }');
    expect(alarmsOf(open)).toEqual([{ when: { op: 'above' } }, { type: 'low', when: { op: 'below', hysteresis: 1 } }]);
    expect(withAlarms(open, alarmsOf(open))).toEqual(open);
    expect(alarmNeedsValue(open)).toBe(true);
    const [first, low] = alarmsOf(open);
    const entered = withAlarms(open, [{ ...first, when: { op: 'above', value: 0 } }, low]);
    expect(entered['meta']['alarm'][0]).toEqual({ when: { above: 0 } });
    expect(needsValue(alarmsOf(entered)[0].when)).toBe(false);
  });

  it('says why the flows skip an alarm, and keeps a `when` they cannot use until a condition is set', () => {
    const [severity, type, when, repeated] = points(`
[[point]]
id = "a"
datatype = "bool"
meta.alarm = { severity = "Critical" }

[[point]]
id = "b"
datatype = "bool"
meta.alarm = { type = "pump/fault" }

[[point]]
id = "c"
datatype = "float32"
meta.alarm = { severity = "minor", when = { abve = 80 } }

[[point]]
id = "d"
datatype = "bool"
meta.alarm = [{ severity = "minor" }, { severity = "major", text = "again" }, { type = "d_alarm" }]
`);
    expect(alarmsOf(severity)[0].problem).toBe('Severity not valid');
    expect(alarmsOf(type)[0].problem).toBe('Type not valid');
    const [unusable] = alarmsOf(when);
    expect(unusable).toEqual({ severity: 'minor', when: { op: 'true' }, extra: { when: { abve: 80 } }, problem: 'Condition not valid' });
    expect(withAlarms(when, [{ ...unusable, severity: 'major' }])['meta']['alarm']).toEqual({ severity: 'major', when: { abve: 80 } });
    const fixed = withAlarms(when, [{ ...unusable, when: { op: 'above', value: 80 } }]);
    expect(fixed['meta']['alarm']).toEqual({ severity: 'minor', when: { above: 80 } });
    expect(alarmsOf(repeated).map(a => a.problem)).toEqual([undefined, 'Same type as another alarm', 'Same type as another alarm']);
  });

  it('gives the flows defaults for the placeholders', () => {
    expect(alarmDefaults('bearingTemperature')).toEqual({
      type: 'bearingTemperature_alarm',
      severity: 'major',
      text: '{point} is {value}',
    });
    expect(ALARM_SEVERITIES).toEqual(['critical', 'major', 'minor', 'warning']);
  });
});

describe('Event cards', () => {
  it('reads an event on every change, for every reading and on a condition', () => {
    const [coldStart, overheat] = points(`
[[point]]
id       = "cold_start"
datatype = "bool"
address  = { trap = "1.3.6.1.6.3.1.1.5.1" }
meta     = { measurement = false, event = { type = "cold_start", text = "{device} restarted", every = true } }

[[point]]
id       = "temp"
datatype = "float32"
meta.event = [{ type = "overheat", when = { above = 90 } }, { every = false, note = "kept" }]
`);
    expect(eventsOf(PUMP_STATE)).toEqual([{ type: 'pump_state_changed', text: 'Pump is {value}' }]);
    expect(eventsOf(coldStart)).toEqual([{ type: 'cold_start', text: '{device} restarted', every: true }]);
    expect(kindsOf(coldStart)).toEqual(['event']);
    expect(eventsOf(overheat)).toEqual([
      { type: 'overheat', when: { op: 'above', value: 90 } },
      { extra: { every: false, note: 'kept' } },
    ]);
    expect(withEvents(overheat, eventsOf(overheat))).toEqual(overheat);
  });

  it('writes the three ways an event is raised', () => {
    const mode = point('[[point]]\nid = "mode"\ndatatype = "string"\n');
    expect(withEvents(mode, [{ text: 'Mode is {value}' }])['meta']).toEqual({ event: { text: 'Mode is {value}' } });
    expect(withEvents(mode, [{ every: true }])['meta']).toEqual({ event: { every: true } });
    expect(withEvents(mode, [{ type: 'mode_fault', when: { op: 'equals', values: ['FAULT'] } }])['meta']).toEqual({
      event: { type: 'mode_fault', when: { equals: 'FAULT' } },
    });
    // "When the value is true" is an `equals = true` condition for an event.
    const becomesTrue = withEvents(mode, [{ when: { op: 'true' } }]);
    expect(becomesTrue['meta']).toEqual({ event: { when: { equals: true } } });
    expect(eventsOf({ ...becomesTrue, datatype: 'bool', map: undefined })).toEqual([{ when: { op: 'true' } }]);
    const two = withEvents(mode, [{ type: 'a' }, { type: 'b', every: true }]);
    expect(two['meta']['event']).toEqual([{ type: 'a' }, { type: 'b', every: true }]);
    expect(withEvents(two, [])).toEqual(mode);
  });

  it('gives ot-event defaults, with a condition and without', () => {
    expect(eventDefaults('pump_state')).toEqual({ type: 'pump_state_event', text: '{point} changed to {value}' });
    expect(eventDefaults('pump_state', { op: 'above', value: 3 })).toEqual({ type: 'pump_state_event', text: '{point} is {value}' });
  });

  it('says why the flows skip an event', () => {
    const p = metaPoint('string', '{ event = [{ when = { equals = "a" } }, { text = "x" }, { type = "a b/c" }] }', 'p');
    expect(eventsOf(p).map(e => e.problem)).toEqual([undefined, 'Same type as another event', 'Type not valid']);
  });
});

describe('Parameter card (contract §5.2)', () => {
  const [pumpSpeed, firmware] = points(`
[[point]]
id       = "pumpSpeed"
datatype = "uint16"
access   = "read_write"
address  = { table = "holding", address = 1, count = 1 }

[[point]]
id       = "firmwareVersion"
datatype = "string"
access   = "read"
address  = { node_id = "ns=1;s=FirmwareVersion" }
`);

  it('makes a writable point a parameter unless it opts out with false', () => {
    expect(parameterCard(pumpSpeed)).toEqual({ on: true, implicit: true, writable: true });
    const off = withParameter(pumpSpeed, { on: false });
    expect(off['meta']).toEqual({ parameter: false });
    expect(parameterCard(off)).toEqual({ on: false, implicit: false, writable: true });
    expect(kindsOf(off)).toEqual(['measurement']);
    expect(withParameter(off, { on: true })).toEqual(pumpSpeed);
    expect(parameterCard({ ...pumpSpeed, access: 'write' }).on).toBe(true);
  });

  it('makes a read-only point a parameter only when it opts in with true or a table', () => {
    // The spec's "Read-only parameter".
    expect(parameterCard(firmware)).toEqual({ on: false, implicit: true, writable: false });
    const on = withParameter(firmware, { on: true });
    expect(on['meta']).toEqual({ parameter: true });
    expect(parameterCard(on)).toEqual({ on: true, implicit: false, writable: false });
    expect(kindsOf(on)).toEqual(['parameter']);
    expect(withParameter(on, { on: false })).toEqual(firmware);
    expect(parameterCard(FIRMWARE)).toEqual({ on: true, implicit: false, writable: false, key: 'firmware.version' });
    expect(withParameter(on, { on: true, group: 'commissioning' })['meta']).toEqual({ parameter: { group: 'commissioning' } });
  });

  it('writes the options as a table and keeps its other keys', () => {
    expect(parameterCard(PUMP_SPEED)).toEqual({ on: true, implicit: false, writable: true, fragment: 'pump_speed' });
    const keyed = withParameter(PUMP_SPEED, { on: true, key: 'speed' });
    expect(keyed['meta']).toEqual({ parameter: { max: 3000, key: 'speed' } });
    // Without options a writable point needs no table, unless the table holds other keys.
    expect(withParameter(keyed, { on: true })['meta']).toEqual({ parameter: { max: 3000 } });
    const keyOnly = withParameter(pumpSpeed, { on: true, key: 'speed' });
    expect(keyOnly['meta']).toEqual({ parameter: { key: 'speed' } });
    expect(withParameter(keyOnly, { on: true })).toEqual(pumpSpeed);
    const groups = point(`[[point]]
id       = "coil_rw"
datatype = "bool"
access   = "read_write"
meta     = { parameter = { group = ["control", "commissioning"] } }
`);
    expect(parameterCard(groups).group).toEqual(['control', 'commissioning']);
    expect(withParameter(groups, parameterCard(groups))).toEqual(groups);
  });

  it('reads a bare string as the set and keeps it as one', () => {
    const named = point('[[point]]\nid = "s"\ndatatype = "uint16"\nmeta = { parameter = "pump" }\n');
    expect(parameterCard(named)).toEqual({ on: true, implicit: false, writable: false, set: 'pump' });
    expect(withParameter(named, parameterCard(named))).toEqual(named);
    expect(withParameter(named, { on: true, set: 'pump', key: 'speed' })['meta']).toEqual({ parameter: { set: 'pump', key: 'speed' } });
  });

  it('leaves a method alone', () => {
    const method = point('[[point]]\nid = "reset"\naccess = "call_method"\n');
    expect(withParameter(method, { on: true })).toBe(method);
  });
});

describe('parameterPaths', () => {
  /** Where a writable point `p` whose meta is `meta` is published, on a device of `type`. */
  const paths = (meta: string, type?: string) =>
    parameterPaths(point(`[[point]]\nid = "p"\ndatatype = "uint16"\naccess = "read_write"\nmeta = ${meta}\n`), type, 'opcua', 'p');

  it('joins each set with the key, else the point id', () => {
    expect(paths('{}')).toEqual(['opcua_control_parameters.p']);
    expect(paths('{}', 'pump-v2')).toEqual(['pump_v2_control_parameters.p']);
    expect(paths('{ parameter = { key = "speed", group = ["control", "setup"] } }', 'pump-v2')).toEqual([
      'pump_v2_control_parameters.speed',
      'pump_v2_setup_parameters.speed',
    ]);
    expect(paths('{ parameter = "pump" }')).toEqual(['pump.p']);
    expect(paths('{ parameter = { key = "firmware.version", set = "pump" } }')).toEqual(['firmware.version']);
  });

  it('gives a literal fragment alone', () => {
    expect(paths('{ parameter = { fragment = "pump_speed", set = "pump", key = "speed" } }')).toEqual(['pump_speed']);
  });

  it('takes the point id for a key the flows cannot publish under', () => {
    expect(paths('{ parameter = { key = "bad key", set = "pump" } }')).toEqual(['pump.p']);
    expect(paths('{ parameter = { key = "firmware.bad key" } }')).toEqual(['firmware.p']);
    expect(paths('{ parameter = { key = "a.b.c", set = "pump" } }')).toEqual(['pump.p']);
  });
});

describe('parameterFieldUnused', () => {
  const card = (meta: string) => parameterCard(point(`[[point]]\nid = "p"\naccess = "read_write"\nmeta = ${meta}\n`));

  it('says which fields another one leaves out', () => {
    expect(['set', 'group', 'key', 'fragment'].map(f => parameterFieldUnused(f as 'set', card('{}')))).toEqual([undefined, undefined, undefined, undefined]);
    expect(parameterFieldUnused('group', card('{ parameter = { set = "pump", group = "setup" } }'))).toBe('Not used with a set');
    expect(parameterFieldUnused('group', card('{ parameter = "pump" }'))).toBe('Not used with a set');
    expect(parameterFieldUnused('group', card('{ parameter = { set = "my set" } }'))).toBeUndefined();
    const dotted = card('{ parameter = { key = "firmware.version" } }');
    expect([parameterFieldUnused('set', dotted), parameterFieldUnused('group', dotted), parameterFieldUnused('key', dotted)]).toEqual([
      'The key names the set',
      'The key names the set',
      undefined,
    ]);
    const literal = card('{ parameter = { fragment = "pump_speed" } }');
    expect(['set', 'group', 'key', 'fragment'].map(f => parameterFieldUnused(f as 'set', literal))).toEqual([
      'Not used with a fragment',
      'Not used with a fragment',
      'Not used with a fragment',
      undefined,
    ]);
  });
});

describe('parameterSets', () => {
  /** The sets of a writable point whose meta is `meta`, on a device of `type`. */
  const sets = (meta: string, type: string | undefined, protocol = 'modbus') =>
    parameterSets(point(`[[point]]\nid = "p"\ndatatype = "uint16"\naccess = "read_write"\nmeta = ${meta}\n`), type, protocol);

  it('folds the device type, else the protocol, into the set name', () => {
    expect(sets('{}', 'acme-meter-v2')).toEqual(['acme_meter_v2_control_parameters']);
    expect(sets('{}', undefined)).toEqual(['modbus_control_parameters']);
    expect(sets('{}', ' \t', 'opcua')).toEqual(['opcua_control_parameters']);
    // descriptor.rs's cases.
    expect(sets('{}', 'opc-ua', 'opcua')).toEqual(['opc_ua_control_parameters']);
    expect(sets('{ parameter = { group = "pump" } }', 'ACME meter v2')).toEqual(['ACME_meter_v2_pump_parameters']);
    expect(sets('{}', 'acme -- v2')).toEqual(['acme_v2_control_parameters']);
    expect(sets('{}', 'wärmezähler')).toEqual(['w_rmez_hler_control_parameters']);
  });

  it('names a set per group, an absolute set verbatim, and the set of a dotted key', () => {
    const type = 'acme-boiler-v2';
    expect(sets('{ parameter = { group = "commissioning" } }', type)).toEqual(['acme_boiler_v2_commissioning_parameters']);
    expect(sets('{ parameter = { group = ["control", "commissioning"] } }', type)).toEqual([
      'acme_boiler_v2_control_parameters',
      'acme_boiler_v2_commissioning_parameters',
    ]);
    expect(sets('{ parameter = { group = ["a b", "a-b"] } }', type)).toEqual(['acme_boiler_v2_a_b_parameters']);
    expect(sets('{ parameter = { set = "pump", group = ["a", "b"] } }', type)).toEqual(['pump']);
    expect(sets('{ parameter = { set = ["plant_a", "plant_b"] } }', type)).toEqual(['plant_a', 'plant_b']);
    expect(sets('{ parameter = "pump" }', type)).toEqual(['pump']);
    expect(sets('{ parameter = { key = "firmware.version" } }', type)).toEqual(['firmware']);
    expect(sets('{ parameter = { key = "version" } }', type)).toEqual(['acme_boiler_v2_control_parameters']);
    // A literal fragment is no set.
    expect(sets('{ parameter = { fragment = "pump_speed", max = 3000 } }', type)).toEqual([]);
  });

  it('falls back to the default set where a list names nothing usable, as the flow does', () => {
    const unusable = [
      '{ parameter = { group = [] } }',
      '{ parameter = { group = [1, true] } }',
      '{ parameter = { set = [] } }',
      '{ parameter = { set = "my set" } }',
    ];
    for (const meta of unusable) {
      expect(sets(meta, 'acme-boiler-v2')).toEqual(['acme_boiler_v2_control_parameters']);
    }
  });
});

describe('Also set', () => {
  it('lists the deprecated reporting keys and the keys no card covers, in order', () => {
    const p = metaPoint('float32', '{ owner = "line 3", on_change = true, measurement = false, deadband = 0.5, zone = "A" }');
    expect(deprecatedMetaKeys(p)).toEqual(['on_change', 'deadband']);
    expect(otherMetaKeys(p)).toEqual(['owner', 'zone']);
    const method = point('[[point]]\nid = "reset"\naccess = "call_method"\nmeta = { alarm = { type = "x" }, owner = "a" }\n');
    expect(otherMetaKeys(method)).toEqual(['alarm', 'owner']);
  });
});

describe('writing', () => {
  it('never changes its input', () => {
    const p = frozen(
      point(`[[point]]
id = "t"
datatype = "float32"
access = "read_write"
meta.owner       = "x"
meta.measurement = { group = "g" }
meta.alarm       = [{ type = "a", when = { above = 1, below = 0 } }]
meta.event       = { type = "e" }
meta.parameter   = { group = ["a"], min = 0 }
`)
    );
    expect(() => {
      withMeasurement(p, { on: true, type: 'x' });
      withMeasurement(p, { on: false });
      withAlarms(p, [...alarmsOf(p), { when: { op: 'true' } }]);
      withAlarms(p, []);
      withEvents(p, [{ every: true }]);
      withParameter(p, { on: true, key: 'k' });
      withParameter(p, { on: false });
    }).not.toThrow();
  });

  it('keeps the layout and the unknown keys of a commented file', () => {
    // The spec's "Unknown key", through the editor's write.
    const text = `[connector]
protocol = "opcua"

[[device]]
name = "Pump01"
protocol_address = { endpoint = "opc.tcp://192.168.0.20:4840/" }

  # The bearing's temperature sensor.
  [[device.point]]
  id       = "bearingTemperature"
  datatype = "float64"
  address  = { node_id = "ns=2;s=Pump01.BearingTemperature" }
  meta     = { owner = "line 3" }

  [[device.point]]
  id       = "pump_state"
  datatype = "string"
  address  = { node_id = "ns=2;s=PumpState" }

    [device.point.meta]
    measurement = false
    alarm = [{ type = "pump_fault", severity = "critical", when = { equals = "FAULT" } }, { type = "pump_off", when = { equals = "OFF" } }]
`;
    const config = parseToml(text);
    const bearing = config['device'][0]['point'][0];
    const hot = withAlarms(bearing, [{ severity: 'critical', when: { op: 'above', value: 80, hysteresis: 2 } }]);
    const written = writeKeepingLayout(text, setAt(config, '/device/0/point/0', hot));
    expect(written).toBeDefined();
    expect(written).toContain('owner = "line 3"');
    expect(commentLines(written!)).toBe(commentLines(text));
    const state = config['device'][0]['point'][1];
    const [fault] = alarmsOf(state);
    const fewer = writeKeepingLayout(text, setAt(config, '/device/0/point/1', withAlarms(state, [{ ...fault, severity: 'major' }])));
    expect(fewer).toBeDefined();
    expect(parseToml(fewer!)['device'][0]['point'][1]['meta']).toEqual({
      measurement: false,
      alarm: [{ type: 'pump_fault', severity: 'major', when: { equals: 'FAULT' } }],
    });
    expect(fewer!.split('\n').filter((line, i) => line !== text.split('\n')[i])).toHaveLength(1);
  });
});

describe('conditions a value can meet', () => {
  it('offers what the value can meet, all when it is not known, and what the file has', () => {
    expect(conditionOps('boolean')).toEqual(['true', 'equals', 'not_equals']);
    expect(conditionOps('number')).toEqual(['above', 'below', 'equals', 'not_equals']);
    expect(conditionOps('string')).toEqual(['equals', 'not_equals']);
    expect(conditionOps(undefined)).toEqual(['true', 'above', 'below', 'equals', 'not_equals']);
    expect(conditionOps('number', 'true')).toEqual(['true', 'above', 'below', 'equals', 'not_equals']);
  });

  it('starts with the first of them, and with nothing entered', () => {
    expect(startCondition('boolean')).toEqual({ op: 'true' });
    expect(startCondition('number')).toEqual({ op: 'above' });
    expect(startCondition('string')).toEqual({ op: 'equals', values: [] });
    expect(startCondition(undefined)).toEqual({ op: 'true' });
    expect([undefined, 'number', 'string'].map(k => needsValue(startCondition(k as never)))).toEqual([false, true, true]);
  });

  it('keeps the value when another operator takes one', () => {
    expect(withOp({ op: 'above', value: 80, hysteresis: 2 }, 'below')).toEqual({ op: 'below', value: 80, hysteresis: 2 });
    expect(withOp({ op: 'above', value: 80 }, 'equals')).toEqual({ op: 'equals', values: [80] });
    expect(withOp({ op: 'equals', values: ['A', 3] }, 'above')).toEqual({ op: 'above', value: 3 });
    // Nothing to keep: the limit is empty, not 0.
    expect(withOp({ op: 'true' }, 'above')).toEqual({ op: 'above' });
    expect(withOp({ op: 'above' }, 'not_equals')).toEqual({ op: 'not_equals', values: [] });
  });

  it('reads typed values as the point sends them', () => {
    expect(parseValues('1, 2.5,x', 'number')).toEqual([1, 2.5, 'x']);
    expect(parseValues('1, true, STOP', 'string')).toEqual(['1', 'true', 'STOP']);
    expect(parseValues('true, false, 1', 'boolean')).toEqual([true, false, '1']);
    expect(parseValues('true, 1, x')).toEqual([true, 1, 'x']);
    expect(parseValues(' , ')).toEqual([]);
  });

  const alarm = (datatype: string, when: string) => alarmsOf(metaPoint(datatype, `{ alarm = { ${when} } }`))[0].warning;
  const event = (datatype: string, when: string) => eventsOf(metaPoint(datatype, `{ event = { ${when} } }`))[0].warning;

  it('warns of a condition the value never meets, or always does', () => {
    expect(alarm('float32', '')).toBe('Never raised: the value is a number');
    expect(alarm('bool', '')).toBeUndefined();
    expect(alarm('string', 'when = { above = 1 }')).toBe('Never raised: the value is text');
    expect(alarm('bool', 'when = { above = 0 }')).toBe('Never raised: the value is a boolean');
    expect(alarm('uint16', 'when = { equals = "1" }')).toBe('Never raised: the value is a number');
    expect(alarm('uint16', 'when = { equals = ["1", 2] }')).toBeUndefined();
    expect(alarm('uint16', 'when = { not_equals = "1" }')).toBe('Always raised: the value is a number');
    // Any of the conditions raises it.
    expect(alarm('float32', 'when = { equals = true, below = 5 }')).toBeUndefined();
    expect(event('float32', '')).toBeUndefined();
    expect(event('float32', 'when = { equals = true }')).toBe('Never raised: the value is a number');
    // ot-event raises one when its condition starts to hold: always is never, unless it counts every value.
    expect(event('uint16', 'when = { not_equals = "1" }')).toBe('Never raised: the condition always holds');
    expect(event('uint16', 'every = false, when = { not_equals = "1" }')).toBe('Never raised: the condition always holds');
    expect(event('uint16', 'every = true, when = { not_equals = "1" }')).toBe('Always raised: the value is a number');
    expect(event('uint16', 'every = true, when = { equals = "1" }')).toBe('Never raised: the value is a number');
    expect(event('uint16', 'when = { not_equals = ["1", 2] }')).toBeUndefined();
    // A value map's output counts, and a point whose value isn't known gets no warning.
    expect(alarmsOf(point('[[point]]\nid = "s"\ndatatype = "uint16"\nmap = { cases = [{ from = 1, to = "ON" }] }\nmeta.alarm = { when = { equals = "ON" } }\n'))[0].warning).toBeUndefined();
    expect(alarmsOf({ id: 'x', meta: { alarm: {} } })[0].warning).toBeUndefined();
  });

  it('says one thing at a time: what is missing or not valid first', () => {
    expect(alarm('float32', 'when = { above = "" }')).toBeUndefined();
    const [skipped] = alarmsOf(metaPoint('float32', '{ alarm = { severity = "bad" } }'));
    expect([skipped.problem, skipped.warning]).toEqual(['Severity not valid', undefined]);
  });

  it('gives the checks each condition at its path', () => {
    const p = metaPoint('float32', '{ alarm = ["x", { when = { above = "" } }, { type = "b" }], event = { when = { not_equals = [] } } }');
    expect(metaFindings(p)).toEqual([
      { path: '/meta/alarm/1/when/above', message: 'Value needed', blocks: true },
      { path: '/meta/alarm/2', message: 'Never raised: the value is a number', blocks: false },
      { path: '/meta/event/when/not_equals', message: 'Value needed', blocks: true },
    ]);
  });

  it('gives the checks what the flows skip', () => {
    const p = metaPoint('float32', '{ alarm = [{ when = { above = 1 }, severity = "bad", after = "soon" }, { when = { above = 1 } }, { when = { above = 2 } }, { type = "c", when = { abve = 1 } }], event = { type = "a/b" } }');
    expect(metaFindings(p)).toEqual([
      { path: '/meta/alarm/0/after', message: 'A number with ms, s, m or h', blocks: true },
      { path: '/meta/alarm/0', message: 'Severity not valid: the alarm is skipped', blocks: false },
      { path: '/meta/alarm/2', message: 'Same type as another alarm: the alarm is skipped', blocks: false },
      { path: '/meta/alarm/3', message: 'Condition not valid: the alarm is skipped', blocks: false },
      { path: '/meta/event', message: 'Type not valid: the event is skipped', blocks: false },
    ]);
    // ot-event reads no durations: a key of that name is one it doesn't know.
    expect(metaFindings(metaPoint('float32', '{ alarm = { when = { above = 1 }, after = "10", repeat_after = 5 }, event = { after = "soon" } }'))).toEqual([]);
  });
});
