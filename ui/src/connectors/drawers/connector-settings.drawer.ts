import { Component, computed } from '@angular/core';
import { CoreModule, Status } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import { groupingOf } from '../../generated/batch';
import { SCHEMA, getAt, protocolInfo, type Config } from '../../generated/config-builder';
import { OUTPUTS, POLICIES } from '../../generated/form-options';
import { withProtocol } from '../../shared/form-model';
import { pairError, pairHint, pairOf, securityPairs, switchDefaultPair } from '../../shared/opcua-security';
import { type LeftPolicies, switchGroupBy } from '../../shared/transmit';
import { FORM_COLUMNS, FormFieldComponent, FormInputComponent, FormShapeComponent, FormState, type InputOption, PROTOCOL_OPTIONS } from '../form-parts';
import { TransmitComponent } from '../points/transmit.component';
import { DRAWER_COLUMNS, DrawerFrameComponent, DrawerSectionComponent } from './drawer-parts';
import { SettingsDrawer } from './editor-drawer';

const CONNECTOR = SCHEMA.properties.connector.properties;
const DEPRECATED_OUTPUT: Record<string, string> = { samples: 'single', measurements: 'group' };
/** The `[connection]` keys of OPC UA that the security choice and the switch next to it write. */
const SECURITY_KEYS = ['security_policy', 'security_mode', 'allow_deprecated_security'];

/**
 * Connector settings: what applies to the whole file, on a copy that Apply writes as one edit
 * (design.md "Drawers"). The protocol switch asks first, as it changes every device and point.
 */
