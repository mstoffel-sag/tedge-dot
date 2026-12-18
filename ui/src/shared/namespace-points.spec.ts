import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type Config, emitToml, parseToml } from '../generated/config-builder';
import { type NamespaceFile, type NamespaceIndex, type NamespaceNode, checkNamespaceFile, indexNamespace, subtree } from './namespace-file';
import {
  SERVER_OBJECT,
  type CheckState,
  type ReadKeys,
  type Selection,
  addressKey,
  applyChange,
  checkStates,
  checkedIds,
  clashingIds,
  inServerObject,
  keptIn,
  rekeyed,
  newLibraryText,
  pointKey,
  pointKeysOf,
  pointKeysTaken,
  proposedPoint,
  toggleNode,
  translateNodeId,
} from './namespace-points';
import { withScannedPoints } from './points-model';
import { emitLibraryToml } from './toml-write';
import { validateConnectorFile, validateLibraryFile } from './validation';

/** A node's checkbox, worked out on its own: what `checkStates` must give for every node at once. */
function checkState(index: NamespaceIndex, selection: Selection, nodeId: string, read: ReadKeys = new Set<string>()): CheckState {
  const under = subtree(index, nodeId).flatMap(id => pointKeysOf(index, id));
  if (!under.some(k => selection.has(k) || read.has(k))) {
    return 'none';
  }
  const taken = pointKeysTaken(index, nodeId);
  return taken.length && taken.every(k => selection.has(k) || read.has(k)) ? 'all' : 'some';
}

/** The ticked points with what the user changed, in tree order. */
function checkedPoints(index: NamespaceIndex, selection: Selection): { key: string; point: Config }[] {
  return checkedIds(index, selection).map(({ key }) => ({ key, point: applyChange(proposedPoint(index, key)!, selection.get(key)) }));
}

const VECTORS = join(__dirname, '../../../doc/contract/test-vectors/namespace-file/valid');
const vector = (name: string): NamespaceFile => JSON.parse(readFileSync(join(VECTORS, name), 'utf8'));

/** Line1 with Temperature (one point), Motor (a structure, two points) and Reset (a method). */
function lineFile(): NamespaceFile {
  const minimal = vector('minimal.json');
  const motor = vector('structure.json').nodes[2];
  const reset = vector('method.json').nodes[2];
  return checkNamespaceFile({ ...minimal, nodes: [...minimal.nodes, motor, reset] });
}

const L = 'nsu=urn:acme:line;s=Line1';
const TEMP = pointKey(`${L}.Temperature`, 0);
const CURRENT = pointKey(`${L}.Motor`, 0);
const VOLTAGE = pointKey(`${L}.Motor`, 1);
const RESET = pointKey(`${L}.Reset`, 0);

