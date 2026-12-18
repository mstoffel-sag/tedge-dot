import { Component, OnInit, computed, inject, signal } from '@angular/core';
import type { IManagedObject } from '@c8y/client';
import { CoreModule } from '@c8y/ngx-components';

import type { Config } from '../../generated/config-builder';
import type { PointSource } from '../../shared/add-device';
import type { LibraryCatalog } from '../../shared/libraries';
import type { NamesContext } from '../../shared/new-point-names';
import { type ParsedList, leaveOutTaken, parsePointList } from '../../shared/point-list';
import { type PointRow, libraryClashes, libraryRows } from '../../shared/points-model';
import type { ReadPoint } from '../../shared/scan-points';
import { FormInputComponent, type InputOption } from '../form-parts';
import { type NewPoint, NewPointsComponent, PointListFieldComponent } from '../points/new-points.component';
import { SCAN_POINTS_PROVIDERS, ScanPointsComponent, ScanPointsState } from '../points/scan-points.component';
import { DRAWER_COLUMNS, DrawerFrameComponent } from './drawer-parts';
import { EditorDrawer } from './editor-drawer';

/**
 * What Add points gives back: a library to reference, the points of a list, or the points of a
 * namespace file with the file's namespace table, in whose numbering their addresses are.
 */
export type NewPoints = { library: string } | { points: Config[]; namespaces?: string[] };

/**
 * Add points to a device or library from the nodes of a namespace file (Browse server), a point
 * library or a pasted list, as the Points step of Add device does (design.md "Add points"; D1 of
 * browse-server-drawer). Nothing is in the file before Add, which the form then writes as one
 * edit. Nothing replaces a point: a row whose ID the device has is left out or must change.
 */
@Component({
  selector: 'tdot-add-points',
  imports: [CoreModule, DrawerFrameComponent, FormInputComponent, NewPointsComponent, PointListFieldComponent, ScanPointsComponent],
  providers: SCAN_POINTS_PROVIDERS,
  host: { style: 'display: contents' },
  template: `
    <tdot-drawer-frame [title]="source === 'server' ? 'Browse server' : 'Add points'" [subtitle]="of" [buttons]="false">
      @if (source === 'server') {
        <tdot-scan-points [gateway]="gateway" [device]="scanDevice" [installed]="installed" [ofLibrary]="ofLibrary" />
      } @else if (source === 'list') {
        <tdot-point-list-field [protocol]="protocol" [(text)]="text" [parsed]="parsed()" />
      } @else if (options().length) {
        <div class="row d-flex flex-wrap">
          <tdot-input
            [label]="'Point library' | translate"
            kind="choice"
            [options]="options()"
            [value]="library()"
            [placeholder]="'Choose a library' | translate"
            [hint]="library() ? undefined : ('Required' | translate)"
            [columns]="columns"
            (valueChange)="library.set($any($event))"
          />
        </div>
        @if (points().length) {
          <tdot-new-points [protocol]="protocol" [points]="points()" [notes]="notes()" />
        }
      } @else {
        <p class="text-muted">{{ (refs.length ? 'The device uses every point library of this protocol.' : 'No point library of this protocol.') | translate }}</p>
      }

      <ng-container footer>
        <button type="button" class="btn btn-default" (click)="cancel()">{{ 'Cancel' | translate }}</button>
        <button type="button" class="btn btn-primary" [disabled]="!ready()" (click)="add()">
          {{ 'Add' | translate }}
          @if (count(); as n) {
            {{ n }} {{ (n === 1 ? 'point' : 'points') | translate }}
          }
        </button>
      </ng-container>
    </tdot-drawer-frame>
  `,
})
export class AddPointsDrawerComponent extends EditorDrawer<NewPoints> implements OnInit {
  private readonly scan = inject(ScanPointsState);
  // initialState
  source: PointSource = 'list';
  protocol = '';
  /** The device, or the library's file, the points go to. */
  of = '';
  /** The points it has, with the inherited ones. */
  rows: readonly PointRow[] = [];
  /** The libraries the device references already. */
  refs: readonly string[] = [];
  catalog?: LibraryCatalog;
  /** What the reason at a row with a taken id says. */
  taken = 'Already on the device';
  // initialState of Browse server
  /** The servers whose namespace files come first: the device's, or those of the library's devices. */
  endpoints: readonly string[] = [];
  /** On a gateway's tab: the gateway, which can scan. */
  gateway?: IManagedObject;
  /** The device a scan starts with: the open one, or the only one that uses the library. */
  scanDevice?: string;
  /** Whether the gateway's file has `scanDevice`, which a scan needs. */
  installed = true;
  ofLibrary = false;
  /** What the device or library reads already. */
  reads: readonly ReadPoint[] = [];
  /** The IDs new points can't have, with the reason. */
  ids: ReadonlyMap<string, string> = new Map();
  /** The namespace table of the device or library, if it has one. */
  table?: readonly string[];
  /** The namespace file to open, in place of the newest of the servers. */
  fileId?: string;
  /** The file and device the points go to, which name them. */
  names?: NamesContext;

