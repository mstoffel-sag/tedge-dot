/**
 * Uploading an existing connector file or point library: what the file becomes in the repository,
 * and whether it can be added as it is.
 */
import { type Config, parseToml } from '../generated/config-builder';
import { checkFile } from './file-checks';
import { type KnownLibrary, LibraryCatalog, badReferences } from './libraries';
import { type FileKind, type ManagedFile, connectorFile, isValidConnectorName, isValidName, isValidProtocol, libraryFile, normalizeName } from './naming';
import type { FieldProblem } from './validation';

export type UploadStatus = 'ready' | 'problems' | 'syntax' | 'not-connector' | 'bad-name';

export interface UploadCheck {
  /** The uploaded file's own name. */
  source: string;
  /** The file name on gateways: the uploaded name without `.toml`. */
  fileName: string;
  status: UploadStatus;
  /** Why the file is not ready, for people; empty when it is. */
  reason: string;
  /** What the file is, as far as its content tells: a library has a [library] table. */
  kind: FileKind;
  /** What the file becomes, once its kind and (for a library) protocol are known. */
  file?: ManagedFile;
}

/**
 * Checks one uploaded file the way the editor checks a file before saving. Warnings don't keep it
 * from being added. With a catalog, the point libraries a connector file names are looked up as the
 * editor does: a path, or a name no library of its protocol has, is a problem. Without one (the
 * libraries could not be read), only a path is.
 */
export function checkUpload(source: string, text: string, catalog?: LibraryCatalog): UploadCheck {
  const fileName = normalizeName(source);
  const connector = checkFile('connector', text, { catalog });
  // A file that does not parse tells it by its table headers, so it still opens in the right editor.
  const isLibrary = connector.config
    ? connector.config['library'] !== undefined && connector.config['connector'] === undefined
    : /^\s*\[\s*library\s*\]/m.test(text) && !/^\s*\[\s*connector\s*\]/m.test(text);
  const kind: FileKind = isLibrary ? 'library' : 'connector';
  const badName = {
    source,
    fileName,
    kind,
    status: 'bad-name' as const,
    reason: 'The file name may only use letters, digits, ".", "_" and "-", and must start with a letter or digit.',
  };
  if (!isValidName(fileName)) {
    return badName;
  }
  if (connector.syntax) {
    return { source, fileName, kind, status: 'syntax', reason: `Syntax error on line ${connector.syntax.line}: ${connector.syntax.message}` };
  }
  const config = connector.config ?? {};

  if (config['connector'] === undefined && config['library'] !== undefined) {
    const protocol = config['library']?.protocol;
    if (typeof protocol !== 'string' || !isValidProtocol(protocol)) {
      return { source, fileName, kind: 'library', status: 'problems', reason: 'The [library] table names no protocol.' };
    }
    const file = libraryFile(protocol, fileName);
    const library = checkFile('library', text);
    if (library.fields.length) {
      return { source, fileName, kind: file.kind, file, status: 'problems', reason: problemText(library.fields) };
    }
    return { source, fileName, kind: file.kind, file, status: 'ready', reason: '' };
  }
  if (config['connector'] === undefined) {
    return { source, fileName, kind, status: 'not-connector', reason: 'This file has neither a [connector] nor a [library] table.' };
  }
  if (!isValidConnectorName(fileName)) {
    return { ...badName, reason: 'A connector file name may not start with "points.", which point libraries use.' };
  }
  const file = connectorFile(fileName);
  const fields = catalog ? connector.fields : [...connector.fields, ...pathReferences(config)];
  if (fields.length) {
    return { source, fileName, kind: file.kind, file, status: 'problems', reason: problemText(fields) };
  }
  return { source, fileName, kind: file.kind, file, status: 'ready', reason: '' };
}

/** References that are paths, which need no catalog to be refused. */
function pathReferences(config: Config): FieldProblem[] {
  return badReferences(config, new LibraryCatalog([]))
    .filter(b => b.path)
    .map(b => b.problem);
}

/**
 * The libraries among checked uploads that are ready to be added, so that connector files of the
 * same upload may reference them.
 */
export function uploadedLibraries(checks: readonly { check: UploadCheck; text: string }[]): KnownLibrary[] {
  return checks.flatMap(({ check, text }) => {
    if (check.status !== 'ready' || check.file?.kind !== 'library' || !check.file.protocol) {
      return [];
    }
    let config: Config | undefined;
    try {
      config = parseToml(text);
    } catch {
      config = undefined;
    }
    return [{ protocol: check.file.protocol, name: check.file.name, source: 'repository' as const, config }];
  });
}

function problemText(fields: { label: string; message: string }[]): string {
  const n = fields.length;
  return `${n} ${n === 1 ? 'problem' : 'problems'}, for example ${fields[0].label}: ${fields[0].message}`;
}

/** Whether a file that is not ready can still be fixed in the editor. */
export function canOpenInEditor(check: UploadCheck): boolean {
  return check.status === 'problems' || check.status === 'syntax' || check.status === 'bad-name';
}
