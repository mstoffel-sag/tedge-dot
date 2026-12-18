import { Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import { groupingOf } from '../../generated/batch';
import { getAt, type Config } from '../../generated/config-builder';
import { inheritedProblem } from '../../shared/grouping-check';
import { type InForce, type PointContext, groupingInForce, reportInForce, inheritedPolicies } from '../../shared/in-force';
import { mergePoint } from '../../shared/libraries';
import { durationText } from '../../shared/point-views';
import { everyEvent } from '../../shared/point-meta';
import { aggregateConflict, raisedHeartbeat, reportNames } from '../../shared/report-check';
import { type Inherited, type LeftModes, type Transmit, type TransmitMode, isDurationPath, limitsInterval, otherPolicyError, switchAggregates, switchTransmit, tidyDuration, transmitInForce, withTransmit } from '../../shared/transmit';
import { FormInputComponent, FormState, type InputOption } from '../form-parts';

const MODES: (InputOption & { value: TransmitMode })[] = [
  { value: 'every', label: gettext('Every reading') },
  { value: 'change', label: gettext('On change') },
  { value: 'interval', label: gettext('Every interval') },
];
const AGGREGATE_NAMES = ['mean', 'min', 'max', 'last'];

/**
 * Transmit: what a table's readings send, for a point, a device or the connector. The fields show
 * the table's own keys, with what it inherits as placeholders; a change writes the table's
 * `report` and `grouping` with `withTransmit`, which keeps only what differs from the inherited
 * values. Every interval is for grouped output.
 */
@Component({
  selector: 'tdot-transmit',
  imports: [CoreModule, FormInputComponent],
  host: { style: 'display: contents' },
  template: `
    <tdot-input
      [label]="'Transmit' | translate"
      kind="choice"
      [options]="modes()"
      [value]="current().mode"
      [readonly]="readonly()"
      [hint]="modeHint()"
      [error]="otherError()"
      [columns]="columns()"
      (valueChange)="setMode($any($event))"
    />
    @switch (current().mode) {
      @case ('every') {
        <ng-container *ngTemplateOutlet="atMostEvery" />
        <ng-container *ngTemplateOutlet="heartbeat" />
      }
      @case ('change') {
        <tdot-input [label]="'Deadband' | translate" [value]="own('report', 'deadband')" [placeholder]="parentText('deadband')" [error]="error('report/deadband')" [readonly]="readonly()" [columns]="columns()" (valueChange)="set('deadband', $event)" />
        <ng-container *ngTemplateOutlet="atMostEvery" />
        <tdot-input [label]="'Debounce' | translate" [value]="own('report', 'debounce')" [placeholder]="parentText('debounce')" [error]="error('report/debounce')" [readonly]="readonly()" [columns]="columns()" (valueChange)="set('debounce', $event)" />
        <ng-container *ngTemplateOutlet="heartbeat" />
      }
      @case ('interval') {
        <tdot-input [label]="'Every' | translate" [value]="own('grouping', 'every')" [placeholder]="parentText('every')" [error]="everyError()" [hint]="everyHint()" [readonly]="readonly()" [columns]="columns()" (valueChange)="set('every', $event)" />
        @if (showsLimit()) {
          <ng-container *ngTemplateOutlet="atMostEvery" />
        }
        <fieldset [class]="columns()">
          <legend class="small text-medium m-b-4">{{ 'Aggregates' | translate }}</legend>
          <div class="d-flex flex-wrap gap-8">
            @for (name of aggregateNames; track name) {
              <label class="c8y-checkbox">
                <input type="checkbox" [checked]="aggregates().includes(name)" [disabled]="readonly()" (change)="toggleAggregate(name, $any($event.target).checked)" />
                <span></span>
                <span>{{ name }}</span>
              </label>
            }
          </div>
        </fieldset>
        @if (ruledOut(); as names) {
          <div class="col-xs-12">
            <div class="alert alert-warning" role="status">
              {{ 'Aggregates need every reading. Still on:' | translate }} {{ names }}
              @if (!readonly()) {
                <button type="button" class="btn btn-default btn-sm m-l-8" (click)="switchOffReport()">{{ 'Switch off' | translate }}</button>
              }
            </div>
          </div>
        }
      }
    }
    <ng-template #atMostEvery>
      <tdot-input [label]="'At most every' | translate" [value]="own('report', 'min_interval')" [placeholder]="parentText('min_interval')" [error]="error('report/min_interval')" [readonly]="readonly()" [columns]="columns()" (valueChange)="set('min_interval', $event)" />
    </ng-template>
    <ng-template #heartbeat>
      <tdot-input [label]="'Heartbeat' | translate" [value]="own('report', 'max_interval')" [placeholder]="parentText('max_interval')" [error]="error('report/max_interval')" [hint]="heartbeatHint()" [readonly]="readonly()" [columns]="columns()" (valueChange)="set('max_interval', $event)" />
    </ng-template>
  `,
})
export class TransmitComponent {
  readonly state = inject(FormState);
  /** The path of the table: `/connector`, `/device/0` or a point. */
  readonly base = input.required<string>();
  /** The point's context; without it, the table is the connector's or a device's. */
  readonly context = input<PointContext>();
  /** For a device's table: its index. */
  readonly device = input<number>();
  readonly grouped = input(false);
  readonly readonly = input(false);
  readonly columns = input('col-xs-12 col-sm-6 col-md-3');

  /** What the choices left behind, for a choice taken back before Apply. */
  private readonly left = signal<LeftModes>(new Map());

  readonly aggregateNames = AGGREGATE_NAMES;
  readonly table = computed<Config>(() => this.state.value(this.base()) ?? {});
  /** The values in force with the table's own keys, and without them. */
  private readonly levels = computed(() => {
    const config = this.state.config();
    const ctx = this.context();
    const full: PointContext = ctx ?? { config, device: this.device(), point: {} };
    const parent: PointContext = ctx
      ? { ...ctx, point: {} }
      : this.device() !== undefined
        ? { config, point: {} }
        : { config: { ...config, connector: { ...(config['connector'] ?? {}), report: undefined, grouping: undefined, batch: undefined } }, point: {} };
    const grouping = groupingInForce(full);
    const report = reportInForce(full);
    return {
      grouping,
      report,
      current: transmitInForce(report, grouping),
      parentReport: reportInForce(parent),
      parentGrouping: groupingInForce(parent),
    };
  });
  readonly current = computed<Transmit>(() => this.levels().current);
  readonly parent = computed<Transmit>(() => transmitInForce(this.levels().parentReport, this.levels().parentGrouping));
  readonly modes = computed(() => MODES.filter(m => m.value !== 'interval' || this.grouped() || this.current().mode === 'interval' || this.left().has('interval')));
  readonly aggregates = computed(() => this.current().aggregates ?? []);
  readonly modeHint = computed(() => {
    const mode = this.parent().mode;
    const inForce = this.current().mode === mode ? undefined : `Default: ${MODES.find(m => m.value === mode)?.label.toLowerCase()}`;
    // Every interval is left out of the choices in single output: say why.
    const single = this.grouped() ? undefined : 'Values every interval need grouped output.';
    return [inForce, single].filter(Boolean).join('. ') || undefined;
  });

  /**
   * At most every also holds back what Every interval sends: its field shows while a value is set or
   * in force, so that it can be seen and switched off. It then stays until another choice or point.
   */
  readonly showsLimit = linkedSignal<{ place: string; here: boolean; set: boolean }, boolean>({
    source: () => ({
      place: `${this.base()} ${this.current().mode}`,
      here: this.current().mode === 'interval' && !this.aggregates().length,
      set: limitsInterval(this.current(), this.own('report', 'min_interval')),
    }),
    computation: (now, before) => now.here && (now.set || (!!before?.value && before.source.place === now.place)),
  });
  private readonly conflict = computed(() => {
    const { report, grouping } = this.levels();
    const conflict = aggregateConflict(report, grouping);
    const ctx = this.context();
    if (!conflict || (ctx ? everyEvent(ctx.libraryPoint ? mergePoint(ctx.libraryPoint, ctx.point) : ctx.point) : !this.error(conflict.later.path))) {
      // At a device or the connector it only counts where a point ends up with it, as the checks say.
      return undefined;
    }
    return conflict;
  });
  /** The report settings that aggregates rule out, by name. */
  readonly ruledOut = computed(() => (this.conflict() ? reportNames(this.conflict()!.keys) : undefined));
  /** An error no field here shows, such as one of a key another policy has; Group by and Window have the connector's. */
  readonly otherError = computed(() =>
    otherPolicyError(this.state.errors(), this.base(), this.current().mode, [
      ...(this.base() === '/connector' ? ['grouping/by', 'grouping/window'] : []),
      ...(this.showsLimit() ? ['report/min_interval'] : []),
      ...(this.conflict() ? [this.conflict()!.later.path] : []),
    ])
  );
  /** A shorter Heartbeat from another level is not the one that counts. */
  readonly heartbeatHint = computed(() => {
    const raised = raisedHeartbeat(this.levels().report);
    return raised && `Uses ${raised}, twice At most every`;
  });
  readonly everyError = computed(
    () => this.error('grouping/every') ?? inheritedProblem(this.state.errors(), this.levels().grouping, 'every', this.context()?.device ?? this.device())
  );
  /** Where else the duration can be set: the connector's and a device's at each point, a library point's at the device. */
  readonly everyHint = computed(() => {
    const ctx = this.context();
    if (this.current().every !== undefined || (ctx && ctx.device !== undefined)) {
      return undefined;
    }
    return ctx ? gettext('Needed here or at the device') : gettext('Needed here or at each point');
  });

  constructor() {
    // Another point in the same drawer starts with its own.
    effect(() => {
      this.base();
      this.left.set(new Map());
    });
  }

  own(table: 'report' | 'grouping', key: string): unknown {
    // The older key `batch` holds a grouping too; withTransmit writes it as `grouping`.
    return table === 'grouping' ? groupingOf(this.table())?.[key] : getAt(this.table(), `/${table}/${key}`);
  }

  error(path: string): string | undefined {
    return this.state.error(`${this.base()}/${path}`) ?? this.state.error(`${this.base()}/${path.replace('grouping/', 'batch/')}`);
  }

  /** What an empty field inherits, also from a parent with another mode. */
  parentText(key: 'deadband' | 'min_interval' | 'debounce' | 'max_interval' | 'every'): string {
    const { parentReport, parentGrouping } = this.levels();
    const value = key === 'every' ? parentGrouping.every.value : parentReport[key].value;
    return value === undefined ? '' : key === 'deadband' ? String(value) : durationText(value);
  }

  setMode(mode: TransmitMode | undefined): void {
    if (mode) {
      const { table, left } = switchTransmit(this.table(), this.current(), mode, this.levels().grouping, this.inherited(), this.left());
      this.left.set(left);
      this.state.set(this.base(), table);
    }
  }

  set(key: keyof Transmit, value: unknown): void {
    this.write({ ...this.current(), [key]: typeof value === 'string' && isDurationPath(key) ? tidyDuration(value) : value });
  }

  toggleAggregate(name: string, on: boolean): void {
    const names = new Set(this.aggregates());
    if (on) {
      names.add(name);
    } else {
      names.delete(name);
    }
    const { table, left } = switchAggregates(this.table(), this.current(), AGGREGATE_NAMES.filter(n => names.has(n)), this.inherited(), this.left());
    this.left.set(left);
    this.state.set(this.base(), table);
  }

  /** As choosing the aggregates does: each report setting in force goes, or is switched off where it is inherited. */
  switchOffReport(): void {
    this.write(this.current());
  }

  /** A point passes its library point too, whose grouping merges with the point's first. */
  private inherited(): Inherited {
    const ctx = this.context();
    return ctx ? inheritedPolicies(ctx) : { report: valuesOf(this.levels().parentReport), grouping: valuesOf(this.levels().parentGrouping) };
  }

  private write(next: Transmit): void {
    this.state.set(this.base(), withTransmit(this.table(), next, this.inherited()));
  }
}

function valuesOf(inForce: Record<string, InForce>): Config {
  return Object.fromEntries(Object.entries(inForce).filter(([, v]) => v.value !== undefined).map(([k, v]) => [k, v.value]));
}