describe('selecting points', () => {
  const index = indexNamespace(lineFile());

  it('checks and unchecks a subtree: its variables, not its methods', () => {
    let selection = toggleNode(index, new Map(), L);
    expect([...selection.keys()].sort()).toEqual([CURRENT, TEMP, VOLTAGE].sort());
    expect(checkState(index, selection, 'i=85')).toBe('all');
    selection = toggleNode(index, selection, `${L}.Motor`);
    expect(checkState(index, selection, L)).toBe('some');
    expect(checkState(index, selection, `${L}.Motor`)).toBe('none');
    selection = toggleNode(index, toggleNode(index, selection, L), L);
    expect(selection.size).toBe(0);
  });

  it('takes a method only when it is ticked itself', () => {
    let selection = toggleNode(index, new Map(), `${L}.Reset`);
    expect([...selection.keys()]).toEqual([RESET]);
    expect(checkState(index, selection, L)).toBe('some');
    selection = toggleNode(index, selection, L);
    expect([...selection.keys()].sort()).toEqual([CURRENT, RESET, TEMP, VOLTAGE].sort());
    expect(checkState(index, selection, L)).toBe('all');
    // Unticking the object drops its variables and leaves the method the user picked.
    expect([...toggleNode(index, selection, L).keys()]).toEqual([RESET]);
  });

  it('takes the methods of an object that has nothing else', () => {
    const file = lineFile();
    const reset = file.nodes.find(n => n.display_name === 'Reset')!;
    const ix = indexNamespace(
      checkNamespaceFile({
        ...file,
        nodes: [
          ...file.nodes,
          { id: 'nsu=urn:acme:line;s=Service', parent: 'i=85', browse_name: 'Service', display_name: 'Service', node_class: 'Object' },
          { ...reset, id: 'nsu=urn:acme:line;s=Service.Reset', parent: 'nsu=urn:acme:line;s=Service', points: [{ ...reset.points![0], id: 'service_reset' }] },
        ],
      })
    );
    expect([...toggleNode(ix, new Map(), 'nsu=urn:acme:line;s=Service').keys()]).toEqual([pointKey('nsu=urn:acme:line;s=Service.Reset', 0)]);
  });

  it('changes only the ID of a point', () => {
    const selection = new Map([[TEMP, { id: 'oil_temperature' }], [RESET, {}]]);
    const points = checkedPoints(index, selection);
    expect(points.find(p => p.key === TEMP)!.point).toEqual({ ...proposedPoint(index, TEMP), id: 'oil_temperature' });
    expect(points.find(p => p.key === RESET)!.point).toEqual(proposedPoint(index, RESET));
  });

  it('writes a new library of the given protocol', () => {
    expect(parseToml(newLibraryText([], ['http://opcfoundation.org/UA/'], { protocol: 'canopen' }))['library']['protocol']).toBe('canopen');
    expect(parseToml(newLibraryText([], ['http://opcfoundation.org/UA/']))['library']['protocol']).toBe('opcua');
  });

  it('writes proposed points in the usual key order', () => {
    const selection = toggleNode(index, new Map(), `${L}.Temperature`);
    expect(Object.keys(checkedPoints(index, selection)[0].point)).toEqual(['id', 'name', 'datatype', 'access', 'unit', 'address']);
  });

  it('drops a description that only repeats the name', () => {
    const file = lineFile();
    const temp = file.nodes.find(n => n.display_name === 'Temperature')!;
    temp.points = [{ ...temp.points![0], description: 'Temperature' }];
    const ix = indexNamespace(file);
    expect(checkedPoints(ix, toggleNode(ix, new Map(), temp.id))[0].point['description']).toBeUndefined();
    temp.points = [{ ...temp.points![0], description: 'Line temperature at the outlet' }];
    const ix2 = indexNamespace(file);
    expect(checkedPoints(ix2, toggleNode(ix2, new Map(), temp.id))[0].point['description']).toBe('Line temperature at the outlet');
  });

  it('finds clashing ids', () => {
    const selection = new Map([[CURRENT, { id: 'motor' }], [VOLTAGE, { id: 'motor' }], [TEMP, {}]]);
    expect([...clashingIds(checkedPoints(index, selection).map(p => p.point))]).toEqual(['motor']);
  });

  it('lists the ticked points in tree order with the IDs the file proposes', () => {
    const selection = new Map([[pointKey(`${L}.Motor`, 1), {}], [TEMP, { id: 'outlet' }], [pointKey(`${L}.Motor`, 0), {}]]);
    expect(checkedIds(index, selection)).toEqual(checkedPoints(index, new Map([...selection].map(([k]) => [k, {}]))).map(p => ({ key: p.key, id: p.point['id'] })));
    expect(checkedIds(index, new Map())).toEqual([]);
  });

  it('keeps the ticks and IDs of points a new scan still has', () => {
    const file = lineFile();
    const again = indexNamespace(checkNamespaceFile({ ...file, nodes: file.nodes.filter(n => n.display_name !== 'Temperature') }));
    const selection = new Map([[TEMP, {}], [CURRENT, { id: 'motor_current' }]]);
    const moved = keptIn(index, again, selection.keys());
    expect([...moved]).toEqual([[CURRENT, CURRENT]]);
    expect([...rekeyed(selection, moved)]).toEqual([[CURRENT, { id: 'motor_current' }]]);
  });

  it("follows a structure's field to its new place, and drops one that went", () => {
    // Motor was [Current, Voltage]; the new scan has only Voltage, now first.
    const file = lineFile();
    const nodes = file.nodes.map(n => (n.display_name === 'Motor' ? { ...n, points: n.points!.slice(1) } : n));
    const again = indexNamespace(checkNamespaceFile({ ...file, nodes }));
    const moved = keptIn(index, again, [CURRENT, VOLTAGE]);
    expect([...moved]).toEqual([[VOLTAGE, CURRENT]]);
    const ids = new Map([[CURRENT, 'motor_current'], [VOLTAGE, 'motor_voltage']]);
    expect([...rekeyed(ids, moved)]).toEqual([[CURRENT, 'motor_voltage']]);
    expect(proposedPoint(again, CURRENT)?.['address']).toEqual(proposedPoint(index, VOLTAGE)?.['address']);
  });
});

