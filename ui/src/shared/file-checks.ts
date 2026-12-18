/**
 * The editor's checks of one file, for the editor page and a gateway's OT connectors tab: the
 * schema of its kind, the protocol a saved library must keep, the point libraries a connector file
 * references, with what a point's method address needs from them, what each address must name, the
 * grouping, reporting and series names its points end up with, the conditions of alarms and events,
 * and the alarms on the devices' connections.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */
import { type Config, METHOD_ADDRESS_KEYS, getAt } from '../generated/config-builder';
import { addressProblems, besideAddressFields, libraryAddressProblems } from './address-check';
import { connectionAlarmProblems } from './connection-alarm';
import { type LibraryCatalog, badReferences, resolveDevice } from './libraries';
import { groupingProblems, libraryGroupingProblems } from './grouping-check';
import type { FileKind } from './naming';
import { metaFindings } from './point-meta';
import { refusedAfterPatch } from './point-switch';
import { type PointRow, deviceRows, libraryRows } from './points-model';
import { libraryReportProblems, reportProblems } from './report-check';
import { seriesProblems } from './series-check';
import { type FieldProblem, type ValidationResult, describePointer, validateConnectorFile, validateLibraryFile } from './validation';

export interface FileChecks extends ValidationResult {
  /** Problems that do not block saving or installing, but need a look first. */
  warnings: FieldProblem[];
}

export interface FileCheckOptions {
  /** The libraries a connector file may reference; without it, references are not checked. */
  catalog?: LibraryCatalog;
  /** For a library whose type is fixed: the protocol the type names. */
  protocol?: string;
  /**
   * On a gateway's tab, a library name none of the catalog knows is a warning: a package can
   * install libraries the plugin doesn't know. A path stays a problem.
   */
  unknownLibrariesAsWarnings?: boolean;
}

export function checkFile(kind: FileKind, text: string, options: FileCheckOptions = {}): FileChecks {
  if (kind === 'library') {
    const result = validateLibraryFile(text);
    if (!result.config) {
      return { ...result, warnings: [] };
    }
    const meta = metaProblems(result.config, libraryRows(result.config));
    const grouping = libraryGroupingProblems(result.config);
    const report = libraryReportProblems(result.config);
    return {
      ...result,
      fields: [...result.fields, ...protocolProblems(result.config, options.protocol), ...libraryAddressProblems(result.config, result.fields), ...grouping.fields, ...report.fields, ...meta.fields],
      warnings: [...methodWarnings(result.config), ...grouping.warnings, ...report.warnings, ...meta.warnings],
    };
  }
  const result = validateConnectorFile(text);
  if (!result.config) {
    return { ...result, warnings: [] };
  }
  const config = result.config;
  const bad = options.catalog ? badReferences(config, options.catalog) : [];
  const asWarning = (b: { path: boolean }) => !!options.unknownLibrariesAsWarnings && !b.path;
  const devices: Config[] = Array.isArray(config['device']) ? config['device'] : [];
  const meta = metaProblems(config, devices.flatMap((device, d) => (device?.['enabled'] !== false && hasAlarmsOrEvents(device) ? deviceRows(config, d, options.catalog) : [])));
  const grouping = groupingProblems(config, options.catalog);
  const report = reportProblems(config, options.catalog);
  const series = seriesProblems(config, options.catalog);
  const connection = connectionAlarmProblems(config, options.catalog);
  const methods = options.catalog ? [...methodProblems(config, options.catalog), ...accessProblems(config, options.catalog)] : [];
  const address = addressProblems(config, options.catalog, [...result.fields, ...methods]);
  return {
    ...result,
    fields: [
      ...besideAddressFields(result.fields, address.fields),
      ...nameClashes(config),
      ...bad.filter(b => !asWarning(b)).map(b => b.problem),
      ...methods,
      ...address.fields,
      ...grouping.fields,
      ...report.fields,
      ...series.fields,
      ...meta.fields,
      ...connection.fields,
    ],
    warnings: [...bad.filter(asWarning).map(b => b.problem), ...address.warnings, ...grouping.warnings, ...report.warnings, ...series.warnings, ...meta.warnings, ...connection.warnings],
  };
}

/**
 * A device whose name an earlier device of the file has, a disabled one's included (contract §3.3):
 * the connector refuses the whole file, as both would publish to one child device.
 */
function nameClashes(config: Config): FieldProblem[] {
  const devices: Config[] = Array.isArray(config['device']) ? config['device'] : [];
  const seen = new Set<string>();
  const problems: FieldProblem[] = [];
  devices.forEach((device, d) => {
    const name = device?.['name'];
    if (typeof name !== 'string') {
      return;
    }
    if (seen.has(name)) {
      const path = `/device/${d}/name`;
      problems.push({ path, message: 'The file has a device of that name', label: describePointer(config, path) });
    }
    seen.add(name);
  });
  return problems;
}

/** Whether a point of the device declares an alarm or event itself: most files need no second look. */
function hasAlarmsOrEvents(device: Config): boolean {
  const points: Config[] = Array.isArray(device?.['point']) ? device['point'] : [];
  return points.some(p => p?.['meta']?.['alarm'] !== undefined || p?.['meta']?.['event'] !== undefined);
}

/**
 * The alarms and events of the file's own points: a condition without its value and a delay that is
 * no duration are problems, and one that the flows skip otherwise, or that is never or always raised,
 * a warning. A point that patches a library's is read as the device gets it, for its value's type,
 * and only what this file declares counts. What is switched off is left out, as in the connectors.
 */
