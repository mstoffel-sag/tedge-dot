import { parseToml, type Config } from '../generated/config-builder';
import { LibraryCatalog, packagedLibraries } from './libraries';
import { KIND_ORDER } from './point-meta';
import {
  namespaceTable,
  type PointRow,
  FILTER_ORDER,
  deviceRows,
  filterRows,
  kindCounts,
  libraryClashes,
  libraryRefs,
  libraryRows,
  matchesSearch,
  overridePoint,
  pointAddress,
  removalText,
  searchText,
  withLibraryRef,
  withNewLibraryPoints,
  withNewPoints,
  withoutLibraryPoints,
  withoutPoints,
} from './points-model';
import { writeKeepingLayout } from './toml-write';

const library = (protocol: string, name: string, config: Config) => ({ protocol, name, source: 'repository' as const, config });

const PUMP_V2 = parseToml(`[library]
protocol = "opcua"
type     = "pump-v2"

[[point]]
id       = "flow"
name     = "Flow"
datatype = "float64"
unit     = "l/s"
address  = { node_id = "ns=2;s=Flow" }

[[point]]
id       = "bearingTemperature"
datatype = "float64"
unit     = "°C"
address  = { node_id = "ns=2;s=BearingTemperature" }
meta     = { measurement = { type = "c8y_Temperature" } }

[[point]]
id       = "pumpFault"
datatype = "bool"
address  = { node_id = "ns=2;s=PumpFault" }
meta     = { measurement = false, alarm = { severity = "critical" } }

[[point]]
id      = "startPump"
access  = "call_method"
address = { object_id = "ns=2;s=Pump", method_id = "ns=2;s=Start" }
`);

// A second library: it patches `flow` and adds a point.
const EXTRAS = parseToml(`[library]
protocol = "opcua"

[[point]]
id   = "flow"
unit = "l/min"

[[point]]
id       = "vibration"
datatype = "float32"
address  = { node_id = "ns=2;s=Vibration" }
`);

const catalog = new LibraryCatalog([library('opcua', 'pump-v2', PUMP_V2), library('opcua', 'site-extras', EXTRAS)]);

const FILE = parseToml(`[connector]
protocol = "opcua"

[[device]]
name = "Pump01"
protocol_address = { endpoint = "opc.tcp://192.168.0.20:4840/" }
points_from = ["pump-v2", "site-extras"]

  [[device.point]]
  id   = "bearingTemperature"
  unit = "K"
  meta = { alarm = { when = { above = 350 } } }

  [[device.point]]
  id       = "ambient"
  name     = "Ambient temperature"
  datatype = "float32"
  address  = { node_id = "ns=2;s=Ambient" }

  [[device.point]]
  id       = "mode"
  datatype = "string"
  address  = { node_id = "ns=2;s=Mode" }
  enabled  = false
`);

