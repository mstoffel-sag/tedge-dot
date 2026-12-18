/**
 * The order of steps that registers files (connector files and point libraries) on a gateway, and
 * that removes the declaration of one the gateway has no file for, without Angular or the
 * platform's services, so it is unit-tested with fakes.
 * ConnectorOperationsService provides the real steps.
 */
import { type ManagedFile } from './naming';
import { planRegistration, planRemoval } from './registration';
import { type WaitOptions, waitFor } from './wait';

/** The platform calls the flow needs, for one gateway. */
export interface RegistrationSteps {
  /** The types among `types` the gateway does not offer now (reads the device again). */
  missingTypes(types: readonly string[]): Promise<string[]>;
  /** The event id of the newest snapshot of the list of managed files, if there is one. */
  latestSnapshotId(): Promise<string | undefined>;
  /** Asks the gateway for a snapshot of the list, and waits until the operation succeeds. */
  requestSnapshot(): Promise<void>;
  /** The newest snapshot of the list, with its event id and text. */
  latestSnapshot(): Promise<{ id: string; text: string } | undefined>;
  /** Sends the new list to the gateway and waits until the operation succeeds. */
  sendList(text: string): Promise<void>;
}

export class RegistrationCancelled extends Error {
  constructor() {
    super('Cancelled.');
  }
}

export interface RegistrationOptions {
  confirm: (block: string) => Promise<boolean>;
  progress: (step: string) => void;
  snapshotWait?: WaitOptions;
  typeWait?: WaitOptions;
}

/**
 * Registers `files`: a fresh snapshot of the list, one append-only edit for the files the gateway
 * does not offer, the user's confirmation, the new list, then waiting until the gateway offers
 * every type. Sends nothing when the gateway offers them all already, when a path or type is
 * taken, or when the user cancels.
 */
export async function registerFiles(
  steps: RegistrationSteps,
  files: readonly ManagedFile[],
  options: RegistrationOptions
): Promise<'offered' | 'registered'> {
  const types = files.map(f => f.type);
  const missing = await steps.missingTypes(types);
  if (!missing.length) {
    return 'offered';
  }
  const snapshot = await freshList(steps, options);

  const plan = planRegistration(
    snapshot.text,
    files.filter(f => missing.includes(f.type))
  );
  if (plan.kind === 'conflict') {
    throw new Error(plan.message);
  }
  if (plan.kind === 'append') {
    if (!(await options.confirm(plan.block))) {
      throw new RegistrationCancelled();
    }
    await stillLatest(steps, snapshot);
    options.progress('Sending the extended list to the gateway');
    await steps.sendList(plan.text);
  }
  const what = missing.join(', ');
  options.progress(`Waiting for the gateway to offer ${what}`);
  await waitFor(
    async () => ((await steps.missingTypes(types)).length === 0 ? true : undefined),
    `the gateway to offer ${what}`,
    options.typeWait ?? { timeoutMs: 2 * 60 * 1000 }
  );
  return 'registered';
}

/**
 * Removes the declaration of `file`, a file the gateway has no file for: a fresh snapshot of the
 * list, the removal of its one entry (see planRemoval), the user's confirmation, the shorter list,
 * then waiting until the gateway no longer supports the type. Sends nothing when the gateway doesn't
 * support the type, or when the user cancels; refuses when the entry isn't this plugin's kind. A
 * list without the entry, such as after a removal whose wait timed out, is waited for, not sent.
 */
export async function removeDeclaration(
  steps: RegistrationSteps,
  file: ManagedFile,
  options: RegistrationOptions
): Promise<'absent' | 'removed'> {
  if ((await steps.missingTypes([file.type])).length) {
    return 'absent';
  }
  const snapshot = await freshList(steps, options);
  const plan = planRemoval(snapshot.text, file);
  if (plan.kind === 'conflict') {
    throw new Error(plan.message);
  }
  if (plan.kind === 'remove') {
    if (!(await options.confirm(plan.block))) {
      throw new RegistrationCancelled();
    }
    await stillLatest(steps, snapshot);
    options.progress('Sending the list without the entry to the gateway');
    await steps.sendList(plan.text);
  }
  options.progress(`Waiting for the gateway to stop supporting ${file.type}`);
  try {
    await waitFor(
      async () => ((await steps.missingTypes([file.type])).length ? true : undefined),
      `the gateway to stop supporting ${file.type}`,
      options.typeWait ?? { timeoutMs: 2 * 60 * 1000 }
    );
  } catch (e) {
    // The list has no entry of the type any more: the gateway has yet to apply it.
    if (e instanceof Error && e.message.startsWith('Timed out')) {
      throw new Error(`The gateway's list no longer declares ${file.type}, but the gateway still supports it. Reload later, or choose Remove declaration again.`);
    }
    throw e;
  }
  return 'removed';
}

/**
 * Refuses to send a list read as `read` when a newer snapshot of it was taken since: every edit
 * starts with one, so another browser's or user's edit may be under way, and one of the two sends
 * would overwrite the other. thin-edge.io replaces the file without a check of its own.
 */
async function stillLatest(steps: RegistrationSteps, read: { id: string }): Promise<void> {
  if ((await steps.latestSnapshotId()) !== read.id) {
    throw new Error('The list of managed files was read again since, maybe for another change. Nothing was sent: try again.');
  }
}

/** Per gateway, when the last edit of its list started in this browser tab has ended. */
const listEdits = new Map<string, Promise<void>>();

/**
 * Runs `edit`, a registration or a removal on `gateway`, once the edits of that gateway's list
 * that started before it have ended, whether they succeeded or not. Two edits that read the same
 * snapshot would each send a list without the other's change. `waiting` is called when `edit` has
 * to wait. Covers every page and dialog of the plugin in this browser tab, whichever instance of
 * ConnectorOperationsService they use.
 */
export function oneEditAtATime<T>(gateway: string, edit: () => Promise<T>, waiting?: () => void): Promise<T> {
  const before = listEdits.get(gateway);
  if (before) {
    waiting?.();
  }
  const result = (before ?? Promise.resolve()).then(edit);
  const ended = result.then(
    () => undefined,
    () => undefined
  );
  listEdits.set(gateway, ended);
  void ended.then(() => {
    if (listEdits.get(gateway) === ended) {
      listEdits.delete(gateway);
    }
  });
  return result;
}

/** A snapshot of the list of managed files, newer than the last one there was. */
async function freshList(steps: RegistrationSteps, options: RegistrationOptions): Promise<{ id: string; text: string }> {
  options.progress('Getting the list of managed files from the gateway');
  const before = await steps.latestSnapshotId();
  await steps.requestSnapshot();
  return waitFor(
    async () => {
      const latest = await steps.latestSnapshot();
      return latest && latest.id !== before ? latest : undefined;
    },
    'the snapshot of the list of managed files',
    options.snapshotWait ?? { timeoutMs: 60 * 1000 }
  );
}
