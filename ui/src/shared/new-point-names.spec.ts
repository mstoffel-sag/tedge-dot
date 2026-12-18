import { type Config, parseToml } from '../generated/config-builder';
import { LibraryCatalog } from './libraries';
import {
  FRAGMENT_NAME_PROBLEM,
  KEY_NAME_PROBLEM,
  NO_NAMES,
  type NamesContext,
  SET_NAME_PROBLEM,
  alarmJson,
  conditionText,
  eventJson,
  measurementJson,
  pointNames,
  previewOf,
  renderText,
  rowNames,
  sampleValue,
  setJson,
  usedNames,
} from './new-point-names';

const GROUPED = parseToml(`[connector]
protocol = "opcua"
output = "group"

[[device]]
name = "Press"
type = "press-v1"
measurement = { type = "press" }
protocol_address = { endpoint = "opc.tcp://press:4840" }

  [[device.point]]
  id = "hydraulics_temperature"
  datatype = "float64"
  address = { node_id = "ns=2;s=T" }
  meta = { measurement = { series = "Temperature" } }

  [[device.point]]
  id = "speed"
  datatype = "int32"
  access = "read_write"
  address = { node_id = "ns=2;s=S" }
`);

const grouped: NamesContext = { config: GROUPED, device: 0, deviceType: 'press-v1', protocol: 'opcua', deviceName: 'Press' };
const single: NamesContext = { config: { connector: { protocol: 'opcua' } }, protocol: 'opcua' };

const point = (id: string, extra: Config = {}): Config => ({ id, datatype: 'float64', address: { node_id: `ns=2;s=${id}` }, ...extra });
const texts = (line: { parts: { text: string; own: boolean }[] }) => line.parts.map(p => (p.own ? `*${p.text}` : p.text));

describe('the names of a new point', () => {
  it('in single output are the point own names, else the protocol, the type and the id', () => {
    const names = pointNames(single, point('pressure'));
    expect(names.lines.map(l => [l.kind, texts(l)])).toEqual([['measurement', ['opcua', 'opcua', 'pressure']]]);
    expect(names.series).toBeUndefined();
    const own = pointNames(single, point('pressure', { meta: { measurement: { series: 'Pressure' } } }));
    expect(texts(own.lines[0])).toEqual(['opcua', 'opcua', '*Pressure']);
  });

  it('in grouped output take the device type and give a series to compare', () => {
    const names = pointNames(grouped, point('motor_temperature'));
    expect(texts(names.lines[0])).toEqual(['press', 'press', 'motor_temperature']);
    expect(names.series).toBe(JSON.stringify(['press', 'press', 'motor_temperature']));
  });

  it('have a line for each alarm and event, with their defaults and conditions', () => {
    const p = point('pressure', { meta: { measurement: false, alarm: [{ when: { above: 280 } }, { type: 'low', severity: 'minor', when: { below: 10 } }], event: {} } });
    const lines = pointNames(single, p).lines;
    expect(lines.map(l => [l.kind, l.index, texts(l), l.warning])).toEqual([
      ['alarm', 0, ['pressure_alarm', 'major', '*above 280'], undefined],
      ['alarm', 1, ['*low', '*minor', '*below 10'], undefined],
      ['event', 0, ['pressure_event', 'on change'], undefined],
    ]);
  });

  it('say Value needed where a limit is missing', () => {
    const lines = pointNames(single, point('pressure', { meta: { alarm: { when: { above: '' } } } })).lines;
    expect(lines.find(l => l.kind === 'alarm')?.warning).toBe('Value needed');
  });

  it('name a parameter by the device type, or as the point sets it', () => {
    expect(texts(pointNames(grouped, point('speed', { access: 'read_write', meta: { measurement: false } })).lines[0])).toEqual(['press_v1_control_parameters.speed']);
    expect(texts(pointNames(grouped, point('speed', { access: 'read_write', meta: { measurement: false, parameter: { set: 'drive' } } })).lines[0])).toEqual(['*drive.speed']);
  });

  it('keep a set name the flows would skip as entered, to fix', () => {
    const names = pointNames(grouped, point('setpoint', { meta: { measurement: false, parameter: { set: 'press line-2' } } }));
    expect(texts(names.lines[0])).toEqual(['*press line-2.setpoint']);
    expect(names.error).toBe(SET_NAME_PROBLEM);
    expect(names.lines[0].error).toBe(SET_NAME_PROBLEM);
    expect(names.keys).toEqual([]);
    expect(pointNames(grouped, point('setpoint', { meta: { parameter: { key: 'a b.x' } } })).error).toBe(SET_NAME_PROBLEM);
    expect(pointNames(grouped, point('setpoint', { meta: { parameter: { fragment: 'pump speed' } } })).error).toBe(FRAGMENT_NAME_PROBLEM);
  });

  it('take a key the flows publish under the point ID instead as to fix', () => {
    const keyed = (key: string) => pointNames(grouped, point('setpoint', { meta: { measurement: false, parameter: { key } } }));
    for (const key of ['bad key', 'a.b.c', 'pump.bad key', 'pump.', '.speed']) {
      expect([key, keyed(key).error]).toEqual([key, KEY_NAME_PROBLEM]);
    }
    expect(keyed('pump.bad key').lines[0].error).toBe(KEY_NAME_PROBLEM);
    expect(keyed('pump.speed').error).toBeUndefined();
    expect(texts(keyed('pump.speed').lines[0])).toEqual(['*pump.speed']);
    expect(keyed('speed_2').error).toBeUndefined();
  });

  it('say Not sent without a kind, and Method for a method', () => {
    expect(pointNames(single, point('label', { datatype: 'string' })).lines.map(l => l.kind)).toEqual(['none']);
    expect(pointNames(single, { id: 'reset', access: 'call_method', address: { node_id: 'ns=2;s=R' } }).lines.map(l => l.kind)).toEqual(['method']);
  });
});

