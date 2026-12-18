import { connectorFile, libraryFile } from './naming';
import { planRegistration, planRemoval, registeredFiles, registrationBlock } from './registration';

const LINE3 = connectorFile('line-3');
const PUMP = connectorFile('opcua-pump');
const ACME = libraryFile('modbus', 'acme-meter');

/** The shape thin-edge.io 2.1 writes, with one connector file registered by hand. */
const LIST = `[[files]]
path = '/etc/tedge/tedge.toml'
type = 'tedge.toml'
user = 'tedge'
group = 'tedge'
mode = 0o444

[[files]]
path = '/etc/mosquitto/conf.d/mosquitto.conf'
type = 'mosquitto.conf'

# tedge-dot OPC-UA demo: the connector configuration (added by opcua-demo.sh)
[[files]]
path = '/etc/tedge/plugins/ot/opcua-pump.toml'
type = 'tedge-dot-opcua-pump'
user = 'tedge'
group = 'tedge'
`;

describe('registeredFiles', () => {
  it('reads the entries, with the path as the type when none is given', () => {
    const entries = registeredFiles(LIST + "\n[[files]]\npath = '/etc/x.conf'\n");
    expect(entries.map(e => e.type)).toEqual([
      'tedge.toml',
      'mosquitto.conf',
      'tedge-dot-opcua-pump',
      '/etc/x.conf',
    ]);
  });
});

describe('planRegistration', () => {
  it('appends one entry and keeps the rest byte for byte', () => {
    const plan = planRegistration(LIST, [LINE3]);
    expect(plan.kind).toBe('append');
    if (plan.kind !== 'append') return;
    expect(plan.text.startsWith(LIST)).toBe(true);
    expect(plan.text.slice(LIST.length)).toBe('\n' + registrationBlock(LINE3));
    const added = registeredFiles(plan.text).filter(e => e.type === 'tedge-dot-line-3');
    expect(added).toEqual([{ path: '/etc/tedge/plugins/ot/line-3.toml', type: 'tedge-dot-line-3' }]);
  });

  it('writes the owner and mode thin-edge.io applies to a new file', () => {
    expect(registrationBlock(LINE3)).toContain("user = 'tedge'\ngroup = 'tedge'\nmode = 0o644\n");
  });

  it('sends nothing for a file registered under its type', () => {
    expect(planRegistration(LIST, [PUMP])).toEqual({ kind: 'registered' });
  });

  it('refuses a path registered under another type', () => {
    const list = LIST.replace("type = 'tedge-dot-opcua-pump'", "type = 'pump'");
    const plan = planRegistration(list, [PUMP]);
    expect(plan).toMatchObject({ kind: 'conflict', type: 'pump' });
  });

  it('refuses a type registered for another path', () => {
    const list = LIST.replace('/etc/tedge/plugins/ot/opcua-pump.toml', '/opt/pump.toml');
    expect(planRegistration(list, [PUMP])).toMatchObject({ kind: 'conflict', path: '/opt/pump.toml' });
  });

  it('separates the block from a file without a final newline', () => {
    const plan = planRegistration(LIST.trimEnd(), [LINE3]);
    expect(plan.kind === 'append' && plan.text).toBe(LIST.trimEnd() + '\n\n' + registrationBlock(LINE3));
  });

  it('starts an empty list', () => {
    expect(planRegistration('', [LINE3])).toEqual({
      kind: 'append',
      files: [LINE3],
      block: registrationBlock(LINE3),
      text: registrationBlock(LINE3),
    });
  });

  it('refuses a list that is not TOML', () => {
    expect(() => planRegistration('[[files]\npath = 1', [LINE3])).toThrow(/not valid TOML/);
  });

  it('refuses a list an appended table would break', () => {
    const inline = "files = [{ path = '/etc/tedge/tedge.toml', type = 'tedge.toml' }]\n";
    expect(() => planRegistration(inline, [LINE3])).toThrow(/cannot be appended/);
  });

  it('gives a library the folder settings thin-edge.io creates its protocol folder with', () => {
    const block = registrationBlock(ACME);
    expect(block).toContain("path = '/etc/tedge/plugins/ot/points.d/modbus/acme-meter.toml'");
    expect(block).toContain("type = 'tedge-dot-points.modbus.acme-meter'");
    expect(block).toContain("parent_user = 'tedge'\nparent_group = 'tedge'\nparent_mode = 0o755\n");
    expect(registrationBlock(LINE3)).not.toContain('parent_');
  });

  it('appends a connector file and its library in one edit, skipping what is registered', () => {
    const plan = planRegistration(LIST, [ACME, LINE3, PUMP, ACME]);
    expect(plan.kind).toBe('append');
    if (plan.kind !== 'append') return;
    expect(plan.files).toEqual([ACME, LINE3]);
    expect(plan.text).toBe(LIST + '\n' + registrationBlock(ACME) + '\n' + registrationBlock(LINE3));
    expect(registeredFiles(plan.text)).toHaveLength(5);
  });

  it('refuses the whole edit when one file clashes', () => {
    const list = LIST.replace("type = 'tedge-dot-opcua-pump'", "type = 'pump'");
    expect(planRegistration(list, [ACME, PUMP])).toMatchObject({ kind: 'conflict', type: 'pump' });
  });
});


