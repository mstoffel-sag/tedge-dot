import { Latest, LatestLoad, OpenIntents, stillListed } from './choices';

describe('Latest', () => {
  it("keeps the later choice's answer, whichever comes first", async () => {
    const choices = new Latest();
    let shown = '';
    const open = async (file: string, answer: Promise<void>) => {
      const latest = choices.next();
      await answer;
      if (latest()) {
        shown = file;
      }
    };
    let slow: () => void = () => undefined;
    const first = open('Filler2', new Promise<void>(resolve => (slow = resolve)));
    await open('Line2', Promise.resolve());
    expect(shown).toBe('Line2');
    slow();
    await first;
    expect(shown).toBe('Line2');
  });

  it('counts each control on its own', () => {
    const files = new Latest();
    const searches = new Latest();
    const file = files.next();
    searches.next();
    expect(file()).toBe(true);
    files.next();
    expect(file()).toBe(false);
  });
});

describe('LatestLoad', () => {
  /** A load whose answer comes when `finish` is called; it records whether it was the latest then. */
  function loader() {
    const results: boolean[] = [];
    let finish = () => {};
    const load = (latest: () => boolean) =>
      new Promise<void>(resolve => {
        finish = () => {
          results.push(latest());
          resolve();
        };
      });
    return { results, load, finish: () => finish() };
  }

  it('joins a load of the same key that is still running', async () => {
    const loads = new LatestLoad();
    const first = loader();
    const second = loader();
    const a = loads.start('file-1', first.load);
    const b = loads.start('file-1', second.load);
    expect(b).toBe(a);
    first.finish();
    await a;
    expect(first.results).toEqual([true]);
    expect(second.results).toEqual([]);
  });

  it('starts again once the load is done, and lets another key supersede it', async () => {
    const loads = new LatestLoad();
    const first = loader();
    const a = loads.start('file-1', first.load);
    first.finish();
    await a;
    const again = loader();
    const b = loads.start('file-1', again.load);
    expect(b).not.toBe(a);
    const other = loader();
    const c = loads.start('file-2', other.load);
    again.finish();
    other.finish();
    await Promise.all([b, c]);
    expect([again.results, other.results]).toEqual([[false], [true]]);
  });

  it('does not join a load that a later choice superseded', async () => {
    const loads = new LatestLoad();
    const first = loader();
    const a = loads.start('file-1', first.load);
    const other = loader();
    loads.start('file-2', other.load);
    const back = loader();
    const b = loads.start('file-1', back.load);
    expect(b).not.toBe(a);
    first.finish();
    other.finish();
    back.finish();
    await b;
    expect([first.results, other.results, back.results]).toEqual([[false], [false], [true]]);
  });
});

describe('OpenIntents', () => {
  it('lets only the latest reason open its file', () => {
    const intents = new OpenIntents();
    const first = intents.next();
    const second = intents.next();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });

  it('lets an upload give way to a file picked while the list loads', () => {
    const intents = new OpenIntents();
    const upload = intents.next();
    intents.pick();
    expect(upload()).toBe(false);
  });

  it('lets a scan the user did not watch open a file only while nothing newer came', () => {
    const intents = new OpenIntents();
    const quiet = intents.unchanged();
    expect(quiet()).toBe(true);
    const upload = intents.next();
    expect(quiet()).toBe(false);
    expect(upload()).toBe(true);
  });

  it("keeps a watched scan's file a new scan when the dialog asks for it before the list is read", () => {
    const intents = new OpenIntents();
    const scan = intents.scanned('new');
    const button = intents.next();
    expect(scan()).toBe(false);
    expect(button()).toBe(true);
    expect(intents.isRescan('new')).toBe(true);
    expect(intents.isRescan('other')).toBe(false);
  });

  it('ends a new scan once its file opened, or once the user picks a file', () => {
    const intents = new OpenIntents();
    intents.scanned('new');
    intents.done('other');
    expect(intents.isRescan('new')).toBe(true);
    intents.done('new');
    expect(intents.isRescan('new')).toBe(false);
    intents.scanned('new');
    intents.pick();
    expect(intents.isRescan('new')).toBe(false);
  });
});

describe('stillListed', () => {
  const install = { id: '2081708379', name: 'tedge-dot-install-test' };
  const demo = { id: 7081477802, name: 'tedge-dot-opcua-demo' };

  it('drops a pick the search took out of the list', () => {
    expect(stillListed(install, [install, demo])).toBe(install);
    expect(stillListed(install, [demo])).toBeUndefined();
    expect(stillListed(install, [])).toBeUndefined();
    expect(stillListed(undefined, [demo])).toBeUndefined();
  });

  it('knows the pick in a list that was read again', () => {
    expect(stillListed(demo, [{ id: '7081477802' }])).toBe(demo);
  });
});