describe('nodes the device reads already', () => {
  const index = indexNamespace(lineFile());
  const read = new Set([TEMP, CURRENT]);

  it('count as ticked and are not taken again', () => {
    expect(checkState(index, new Map(), `${L}.Temperature`, read)).toBe('all');
    expect(checkState(index, new Map(), L, read)).toBe('some');
    expect([...toggleNode(index, new Map(), L, read).keys()]).toEqual([VOLTAGE]);
    // With the rest ticked, the folder is all ticked, and a click unticks only what the user ticked.
    const all = toggleNode(index, new Map(), L, read);
    expect(checkState(index, all, L, read)).toBe('all');
    expect(toggleNode(index, all, L, read).size).toBe(0);
  });

  it('leave a node with nothing else to take', () => {
    expect(toggleNode(index, new Map(), `${L}.Temperature`, read).size).toBe(0);
    expect(checkStates(index, new Map(), read).get(`${L}.Temperature`)).toEqual({ state: 'all', taken: 1, read: 1 });
    expect(checkStates(index, new Map(), read).get(`${L}.Motor`)).toEqual({ state: 'some', taken: 2, read: 1 });
  });
});

/** Objects with Plc (a folder of the machine named Server, too) and OPC UA's Server object with its diagnostics. */
function serverFile(): NamespaceFile {
  const file = lineFile();
  const variable = (id: string, parent: string, name: string): NamespaceNode => ({
    id,
    parent,
    browse_name: name,
    display_name: name,
    node_class: 'Variable',
    datatype: 'UInt32',
    points: [{ id: name.toLowerCase(), datatype: 'uint32', access: 'read', address: { node_id: id.replace('nsu=urn:acme:line;', 'ns=2;') } }],
  });
  return checkNamespaceFile({
    ...file,
    nodes: [
      ...file.nodes,
      { id: SERVER_OBJECT, parent: 'i=85', browse_name: 'Server', display_name: 'Server', node_class: 'Object' },
      { ...variable('i=2256', SERVER_OBJECT, 'ServerStatus'), points: [{ id: 'server_status', datatype: 'uint32', access: 'read', address: { node_id: 'i=2256' } }] },
      { id: 'nsu=urn:acme:line;s=Plc.Server', parent: L, browse_name: 'Server', display_name: 'Server', node_class: 'Object' },
      variable('nsu=urn:acme:line;s=Plc.Server.Uptime', 'nsu=urn:acme:line;s=Plc.Server', 'Uptime'),
    ],
  });
}

describe("the server's diagnostics", () => {
  const index = indexNamespace(serverFile());
  const STATUS = pointKey('i=2256', 0);
  const UPTIME = pointKey('nsu=urn:acme:line;s=Plc.Server.Uptime', 0);

  it('are left out by a tick above them, and a folder named Server is not', () => {
    const taken = pointKeysTaken(index, 'i=85');
    expect(taken).toContain(UPTIME);
    expect(taken).not.toContain(STATUS);
    const selection = toggleNode(index, new Map(), 'i=85');
    expect(checkState(index, selection, 'i=85')).toBe('all');
    expect(checkState(index, selection, SERVER_OBJECT)).toBe('none');
  });

  it('are those a walk below each node gives', () => {
    // Variables and methods take their own; others the variables below, without the Server
    // object's when above it, or else the methods.
    const keysOf = (id: string) => (index.byId.get(id)!.points ?? []).map((_, n) => pointKey(id, n));
    for (const id of index.order) {
      const node = index.byId.get(id)!;
      let expected: string[];
      if (node.node_class === 'Variable' || node.node_class === 'Method') {
        expected = keysOf(id);
      } else {
        const server = inServerObject(index, id) ? new Set<string>() : new Set(subtree(index, SERVER_OBJECT));
        const below = subtree(index, id).filter(b => !server.has(b));
        const values = below.filter(b => index.byId.get(b)!.node_class !== 'Method').flatMap(keysOf);
        expected = values.length ? values : below.flatMap(keysOf);
      }
      expect([id, pointKeysTaken(index, id)]).toEqual([id, expected]);
    }
  });

  it('are taken with a tick on the Server object or in it', () => {
    expect(pointKeysTaken(index, SERVER_OBJECT)).toEqual([STATUS]);
    const selection = toggleNode(index, new Map(), SERVER_OBJECT);
    expect([...selection.keys()]).toEqual([STATUS]);
    // Objects shows that something below it is ticked.
    expect(checkState(index, selection, 'i=85')).toBe('some');
  });
});

