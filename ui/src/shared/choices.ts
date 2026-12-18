/**
 * Choices from lists that load: the options come from a search, and what is chosen loads more.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */

/**
 * Late answers: a choice that loads something, such as a file picked from a list, can be followed
 * by another one before its answer is there. Only the latest choice's answer counts.
 */
export class Latest {
  private count = 0;

  /** A new choice; the result says whether it is still the latest one, for when its answer comes. */
  next(): () => boolean {
    const own = ++this.count;
    return () => own === this.count;
  }
}

/**
 * Loads where only the latest choice's answer counts, as with `Latest`, and where choosing the same
 * thing again while it still loads joins that load instead of starting another: the second one
 * would know nothing of what the first was started for.
 */
export class LatestLoad {
  private count = 0;
  private pending?: { key: string; own: number; done: Promise<void> };

  /** Starts `load` for `key`, which is told whether it is still the latest when its answer comes. */
  start(key: string, load: (latest: () => boolean) => Promise<void>): Promise<void> {
    if (this.pending?.key === key && this.pending.own === this.count) {
      return this.pending.done;
    }
    const own = ++this.count;
    const done = load(() => own === this.count);
    const settled = () => {
      if (this.pending?.own === own) this.pending = undefined;
    };
    this.pending = { key, own, done };
    done.then(settled, settled);
    return done;
  }
}

/**
 * Which reason to open a namespace file counts, where the list is read again before the file opens:
 * an upload, a new scan, the first load. Only the latest reason opens its file, and a file picked
 * from the list overrules every reason still waiting for the list. A new scan's file opens as the
 * same server's, so that ticks stay, also when the scan dialog asks for it again meanwhile.
 */
export class OpenIntents {
  private count = 0;
  private rescan?: string;

  /** A new reason; the result says, once the list is read, whether it still counts. */
  next(): () => boolean {
    const own = ++this.count;
    return () => own === this.count;
  }

  /** Whether no newer reason or pick came since now, without being a reason itself. */
  unchanged(): () => boolean {
    const own = this.count;
    return () => own === this.count;
  }

  /** A scan the user watched made `id`: a reason, and `id` opens as a new scan, whichever way it opens. */
  scanned(id: string): () => boolean {
    this.rescan = id;
    return this.next();
  }

  /** The user picked a file from the list: reasons still waiting lapse, and no file is a new scan. */
  pick(): void {
    this.count++;
    this.rescan = undefined;
  }

  /** Whether `id` opens as a new scan of the open file's server. */
  isRescan(id: string): boolean {
    return this.rescan === id;
  }

  /** `id` opened, or failed to: it is no new scan any more. */
  done(id: string): void {
    if (this.rescan === id) {
      this.rescan = undefined;
    }
  }
}

/** The pick while its list still has it: a search that takes it out drops it, as nobody sees it any more. */
export function stillListed<T extends { id: unknown }>(picked: T | undefined, list: readonly { id: unknown }[]): T | undefined {
  return picked && list.some(item => String(item.id) === String(picked.id)) ? picked : undefined;
}
