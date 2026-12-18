import { Component, computed, inject, input } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import type { Config } from '../../generated/config-builder';
import type { NewKinds } from '../../shared/file-changes';
import { type PointContext, hintFor, isGrouped, measurementNamesInForce } from '../../shared/in-force';
import {
  type AlarmSpec,
  type CardKind,
  type Condition,
  type EventSpec,
  type HeldWhen,
  VALUE_NEEDED,
  alarmDefaults,
  alarmsOf,
  alsoText,
  conditionOps,
  eventDefaults,
  eventsOf,
  kindsOf,
  measurementCard,
  needsValue,
  parameterCard,
  PARAMETER_FIELD_HINTS,
  parameterFieldUnused,
  parameterPaths,
  parameterSets,
  parseValues,
  startCondition,
  valueKind,
  withAlarmOp,
  withAlarms,
  withCard,
  withEventOp,
  withEvents,
  withMeasurement,
  withParameter,
} from '../../shared/point-meta';
import { listText } from '../../shared/form-model';
import { ChoiceMemories, SwitchMemory } from '../../shared/switch-memory';
import { FormInputComponent, FormSectionComponent, FormState, type InputOption } from '../form-parts';
import { AlarmFieldsComponent } from './alarm-fields.component';
import { KINDS } from './points-table.component';

type Op = Condition['op'];
const CARD_COLUMNS = 'col-xs-12 col-sm-6';
const WHEN: Readonly<Record<Op, string>> = {
  true: gettext('While true'),
  above: gettext('Above'),
  below: gettext('Below'),
  equals: gettext('Equals'),
  not_equals: gettext('Not equals'),
};
/** An event is raised once, when the condition starts to hold. */
const EVENT_WHEN: Readonly<Record<Op, string>> = { ...WHEN, true: gettext('Becomes true') };

/**
 * In Cumulocity: the cards of what a point becomes, read from and written to its `meta` with
 * point-meta.ts (design.md "What a point becomes in Cumulocity"). Empty fields keep the flows'
 * defaults, shown as placeholders. When offers what the point's value can meet, and an alarm or
 * event that is skipped, or never or always raised, says so. A method shows only its card.
 *
 * On a point that overrides a library's, the cards show what is in force and write only what
 * differs: an empty name shows the library's, and switching off or back on says so in the file
 * where the library says otherwise.
 */
