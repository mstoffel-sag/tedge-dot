/**
 * A new file on its way to the editor page. PendingFileService (pending-file.service.ts) is its one
 * place in the app.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import type { FileKind } from './naming';

export interface PendingFile {
  kind: FileKind;
  /** The file name, without `.toml`. */
  fileName: string;
  text?: string;
  /** The entry's name, description and device type; the name defaults to the file name. */
  name?: string;
  description?: string;
  deviceType?: string;
  /** For a copy: the name of the entry it was made from. */
  copyOf?: string;
  /** For a new library from a namespace file: the file, whose nodes the editor shows at once. */
  browse?: string;
}

/** One file on its way to the editor that opens next, which takes it; one that opens for a saved entry drops it. */
export class Handover {
  private pending?: PendingFile;

  hand(file: PendingFile): void {
    this.pending = file;
  }

  /** The file, if one was handed; it goes with this call. */
  take(): PendingFile | undefined {
    const file = this.pending;
    this.pending = undefined;
    return file;
  }
}
