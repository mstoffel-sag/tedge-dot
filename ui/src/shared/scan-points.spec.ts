// Points from a namespace file next to those a device or library has: which nodes it reads
// already, and the IDs new points can't have.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseToml } from '../generated/config-builder';
import { LibraryCatalog } from './libraries';
import { type NamespaceFile, type NamespaceNode, checkNamespaceFile, indexNamespace } from './namespace-file';
import { applyChange, checkStates, checkedIds, pointKey, proposedPoint, scanTable, toggleNode, translatePoint } from './namespace-points';
import { withScannedPoints } from './points-model';
import { MovedPoint, TickedPoint, deviceIds, deviceReads, idProblems, libraryIds, libraryReads, listedRows, readNodes } from './scan-points';
import { suggestForPoint, withKind } from './suggest';

const VECTORS = join(__dirname, '../../../doc/contract/test-vectors/namespace-file/valid');
const vector = (name: string): NamespaceFile => JSON.parse(readFileSync(join(VECTORS, name), 'utf8'));
const UA = 'http://opcfoundation.org/UA/';

/** Line1 with Temperature (one point, ns=2 in the scan) and Motor (a structure, two points). */
function lineFile(): NamespaceFile {
  const minimal = vector('minimal.json');
  return checkNamespaceFile({ ...minimal, nodes: [...minimal.nodes, vector('structure.json').nodes[2]] });
}
const L = 'nsu=urn:acme:line;s=Line1';
const TEMP = pointKey(`${L}.Temperature`, 0);
const CURRENT = pointKey(`${L}.Motor`, 0);
const VOLTAGE = pointKey(`${L}.Motor`, 1);

/** pump-v2 numbers urn:acme:line 1, where the scan numbers it 2. */
const pumpV2 = {
  protocol: 'opcua',
  name: 'pump-v2',
  source: 'repository' as const,
  config: parseToml(`[library]
protocol = "opcua"
namespaces = ["${UA}", "urn:acme:line"]

[[point]]
id = "temperature"
datatype = "float64"
address = { node_id = "ns=1;s=Line1.Temperature" }
`),
};
const catalog = new LibraryCatalog([pumpV2]);

const connector = (device: string) =>
  parseToml(`[connector]
protocol = "opcua"

[[device]]
name = "Pump01"
${device}
`);

describe('nodes a device reads already', () => {
  const index = indexNamespace(lineFile());

  it('are found through its own table', () => {
    const config = connector(`protocol_address = { endpoint = "opc.tcp://plc-7:4840", namespaces = ["${UA}", "urn:acme:line"] }

[[device.point]]
id = "temp"
datatype = "float64"
address = { node_id = "ns=1;s=Line1.Temperature" }`);
    expect([...readNodes(index, deviceReads(config, 0, catalog))]).toEqual([[TEMP, 'On the device']]);
  });

  it("are found without a table, in the server's numbers", () => {
    const config = connector(`protocol_address = { endpoint = "opc.tcp://plc-7:4840" }

[[device.point]]
id = "temp"
datatype = "float64"
address = { node_id = "ns=2;s=Line1.Temperature" }`);
    expect([...readNodes(index, deviceReads(config, 0, catalog))]).toEqual([[TEMP, 'On the device']]);
  });

  it('are found through a library, in its own table', () => {
    const config = connector(`points_from = ["pump-v2"]
protocol_address = { endpoint = "opc.tcp://plc-7:4840" }`);
    expect([...readNodes(index, deviceReads(config, 0, catalog))]).toEqual([[TEMP, 'In pump-v2']]);
  });

  it("are found through a library without a table, in the device's", () => {
    // The scan numbers urn:acme:line 2; the device and so its table-less library number it 1.
    const bare = {
      protocol: 'opcua',
      name: 'pump-bare',
      source: 'repository' as const,
      config: parseToml(`[library]
protocol = "opcua"

[[point]]
id = "temperature"
datatype = "float64"
address = { node_id = "ns=1;s=Line1.Temperature" }
`),
    };
    const config = connector(`points_from = ["pump-bare"]
protocol_address = { endpoint = "opc.tcp://plc-7:4840", namespaces = ["${UA}", "urn:acme:line"] }`);
    expect([...readNodes(index, deviceReads(config, 0, new LibraryCatalog([bare])))]).toEqual([[TEMP, 'In pump-bare']]);
  });

  it('are found through an override, by its own address or else by the library', () => {
    const own = connector(`points_from = ["pump-v2"]
protocol_address = { endpoint = "opc.tcp://plc-7:4840" }

[[device.point]]
id = "temperature"
address = { node_id = "ns=2;s=Line1.Motor", field = "Current" }`);
    expect([...readNodes(index, deviceReads(own, 0, catalog))]).toEqual([[CURRENT, 'On the device']]);
    const unit = connector(`points_from = ["pump-v2"]
protocol_address = { endpoint = "opc.tcp://plc-7:4840" }

[[device.point]]
id = "temperature"
unit = "K"`);
    expect([...readNodes(index, deviceReads(unit, 0, catalog))]).toEqual([[TEMP, 'In pump-v2']]);
  });

  it('are found when written as namespace and identifier', () => {
    const config = connector(`protocol_address = { endpoint = "opc.tcp://plc-7:4840" }

[[device.point]]
id = "temp"
datatype = "float64"
address = { namespace = 2, identifier = "Line1.Temperature" }`);
    expect([...readNodes(index, deviceReads(config, 0, catalog))]).toEqual([[TEMP, 'On the device']]);
  });

  it('are found per field of a structure', () => {
    const config = connector(`protocol_address = { endpoint = "opc.tcp://plc-7:4840" }

[[device.point]]
id = "motor_voltage"
datatype = "float64"
address = { node_id = "ns=2;s=Line1.Motor", field = "Voltage" }`);
    const read = readNodes(index, deviceReads(config, 0, catalog));
    expect(read.has(VOLTAGE)).toBe(true);
    expect(read.has(CURRENT)).toBe(false);
  });

  it("are a library's own points in its form", () => {
    expect([...readNodes(index, libraryReads(pumpV2.config))]).toEqual([[TEMP, 'In this library']]);
  });
});

