import { Component, computed, input, signal } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';

import {
  type Preview,
  type PreviewAlarm,
  type PreviewEvent,
  type PreviewMeasurement,
  type PreviewSet,
  alarmJson,
  eventJson,
  measurementJson,
  setJson,
} from '../../shared/new-point-names';
import { KINDS } from './points-table.component';

/** Entries of a fragment or set shown before Show more. */
const FIRST = 3;

/**
 * What Add creates in Cumulocity, read-only (design.md of browse-server-drawer, D12): measurements
 * holding their fragments and series, parameter sets holding their keys, alarm and event types, each
 * kind with the JSON of its open entry. With more than one measurement type or set, each is a closed
 * row with its counts; a fragment or set shows 3 entries and Show more.
 */
@Component({
  selector: 'tdot-scan-preview',
  imports: [CoreModule],
  styles: [
    `
      .tdot-json {
        font-size: 12px;
        max-height: 24em;
        overflow: auto;
        white-space: pre;
        margin: 0;
      }
      .tdot-box {
        border: 1px solid var(--c8y-root-component-border-color, #e1e1e1);
        border-radius: 4px;
        padding: 8px;
        margin-bottom: 8px;
      }
      .tdot-box .tdot-box {
        border-left: 3px solid var(--c8y-brand-primary);
      }
      .tdot-label {
        font-size: 11px;
        letter-spacing: 0.04em;
        text-transform: uppercase;
      }
      .tdot-entry {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 8px;
        align-items: baseline;
        padding: 2px 0;
      }
      .tdot-entry code {
        font-size: 11px;
      }
      .tdot-warn {
        background: var(--c8y-palette-status-warning-light, #fff4d6);
      }
      .tdot-closed {
        width: 100%;
        text-align: left;
        white-space: normal;
      }
    `,
  ],
  template: `
    @if (limited()) {
      <p class="text-muted small">{{ 'Of the first 5 000 points.' | translate }}</p>
    }

    <!-- Measurements -->
    <div class="card m-b-8"><div class="card-block p-8">
      <div class="d-flex a-i-center gap-8 m-b-8">
        <i [c8yIcon]="kinds.measurement.icon"></i><strong>{{ 'Measurements' | translate }}</strong>
        <span class="m-l-auto text-muted small">
          @if (preview().measurements.length) {
            {{ (preview().grouped ? 'One measurement per reading' : 'One measurement per point') | translate }} · {{ seriesCount() }} {{ (seriesCount() === 1 ? 'series' : 'series') | translate }}
          } @else {
            {{ 'None' | translate }}
          }
        </span>
      </div>
      @if (preview().measurements.length) {
        <div class="row">
          <div class="col-xs-12 col-lg-7">
            @for (m of preview().measurements; track m.type) {
              @let open = isOpen('m', m.type, preview().measurements.length);
              <div class="tdot-box">
                @if (preview().measurements.length > 1) {
                  <button type="button" class="btn btn-link p-0 tdot-closed" [attr.aria-expanded]="open" (click)="toggle('m', m.type)">
                    <span class="tdot-label text-muted">{{ 'Measurement' | translate }}</span> <strong>{{ m.type }}</strong>
                    <span class="text-muted"> · {{ m.fragments.length }} {{ (m.fragments.length === 1 ? 'fragment' : 'fragments') | translate }} · {{ m.series }} {{ 'series' | translate }}</span>
                    @if (m.warnings) {
                      <span class="text-warning-dark"> · <i c8yIcon="exclamation-triangle"></i> {{ m.warnings }}</span>
                    }
                    <i class="m-l-4" [c8yIcon]="open ? 'chevron-up' : 'chevron-down'"></i>
                  </button>
                } @else {
                  <span class="tdot-label text-muted">{{ 'Measurement' | translate }}</span> <strong>{{ m.type }}</strong>
                }
                @if (open) {
                  @for (f of m.fragments; track f.name) {
                    <div class="tdot-box m-t-8">
                      <span class="tdot-label text-muted">{{ 'Fragment' | translate }}</span> <strong>{{ f.name }}</strong>
                      @for (s of firstOf('f', m.type + ' ' + f.name, f.series); track s.name) {
                        <div class="tdot-entry" [class.tdot-warn]="s.points.length > 1">
                          <span>{{ s.name }}</span>
                          @if (s.unit) {
                            <span class="text-muted">{{ s.unit }}</span>
                          }
                          <span class="m-l-auto">
                            @for (id of s.points; track id) {
                              <code class="m-l-4">{{ id }}</code>
                            }
                          </span>
                          @if (s.points.length > 1) {
                            <small class="d-block w-100 text-warning-dark"><i c8yIcon="exclamation-triangle"></i> {{ s.points.length }} {{ 'points write one series' | translate }}</small>
                          }
                        </div>
                      }
                      @if (f.series.length > first && !shownAll('f', m.type + ' ' + f.name)) {
                        <button type="button" class="btn btn-link btn-xs p-0" (click)="showAll('f', m.type + ' ' + f.name)">{{ 'Show more' | translate }} <span class="text-muted">· {{ f.series.length - first }}</span></button>
                      }
                    </div>
                  }
                }
              </div>
            }
          </div>
          <div class="col-xs-12 col-lg-5">
            <pre class="tdot-json" [attr.aria-label]="'JSON of the measurement' | translate">{{ measurementJson(selectedMeasurement()!, preview().grouped) }}</pre>
          </div>
        </div>
      }
    </div></div>

    <!-- Alarms -->
    <div class="card m-b-8"><div class="card-block p-8">
      <div class="d-flex a-i-center gap-8 m-b-8">
        <i [c8yIcon]="kinds.alarm.icon"></i><strong>{{ 'Alarms' | translate }}</strong>
        <span class="m-l-auto text-muted small">{{ preview().alarms.length ? preview().alarms.length + ' ' + ((preview().alarms.length === 1 ? 'type' : 'types') | translate) : ('None' | translate) }}</span>
      </div>
      @if (preview().alarms.length) {
        <div class="row">
          <div class="col-xs-12 col-lg-7">
            @for (a of firstOf('a', '', preview().alarms); track a.type) {
              <button type="button" class="btn btn-link p-0 tdot-closed tdot-entry" [attr.aria-pressed]="selectedAlarm() === a" (click)="selected.set({ kind: 'a', name: a.type })">
                <span [class.text-bold]="selectedAlarm() === a">{{ a.type }}</span>
                <span class="text-muted">{{ a.severity }} · {{ a.condition }}</span>
                <span class="m-l-auto">
                  @for (id of a.points; track id) {
                    <code class="m-l-4">{{ id }}</code>
                  }
                </span>
              </button>
            }
            @if (preview().alarms.length > first && !shownAll('a', '')) {
              <button type="button" class="btn btn-link btn-xs p-0" (click)="showAll('a', '')">{{ 'Show more' | translate }} <span class="text-muted">· {{ preview().alarms.length - first }}</span></button>
            }
          </div>
          <div class="col-xs-12 col-lg-5">
            <pre class="tdot-json" [attr.aria-label]="'JSON of the alarm' | translate">{{ alarmJson(selectedAlarm()!) }}</pre>
          </div>
        </div>
      }
    </div></div>

    <!-- Parameters -->
    <div class="card m-b-8"><div class="card-block p-8">
      <div class="d-flex a-i-center gap-8 m-b-8">
        <i [c8yIcon]="kinds.parameter.icon"></i><strong>{{ 'Parameters' | translate }}</strong>
        <span class="m-l-auto text-muted small">{{ preview().sets.length ? preview().sets.length + ' ' + ((preview().sets.length === 1 ? 'set' : 'sets') | translate) : ('None' | translate) }}</span>
      </div>
      @if (preview().sets.length) {
        <div class="row">
          <div class="col-xs-12 col-lg-7">
            @for (s of preview().sets; track s.name) {
              @let open = isOpen('s', s.name, preview().sets.length);
              <div class="tdot-box" [class.has-error]="!!s.error">
                @if (preview().sets.length > 1) {
                  <button type="button" class="btn btn-link p-0 tdot-closed" [attr.aria-expanded]="open" (click)="toggle('s', s.name)">
                    <span class="tdot-label text-muted">{{ (s.literal ? 'Fragment' : 'Set') | translate }}</span> <strong [class.text-danger]="!!s.error">{{ s.name }}</strong>
                    <span class="text-muted"> · {{ s.keys.length }} {{ (s.keys.length === 1 ? 'key' : 'keys') | translate }}</span>
                    @if (s.warnings) {
                      <span class="text-warning-dark"> · <i c8yIcon="exclamation-triangle"></i> {{ s.warnings }}</span>
                    }
                    <i class="m-l-4" [c8yIcon]="open ? 'chevron-up' : 'chevron-down'"></i>
                  </button>
                } @else {
                  <span class="tdot-label text-muted">{{ (s.literal ? 'Fragment' : 'Set') | translate }}</span> <strong [class.text-danger]="!!s.error">{{ s.name }}</strong>
                }
                @if (s.error) {
                  <small class="d-block text-danger"><i c8yIcon="exclamation-circle"></i> {{ s.error | translate }}</small>
                }
                @if (open && !s.literal) {
                  @for (k of firstOf('k', s.name, s.keys); track k.key) {
                    <div class="tdot-entry" [class.tdot-warn]="k.points.length > 1">
                      <span>{{ k.key }}</span>
                      <span class="m-l-auto">
                        @for (id of k.points; track id) {
                          <code class="m-l-4">{{ id }}</code>
                        }
                      </span>
                    </div>
                  }
                  @if (s.keys.length > first && !shownAll('k', s.name)) {
                    <button type="button" class="btn btn-link btn-xs p-0" (click)="showAll('k', s.name)">{{ 'Show more' | translate }} <span class="text-muted">· {{ s.keys.length - first }}</span></button>
                  }
                } @else if (open) {
                  <div class="tdot-entry">
                    <span class="m-l-auto">
                      @for (id of s.keys[0]?.points ?? []; track id) {
                        <code class="m-l-4">{{ id }}</code>
                      }
                    </span>
                  </div>
                }
              </div>
            }
          </div>
          <div class="col-xs-12 col-lg-5">
            <pre class="tdot-json" [attr.aria-label]="'JSON of the parameter set' | translate">{{ setJson(selectedSet()!) }}</pre>
          </div>
        </div>
      }
    </div></div>

    <!-- Events -->
    <div class="card m-b-8"><div class="card-block p-8">
      <div class="d-flex a-i-center gap-8 m-b-8">
        <i [c8yIcon]="kinds.event.icon"></i><strong>{{ 'Events' | translate }}</strong>
        <span class="m-l-auto text-muted small">{{ preview().events.length ? preview().events.length + ' ' + ((preview().events.length === 1 ? 'type' : 'types') | translate) : ('None' | translate) }}</span>
      </div>
      @if (preview().events.length) {
        <div class="row">
          <div class="col-xs-12 col-lg-7">
            @for (e of firstOf('e', '', preview().events); track e.type) {
              <button type="button" class="btn btn-link p-0 tdot-closed tdot-entry" [attr.aria-pressed]="selectedEvent() === e" (click)="selected.set({ kind: 'e', name: e.type })">
                <span [class.text-bold]="selectedEvent() === e">{{ e.type }}</span>
                <span class="text-muted">{{ e.condition }}</span>
                <span class="m-l-auto">
                  @for (id of e.points; track id) {
                    <code class="m-l-4">{{ id }}</code>
                  }
                </span>
              </button>
            }
            @if (preview().events.length > first && !shownAll('e', '')) {
              <button type="button" class="btn btn-link btn-xs p-0" (click)="showAll('e', '')">{{ 'Show more' | translate }} <span class="text-muted">· {{ preview().events.length - first }}</span></button>
            }
          </div>
          <div class="col-xs-12 col-lg-5">
            <pre class="tdot-json" [attr.aria-label]="'JSON of the event' | translate">{{ eventJson(selectedEvent()!) }}</pre>
          </div>
        </div>
      }
    </div></div>
  `,
})
export class ScanPreviewComponent {
  readonly preview = input.required<Preview>();
  /** Whether Preview holds only the first points of more. */
  readonly limited = input(false);

