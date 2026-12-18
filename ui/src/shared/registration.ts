/**
 * Registering a connector file in thin-edge.io's list of managed files.
 *
 * thin-edge.io's file plugin manages the files listed in
 * /etc/tedge/plugins/tedge-configuration-plugin.toml, and offers that list itself as the type
 * `tedge-configuration-plugin`. To add connector files and point libraries from Cumulocity, the UI
 * takes a snapshot of the list, appends a `[[files]]` entry per file, and sends it back.
 * thin-edge.io re-reads the list and then offers the new types.
 *
 * Declaring only ever appends: everything already in the file stays byte for byte, including
 * comments and entries this plugin knows nothing about. Removing the declaration of a file the
 * gateway doesn't have takes out that one entry, with the comment this plugin wrote above it, and
 * leaves the rest as it is.
 */
import { parse } from 'smol-toml';

import { type ManagedFile } from './naming';

/** The comment above each entry this plugin appends. */
const OWN_COMMENT = '# Added by the tedge-dot OT connectors plugin for Device Management';

/** One entry of the list, as thin-edge.io reads it. */
export interface RegisteredFile {
  path: string;
  /** The entry's type; thin-edge.io uses the path when the entry names none. */
  type: string;
}

export type RegistrationPlan =
  /** Every file is registered under its type already: nothing to send. */
  | { kind: 'registered' }
  /** A path, or a type, is taken by another entry: registering would clash. */
  | { kind: 'conflict'; path: string; type: string; message: string }
  /** Append `block` for `files`; `text` is the whole new list. */
  | { kind: 'append'; files: ManagedFile[]; block: string; text: string };

/** The entries of a tedge-configuration-plugin.toml. Throws when the text is not TOML. */
export function registeredFiles(text: string): RegisteredFile[] {
  const parsed = parse(text) as { files?: unknown };
  const files = Array.isArray(parsed.files) ? parsed.files : [];
  return files
    .filter((f): f is Record<string, unknown> => typeof f === 'object' && f !== null)
    .filter(f => typeof f['path'] === 'string')
    .map(f => {
      const path = f['path'] as string;
      // As thin-edge.io does: the path when the entry has no type; an empty type stays empty.
      const type = typeof f['type'] === 'string' ? f['type'] : path;
      return { path, type };
    });
}

/**
 * The block appended for `file`. A point library lives in a protocol folder that does not exist
 * until the first library arrives; thin-edge.io's file plugin creates it with the parent settings.
 */
export function registrationBlock(file: ManagedFile): string {
  return [
    OWN_COMMENT,
    '[[files]]',
    `path = '${file.path}'`,
    `type = '${file.type}'`,
    "user = 'tedge'",
    "group = 'tedge'",
    'mode = 0o644',
    ...(file.kind === 'library' ? ["parent_user = 'tedge'", "parent_group = 'tedge'", 'parent_mode = 0o755'] : []),
    '',
  ].join('\n');
}

/**
 * What registering `files` means for the list in `text`: the files not registered yet are
 * appended in one edit.
 *
 * Throws when the current list cannot be read, or when the appended text would not read back
 * with exactly the new entries (for example because the list is written in a form that an
 * appended table would break). In both cases nothing should be sent.
 */
export function planRegistration(text: string, files: readonly ManagedFile[]): RegistrationPlan {
  let entries: RegisteredFile[];
  try {
    entries = registeredFiles(text);
  } catch (e) {
    throw new Error(`The gateway's tedge-configuration-plugin.toml is not valid TOML: ${errorText(e)}`);
  }

  const missing: ManagedFile[] = [];
  for (const file of files) {
    const samePath = entries.find(e => e.path === file.path);
    if (samePath) {
      if (samePath.type === file.type) {
        continue;
      }
      return {
        kind: 'conflict',
        path: file.path,
        type: samePath.type,
        message: `${file.path} is already registered as the type "${samePath.type}".`,
      };
    }
    const sameType = entries.find(e => e.type === file.type);
    if (sameType) {
      return {
        kind: 'conflict',
        path: sameType.path,
        type: file.type,
        message: `The type "${file.type}" is already registered for ${sameType.path}.`,
      };
    }
    if (!missing.some(m => m.type === file.type)) {
      missing.push(file);
    }
  }
  if (!missing.length) {
    return { kind: 'registered' };
  }

  const block = missing.map(registrationBlock).join('\n');
  const separator = text === '' || text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  const next = text + separator + block;

  let after: RegisteredFile[];
  try {
    after = registeredFiles(next);
  } catch (e) {
    throw new Error(`An entry cannot be appended to this tedge-configuration-plugin.toml: ${errorText(e)}`);
  }
  const added = missing.every(m => after.filter(e => e.path === m.path && e.type === m.type).length === 1);
  if (after.length !== entries.length + missing.length || !added) {
    throw new Error('An entry cannot be appended to this tedge-configuration-plugin.toml: it does not read back.');
  }
  return { kind: 'append', files: missing, block, text: next };
}

