import { Component, OnInit, computed, effect, signal, untracked } from '@angular/core';
import { CoreModule, Status } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import { SCHEMA, getAt, protocolInfo, setAt, type Config } from '../../generated/config-builder';
import { CONNECTION_DEFAULTS, type ConnectionWhen, connectionAlarms, connectionWhen, ownConditionText, withConnectionWhen } from '../../shared/connection-alarm';
import { extraKeys, removeDevice } from '../../shared/form-model';
import { deviceTypeInForce, hintFor } from '../../shared/in-force';
import { needsDeprecatedAllowed } from '../../shared/opcua-security';
import { type AlarmSpec, type HeldWhen, connectionAlarmsOf, withAlarms } from '../../shared/point-meta';
import { type SignIn, TRANSPORT_KEYS, durationText, signInOf, withoutOtherChoices } from '../../shared/point-views';
import { ChoiceMemories, SwitchMemory } from '../../shared/switch-memory';
import { FORM_COLUMNS, FormFieldComponent, FormLibrariesComponent, FormState, type InputOption } from '../form-parts';
import { AlarmFieldsComponent } from '../points/alarm-fields.component';
import { DeviceConnectionComponent } from '../points/device-connection.component';
import { TransmitComponent } from '../points/transmit.component';
import { DRAWER_COLUMNS, DrawerFrameComponent, DrawerSectionComponent } from './drawer-parts';
import { SettingsDrawer } from './editor-drawer';

const DEVICE = SCHEMA.$defs.device.properties;

/** The address keys Device settings show for OPC UA and Modbus; others are listed as kept. */
const SHOWN_ADDRESS_KEYS: Record<string, readonly string[]> = {
  opcua: ['endpoint', 'security_policy', 'security_mode', 'user', 'password', 'password_file', 'user_certificate', 'user_private_key', 'allow_plaintext_password', 'allow_deprecated_security', 'trust_any_server_certificate', 'namespaces'],
  modbus: ['transport', 'unit_id', ...TRANSPORT_KEYS.tcp, ...TRANSPORT_KEYS.rtu],
};
const KNOWN_DEVICE_KEYS = ['name', 'type', 'protocol_address', 'enabled', 'poll_interval', 'sampling_interval', 'default_mode', 'points_from', 'point', 'report', 'measurement', 'grouping', 'batch', 'max_inflight', 'meta'];
const ALARM_WHEN: readonly (InputOption & { value: ConnectionWhen })[] = [
  { value: 'not_connected', label: gettext('Not connected') },
  { value: 'disconnected', label: gettext('Disconnected only') },
  { value: 'degraded', label: gettext('Degraded only') },
];

/**
 * Device settings: where a device connects and what it inherits, on a copy of the file that Apply
 * writes as one edit. Delete device sits at the end and asks first.
 */
