import { Component, ElementRef, Injector, OnInit, type WritableSignal, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import type { IManagedObject } from '@c8y/client';
import { CoreModule } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import { SCHEMA, getAt, protocolInfo, setAt, type Config } from '../../generated/config-builder';
import { POLICIES } from '../../generated/form-options';
import { newKinds } from '../../shared/file-changes';
import { displayValue, exampleIn, extraKeys } from '../../shared/form-model';
import { type PointContext, deviceTypeInForce, hintFor, isGrouped, libraryValue, pollInterval, samplingInterval } from '../../shared/in-force';
import type { LastValue } from '../../shared/last-values';
import { type LibraryUser, endpointsOf, scanInstalled, serverTypeKey, withBrowsedNode } from '../../shared/namespace-match';
import { linkSecurity } from '../../shared/opcua-security';
import { type OverriddenAddress, libraryNamespaces, withBrowsedAddress, withOverriddenAddress } from '../../shared/override-address';
import { deprecatedMetaKeys, isMethod, kindsFromSamples, otherMetaKeys, publishesSamples, samplesByDefault } from '../../shared/point-meta';
import { NOTHING_TAKEN, readByError, switchAccess, switchReadBy, type Switched } from '../../shared/point-switch';
import { contextOf, durationText, readInterval, transmitOf } from '../../shared/point-views';
import { type PointRow, deviceRows, libraryRows, overridePoint } from '../../shared/points-model';
import { sameConfig } from '../../shared/toml-write';
import { canSubscribe, readByOf, valuesPerDay } from '../../shared/transmit';
import { FORM_COLUMNS, FormFieldComponent, FormInputComponent, FormSectionComponent, FormShapeComponent, FormState, type Inherited, type InputOption } from '../form-parts';
import { NodeBrowserComponent } from '../points/node-browser.component';
import { PointCardsComponent } from '../points/point-cards.component';
import { TransmitComponent } from '../points/transmit.component';
import { DrawerFrameComponent } from './drawer-parts';
import { SettingsDrawer } from './editor-drawer';

const POINT = SCHEMA.$defs.point.properties;
/** The point keys the drawer has fields for; others are listed under Also set. */
const FIELD_KEYS = [
  'id', 'datatype', 'unit', 'access', 'address', 'meta', 'subscribe', 'poll_interval', 'sampling_interval', 'report', 'grouping',
  'name', 'description', 'enabled', 'transform', 'map', 'mode', 'endianness', 'word_order', 'sample',
];
const ADVANCED_KEYS = ['name', 'enabled', 'description', 'transform', 'mode', 'endianness', 'word_order', 'sample', 'map', 'grouping/by', 'grouping/window'];
/** The key the drawer shows first, with Browse. */
const NODE_KEY = ['node_id'];
const READ_BY: InputOption[] = [
  { value: 'subscription', label: gettext('Subscription') },
  { value: 'cyclic', label: gettext('Cyclic read') },
];

/**
 * A point of a device or a library: On the device, Data reporting and Advanced on the left, In
 * Cumulocity on the right (design.md "The point's drawer"). It edits a copy of the file, as the
 * settings drawers do, and Apply writes the copy as one edit. The arrows follow the rows the table
 * showed when the drawer opened, and write the shown point's changes before they leave it. An
 * inherited point is shown read-only, with Override, which adds a point with its id to the copy.
 * Browse shows the namespace tree in place of the sections.
 */
@Component({
  selector: 'tdot-point-drawer',
  imports: [
    CoreModule,
    DrawerFrameComponent,
    FormFieldComponent,
    FormInputComponent,
    FormSectionComponent,
    FormShapeComponent,
    NodeBrowserComponent,
    PointCardsComponent,
    TransmitComponent,
  ],
  // Two fields to a row in each of the two columns.
  providers: [FormState, { provide: FORM_COLUMNS, useValue: 'col-xs-12 col-sm-6' }],
  host: { style: 'display: contents' },
  template: `
    <tdot-drawer-frame [title]="row()?.id || newPoint" [subtitle]="subtitle()" [stacked]="true" [buttons]="!browsing()" (cancel)="cancel()" (apply)="apply()">
      <ng-container header>
        @if (order().length > 1) {
          <!-- On the right, where they don't move with the length of the id. Not disabled at the
               ends: the focus stays on the arrow there. -->
          <div class="d-flex flex-no-shrink m-l-auto">
            <button type="button" class="btn btn-clean" [class.disabled]="!neighbour(-1)" [attr.aria-disabled]="!neighbour(-1)" [attr.aria-label]="'Previous point' | translate" (click)="move(-1)">
              <i c8yIcon="chevron-up"></i>
            </button>
            <button type="button" class="btn btn-clean" [class.disabled]="!neighbour(1)" [attr.aria-disabled]="!neighbour(1)" [attr.aria-label]="'Next point' | translate" (click)="move(1)">
              <i c8yIcon="chevron-down"></i>
            </button>
          </div>
          <span class="sr-only" aria-live="polite">{{ place() }}</span>
        }
      </ng-container>

      @if (browsing()) {
        <div role="region" tabindex="-1" style="outline: none" [attr.aria-label]="'Browse' | translate" #browseRegion>
          <p class="legend form-block">{{ 'Browse' | translate }}</p>
          <tdot-node-browser [protocol]="protocol()" [endpoints]="endpoints()" [ofLibrary]="device === undefined" [device]="scanDevice()" [installed]="device === undefined ? libraryInstalled() : !!installed" [gateway]="gateway" [method]="method()" [point]="row()?.point" [pointNamespaces]="addressNamespaces()" />
        </div>
      } @else {
        <!-- Another point gets new fields: none keeps what was typed for the last one. -->
        @for (shown of [current()]; track shown) {
          @if (row(); as r) {
            @if (r.inherited) {
              <div class="alert alert-info d-flex a-i-center" role="status">
                <span class="flex-grow"><i class="m-r-4" c8yIcon="book"></i>{{ 'From' | translate }} {{ r.library }}</span>
                <button type="button" class="btn btn-default btn-sm" (click)="override()">{{ 'Override' | translate }}</button>
              </div>
            } @else if (r.overrides) {
              <p class="text-muted small"><i class="m-r-4" c8yIcon="book"></i>{{ 'Overrides the point of' | translate }} {{ r.library }}</p>
            }
            <div class="row">
              <div class="col-xs-12 col-md-6">
                <p class="legend form-block" role="heading" aria-level="3">{{ 'On the device' | translate }}</p>
                <div class="row d-flex flex-wrap">
                  <tdot-field [path]="base() + '/id'" [label]="'Point' | translate" [readonly]="readonly()" columns="col-xs-12" />
                </div>
                @if (protocol() === 'opcua') {
                  <div class="row d-flex flex-wrap">
                    <tdot-field [path]="base() + '/address/node_id'" [example]="nodeExample" [readonly]="readonly()" columns="col-xs-12">
                      @if (!readonly()) {
                        <button type="button" class="btn btn-default" (click)="browse()" #browseButton>
                          <i c8yIcon="sitemap"></i> {{ 'Browse' | translate }}
                        </button>
                      }
                    </tdot-field>
                  </div>
                }
                <tdot-shape [base]="base() + '/address'" [schema]="info().address" [skip]="protocol() === 'opcua' ? nodeKey : []" [readonly]="readonly()" />
                <div class="row d-flex flex-wrap">
                  <tdot-field [path]="base() + '/datatype'" [label]="'Data type' | translate" kind="choice" [options]="datatypes" [readonly]="readonly()" [hint]="serverType()" />
                  <tdot-field [path]="base() + '/unit'" [label]="'Unit' | translate" [readonly]="readonly()" />
                  <tdot-field [path]="base() + '/access'" [label]="'Access' | translate" kind="choice" [options]="accesses" [readonly]="readonly()" />
                </div>

                @if (!method()) {
                  <p class="legend form-block" role="heading" aria-level="3">{{ 'Data reporting' | translate }}</p>
                  <div class="row d-flex flex-wrap">
                    @if (readBy() === 'received') {
                      <div class="col-xs-12 col-sm-6">
                        <p class="small text-medium m-b-4">{{ 'Read by' | translate }}</p>
                        <p>{{ 'Received' | translate }}</p>
                      </div>
                    } @else {
                      <tdot-input
                        [label]="'Read by' | translate"
                        kind="choice"
                        [options]="subscribable() ? readByOptions : cyclicOnly"
                        [value]="readBy()"
                        [error]="readByError()"
                        [readonly]="readonly() || !subscribable()"
                        (valueChange)="setReadBy($any($event))"
                      />
                      @if (readBy() === 'subscription') {
                        <tdot-field [path]="base() + '/sampling_interval'" [label]="'Sampling interval' | translate" [placeholder]="inherited().sampling" [hint]="inherited().samplingHint" [readonly]="readonly()" />
                      } @else {
                        <tdot-field [path]="base() + '/poll_interval'" [label]="'Cyclic read rate' | translate" [placeholder]="inherited().poll" [hint]="inherited().pollHint" [readonly]="readonly()" />
                      }
                    }
                    <tdot-transmit [base]="base()" [context]="context()" [grouped]="grouped()" [readonly]="readonly()" columns="col-xs-12 col-sm-6" />
                  </div>
                  @if (perDay(); as n) {
                    <p class="small text-muted">{{ 'Up to' | translate }} {{ n | number: '1.0-0' }} {{ 'values a day' | translate }}</p>
                  }
                }

                <tdot-section [key]="base() + '/advanced'" title="Advanced" [detail]="advancedOpen() ? '' : 'Name, scaling, value map, value mode'" [defaultOpen]="advancedOpen()">
                  <div class="row d-flex flex-wrap">
                    <tdot-field [path]="base() + '/name'" [label]="'Name' | translate" [readonly]="readonly()" />
                    <tdot-field [path]="base() + '/enabled'" [label]="'Enabled' | translate" kind="toggle" [fallback]="enabledByDefault()" [readonly]="readonly()" />
                    <tdot-field [path]="base() + '/description'" [label]="'Description' | translate" [readonly]="readonly()" columns="col-xs-12" />
                    <tdot-field [path]="base() + '/transform/multiplier'" [label]="'Multiplier' | translate" kind="number" [placeholder]="'1'" [readonly]="readonly()" />
                    <tdot-field [path]="base() + '/transform/offset'" [label]="'Offset' | translate" kind="number" [placeholder]="'0'" [readonly]="readonly()" />
                    @if (protocol() === 'modbus') {
                      <tdot-field [path]="base() + '/endianness'" [label]="'Byte order' | translate" kind="choice" [options]="byteOrders" [readonly]="readonly()" />
                      <tdot-field [path]="base() + '/word_order'" [label]="'Word order' | translate" kind="choice" [options]="byteOrders" [readonly]="readonly()" />
                    }
                    @if (!method()) {
                      <tdot-field [path]="base() + '/mode'" [label]="'Value mode' | translate" kind="choice" [options]="modes" [placeholder]="'As the device' | translate" [readonly]="readonly()" />
                    }
                    @if (grouped()) {
                      <tdot-field [path]="base() + '/sample'" [label]="'Publish samples' | translate" kind="toggle" [fallback]="samplesByDefault()" [hint]="samplesHint()" [readonly]="readonly()" />
                      <tdot-field [path]="base() + '/grouping/by'" [label]="'Group by' | translate" kind="choice" [options]="policies" [placeholder]="'As the device' | translate" [readonly]="readonly()" />
                      @if (state.value(base() + '/grouping/by') === 'frame') {
                        <tdot-field [path]="base() + '/grouping/window'" [label]="'Window' | translate" example="500ms" [readonly]="readonly()" />
                      }
                    }
                  </div>
                  @if (r.point['map'] !== undefined) {
                    <p class="small">{{ 'A value map is set. Edit it in the TOML view.' | translate }}</p>
                  }
                  @if (alsoSet().length) {
                    <p class="text-muted small">
                      {{ 'Also set, kept as is:' | translate }}
                      @for (k of alsoSet(); track k.key) {
                        <code class="m-r-4" [title]="k.deprecated ? ('Deprecated' | translate) : ''">{{ k.key }}@if (k.deprecated) { ({{ 'deprecated' | translate }})}</code>
                      }
                    </p>
                  }
                </tdot-section>
              </div>

              <div class="col-xs-12 col-md-6">
                <p class="legend form-block" role="heading" aria-level="3">{{ 'In Cumulocity' | translate }}</p>
                <tdot-point-cards
                  [base]="base()"
                  [point]="r.point"
                  [context]="context()"
                  [protocol]="protocol()"
                  [deviceType]="deviceType()"
                  [readonly]="readonly()"
                  [added]="added()"
                />
                @if (lastValues().length) {
                  <p class="small text-muted">
                    {{ 'Last value' | translate }}:
                    @for (v of lastValues(); track $index) {
                      <span class="m-r-8">{{ v.text }} @if (v.time) {<span>({{ v.time | c8yDate: 'mediumTime' }})</span>}</span>
                    }
                  </p>
                }
              </div>
            </div>
          }
        }
      }

      <ng-container footer>
        @if (browsing()) {
          <button type="button" class="btn btn-default" (click)="closeBrowse()">{{ 'Back' | translate }}</button>
          <button type="button" class="btn btn-primary" [disabled]="!browser()?.node()" (click)="useNode()">{{ 'Use node' | translate }}</button>
        }
      </ng-container>
    </tdot-drawer-frame>
  `,
})
export class PointDrawerComponent extends SettingsDrawer implements OnInit {
  private readonly injector = inject(Injector);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly browseRegion = viewChild<ElementRef<HTMLElement>>('browseRegion');
  private readonly browseButton = viewChild<ElementRef<HTMLElement>>('browseButton');
  readonly browser = viewChild(NodeBrowserComponent);

  // initialState
  /** The device's index in the file; undefined in a point library. */
  device?: number;
  /** The row to show, as the table keys it. */
  key = '';
  /** The point is new: `config` holds it already, the file doesn't. */
  isNew = false;
  /** The rows the table shows, in its order, which the arrows follow. */
  keys: readonly string[] = [];
  /** Writes the copy into the file as one edit; resolves with whether it went in. */
  write: (config: Config) => Promise<boolean> = () => Promise.resolve(false);
  /** Called with the shown row's key, once the row is in the file. */
  shows?: (key: string) => void;
  /** In a point library: the gateway's devices that use it. */
  libraryDevices: readonly LibraryUser[] = [];
  /** The gateway, when the host knows it: Browse opens the scans of its servers. */
  gateway?: IManagedObject;
  /** A row's last values, read as signals so that they stay live. */
  valuesOf?: (key: string) => readonly LastValue[];
  /** The device's rows in the installed file, for New on the cards; undefined: no marks. */
  installed?: readonly PointRow[];
  /** The name the gateway's file gives the device, which a scan finds it by, also after an unsent rename. */
  installedName?: string;
  /** The data types the server reports for nodes taken with Browse, by node (serverTypeKey). */
  serverTypes: WritableSignal<ReadonlyMap<string, string>> = signal(new Map());

  readonly newPoint = gettext('New point');
  readonly nodeKey = NODE_KEY;
  readonly nodeExample = exampleIn(protocolInfo('opcua').address?.properties?.node_id?.description);
  readonly datatypes = POINT.datatype.enum as string[];
  readonly accesses = POINT.access.enum as string[];
  readonly byteOrders = POINT.endianness.enum as string[];
  readonly modes = POINT.mode.enum as string[];
  readonly policies = POLICIES.map(p => p.id);
  readonly readByOptions = READ_BY;
  readonly cyclicOnly = READ_BY.slice(1);

  readonly current = signal('');
  readonly order = signal<readonly string[]>([]);
  readonly browsing = signal(false);
  /** The copy as it was when the point was shown: what Cancel goes back to. */
  private readonly start = signal<Config>({});
  /** The key the shown row has in the file: an override has its new key only once it is written. */
  private readonly fileKey = signal('');
  /** The server's data type of a node taken with Browse and not applied yet, and the node's key. */
  private readonly pickedType = signal<{ key: string; type: string } | undefined>(undefined);
  /** What a switch of Access or Read by took out of the shown point, for a switch back before Apply. */
  private taken = NOTHING_TAKEN;
  private busy = false;

  readonly protocol = this.state.protocol;
  readonly info = computed(() => protocolInfo(this.protocol()));
  readonly grouped = computed(() => this.device !== undefined && isGrouped(this.copy()));
  readonly rows = computed(() => (this.device === undefined ? libraryRows(this.copy()) : deviceRows(this.copy(), this.device, this.catalog)));
  readonly row = computed(() => this.rows().find(r => r.key === this.current()));
  readonly context = computed<PointContext>(() => {
    const row = this.row();
    return row ? contextOf(this.copy(), this.device, row) : { config: this.copy(), device: this.device, point: {} };
  });
  readonly readonly = computed(() => !!this.row()?.inherited);
  readonly deviceType = computed(() => (this.device === undefined ? this.copy()['library']?.type : deviceTypeInForce(this.copy(), this.device, this.catalog).value));
  /** The servers Browse looks for: the device's, or those of the devices that use the library. */
  readonly endpoints = computed<readonly string[]>(() => {
    const endpoint = this.device === undefined ? undefined : getAt(this.copy(), `/device/${this.device}/protocol_address/endpoint`);
    return this.device === undefined ? endpointsOf(this.libraryDevices) : endpoint ? [String(endpoint)] : [];
  });
  /** The device Browse would scan: the point's, or the only one that uses the library. */
  readonly scanDevice = computed<string | undefined>(() => {
    if (this.device !== undefined) {
      return (this.installed ? this.installedName : undefined) ?? (String(getAt(this.copy(), `/device/${this.device}/name`) ?? '') || undefined);
    }
    return this.libraryDevices.length === 1 ? this.libraryDevices[0].name : undefined;
  });
  /** In a library: whether a scan can find the only device that uses it, not one in an unsent change only. */
  readonly libraryInstalled = computed(() => scanInstalled(this.libraryDevices));
  /** The namespace table the address is numbered in: the library's while an override keeps its address. */
  readonly addressNamespaces = computed<string[] | undefined>(() => {
    const row = this.row();
    const inherited = !!row?.library && row.own?.['address'] === undefined;
    const table: unknown = inherited
      ? this.catalog?.get(this.protocol(), row.library!)?.config?.['library']?.namespaces
      : getAt(this.copy(), this.namespacesPath());
    return Array.isArray(table) ? table.map(String) : undefined;
  });
  readonly subtitle = computed(() => {
    const device = this.device === undefined ? undefined : getAt(this.copy(), `/device/${this.device}/name`);
    return [device, this.row()?.address].filter(Boolean).join(' · ');
  });
  /** Where the fields read: the own point's path, or where an override of an inherited one would go. */
  private readonly scope = computed<{ config: Config; base: string }>(() => {
    const row = this.row();
    const config = this.copy();
    if (!row || row.path) {
      return { config, base: row?.path ?? '' };
    }
    const base = `/device/${this.device}/point/${(getAt(config, `/device/${this.device}/point`) ?? []).length}`;
    return { config: setAt(config, base, row.point), base };
  });
  readonly base = computed(() => this.scope().base);
  readonly method = computed(() => isMethod(this.row()?.point));
  readonly readBy = computed(() => readByOf(this.protocol(), this.row()?.point ?? {}));
  readonly subscribable = computed(() => canSubscribe(this.protocol(), this.row()?.point ?? {}));
  /** The intervals the point gets when its own fields are empty: a subscription then samples at the point's own poll interval. */
  readonly inherited = computed(() => {
    const context = this.context();
    const poll = pollInterval({ ...context, point: {} });
    const sampling = samplingInterval({ ...context, point: { poll_interval: context.point['poll_interval'] } });
    return {
      poll: durationText(poll.value),
      pollHint: this.state.value(`${this.base()}/poll_interval`) === undefined ? hintFor(poll, durationText) : undefined,
      sampling: durationText(sampling.value),
      samplingHint: this.state.value(`${this.base()}/sampling_interval`) === undefined ? hintFor(sampling, durationText) : undefined,
    };
  });
  /** What the switches show while the point has no such key itself: the library's value, or what follows from the point. */
  readonly enabledByDefault = computed(() => libraryValue(this.context(), '/enabled')?.value !== false);
  readonly samplesByDefault = computed(() => samplesByDefault(this.context().point, this.context().libraryPoint));
  /** Without samples, the flows have nothing to raise an alarm or event from, or to show as a parameter. */
  readonly samplesHint = computed(() => {
    const point = this.row()?.point ?? {};
    const kinds = publishesSamples(point) ? [] : kindsFromSamples(point);
    return kinds.length ? `Needed for ${kinds.map(k => `the ${k}`).join(', ')}` : undefined;
  });
  readonly readByError = computed(() => {
    const readBy = this.readBy();
    return readBy === 'subscription' || readBy === 'cyclic' ? readByError(this.state.errors(), this.base(), readBy) : undefined;
  });
  readonly perDay = computed(() => valuesPerDay(readInterval(this.protocol(), this.context(), this.row()?.point ?? {})?.value, transmitOf(this.context())));
  readonly alsoSet = computed(() => {
    const point = this.row()?.point ?? {};
    return [
      ...extraKeys(point, FIELD_KEYS).map(key => ({ key, deprecated: false })),
      ...deprecatedMetaKeys(point).map(key => ({ key: `meta.${key}`, deprecated: true })),
      ...otherMetaKeys(point).map(key => ({ key: `meta.${key}`, deprecated: false })),
    ];
  });
  private readonly advancedPaths = computed(() => ADVANCED_KEYS.map(k => `${this.base()}/${k}`));
  readonly advancedOpen = computed(() => this.advancedPaths().some(p => this.state.value(p) !== undefined) || this.state.hasErrorAt(this.advancedPaths()));
  readonly lastValues = computed(() => this.valuesOf?.(this.fileKey()) ?? []);
  /** The shown point's node, which a data type of the server belongs to. */
  private readonly serverNode = computed(() => {
    const endpoint = this.device === undefined ? undefined : getAt(this.copy(), `/device/${this.device}/protocol_address/endpoint`);
    return serverTypeKey(endpoint, this.row()?.point, this.addressNamespaces());
  });
  readonly serverType = computed(() => {
    const key = this.serverNode();
    const picked = this.pickedType();
    return key === undefined ? undefined : picked?.key === key ? picked.type : this.serverTypes().get(key);
  });
  /** The kinds the installed file doesn't have for this point; undefined without marks. */
  readonly added = computed(() => {
    const row = this.row();
    return this.installed && row && !row.inherited ? newKinds(row, this.installed, this.rows()) : undefined;
  });
  /** Read out when the arrows show another point. */
  readonly place = computed(() => `${this.row()?.id ?? ''}, ${this.order().indexOf(this.current()) + 1} / ${this.order().length}`);

  constructor() {
    super();
    // An inherited point shows at the place an override would take, and edits nothing.
    this.state.bind({
      config: () => this.scope().config,
      problems: () => (this.readonly() ? [] : this.checks().fields),
      apply: next => {
        if (!this.readonly()) {
          this.copy.set(next);
        }
      },
      inherited: path => this.libraryField(path),
      adjust: (next, path) => (path === `${this.base()}/access` ? this.withAccess(next) : this.withAddress(linkSecurity(next, path), path)),
    });
  }

  /** The library's value of a field the override leaves empty. Transmit shows its own. */
  private libraryField(path: string): Inherited | undefined {
    const base = `${this.base()}/`;
    if (!path.startsWith(base) || /^(report|grouping)\//.test(path.slice(base.length))) {
      return undefined;
    }
    const found = libraryValue(this.context(), path.slice(base.length - 1));
    return found && { text: path.endsWith('_interval') ? durationText(found.value) : displayValue(found.value), hint: hintFor(found) };
  }

  override ngOnInit(): void {
    super.ngOnInit();
    this.order.set(this.isNew ? [] : this.keys);
    this.show(this.key);
  }

  private show(key: string): void {
    this.current.set(key);
    this.fileKey.set(key);
    this.start.set(this.copy());
    this.pickedType.set(undefined);
    this.taken = NOTHING_TAKEN;
    this.state.resetOpen('');
    if (!this.isNew) {
      this.shows?.(key);
    }
  }

  protected override unapplied(): boolean {
    return !sameConfig(this.copy(), this.start());
  }

  /** Writes the copy; the drawer keeps its changes when the user keeps the file as it is. */
  private async commit(): Promise<boolean> {
    const copy = this.copy();
    if (!(await this.write(copy))) {
      return false;
    }
    const picked = this.pickedType();
    if (picked) {
      this.serverTypes.update(m => new Map(m).set(picked.key, picked.type));
    }
    this.start.set(copy);
    this.taken = NOTHING_TAKEN;
    this.fileKey.set(this.current());
    this.shows?.(this.current());
    return true;
  }

  override async apply(): Promise<void> {
    if (!this.isNew && !this.unapplied()) {
      this.cancel();
      return;
    }
    await this.exclusively(async () => {
      if (await this.commit()) {
        this.finish(this.copy());
      }
    });
  }

  /** The row before or after the shown one that is still there. */
  neighbour(step: -1 | 1): string | undefined {
    const order = this.order();
    const rows = new Set(this.rows().map(r => r.key));
    for (let at = order.indexOf(this.current()) + step; at >= 0 && at < order.length; at += step) {
      if (rows.has(order[at])) {
        return order[at];
      }
    }
    return undefined;
  }

  async move(step: -1 | 1): Promise<void> {
    const next = this.neighbour(step);
    if (!next) {
      return;
    }
    await this.exclusively(async () => {
      if (!this.unapplied() || (await this.commit())) {
        this.browsing.set(false);
        this.show(next);
      }
    });
  }

  /** Runs one write at a time: a confirmation can be open over the drawer. */
  private async exclusively(run: () => Promise<void>): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      await run();
    } finally {
      this.busy = false;
    }
  }

  /** Override: the inherited point becomes an own point with the same id, which patches it. */
  override(): void {
    const row = this.row();
    if (!row || this.device === undefined) {
      return;
    }
    const { config, index } = overridePoint(this.copy(), this.device, row.id);
    const key = `own:${index}`;
    this.copy.set(config);
    this.order.update(order => order.map(k => (k === row.key ? key : k)));
    this.current.set(key);
    // The button went away with the focus.
    afterNextRender(() => this.element.querySelector<HTMLElement>('.inner-scroll input:enabled')?.focus({ preventScroll: true }), { injector: this.injector });
  }

  setReadBy(value: 'subscription' | 'cyclic' | undefined): void {
    if (value) {
      const point = this.state.value(this.base()) ?? {};
      this.state.set(this.base(), this.switched(switchReadBy(this.protocol(), point, value, this.taken, this.context().libraryPoint)));
    }
  }

  /** The config with another access of the point, whose other settings follow when it becomes a method or a value. */
  private withAccess(next: Config): Config {
    const point = getAt(next, this.base()) ?? {};
    const method = isMethod({ ...this.context().libraryPoint, ...point });
    if (method === this.method()) {
      return next;
    }
    return setAt(next, this.base(), this.switched(switchAccess(this.protocol(), point, method ? 'method' : 'value', this.taken)));
  }

  /** The library's address, while the point overrides one of the same kind: what the point's own starts from. */
  private overridden(): OverriddenAddress | undefined {
    const { path, own, libraryPoint, point } = this.row() ?? {};
    const address: unknown = libraryPoint?.['address'];
    if (this.device === undefined || !path || !own || !address || typeof address !== 'object' || isMethod(libraryPoint) !== isMethod(point)) {
      return undefined;
    }
    const protocol = this.protocol();
    return {
      protocol,
      device: this.device,
      path,
      address,
      namespaces: libraryNamespaces(this.copy(), this.device, own['id'], protocol, this.catalog),
      catalog: this.catalog,
    };
  }

  private withAddress(next: Config, path: string): Config {
    const at = `${this.base()}/address/`;
    const of = path.startsWith(at) ? this.overridden() : undefined;
    return of ? withOverriddenAddress(next, this.copy(), this.start(), path.slice(at.length), of) : next;
  }

  private switched({ point, taken }: Switched): Config {
    this.taken = taken;
    return point;
  }

  private namespacesPath(): string {
    return this.device === undefined ? '/library/namespaces' : `/device/${this.device}/protocol_address/namespaces`;
  }

  browse(): void {
    this.browsing.set(true);
    afterNextRender(() => this.browseRegion()?.nativeElement.focus({ preventScroll: true }), { injector: this.injector });
  }

  closeBrowse(): void {
    this.browsing.set(false);
    afterNextRender(() => this.browseButton()?.nativeElement.focus({ preventScroll: true }), { injector: this.injector });
  }

  /** The node's address and data type, in the device's or library's namespace numbering. */
  useNode(): void {
    const node = this.browser()?.node();
    const path = this.row()?.path;
    if (node && path) {
      const of = this.overridden();
      const next = withBrowsedNode(this.copy(), path, this.namespacesPath(), node.point, node.namespaces, node.former);
      this.copy.set(of ? withBrowsedAddress(next, this.start(), of) : next);
      const key = this.serverNode();
      this.pickedType.set(key && node.serverType ? { key, type: `Server: ${node.serverType}` } : undefined);
    }
    this.closeBrowse();
  }

  /** Escape goes back from the tree to the point first. */
  override async onEscape(event: Event): Promise<void> {
    if (this.browsing() && !document.body.classList.contains('modal-open') && this.ref.isTop()) {
      event.preventDefault();
      this.closeBrowse();
      return;
    }
    await super.onEscape(event);
  }
}
