import type { Draft } from './drafts';
import { type ConfigOp, type GatewayInputs, type Snapshot, connectorProtocol, draftIsInstalled, gatewayFiles, isAfter, lastSend, libraryNeed, readsOnDiscard } from './gateway-files';
import { LibraryCatalog } from './libraries';

const PUMP = 'tedge-dot-opcua-pump';
const HOST = 'https://t1.example.com';
const binary = (id: string) => `${HOST}/inventory/binaries/${id}`;

/** A gateway like the demo one: other files, a library, and a record of a file it no longer supports. */
function device(extra: Record<string, unknown> = {}): object {
  return {
    c8y_SupportedConfigurations: [
      'mosquitto.conf',
      'tedge-configuration-plugin',
      PUMP,
      'tedge-dot-points.modbus.energy-meter',
      'tedge-dot-modbus-press',
      'tedge.toml',
    ],
    'c8y_Configuration_tedge-dot-line-3': { name: 'tedge-dot-line-3', time: '2026-11-23T15:45:37.364Z', type: 'tedge-dot-line-3', url: binary('9881593116') },
    ...extra,
  };
}

const sendOp = (id: string, creationTime: string, status: string, url = binary(`b${id}`), failureReason?: string, type = PUMP): ConfigOp => ({
  id,
  creationTime,
  status,
  failureReason,
  c8y_DownloadConfigFile: { type, url },
});
const requestOp = (id: string, creationTime: string, status: string, failureReason?: string, type = PUMP): ConfigOp => ({
  id,
  creationTime,
  status,
  failureReason,
  c8y_UploadConfigFile: { type },
});
const draft = (text: string, base: string, extra: Partial<Draft> = {}): Draft => ({
  text,
  base,
  started: '2026-12-12T09:00:00.000Z',
  kind: 'connector',
  ...extra,
});
const NOT_FOUND = 'Config file not found: /etc/tedge/plugins/ot/opcua-pump.toml';

function inputs(over: Partial<GatewayInputs> = {}): GatewayInputs {
  return { device: device(), operations: [], snapshots: new Map(), drafts: new Map(), ...over };
}

const pump = (over: Partial<GatewayInputs> = {}) => gatewayFiles(inputs(over)).find(f => f.file.type === PUMP)!;

