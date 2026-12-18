import { Component, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import type { IManagedObject } from '@c8y/client';
import { CoreModule, ModalService, Status } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import { protocolInfo, type Config } from '../generated/config-builder';
import type { PointSource } from '../shared/add-device';
import { type Installed, changedKeys } from '../shared/file-changes';
import type { FileCheckOptions } from '../shared/file-checks';
import { addLibraryPoint } from '../shared/form-model';
import { type LibraryUser, endpointsOf, scanInstalled } from '../shared/namespace-match';
import { exportPointList } from '../shared/point-list';
import { type PointView, contextOf, pointView } from '../shared/point-views';
import { libraryRows, namespaceTable, removalText, withNewLibraryPoints, withScannedPoints, withoutLibraryPoints } from '../shared/points-model';
import { libraryIds, libraryReads } from '../shared/scan-points';
import { type FieldProblem } from '../shared/validation';
import { AddPointsDrawerComponent } from './drawers/add-points.drawer';
import { EditorDrawersService } from './drawers/editor-drawer';
import { LibrarySettingsDrawerComponent } from './drawers/library-settings.drawer';
import { PointDrawerComponent } from './drawers/point.drawer';
import { FormState } from './form-parts';
import { type OpenPoint, PointsTableComponent } from './points/points-table.component';
import { saveCsv } from './points/save-csv';

/**
 * The form view of a point library (contract §3.4): its points in the points table and the
 * point's drawer, as a connector file shows a device's, without devices, a connection line or last
 * values; its `[library]` settings in Library settings, a bottom drawer. It gives each edit to
 * `write` as a whole new configuration, which the editor writes into the file's text.
 */
@Component({
  selector: 'tdot-library-form',
  imports: [CoreModule, PointsTableComponent],
  providers: [FormState],
  host: { class: 'd-block' },
  template: `
    <div class="d-flex a-i-center gap-8 m-b-8">
      <i c8yIcon="book" class="text-muted"></i>
      <span>{{ line() }}</span>
      <button type="button" class="btn btn-default btn-sm m-l-auto" (click)="openSettings()">
        <i c8yIcon="cog"></i> {{ 'Library settings' | translate }}
        @if (settingsError()) {
          <i class="text-danger m-l-4" c8yIcon="exclamation-circle" role="img" [attr.aria-label]="'Has problems' | translate"></i>
        }
      </button>
    </div>
    <!-- Another library's points start without a search, a kind filter or an announcement. -->
    @for (f of [file()]; track f) {
      <tdot-points-table
        [rows]="views()"
        [of]="fileName() ? fileName() + '.toml' : ('this library' | translate)"
        [revision]="revision()"
        [protocol]="protocol()"
        [inLibrary]="true"
        [errorKeys]="errorKeys()"
        [changedKeys]="changedKeys()"
        [confirmRemove]="confirmRemove"
        (open)="openPoint($event)"
        (add)="addPointHere()"
        (addFrom)="addPointsFrom($event)"
        (exportPoints)="exportList($event)"
      />
    }
    @if (!views().length) {
      <p class="text-muted p-8">{{ 'A library needs at least one point.' | translate }}</p>
    }
  `,
})
export class LibraryFormComponent {
  private readonly drawers = inject(EditorDrawersService);
  private readonly modal = inject(ModalService);
  readonly state = inject(FormState);
  readonly table = viewChild(PointsTableComponent);

  readonly config = input.required<Config>();
  readonly problems = input<readonly FieldProblem[]>([], { alias: 'errors' });
  /** Whether the protocol can no longer change: once the library is saved, its type names it. */
  readonly protocolFixed = input(false);
  /** Which file this is: with another one, the table starts over. */
  readonly file = input<string>();
  /** Changes when the text was replaced from outside the form. */
  readonly revision = input(0);
  /** The file's name without `.toml`. */
  readonly fileName = input('');
  /** How the host checks the file, so that Library settings check their copy the same way. */
  readonly checkOptions = input<FileCheckOptions>();
  /** On a gateway's tab: what the gateway has, for the marks of what is not installed yet. */
  readonly installed = input<Installed>();
  /** On a gateway's tab: the gateway, and its devices that use the library, for Browse. */
  readonly gateway = input<IManagedObject>();
  readonly users = input<readonly LibraryUser[]>([]);
  /** Writes an edit into the file; resolves with whether it went in. */
  readonly write = input.required<(config: Config) => Promise<boolean>>();
  /** A namespace file whose nodes Browse server shows at once, as Create library asks. */
  readonly browse = input<string>();
  /** Browse server opened for `browse`: the host drops it, so that it opens once. */
  readonly browsed = output<void>();

  /** The data types the server reports, by node, for points set with Browse. */
  readonly serverTypes = signal<ReadonlyMap<string, string>>(new Map());

  readonly protocol = this.state.protocol;
  readonly library = computed<Config>(() => this.config()['library'] ?? {});
  /** "OPC UA · Type pump-v2 · Version 1.2". */
  readonly line = computed(() => {
    const lib = this.library();
    return [
      this.protocol() ? protocolInfo(this.protocol()).label : 'No protocol',
      lib['type'] ? `Type ${lib['type']}` : undefined,
      lib['version'] ? `Version ${lib['version']}` : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
  });
  readonly rows = computed(() => libraryRows(this.config()));
  readonly views = computed<PointView[]>(() => this.rows().map(row => pointView(row, contextOf(this.config(), undefined, row), this.protocol(), false)));
  /** The rows of the points with changes that are not installed yet. */
  readonly changedKeys = computed(() => changedKeys(this.installed()?.changes ?? [], undefined));
  readonly errorKeys = computed(() => {
    const paths = [...this.state.errors().keys()];
    return new Set(this.rows().filter(r => r.path && paths.some(p => p === r.path || p.startsWith(`${r.path}/`))).map(r => r.key));
  });
  /** A problem outside the points: Library settings show it. */
  readonly settingsError = computed(() => [...this.state.errors().keys()].some(p => !p.startsWith('/point/')));

  readonly confirmRemove = async (keys: string[]): Promise<boolean> => {
    const rows = this.rows().filter(r => keys.includes(r.key));
    return (
      rows.length > 0 &&
      (await this.modal
        .confirm(rows.length === 1 ? gettext('Delete point?') : gettext('Delete points?'), removalText(rows, 'the library'), Status.DANGER, {
          ok: gettext('Delete'),
          cancel: gettext('Cancel'),
        })
        .then(ok => ok !== false)
        .catch(() => false)) &&
      (await this.write()(withoutLibraryPoints(this.config(), rows.map(r => r.index!))))
    );
  };

  constructor() {
    this.state.bind({
      config: () => this.config(),
      problems: () => this.problems(),
      apply: next => void this.write()(next),
    });
    // Another library starts over.
    effect(() => {
      this.file();
      this.serverTypes.set(new Map());
    });
    effect(() => {
      const browse = this.browse();
      if (browse) {
        untracked(() => {
          this.browsed.emit();
          void this.addPointsFrom('server', browse);
        });
      }
    });
  }

  openPoint({ key, from }: OpenPoint): void {
    this.showPoint({ config: this.config(), key, keys: this.table()?.keys() ?? [] }, from);
  }

  addPointHere(): void {
    const key = `own:${Array.isArray(this.config()['point']) ? this.config()['point'].length : 0}`;
    this.showPoint({ config: addLibraryPoint(this.config()), key, isNew: true });
  }

  /** Add points from the nodes of a namespace file (Browse server), or a list. */
  async addPointsFrom(source: PointSource, fileId?: string): Promise<void> {
    let added: string | undefined;
    const users = this.users();
    const result = await this.drawers.open(AddPointsDrawerComponent, {
      source: source === 'server' ? 'server' : 'list',
      protocol: this.protocol(),
      of: this.fileName(),
      rows: this.rows(),
      taken: 'Already in the library',
      ...(source === 'server'
        ? {
            endpoints: endpointsOf(users),
            gateway: this.gateway(),
            scanDevice: users.length === 1 ? users[0].name : undefined,
            installed: scanInstalled(users),
            ofLibrary: true,
            reads: libraryReads(this.config()),
            ids: libraryIds(this.config()),
            table: namespaceTable(this.config(), undefined),
            fileId,
            names: { config: this.config(), protocol: this.protocol(), deviceType: this.config()['library']?.type },
          }
        : {}),
      returnFocus: () => (added ? this.table()?.focusPoints(added) : this.table()?.focusAdd()),
    });
    if (result && 'points' in result) {
      const key = `own:${Array.isArray(this.config()['point']) ? this.config()['point'].length : 0}`;
      const next = result.namespaces ? withScannedPoints(this.config(), undefined, result.points, result.namespaces) : withNewLibraryPoints(this.config(), result.points);
      if (await this.write()(next)) {
        added = key;
        this.table()?.reveal(key);
      }
    }
  }

  /** The point's drawer; closed, the focus goes to the row it showed last, or back to Add points. */
  private showPoint(point: Pick<PointDrawerComponent, 'config' | 'key'> & Partial<PointDrawerComponent>, from: OpenPoint['from'] = 'points'): void {
    const installed = this.installed();
    let shown: string | undefined;
    void this.drawers.open(PointDrawerComponent, {
      ...point,
      kind: 'library',
      checkOptions: this.checkOptions(),
      gateway: this.gateway(),
      libraryDevices: this.users(),
      installed: installed && libraryRows(installed.config),
      serverTypes: this.serverTypes,
      write: config => this.write()(config),
      shows: key => (shown = key),
      returnFocus: () => (shown ? this.table()?.focusPoints(shown, from) : this.table()?.focusAdd()),
    });
  }

  exportList(keys: readonly string[]): void {
    const rows = this.rows().filter(r => keys.includes(r.key));
    const text = exportPointList(this.protocol(), rows.map(r => ({ point: r.point, kinds: r.kinds })));
    saveCsv(`${this.fileName() || 'points'}.csv`, text);
  }

  async openSettings(): Promise<void> {
    const result = await this.drawers.open(LibrarySettingsDrawerComponent, {
      config: this.config(),
      kind: 'library',
      checkOptions: this.checkOptions(),
      fileName: this.fileName(),
      protocolFixed: this.protocolFixed(),
    });
    if (result) {
      this.state.edit(() => result);
    }
  }
}
