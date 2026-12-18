import { Component, computed, input, output } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';

import { ALARM_SEVERITIES, type AlarmDuration, type AlarmSpec, alsoText, keptKeys } from '../../shared/point-meta';
import { tidyDuration } from '../../shared/transmit';
import { NOT_A_DURATION } from '../../shared/validation';
import { FormInputComponent, FormSectionComponent, type InputOption } from '../form-parts';

/** What the flow uses for the keys an alarm leaves out. */
export interface AlarmDefaults {
  type: string;
  severity: string;
  text: string;
  /** With the durations of a connection alarm, which has them by default. */
  after?: string;
  repeat_after?: string;
}

/**
 * The fields of one alarm, of a point or of a device's connection. The two differ in when they
 * stand, so the choices come from outside, and the value of the condition is projected next to it.
 * What the flow skips the alarm for, and keys without a field, stand below.
 */
@Component({
  selector: 'tdot-alarm-fields',
  imports: [CoreModule, FormInputComponent, FormSectionComponent],
  host: { class: 'd-block' },
  template: `
    <div class="row d-flex flex-wrap m-t-8" [class.separator-top]="!first()">
      <tdot-input [label]="'When' | translate" kind="choice" [options]="whenOptions()" [value]="when()" [readonly]="readonly()" [columns]="columns()" (valueChange)="whenChange.emit($any($event))" />
      <ng-content />
      @if (also(); as text) {
        <p class="col-xs-12 small text-muted m-b-24">{{ text }}</p>
      }
      <tdot-input [label]="'Severity' | translate" kind="choice" [options]="severities" [value]="alarm().severity" [placeholder]="defaults().severity" [readonly]="readonly()" [columns]="columns()" (valueChange)="change({ severity: $any($event) })" />
      <tdot-input [label]="'Text' | translate" [value]="alarm().text" [placeholder]="defaults().text" [readonly]="readonly()" [columns]="textColumns()" (valueChange)="change({ text: $any($event) })" />
      @if (foldKey(); as key) {
        <!-- The rarely set type, in the card's Advanced fold: open while the alarm sets one. -->
        <div class="col-xs-12">
          <tdot-section [key]="key" title="Advanced" [detail]="alarm().type === undefined ? 'Type' : ''" [defaultOpen]="alarm().type !== undefined">
            <div class="row d-flex flex-wrap">
              <tdot-input [label]="'Type' | translate" [value]="alarm().type" [placeholder]="defaults().type" [readonly]="readonly()" [columns]="columns()" (valueChange)="change({ type: $any($event) })" />
            </div>
          </tdot-section>
        </div>
      } @else {
        <tdot-input [label]="'Type' | translate" [value]="alarm().type" [placeholder]="defaults().type" [readonly]="readonly()" [columns]="columns()" (valueChange)="change({ type: $any($event) })" />
      }
      @if (defaults().after) {
        <tdot-input [label]="'Raise after' | translate" [value]="alarm().after" [placeholder]="defaults().after" [error]="durationError('after')" [readonly]="readonly()" [columns]="columns()" (valueChange)="change({ after: duration($event) })" />
        <tdot-input [label]="'Repeat after' | translate" [value]="alarm().repeat_after" [placeholder]="defaults().repeat_after" [hint]="'0: off' | translate" [error]="durationError('repeat_after')" [readonly]="readonly()" [columns]="columns()" (valueChange)="change({ repeat_after: duration($event) })" />
      }
      @if (kept().length) {
        <p class="col-xs-12 text-muted small">{{ 'Also set, kept as is:' | translate }} @for (k of kept(); track k) {<code class="m-r-4">{{ k }}</code>}</p>
      }
      @for (key of unseenDurations(); track key) {
        <p class="col-xs-12 small text-danger"><i c8yIcon="exclamation-circle"></i> <code>{{ key }}</code>: {{ notADuration | translate }}</p>
      }
      <!-- Skipped, or never or always raised: it doesn't keep the file from being installed. -->
      @if (alarm().problem ?? alarm().warning; as text) {
        <p class="col-xs-12 small text-warning-dark"><i c8yIcon="exclamation-triangle"></i> {{ text | translate }}</p>
      }
      @if (removable()) {
        <div class="col-xs-12">
          @if (isNew()) {
            <span class="tag tag--warning m-r-8">{{ 'New' | translate }}</span>
          }
          @if (!readonly()) {
            <button type="button" class="btn btn-link btn-xs text-danger p-l-0" (click)="remove.emit()">{{ 'Remove alarm' | translate }}</button>
          }
        </div>
      }
    </div>
  `,
})
export class AlarmFieldsComponent {
  readonly alarm = input.required<AlarmSpec>();
  readonly defaults = input.required<AlarmDefaults>();
  /** The choices of When and the one that holds. */
  readonly whenOptions = input.required<readonly InputOption[]>();
  readonly when = input.required<string>();
  readonly first = input(true);
  /** Where a point's alarm keeps its Advanced fold open; without it, the type stands with the others. */
  readonly foldKey = input<string>();
  /** One of several. */
  readonly removable = input(false);
  readonly isNew = input(false);
  readonly readonly = input(false);
  readonly columns = input.required<string>();
  readonly textColumns = input.required<string>();

  readonly whenChange = output<string>();
  readonly alarmChange = output<Partial<AlarmSpec>>();
  readonly remove = output<void>();

  readonly severities: InputOption[] = ALARM_SEVERITIES.map(s => ({ value: s, label: s }));
  /** The rest of a condition of the point; a connection alarm's choice names all of it. */
  readonly also = computed(() => (this.defaults().after ? undefined : alsoText(this.alarm().when)));
  readonly kept = computed(() => keptKeys(this.alarm(), !!this.defaults().after));
  readonly notADuration = NOT_A_DURATION;
  /** The durations that are none and have no field to say so. */
  readonly unseenDurations = computed(() => (this.alarm().badDurations ?? []).filter(key => !this.defaults().after || key === 'repeat_max'));

  change(change: Partial<AlarmSpec>): void {
    this.alarmChange.emit(change);
  }

  durationError(key: AlarmDuration): string | undefined {
    return this.alarm().badDurations?.includes(key) ? NOT_A_DURATION : undefined;
  }

  duration(value: unknown): string | undefined {
    return typeof value === 'string' ? tidyDuration(value) : undefined;
  }
}