@Component({
  selector: 'tdot-connector-settings',
  imports: [
    CoreModule,
    DrawerFrameComponent,
    DrawerSectionComponent,
    FormFieldComponent,
    FormInputComponent,
    FormShapeComponent,
    TransmitComponent,
  ],
  providers: [FormState, { provide: FORM_COLUMNS, useValue: DRAWER_COLUMNS }],
  host: { style: 'display: contents' },
  template: `
    <tdot-drawer-frame [title]="'Connector settings'" [subtitle]="fileName" (cancel)="cancel()" (apply)="apply()">
      <tdot-drawer-section [title]="'Service'">
        <tdot-input
          [label]="'Protocol' | translate"
          kind="choice"
          [options]="protocols"
          [value]="protocol()"
          [placeholder]="protocol() ? undefined : ('Choose a protocol' | translate)"
          [needed]="true"
          [hint]="lacksProtocol ? undefined : ('Changes every device and point' | translate)"
          [error]="protocol() ? state.error('/connector/protocol') : ('Required' | translate)"
          [columns]="columns"
          (valueChange)="switchTo($any($event))"
        />
        <tdot-field path="/connector/service_name" [label]="'Service name' | translate" [hint]="serviceHint()" [placeholder]="'tedge-dot-' + protocol()" />
        <tdot-field path="/connector/log_level" [label]="'Log level' | translate" kind="choice" [options]="logLevels" />
      </tdot-drawer-section>

      <tdot-drawer-section [title]="'Data reporting defaults'" [description]="'Each point can set its own'">
        <tdot-field path="/connector/poll_interval" [label]="'Cyclic read rate' | translate" [placeholder]="'2 s'" />
        @if (protocol() === 'opcua') {
          <tdot-field path="/connector/sampling_interval" [label]="'Sampling interval' | translate" [placeholder]="'As the rate' | translate" />
        }
        <tdot-transmit base="/connector" [grouped]="grouped()" [columns]="columns" />
        @if (grouped() || groupsItself()) {
          <tdot-field [path]="groupingPath() + (older() ? '/group_by' : '/by')" [label]="'Group by' | translate" kind="choice" [options]="policies" [placeholder]="groupByPlaceholder()" />
          @if (grouping()['by'] === 'frame') {
            <tdot-field [path]="groupingPath() + '/window'" [label]="'Window' | translate" example="500ms" [hint]="windowHint()" />
          }
        }
      </tdot-drawer-section>

      @if (hasConnection()) {
        <tdot-drawer-section [title]="connectionTitle()" [description]="'Shared by all devices in this file'">
          @if (protocol() === 'opcua') {
            <tdot-input
              [label]="'Default security' | translate"
              kind="choice"
              [options]="pairs"
              [value]="pair()"
              [placeholder]="'Not set' | translate"
              [hint]="pairHint() | translate"
              [error]="pairError()"
              [columns]="columns"
              (valueChange)="setPair($any($event))"
            />
            @if (showsDeprecated()) {
              <tdot-field path="/connection/allow_deprecated_security" [label]="'Allow deprecated security' | translate" kind="check" />
            }
          }
          <tdot-shape class="col-xs-12" base="/connection" [schema]="info().connection" [skip]="protocol() === 'opcua' ? securityKeys : []" />
        </tdot-drawer-section>
      }

      <tdot-drawer-section
        [title]="'Advanced'"
        fold="/connector/advanced"
        [defaultOpen]="advancedOpen()"
        [description]="advancedOpen() ? 'Open because a value is set' : ''"
        [summary]="'Output, requests in flight, MQTT broker, timeouts, measurement names'"
      >
        <tdot-field path="/connector/output" [label]="'Output' | translate" kind="choice" [options]="outputs()" />
        <tdot-field path="/connector/max_inflight" [label]="'Requests in flight per device' | translate" kind="integer" [placeholder]="'4'" />
        <tdot-field path="/connector/max_inflight_total" [label]="'Requests in flight in total' | translate" kind="integer" [placeholder]="'32'" />
        <tdot-field path="/mqtt/host" [label]="'MQTT host' | translate" [placeholder]="'127.0.0.1'" />
        <tdot-field path="/mqtt/port" [label]="'MQTT port' | translate" kind="integer" [placeholder]="'1883'" />
        <tdot-field path="/connector/point_library_path" [label]="'Point library path' | translate" kind="list" [placeholder]="'Default' | translate" [hint]="'Folders, separated by commas' | translate" />
        <tdot-field path="/connector/operation_timeout" [label]="'Operation timeout' | translate" />
        <tdot-field path="/connector/stall_timeout" [label]="'Stall timeout' | translate" />
        @if (grouped()) {
          <tdot-field path="/connector/measurement/type" [label]="'Measurement type' | translate" [placeholder]="protocol()" />
          <tdot-field path="/connector/measurement/fragment" [label]="'Measurement fragment' | translate" [hint]="'Empty: the type' | translate" />
          <tdot-field path="/connector/measurement/point_separator" [label]="'Point separator' | translate" [hint]="'Empty: off' | translate" />
          <tdot-field path="/connector/measurement/series" [label]="'Measurement series' | translate" [hint]="'Empty: the point id' | translate" />
          @if (state.value('/connector/measurement/group') !== undefined) {
            <p class="col-xs-12 text-warning-dark small">
              <code>measurement.group = "{{ state.value('/connector/measurement/group') }}"</code> {{ 'is deprecated: set the type and fragment.' | translate }}
            </p>
          }
        }
        @if (deprecatedOutput(); as replacement) {
          <div class="col-xs-12">
            <div class="alert alert-warning" role="status">
              output = "{{ state.value('/connector/output') }}" {{ 'is deprecated.' | translate }}
              <button type="button" class="btn btn-default btn-sm m-l-8" (click)="state.set('/connector/output', replacement)">
                {{ 'Use' | translate }} "{{ replacement }}"
              </button>
            </div>
          </div>
        }
      </tdot-drawer-section>
    </tdot-drawer-frame>
  `,
})
export class ConnectorSettingsDrawerComponent extends SettingsDrawer {
  /** The file's name without `.toml`, for From the file name. */
  fileName = '';

  readonly columns = DRAWER_COLUMNS;
  readonly protocols = PROTOCOL_OPTIONS;
  readonly logLevels = CONNECTOR.log_level.enum as string[];
  readonly policies = POLICIES.map(p => p.id);
  readonly securityKeys = SECURITY_KEYS;
  readonly pairs: InputOption[] = securityPairs().map(p => ({ value: p.value, label: p.deprecated ? `${p.label} (deprecated)` : p.label }));