describe('gatewayFiles', () => {
  it('lists the managed files, connector files first, each by name', () => {
    const files = gatewayFiles(inputs());
    expect(files.map(f => f.file.type)).toEqual(['tedge-dot-modbus-press', PUMP, 'tedge-dot-points.modbus.energy-meter']);
    expect(files[2].file).toMatchObject({ kind: 'library', protocol: 'modbus', name: 'energy-meter' });
    // tedge-dot-line-3 has a record but isn't supported any more.
    expect(files.some(f => f.file.type === 'tedge-dot-line-3')).toBe(false);
  });

  it('shows a file without send or snapshot as unknown', () => {
    expect(pump()).toEqual({ file: expect.objectContaining({ type: PUMP }), status: { kind: 'unknown' }, changes: [] });
  });

  it('shows the last successful send as written', () => {
    const file = pump({
      operations: [sendOp('1', '2026-12-10T08:00:00Z', 'SUCCESSFUL'), sendOp('2', '2026-12-11T10:33:36Z', 'SUCCESSFUL', binary('7281691979'))],
    });
    expect(file.status).toEqual({ kind: 'written', time: '2026-12-11T10:33:36Z' });
    expect(file.source).toEqual({ kind: 'sent', url: binary('7281691979'), time: '2026-12-11T10:33:36Z' });
  });

  it('falls back to the gateway record of the last send', () => {
    const record = { name: PUMP, time: '2026-12-11T10:33:38.218Z', type: PUMP, url: binary('7281691979') };
    const file = pump({ device: device({ [`c8y_Configuration_${PUMP}`]: record }) });
    expect(file.status).toEqual({ kind: 'written', time: '2026-12-11T10:33:38.218Z' });
    expect(file.source).toEqual({ kind: 'sent', url: binary('7281691979'), time: '2026-12-11T10:33:38.218Z' });
  });

  it('shows a file only read as read', () => {
    const snapshots = new Map<string, Snapshot>([[PUMP, { id: 'e1', time: '2026-12-12T09:12:00Z' }]]);
    const file = pump({ snapshots });
    expect(file.status).toEqual({ kind: 'read', time: '2026-12-12T09:12:00Z' });
    expect(file.source).toEqual({ kind: 'snapshot', id: 'e1', time: '2026-12-12T09:12:00Z' });
  });

  describe('a snapshot newer than the last send', () => {
    const operations = [sendOp('2', '2026-12-11T10:33:36Z', 'SUCCESSFUL')];
    const snapshots = new Map<string, Snapshot>([[PUMP, { id: 'e2', time: '2026-12-11T10:34:00Z' }]]);

    it('shows the send while it is not known whether both are the same', () => {
      expect(pump({ operations, snapshots }).status).toEqual({ kind: 'written', time: '2026-12-11T10:33:36Z' });
    });

    it('shows the send when both are the same', () => {
      expect(pump({ operations, snapshots, sameAsSent: new Map([[PUMP, true]]) }).status.kind).toBe('written');
    });

    it('shows the snapshot when it holds other content', () => {
      const file = pump({ operations, snapshots, sameAsSent: new Map([[PUMP, false]]) });
      expect(file.status).toEqual({ kind: 'read', time: '2026-12-11T10:34:00Z' });
      expect(file.source).toEqual({ kind: 'snapshot', id: 'e2', time: '2026-12-11T10:34:00Z' });
    });

    it('ignores an older snapshot', () => {
      const older = new Map<string, Snapshot>([[PUMP, { id: 'e0', time: '2026-12-11T10:00:00Z' }]]);
      expect(pump({ operations, snapshots: older, sameAsSent: new Map([[PUMP, false]]) }).status.kind).toBe('written');
    });

    it('takes a snapshot half a second after the send as newer, whatever the precision of the times', () => {
      const newer = new Map<string, Snapshot>([[PUMP, { id: 'e3', time: '2026-12-11T10:33:36.500Z' }]]);
      expect(pump({ operations, snapshots: newer, sameAsSent: new Map([[PUMP, false]]) }).status).toEqual({ kind: 'read', time: '2026-12-11T10:33:36.500Z' });
    });
  });

  describe('status precedence', () => {
    const good = sendOp('1', '2026-12-11T10:00:00Z', 'SUCCESSFUL');

    it('shows a running send as installing, before a running snapshot request', () => {
      for (const status of ['PENDING', 'EXECUTING']) {
        const file = pump({ operations: [good, requestOp('2', '2026-12-12T10:00:00Z', 'EXECUTING'), sendOp('3', '2026-12-12T10:00:01Z', status)] });
        expect(file.status).toEqual({ kind: 'installing', status });
        // The content is still the last successful send.
        expect(file.source?.kind).toBe('sent');
      }
    });

    it('shows a running snapshot request as reading', () => {
      expect(pump({ operations: [good, requestOp('2', '2026-12-12T10:00:00Z', 'PENDING')] }).status).toEqual({ kind: 'reading' });
    });

    it('shows a file the gateway lacks as missing', () => {
      expect(pump({ operations: [good, requestOp('2', '2026-12-12T10:00:00Z', 'FAILED', NOT_FOUND)] }).status).toEqual({ kind: 'missing' });
    });

    it('shows a failed send as failed until the next successful one', () => {
      const failed = sendOp('2', '2026-12-12T10:33:36Z', 'FAILED', binary('b2'), 'No space left on device (os error 28)');
      const file = pump({ operations: [good, failed] });
      expect(file.status).toEqual({ kind: 'failed', time: '2026-12-12T10:33:36Z', reason: 'No space left on device (os error 28)' });
      // The gateway kept the previous file.
      expect(file.source).toEqual({ kind: 'sent', url: binary('b1'), time: '2026-12-11T10:00:00Z' });
      expect(pump({ operations: [good, failed, sendOp('3', '2026-12-12T11:00:00Z', 'SUCCESSFUL')] }).status.kind).toBe('written');
      // A later snapshot request doesn't clear it.
      expect(pump({ operations: [good, failed, requestOp('4', '2026-12-12T11:00:00Z', 'SUCCESSFUL')] }).status.kind).toBe('failed');
    });

    it('shows a failed send without a reason', () => {
      expect(pump({ operations: [sendOp('2', '2026-12-12T10:00:00Z', 'FAILED')] }).status).toEqual({ kind: 'failed', time: '2026-12-12T10:00:00Z', reason: '' });
    });

    it('compares a failed send with the gateway record of a later send', () => {
      const record = { name: PUMP, time: '2026-12-12T11:00:00Z', type: PUMP, url: binary('77') };
      const file = pump({ device: device({ [`c8y_Configuration_${PUMP}`]: record }), operations: [sendOp('2', '2026-12-12T10:00:00Z', 'FAILED')] });
      expect(file.status).toEqual({ kind: 'written', time: '2026-12-12T11:00:00Z' });
    });

    it('looks at operations of the file type only', () => {
      const other = sendOp('9', '2026-12-12T12:00:00Z', 'EXECUTING', binary('x'), undefined, 'tedge-dot-modbus-press');
      expect(pump({ operations: [good, other] }).status.kind).toBe('written');
    });
  });

  describe('drafts', () => {
    it('counts the changes of a draft', () => {
      const drafts = new Map([[PUMP, draft('a\nflowRate\nc', 'a\nflow\nc')]]);
      const file = pump({ drafts });
      expect(file.changes).toHaveLength(1);
      expect(file.draft).toBe(drafts.get(PUMP));
    });

    it('compares a draft with the gateway file once its text is loaded', () => {
      const toml = (interval: string) => `[connector]\nprotocol = "opcua"\npoll_interval = "${interval}"\n`;
      const drafts = new Map([[PUMP, draft(toml('5s'), toml('2s'))]]);
      const snapshots = new Map([[PUMP, { id: 's1', time: '2026-12-12T11:00:00Z' }]]);
      const details = (textOf?: () => string | undefined) => pump({ drafts, snapshots, textOf }).changes.flatMap(c => c.details);
      expect(details()).toEqual(['Cyclic read rate 5 s, was 2 s']);
      expect(details(() => undefined)).toEqual(['Cyclic read rate 5 s, was 2 s']);
      expect(details(() => toml('3s'))).toEqual(['Cyclic read rate 5 s, was 3 s']);
      expect(details(() => toml('5s'))).toEqual([]);
    });

    it('names the changes of an override with the libraries it is given', () => {
      const toml = (meta: string) =>
        `[connector]\nprotocol = "opcua"\n\n[[device]]\nname = "Pump01"\npoints_from = ["lib"]\n\n[[device.point]]\nid = "temp"\naddress = { node_id = "ns=2;s=Temp", index = 2 }\n${meta}`;
      const drafts = new Map([[PUMP, draft(toml('meta = { alarm = false }\n'), toml(''))]]);
      const point = [{ id: 'temp', address: { node_id: 'ns=2;s=Temp' }, meta: { alarm: {} } }];
      const catalog = new LibraryCatalog([{ protocol: 'opcua', name: 'lib', source: 'repository', config: { library: { protocol: 'opcua' }, point } }]);
      expect(pump({ drafts, catalog }).changes.flatMap(c => c.details)).toEqual(['Alarm off']);
    });

    it('lists a new file in its group', () => {
      const drafts = new Map([
        ['tedge-dot-line2-press', draft('[connector]\nprotocol = "modbus"\n', '', { isNew: true })],
        ['tedge-dot-points.opcua.valves', draft('[[points]]\n', '', { isNew: true, kind: 'library', protocol: 'opcua' })],
      ]);
      const files = gatewayFiles(inputs({ drafts }));
      expect(files.map(f => f.file.type)).toEqual([
        'tedge-dot-line2-press',
        'tedge-dot-modbus-press',
        PUMP,
        'tedge-dot-points.modbus.energy-meter',
        'tedge-dot-points.opcua.valves',
      ]);
      expect(files[0]).toMatchObject({ status: { kind: 'new' }, changes: [{ title: 'New file' }] });
      expect(files[0].source).toBeUndefined();
    });

    it('shows a new file the gateway already supports once, with its status', () => {
      const drafts = new Map([[PUMP, draft('text', '', { isNew: true })]]);
      const files = gatewayFiles(inputs({ drafts, operations: [requestOp('1', '2026-12-12T10:00:00Z', 'FAILED', NOT_FOUND)] }));
      expect(files.filter(f => f.file.type === PUMP)).toHaveLength(1);
      expect(files.find(f => f.file.type === PUMP)).toMatchObject({ status: { kind: 'missing' }, changes: [expect.anything()] });
    });

    it('lists a change of a file the gateway no longer supports as a new file, such as after a removal', () => {
      const drafts = new Map([['tedge-dot-line-3', draft('[connector]\nprotocol = "opcua"\n', '[connector]\n')]]);
      const file = gatewayFiles(inputs({ drafts })).find(f => f.file.type === 'tedge-dot-line-3');
      expect(file).toMatchObject({ status: { kind: 'new' }, changes: [{ title: 'New file' }] });
      expect(file?.source).toBeUndefined();
    });
  });
});

