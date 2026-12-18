/**
 * The tab's short texts for a file's status and an install's steps, and its times: "09:12" today,
 * "3 Dec" before, and "11 Dec, 10:33" in the pane.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import type { FileStatus } from '../shared/gateway-files';
import type { Step } from '../shared/install-flow';

/** A time in the list: the time of day for today, else the date. */
export function shortTime(iso: string, now = new Date()): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) {
    return '';
  }
  const today = t.toDateString() === now.toDateString();
  return today
    ? t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** A time in the pane: date and time of day. */
export function fullTime(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) {
    return '';
  }
  return `${t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}

/** A file's status in a few words; `full` gives the pane's longer time. */
export function statusLabel(status: FileStatus, full = false, now = new Date()): string {
  const time = (iso: string) => (full ? fullTime(iso) : shortTime(iso, now));
  switch (status.kind) {
    case 'written':
      return `Written ${time(status.time)}`;
    case 'read':
      return `Read ${time(status.time)}`;
    case 'reading':
      return 'Reading';
    case 'installing':
      return 'Installing';
    case 'failed':
      return 'Install failed';
    case 'missing':
      return 'Not on gateway';
    case 'new':
      return 'New';
    case 'unknown':
      return 'Not read';
  }
}

/**
 * A file's status in the list (spec "Status of a file on the gateway"): Installing while the tab's
 * install of it runs, from its first step, or while the gateway gets it; Install failed after a
 * failed send, even with the change kept; else the number of unsent changes, or the status.
 */
export function listLabel(status: FileStatus, changes: number, installRunning = false, now = new Date()): string {
  if (installRunning || status.kind === 'installing') {
    return 'Installing';
  }
  if (status.kind === 'failed' || !changes) {
    return statusLabel(status, false, now);
  }
  return `${changes} ${changes === 1 ? 'change' : 'changes'}`;
}

/** An install step's name in its current state. */
export function stepLabel(step: Step): string {
  const labels: Record<Step['id'], Partial<Record<Step['state'], string>> & { waiting: string }> = {
    check: { waiting: 'Check', done: 'File checked', failed: 'Check failed' },
    declare: { waiting: 'Declare', running: 'Declaring', done: 'Declared', skipped: 'Already declared', failed: 'Declare failed' },
    libraries: { waiting: 'Libraries', running: 'Installing libraries', done: 'Libraries installed', pending: 'Libraries pending', failed: 'Library failed' },
    send: { waiting: 'Send', running: 'Sending', done: 'Sent', pending: 'Sending', failed: 'Send failed' },
    readBack: { waiting: 'Read back', running: 'Reading back', done: 'Read back', pending: 'Reading back', failed: 'Read back failed' },
  };
  return labels[step.id][step.state] ?? labels[step.id].waiting;
}