@Component({
  selector: 'tdot-point-cards',
  imports: [AlarmFieldsComponent, CoreModule, FormInputComponent, FormSectionComponent],
  template: `
    @if (isMethod()) {
      <div class="card m-b-8" [class.tdot-new]="added()?.kinds?.has('method')"><div class="card-block p-8">
        <i class="m-r-4" [c8yIcon]="kinds.method.icon"></i><strong>{{ 'Method' | translate }}</strong>
        @if (added()?.kinds?.has('method')) {
          <span class="tag tag--warning m-l-8">{{ 'New' | translate }}</span>
        }
        <span class="text-muted m-l-8">{{ 'Called from Cumulocity with a c8y_CallMethod operation' | translate }}</span>
      </div></div>
    } @else {
      <div class="row d-flex flex-wrap">
        <!-- Measurement -->
        @if (shows('measurement')) {
        <div [class]="measurement().on || only() ? 'col-xs-12' : cardColumns">
          <div class="card m-b-8" [class.tdot-new]="added()?.kinds?.has('measurement')"><div class="card-block p-8">
            <div class="d-flex a-i-center gap-8" [class.hidden]="!!only()">
              <label class="c8y-switch" [title]="measurement().available ? '' : ((measurement().reason ?? 'Not a number or a boolean') | translate)">
                <input type="checkbox" [checked]="measurement().on" [disabled]="readonly() || !measurement().available" (change)="toggle('measurement', $any($event.target).checked)" />
                <span></span>
                <span><i class="m-r-4" [c8yIcon]="kinds.measurement.icon"></i>{{ 'Measurement' | translate }}</span>
              </label>
              @if (added()?.kinds?.has('measurement')) {
                <span class="tag tag--warning">{{ 'New' | translate }}</span>
              }
            </div>
            @if (measurement().on && measurement().implicit && !only()) {
              <p class="text-muted small m-t-4 m-b-0">{{ 'On by default' | translate }}</p>
            }
            @if (!measurement().on && measurement().reason; as reason) {
              <p class="text-muted small m-t-4 m-b-0">{{ reason | translate }}</p>
            }
            @if (measurement().on) {
              <div class="row d-flex flex-wrap" [class.m-t-8]="!only()">
                <tdot-input [label]="'Type' | translate" [value]="ownNames().type" [placeholder]="names().type.value" [hint]="nameHint('type')" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setMeasurement({ type: $any($event) })" />
                <tdot-input [label]="'Fragment' | translate" [value]="ownNames().fragment ?? ownNames().group" [placeholder]="names().fragment.value" [hint]="nameHint('fragment')" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setMeasurement({ fragment: $any($event) })" />
                <tdot-input [label]="'Series' | translate" [value]="ownNames().series" [placeholder]="names().series.value" [hint]="nameHint('series')" [error]="state.error(base() + '/meta/measurement/series')" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setMeasurement({ series: $any($event) })" />
              </div>
              @if (ownNames().group !== undefined) {
                <p class="text-warning-dark small m-b-0">{{ '"group" is deprecated: set the type and fragment.' | translate }}</p>
              }
            }
          </div></div>
        </div>
        }

        <!-- Alarm -->
        @if (shows('alarm')) {
        <div [class]="alarms().length || only() ? 'col-xs-12' : cardColumns">
          <div class="card m-b-8" [class.tdot-new]="isNew('alarm', alarms())"><div class="card-block p-8">
            <div class="d-flex a-i-center gap-8" [class.hidden]="!!only()">
              <label class="c8y-switch">
                <input type="checkbox" [checked]="alarms().length > 0" [disabled]="readonly()" (change)="toggle('alarm', $any($event.target).checked)" />
                <span></span>
                <span><i class="m-r-4" [c8yIcon]="kinds.alarm.icon"></i>{{ 'Alarm' | translate }}</span>
              </label>
              @if (isNew('alarm', alarms())) {
                <span class="tag tag--warning">{{ 'New' | translate }}</span>
              }
            </div>
            @for (a of alarms(); track $index; let i = $index) {
              <tdot-alarm-fields
                [alarm]="a"
                [defaults]="alarmDefault()"
                [whenOptions]="alarmWhen(a)"
                [when]="a.when.op"
                [first]="i === 0"
                [foldKey]="base() + '/meta/alarm/' + i + '/advanced'"
                [removable]="alarms().length > 1"
                [isNew]="isNew('alarm', alarms(), a)"
                [readonly]="readonly()"
                [columns]="fieldColumns"
                textColumns="col-xs-12 col-sm-8"
                (whenChange)="setAlarmWhen(i, $any($event))"
                (alarmChange)="setAlarm(i, $event)"
                (remove)="removeAlarm(i)"
              >
                @if (a.when.op === 'above' || a.when.op === 'below') {
                  <tdot-input [label]="'Value' | translate" kind="number" [value]="$any(a.when).value" [error]="valueError(a.when)" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setAlarm(i, { when: $any({ ...a.when, value: $event }) })" />
                  <tdot-input [label]="'Hysteresis' | translate" kind="number" [value]="$any(a.when).hysteresis" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setAlarm(i, { when: $any({ ...a.when, hysteresis: $event }) })" />
                } @else if (a.when.op !== 'true') {
                  <tdot-input [label]="'Values' | translate" [value]="valuesText(a.when)" [hint]="'Comma-separated' | translate" [error]="valueError(a.when)" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setAlarm(i, { when: $any({ ...a.when, values: parseValues($any($event) ?? '', valueKind()) }) })" />
                }
              </tdot-alarm-fields>
            }
            @if (alarms().length && !readonly()) {
              <button type="button" class="btn btn-link btn-xs p-l-0" (click)="addAlarm()"><i c8yIcon="plus-circle"></i> {{ 'Another alarm' | translate }}</button>
            }
          </div></div>
        </div>
        }
        <!-- Event -->
        @if (shows('event')) {
        <div [class]="events().length || only() ? 'col-xs-12' : cardColumns">
          <div class="card m-b-8" [class.tdot-new]="isNew('event', events())"><div class="card-block p-8">
            <div class="d-flex a-i-center gap-8" [class.hidden]="!!only()">
              <label class="c8y-switch">
                <input type="checkbox" [checked]="events().length > 0" [disabled]="readonly()" (change)="toggle('event', $any($event.target).checked)" />
                <span></span>
                <span><i class="m-r-4" [c8yIcon]="kinds.event.icon"></i>{{ 'Event' | translate }}</span>
              </label>
              @if (isNew('event', events())) {
                <span class="tag tag--warning">{{ 'New' | translate }}</span>
              }
            </div>
            @for (e of events(); track $index; let i = $index) {
              <div class="row d-flex flex-wrap m-t-8" [class.separator-top]="i > 0">
                <tdot-input [label]="'When' | translate" kind="choice" [options]="eventWhen(e)" [value]="e.when?.op ?? 'change'" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setEventWhen(i, $any($event))" />
                @if (e.when; as when) {
                  @if (when.op === 'above' || when.op === 'below') {
                    <tdot-input [label]="'Value' | translate" kind="number" [value]="$any(when).value" [error]="valueError(when)" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setEvent(i, { when: $any({ ...when, value: $any($event) }) })" />
                  } @else if (when.op !== 'true') {
                    <tdot-input [label]="'Values' | translate" [value]="valuesText(when)" [hint]="'Comma-separated' | translate" [error]="valueError(when)" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setEvent(i, { when: $any({ ...when, values: parseValues($any($event) ?? '', valueKind()) }) })" />
                  }
                  <!-- A second condition of the same event, which raises as well. -->
                  @if (alsoText(when); as text) {
                    <p class="col-xs-12 small text-muted m-b-24">{{ text }}</p>
                  }
                }
                <tdot-input [label]="'Text' | translate" [value]="e.text" [placeholder]="eventDefaults(id(), e.when).text" [readonly]="readonly()" columns="col-xs-12 col-sm-8" (valueChange)="setEvent(i, { text: $any($event) })" />
                <div [class]="fieldColumns">
                  <label class="c8y-checkbox m-t-24">
                    <input type="checkbox" [checked]="!!e.every" [disabled]="readonly()" (change)="setEvent(i, { every: $any($event.target).checked || undefined })" />
                    <span></span>
                    <span>{{ 'Every sample' | translate }}</span>
                  </label>
                </div>
                <!-- The rarely set type, in the card's Advanced fold: open while the event sets one. -->
                <div class="col-xs-12">
                  <tdot-section [key]="base() + '/meta/event/' + i + '/advanced'" title="Advanced" [detail]="e.type === undefined ? 'Type' : ''" [defaultOpen]="e.type !== undefined">
                    <div class="row d-flex flex-wrap">
                      <tdot-input [label]="'Type' | translate" [value]="e.type" [placeholder]="eventDefault().type" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setEvent(i, { type: $any($event) })" />
                    </div>
                  </tdot-section>
                </div>
                <!-- Skipped, or never or always raised: it doesn't keep the file from being installed. -->
                @if (e.problem ?? e.warning; as text) {
                  <p class="col-xs-12 small text-warning-dark"><i c8yIcon="exclamation-triangle"></i> {{ text | translate }}</p>
                }
                @if (events().length > 1 && isNew('event', events(), e)) {
                  <div class="col-xs-12">
                    <span class="tag tag--warning">{{ 'New' | translate }}</span>
                  </div>
                }
              </div>
            }
          </div></div>
        </div>
        }

        <!-- Parameter -->
        @if (shows('parameter')) {
        <div [class]="parameter().on || only() ? 'col-xs-12' : cardColumns">
          <div class="card m-b-8" [class.tdot-new]="added()?.kinds?.has('parameter')"><div class="card-block p-8">
            <div class="d-flex a-i-center gap-8" [class.hidden]="!!only()">
              <label class="c8y-switch">
                <input type="checkbox" [checked]="parameter().on" [disabled]="readonly()" (change)="toggle('parameter', $any($event.target).checked)" />
                <span></span>
                <span><i class="m-r-4" [c8yIcon]="kinds.parameter.icon"></i>{{ 'Parameter' | translate }}</span>
              </label>
              @if (added()?.kinds?.has('parameter')) {
                <span class="tag tag--warning">{{ 'New' | translate }}</span>
              }
            </div>
            @if (parameter().on && parameter().implicit && !only()) {
              <p class="text-muted small m-t-4 m-b-0">{{ 'On because access is' | translate }} {{ point()['access'] }}</p>
            }
            @if (parameter().on && !parameter().writable) {
              <p class="text-muted small m-t-4 m-b-0">{{ 'Cumulocity shows its value read-only.' | translate }}</p>
            }
            @if (parameter().on && paths().length) {
              <p class="small m-t-4 m-b-0">
                <span class="text-muted">{{ 'Published as' | translate }}</span>
                @for (path of paths(); track path) {
                  <code class="m-l-4">{{ path }}</code>
                }
              </p>
            }
            @if (parameter().on) {
              <div class="row d-flex flex-wrap m-t-8">
                <tdot-input [label]="'Set' | translate" kind="list" [value]="ownOptions().set" [placeholder]="sets().join(', ')" [hint]="optionHint('set')" [error]="state.error(base() + '/meta/parameter/set')" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setParameter({ set: $any($event) })" />
                <tdot-input [label]="'Group' | translate" kind="list" [value]="ownOptions().group" [placeholder]="listText(parameter().group ?? 'control')" [hint]="optionHint('group')" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setParameter({ group: $any($event) })" />
                <tdot-input [label]="'Key' | translate" [value]="ownOptions().key" [placeholder]="parameter().key ?? id()" [hint]="optionHint('key')" [error]="state.error(base() + '/meta/parameter/key')" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setParameter({ key: $any($event) })" />
                <tdot-input [label]="'Fragment' | translate" [value]="ownOptions().fragment" [placeholder]="parameter().fragment" [hint]="optionHint('fragment')" [error]="state.error(base() + '/meta/parameter/fragment')" [readonly]="readonly()" [columns]="fieldColumns" (valueChange)="setParameter({ fragment: $any($event) })" />
              </div>
            }
          </div></div>
        </div>
        }
      </div>
    }
  `,
  // Not installed yet: the warning color of a changed row in the table.
  styles: [
    `
      .tdot-new {
        box-shadow: inset 3px 0 0 var(--c8y-palette-status-warning), 0 0 0 1px var(--c8y-palette-status-warning);
      }
    `,
  ],
})
export class PointCardsComponent {
  readonly state = inject(FormState);
  /** The point's path, as the drawer's state knows it. */
  readonly base = input.required<string>();
  /** The point as the device gets it, its library point merged in. */
  readonly point = input.required<Config>();
  readonly context = input.required<PointContext>();
  readonly protocol = input('');
  readonly deviceType = input<string>();
  readonly readonly = input(false);
  /** The kinds, alarms and events that are not installed yet: their cards say New. */
  readonly added = input<NewKinds>();
  /** One card alone, without its switch: the fields of a line in Browse server's rows. */
  readonly only = input<CardKind>();

