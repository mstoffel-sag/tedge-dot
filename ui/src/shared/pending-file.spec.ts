import { Handover, type PendingFile } from './pending-file';

const file = (more: Partial<PendingFile> = {}): PendingFile => ({ kind: 'library', fileName: 'plc-7', text: '', ...more });

describe('handing a file over', () => {
  it('goes to the editor that opens next, once', () => {
    const handover = new Handover();
    const handed = file({ browse: '4711' });
    handover.hand(handed);
    expect(handover.take()).toBe(handed);
    expect(handover.take()).toBeUndefined();
  });

  it('keeps only the last file handed', () => {
    const handover = new Handover();
    handover.hand(file());
    const last = file({ fileName: 'mixer' });
    handover.hand(last);
    expect(handover.take()).toBe(last);
  });
});