describe('lastSend', () => {
  it('takes the newest successful send with a file', () => {
    const operations = [
      sendOp('1', '2026-12-10T08:00:00Z', 'SUCCESSFUL', binary('1')),
      sendOp('2', '2026-12-11T08:00:00Z', 'FAILED', binary('2')),
      sendOp('3', '2026-12-12T08:00:00Z', 'EXECUTING', binary('3')),
    ];
    expect(lastSend({ device: device(), operations }, PUMP)).toEqual({ time: '2026-12-10T08:00:00Z', url: binary('1') });
  });

  it('uses the record of a supported type only', () => {
    expect(lastSend({ device: device(), operations: [] }, 'tedge-dot-line-3')).toBeUndefined();
    const supported = device({ c8y_SupportedConfigurations: ['tedge-dot-line-3'] });
    expect(lastSend({ device: supported, operations: [] }, 'tedge-dot-line-3')).toEqual({ time: '2026-11-23T15:45:37.364Z', url: binary('9881593116') });
  });

  it('is undefined without a send', () => {
    expect(lastSend({ device: device(), operations: [] }, PUMP)).toBeUndefined();
  });
});

describe('isAfter', () => {
  it('compares ISO times as times, not as text', () => {
    // As text, "36.500Z" sorts before "36Z".
    expect(isAfter('2026-12-11T10:33:36.500Z', '2026-12-11T10:33:36Z')).toBe(true);
    expect(isAfter('2026-12-11T10:33:36Z', '2026-12-11T10:33:36.500Z')).toBe(false);
    expect(isAfter('2026-12-11T11:00:00+01:00', '2026-12-11T10:30:00Z')).toBe(false);
    expect(isAfter('2026-12-11T10:00:00Z', '2026-12-11T10:00:00.000Z')).toBe(false);
  });

  it('takes a missing or unreadable time as the oldest', () => {
    expect(isAfter('2026-12-11T10:00:00Z', undefined)).toBe(true);
    expect(isAfter('', '2026-12-11T10:00:00Z')).toBe(false);
  });
});

