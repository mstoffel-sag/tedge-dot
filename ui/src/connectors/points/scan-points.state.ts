import { Injectable, Provider, computed, signal } from '@angular/core';

import type { Config } from '../../generated/config-builder';
import type { LibraryCatalog } from '../../shared/libraries';
import type { NamespaceIndex } from '../../shared/namespace-file';
import { type PointChange, checkedIds, keptIn, rekeyed, scanTable } from '../../shared/namespace-points';
import { NO_NAMES, type NamesContext, type PointNames, type RowNames, pointNames, previewOf, rowNames, usedNames } from '../../shared/new-point-names';
import { MovedPoint, type ReadPoint, TickedPoint, idProblems, readNodes } from '../../shared/scan-points';
import type { NewPoint } from './new-points.component';
import { ScanChoiceState } from './scan-choice.component';

/**
 * What nodes of a namespace file become (design.md of browse-server-drawer, D2 and D12): the chosen
 * file, the ticked keys, the IDs and the meta the user changed. Browse server and Add device provide
 * one each, so that the same nodes give the same points in both, and Add device's Points step
 * finds its ticks again after Library.
 */
@Injectable()
export class ScanPointsState extends ScanChoiceState {
  readonly selection = signal<ReadonlyMap<string, PointChange>>(new Map());
  /** The meta the user gave, by key: null for none. Without, a point is set up as suggested. */
  readonly metas = signal<ReadonlyMap<string, Config | null>>(new Map());
  /** The IDs the user gave, by key: apart from the ticks, so that typing one leaves the tree's checkboxes alone. */
  readonly ids = signal<ReadonlyMap<string, string>>(new Map());
  /** The points the device or library reads already, and the IDs it has, with what to say. */
  readonly reads = signal<readonly ReadPoint[]>([]);
  readonly taken = signal<ReadonlyMap<string, string>>(new Map());
  /** The device's or library's namespace table, in whose numbering Add writes the addresses. */
  readonly table = signal<readonly string[] | undefined>(undefined);
  /** The file and device the points go to, which name them; the host sets it. */
  private readonly names = signal<{ context: NamesContext; catalog?: LibraryCatalog } | undefined>(undefined);
  /** The points made for the last ticks, by key, kept while their key, ID and meta stay. */
  private made = new Map<string, TickedPoint>();

  /** The nodes read already, by point key, with their note. */
  readonly read = computed(() => {
    const index = this.index();
    return index ? readNodes(index, this.reads()) : new Map<string, string>();
  });
  /** The ticked keys in tree order, with their proposed IDs. */
  private readonly keys = computed(() => {
    const index = this.index();
    return index ? checkedIds(index, this.selection()) : [];
  });
  /** The new points in tree order; what each becomes is suggested from the node, not from a changed ID. */
  readonly points = computed<TickedPoint[]>(() => {
    const index = this.index();
    if (!index) {
      return [];
    }
    const metas = this.metas();
    const ids = this.ids();
    const before = this.made;
    const made = new Map<string, TickedPoint>();
    const points = this.keys().map(({ key, id }) => {
      const given = ids.get(key);
      const meta = metas.get(key);
      const kept = before.get(key);
      const point = kept?.sameAs(index, id, given, meta) ? kept : new TickedPoint(index, key, id, given, meta);
      made.set(key, point);
      return point;
    });
    this.made = made;
    return points;
  });
  /** The table Add writes with: the device's or library's, and what the ticked points need, in tree order. */
  private readonly destination = computed(() => {
    const index = this.index();
    const table = this.table();
    return index && table ? scanTable(index, this.keys().map(k => k.key), table) : undefined;
  });
  /** The new points with their addresses as Add writes them: in the numbering of the table, if there is one. */
  readonly shown = computed<NewPoint[]>(() => {
    const to = this.destination();
    const from = this.namespaces();
    if (!to) {
      return this.points();
    }
    const table = [...to];
    return this.points().map(p => new MovedPoint(p, from, table));
  });
  readonly problems = computed(() => idProblems(this.points(), this.taken()));
  readonly namespaces = computed(() => this.index()?.file.namespaces ?? []);