export type RemovalPlan =
  /** The list has no entry of the file's type: nothing to send. */
  | { kind: 'absent' }
  /** The type is declared for another path, or more than once: this plugin didn't declare it so. */
  | { kind: 'conflict'; message: string }
  /** Take `block` out of the list; `text` is the whole new list. */
  | { kind: 'remove'; block: string; text: string };

/** A `[[files]]` table header, its key bare or quoted, with a comment after it or not. */
const FILES_HEADER = /^\s*\[\[\s*(?:files|"files"|'files')\s*\]\]\s*(#[^\r\n]*)?\s*$/;
/** Any table header: the end of the table before it. */
const TABLE_HEADER = /^\s*\[/;

/**
 * What removing the declaration of `file` means for the list in `text`: its one `[[files]]` entry
 * goes, with this plugin's comment right above it and one blank line, so that a list it was
 * appended to reads as it did before. Everything else stays byte for byte.
 *
 * Throws when the list cannot be read, or when the shorter text would not read back as the list
 * without exactly that entry (for example because the entry is written in another form). In both
 * cases nothing should be sent.
 */
export function planRemoval(text: string, file: ManagedFile): RemovalPlan {
  let parsed: Record<string, unknown>;
  try {
    parsed = parse(text) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`The gateway's tedge-configuration-plugin.toml is not valid TOML: ${errorText(e)}`);
  }
  const raw: unknown[] = Array.isArray(parsed['files']) ? parsed['files'] : [];
  const matches = raw.flatMap((f, i) => {
    const entry = f as Record<string, unknown> | null;
    if (typeof entry !== 'object' || entry === null || typeof entry['path'] !== 'string') {
      return [];
    }
    const type = typeof entry['type'] === 'string' ? entry['type'] : entry['path'];
    return type === file.type ? [{ index: i, path: entry['path'] }] : [];
  });
  if (!matches.length) {
    return { kind: 'absent' };
  }
  if (matches.length > 1 || matches[0].path !== file.path) {
    const paths = matches.map(m => m.path).join(', ');
    return { kind: 'conflict', message: `The type "${file.type}" is declared for ${paths}, not only for ${file.path}.` };
  }
  const index = matches[0].index;

  const cannot = new Error('The entry cannot be removed from this tedge-configuration-plugin.toml: it does not read back.');
  const lines = text.split('\n');
  const headers = lines.flatMap((line, i) => (FILES_HEADER.test(line) ? [i] : []));
  if (headers.length !== raw.length) {
    throw cannot;
  }
  const header = headers[index];
  // The entry's last key, before the next table: comments and blank lines after it belong to what follows.
  let end = header;
  for (let i = header + 1; i < lines.length && !TABLE_HEADER.test(lines[i]); i++) {
    const line = lines[i].trim();
    if (line && !line.startsWith('#')) {
      end = i;
    }
  }
  let start = header > 0 && lines[header - 1].trim() === OWN_COMMENT ? header - 1 : header;
  const block = lines.slice(start, end + 1).join('\n');
  // One blank line goes with the entry: the one before it, or else the one after it.
  if (start > 0 && lines[start - 1].trim() === '') {
    start--;
  } else if (end + 2 < lines.length && lines[end + 1].trim() === '') {
    end++;
  }
  const next = [...lines.slice(0, start), ...lines.slice(end + 1)].join('\n');

  let after: Record<string, unknown>;
  try {
    after = parse(next) as Record<string, unknown>;
  } catch {
    throw cannot;
  }
  const rest = raw.filter((_, i) => i !== index);
  const expected: Record<string, unknown> = { ...parsed, files: rest };
  if (!rest.length) {
    delete expected['files'];
  }
  if (!sameValue(after, expected)) {
    throw cannot;
  }
  return { kind: 'remove', block, text: next };
}

/** Whether two parsed TOML values are the same, whatever the order of their keys. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.toISOString() === b.toISOString();
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return (
      ka.length === kb.length &&
      ka.every((k, i) => k === kb[i] && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
    );
  }
  return Object.is(a, b);
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message.split('\n')[0] : String(e);
}
