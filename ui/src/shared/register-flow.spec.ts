import { connectorFile, libraryFile } from './naming';
import { RegistrationCancelled, type RegistrationSteps, oneEditAtATime, registerFiles, removeDeclaration } from './register-flow';
import { registrationBlock } from './registration';

const LINE3 = connectorFile('line-3');
const ACME = libraryFile('modbus', 'acme-meter');

const LIST = "[[files]]\npath = '/etc/tedge/tedge.toml'\ntype = 'tedge.toml'\n";

/** A gateway that answers like thin-edge.io: a new snapshot per request, the type once registered. */
function fakeGateway(list: string, offered: string[] = []) {
  const calls: string[] = [];
  let snapshots = 0;
  let current = list;
  const offers = new Set(offered);
  const steps: RegistrationSteps = {
    missingTypes: async types => {
      calls.push('missingTypes');
      return types.filter(t => !offers.has(t));
    },
    latestSnapshotId: async () => (snapshots ? `s${snapshots}` : undefined),
    requestSnapshot: async () => {
      calls.push('requestSnapshot');
      snapshots++;
    },
    latestSnapshot: async () => (snapshots ? { id: `s${snapshots}`, text: current } : undefined),
    sendList: async text => {
      calls.push('sendList');
      const typesIn = (list: string) => [...list.matchAll(/type = '([^']+)'/g)].map(m => m[1]);
      for (const type of typesIn(current)) {
        if (!typesIn(text).includes(type)) {
          offers.delete(type);
        }
      }
      current = text;
      for (const type of typesIn(text)) {
        offers.add(type);
      }
    },
  };
  return { steps, calls, list: () => current };
}

const quick = { intervalMs: 1, timeoutMs: 50, sleep: async () => undefined };

describe('registerFiles', () => {
  it('appends the entry after confirmation and waits for the type', async () => {
    const gw = fakeGateway(LIST);
    const confirmed: string[] = [];
    const result = await registerFiles(gw.steps, [LINE3], {
      confirm: async block => (confirmed.push(block), true),
      progress: () => undefined,
      snapshotWait: quick,
      typeWait: quick,
    });
    expect(result).toBe('registered');
    expect(confirmed).toEqual([registrationBlock(LINE3)]);
    expect(gw.list()).toBe(LIST + '\n' + registrationBlock(LINE3));
    expect(gw.calls).toEqual(['missingTypes', 'requestSnapshot', 'sendList', 'missingTypes']);
  });

  it('sends nothing when the list was read again during the confirmation, such as by another browser', async () => {
    const gw = fakeGateway(LIST);
    await expect(
      registerFiles(gw.steps, [LINE3], {
        confirm: async () => (await gw.steps.requestSnapshot(), true),
        progress: () => undefined,
        snapshotWait: quick,
      })
    ).rejects.toThrow('Nothing was sent: try again.');
    expect(gw.calls).not.toContain('sendList');
    expect(gw.list()).toBe(LIST);
  });

  it('does nothing when the gateway offers the type already', async () => {
    const gw = fakeGateway(LIST, [LINE3.type]);
    const result = await registerFiles(gw.steps, [LINE3], {
      confirm: async () => true,
      progress: () => undefined,
    });
    expect(result).toBe('offered');
    expect(gw.calls).toEqual(['missingTypes']);
  });

  it('sends nothing when the user cancels', async () => {
    const gw = fakeGateway(LIST);
    await expect(
      registerFiles(gw.steps, [LINE3], {
        confirm: async () => false,
        progress: () => undefined,
        snapshotWait: quick,
      })
    ).rejects.toBeInstanceOf(RegistrationCancelled);
    expect(gw.calls).not.toContain('sendList');
  });

  it('sends nothing when the path is registered under another type', async () => {
    const gw = fakeGateway(LIST + "\n[[files]]\npath = '/etc/tedge/plugins/ot/line-3.toml'\ntype = 'line3'\n");
    await expect(
      registerFiles(gw.steps, [LINE3], { confirm: async () => true, progress: () => undefined, snapshotWait: quick })
    ).rejects.toThrow('already registered as the type "line3"');
    expect(gw.calls).not.toContain('sendList');
  });

  it('waits for the type without sending when the list has the entry but the gateway does not offer it yet', async () => {
    const gw = fakeGateway(LIST + '\n' + registrationBlock(LINE3));
    let checks = 0;
    const steps = { ...gw.steps, missingTypes: async (types: readonly string[]) => (++checks > 2 ? [] : [...types]) };
    await registerFiles(steps, [LINE3], {
      confirm: async () => true,
      progress: () => undefined,
      snapshotWait: quick,
      typeWait: quick,
    });
    expect(gw.calls).toEqual(['requestSnapshot']);
  });

  it('uses a snapshot newer than the one before the request', async () => {
    const gw = fakeGateway(LIST);
    let served = 0;
    const steps: RegistrationSteps = {
      ...gw.steps,
      latestSnapshotId: async () => (served < 3 ? 'old' : 'new'),
      latestSnapshot: async () => (++served < 3 ? { id: 'old', text: 'not valid toml [[[' } : { id: 'new', text: LIST }),
    };
    await registerFiles(steps, [LINE3], {
      confirm: async () => true,
      progress: () => undefined,
      snapshotWait: quick,
      typeWait: quick,
    });
    expect(served).toBe(3);
  });

  it('registers only the files the gateway lacks, in one confirmed edit', async () => {
    const gw = fakeGateway(LIST, [LINE3.type]);
    const confirmed: string[] = [];
    await registerFiles(gw.steps, [ACME, LINE3], {
      confirm: async block => (confirmed.push(block), true),
      progress: () => undefined,
      snapshotWait: quick,
      typeWait: quick,
    });
    expect(confirmed).toEqual([registrationBlock(ACME)]);
    expect(gw.list()).toBe(LIST + '\n' + registrationBlock(ACME));
  });
});