describe('planRemoval', () => {
  /** The list after declaring `files` one by one, as the plugin appends them. */
  const declared = (...files: (typeof LINE3)[]) =>
    files.reduce((text, file) => {
      const plan = planRegistration(text, [file]);
      return plan.kind === 'append' ? plan.text : text;
    }, LIST);

  it('reads an empty type as thin-edge.io does: an empty type, not the path', () => {
    const path = `/etc/tedge/plugins/ot/${ACME.name}.toml`;
    const byPath = { ...ACME, type: path, path };
    expect(planRemoval(`${LIST}\n[[files]]\npath = '${path}'\ntype = ''\n`, byPath)).toEqual({ kind: 'absent' });
    expect(planRemoval(`${LIST}\n[[files]]\npath = '${path}'\n`, byPath).kind).toBe('remove');
  });

  it('takes out an entry whose table name is quoted', () => {
    const quoted = declared(ACME, LINE3).replace(/\[\[files\]\]/g, (_, i: number) => (i % 2 ? `[["files"]]` : `[['files']]`));
    const plan = planRemoval(quoted, ACME);
    expect(plan.kind).toBe('remove');
    expect(plan.kind === 'remove' && plan.text).not.toContain(ACME.type);
    expect(plan.kind === 'remove' && plan.text).toContain(LINE3.type);
  });

  it('takes out the entry the plugin appended, so the list reads as before', () => {
    const plan = planRemoval(declared(ACME), ACME);
    expect(plan).toEqual({ kind: 'remove', block: registrationBlock(ACME).trimEnd(), text: LIST });
  });

  it('takes out an entry between two others and keeps them byte for byte', () => {
    const plan = planRemoval(declared(LINE3, ACME), LINE3);
    expect(plan.kind).toBe('remove');
    if (plan.kind !== 'remove') return;
    expect(plan.text).toBe(declared(ACME));
    expect(registeredFiles(plan.text).map(e => e.type)).toEqual(['tedge.toml', 'mosquitto.conf', 'tedge-dot-opcua-pump', ACME.type]);
  });

  it('takes out an entry declared by hand and keeps comments that are not the plugin\'s', () => {
    const plan = planRemoval(LIST, PUMP);
    expect(plan.kind).toBe('remove');
    if (plan.kind !== 'remove') return;
    expect(plan.block).toBe("[[files]]\npath = '/etc/tedge/plugins/ot/opcua-pump.toml'\ntype = 'tedge-dot-opcua-pump'\nuser = 'tedge'\ngroup = 'tedge'");
    expect(plan.text).toBe(LIST.slice(0, LIST.indexOf('[[files]]\npath = \'/etc/tedge/plugins/ot/opcua-pump.toml\'')));
    expect(plan.text).toContain('# tedge-dot OPC-UA demo');
  });

  it('keeps a comment between the entry and the next one', () => {
    const list = declared(LINE3).replace(registrationBlock(LINE3), registrationBlock(LINE3) + '# the next one\n') + "[[files]]\npath = '/etc/x.conf'\n";
    const plan = planRemoval(list, LINE3);
    expect(plan.kind).toBe('remove');
    if (plan.kind !== 'remove') return;
    expect(plan.text).toBe(LIST + "# the next one\n[[files]]\npath = '/etc/x.conf'\n");
  });

  it('leaves an empty list when the entry was the only one', () => {
    const only = registrationBlock(LINE3);
    expect(planRemoval(only, LINE3)).toEqual({ kind: 'remove', block: only.trimEnd(), text: '' });
  });

  it('keeps Windows line ends', () => {
    const list = declared(LINE3).replace(/\n/g, '\r\n');
    const plan = planRemoval(list, LINE3);
    expect(plan.kind).toBe('remove');
    if (plan.kind !== 'remove') return;
    expect(plan.text).toBe(LIST.replace(/\n/g, '\r\n'));
  });

  it('sends nothing when the list has no entry of the type', () => {
    expect(planRemoval(LIST, LINE3)).toEqual({ kind: 'absent' });
  });

  it('refuses a type declared for another path', () => {
    const list = LIST + `\n[[files]]\npath = '/opt/line-3.toml'\ntype = '${LINE3.type}'\n`;
    expect(planRemoval(list, LINE3)).toMatchObject({ kind: 'conflict', message: expect.stringContaining('/opt/line-3.toml') });
  });

  it('refuses a type declared twice', () => {
    const list = declared(LINE3) + `\n[[files]]\npath = '/opt/line-3.toml'\ntype = '${LINE3.type}'\n`;
    expect(planRemoval(list, LINE3).kind).toBe('conflict');
  });

  it('refuses a list that is not TOML', () => {
    expect(() => planRemoval('[[files]\n', LINE3)).toThrow('not valid TOML');
  });

  it('refuses entries written as an inline array', () => {
    const list = `files = [{ path = '${LINE3.path}', type = '${LINE3.type}' }]\n`;
    expect(() => planRemoval(list, LINE3)).toThrow('does not read back');
  });

  it('refuses an entry it cannot cut out cleanly', () => {
    const list = declared(LINE3).replace('mode = 0o644\n', 'mode = 0o644\nextra = [\n  [1, 2],\n]\n');
    expect(() => planRemoval(list, LINE3)).toThrow('does not read back');
  });
});
