import { Injectable } from '@angular/core';

import { Handover } from './pending-file';

/**
 * Hands a new file to the editor page: an uploaded file that needs fixing, a copy of an entry, or a
 * library from a namespace file. It is for the editor that opens next, so that it never shows up
 * later in place of a newer file.
 */
@Injectable({ providedIn: 'root' })
export class PendingFileService extends Handover {}
