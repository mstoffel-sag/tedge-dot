import { parseToml, type Config } from '../generated/config-builder';
import { LibraryCatalog } from './libraries';
import { lastValuesOf, emptyData } from './last-values';
import {
  contextOf,
  deviceLine,
  durationText,
  lookupOf,
  pointSub,
  pointTags,
  pointView,
  newPointSub,
  reportingText,
  signInOf,
  transmitText,
  withoutOtherChoices,
} from './point-views';
import { deviceRows } from './points-model';

const PUMP_V2 = parseToml(`[library]
protocol = "opcua"
type     = "pump-v2"

[[point]]
id       = "flow"
datatype = "float64"
unit     = "l/s"
address  = { node_id = "ns=2;s=Flow" }

[[point]]
id       = "pumpFault"
datatype = "bool"
address  = { node_id = "ns=2;s=PumpFault" }
meta     = { measurement = false, alarm = { severity = "critical" } }
`);

const catalog = new LibraryCatalog([{ protocol: 'opcua', name: 'pump-v2', source: 'repository', config: PUMP_V2 }]);

const FILE = parseToml(`[connector]
protocol      = "opcua"
poll_interval = "5s"

[connection]
security_policy = "Basic256Sha256"
security_mode   = "sign_and_encrypt"

[[device]]
name             = "Pump01"
points_from      = ["pump-v2"]
protocol_address = { endpoint = "opc.tcp://10.0.4.21:4840", user = "operator", password = "secret" }

  [[device.point]]
  id   = "flow"
  unit = "m³/h"

  [[device.point]]
  id            = "bearingTemp"
  datatype      = "float64"
  unit          = "°C"
  subscribe     = true
  sampling_interval = "500ms"
  address       = { node_id = "ns=2;i=16" }
  report        = { on_change = true, deadband = 0.5, max_interval = "5m" }
  meta          = { measurement = { type = "temperature", fragment = "temperature", series = "bearingTemp" } }

  [[device.point]]
  id      = "start"
  access  = "call_method"
  address = { object_id = "ns=2;s=Pump", method_id = "ns=2;s=Start" }
`);

const rows = deviceRows(FILE, 0, catalog);
const row = (id: string) => rows.find(r => r.id === id)!;

describe('contextOf', () => {
  it('gives an inherited row its library point and nothing of its own', () => {
    const ctx = contextOf(FILE, 0, row('pumpFault'));
    expect(ctx.point).toEqual({});
    expect(ctx.libraryPoint?.['id']).toBe('pumpFault');
    expect(ctx.library).toBe('pump-v2');
  });

  it('gives an override its own point and the library point it patches', () => {
    const ctx = contextOf(FILE, 0, row('flow'));
    expect(ctx.point).toEqual({ id: 'flow', unit: 'm³/h' });
    expect(ctx.libraryPoint?.['unit']).toBe('l/s');
  });

  it('gives a new point only its own table, as the file holds it', () => {
    const ctx = contextOf(FILE, 0, row('bearingTemp'));
    expect(ctx.libraryPoint).toBeUndefined();
    expect(ctx.point['sampling_interval']).toBe('500ms');
  });
});