describe('checkbox states in one pass', () => {
  const index = indexNamespace(serverFile());
  const ids = index.order;

  it('are those of each node by itself', () => {
    const selections = [
      new Map(),
      toggleNode(index, new Map(), L),
      toggleNode(index, new Map(), `${L}.Reset`),
      toggleNode(index, new Map(), SERVER_OBJECT),
      toggleNode(index, toggleNode(index, new Map(), 'i=85'), `${L}.Motor`),
    ];
    const read = new Set([TEMP]);
    for (const selection of selections) {
      for (const reads of [new Set<string>(), read]) {
        const all = checkStates(index, selection, reads);
        for (const id of ids) {
          expect([id, all.get(id)!.state]).toEqual([id, checkState(index, selection, id, reads)]);
          expect([id, all.get(id)!.taken]).toEqual([id, pointKeysTaken(index, id).length]);
        }
      }
    }
  });

  it('take a large file in one pass', () => {
    const file = lineFile();
    const nodes: NamespaceNode[] = [...file.nodes];
    for (let f = 0; f < 200; f++) {
      const folder = `nsu=urn:acme:line;s=F${f}`;
      nodes.push({ id: folder, parent: 'i=85', browse_name: `F${f}`, display_name: `F${f}`, node_class: 'Object' });
      for (let v = 0; v < 1000; v++) {
        const id = `${folder}.V${v}`;
        nodes.push({ id, parent: folder, browse_name: `V${v}`, display_name: `V${v}`, node_class: 'Variable', points: [{ id: `f${f}_v${v}`, address: { node_id: `ns=2;s=F${f}.V${v}` } }] });
      }
    }
    const big = indexNamespace({ ...file, nodes });
    const selection = toggleNode(big, new Map(), 'i=85');
    const start = performance.now();
    const states = checkStates(big, selection);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(states.get('i=85')).toEqual({ state: 'all', taken: 200_003, read: 0 });
  });
});

describe('namespace numbering', () => {
  it('translates ids and appends namespaces the target lacks', () => {
    const to = ['http://opcfoundation.org/UA/', 'urn:other'];
    expect(translateNodeId('ns=2;s=X', ['http://opcfoundation.org/UA/', 'urn:a', 'urn:b'], to)).toBe('ns=2;s=X');
    expect(to).toEqual(['http://opcfoundation.org/UA/', 'urn:other', 'urn:b']);
    expect(translateNodeId('ns=1;s=Y', ['http://opcfoundation.org/UA/', 'urn:other'], to)).toBe('ns=1;s=Y');
    expect(translateNodeId('i=85', [], to)).toBe('i=85');
    expect(() => translateNodeId('ns=7;s=Z', ['http://opcfoundation.org/UA/'], to)).toThrow(/index 7/);
  });

  it('matches addresses across tables', () => {
    const a = addressKey({ address: { node_id: 'ns=2;s=X', field: 'F' } }, ['u', 'v', 'urn:x']);
    const b = addressKey({ address: { node_id: 'ns=5;s=X', field: 'F' } }, ['u', 'v', 'w', 'y', 'z', 'urn:x']);
    expect(a).toBe(b);
  });

  it('matches an address written as namespace and identifier', () => {
    const table = ['http://opcfoundation.org/UA/', 'urn:acme:plc'];
    expect(addressKey({ address: { namespace: 1, identifier: 'Flow' } }, table)).toBe(addressKey({ address: { node_id: 'ns=1;s=Flow' } }, table));
    expect(addressKey({ address: { namespace: 1, identifier: 42 } }, table)).toBe(addressKey({ address: { node_id: 'ns=1;i=42' } }, table));
    expect(addressKey({ address: { identifier: 2256 } }, table)).toBe(addressKey({ address: { node_id: 'i=2256' } }, table));
  });
});