describe('pointAddress', () => {
  it('writes each protocol address in a few characters', () => {
    expect(pointAddress('modbus', { address: { table: 'holding', address: 7, count: 2 } })).toBe('holding 7 (2)');
    expect(pointAddress('modbus', { address: { table: 'holding', address: 9, count: 1 } })).toBe('holding 9');
    expect(pointAddress('modbus', { address: { table: 'discrete_input', address: 0 } })).toBe('discrete_input 0');
    expect(pointAddress('modbus', { address: { table: 'holding', address: 3, start_bit: 4 } })).toBe('holding 3.4');
    expect(pointAddress('modbus', { address: { table: 'holding', address: 3, start_bit: 4, bit_count: 3 } })).toBe('holding 3.4-6');
    expect(pointAddress('opcua', { address: { node_id: 'ns=2;s=Flow' } })).toBe('ns=2;s=Flow');
    expect(pointAddress('opcua', { address: { namespace: 2, identifier: 1001 } })).toBe('ns=2;i=1001');
    expect(pointAddress('opcua', { address: { namespace: 2, identifier: 'Temperature' } })).toBe('ns=2;s=Temperature');
    expect(pointAddress('opcua', { address: { namespace: 0, identifier: 2258 } })).toBe('i=2258');
    const field = { address: { node_id: 'ns=2;s=Pump1.Status', field: 'Motor.Current' } };
    expect(pointAddress('opcua', field)).toBe('ns=2;s=Pump1.Status › Motor.Current');
    expect(pointAddress('opcua', { address: { node_id: 'ns=2;s=Levels', index: 3 } })).toBe('ns=2;s=Levels[3]');
    const method = { access: 'call_method', address: { object_id: 'ns=2;s=Pump', method_id: 'ns=2;s=Start' } };
    expect(pointAddress('opcua', method)).toBe('method ns=2;s=Start');
    expect(pointAddress('snmp', { address: { oid: '1.3.6.1.2.1.1.3.0' } })).toBe('1.3.6.1.2.1.1.3.0');
    expect(pointAddress('snmp', { address: { trap: '1.3.6.1.6.3.1.1.5.3' } })).toBe('trap 1.3.6.1.6.3.1.1.5.3');
    expect(pointAddress('snmp', { address: { trap: ['1.3.6.1.6.3.1.1.5.3', '1.3.6.1.6.3.1.1.5.4'], oid: '1.3.6.1.2.1.2.2.1.1' } })).toBe(
      'trap 1.3.6.1.6.3.1.1.5.3, 1.3.6.1.6.3.1.1.5.4 › 1.3.6.1.2.1.2.2.1.1'
    );
    expect(pointAddress('canbus', { address: { message_name: 'EngineData', signal_name: 'EngineSpeed' } })).toBe('EngineData.EngineSpeed');
    expect(pointAddress('canopen', { address: { index: 0x6041, subindex: 0 } })).toBe('0x6041:0');
    expect(pointAddress('profibus', { address: { direction: 'input', byte_offset: 0, bit_offset: 3, bit_count: 1 } })).toBe('input 0.3');
    expect(pointAddress('profibus', { address: { direction: 'output', byte_offset: 2 } })).toBe('output 2');
    expect(pointAddress('aveva-pi', { address: { tag: 'REACTOR01.TEMP' } })).toBe('REACTOR01.TEMP');
    expect(pointAddress('aveva-pi', { address: { path: 'Line1\\Pump01|Discharge Pressure' } })).toBe('Line1\\Pump01|Discharge Pressure');
    expect(pointAddress('bacnet', { address: { object: 'analog-input', instance: 3 } })).toBe('analog-input 3');
    expect(pointAddress('modbus', { id: 'no_address' })).toBe('');
  });
});