  /** What names the points: the host's file and device, else defaults of the protocol. */
  readonly context = computed<NamesContext>(() => this.names()?.context ?? { config: {}, protocol: this.protocol() });
  /** The series and parameter keys the device has already. */
  private readonly used = computed(() => {
    const names = this.names();
    return names ? usedNames(names.context, names.catalog) : NO_NAMES;
  });
  /** The names of each point, made once for it in a context. */
  private readonly cache = computed(() => {
    this.context();
    return new WeakMap<TickedPoint, PointNames>();
  });
  /**
   * The names of the points by key, with those used twice. Of more than CHECKED points, only those the
   * user changed are compared: making every point of a large folder would stall the tree's tick.
   */
  readonly rows = computed<ReadonlyMap<string, RowNames>>(() => {
    const points = this.points();
    const compared = points.length <= CHECKED ? points : points.filter(p => p.meta !== undefined);
    return rowNames(compared.map(p => ({ key: p.key, id: p.id, names: this.namesOf(p) })), this.used());
  });
  /** The rows that keep Add disabled, with why: their ID, or a name the flows would skip. */
  readonly toFix = computed<ReadonlyMap<string, string>>(() => {
    const fix = new Map(this.problems());
    for (const [key, row] of this.rows()) {
      if (row.error && !fix.has(key)) {
        fix.set(key, row.error);
      }
    }
    return fix;
  });
  /** The rows with a warning. */
  readonly warned = computed<ReadonlySet<string>>(() => new Set([...this.rows()].filter(([, row]) => row.warnings > 0).map(([key]) => key)));
  /** What Add creates in Cumulocity, of the first CHECKED points: made only while Preview shows. */
  readonly preview = computed(() =>
    previewOf(
      this.context(),
      this.points()
        .slice(0, CHECKED)
        .map(p => ({ id: p.id, point: p.point, scanned: p.scanned }))
    )
  );

  /** The names of a point the rows don't compare: of a large folder, or an inherited point shown with a table's numbering. */
  rowOf(point: NewPoint): RowNames {
    const row = this.rows().get(point.key);
    if (row) {
      return row;
    }
    const names = pointNames(this.context(), point.point);
    return { lines: names.lines, warnings: names.lines.filter(l => l.warning).length, ...(names.error ? { error: names.error } : {}) };
  }

  private namesOf(point: TickedPoint): PointNames {
    const cache = this.cache();
    let names = cache.get(point);
    if (!names) {
      names = pointNames(this.context(), point.point);
      cache.set(point, names);
    }
    return names;
  }

  /** The file and device the points go to, which their names and the checks read. */
  nameFor(context: NamesContext, catalog?: LibraryCatalog): void {
    this.names.set({ context, catalog });
  }

  /** Ticks from the tree: a point no longer ticked loses what the user changed at it. */
  select(next: ReadonlyMap<string, PointChange>): void {
    this.selection.set(next);
    this.metas.set(onlyIn(this.metas(), next));
    this.ids.set(onlyIn(this.ids(), next));
  }

  setId(key: string, id: string): void {
    this.ids.update(ids => new Map(ids).set(key, id));
  }

  /** The point as the user changed it: its meta is kept by key, whatever its address. */
  edit(key: string, point: Config): void {
    this.metas.update(m => new Map(m).set(key, point['meta'] ?? null));
  }

  remove(key: string): void {
    const next = new Map(this.selection());
    next.delete(key);
    this.select(next);
  }

  /** The new points as the file gets them. */
  result(): Config[] {
    return this.points().map(p => p.point);
  }

  protected override opened(index: NamespaceIndex | undefined, before: NamespaceIndex | undefined): void {
    // The ticks, IDs and meta go with the point at the same address in the new scan.
    const moved = index && before ? keptIn(before, index, this.selection().keys()) : new Map<string, string>();
    this.selection.set(rekeyed(this.selection(), moved));
    this.ids.set(rekeyed(this.ids(), moved));
    this.metas.set(rekeyed(this.metas(), moved));
  }
}

/** Points whose names are all compared, and that Preview shows at most. */
const CHECKED = 5000;

/** The entries whose key is ticked; the same map when all are. */
function onlyIn<T>(map: ReadonlyMap<string, T>, ticked: ReadonlyMap<string, unknown>): ReadonlyMap<string, T> {
  return [...map.keys()].every(k => ticked.has(k)) ? map : new Map([...map].filter(([k]) => ticked.has(k)));
}

/** A drawer's ScanPointsState, which its choice of the namespace file uses too. */
export const SCAN_POINTS_PROVIDERS: Provider[] = [ScanPointsState, { provide: ScanChoiceState, useExisting: ScanPointsState }];