describe('libraryNeed', () => {
  const METER = 'tedge-dot-points.modbus.energy-meter';
  const meter = (over: Partial<GatewayInputs> = {}) => gatewayFiles(inputs(over)).find(f => f.file.type === METER)!;
  const libSend = (id: string, creationTime: string, status: string) => sendOp(id, creationTime, status, binary(`l${id}`), undefined, METER);

  it('sends a library the gateway does not support, or only as a new draft', () => {
    expect(libraryNeed(undefined, [])).toEqual({ kind: 'send' });
    const drafts = new Map([['tedge-dot-points.opcua.valves', draft('[library]\n', '', { isNew: true, kind: 'library', protocol: 'opcua' })]]);
    const valves = gatewayFiles(inputs({ drafts })).find(f => f.file.type === 'tedge-dot-points.opcua.valves')!;
    expect(libraryNeed(valves, [])).toEqual({ kind: 'send' });
  });

  it('sends nothing for a library sent or read before', () => {
    const sent = [libSend('1', '2026-12-10T08:00:00Z', 'SUCCESSFUL')];
    expect(libraryNeed(meter({ operations: sent }), sent)).toEqual({ kind: 'has' });
    const snapshots = new Map<string, Snapshot>([[METER, { id: 'e1', time: '2026-12-12T09:12:00Z' }]]);
    expect(libraryNeed(meter({ snapshots }), [])).toEqual({ kind: 'has' });
    // A failed send after a good one leaves the good one on the gateway.
    const failedLater = [...sent, libSend('2', '2026-12-11T08:00:00Z', 'FAILED')];
    expect(libraryNeed(meter({ operations: failedLater }), failedLater)).toEqual({ kind: 'has' });
  });

  it('sends a declared library that no send or snapshot shows on the gateway', () => {
    // Declared, then its send failed: Retry sends it again before the connector file.
    const failed = [libSend('1', '2026-12-12T10:00:00Z', 'FAILED')];
    expect(libraryNeed(meter({ operations: failed }), failed)).toEqual({ kind: 'send' });
    // Declared, and the install stopped before the send.
    expect(libraryNeed(meter(), [])).toEqual({ kind: 'send' });
    // Reported missing, even after an earlier send.
    const missing = [libSend('1', '2026-12-10T08:00:00Z', 'SUCCESSFUL'), requestOp('2', '2026-12-12T10:00:00Z', 'FAILED', 'Config file not found: x', METER)];
    expect(libraryNeed(meter({ operations: missing }), missing)).toEqual({ kind: 'send' });
  });

  it('follows a first send of the library that has not finished', () => {
    const running = [libSend('7', '2026-12-12T10:00:00Z', 'PENDING')];
    expect(libraryNeed(meter({ operations: running }), running)).toEqual({ kind: 'follow', operationId: '7' });
  });
});

