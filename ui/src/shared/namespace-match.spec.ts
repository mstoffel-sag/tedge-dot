import type { NamespaceMetadata } from './namespace-file';
import { parseToml } from '../generated/config-builder';
import { devicesUsing, endpointsOf, sameEndpoint, scanChoices, scanInstalled, serverTypeKey, serverTypeOf, withBrowsedNode } from './namespace-match';

const meta = (endpoint: string, scannedAt: string, extra: Partial<NamespaceMetadata> = {}) =>
  ({ formatVersion: 1, protocol: 'opcua', endpoint, scannedAt, namespaces: [], tool: 'tedge-dot-opcua-scan', nodes: 1, points: 1, truncated: false, scope: { root: 'i=85', include: [], exclude: [], types: [] }, ...extra }) as NamespaceMetadata;

describe('sameEndpoint', () => {
  it('ignores the case of the scheme and host and a trailing slash', () => {
    expect(sameEndpoint('opc.tcp://Pump01:4840/', 'OPC.TCP://pump01:4840')).toBe(true);
    expect(sameEndpoint('opc.tcp://pump01:4840/Path', 'opc.tcp://pump01:4840/path')).toBe(false);
    expect(sameEndpoint('opc.tcp://pump01:4840', undefined)).toBe(false);
  });
});

describe('scanChoices', () => {
  const stored = [
    { id: '1', meta: meta('opc.tcp://10.0.4.21:4840', '2026-12-01T09:00:00Z', { device: 'Pump01' }) },
    { id: '2', meta: meta('opc.tcp://10.0.4.30:4840', '2026-12-10T09:00:00Z', { device: 'Mixer' }) },
    { id: '3', meta: meta('opc.tcp://10.0.4.21:4840', '2026-12-12T09:00:00Z', { device: 'Pump01' }) },
    { id: '4', meta: meta('udp://10.0.4.40:161', '2026-12-13T09:00:00Z', { protocol: 'snmp' }) },
  ];

  it('lists the scans of the endpoint first, newest first, then the others', () => {
    expect(scanChoices(stored, 'opcua', ['opc.tcp://10.0.4.21:4840']).map(c => [c.id, c.matches])).toEqual([
      ['3', true],
      ['1', true],
      ['2', false],
    ]);
  });

  it('says when no scan is of the endpoint', () => {
    const choices = scanChoices(stored, 'opcua', ['opc.tcp://10.0.4.22:4840']);
    expect(choices.some(c => c.matches)).toBe(false);
    expect(choices.map(c => c.id)).toEqual(['3', '2', '1']);
  });

  it('compares times and not text, and puts a scan without a readable time last', () => {
    const at = (id: string, scannedAt: string) => ({ id, meta: meta('opc.tcp://a:4840', scannedAt) });
    const mixed = [
      at('unreadable', 'yesterday'),
      at('11:00+01:00', '2026-12-12T11:00:00+01:00'),
      at('10:30Z', '2026-12-12T10:30:00Z'),
      at('10:30:00.5Z', '2026-12-12T10:30:00.500Z'),
      { id: 'none' },
    ];
    expect(scanChoices(mixed, 'opcua', []).map(c => c.id)).toEqual(['10:30:00.5Z', '10:30Z', '11:00+01:00', 'unreadable', 'none']);
  });

  it('names a scan by its device', () => {
    expect(scanChoices(stored, 'opcua', [])[1]).toMatchObject({ name: 'Mixer', endpoint: 'opc.tcp://10.0.4.30:4840', matches: false });
  });

  it('takes the first of several endpoints that has a scan, also when another has a newer one', () => {
    const library = ['opc.tcp://10.0.4.99:4840', 'opc.tcp://10.0.4.30:4840', 'opc.tcp://10.0.4.21:4840'];
    expect(scanChoices(stored, 'opcua', library).map(c => c.id)).toEqual(['2', '3', '1']);
  });

  it('opens the newest of all without an endpoint', () => {
    expect(scanChoices(stored, 'opcua', []).map(c => [c.id, c.matches])).toEqual([
      ['3', false],
      ['2', false],
      ['1', false],
    ]);
  });

  it("doesn't match the same address behind another gateway, and matches an uploaded file", () => {
    const endpoint = 'opc.tcp://192.168.0.10:4840';
    const files = [
      { id: 'other', meta: meta(endpoint, '2026-12-14T09:00:00Z', { gatewayId: '77' }) },
      { id: 'own', meta: meta(endpoint, '2026-12-02T09:00:00Z', { gatewayId: '42' }) },
      { id: 'uploaded', meta: meta(endpoint, '2026-12-03T09:00:00Z') },
    ];
    expect(scanChoices(files, 'opcua', [endpoint], '42').map(c => [c.id, c.matches])).toEqual([
      ['uploaded', true],
      ['own', true],
      ['other', false],
    ]);
    // Under Management there is no gateway to tell them apart.
    expect(scanChoices(files, 'opcua', [endpoint])[0]).toMatchObject({ id: 'other', matches: true });
  });
});