describe('deviceRows', () => {
  it('lists library points in order with an override in its place, then the device own new points', () => {
    const rows = deviceRows(FILE, 0, catalog);
    expect(rows.map(r => [r.key, r.inherited, r.overrides, r.library, r.path])).toEqual([
      ['lib:pump-v2:flow', true, false, 'pump-v2', undefined],
      ['own:0', false, true, 'pump-v2', '/device/0/point/0'],
      ['lib:pump-v2:pumpFault', true, false, 'pump-v2', undefined],
      ['lib:pump-v2:startPump', true, false, 'pump-v2', undefined],
      ['lib:site-extras:vibration', true, false, 'site-extras', undefined],
      ['own:1', false, false, undefined, '/device/0/point/1'],
      ['own:2', false, false, undefined, '/device/0/point/2'],
    ]);
    const [flow, bearing, fault, start, , ambient, mode] = rows;
    // An inherited point as every library left it.
    expect(flow).toMatchObject({ id: 'flow', name: 'Flow', address: 'ns=2;s=Flow', kinds: ['measurement'], disabled: false });
    expect(flow.point['unit']).toBe('l/min');
    expect(flow.index).toBeUndefined();
    // The override: the library point patched by the own one, meta merged key by key.
    expect(bearing.index).toBe(0);
    expect(bearing.point).toEqual({
      id: 'bearingTemperature',
      datatype: 'float64',
      unit: 'K',
      address: { node_id: 'ns=2;s=BearingTemperature' },
      meta: { measurement: { type: 'c8y_Temperature' }, alarm: { when: { above: 350 } } },
    });
    expect(bearing.own).toBe(FILE['device'][0]['point'][0]);
    expect(bearing.libraryPoint?.['unit']).toBe('°C');
    expect(bearing.kinds).toEqual(['measurement', 'alarm']);
    expect(fault.kinds).toEqual(['alarm']);
    expect(start).toMatchObject({ kinds: ['method'], address: 'method ns=2;s=Start' });
    expect(ambient).toMatchObject({ id: 'ambient', name: 'Ambient temperature', index: 1, kinds: ['measurement'] });
    expect(mode).toMatchObject({ disabled: true, kinds: [] });
  });

  it('lists only own points without a catalog, and own points for a library it cannot find', () => {
    const rows = deviceRows(FILE, 0, undefined);
    expect(rows.map(r => [r.key, r.overrides, r.library])).toEqual([
      ['own:0', false, undefined],
      ['own:1', false, undefined],
      ['own:2', false, undefined],
    ]);
    expect(rows[0].point).toBe(FILE['device'][0]['point'][0]);
    const missing = { ...FILE, device: [{ ...FILE['device'][0], points_from: ['pump-v3'] }] };
    expect(deviceRows(missing, 0, catalog).map(r => r.key)).toEqual(['own:0', 'own:1', 'own:2']);
    expect(deviceRows(FILE, 4, catalog)).toEqual([]);
  });

  it('marks every point a device inherits with its library, without a path to select it by', () => {
    // The spec's "Inherited points": meter07 inherits ten points from em-3p-meter.
    const em = {
      library: { protocol: 'modbus', type: 'em-3p-meter' },
      point: Array.from({ length: 10 }, (_, i) => ({
        id: `energy_${i}`,
        datatype: 'uint32',
        address: { table: 'input', address: 2 * i, count: 2 },
      })),
    };
    const config = { connector: { protocol: 'modbus' }, device: [{ name: 'meter07', points_from: ['em-3p-meter'] }] };
    const rows = deviceRows(config, 0, new LibraryCatalog([library('modbus', 'em-3p-meter', em)]));
    expect(rows).toHaveLength(10);
    expect(rows.every(r => r.inherited && r.library === 'em-3p-meter' && r.path === undefined && r.index === undefined)).toBe(true);
    expect(rows[1].address).toBe('input 2 (2)');
  });

  it('shows the points of a packaged library', () => {
    // The spec's "Packaged library".
    const packaged = new LibraryCatalog(packagedLibraries());
    const config = { connector: { protocol: 'modbus' }, device: [{ name: 'plc1', points_from: ['demo-sim'] }] };
    const rows = deviceRows(config, 0, packaged);
    expect(rows.length).toBe(packaged.get('modbus', 'demo-sim')?.config?.['point'].length);
    expect(rows.every(r => r.library === 'demo-sim')).toBe(true);
  });

  it('puts a repeated own id after the new points', () => {
    const config = {
      connector: { protocol: 'opcua' },
      device: [{ name: 'Pump01', points_from: ['pump-v2'], point: [{ id: 'flow', unit: 'a' }, { id: 'flow', unit: 'b' }] }],
    };
    const rows = deviceRows(config, 0, catalog);
    expect(rows.map(r => r.key)).toEqual([
      'own:0',
      'lib:pump-v2:bearingTemperature',
      'lib:pump-v2:pumpFault',
      'lib:pump-v2:startPump',
      'own:1',
    ]);
    expect(rows[4]).toMatchObject({ overrides: true, library: 'pump-v2' });
  });
});