  readonly protocol = this.state.protocol;
  readonly info = computed(() => protocolInfo(this.protocol()));
  readonly connector = computed<Config>(() => this.copy()['connector'] ?? {});
  readonly grouped = computed(() => ['group', 'measurements'].includes(this.connector()['output']));
  /** The connector's own grouping, which some files have under its older name `batch`. */
  readonly grouping = computed<Config>(() => groupingOf(this.connector()) ?? {});
  readonly older = computed(() => this.connector()['grouping'] === undefined && this.connector()['batch'] !== undefined);
  readonly groupingPath = computed(() => (this.older() ? '/connector/batch' : '/connector/grouping'));
  /** In single output, too, a policy must be complete (grouping-check.ts): its fields show. */
  readonly groupsItself = computed(() => this.grouping()['by'] !== undefined || this.grouping()['window'] !== undefined);
  readonly windowHint = computed(() =>
    this.grouping()['window'] === undefined && !this.state.error(`${this.groupingPath()}/window`) ? gettext('Needed here or at each point') : undefined
  );
  /** An aggregate without `by` groups by sample. */
  readonly groupByPlaceholder = computed(() => (this.grouping()['by'] === undefined && this.grouping()['aggregate'] !== undefined ? 'sample' : undefined));
  readonly deprecatedOutput = computed(() => DEPRECATED_OUTPUT[this.connector()['output']]);
  readonly outputs = computed(() => (this.deprecatedOutput() ? [...OUTPUTS, this.connector()['output']] : OUTPUTS));
  readonly hasConnection = computed(() => Object.keys(this.info()?.connection?.properties ?? {}).length > 0 || this.copy()['connection'] !== undefined);
  readonly connectionTitle = computed(() => (this.protocol() === 'opcua' ? 'OPC UA client' : 'Connection'));
  /** The switch a deprecated pair needs; it stays while it is on, as the devices use it too. */
  readonly showsDeprecated = computed(() => !!pairOf(this.copy()['connection'])?.deprecated || this.state.value('/connection/allow_deprecated_security') !== undefined);
  readonly pairError = computed(() => pairError(this.state.errors(), '/connection'));
  /** What applies when the default security is not set. */
  readonly pairHint = computed(() => pairHint(this.state.config(), undefined));
  readonly pair = computed(() => pairOf(this.copy()['connection'])?.value);
  readonly serviceHint = computed(() =>
    this.fileName && this.connector()['service_name'] === `tedge-dot-${this.fileName}` ? 'From the file name' : undefined
  );
  private readonly advancedPaths = [
    '/connector/output',
    '/connector/max_inflight',
    '/connector/max_inflight_total',
    '/mqtt',
    '/connector/point_library_path',
    '/connector/operation_timeout',
    '/connector/stall_timeout',
    '/connector/measurement',
  ];
  /** Advanced opens when a value inside is set or has a problem (design.md "Values in force"). */
  readonly advancedOpen = computed(
    () => this.advancedPaths.some(p => this.state.value(p) !== undefined && !(p === '/mqtt' && this.isDefaultMqtt())) || this.state.hasErrorAt(this.advancedPaths)
  );

  /** Whether a deprecated default security took its switch along. */
  private leftAllowed = false;
  /** What Group by left behind, for a choice taken back before Apply. */
  private left: LeftPolicies = new Map();

  protected override adjusted(next: Config, path: string): Config {
    if (path !== '/connector/grouping/by' && path !== '/connector/batch/group_by') {
      return super.adjusted(next, path);
    }
    const { table, left } = switchGroupBy(this.connector(), getAt(next, path), this.left);
    this.left = left;
    return { ...next, connector: table };
  }

  /** A new file's `[mqtt]` with the defaults doesn't open Advanced. */
  private isDefaultMqtt(): boolean {
    const mqtt = this.state.value('/mqtt') ?? {};
    return Object.keys(mqtt).every(k => (k === 'host' && mqtt.host === '127.0.0.1') || (k === 'port' && mqtt.port === 1883));
  }

  async switchTo(protocol: string | undefined): Promise<void> {
    if (!protocol || protocol === this.protocol()) {
      return;
    }
    const ok =
      this.lacksProtocol ||
      (await this.modal
        .confirm(
          gettext('Switch the protocol?'),
          gettext('Devices and points get new addresses. Default names such as opc1 change with it; names you chose stay.'),
          Status.WARNING,
          { ok: gettext('Switch'), cancel: gettext('Cancel') }
        )
        .catch(() => false));
    if (ok) {
      this.copy.set(withProtocol('connector', this.config, this.copy(), protocol));
    }
  }

  setPair(value: string | undefined): void {
    const pair = securityPairs().find(p => p.value === value);
    const { table, left } = switchDefaultPair(this.copy()['connection'] ?? {}, pair, this.config['connection']?.allow_deprecated_security, this.leftAllowed);
    this.leftAllowed = left;
    this.state.set('/connection', table);
  }
}