describe('what the table shows', () => {
  it('writes the data type and unit under the id, and none for a method', () => {
    expect(pointSub({ datatype: 'float64', unit: '°C' })).toBe('float64 · °C');
    expect(pointSub({ access: 'call_method' })).toBe('');
    expect(pointSub({})).toBe('');
  });

  it('adds the scale for a point that is not in the file yet', () => {
    expect(newPointSub({ datatype: 'int16', unit: '°C', transform: { multiplier: 0.1 } })).toBe('int16 · °C · × 0.1');
    expect(newPointSub({ datatype: 'bool', transform: { offset: 2 } })).toBe('bool');
  });

  it('writes durations as people read them', () => {
    expect(durationText('2s')).toBe('2 s');
    expect(durationText(undefined)).toBe('');
    expect(durationText('soon')).toBe('soon');
  });

  it('tags a measurement with its names in force and an alarm with its severity', () => {
    const r = row('bearingTemp');
    expect(pointTags(contextOf(FILE, 0, r), r.point, r.kinds)).toEqual([{ kind: 'measurement', text: 'temperature.bearingTemp' }]);
    const fault = row('pumpFault');
    expect(pointTags(contextOf(FILE, 0, fault), fault.point, fault.kinds)).toEqual([{ kind: 'alarm', text: expect.any(String), severity: 'critical' }]);
  });

  it('says how a subscribed point is read and what it sends', () => {
    const r = row('bearingTemp');
    expect(reportingText('opcua', contextOf(FILE, 0, r), r.point, false)).toEqual({ read: 'Subscription · 500 ms', transmit: 'Deadband 0.5 or every 5 min' });
  });

  it('samples an OPC UA subscription at the poll interval when nothing sets a sampling interval', () => {
    const r = row('flow');
    expect(reportingText('opcua', contextOf(FILE, 0, r), r.point, false).read).toBe('Subscription · 5 s');
  });

  it('reads a point with subscribe = false cyclically', () => {
    const config = structuredClone(FILE);
    config['device'][0]['point'][0]['subscribe'] = false;
    const r = deviceRows(config, 0, catalog).find(x => x.id === 'flow')!;
    expect(reportingText('opcua', contextOf(config, 0, r), r.point, false).read).toBe('Cyclic read · 5 s');
  });

  it('gives a method no reading', () => {
    const r = row('start');
    expect(reportingText('opcua', contextOf(FILE, 0, r), r.point, false)).toEqual({ read: 'Not read', transmit: 'Called on request' });
  });

  it('describes the transmit modes in a few words', () => {
    expect(transmitText({ mode: 'every' })).toBe('Every reading');
    expect(transmitText({ mode: 'change' })).toBe('On change');
    expect(transmitText({ mode: 'interval', every: '10s', aggregates: ['mean', 'min', 'max'] })).toBe('Mean, min, max per 10 s');
    expect(transmitText({ mode: 'interval', every: '10s' })).toBe('Grouped per 10 s');
    expect(transmitText({ mode: 'interval', aggregates: ['mean'] })).toBe('Every interval');
    expect(transmitText({ mode: 'change', deadband: '2%', max_interval: '1h' })).toBe('Deadband 2% or every 1 h');
    expect(transmitText({ mode: 'change', deadband: '0%' })).toBe('On change');
    expect(transmitText({ mode: 'every', min_interval: '5s' })).toBe('At most every 5 s');
  });

  it('builds a view of each row', () => {
    const view = pointView(row('flow'), contextOf(FILE, 0, row('flow')), 'opcua', false);
    expect([view.address, view.sub]).toEqual(['ns=2;s=Flow', 'float64 · m³/h']);
    expect(view.tags.map(t => t.kind)).toEqual(['measurement']);
  });

  it('names a method once, in its address', () => {
    const view = pointView(row('start'), contextOf(FILE, 0, row('start')), 'opcua', false);
    expect([view.address, view.sub]).toEqual(['method ns=2;s=Start', '']);
  });
});

describe('lookupOf', () => {
  it('matches a measurement by the names in force', () => {
    const r = row('bearingTemp');
    const lookup = lookupOf(contextOf(FILE, 0, r), r.point, r.kinds, 'pump-v2', 'opcua');
    expect(lookup).toMatchObject({ id: 'bearingTemp', fragment: 'temperature', series: 'bearingTemp' });
    const data = { ...emptyData(), latest: new Map([['temperature.bearingTemp', { value: 47.9, unit: '°C', time: '2026-12-14T10:41:00Z' }]]) };
    expect(lastValuesOf(lookup, data)).toEqual([expect.objectContaining({ kind: 'measurement', time: '2026-12-14T10:41:00Z' })]);
  });

  it('lists the alarm types in force', () => {
    const r = row('pumpFault');
    expect(lookupOf(contextOf(FILE, 0, r), r.point, r.kinds, 'pump-v2', 'opcua').alarmTypes).toHaveLength(1);
  });

  it('matches the first aggregate of a list in grouped output, and names it', () => {
    const config = structuredClone(FILE);
    config['connector']['output'] = 'group';
    config['device'][0]['grouping'] = { aggregate: ['mean', 'min', 'max'], every: '10s' };
    const r = deviceRows(config, 0, catalog).find(x => x.id === 'bearingTemp')!;
    const lookup = lookupOf(contextOf(config, 0, r), r.point, r.kinds, 'pump-v2', 'opcua');
    expect(lookup.aggregates).toEqual(['mean', 'min', 'max']);
    const data = {
      ...emptyData(),
      latest: new Map([
        ['temperature.bearingTemp_max', { value: 49, unit: '°C', time: '2026-12-14T10:41:00Z' }],
        ['temperature.bearingTemp_mean', { value: 47.9, unit: '°C', time: '2026-12-14T10:41:00Z' }],
      ]),
    };
    expect(lastValuesOf(lookup, data)).toEqual([{ kind: 'measurement', text: '47.9 °C · mean', time: '2026-12-14T10:41:00Z' }]);
  });

  it('has no aggregates where they do not count: another policy, or an event for every sample', () => {
    const lookup = (grouping: object, event?: unknown) => {
      const config = structuredClone(FILE);
      config['connector']['output'] = 'group';
      config['device'][0]['grouping'] = { aggregate: ['mean', 'max'], every: '10s' };
      const point = config['device'][0]['point'].find((p: { id: string }) => p.id === 'bearingTemp');
      point['grouping'] = grouping;
      point['meta'] = { ...point['meta'], event };
      const r = deviceRows(config, 0, catalog).find(x => x.id === 'bearingTemp')!;
      return lookupOf(contextOf(config, 0, r), r.point, r.kinds, 'pump-v2', 'opcua').aggregates;
    };
    expect(lookup({ by: 'sample' })).toEqual(['mean', 'max']);
    expect(lookup({ by: 'time' })).toBeUndefined();
    expect(lookup({ by: 'frame', window: '1s' })).toBeUndefined();
    expect(lookup({ by: 'sample' }, { every: true })).toBeUndefined();
    // The connectors read it only from a table.
    expect(lookup({ by: 'sample' }, [{ every: true }])).toEqual(['mean', 'max']);
  });

  it('keeps the series name for a single aggregate and in single output', () => {
    const config = structuredClone(FILE);
    config['device'][0]['grouping'] = { aggregate: ['mean', 'max'] };
    const r = deviceRows(config, 0, catalog).find(x => x.id === 'bearingTemp')!;
    expect(lookupOf(contextOf(config, 0, r), r.point, r.kinds, 'pump-v2', 'opcua').aggregates).toBeUndefined();
    config['connector']['output'] = 'group';
    config['device'][0]['grouping'] = { aggregate: 'mean' };
    const single = deviceRows(config, 0, catalog).find(x => x.id === 'bearingTemp')!;
    expect(lookupOf(contextOf(config, 0, single), single.point, single.kinds, 'pump-v2', 'opcua').aggregates).toBeUndefined();
  });
});