describe('libraryRows', () => {
  it('lists a library own points with their paths in the library', () => {
    const rows = libraryRows(PUMP_V2);
    expect(rows.map(r => [r.key, r.path, r.index, r.inherited, r.library])).toEqual([
      ['own:0', '/point/0', 0, false, undefined],
      ['own:1', '/point/1', 1, false, undefined],
      ['own:2', '/point/2', 2, false, undefined],
      ['own:3', '/point/3', 3, false, undefined],
    ]);
    expect(rows.map(r => r.kinds)).toEqual([['measurement'], ['measurement'], ['alarm'], ['method']]);
  });
});

describe('filters and search', () => {
  const rows = deviceRows(FILE, 0, catalog);

  it('counts the points of each kind and those sent as nothing', () => {
    expect(kindCounts(rows)).toEqual({ measurement: 4, alarm: 2, event: 0, parameter: 0, method: 1, none: 1 });
    expect(FILTER_ORDER).toEqual([...KIND_ORDER, 'none']);
  });

  it('offers Alarm 3 for 24 points of which 3 declare an alarm', () => {
    // The spec's "Filter by kind" and "Methods are points".
    const point = (i: number): Config => ({
      id: `p${i}`,
      datatype: 'float64',
      address: { node_id: `ns=2;s=P${i}` },
      ...(i % 8 === 0 ? { meta: { alarm: { when: { above: 1 } } } } : {}),
    });
    const many = {
      connector: { protocol: 'opcua' },
      device: [{ name: 'Pump01', point: [...Array.from({ length: 23 }, (_, i) => point(i)), { id: 'startPump', access: 'call_method' }] }],
    };
    const all = deviceRows(many, 0, undefined);
    expect(all).toHaveLength(24);
    expect(kindCounts(all).alarm).toBe(3);
    expect(filterRows(all, 'alarm', '').map(r => r.id)).toEqual(['p0', 'p8', 'p16']);
    expect(filterRows(all, 'method', '').map(r => r.id)).toEqual(['startPump']);
  });

  it('filters by kind, by Not sent and by search together', () => {
    expect(filterRows(rows, undefined, '')).toHaveLength(7);
    expect(filterRows(rows, 'alarm', '').map(r => r.id)).toEqual(['bearingTemperature', 'pumpFault']);
    expect(filterRows(rows, 'none', '').map(r => r.id)).toEqual(['mode']);
    expect(filterRows(rows, 'measurement', 'TEMP').map(r => r.id)).toEqual(['bearingTemperature', 'ambient']);
  });

  it('searches id, name and address, case-insensitively', () => {
    const [flow, bearing] = rows;
    expect(matchesSearch(flow, 'FLOW')).toBe(true);
    expect(matchesSearch(rows[5], 'ambient TEMP')).toBe(true);
    expect(matchesSearch(bearing, '')).toBe(true);
    expect(matchesSearch(flow, 'vibration')).toBe(false);
    // The spec's "Search by address".
    expect(filterRows(rows, undefined, 'ns=2;s=Bearing').map(r => r.id)).toEqual(['bearingTemperature']);
  });
});

describe('the search and the grid', () => {
  // As the grid's client-side search matches a path's value (SDK 1025.12, createRegexSearch).
  const gridShows = (row: PointRow, term: string) => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(searchText(row));

  it.each(['', 'flow', 'FLOW', 'ns=2;s=Bearing', 'ambient temp', ' ', 'flow ', 'ns=2', '(', 'own', 'nothing'])('agree on %j', term => {
    const rows = deviceRows(FILE, 0, catalog);
    expect(rows.length).toBeGreaterThan(3);
    expect(filterRows(rows, undefined, term).map(r => r.key)).toEqual(rows.filter(r => gridShows(r, term)).map(r => r.key));
  });
});