describe('devicesUsing', () => {
  const file = (protocol: string, devices: string) => parseToml(`[connector]\nprotocol = "${protocol}"\n${devices}`);
  const device = (name: string, host: string, libraries: string) =>
    `[[device]]\nname = "${name}"\nprotocol_address = { endpoint = "opc.tcp://${host}:4840" }\npoints_from = [${libraries}]\n`;

  it('lists the devices that use the library in order, and each of their servers once', () => {
    const configs = [
      file('opcua', device('Mixer', 'mixer', '"mixer"') + device('Pump01', 'pump01', '"base", "pump"')),
      file('modbus', device('Meter', 'meter', '"pump"')),
      file('opcua', device('Pump02', 'pump02', '"pump"') + device('Pump01b', 'pump01', '"pump"')),
    ];
    const users = devicesUsing(configs, 'opcua', 'pump');
    expect(users.map(u => u.name)).toEqual(['Pump01', 'Pump02', 'Pump01b']);
    expect(endpointsOf(users)).toEqual(['opc.tcp://pump01:4840', 'opc.tcp://pump02:4840']);
    expect(devicesUsing(configs, 'opcua', 'valve')).toEqual([]);
  });

  it('skips paths and files without devices, and has no server for a device without one', () => {
    const configs = [{}, file('opcua', ''), file('opcua', '[[device]]\nname = "a"\npoints_from = ["pump"]\n' + device('b', 'b', '"points/pump.toml"'))];
    expect(devicesUsing(configs, 'opcua', 'pump')).toEqual([{ name: 'a' }]);
    expect(endpointsOf(devicesUsing(configs, 'opcua', 'pump'))).toEqual([]);
  });

  it('says which devices the gateway has, so a scan is offered only for those', () => {
    const configs = [file('opcua', device('Pump01', 'pump01', '"pump"') + device('Pump02', 'pump02', '"pump"'))];
    const users = devicesUsing(configs, 'opcua', 'pump', new Set(['Pump01']));
    expect(users.map(u => [u.name, u.installed])).toEqual([
      ['Pump01', true],
      ['Pump02', false],
    ]);
    expect(scanInstalled([users[1]])).toBe(false);
    expect(scanInstalled([users[0]])).toBe(true);
    expect(scanInstalled(users)).toBe(true);
    expect(scanInstalled(devicesUsing(configs, 'opcua', 'pump').slice(1))).toBe(true);
    expect(scanInstalled([])).toBe(true);
  });
});