describe('connectorProtocol', () => {
  it('is the one of [connector], also when another table has a protocol', () => {
    expect(connectorProtocol('[connector]\nprotocol = "opcua"\n')).toBe('opcua');
    expect(connectorProtocol('[mqtt]\nprotocol = "tls"\n\n[connector]\nprotocol = "modbus"\n')).toBe('modbus');
    expect(connectorProtocol('[connector]\nservice_name = "x"\n\n[[device]]\nname = "D"\nprotocol_address = { }\n[device.extra]\nprotocol = "tcp"\n')).toBeUndefined();
    expect(connectorProtocol('connector.protocol = "snmp"\n')).toBe('snmp');
    expect(connectorProtocol('connector = { protocol = "modbus" }\n')).toBe('modbus');
    expect(connectorProtocol('[connector]\nlabel = """\nprotocol = "opcua"\n"""\nprotocol = "modbus"\n')).toBe('modbus');
    expect(connectorProtocol('')).toBeUndefined();
    expect(connectorProtocol('[connector]\nprotocol = 5\n')).toBeUndefined();
  });

  it('is still known for a file with a syntax error, from that table only', () => {
    expect(connectorProtocol('[connector]\nprotocol = "opcua" # the server\n\n[[device]]\nname = "Pump01\n')).toBe('opcua');
    expect(connectorProtocol("[ connector ]\n  protocol = 'modbus'\n\n[[device]\n")).toBe('modbus');
    expect(connectorProtocol('[mqtt]\nprotocol = "tls"\n\n[connector]\nname = "x\n')).toBeUndefined();
    expect(connectorProtocol('[mqtt]\nprotocol = "tls"\n\n[connector]\nprotocol = "opcua"\nname = "x\n')).toBe('opcua');
  });
});