describe('the device line', () => {
  it('shows the endpoint, the security, the sign-in and the type', () => {
    expect(deviceLine(FILE, 0, catalog)).toEqual({
      address: expect.stringContaining('opc.tcp://10.0.4.21:4840'),
      details: ['Sign and encrypt · Basic256Sha256', 'User operator', 'Type pump-v2'],
    });
  });

  it('says Disabled first for a device with enabled = false', () => {
    const config = structuredClone(FILE);
    config['device'][0]['enabled'] = false;
    expect(deviceLine(config, 0, catalog).details[0]).toBe('Disabled');
    expect(deviceLine(FILE, 0, catalog).details).not.toContain('Disabled');
  });

  it('says No security for the policy None', () => {
    const config = structuredClone(FILE);
    config['device'][0]['protocol_address'] = { endpoint: 'opc.tcp://127.0.0.1:4840/', security_policy: 'None', security_mode: 'none' };
    expect(deviceLine(config, 0, catalog).details.slice(0, 2)).toEqual(['No security', 'Anonymous']);
  });

  it('reads the sign-in from the address keys', () => {
    expect(signInOf(undefined)).toBe('anonymous');
    expect(signInOf({ user: 'operator' })).toBe('user');
    expect(signInOf({ password_file: '/etc/tedge-dot/pump.pw' })).toBe('user');
    expect(signInOf({ user_certificate: 'cert.pem', user_private_key: 'key.pem' })).toBe('certificate');
  });
});

describe('withoutOtherChoices', () => {
  const opcua: Config = { endpoint: 'opc.tcp://pump:4840', user: 'operator', password: 'secret', user_certificate: 'cert.pem' };

  it('keeps only the keys of the sign-in taken', () => {
    expect(withoutOtherChoices('opcua', opcua, { signIn: 'anonymous' })).toEqual({ endpoint: 'opc.tcp://pump:4840' });
    expect(withoutOtherChoices('opcua', opcua, { signIn: 'user' })).toEqual({ endpoint: 'opc.tcp://pump:4840', user: 'operator', password: 'secret' });
    expect(withoutOtherChoices('opcua', opcua, { signIn: 'certificate' })).toEqual({ endpoint: 'opc.tcp://pump:4840', user_certificate: 'cert.pem' });
  });

  it('keeps only the keys of the Modbus transport taken', () => {
    const modbus: Config = { transport: 'rtu', serial_port: '/dev/ttyRS485', host: '10.0.0.5', port: 502, unit_id: 1 };
    expect(withoutOtherChoices('modbus', modbus, { transport: 'rtu' })).toEqual({ transport: 'rtu', serial_port: '/dev/ttyRS485', unit_id: 1 });
    expect(withoutOtherChoices('modbus', modbus, { transport: 'tcp' })).toEqual({ transport: 'tcp', host: '10.0.0.5', port: 502, unit_id: 1 });
  });

  it('names the Modbus transport, also when the address does not', () => {
    expect(withoutOtherChoices('modbus', { host: '10.0.0.5' }, { transport: 'tcp' })).toEqual({ transport: 'tcp', host: '10.0.0.5' });
  });

  it('leaves other protocols as they are', () => {
    expect(withoutOtherChoices('snmp', { host: 'switch', community: 'public' }, { signIn: 'anonymous' })).toEqual({ host: 'switch', community: 'public' });
  });
});