describe('points added from a scan', () => {
  const index = indexNamespace(lineFile());
  const scanned = (keys: string[]) => checkedPoints(index, new Map(keys.map(k => [k, {}]))).map(p => p.point);

  it('make a valid new library', () => {
    const library = withScannedPoints(parseToml(newLibraryText([], index.file.namespaces, { type: 'acme-line' })), undefined, scanned([TEMP, CURRENT, VOLTAGE, RESET]), index.file.namespaces);
    const text = emitLibraryToml(library);
    expect(validateLibraryFile(text).fields).toEqual([]);
    expect(library['library']).toMatchObject({ protocol: 'opcua', type: 'acme-line', namespaces: index.file.namespaces });
    // In tree order: Line1's children by name.
    expect(library['point'].map((p: any) => p.id)).toEqual(['line1_motor_current', 'line1_motor_voltage', 'line1_reset', 'line1_temperature']);
  });

  const libraryText = `[library]
protocol = "opcua"
namespaces = ["http://opcfoundation.org/UA/", "urn:acme:line"]

[[point]]
id = "legacy"
datatype = "int32"
address = { node_id = "ns=1;s=Old" }
`;

  it("go after a library's points, in its numbering", () => {
    const library = withScannedPoints(parseToml(libraryText), undefined, scanned([CURRENT, VOLTAGE]), index.file.namespaces);
    expect(validateLibraryFile(emitLibraryToml(library)).fields).toEqual([]);
    // The scan numbers urn:acme:line 2, this library 1.
    expect(library['point'].map((p: any) => [p.id, p.address.node_id])).toEqual([
      ['legacy', 'ns=1;s=Old'],
      ['line1_motor_current', 'ns=1;s=Line1.Motor'],
      ['line1_motor_voltage', 'ns=1;s=Line1.Motor'],
    ]);
    expect(library['library']['namespaces']).toEqual(['http://opcfoundation.org/UA/', 'urn:acme:line']);
  });

  it('give a table the namespaces it lacks, at its end', () => {
    const config = parseToml(`[connector]
protocol = "opcua"

[[device]]
name = "plc-7"
protocol_address = { endpoint = "opc.tcp://plc-7:4840", namespaces = ["http://opcfoundation.org/UA/", "urn:acme:plc"] }

[[device.point]]
id = "speed"
datatype = "float64"
address = { node_id = "ns=1;s=Speed" }
`);
    const next = withScannedPoints(config, 0, scanned([TEMP]), index.file.namespaces);
    expect(next['device'][0]['protocol_address']['namespaces']).toEqual(['http://opcfoundation.org/UA/', 'urn:acme:plc', 'urn:acme:line']);
    expect(next['device'][0]['point'].map((p: any) => p.address.node_id)).toEqual(['ns=1;s=Speed', 'ns=2;s=Line1.Temperature']);
    expect(validateConnectorFile(emitToml(next)).fields).toEqual([]);
  });

  it("give a device without a table the scan's", () => {
    const config = parseToml(`[connector]
protocol = "opcua"

[[device]]
name = "plc-7"
protocol_address = { endpoint = "opc.tcp://plc-7:4840" }
`);
    const next = withScannedPoints(config, 0, scanned([TEMP]), index.file.namespaces);
    expect(next['device'][0]['protocol_address']['namespaces']).toEqual(index.file.namespaces);
    expect(next['device'][0]['point'].map((p: any) => p.address.node_id)).toEqual(['ns=2;s=Line1.Temperature']);
    expect(validateConnectorFile(emitToml(next)).fields).toEqual([]);
    expect(withScannedPoints(config, 0, [], index.file.namespaces)).toBe(config);
  });
});