function metaProblems(config: Config, rows: readonly PointRow[]): { fields: FieldProblem[]; warnings: FieldProblem[] } {
  const fields: FieldProblem[] = [];
  const warnings: FieldProblem[] = [];
  for (const row of rows) {
    for (const { path: at, message, blocks } of row.path && !row.disabled ? metaFindings(row.point) : []) {
      const path = `${row.path}${at}`;
      if (getAt(config, path) !== undefined) {
        (blocks ? fields : warnings).push({ path, message, label: describePointer(config, path) });
      }
    }
  }
  return { fields, warnings };
}

/** A library whose type is fixed must keep the protocol its type and path name. */
function protocolProblems(config: Config, fixed: string | undefined): FieldProblem[] {
  const protocol = config['library']?.protocol;
  if (!fixed || protocol === undefined || protocol === fixed) {
    return [];
  }
  const path = '/library/protocol';
  return [{ path, message: `must stay "${fixed}": the library's type and its folder on gateways name it`, label: describePointer(config, path) }];
}

/**
 * Whether a point has an OPC UA method's address, and only the libraries can tell if it is a
 * method: it sets no access, and no datatype or mode, which a method can't have. The shared check
 * reports the other points.
 */
function dependsOnLibraries(point: Config | undefined): boolean {
  const address = point?.['address'];
  return (
    !!address &&
    typeof address === 'object' &&
    METHOD_ADDRESS_KEYS.some(key => key in address) &&
    ['access', 'datatype', 'mode'].every(key => point?.[key] === undefined)
  );
}

/**
 * Method addresses on a device's points that patch no method point of its libraries (contract
 * §3.4): the connector refuses the whole file. Nothing for a device that lists a library the
 * plugin doesn't know, which could have the method.
 */
function methodProblems(config: Config, catalog: LibraryCatalog): FieldProblem[] {
  const protocol = config['connector']?.protocol;
  if (protocol !== 'opcua' || !Array.isArray(config['device'])) {
    return [];
  }
  return (config['device'] as Config[]).flatMap((device, d) => {
    // Without libraries, the shared check has reported it.
    if (!Array.isArray(device?.['points_from']) || !device['points_from'].length || !Array.isArray(device['point'])) {
      return [];
    }
    const points = (device['point'] as Config[]).map((point, p) => ({ point, p })).filter(({ point }) => dependsOnLibraries(point));
    if (!points.length) {
      return [];
    }
    const { inherited, missing } = resolveDevice({ ...device, point: [] }, protocol, catalog);
    if (missing.length) {
      return [];
    }
    const methods = new Set(inherited.filter(i => i.point['access'] === 'call_method').map(i => i.point['id']));
    return points
      .filter(({ point }) => !methods.has(point['id']))
      .flatMap(({ point, p }) =>
        METHOD_ADDRESS_KEYS.filter(key => key in point['address']).map(key => {
          const path = `/device/${d}/point/${p}/address/${key}`;
          return { path, message: 'applies only to a call_method point', label: describePointer(config, path) };
        })
      );
  });
}

/**
 * A device's points that make a method of a library's value, or a value of its method, and keep
 * something of the library's that the connector then refuses, with the whole file (contract §3.1
 * and §3.4). A point with an address of its own can make a value of a method, which has nothing
 * else; a method can't have the data type of a value.
 */
function accessProblems(config: Config, catalog: LibraryCatalog): FieldProblem[] {
  const protocol = config['connector']?.protocol;
  if (typeof protocol !== 'string' || !Array.isArray(config['device'])) {
    return [];
  }
  return (config['device'] as Config[]).flatMap((device, d) => {
    const own: Config[] = Array.isArray(device?.['points_from']) && Array.isArray(device['point']) ? device['point'] : [];
    if (!own.some(point => point?.['access'] !== undefined)) {
      return [];
    }
    const { inherited, missing } = resolveDevice({ ...device, point: [] }, protocol, catalog);
    const points = new Map(inherited.map(i => [i.point['id'], i.point]));
    return own.flatMap((point, p) => {
      const library = points.get(point?.['id']);
      const as = point?.['access'] === 'call_method' ? 'method' : 'value';
      const kept = library && point['access'] !== undefined ? refusedAfterPatch(protocol, library, point, as) : undefined;
      // A library the plugin doesn't know can replace the address, too.
      if (!kept || (kept === 'address' && missing.length)) {
        return [];
      }
      const path = `/device/${d}/point/${p}/access`;
      const message =
        as === 'value'
          ? "needs its own node ID: the library's point is a method"
          : kept === 'address'
            ? "needs its own method address: the library's point is a value"
            : 'cannot be "call_method": the library\'s point is a value';
      return [{ path, message, label: describePointer(config, path) }];
    });
  });
}

/**
 * A method address without access in a library, as a warning: the point can patch a method point of
 * a library that a device lists before this one, which the library can't know.
 */
function methodWarnings(config: Config): FieldProblem[] {
  if (config['library']?.protocol !== 'opcua' || !Array.isArray(config['point'])) {
    return [];
  }
  return (config['point'] as Config[]).flatMap((point, p) => {
    const path = `/point/${p}/access`;
    return dependsOnLibraries(point) ? [{ path, message: 'is not set; a method address needs "call_method"', label: describePointer(config, path) }] : [];
  });
}
