import { Component, ElementRef, Injector, afterNextRender, computed, inject, input, model, output, signal } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import type { Config } from '../../generated/config-builder';
import type { PointSource } from '../../shared/add-device';
import { type ParsedList, listTemplate } from '../../shared/point-list';
import { type PointKind, VALUE_NEEDED, alarmNeedsValue, kindsOf } from '../../shared/point-meta';
import { newPointSub } from '../../shared/point-views';
import { pointAddress } from '../../shared/points-model';
import { kindChoices } from '../../shared/suggest';
import { saveCsv } from './save-csv';

/** The sources of new points, as Add device and the points table's Add points name them. */
export const SOURCE_LABELS: Record<PointSource, string> = {
  server: gettext('Browse server'),
  library: gettext('Library'),
  list: gettext('Paste a list'),
};

const KIND_LABEL: Record<PointKind, string> = {
  measurement: gettext('Measurement'),
  alarm: gettext('Alarm'),
  event: gettext('Event'),
  parameter: gettext('Parameter'),
  method: gettext('Method'),
};

/** "Measurement", "Alarm, Measurement" or "Not sent". */
function kindText(point: Config): string {
  const kinds = kindsOf(point);
  return kinds.length ? kinds.map(k => KIND_LABEL[k]).join(', ') : 'Not sent';
}

/** A point a source gives: `base` as the source has it, `point` as the kind sets it up. */
export interface NewPoint {
  key: string;
  base: Config;
  point: Config;
  kind?: PointKind;
  /** The kind is a suggestion that can be changed. */
  editable: boolean;
}

/** A long address breaks, so that the columns after it stay in a narrow drawer. */
const ADDRESS_WRAPS = 'td.text-monospace { overflow-wrap: anywhere; }';
/** Room for the longest kind, Measurement, which the address column would squeeze. */
const KIND_FITS = '.tdot-kind { min-width: 9.5em; }';

/** Rows shown at a time: a library or list can give thousands of points. */
const PAGE = 100;

/**
 * The points a library or a pasted list gives, before they are in the file: what each is and what
 * it becomes, with the kind as a choice where it is a suggestion. The points of ticked nodes are
 * `tdot-scan-rows`.
 */
@Component({
  selector: 'tdot-new-points',
  imports: [CoreModule],
  styles: [ADDRESS_WRAPS, KIND_FITS],
  template: `
    <table class="table table-condensed small">
      <thead>
        <tr>
          <th>{{ 'Point' | translate }}</th>
          <th>{{ 'Address' | translate }}</th>
          <th>{{ 'In Cumulocity' | translate }}</th>
          @if (notes()?.size) {
            <th>{{ 'On the device already' | translate }}</th>
          }
        </tr>
      </thead>
      <tbody>
        @for (p of shown(); track p.key) {
          <tr>
            <td>
              {{ p.point['id'] }}
              <small class="d-block text-muted">{{ sub(p.point) }}</small>
            </td>
            <td class="text-monospace">{{ address(p.point) }}</td>
            <td>
              @if (p.editable && editable()) {
                <div class="c8y-select-wrapper tdot-kind">
                  <select class="form-control input-sm" [attr.aria-label]="('In Cumulocity' | translate) + ', ' + nameOf(p)" (change)="kindChange.emit({ key: p.key, kind: $any($event.target).value })">
                    @for (k of choices(p.base); track k) {
                      <option [value]="k" [selected]="k === p.kind">{{ kindLabel[k] | translate }}</option>
                    }
                  </select>
                </div>
              } @else {
                {{ kinds(p.point) | translate }}
              }
              @if (needsValue(p.point)) {
                <small class="d-block text-warning-dark">{{ valueNeeded | translate }}</small>
              }
            </td>
            @if (notes()?.size) {
              <td>{{ notes()!.get(p.point['id']) }}</td>
            }
          </tr>
        }
      </tbody>
    </table>
    @if (points().length > shown().length) {
      <button type="button" class="btn btn-default btn-sm" (click)="showMore()">
        {{ 'Show more' | translate }} <span class="text-muted">· {{ shown().length }} {{ 'of' | translate }} {{ points().length }}</span>
      </button>
    }
  `,
})
export class NewPointsComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly protocol = input.required<string>();
  readonly points = input.required<readonly NewPoint[]>();
  /** Whether a suggested kind can be changed here. */
  readonly editable = input(false);
  /** What happens at the ids the device has already, by id. */
  readonly notes = input<ReadonlyMap<string, string>>();
  readonly kindChange = output<{ key: string; kind: PointKind }>();

  readonly limit = signal(PAGE);
  readonly shown = computed(() => this.points().slice(0, this.limit()));

  readonly kindLabel = KIND_LABEL;
  readonly kinds = kindText;
  readonly choices = kindChoices;
  readonly sub = newPointSub;
  readonly needsValue = alarmNeedsValue;
  readonly valueNeeded = VALUE_NEEDED;
  readonly address = (point: Config) => pointAddress(this.protocol(), point);

  /** The next rows; the focus goes to the first of them, as the button may go. */
  showMore(): void {
    const first = this.shown().length;
    this.limit.set(this.limit() + PAGE);
    afterNextRender(
      () => {
        const row = this.host.nativeElement.querySelectorAll<HTMLElement>('tbody tr')[first];
        const control = row?.querySelector<HTMLElement>('select');
        if (row && !control) {
          row.tabIndex = -1;
        }
        (control ?? row)?.focus();
      },
      { injector: this.injector }
    );
  }

  /** What a row's select is named after: the point's name, or its ID. */
  nameOf(p: NewPoint): string {
    return String(p.base['name'] ?? p.base['id'] ?? '');
  }
}