  readonly columns = DRAWER_COLUMNS;
  readonly library = signal<string | undefined>(undefined);
  readonly text = signal('');

  readonly options = computed<InputOption[]>(() =>
    (this.catalog?.names(this.protocol) ?? []).filter(n => !this.refs.includes(n)).map(n => ({ value: n, label: n }))
  );
  readonly points = computed<NewPoint[]>(() => {
    const name = this.library();
    const config = name ? this.catalog?.get(this.protocol, name)?.config : undefined;
    return config ? libraryRows(config).map(r => ({ key: r.key, base: r.point, point: r.point, editable: false })) : [];
  });
  /** What the library changes, for the ids the device has already. */
  readonly notes = computed(() => {
    const ids = new Set(this.points().map(p => p.point['id']));
    return new Map([...libraryClashes(this.rows)].filter(([id]) => ids.has(id)));
  });
  readonly parsed = computed<ParsedList>(() => {
    if (!this.text().trim()) {
      return { rows: [] };
    }
    const parsed = parsePointList(this.text(), this.protocol);
    return { ...parsed, rows: leaveOutTaken(parsed.rows, new Set(this.rows.map(r => r.id)), this.taken) };
  });
  /** The points of a scan Add takes, in its label, as the rows above can scroll out of view. */
  readonly count = computed(() => (this.source === 'server' ? this.scan.points().length : 0));
  /** Whether Add has something to add. The points of a scan are made at Add only: a folder can give 200 000. */
  readonly ready = computed(() => {
    if (this.source === 'server') {
      return this.scan.points().length > 0 && !this.scan.toFix().size;
    }
    if (this.source === 'library') {
      return !!this.library();
    }
    return this.parsed().rows.some(r => r.point);
  });

  /** What Add gives; undefined while there is nothing to add. */
  private toAdd(): NewPoints | undefined {
    if (this.source === 'server') {
      const points = this.scan.result();
      return points.length && !this.scan.toFix().size ? { points, namespaces: [...this.scan.namespaces()] } : undefined;
    }
    if (this.source === 'library') {
      const library = this.library();
      return library ? { library } : undefined;
    }
    const points = this.parsed().rows.flatMap(r => (r.point ? [r.point] : []));
    return points.length ? { points } : undefined;
  }

  ngOnInit(): void {
    if (this.source === 'server') {
      this.scan.configure(this.protocol, this.endpoints, this.gateway ? String(this.gateway.id) : undefined);
      this.scan.reads.set(this.reads);
      this.scan.taken.set(this.ids);
      this.scan.table.set(this.table);
      this.scan.nameFor(this.names ?? { config: {}, protocol: this.protocol, deviceName: this.of }, this.catalog);
      void this.scan.load(this.fileId);
    }
  }

  protected unapplied(): boolean {
    return !!this.library() || !!this.text().trim() || this.scan.selection().size > 0;
  }

  add(): void {
    const result = this.toAdd();
    if (result) {
      this.finish(result);
    }
  }
}