describe('names used twice', () => {
  it('are warnings at every new point and with the device points', () => {
    const used = usedNames(grouped, new LibraryCatalog([]));
    expect([...used.series.values()]).toEqual(['hydraulics_temperature', 'speed']);
    expect([...used.keys]).toEqual([['press_v1_control_parameters.speed', 'speed']]);

    const entries = [
      { key: 'a', id: 'motor_temperature', names: pointNames(grouped, point('motor_temperature', { meta: { measurement: { series: 'Temperature' } } })) },
      { key: 'b', id: 'oil_temperature', names: pointNames(grouped, point('oil_temperature', { meta: { measurement: { series: 'Temperature' } } })) },
      { key: 'c', id: 'level', names: pointNames(grouped, point('level')) },
      { key: 'd', id: 'speed_2', names: pointNames(grouped, point('speed_2', { access: 'read_write', meta: { parameter: { key: 'speed' } } })) },
    ];
    const rows = rowNames(entries, used);
    expect(rows.get('a')?.lines[0].warning).toBe('Same series as hydraulics_temperature and oil_temperature');
    expect(rows.get('b')?.lines[0].warning).toBe('Same series as hydraulics_temperature and motor_temperature');
    expect(rows.get('c')).toEqual({ lines: entries[2].names.lines, warnings: 0 });
    expect(rows.get('d')?.lines.find(l => l.kind === 'parameter')?.warning).toBe('Same key as speed');
    expect(rows.get('d')?.warnings).toBe(1);
  });

  it('are none in single output, and none of a library', () => {
    expect(pointNames(single, point('a')).series).toBeUndefined();
    expect(usedNames({ ...grouped, device: undefined }, undefined)).toBe(NO_NAMES);
  });

  it('name at most two others', () => {
    const entries = ['a', 'b', 'c', 'd'].map(id => ({ key: id, id, names: pointNames(grouped, point(id, { meta: { measurement: { series: 'S' } } })) }));
    expect(rowNames(entries, NO_NAMES).get('a')?.lines[0].warning).toBe('Same series as b, c and 1 more');
  });
});

