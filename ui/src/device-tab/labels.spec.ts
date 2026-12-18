import { listLabel, shortTime, statusLabel, stepLabel } from './labels';

describe('labels', () => {
  const now = new Date('2026-12-12T15:00:00');

  it('shows Install failed in the list while the change is kept, and Installing from the first step', () => {
    const failed = { kind: 'failed', time: '2026-12-12T09:12:00', reason: 'No space left on device (os error 28)' } as const;
    expect(listLabel(failed, 1, false, now)).toBe('Install failed');
    expect(listLabel({ kind: 'missing' }, 1, true, now)).toBe('Installing');
    expect(listLabel({ kind: 'installing', status: 'EXECUTING' }, 2, false, now)).toBe('Installing');
    expect(listLabel({ kind: 'written', time: '2026-12-12T09:12:00' }, 2, false, now)).toBe('2 changes');
    expect(listLabel({ kind: 'written', time: '2026-12-12T09:12:00' }, 1, false, now)).toBe('1 change');
    expect(listLabel({ kind: 'new' }, 0, false, now)).toBe('New');
  });

  it('shows the time of day for today and the date before', () => {
    expect(shortTime('2026-12-12T09:12:00', now)).toMatch(/09.12/);
    expect(shortTime('2026-12-03T09:12:00', now)).toMatch(/3/);
    expect(shortTime('2026-12-03T09:12:00', now)).not.toMatch(/09.12/);
    expect(shortTime('not a time', now)).toBe('');
  });

  it('names each status in a few words', () => {
    expect(statusLabel({ kind: 'written', time: '2026-12-12T10:33:00' }, false, now)).toMatch(/^Written 10.33/);
    expect(statusLabel({ kind: 'read', time: '2026-12-12T09:12:00' }, false, now)).toMatch(/^Read 09.12/);
    expect(statusLabel({ kind: 'missing' })).toBe('Not on gateway');
    expect(statusLabel({ kind: 'failed', time: '', reason: 'x' })).toBe('Install failed');
  });

  it('names each step by its state', () => {
    expect(stepLabel({ id: 'declare', state: 'skipped' })).toBe('Already declared');
    expect(stepLabel({ id: 'send', state: 'failed' })).toBe('Send failed');
    expect(stepLabel({ id: 'check', state: 'running' })).toBe('Check');
    expect(stepLabel({ id: 'readBack', state: 'done' })).toBe('Read back');
  });
});