describe('removalText', () => {
  const row = (id: string, inherited = false) => ({ id, inherited }) as PointRow;

  it('names the points', () => {
    expect(removalText([row('lastCommand')], 'Pump01')).toBe('lastCommand leaves Pump01.');
    expect(removalText([row('bearingTemperature'), row('flow')], 'Pump01')).toBe('bearingTemperature and flow leave Pump01.');
  });

  it('counts the points beyond the first eight', () => {
    expect(removalText([...'abcdefghijk'].map(id => row(id)), 'Pump01')).toBe('a, b, c, d, e, f, g, h and 3 more leave Pump01.');
    expect(removalText([...'abcdefgh'].map(id => row(id)), 'Pump01')).toBe('a, b, c, d, e, f, g and h leave Pump01.');
  });

  it('says that inherited points stay', () => {
    expect(removalText([row('flow'), row('U_L1', true)], 'meter07')).toBe('flow leaves meter07. U_L1 stays, from a library.');
  });
});

describe('edits', () => {
  it('deletes several points as one edit, and a device without points loses its point key', () => {
    // The spec's "Delete two points".
    const text = `[connector]
protocol = "opcua"

[[device]]
name = "Pump01"
protocol_address = { endpoint = "opc.tcp://192.168.0.20:4840/" }

  # Sensors of the pump.
  [[device.point]]
  id       = "bearingTemperature"
  datatype = "float64"
  address  = { node_id = "ns=2;s=Pump01.BearingTemperature" }

  [[device.point]]
  id       = "speed"
  datatype = "float64"
  address  = { node_id = "ns=2;s=Pump01.Speed" }

  [[device.point]]
  id       = "flow"
  datatype = "float64"
  address  = { node_id = "ns=2;s=Pump01.Flow" }
`;
    const config = parseToml(text);
    const next = withoutPoints(config, 0, [0, 2]);
    expect(next['device'][0]['point'].map((p: Config) => p['id'])).toEqual(['speed']);
    expect(config['device'][0]['point']).toHaveLength(3);
    const written = writeKeepingLayout(text, next);
    expect(written).toBeDefined();
    expect(written).not.toContain('bearingTemperature');
    expect(written).not.toContain('"flow"');
    expect(written).toContain('id       = "speed"');
    const empty = withoutPoints(config, 0, [0, 1, 2]);
    expect('point' in empty['device'][0]).toBe(false);
    expect(Object.keys(empty['device'][0])).toEqual(['name', 'protocol_address']);
    expect(withoutPoints(config, 0, [7])).toBe(config);
    expect(withoutPoints(config, 3, [0])).toBe(config);
  });

  it('adds the points of a list after the own ones as one edit that keeps the file', () => {
    const text = `[connector]
protocol = "modbus"

[[device]]
name = "Press1" # hall 3
protocol_address = { transport = "tcp", host = "10.0.0.5", unit_id = 1 }

  [[device.point]]
  id       = "speed"
  datatype = "uint16"
  address  = { table = "holding", address = 3, count = 1 }
`;
    const config = parseToml(text);
    const added = [
      { id: 'flow', datatype: 'uint16', address: { table: 'holding', address: 4, count: 1 } },
      { id: 'level', datatype: 'uint16', address: { table: 'holding', address: 5, count: 1 } },
    ];
    const next = withNewPoints(config, 0, added);
    expect(next['device'][0]['point'].map((p: Config) => p['id'])).toEqual(['speed', 'flow', 'level']);
    expect(config['device'][0]['point']).toHaveLength(1);
    expect(writeKeepingLayout(text, next)).toContain('# hall 3');
    // A device without points gets its first ones; no points and no device d change nothing.
    expect(withNewPoints({ device: [{ name: 'Press2' }] }, 0, added)['device'][0]['point']).toEqual(added);
    expect(withNewPoints(config, 0, [])).toBe(config);
    expect(withNewPoints(config, 4, added)).toBe(config);
  });

  it('adds points to a library', () => {
    const next = withNewLibraryPoints(EXTRAS, [{ id: 'noise' }]);
    expect(next['point'].map((p: Config) => p['id'])).toEqual(['flow', 'vibration', 'noise']);
    expect(next['library']).toEqual(EXTRAS['library']);
  });

  it('references another library last, and each library once', () => {
    expect(libraryRefs(FILE, 0)).toEqual(['pump-v2', 'site-extras']);
    expect(libraryRefs(FILE, 5)).toEqual([]);
    expect(libraryRefs(withLibraryRef(FILE, 0, 'acme'), 0)).toEqual(['pump-v2', 'site-extras', 'acme']);
    expect(withLibraryRef(FILE, 0, 'pump-v2')).toBe(FILE);
    expect(libraryRefs(withLibraryRef({ device: [{ name: 'Pump02' }] }, 0, 'pump-v2'), 0)).toEqual(['pump-v2']);
  });

  it('says what another library changes at the points the device has', () => {
    const clashes = libraryClashes(deviceRows(FILE, 0, catalog));
    expect(clashes.get('flow')).toBe('Changes the point of pump-v2');
    expect(clashes.get('bearingTemperature')).toBe("Overridden by the device's own");
    expect(clashes.get('ambient')).toBe("Overridden by the device's own");
    expect(clashes.has('pressure')).toBe(false);
  });

  it('brings the library point back when the point overriding it is deleted', () => {
    const rows = deviceRows(withoutPoints(FILE, 0, [0]), 0, catalog);
    expect(rows[1]).toMatchObject({ key: 'lib:pump-v2:bearingTemperature', inherited: true });
    expect(rows[1].point['unit']).toBe('°C');
  });

  it('deletes library points as one edit', () => {
    const next = withoutLibraryPoints(PUMP_V2, [0, 3]);
    expect(next['point'].map((p: Config) => p['id'])).toEqual(['bearingTemperature', 'pumpFault']);
    expect(next['library']).toBe(PUMP_V2['library']);
    expect('point' in withoutLibraryPoints(PUMP_V2, [0, 1, 2, 3])).toBe(false);
  });

  it('overrides an inherited point with a point of its id at the end of the device', () => {
    const { config, index } = overridePoint(FILE, 0, 'flow');
    expect(index).toBe(3);
    expect(config['device'][0]['point'][3]).toEqual({ id: 'flow' });
    expect(FILE['device'][0]['point']).toHaveLength(3);
    const [flow] = deviceRows(config, 0, catalog);
    expect(flow).toMatchObject({ key: 'own:3', overrides: true, library: 'pump-v2', path: '/device/0/point/3', kinds: ['measurement'] });
    expect(flow.point).toEqual(deviceRows(FILE, 0, catalog)[0].point);
    // The device already has a point of that id, or has no device d: nothing to add.
    expect(overridePoint(config, 0, 'flow')).toEqual({ config, index: 3 });
    expect(overridePoint(FILE, 0, 'bearingTemperature')).toEqual({ config: FILE, index: 0 });
    expect(overridePoint(FILE, 5, 'flow')).toEqual({ config: FILE, index: -1 });
  });
});

describe('namespaceTable', () => {
  it("gives a device's or a library's table, and undefined without one", () => {
    const config = parseToml(
      'protocol = "opcua"\n[[device]]\nname = "a"\nprotocol_address = { endpoint = "opc.tcp://a:4840/", namespaces = ["urn:x", "urn:y"] }\n[[device]]\nname = "b"\n'
    ) as Config;
    expect(namespaceTable(config, 0)).toEqual(['urn:x', 'urn:y']);
    expect(namespaceTable(config, 1)).toBeUndefined();
    expect(namespaceTable(parseToml('[library]\nnamespaces = ["urn:z"]\n') as Config, undefined)).toEqual(['urn:z']);
    expect(namespaceTable(parseToml('[library]\n') as Config, undefined)).toBeUndefined();
  });
});