  readonly kinds = KINDS;
  readonly first = FIRST;
  readonly measurementJson = measurementJson;
  readonly alarmJson = alarmJson;
  readonly eventJson = eventJson;
  readonly setJson = setJson;

  /** The open measurement types and sets, by kind and name. */
  private readonly opened = signal<ReadonlySet<string>>(new Set());
  /** Lists shown in full, by kind and name. */
  private readonly full = signal<ReadonlySet<string>>(new Set());
  /** The entry whose JSON shows: the last one opened or picked. */
  readonly selected = signal<{ kind: 'm' | 's' | 'a' | 'e'; name: string } | undefined>(undefined);

  readonly seriesCount = computed(() => this.preview().measurements.reduce((n, m) => n + m.series, 0));
  readonly selectedMeasurement = computed(() => this.pick<PreviewMeasurement>('m', this.preview().measurements, m => m.type));
  readonly selectedSet = computed(() => this.pick<PreviewSet>('s', this.preview().sets, s => s.name));
  readonly selectedAlarm = computed(() => this.pick<PreviewAlarm>('a', this.preview().alarms, a => a.type));
  readonly selectedEvent = computed(() => this.pick<PreviewEvent>('e', this.preview().events, e => e.type));

  /** One entry is open by itself; of more, the ones the user opened. */
  isOpen(kind: 'm' | 's', name: string, count: number): boolean {
    return count === 1 || this.opened().has(`${kind} ${name}`);
  }

  toggle(kind: 'm' | 's', name: string): void {
    const key = `${kind} ${name}`;
    const next = new Set(this.opened());
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
      this.selected.set({ kind, name });
    }
    this.opened.set(next);
  }

  firstOf<T>(kind: string, name: string, list: readonly T[]): readonly T[] {
    return this.shownAll(kind, name) ? list : list.slice(0, FIRST);
  }

  shownAll(kind: string, name: string): boolean {
    return this.full().has(`${kind} ${name}`);
  }

  showAll(kind: string, name: string): void {
    this.full.set(new Set(this.full()).add(`${kind} ${name}`));
  }

  /** The entry of `kind` picked last, else the first. */
  private pick<T>(kind: 'm' | 's' | 'a' | 'e', list: readonly T[], name: (entry: T) => string): T | undefined {
    const selected = this.selected();
    return (selected?.kind === kind ? list.find(entry => name(entry) === selected.name) : undefined) ?? list[0];
  }
}