@Component({
  selector: 'tdot-device-settings',
  imports: [AlarmFieldsComponent, CoreModule, DeviceConnectionComponent, DrawerFrameComponent, DrawerSectionComponent, FormFieldComponent, FormLibrariesComponent, TransmitComponent],
  providers: [FormState, { provide: FORM_COLUMNS, useValue: DRAWER_COLUMNS }],
  host: { style: 'display: contents' },
  template: `
    <tdot-drawer-frame [title]="'Device settings'" [subtitle]="name()" (cancel)="cancel()" (apply)="apply()">
      <tdot-drawer-section [title]="'Connection'" [description]="protocol() ? info().label : 'No protocol'">
        <tdot-device-connection [index]="index" [(signIn)]="signIn" />
      </tdot-drawer-section>

      <tdot-drawer-section [title]="'Device'">
        <tdot-field [path]="device() + '/name'" [label]="'Name' | translate" />
        <tdot-field [path]="device() + '/type'" [label]="'Type' | translate" [placeholder]="typeInForce().value" [hint]="typeHint()" />
        <tdot-libraries [device]="device()" [catalog]="catalog" [columns]="columns" />
        @if (grouped()) {
          <tdot-field [path]="device() + '/measurement/type'" [label]="'Measurement type' | translate" [placeholder]="connectorValue('/connector/measurement/type') ?? protocol()" />
          <tdot-field [path]="device() + '/measurement/fragment'" [label]="'Measurement fragment' | translate" [placeholder]="connectorValue('/connector/measurement/fragment')" />
          <tdot-field [path]="device() + '/measurement/series'" [label]="'Measurement series' | translate" [placeholder]="connectorValue('/connector/measurement/series')" [hint]="'For every point of the device' | translate" />
        }
      </tdot-drawer-section>

      <!-- In the device's meta, for every protocol: the flow raises it from the link status. -->
      <tdot-drawer-section [title]="'Connection alarm'" [description]="'While the device is not connected'">
        <div class="col-xs-12 m-b-8">
          <label class="c8y-switch" [title]="'Connection alarm' | translate">
            <input type="checkbox" [checked]="alarms().length > 0" [attr.aria-label]="'Connection alarm' | translate" (change)="toggleAlarm($any($event.target).checked)" />
            <span></span>
            <span>{{ (alarms().length ? 'On' : 'Off') | translate }}</span>
          </label>
        </div>
        @for (a of alarms(); track $index; let i = $index) {
          <tdot-alarm-fields
            class="col-xs-12"
            [alarm]="a"
            [defaults]="alarmDefaults"
            [whenOptions]="alarmWhen(i, a)"
            [when]="connectionWhen(a)"
            [first]="i === 0"
            [removable]="alarms().length > 1"
            [columns]="columns"
            [textColumns]="columns"
            (whenChange)="setAlarm(i, withConnectionWhen(a, $any($event), whens.at(i)))"
            (alarmChange)="setAlarm(i, { ...a, ...$event })"
            (remove)="removeAlarm(i)"
          />
        }
        @if (alarms().length) {
          <div class="col-xs-12 m-b-8">
            <button type="button" class="btn btn-link btn-xs p-l-0" (click)="addAlarm()"><i c8yIcon="plus-circle"></i> {{ 'Another alarm' | translate }}</button>
          </div>
        }
      </tdot-drawer-section>

      <tdot-drawer-section
        [title]="'Advanced'"
        [fold]="device() + '/advanced'"
        [defaultOpen]="advancedOpen()"
        [description]="advancedOpen() ? 'Open because a value is set' : ''"
        [summary]="advancedSummary()"
      >
        <p class="col-xs-12 m-b-8">
          <span class="text-medium" role="heading" aria-level="4">{{ 'Data reporting' | translate }}</span>
          <span class="text-muted small m-l-8">{{ 'Empty fields use the connector settings' | translate }}</span>
        </p>
        <tdot-field [path]="device() + '/poll_interval'" [label]="'Cyclic read rate' | translate" [placeholder]="connectorDuration('/connector/poll_interval', '2s')" />
        @if (protocol() === 'opcua') {
          <tdot-field [path]="device() + '/sampling_interval'" [label]="'Sampling interval' | translate" [placeholder]="connectorDuration('/connector/sampling_interval') || ('As the rate' | translate)" />
        }
        <tdot-transmit [base]="device()" [device]="index" [grouped]="grouped()" [columns]="columns" />
        <div class="col-xs-12"><hr class="m-t-0 m-b-16" /></div>
        @if (protocol() === 'opcua') {
          <tdot-field [path]="address() + '/namespaces'" [label]="'Namespaces' | translate" kind="list" />
          <tdot-field [path]="address() + '/password_file'" [label]="'Password file' | translate" />
          <tdot-field [path]="address() + '/trust_any_server_certificate'" [label]="'Trust any server certificate' | translate" kind="check" />
          <tdot-field [path]="address() + '/allow_deprecated_security'" [label]="'Allow deprecated security' | translate" kind="check" />
          <tdot-field [path]="address() + '/allow_plaintext_password'" [label]="'Allow plaintext password' | translate" kind="check" />
        }
        <tdot-field [path]="device() + '/max_inflight'" [label]="'Requests in flight' | translate" kind="integer" [placeholder]="connectorValue('/connector/max_inflight') ?? '4'" />
        <tdot-field [path]="device() + '/default_mode'" [label]="'Default value mode' | translate" kind="choice" [options]="defaultModes" />
        <tdot-field [path]="device() + '/enabled'" [label]="'Enabled' | translate" kind="toggle" [fallback]="true" />
        @if (otherKeys().length) {
          <p class="col-xs-12 text-muted small">{{ 'Also set, kept as is:' | translate }} @for (k of otherKeys(); track k) {<code class="m-r-4">{{ k }}</code>}</p>
        }
      </tdot-drawer-section>

      <div class="p-t-16">
        <button type="button" class="btn btn-danger btn-outline btn-sm" (click)="deleteDevice()">
          <i c8yIcon="trash"></i> {{ 'Delete device' | translate }}
        </button>
      </div>
    </tdot-drawer-frame>
  `,
})
export class DeviceSettingsDrawerComponent extends SettingsDrawer implements OnInit {
  /** The device's index in the file. */
  index = 0;

