import { Component, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import type { IManagedObject } from '@c8y/client';
import { CoreModule, ModalService, Status } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import { type Config, getAt } from '../generated/config-builder';
import { type PointSource, withNewDevice } from '../shared/add-device';
import { type Installed, changedKeys, deviceBefore } from '../shared/file-changes';
import type { FileCheckOptions } from '../shared/file-checks';
import { addPoint, addressSummary } from '../shared/form-model';
import { deviceTypeInForce, isGrouped } from '../shared/in-force';
import { type DeviceState, type LastValue, deviceState, emptyData, lastValuesOf } from '../shared/last-values';
import { isCompactForm } from '../shared/layout';
import type { KnownLibrary, LibraryCatalog } from '../shared/libraries';
import { exportPointList } from '../shared/point-list';
import { type PointView, contextOf, deviceLine, lookupOf, pointView } from '../shared/point-views';
import { deviceRows, libraryRefs, namespaceTable, removalText, withLibraryRef, withNewPoints, withScannedPoints, withoutPoints } from '../shared/points-model';
import { deviceIds, deviceReads } from '../shared/scan-points';
import { type FieldProblem } from '../shared/validation';
import { AddDeviceDrawerComponent } from './drawers/add-device.drawer';
import { AddPointsDrawerComponent } from './drawers/add-points.drawer';
import { ConnectorSettingsDrawerComponent } from './drawers/connector-settings.drawer';
import { DeviceSettingsDrawerComponent } from './drawers/device-settings.drawer';
import { EditorDrawersService } from './drawers/editor-drawer';
import { PointDrawerComponent } from './drawers/point.drawer';
import { FormState } from './form-parts';
import { type DeviceEntry, DeviceLineComponent, DeviceListComponent, DeviceTabsComponent } from './points/devices.component';
import { hostWidth } from './points/host-width';
import { LAST_VALUES_PROVIDERS, LastValuesService } from './points/last-values.service';
import { type OpenPoint, PointsTableComponent } from './points/points-table.component';
import { saveCsv } from './points/save-csv';

/** From this many devices on, a list on the left replaces the tabs (design.md "Layout"). */
const LIST_FROM = 6;
let nextPanelId = 0;

/**
 * The form view of a connector file, points first (design.md "Layout"): the devices as tabs or,
 * from six on, a list; the selected device's line; its points table; and a point, Connector
 * settings, Device settings and Add device in bottom drawers. A compact form shows the list as a
 * select (design.md "Small screens"). It shows `config` and gives each edit to `write` as a whole
 * new configuration, which the editor writes into the file's text.
 */
@Component({
  selector: 'tdot-connector-form',
  imports: [CoreModule, DeviceTabsComponent, DeviceListComponent, DeviceLineComponent, PointsTableComponent],
  providers: [FormState, LastValuesService, ...LAST_VALUES_PROVIDERS],
  host: { class: 'd-block' },
  template: `
    <div class="d-flex a-i-center gap-8 m-b-8">
      @if (many()) {
        <strong>{{ devices().length }} {{ 'devices' | translate }}</strong>
      }
      <button type="button" class="btn btn-default btn-sm m-l-auto" (click)="openConnectorSettings()">
        <i c8yIcon="cog"></i> {{ 'Connector settings' | translate }}
        @if (connectorError()) {
          <i class="text-danger m-l-4" c8yIcon="exclamation-circle" role="img" [attr.aria-label]="'Has problems' | translate"></i>
        }
      </button>
    </div>

    @if (!devices().length) {
      <div class="text-center p-24">
        <p class="text-muted">{{ 'No devices yet' | translate }}</p>
        <button type="button" class="btn btn-primary" (click)="openAddDevice()"><i c8yIcon="plus-circle"></i> {{ 'Add device' | translate }}</button>
      </div>
    } @else {
      <div class="d-flex gap-16 a-i-start">
        @if (many() && !compact()) {
          <!-- Another file's devices start without a filter. -->
          @for (f of [file()]; track f) {
            <tdot-device-list class="flex-no-shrink" style="width: 260px; max-height: 75vh" [devices]="entries()" [selected]="selected()" (select)="selectDevice($event)" (add)="openAddDevice()" />
          }
        }
        <div class="flex-grow min-width-0">
          @if (!many()) {
            <tdot-device-tabs [devices]="entries()" [selected]="selected()" [panelId]="devicePanelId" (select)="selectDevice($event)" (add)="openAddDevice()" />
          } @else if (compact()) {
            <div class="d-flex a-i-center gap-8">
              <div class="c8y-select-wrapper flex-grow min-width-0">
                <select class="form-control" [attr.aria-label]="'Device' | translate" (change)="selectDevice(+$any($event.target).value)">
                  @for (d of entries(); track d.index) {
                    <option [value]="d.index" [selected]="d.index === selected()">
                      {{ d.name || ('Device' | translate) + ' ' + (d.index + 1) }} ({{ d.points }}){{ d.disabled ? ' · ' + ('Disabled' | translate) : '' }}{{ d.error ? ' !' : '' }}
                    </option>
                  }
                </select>
              </div>
              <button type="button" class="btn btn-default btn-sm" (click)="openAddDevice()"><i c8yIcon="plus-circle"></i> {{ 'Add device' | translate }}</button>
            </div>
          }
          <!-- With tabs, the selected device's tab panel. -->
          <div
            [id]="devicePanelId"
            [attr.role]="many() ? null : 'tabpanel'"
            [attr.aria-labelledby]="many() ? null : devicePanelId + '-tab-' + selected()"
          >
            <tdot-device-line
              class="d-block m-t-8"
              [address]="line().address"
              [details]="line().details"
              [state]="deviceStates()?.get(selected())"
              [error]="deviceError()"
              (edit)="openDeviceSettings()"
            />
            <!-- Another file's points start without a search, a kind filter or an announcement. -->
            @for (f of [file()]; track f) {
              <tdot-points-table
                [rows]="views()"
                [of]="deviceName() || ('Device' | translate) + ' ' + (selected() + 1)"
                [deviceKey]="deviceKey()"
                [revision]="revision()"
                [protocol]="protocol()"
                [errorKeys]="errorKeys()"
                [changedKeys]="changedKeys()"
                [lastValues]="lastValues()"
                [valuesRead]="valuesRead()"
                [confirmRemove]="confirmRemove"
                (open)="openPoint($event)"
                (add)="addPointHere()"
                (addFrom)="addPointsFrom($event)"
                (exportPoints)="exportList($event)"
              />
            }
          </div>
        </div>
      </div>
    }
  `,
})
export class ConnectorFormComponent {
  private readonly drawers = inject(EditorDrawersService);
  private readonly modal = inject(ModalService);
  private readonly live = inject(LastValuesService);
  readonly state = inject(FormState);
  readonly table = viewChild(PointsTableComponent);

  readonly config = input.required<Config>();
  readonly problems = input<readonly FieldProblem[]>([], { alias: 'errors' });
  /** The point libraries devices may reference; without it, the form shows no inherited points. */
  readonly catalog = input<LibraryCatalog>();
  /** The gateway, when the host knows it: last values and device states show only with one. */
  readonly gateway = input<IManagedObject>();
  /** Which file this is: with another one, its first device shows, with no point selected. */
  readonly file = input<string>();
  /** Changes when the text was replaced from outside the form. */
  readonly revision = input(0);
  /** The file's name without `.toml`. */
  readonly fileName = input('');
  /** How the host checks the file, so that the drawers check their copy the same way. */
  readonly checkOptions = input<FileCheckOptions>();
  /** Whether the user may add repository entries, for Save as library. */
  readonly canAddEntries = input(false);
  /** On a gateway's tab: what the gateway has, for the marks of what is not installed yet. */
  readonly installed = input<Installed>();
  /** Writes an edit into the file; resolves with whether it went in. */
  readonly write = input.required<(config: Config) => Promise<boolean>>();
  /** Add device's Save as library created this library in the repository. */
  readonly libraryCreated = output<KnownLibrary>();

  readonly devicePanelId = `tdot-device-panel-${nextPanelId++}`;
  private readonly width = hostWidth();
  /** Too narrow for the device list beside the table. */
  readonly compact = computed(() => isCompactForm(this.width()));
  readonly selected = signal(0);
  /** Changes with the device shown, also when one before it went away. */
  readonly deviceKey = computed(() => `${this.selected()}/${this.devices().length}`);
  /** The data types the server reports, by node, for points set with Browse. */
  readonly serverTypes = signal<ReadonlyMap<string, string>>(new Map());

  readonly protocol = this.state.protocol;
  readonly devices = computed<Config[]>(() => (Array.isArray(this.config()['device']) ? this.config()['device'] : []));
  readonly many = computed(() => this.devices().length >= LIST_FROM);
  readonly grouped = computed(() => isGrouped(this.config()));
  readonly device = computed<Config>(() => this.devices()[this.selected()] ?? {});
  readonly deviceName = computed(() => String(this.device()['name'] ?? ''));
  readonly deviceType = computed(() => deviceTypeInForce(this.config(), this.selected(), this.catalog()).value);
  readonly line = computed(() => deviceLine(this.config(), this.selected(), this.catalog()));
  readonly rows = computed(() => deviceRows(this.config(), this.selected(), this.catalog()));
  readonly views = computed<PointView[]>(() =>
    this.rows().map(row => pointView(row, contextOf(this.config(), this.selected(), row), this.protocol(), this.grouped()))
  );
  /** The names of the devices the gateway's file has: they change when an install adds one. */
  private readonly installedNames = computed(() => {
    const devices = this.installed()?.config['device'];
    return Array.isArray(devices) ? devices.map(d => String(d['name'] ?? '')).join('\n') : '';
  });
  /** The rows of the points with changes that are not installed yet. */
  readonly changedKeys = computed(() => changedKeys(this.installed()?.changes ?? [], this.selected()));
  /** Rows whose own point has a problem. */
  readonly errorKeys = computed(() => {
    const paths = [...this.state.errors().keys()];
    return new Set(this.rows().filter(r => r.path && paths.some(p => p === r.path || p.startsWith(`${r.path}/`))).map(r => r.key));
  });
  /** A problem in a field of Device settings: the device's, not its points'. */
  readonly deviceError = computed(() => {
    const device = `/device/${this.selected()}`;
    return [...this.state.errors().keys()].some(p => (p === device || p.startsWith(`${device}/`)) && !p.startsWith(`${device}/point`));
  });
  readonly connectorError = computed(() =>
    [...this.state.errors().keys()].some(p => ['/connector', '/mqtt', '/connection'].some(t => p === t || p.startsWith(`${t}/`)) || p === '')
  );

  /** The device states the tabs and list show, with a gateway. */
  readonly deviceStates = computed<ReadonlyMap<number, DeviceState> | undefined>(() => {
    if (!this.gateway()) {
      return undefined;
    }
    const data = this.live.data();
    const known = this.live.known();
    const states = new Map<number, DeviceState>();
    this.devices().forEach((d, i) => {
      const name = String(d['name'] ?? '');
      if (known.has(name) || data.has(name)) {
        states.set(i, deviceState(known.get(name) ?? true, data.get(name) ?? emptyData()));
      }
    });
    return states;
  });
  readonly entries = computed<DeviceEntry[]>(() => {
    const errors = [...this.state.errors().keys()];
    const states = this.deviceStates();
    return this.devices().map((device, index) => ({
      index,
      name: String(device['name'] ?? ''),
      address: addressSummary(this.protocol(), device['protocol_address']) ?? '',
      points: deviceRows(this.config(), index, this.catalog()).length,
      error: errors.some(p => p.startsWith(`/device/${index}/`) || p === `/device/${index}`),
      disabled: device['enabled'] === false,
      state: states?.get(index),
    }));
  });
  /** The shown device's last values by row key, with a gateway. */
  readonly lastValues = computed<ReadonlyMap<string, readonly LastValue[]> | undefined>(() => {
    if (!this.gateway()) {
      return undefined;
    }
    const data = this.live.data().get(this.deviceName()) ?? emptyData();
    const values = new Map<string, LastValue[]>();
    for (const view of this.views()) {
      const ctx = contextOf(this.config(), this.selected(), view);
      values.set(view.key, lastValuesOf(lookupOf(ctx, view.point, view.kinds, this.deviceType(), this.protocol()), data));
    }
    return values;
  });

  /** The kinds the shown device's values were read for: for the others, the table doesn't say that there are none. */
  readonly valuesRead = computed(() => this.live.read().get(this.deviceName()));

  readonly confirmRemove = async (keys: string[]): Promise<boolean> => {
    const rows = this.rows().filter(r => keys.includes(r.key));
    const own = rows.filter(r => !r.inherited);
    const d = this.selected();
    return (
      own.length > 0 &&
      (await this.modal
        .confirm(own.length === 1 ? gettext('Delete point?') : gettext('Delete points?'), removalText(rows, this.deviceName() || 'the device'), Status.DANGER, {
          ok: gettext('Delete'),
          cancel: gettext('Cancel'),
        })
        .then(ok => ok !== false)
        .catch(() => false)) &&
      (await this.write()(withoutPoints(this.config(), d, own.map(r => r.index!))))
    );
  };

  constructor() {
    this.state.bind({
      config: () => this.config(),
      problems: () => this.problems(),
      apply: next => void this.write()(next),
    });
    // Another file opens on its first device, unless there is one to open (below).
    effect(() => {
      this.file();
      untracked(() => this.selected.set(0));
    });
    // A device that went away: the last one shows.
    effect(() => {
      const count = this.devices().length;
      untracked(() => {
        if (this.selected() >= count) {
          this.selected.set(Math.max(0, count - 1));
        }
      });
    });
    // Another file starts over.
    effect(() => {
      this.file();
      this.serverTypes.set(new Map());
    });
    // With a gateway: the shown device's values, and the states of the others, at most six at a time.
    effect(() => {
      const names = this.devices().map(d => String(d['name'] ?? ''));
      this.live.watch(this.gateway(), names, this.devices().length ? this.deviceName() : undefined);
    });
    // A device just installed: the gateway registers it some seconds later.
    effect(() => {
      if (this.installedNames()) {
        untracked(() => this.live.installed());
      }
    });
  }

  selectDevice(index: number): void {
    this.selected.set(index);
  }

  openPoint({ key, from }: OpenPoint): void {
    this.showPoint({ config: this.config(), key, keys: this.table()?.keys() ?? [] }, from);
  }

  addPointHere(): void {
    const key = `own:${Array.isArray(this.device()['point']) ? this.device()['point'].length : 0}`;
    this.showPoint({ config: addPoint(this.config(), this.selected()), key, isNew: true });
  }

  /** Add points from the nodes of a namespace file (Browse server), a library or a list. */
  async addPointsFrom(source: PointSource): Promise<void> {
    const d = this.selected();
    let added: string | undefined;
    const result = await this.drawers.open(AddPointsDrawerComponent, {
      source,
      protocol: this.protocol(),
      of: this.deviceName(),
      rows: this.rows(),
      refs: libraryRefs(this.config(), d),
      catalog: this.catalog(),
      ...(source === 'server' ? this.browseServer(d) : {}),
      returnFocus: () => (added ? this.table()?.focusPoints(added) : this.table()?.focusAdd()),
    });
    if (!result) {
      return;
    }
    const before = new Set(this.rows().map(r => r.key));
    const next =
      'library' in result
        ? withLibraryRef(this.config(), d, result.library)
        : result.namespaces
          ? withScannedPoints(this.config(), d, result.points, result.namespaces)
          : withNewPoints(this.config(), d, result.points);
    if (await this.write()(next)) {
      added = deviceRows(next, d, this.catalog()).find(r => !before.has(r.key))?.key;
      if (added) {
        this.table()?.reveal(added);
      }
    }
  }

  /**
   * Browse server for device `d`: its server's namespace files first, and what it reads and the IDs
   * it has. On a gateway's tab the gateway can scan it once its file there has the device.
   */
  private browseServer(d: number): Partial<AddPointsDrawerComponent> {
    const name = this.deviceName();
    const endpoint = getAt(this.config(), `/device/${d}/protocol_address/endpoint`);
    return {
      endpoints: endpoint ? [String(endpoint)] : [],
      gateway: this.gateway(),
      ...this.scanTarget(d, name),
      reads: deviceReads(this.config(), d, this.catalog()),
      ids: deviceIds(this.config(), d, this.catalog()),
      table: namespaceTable(this.config(), d),
      names: { config: this.config(), device: d, deviceType: this.deviceType(), protocol: this.protocol(), deviceName: name || undefined },
    };
  }

  /**
   * Whether the gateway's file has device `d`, by its name or its address as an unsent rename keeps it,
   * and the name a scan finds it by there.
   */
  private scanTarget(d: number, name = String(getAt(this.config(), `/device/${d}/name`) ?? '')): { installed: boolean; scanDevice?: string } {
    const installed = this.installed()?.config;
    const before = installed && deviceBefore(installed, this.config(), d);
    if (before === undefined) {
      return { installed: false, scanDevice: name || undefined };
    }
    return { installed: true, scanDevice: String(getAt(installed, `/device/${before}/name`) ?? '') || name || undefined };
  }

  /** The point's drawer; closed, the focus goes to the row it showed last, or back to Add points. */
  private showPoint(point: Pick<PointDrawerComponent, 'config' | 'key'> & Partial<PointDrawerComponent>, from: OpenPoint['from'] = 'points'): void {
    const d = this.selected();
    const installed = this.installed();
    const before = installed && deviceBefore(installed.config, this.config(), d);
    let shown: string | undefined;
    void this.drawers.open(PointDrawerComponent, {
      ...point,
      kind: 'connector',
      checkOptions: this.checkOptions(),
      catalog: this.catalog(),
      device: d,
      gateway: this.gateway(),
      installed: installed && before !== undefined ? deviceRows(installed.config, before, this.catalog()) : undefined,
      installedName: this.scanTarget(d).scanDevice,
      serverTypes: this.serverTypes,
      valuesOf: key => this.lastValues()?.get(key) ?? [],
      write: config => this.write()(config),
      shows: key => (shown = key),
      returnFocus: () => (shown ? this.table()?.focusPoints(shown, from) : this.table()?.focusAdd()),
    });
  }

  exportList(keys: readonly string[]): void {
    const rows = this.rows().filter(r => keys.includes(r.key));
    const text = exportPointList(this.protocol(), rows.map(r => ({ point: r.point, kinds: r.kinds })));
    saveCsv(`${[this.fileName(), this.deviceName()].filter(Boolean).join('-') || 'points'}.csv`, text);
  }

  async openConnectorSettings(): Promise<void> {
    const result = await this.drawers.open(ConnectorSettingsDrawerComponent, {
      config: this.config(),
      kind: 'connector',
      checkOptions: this.checkOptions(),
      catalog: this.catalog(),
      fileName: this.fileName(),
    });
    if (result) {
      this.state.edit(() => result);
    }
  }

  async openDeviceSettings(): Promise<void> {
    const result = await this.drawers.open(DeviceSettingsDrawerComponent, {
      config: this.config(),
      kind: 'connector',
      checkOptions: this.checkOptions(),
      catalog: this.catalog(),
      index: this.selected(),
    });
    if (result) {
      this.state.edit(() => result);
    }
  }

  async openAddDevice(): Promise<void> {
    const result = await this.drawers.open(AddDeviceDrawerComponent, {
      host: this.gateway() ? 'tab' : 'management',
      config: this.config(),
      fileName: this.fileName(),
      catalog: this.catalog(),
      gatewayId: this.gateway()?.id,
      gatewayName: this.gateway()?.['name'],
      canAddEntries: this.canAddEntries(),
    });
    if (!result) {
      return;
    }
    if (result.library) {
      this.libraryCreated.emit(result.library);
    }
    const index = this.devices().length;
    this.state.edit(config => withNewDevice(config, result.device));
    this.selectDevice(index);
  }
}