describe('IDs of new points', () => {
  const config = connector(`points_from = ["pump-v2"]
protocol_address = { endpoint = "opc.tcp://plc-7:4840" }

[[device.point]]
id = "speed"
datatype = "float64"
address = { node_id = "ns=2;s=Speed" }`);

  it('name what the device has, its own and from libraries', () => {
    expect([...deviceIds(config, 0, catalog)]).toEqual([
      ['temperature', 'pump-v2 has this ID'],
      ['speed', 'The device has this ID'],
    ]);
    expect([...libraryIds(pumpV2.config)]).toEqual([['temperature', 'The library has this ID']]);
  });

  it('are marked when empty, used twice or taken', () => {
    const points = [
      { key: 'a', id: 'speed' },
      { key: 'b', id: ' ' },
      { key: 'c', id: 'flow' },
      { key: 'd', id: 'flow' },
      { key: 'e', id: 'pressure' },
    ];
    expect([...idProblems(points, deviceIds(config, 0, catalog))]).toEqual([
      ['a', 'The device has this ID'],
      ['b', 'Enter an ID'],
      ['c', 'Used twice'],
      ['d', 'Used twice'],
    ]);
  });
});

describe('ticked points', () => {
  const index = indexNamespace(lineFile());
  const proposed = proposedPoint(index, TEMP)!;

  it('have their ID at once and become the point the node proposes, with the suggested kind', () => {
    const p = new TickedPoint(index, TEMP, String(proposed['id']), undefined, undefined);
    expect(p.id).toBe(proposed['id']);
    expect(p.base).toEqual(proposed);
    expect(p.point).toEqual(withKind(proposed, suggestForPoint(proposed)));
  });

  it('take the ID and the meta the user gave, also none', () => {
    const meta = { measurement: false, event: {} };
    const p = new TickedPoint(index, TEMP, String(proposed['id']), 'outlet_temp', meta);
    expect(p.id).toBe('outlet_temp');
    expect(p.base).toEqual(applyChange(proposed, { id: 'outlet_temp' }));
    expect(p.point).toEqual({ ...applyChange(proposed, { id: 'outlet_temp' }), meta });
    expect(p.point['meta']).not.toBe(meta);
    expect(new TickedPoint(index, TEMP, 'x', undefined, null).point['meta']).toBeUndefined();
  });

  it('are the same while key, ID and meta are', () => {
    const meta = { measurement: false };
    const p = new TickedPoint(index, TEMP, 'x', undefined, meta);
    expect(p.sameAs(index, 'x', undefined, meta)).toBe(true);
    expect(p.sameAs(index, 'x', 'y', meta)).toBe(false);
    expect(p.sameAs(index, 'x', undefined, { measurement: false })).toBe(false);
  });

  it('give the value the node had when scanned', () => {
    expect(new TickedPoint(index, TEMP, 'x', undefined, undefined).scanned).toBe(index.byId.get(TEMP.slice(0, TEMP.lastIndexOf('#')))?.value);
  });

  it("show their address in a table's numbering, the rest as they are", () => {
    const p = new TickedPoint(index, CURRENT, 'current', undefined, undefined);
    const to = [UA, 'urn:acme:line'];
    const moved = new MovedPoint(p, index.file.namespaces, [...to]);
    expect([moved.key, moved.base, moved.editable]).toEqual([p.key, p.base, true]);
    expect(moved.point).toEqual(translatePoint(p.point, index.file.namespaces, [...to]));
    expect(moved.point['address']).toEqual({ node_id: 'ns=1;s=Line1.Motor', field: 'Current' });
  });

  it('of 200 000 nodes take a tick on Objects quickly', () => {
    // 40 folders of 4 999 variables below Objects.
    const nodes: NamespaceNode[] = [{ id: 'i=85', browse_name: 'Objects', display_name: 'Objects', node_class: 'Object' }];
    for (let f = 0; f < 40; f++) {
      const folder = `nsu=urn:acme:line;s=F${f}`;
      nodes.push({ id: folder, parent: 'i=85', browse_name: `F${f}`, display_name: `F${f}`, node_class: 'Object' });
      for (let v = 0; v < 4999; v++) {
        const id = `${folder}.V${v}`;
        nodes.push({ id, parent: folder, browse_name: `V${v}`, display_name: `V${v}`, node_class: 'Variable', points: [{ id: `f${f}_v${v}`, datatype: 'float64', address: { node_id: `ns=2;s=F${f}.V${v}` } }] });
      }
    }
    const big = indexNamespace({ ...lineFile(), nodes });
    checkStates(big, new Map()); // the file opens: its tree is laid out once
    const start = performance.now();
    const selection = toggleNode(big, new Map(), 'i=85');
    const points = checkedIds(big, selection).map(({ key, id }) => new TickedPoint(big, key, id, undefined, undefined));
    const problems = idProblems(points, new Map());
    const checks = checkStates(big, selection);
    expect(performance.now() - start).toBeLessThan(1500);
    expect([points.length, problems.size, checks.get('i=85')?.state]).toEqual([199_960, 0, 'all']);
  });
});