describe('removeDeclaration', () => {
  const declared = LIST + '\n' + registrationBlock(ACME);

  it('removes the entry after confirmation and waits until the gateway drops the type', async () => {
    const gw = fakeGateway(declared, [ACME.type]);
    const confirmed: string[] = [];
    const progress: string[] = [];
    const result = await removeDeclaration(gw.steps, ACME, {
      confirm: async block => (confirmed.push(block), true),
      progress: step => progress.push(step),
      snapshotWait: quick,
      typeWait: quick,
    });
    expect(result).toBe('removed');
    expect(confirmed).toEqual([registrationBlock(ACME).trimEnd()]);
    expect(gw.list()).toBe(LIST);
    expect(gw.calls).toEqual(['missingTypes', 'requestSnapshot', 'sendList', 'missingTypes']);
    expect(progress).toEqual([
      'Getting the list of managed files from the gateway',
      'Sending the list without the entry to the gateway',
      `Waiting for the gateway to stop supporting ${ACME.type}`,
    ]);
  });

  it('does nothing when the gateway no longer supports the type', async () => {
    const gw = fakeGateway(LIST);
    const result = await removeDeclaration(gw.steps, ACME, { confirm: async () => true, progress: () => undefined });
    expect(result).toBe('absent');
    expect(gw.calls).toEqual(['missingTypes']);
  });

  it('sends nothing when the user cancels', async () => {
    const gw = fakeGateway(declared, [ACME.type]);
    await expect(
      removeDeclaration(gw.steps, ACME, { confirm: async () => false, progress: () => undefined, snapshotWait: quick })
    ).rejects.toBeInstanceOf(RegistrationCancelled);
    expect(gw.calls).not.toContain('sendList');
    expect(gw.list()).toBe(declared);
  });

  it('waits, sending nothing, for a gateway that supports a type its list no longer has', async () => {
    const gw = fakeGateway(LIST, [ACME.type]);
    let checks = 0;
    // The gateway applies the list it got earlier after a while, such as after a removal whose wait timed out.
    const steps = { ...gw.steps, missingTypes: async (types: readonly string[]) => (++checks > 2 ? [...types] : []) };
    const confirmed: string[] = [];
    const result = await removeDeclaration(steps, ACME, {
      confirm: async block => (confirmed.push(block), true),
      progress: () => undefined,
      snapshotWait: quick,
      typeWait: quick,
    });
    expect(result).toBe('removed');
    expect(confirmed).toEqual([]);
    expect(gw.calls).not.toContain('sendList');
  });

  it('says that the list was sent when the gateway keeps supporting the type', async () => {
    const gw = fakeGateway(declared, [ACME.type]);
    const steps = { ...gw.steps, missingTypes: async () => [] };
    await expect(
      removeDeclaration(steps, ACME, { confirm: async () => true, progress: () => undefined, snapshotWait: quick, typeWait: quick })
    ).rejects.toThrow(`The gateway's list no longer declares ${ACME.type}, but the gateway still supports it.`);
    expect(gw.calls).toContain('sendList');
    expect(gw.list()).toBe(LIST);
  });

  it('sends nothing when the list was read again during the confirmation', async () => {
    const gw = fakeGateway(declared, [ACME.type]);
    await expect(
      removeDeclaration(gw.steps, ACME, {
        confirm: async () => (await gw.steps.requestSnapshot(), true),
        progress: () => undefined,
        snapshotWait: quick,
      })
    ).rejects.toThrow('Nothing was sent: try again.');
    expect(gw.calls).not.toContain('sendList');
    expect(gw.list()).toBe(declared);
  });

  it('sends nothing when the type is declared for another path', async () => {
    const other = LIST + `\n[[files]]\npath = '/opt/acme.toml'\ntype = '${ACME.type}'\n`;
    const gw = fakeGateway(other, [ACME.type]);
    await expect(
      removeDeclaration(gw.steps, ACME, { confirm: async () => true, progress: () => undefined, snapshotWait: quick })
    ).rejects.toThrow('/opt/acme.toml');
    expect(gw.calls).not.toContain('sendList');
  });
});