describe('withBrowsedNode', () => {
  const picked = { id: 'Flow', datatype: 'float64', unit: 'l/s', address: { node_id: 'ns=2;s=Pump01.Flow' } };

  it('sets the address and data type, and the unit only when the point has none', () => {
    const config = { device: [{ point: [{ id: 'flow', unit: 'm³/h' }] }] };
    const next = withBrowsedNode(config, '/device/0/point/0', '/device/0/protocol_address/namespaces', picked, ['http://opcfoundation.org/UA/', 'urn:pump']);
    expect(next['device'][0]['point'][0]).toEqual({ id: 'flow', unit: 'm³/h', datatype: 'float64', address: { node_id: 'ns=2;s=Pump01.Flow' } });
  });

  it('writes the address in the numbering of the namespace table, appending a namespace it lacks', () => {
    const config = { device: [{ protocol_address: { namespaces: ['http://opcfoundation.org/UA/', 'urn:other'] }, point: [{ id: 'flow' }] }] };
    const scan = ['http://opcfoundation.org/UA/', 'urn:other-server', 'urn:pump', 'urn:other'];
    const next = withBrowsedNode(config, '/device/0/point/0', '/device/0/protocol_address/namespaces', picked, scan);
    expect(next['device'][0]['protocol_address']['namespaces']).toEqual(['http://opcfoundation.org/UA/', 'urn:other', 'urn:pump']);
    expect(next['device'][0]['point'][0]['address']).toEqual({ node_id: 'ns=2;s=Pump01.Flow' });
    const other = withBrowsedNode(config, '/device/0/point/0', '/device/0/protocol_address/namespaces', { address: { node_id: 'ns=3;i=7' } }, scan);
    expect(other['device'][0]['point'][0]['address']).toEqual({ node_id: 'ns=1;i=7' });
    expect(other['device'][0]['protocol_address']['namespaces']).toHaveLength(2);
  });

  it("takes the former node's unit along with it, and leaves another unit", () => {
    const at = '/device/0/point/0';
    const table = '/device/0/protocol_address/namespaces';
    const temperature = { id: 'Temperature', datatype: 'float64', unit: '°C', address: { node_id: 'ns=2;s=Line1.Temperature' } };
    const count = { id: 'Count', datatype: 'int32', address: { node_id: 'ns=2;s=Line1.Count' } };
    const pointOf = (config: any) => config['device'][0]['point'][0];
    const first = withBrowsedNode({ device: [{ point: [{ id: 'p' }] }] }, at, table, temperature, undefined);
    expect(pointOf(first)['unit']).toBe('°C');
    expect(pointOf(withBrowsedNode(first, at, table, count, undefined, temperature))).toEqual({ id: 'p', datatype: 'int32', address: count.address });
    expect(pointOf(withBrowsedNode(first, at, table, picked, undefined, temperature))['unit']).toBe('l/s');
    // A unit the user set, or one whose node is not known, stays.
    const own = { device: [{ point: [{ id: 'p', unit: 'K', address: temperature.address }] }] };
    expect(pointOf(withBrowsedNode(own, at, table, count, undefined, temperature))['unit']).toBe('K');
    expect(pointOf(withBrowsedNode(first, at, table, count, undefined))['unit']).toBe('°C');
  });

  it('leaves the input unchanged', () => {
    const config = Object.freeze({ device: Object.freeze([Object.freeze({ point: Object.freeze([Object.freeze({ id: 'flow' })]) })]) });
    expect(() => withBrowsedNode(config, '/device/0/point/0', '/device/0/protocol_address/namespaces', picked, undefined)).not.toThrow();
  });
});

describe('the data type the server reports', () => {
  it("is the node's, and for a field of a structure the field's", () => {
    expect(serverTypeOf({ datatype: 'Double' }, { address: { node_id: 'ns=2;s=Flow' } })).toBe('Double');
    expect(serverTypeOf({ datatype: 'nsu=urn:acme:line;i=8' }, { datatype: 'float32', address: { node_id: 'ns=2;s=Motor', field: 'Current' } })).toBe('float32');
    expect(serverTypeOf(undefined, { address: { node_id: 'ns=2;s=Flow' } })).toBeUndefined();
  });

  it('is left out when it has no name', () => {
    for (const datatype of ['nsu=urn:acme:line;i=8', 'ns=2;s=Mode', 'i=3002']) {
      expect(serverTypeOf({ datatype }, { address: { node_id: 'ns=2;s=Mode' } })).toBeUndefined();
    }
  });

  it('belongs to the node on its server, not to the row', () => {
    const table = ['http://opcfoundation.org/UA/', 'urn:pump'];
    const flow = { id: 'flow', address: { node_id: 'ns=1;s=Flow' } };
    const key = serverTypeKey('opc.tcp://pump01:4840', flow, table);
    expect(serverTypeKey('opc.tcp://pump01:4840', { ...flow, id: 'renamed' }, table)).toBe(key);
    expect(serverTypeKey('opc.tcp://pump01:4840', { ...flow, address: { node_id: 'ns=1;s=Level' } }, table)).not.toBe(key);
    expect(serverTypeKey('opc.tcp://pump02:4840', flow, table)).not.toBe(key);
    // The same node in another numbering.
    expect(serverTypeKey('opc.tcp://pump01:4840', { address: { node_id: 'ns=2;s=Flow' } }, ['', 'urn:other', 'urn:pump'])).toBe(key);
    expect(serverTypeKey(undefined, flow, table)).toBeDefined();
    expect(serverTypeKey('opc.tcp://pump01:4840', { id: 'flow' }, table)).toBeUndefined();
  });
});