  readonly columns = DRAWER_COLUMNS;
  readonly defaultModes = DEVICE.default_mode.enum as string[];

  readonly signIn = signal<SignIn>('anonymous');
  readonly protocol = this.state.protocol;
  readonly info = computed(() => protocolInfo(this.protocol()));
  readonly device = computed(() => `/device/${this.index}`);
  readonly address = computed(() => `/device/${this.index}/protocol_address`);
  readonly name = computed(() => String(this.state.value(`${this.device()}/name`) ?? ''));
  readonly grouped = computed(() => ['group', 'measurements'].includes(this.copy()['connector']?.output));
  readonly transport = computed<'tcp' | 'rtu'>(() => (this.state.value(`${this.address()}/transport`) === 'rtu' ? 'rtu' : 'tcp'));
  readonly typeInForce = computed(() => deviceTypeInForce({ ...this.copy(), device: this.withoutOwnType() }, this.index, this.catalog));
  readonly typeHint = computed(() => (this.state.value(`${this.device()}/type`) === undefined && this.typeInForce().value ? hintFor(this.typeInForce()) : undefined));
  readonly otherKeys = computed(() => [
    ...extraKeys(this.state.value(this.address()) ?? {}, SHOWN_ADDRESS_KEYS[this.protocol()] ?? Object.keys(this.state.value(this.address()) ?? {})).map(k => `protocol_address.${k}`),
    ...extraKeys(this.state.value(this.device()) ?? {}, KNOWN_DEVICE_KEYS),
    ...extraKeys(this.state.value(`${this.device()}/meta`) ?? {}, ['alarm']).map(k => `meta.${k}`),
  ]);
  /** The alarms on the device's connection, with why the flow skips one. */
  readonly alarms = computed<AlarmSpec[]>(() => connectionAlarms(this.copy(), this.index, this.catalog));
  readonly alarmDefaults = CONNECTION_DEFAULTS;
  readonly connectionWhen = connectionWhen;
  readonly withConnectionWhen = withConnectionWhen;
  private readonly alarmSwitch = new SwitchMemory();
  /** What each choice of When held, for a choice back. */
  readonly whens = new ChoiceMemories<HeldWhen>();
  private readonly advancedPaths = computed(() => [
    // Transmit writes `report` and `grouping`, and takes a deprecated `batch` along.
    ...['poll_interval', 'report', 'grouping', 'batch', 'max_inflight', 'default_mode', 'enabled'].map(k => `${this.device()}/${k}`),
    ...(this.protocol() === 'opcua'
      ? [
          `${this.device()}/sampling_interval`,
          ...['namespaces', 'password_file', 'trust_any_server_certificate', 'allow_deprecated_security', 'allow_plaintext_password'].map(k => `${this.address()}/${k}`),
        ]
      : []),
  ]);
  readonly advancedOpen = computed(() => this.advancedPaths().some(p => this.state.value(p) !== undefined) || this.state.hasErrorAt(this.advancedPaths()));
  readonly advancedSummary = computed(() =>
    this.protocol() === 'opcua'
      ? 'Cyclic read rate, sampling interval, transmit, requests in flight, default value mode, namespaces, password file, certificate checks, deprecated security, plaintext passwords, disable the device'
      : 'Cyclic read rate, transmit, requests in flight, default value mode, disable the device'
  );