describe('listedRows', () => {
  const rows = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
  const problems = new Map([['b', 'Enter an ID']]);

  it('lists all, or the IDs to change and the row being edited', () => {
    expect(listedRows(rows, problems, false)).toBe(rows);
    expect(listedRows(rows, problems, true).map(r => r.key)).toEqual(['b']);
    // `c` was fixed by the keystroke just typed: it stays while the user is in it.
    expect(listedRows(rows, problems, true, 'c').map(r => r.key)).toEqual(['b', 'c']);
  });
});

describe('the numbers new points show', () => {
  // Speed is in urn:acme:plc-7 (ns=1 in the scan), after Line1's Temperature (urn:acme:line, ns=2).
  const file = lineFile();
  const speed: NamespaceNode = {
    ...file.nodes.find(n => n.display_name === 'Temperature')!,
    id: 'nsu=urn:acme:plc-7;s=Speed',
    parent: 'i=85',
    browse_name: 'Speed',
    display_name: 'Speed',
    points: [{ id: 'speed', name: 'Speed', datatype: 'float64', access: 'read', address: { node_id: 'ns=1;s=Speed' } }],
  };
  const index = indexNamespace(checkNamespaceFile({ ...file, nodes: [...file.nodes, speed] }));
  const SPEED = pointKey(speed.id, 0);

  it('are those Add writes, also for a row shown before the ones above it', () => {
    const table = scanTable(index, [TEMP, SPEED], [UA]);
    expect(table).toEqual([UA, 'urn:acme:line', 'urn:acme:plc-7']);
    // Only Speed shows, as with only the IDs to change: it still gets the number of its place in the tree.
    const shown = new MovedPoint(new TickedPoint(index, SPEED, 'speed', undefined, undefined), index.file.namespaces, [...table]);
    expect(shown.point['address']).toEqual({ node_id: 'ns=2;s=Speed' });
    const config = connector(`protocol_address = { endpoint = "opc.tcp://plc-7:4840", namespaces = ["${UA}"] }`);
    const added = withScannedPoints(config, 0, [TEMP, SPEED].map(k => proposedPoint(index, k)!), index.file.namespaces);
    expect(added['device'][0]['protocol_address']['namespaces']).toEqual(table);
    expect(added['device'][0]['point'][1]['address']).toEqual(shown.point['address']);
  });

  it('leave the table as it is when it has every namespace', () => {
    expect(scanTable(index, [TEMP, SPEED], index.file.namespaces)).toEqual(index.file.namespaces);
  });
});