  readonly kinds = KINDS;
  readonly cardColumns = CARD_COLUMNS;
  readonly fieldColumns = 'col-xs-12 col-sm-4';
  readonly parseValues = parseValues;
  readonly alsoText = alsoText;
  readonly listText = listText;
  private readonly switches: Readonly<Record<CardKind, SwitchMemory>> = {
    measurement: new SwitchMemory(),
    alarm: new SwitchMemory(),
    event: new SwitchMemory(),
    parameter: new SwitchMemory(),
  };
  /** What each choice of When held, for a choice back. */
  private readonly alarmWhens = new ChoiceMemories<HeldWhen>();
  private readonly eventWhens = new ChoiceMemories<HeldWhen>();

  readonly id = computed(() => String(this.point()['id'] ?? ''));
  readonly shows = (kind: CardKind): boolean => !this.only() || this.only() === kind;
  /** What the point's value is, which decides the conditions it can meet. */
  readonly valueKind = computed(() => valueKind(this.point()));
  readonly isMethod = computed(() => this.point()['access'] === 'call_method' || (kindsOf(this.point()).length === 1 && kindsOf(this.point())[0] === 'method'));
  readonly measurement = computed(() => measurementCard(this.point()));
  readonly names = computed(() => measurementNamesInForce(this.context()));
  readonly alarms = computed<AlarmSpec[]>(() => alarmsOf(this.point()));
  readonly events = computed<EventSpec[]>(() => eventsOf(this.point()));
  readonly parameter = computed(() => parameterCard(this.point()));
  readonly sets = computed(() => parameterSets(this.point(), this.deviceType(), this.protocol()));
  /** Where the parameter is published: each set with its key, or the fragment alone. */
  readonly paths = computed(() => parameterPaths(this.point(), this.deviceType(), this.protocol(), this.id()));
  readonly alarmDefault = computed(() => alarmDefaults(this.id()));
  readonly eventDefault = computed(() => eventDefaults(this.id()));
  readonly eventDefaults = eventDefaults;