  constructor() {
    super();
    // A deprecated security waits for the switch in Advanced.
    effect(() => {
      if (needsDeprecatedAllowed(this.state.errors(), this.address())) {
        untracked(() => this.state.open(`${this.device()}/advanced`));
      }
    });
  }

  override ngOnInit(): void {
    super.ngOnInit();
    this.signIn.set(signInOf(getAt(this.config, `/device/${this.index}/protocol_address`)));
  }

  /** The devices with this one's own type left out, for the type it inherits. */
  private withoutOwnType(): Config[] {
    const devices: Config[] = this.copy()['device'] ?? [];
    return devices.map((d, i) => (i === this.index ? { ...d, type: undefined } : d));
  }

  connectorValue(path: string): string | undefined {
    const value = this.state.value(path);
    return value === undefined ? undefined : String(value);
  }

  connectorDuration(path: string, fallback?: string): string {
    return durationText(this.state.value(path) ?? fallback);
  }

  protected override unapplied(): boolean {
    return super.unapplied() || this.signIn() !== signInOf(getAt(this.config, `/device/${this.index}/protocol_address`));
  }

  /** Apply removes the keys of the sign-in or transport choices not taken. */
  override apply(): void {
    const address: Config = this.state.value(this.address()) ?? {};
    const kept = withoutOtherChoices(this.protocol(), address, { signIn: this.signIn(), transport: this.transport() });
    this.finish(setAt(this.copy(), this.address(), Object.keys(kept).length ? kept : undefined));
  }

  /** When the alarm stands; a condition of its own is one more choice, which says what it is and stays to go back to. */
  alarmWhen(i: number, alarm: AlarmSpec): readonly InputOption[] {
    const own = ownConditionText(alarm, this.whens.at(i));
    return own === undefined ? ALARM_WHEN : [...ALARM_WHEN, { value: 'other', label: own }];
  }

  /** On is an empty table, which has every default of the flow; off leaves no key. */
  toggleAlarm(on: boolean): void {
    const path = `${this.device()}/meta/alarm`;
    const declares = (alarm: unknown) => connectionAlarmsOf({ meta: { alarm } }).length > 0;
    this.state.set(path, this.alarmSwitch.turn(on, this.state.value(path), declares, () => (on ? {} : undefined)));
  }

  setAlarm(i: number, alarm: AlarmSpec): void {
    this.writeAlarms(this.alarms().map((a, j) => (j === i ? alarm : a)));
  }

  addAlarm(): void {
    this.writeAlarms([...this.alarms(), { when: { op: 'true' } }]);
  }

  removeAlarm(i: number): void {
    this.whens.remove(i);
    this.writeAlarms(this.alarms().filter((_, j) => j !== i));
  }

  private writeAlarms(alarms: readonly AlarmSpec[]): void {
    this.state.set(`${this.device()}/meta`, withAlarms(this.state.value(this.device()) ?? {}, alarms)['meta']);
  }

  async deleteDevice(): Promise<void> {
    const ok = await this.modal
      .confirm(gettext('Delete device?'), `${this.name() || 'The device'} and its points leave the file.`, Status.DANGER, {
        ok: gettext('Delete'),
        cancel: gettext('Cancel'),
      })
      .catch(() => false);
    if (ok) {
      this.finish(removeDevice(this.config, this.index));
    }
  }
}