/**
 * A point list to paste (point-list.ts), with Download template, and what each row gives: its
 * point, or the reason it is left out. Whoever shows it parses `text`, with the ids it refuses.
 */
@Component({
  selector: 'tdot-point-list-field',
  imports: [CoreModule],
  styles: ADDRESS_WRAPS,
  template: `
    <div class="d-flex a-i-center gap-8 m-b-8">
      <span class="text-muted">{{ 'Rows from a spreadsheet' | translate }}</span>
      <button type="button" class="btn btn-default btn-sm m-l-auto" (click)="downloadTemplate()"><i c8yIcon="download"></i> {{ 'Download template' | translate }}</button>
    </div>
    <c8y-form-group>
      <textarea class="form-control text-monospace" rows="6" [attr.aria-label]="'Point list' | translate" [value]="text()" (input)="text.set($any($event.target).value)"></textarea>
      <c8y-messages [helpMessage]="'Needs Point and Address. Optional: Type, Unit, Scale, In Cumulocity, Access.' | translate">
        @if (parsed().error; as e) {
          <c8y-message>{{ e }}</c8y-message>
        }
      </c8y-messages>
    </c8y-form-group>
    @if (parsed().rows.length) {
      <p class="m-b-8" role="status">
        {{ added() }} {{ (added() === 1 ? 'point' : 'points') | translate }}
        @if (parsed().rows.length - added(); as rows) {
          <span class="text-warning-dark">· {{ rows }} {{ (rows === 1 ? 'row left out' : 'rows left out') | translate }} </span>
        }
        @if (parsed().unused; as columns) {
          <span class="text-warning-dark">· {{ 'Not used' | translate }}: {{ columns.join(', ') }}</span>
        }
      </p>
      <table class="table table-condensed table-striped small">
        <thead>
          <tr>
            <th>{{ 'Line' | translate }}</th>
            <th>{{ 'Point' | translate }}</th>
            <th>{{ 'Address' | translate }}</th>
            <th>{{ 'In Cumulocity' | translate }}</th>
            <th>{{ 'Check' | translate }}</th>
          </tr>
        </thead>
        <tbody>
          @for (row of parsed().rows; track row.line) {
            <tr [class.text-danger]="!!row.reason">
              <td>{{ row.line }}</td>
              <td>
                {{ row.cells['point'] }}
                @if (row.point; as point) {
                  <small class="d-block text-muted">{{ sub(point) }}</small>
                }
              </td>
              <td class="text-monospace">
                {{ row.point ? address(row.point) : row.cells['address'] }}
                @if (row.point && row.pasted) {
                  <br /><span class="text-muted">{{ row.pasted }}</span>
                }
              </td>
              <td>{{ (row.point ? kinds(row.point) : '') | translate }}</td>
              <td>{{ row.reason ?? (row.warnings.join('; ') || ('OK' | translate)) }}</td>
            </tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class PointListFieldComponent {
  readonly protocol = input.required<string>();
  readonly text = model('');
  readonly parsed = input.required<ParsedList>();

  readonly kinds = kindText;
  readonly sub = newPointSub;
  readonly address = (point: Config) => pointAddress(this.protocol(), point);
  readonly added = computed(() => this.parsed().rows.filter(r => r.point).length);

  downloadTemplate(): void {
    saveCsv(`${this.protocol()}-points.csv`, listTemplate(this.protocol()));
  }
}