  /** The point's own table, which every card writes; an inherited point's is the library's. */
  private readonly own = computed<Config>(() => this.state.value(this.base()) ?? {});
  /** The names the point sets itself: the fields show the others as what applies without them. */
  readonly ownNames = computed(() => measurementCard(this.own()));
  readonly ownOptions = computed(() => parameterCard(this.own()));
  private readonly library = computed(() => (this.readonly() ? undefined : this.context().libraryPoint));

  private write(point: Config): void {
    this.state.set(this.base(), point);
  }

  /**
   * Whether the Alarm or Event card says New: its kind is not installed, or its only alarm or
   * event isn't. With `one`, one of several: that one isn't, while the card doesn't say it for all.
   */
  isNew(kind: 'alarm' | 'event', all: readonly (AlarmSpec | EventSpec)[], one?: AlarmSpec | EventSpec): boolean {
    const added = this.added();
    if (!added) {
      return false;
    }
    const types = kind === 'alarm' ? added.alarms : added.events;
    const card = added.kinds.has(kind) || (all.length === 1 && types.size > 0);
    return one ? !card && types.has(one.type ?? (kind === 'alarm' ? this.alarmDefault() : this.eventDefault()).type) : card;
  }

  nameHint(key: 'type' | 'fragment' | 'series'): string | undefined {
    if (this.ownNames()[key] !== undefined) {
      return undefined;
    }
    const inForce = this.names()[key];
    // In single output the gateway's measurement flow names what the point leaves open.
    return inForce.source === 'default' && !isGrouped(this.context().config) ? "The gateway's ot-measurement settings apply" : hintFor(inForce);
  }