describe('oneEditAtATime', () => {
  /** An edit that runs until `end` is called, logging its start and end. */
  function edit(log: string[], name: string) {
    let end!: (fail?: boolean) => void;
    const ended = new Promise<void>((resolve, reject) => (end = fail => (fail ? reject(new Error(name)) : resolve())));
    return {
      run: async () => {
        log.push(`${name} starts`);
        await ended;
        log.push(`${name} ends`);
        return name;
      },
      end: (fail?: boolean) => end(fail),
    };
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));

  it('starts an edit of a gateway once the one before has ended, and says that it waits', async () => {
    const log: string[] = [];
    const removal = edit(log, 'removal');
    const declare = edit(log, 'declare');
    const first = oneEditAtATime('gw-order', removal.run, () => log.push('removal waits'));
    const second = oneEditAtATime('gw-order', declare.run, () => log.push('declare waits'));
    await settle();
    expect(log).toEqual(['declare waits', 'removal starts']);
    removal.end();
    await expect(first).resolves.toBe('removal');
    await settle();
    expect(log).toEqual(['declare waits', 'removal starts', 'removal ends', 'declare starts']);
    declare.end();
    await expect(second).resolves.toBe('declare');
  });

  it('starts the next edit after one that failed', async () => {
    const log: string[] = [];
    const removal = edit(log, 'removal');
    const declare = edit(log, 'declare');
    const first = oneEditAtATime('gw-failed', removal.run);
    const second = oneEditAtATime('gw-failed', declare.run);
    removal.end(true);
    await expect(first).rejects.toThrow('removal');
    await settle();
    expect(log).toEqual(['removal starts', 'declare starts']);
    declare.end();
    await expect(second).resolves.toBe('declare');
  });

  it('runs edits of different gateways at once', async () => {
    const log: string[] = [];
    const a = edit(log, 'a');
    const b = edit(log, 'b');
    const waits: string[] = [];
    const first = oneEditAtATime('gw-a', a.run, () => waits.push('a'));
    const second = oneEditAtATime('gw-b', b.run, () => waits.push('b'));
    await settle();
    expect(log).toEqual(['a starts', 'b starts']);
    expect(waits).toEqual([]);
    a.end();
    b.end();
    await Promise.all([first, second]);
  });

  it('does not wait once the edits before have ended', async () => {
    const log: string[] = [];
    const first = edit(log, 'first');
    const done = oneEditAtATime('gw-later', first.run);
    first.end();
    await done;
    await settle();
    const waits: string[] = [];
    const second = edit(log, 'second');
    const later = oneEditAtATime('gw-later', second.run, () => waits.push('second'));
    second.end();
    await expect(later).resolves.toBe('second');
    expect(waits).toEqual([]);
  });
});