describe('draftIsInstalled', () => {
  const written = sendOp('1', '2026-12-11T10:33:36Z', 'SUCCESSFUL');
  const drafts = new Map([[PUMP, draft('[connector]\n', 'old')]]);

  it('takes a draft with the gateway\'s content as installed', () => {
    const file = pump({ operations: [written], drafts });
    expect(file.status.kind).toBe('written');
    expect(draftIsInstalled(file, '[connector]\n')).toBe(true);
    expect(draftIsInstalled(file, 'other')).toBe(false);
    expect(draftIsInstalled(file, undefined)).toBe(false);
  });

  it('keeps a draft of a file not on the gateway that has the content last written', () => {
    const file = pump({ operations: [written, requestOp('2', '2026-12-12T10:00:00Z', 'FAILED', NOT_FOUND)], drafts });
    expect(file.status.kind).toBe('missing');
    expect(file.source?.kind).toBe('sent');
    expect(draftIsInstalled(file, '[connector]\n')).toBe(false);
    expect(file.changes.map(c => c.title)).toEqual(['New file']);
  });

  it('keeps a draft of a file not on the gateway while a read of it runs, until the read says the gateway has it', () => {
    const missing = requestOp('2', '2026-12-12T10:00:00Z', 'FAILED', NOT_FOUND);
    const reading = pump({ operations: [written, missing, requestOp('3', '2026-12-12T11:00:00Z', 'EXECUTING')], drafts });
    expect(reading.status.kind).toBe('reading');
    expect(draftIsInstalled(reading, '[connector]\n')).toBe(false);
    expect(reading.changes.map(c => c.title)).toEqual(['New file']);
    const failed = pump({ operations: [written, sendOp('4', '2026-12-12T12:00:00Z', 'FAILED')], drafts });
    expect(failed.status.kind).toBe('failed');
    expect(draftIsInstalled(failed, '[connector]\n')).toBe(false);
  });

  it('has nothing to drop without a draft', () => {
    expect(draftIsInstalled(pump({ operations: [written] }), '')).toBe(false);
  });
});

describe('readsOnDiscard', () => {
  it('reads a declared file the tab has no content of, such as after a first install that failed', () => {
    const failed = pump({ operations: [sendOp('1', '2026-12-18T10:00:00Z', 'FAILED')] });
    expect(failed.status.kind).toBe('failed');
    expect(failed.source).toBeUndefined();
    expect(readsOnDiscard(failed)).toBe(true);
    expect(readsOnDiscard(pump())).toBe(true);
  });

  it('reads nothing for a file with content, one being read or installed, or one not on the gateway', () => {
    const written = sendOp('1', '2026-12-11T10:00:00Z', 'SUCCESSFUL');
    expect(readsOnDiscard(pump({ operations: [written] }))).toBe(false);
    expect(readsOnDiscard(pump({ operations: [requestOp('2', '2026-12-12T10:00:00Z', 'PENDING')] }))).toBe(false);
    expect(readsOnDiscard(pump({ operations: [sendOp('2', '2026-12-12T10:00:00Z', 'EXECUTING')] }))).toBe(false);
    expect(readsOnDiscard(pump({ operations: [requestOp('2', '2026-12-12T10:00:00Z', 'FAILED', NOT_FOUND)] }))).toBe(false);
  });

  it('reads nothing for a new file, which Discard takes off the list', () => {
    const type = 'tedge-dot-line-9';
    const file = gatewayFiles(inputs({ drafts: new Map([[type, draft('[connector]\n', '', { isNew: true })]]) })).find(f => f.file.type === type)!;
    expect(file.status.kind).toBe('new');
    expect(readsOnDiscard(file)).toBe(false);
  });
});