  /**
   * A field of the parameter: that another field leaves it out, else where it comes from when the
   * point doesn't set it itself, else what it is for.
   */
  optionHint(key: 'set' | 'group' | 'key' | 'fragment'): string {
    const unused = parameterFieldUnused(key, this.parameter());
    if (unused) {
      return unused;
    }
    const inherited = this.ownOptions()[key] === undefined && this.parameter()[key] !== undefined;
    return inherited ? hintFor({ value: undefined, source: 'library', library: this.context().library }) : PARAMETER_FIELD_HINTS[key];
  }

  toggle(kind: CardKind, on: boolean): void {
    this.write(withCard(this.own(), kind, on, this.library(), this.switches[kind]));
  }

  setMeasurement(change: { type?: string; fragment?: string; series?: string }): void {
    this.write(withMeasurement(this.own(), { ...this.ownNames(), on: true, ...change }, this.library()));
  }

  /** The conditions an alarm can have, with the one it has. */
  alarmWhen(alarm: AlarmSpec): InputOption[] {
    return conditionOps(this.valueKind(), alarm.when.op).map(value => ({ value, label: WHEN[value] }));
  }

  eventWhen(event: EventSpec): InputOption[] {
    return [{ value: 'change', label: gettext('On change') }, ...conditionOps(this.valueKind(), event.when?.op).map(value => ({ value, label: EVENT_WHEN[value] }))];
  }

  /** What a limit's or values' field says while it is empty. */
  valueError(when: Condition): string | undefined {
    return !this.readonly() && needsValue(when) ? VALUE_NEEDED : undefined;
  }

  setAlarm(i: number, change: Partial<AlarmSpec>): void {
    this.write(withAlarms(this.own(), this.alarms().map((a, j) => (j === i ? { ...a, ...change } : a)), this.library()));
  }

  setAlarmWhen(i: number, op: Op | undefined): void {
    if (op) {
      this.write(withAlarms(this.own(), this.alarms().map((a, j) => (j === i ? withAlarmOp(a, op, this.alarmWhens.at(i)) : a)), this.library()));
    }
  }

  addAlarm(): void {
    this.write(withAlarms(this.own(), [...this.alarms(), { when: startCondition(this.valueKind()) }], this.library()));
  }

  removeAlarm(i: number): void {
    this.alarmWhens.remove(i);
    this.write(withAlarms(this.own(), this.alarms().filter((_, j) => j !== i), this.library()));
  }

  setEvent(i: number, change: Partial<EventSpec>): void {
    this.write(withEvents(this.own(), this.events().map((e, j) => (j === i ? { ...e, ...change } : e)), this.library()));
  }

  setEventWhen(i: number, op: Op | 'change' | undefined): void {
    this.write(withEvents(this.own(), this.events().map((e, j) => (j === i ? withEventOp(e, op ?? 'change', this.eventWhens.at(i)) : e)), this.library()));
  }

  setParameter(change: { set?: string | string[]; group?: string | string[]; key?: string; fragment?: string }): void {
    this.write(withParameter(this.own(), { ...this.ownOptions(), on: true, ...change }, this.library()));
  }

  valuesText(when: Condition): string {
    return 'values' in when ? when.values.join(', ') : '';
  }
}