describe('the preview', () => {
  const points = [
    { id: 'press_running', point: point('press_running', { datatype: 'bool' }), scanned: 'true' },
    { id: 'hydraulics_pressure', point: point('hydraulics_pressure', { unit: 'bar', meta: { measurement: { fragment: 'Hydraulics', series: 'Pressure' }, alarm: { when: { above: 280 } } } }), scanned: '212.4' },
    { id: 'hydraulics_temperature', point: point('hydraulics_temperature', { unit: '°C', meta: { measurement: { series: 'Temperature' } } }) },
    { id: 'motor_temperature', point: point('motor_temperature', { unit: '°C', meta: { measurement: { series: 'Temperature' } } }), scanned: '41.7' },
    { id: 'setpoint', point: point('setpoint', { datatype: 'int32', access: 'read_write', meta: { measurement: false } }), scanned: '250' },
  ];

  it('nests series in fragments in measurements, with the points that write them', () => {
    const p = previewOf(grouped, points);
    expect(p.grouped).toBe(true);
    expect(p.measurements).toEqual([
      {
        type: 'press',
        fragments: [
          {
            name: 'press',
            series: [
              { name: 'press_running', points: ['press_running'], value: 1 },
              { name: 'Temperature', unit: '°C', points: ['hydraulics_temperature', 'motor_temperature'], value: undefined },
            ],
          },
          { name: 'Hydraulics', series: [{ name: 'Pressure', unit: 'bar', points: ['hydraulics_pressure'], value: 212.4 }] },
        ],
        series: 3,
        warnings: 1,
      },
    ]);
    expect(p.alarms).toEqual([{ type: 'hydraulics_pressure_alarm', severity: 'major', condition: 'above 280', text: 'hydraulics_pressure is 212.4', points: ['hydraulics_pressure'] }]);
    expect(p.sets).toEqual([{ name: 'press_v1_control_parameters', literal: false, keys: [{ key: 'setpoint', points: ['setpoint'], value: 250 }], warnings: 0 }]);
    expect(p.events).toEqual([]);
  });

  it('writes the JSON as Cumulocity stores it, with … for a value the scan lacks', () => {
    const p = previewOf(grouped, points);
    expect(JSON.parse(measurementJson(p.measurements[0], true).replace('…', 'null'))).toEqual({
      type: 'press',
      press: { press_running: { value: 1 }, Temperature: { value: null, unit: '°C' } },
      Hydraulics: { Pressure: { value: 212.4, unit: 'bar' } },
    });
    expect(measurementJson(p.measurements[0], true)).toContain('"value": …');
    expect(JSON.parse(measurementJson(p.measurements[0], false))).toEqual({ type: 'press', press: { press_running: { value: 1 } } });
    expect(JSON.parse(alarmJson(p.alarms[0]))).toEqual({ type: 'hydraulics_pressure_alarm', severity: 'MAJOR', text: 'hydraulics_pressure is 212.4' });
    expect(JSON.parse(setJson(p.sets[0]))).toEqual({ press_v1_control_parameters: { setpoint: 250 } });
  });

  it('shows a set to fix, a literal fragment and events', () => {
    const p = previewOf(single, [
      { id: 'a', point: point('a', { access: 'read_write', meta: { measurement: false, parameter: { set: 'press line-2' } } }) },
      { id: 'b', point: point('b', { access: 'read_write', meta: { measurement: false, parameter: { fragment: 'pump_speed' } } }), scanned: '42' },
      { id: 'c', point: point('c', { meta: { measurement: false, event: { text: '{point} at {value} {unit}' } } }), scanned: '7' },
    ]);
    expect(p.sets.map(s => [s.name, s.literal, s.error])).toEqual([
      ['press line-2', false, SET_NAME_PROBLEM],
      ['pump_speed', true, undefined],
    ]);
    expect(JSON.parse(setJson(p.sets[1]))).toEqual({ pump_speed: 42 });
    expect(JSON.parse(eventJson(p.events[0]))).toEqual({ type: 'c_event', text: 'c at 7 ' });
  });
});

describe('helpers', () => {
  it('write conditions', () => {
    expect(conditionText(undefined, true)).toBe('on change');
    expect(conditionText({ op: 'true' })).toBe('while true');
    expect(conditionText({ op: 'true' }, true)).toBe('becomes true');
    expect(conditionText({ op: 'equals', values: [1, 2] })).toBe('equals 1, 2');
    expect(conditionText({ op: 'above' })).toBe('above');
  });

  it('write an event raised for every sample', () => {
    expect(conditionText(undefined, true, true)).toBe('every sample');
    expect(conditionText({ op: 'above', value: 280 }, true, true)).toBe('every sample above 280');
    expect(conditionText({ op: 'true' }, true, true)).toBe('every sample while true');
    const every = point('door', { datatype: 'bool', meta: { event: { every: true } } });
    expect(texts(pointNames(single, every).lines.find(l => l.kind === 'event')!)).toEqual(['door_event', '*every sample']);
    expect(previewOf(single, [{ id: 'door', point: every }]).events[0].condition).toBe('every sample');
  });

  it('read a scanned value by the point value', () => {
    expect(sampleValue(point('x'), '3.5')).toBe(3.5);
    expect(sampleValue(point('x'), 'n/a')).toBeUndefined();
    expect(sampleValue(point('x', { datatype: 'bool' }), 'False', true)).toBe(0);
    expect(sampleValue(point('x', { datatype: 'string' }), 'AUTO')).toBe('AUTO');
    expect(sampleValue(point('x'), undefined)).toBeUndefined();
  });

  it('fill in a text', () => {
    expect(renderText('{device}: {point} is {value}{unit}', 'p', undefined, '°C', undefined)).toBe('{device}: p is …°C');
  });
});
