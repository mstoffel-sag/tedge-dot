import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, output, signal, untracked } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import type { Config } from '../../generated/config-builder';
import type { NameLine } from '../../shared/new-point-names';
import { type CardKind, isMethod, kindsOf, measurable, withCard } from '../../shared/point-meta';
import { newPointSub } from '../../shared/point-views';
import { pointAddress } from '../../shared/points-model';
import { listedRows } from '../../shared/scan-points';
import { NewPointFieldsComponent } from './new-point-fields.component';
import type { NewPoint } from './new-points.component';
import { KINDS } from './points-table.component';
import { ScanPointsState } from './scan-points.state';

/** The kinds a point can be, as toggles in the order of the point's drawer. */
const TOGGLES: readonly CardKind[] = ['measurement', 'alarm', 'event', 'parameter'];

const KIND_LABEL: Record<CardKind, string> = {
  measurement: gettext('Measurement'),
  alarm: gettext('Alarm'),
  event: gettext('Event'),
  parameter: gettext('Parameter'),
};

/** Rows shown at a time: a folder can give thousands of points, each with a field and toggles. */
const PAGE = 100;

type Filter = 'all' | 'fix' | 'warnings';

let nextTableId = 0;

/**
 * The points of ticked nodes in Browse server and Add device (design.md of browse-server-drawer, D5
 * and D12): the ID as a field, a toggle per kind, a line per kind with the names it gets in
 * Cumulocity that opens its fields, and Remove. Its state is the host's `ScanPointsState`.
 */
@Component({
  selector: 'tdot-scan-rows',
  imports: [CoreModule, NewPointFieldsComponent],
  styles: [
    `
      .tdot-sub {
        overflow-wrap: anywhere;
      }
      .tdot-toggles .btn + .btn {
        margin-left: 2px;
      }
      .tdot-toggles .btn.active {
        color: var(--c8y-brand-primary);
        border-color: var(--c8y-brand-primary);
      }
      .tdot-line {
        text-align: left;
        white-space: normal;
        overflow-wrap: anywhere;
        color: var(--c8y-text-muted, #6b6b6b);
      }
      .tdot-line .tdot-own {
        color: var(--c8y-text-color, #212121);
        font-weight: 600;
      }
      .tdot-line .tdot-bad {
        color: var(--c8y-palette-status-danger, #d62a2a);
      }
      tr.tdot-fields > td {
        border-top: 0;
        padding-top: 0;
      }
    `,
  ],
  template: `
    <div class="d-flex a-i-center flex-wrap gap-8 m-b-8">
      @if (state.toFix().size; as n) {
        <button type="button" class="btn btn-link btn-sm p-0 text-danger" [attr.aria-pressed]="filter() === 'fix'" (click)="setFilter('fix')">
          <i c8yIcon="exclamation-circle"></i> {{ n }} {{ 'to fix' | translate }}
        </button>
      }
      @if (state.warned().size; as n) {
        <button type="button" class="btn btn-link btn-sm p-0 text-warning-dark" [attr.aria-pressed]="filter() === 'warnings'" (click)="setFilter('warnings')">
          <i c8yIcon="exclamation-triangle"></i> {{ n }} {{ (n === 1 ? 'warning' : 'warnings') | translate }}
        </button>
      }
      @if (filter() !== 'all') {
        <button type="button" class="btn btn-link btn-sm p-0" (click)="filter.set('all')">{{ 'Show all' | translate }}</button>
      }
      <span class="m-l-auto small"><strong>{{ 'Own' | translate }}</strong> · <span class="text-muted">{{ 'Gray: inherited or default' | translate }}</span></span>
    </div>
    <table class="table table-condensed small">
      <thead>
        <tr>
          <th>{{ 'Point' | translate }}</th>
          <th>{{ 'In Cumulocity' | translate }}</th>
          <th>{{ 'Names' | translate }}</th>
          <th><span class="sr-only">{{ 'Remove' | translate }}</span></th>
        </tr>
      </thead>
      <tbody>
        @for (p of shown(); track p.key) {
          @let problem = state.problems().get(p.key);
          @let row = state.rowOf(p);
          <tr [attr.data-tdot-key]="p.key" (focusin)="editing.set(p.key)" (focusout)="leaveRow($event, p.key)">
            <td>
              <div class="form-group m-b-0" [class.has-error]="!!problem">
                <input
                  class="form-control input-sm"
                  [value]="p.point['id'] ?? ''"
                  [attr.aria-label]="('ID of' | translate) + ' ' + nameOf(p)"
                  [attr.aria-invalid]="!!problem"
                  [attr.aria-describedby]="problem ? tableId + '-' + $index : null"
                  (input)="state.setId(p.key, $any($event.target).value)"
                />
                @if (problem) {
                  <small class="d-block text-danger" [id]="tableId + '-' + $index">{{ problem | translate }}</small>
                }
              </div>
              <small class="d-block text-muted tdot-sub">{{ sub(p.point) }}<span class="text-monospace">{{ address(p.point) }}</span></small>
            </td>
            <td class="text-nowrap tdot-toggles">
              @if (isMethod(p.point)) {
                <span class="text-muted"><i class="m-r-4" [c8yIcon]="kinds.method.icon"></i>{{ 'Method' | translate }}</span>
              } @else {
                @for (k of toggles; track k) {
                  @let on = has(p.point, k);
                  <button
                    type="button"
                    class="btn btn-default btn-xs"
                    [class.active]="on"
                    [attr.aria-pressed]="on"
                    [disabled]="k === 'measurement' && !measurable(p.point)"
                    [attr.aria-label]="(kindLabel[k] | translate) + ', ' + nameOf(p)"
                    [title]="(k === 'measurement' && !measurable(p.point) ? 'Not a number or a boolean' : kindLabel[k]) | translate"
                    (click)="toggle(p, k)"
                  >
                    <i [c8yIcon]="kinds[k].icon"></i>
                  </button>
                }
              }
            </td>
            <td>
              @for (line of row.lines; track $index) {
                <div [class.m-t-4]="$index > 0">
                  @if (line.kind === 'none') {
                    <span class="text-muted">{{ 'Not sent' | translate }}</span>
                  } @else if (line.kind === 'method') {
                    <span class="text-muted">{{ 'Called from Cumulocity' | translate }}</span>
                  } @else {
                    @let open = openKind(p) === line.kind;
                    <button type="button" class="btn btn-link btn-xs p-0 tdot-line" [attr.aria-expanded]="open" [attr.aria-label]="(lineKind(line) | translate) + ', ' + nameOf(p) + ': ' + lineText(line)" [title]="'Change names' | translate" (click)="toggleOpen(p, $any(line.kind))">
                      <i class="m-r-4" [c8yIcon]="icon(line)"></i>
                      @for (part of line.parts; track $index) {
                        @if ($index) {
                          <span>{{ separator(line) }}</span>
                        }
                        <span [class.tdot-own]="part.own" [class.tdot-bad]="!!line.error && part.own">{{ part.text }}</span>
                      }
                      <i class="m-l-4" [c8yIcon]="open ? 'chevron-up' : 'chevron-down'"></i>
                    </button>
                  }
                  @if (line.error) {
                    <small class="d-block text-danger"><i c8yIcon="exclamation-circle"></i> {{ line.error | translate }}</small>
                  }
                  @if (line.warning) {
                    <small class="d-block text-warning-dark"><i c8yIcon="exclamation-triangle"></i> {{ line.warning | translate }}</small>
                  }
                </div>
              }
            </td>
            <td class="text-right">
              <button type="button" class="btn btn-dot btn-dot--danger" data-tdot-remove [attr.aria-label]="('Remove' | translate) + ' ' + nameOf(p)" [title]="'Remove' | translate" (click)="removeRow($index, p.key)">
                <i c8yIcon="minus-circle"></i>
              </button>
            </td>
          </tr>
          @if (openKind(p); as kind) {
            <tr class="tdot-fields" [attr.data-tdot-key]="p.key" (focusin)="editing.set(p.key)" (focusout)="leaveRow($event, p.key)">
              <td colspan="4">
                <tdot-new-point-fields
                  role="group"
                  [attr.aria-label]="(kindLabel[kind] | translate) + ', ' + nameOf(p)"
                  [point]="p.point"
                  [kind]="kind"
                  [config]="state.context().config"
                  [device]="state.context().device"
                  [protocol]="state.context().protocol"
                  [deviceType]="state.context().deviceType"
                  (pointChange)="state.edit(p.key, $event)"
                />
              </td>
            </tr>
          }
        }
      </tbody>
    </table>
    @if (listed().length > shown().length) {
      <button type="button" class="btn btn-default btn-sm" (click)="showMore()">
        {{ 'Show more' | translate }} <span class="text-muted">· {{ shown().length }} {{ 'of' | translate }} {{ listed().length }}</span>
      </button>
    }
  `,
})
export class ScanRowsComponent {
  readonly state = inject(ScanPointsState);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly remove = output<string>();

  readonly tableId = `tdot-scan-rows-${nextTableId++}`;
  readonly limit = signal(PAGE);
  readonly filter = signal<Filter>('all');
  /** The row the focus is in: with only the marked rows shown, it stays while it is fixed. */
  readonly editing = signal<string | undefined>(undefined);
  /** The kind whose fields are open, by point. */
  private readonly open = signal<ReadonlyMap<string, CardKind>>(new Map());
  private readonly marked = computed(() => (this.filter() === 'warnings' ? this.state.warned() : this.state.toFix()));
  readonly listed = computed(() => listedRows(this.state.shown(), this.marked(), this.filter() !== 'all', this.editing()));
  readonly shown = computed(() => this.listed().slice(0, this.limit()));

  readonly kinds = KINDS;
  readonly kindLabel = KIND_LABEL;
  readonly toggles = TOGGLES;
  readonly isMethod = isMethod;
  readonly measurable = measurable;
  readonly address = (point: Config) => pointAddress(this.state.protocol(), point);

  constructor() {
    // With no marked row left, all rows show again once the focus leaves the row just fixed: past
    // the first page of all rows, it would go while the user still types.
    effect(() => {
      if (this.filter() !== 'all' && !this.marked().size && !this.editing()) {
        untracked(() => this.filter.set('all'));
      }
    });
  }

  /** "float64 · bar · " before the address, or nothing. */
  sub(point: Config): string {
    const sub = newPointSub(point);
    return sub ? `${sub} · ` : '';
  }

  has(point: Config, kind: CardKind): boolean {
    return kindsOf(point).includes(kind);
  }

  icon(line: NameLine): string {
    return line.kind === 'none' ? 'ban' : KINDS[line.kind].icon;
  }

  separator(line: NameLine): string {
    return line.kind === 'measurement' ? ' › ' : line.kind === 'parameter' ? ', ' : ' · ';
  }

  setFilter(filter: Filter): void {
    this.filter.set(this.filter() === filter ? 'all' : filter);
  }

  /** The kind whose fields are open below the row; a kind turned off closes them. */
  openKind(p: NewPoint): CardKind | undefined {
    const kind = this.open().get(p.key);
    return kind && this.has(p.point, kind) ? kind : undefined;
  }

  toggleOpen(p: NewPoint, kind: CardKind): void {
    const close = this.openKind(p) === kind;
    this.open.update(open => {
      const next = new Map(open);
      if (close) {
        next.delete(p.key);
      } else {
        next.set(p.key, kind);
      }
      return next;
    });
  }

  /** A kind on or off, as the point's drawer switches it. */
  toggle(p: NewPoint, kind: CardKind): void {
    this.state.edit(p.key, withCard(p.point, kind, !this.has(p.point, kind)));
  }

  /** The next rows; the focus goes to the first of them, as the button may go. */
  showMore(): void {
    const first = this.shown().length;
    this.limit.set(this.limit() + PAGE);
    afterNextRender(
      () => {
        const row = this.host.nativeElement.querySelectorAll<HTMLElement>('tbody tr:not(.tdot-fields)')[first];
        row?.querySelector<HTMLElement>('input')?.focus();
      },
      { injector: this.injector }
    );
  }

  /**
   * Removes a row; the focus goes to the Remove of the row that takes its place, or of the one before.
   * With only the marked rows shown, the last of them gone shows all rows: then the row that takes
   * its place among all, with the rows shown down to it.
   */
  removeRow(index: number, key: string): void {
    const filtered = this.filter() !== 'all';
    const position = filtered ? this.state.shown().findIndex(p => p.key === key) : index;
    // A row removed with the focus in it fires no focusout in every browser: it no longer counts as edited.
    if (this.editing() === key) {
      this.editing.set(undefined);
    }
    this.remove.emit(key);
    afterNextRender(
      () => {
        const at = filtered && this.filter() === 'all' ? position : index;
        if (at < this.limit()) {
          this.focusRemove(at);
          return;
        }
        this.limit.set(Math.ceil((at + 1) / PAGE) * PAGE);
        afterNextRender(() => this.focusRemove(at), { injector: this.injector });
      },
      { injector: this.injector }
    );
  }

  /** The Remove of the row at `at`, or of the last row shown before it. */
  private focusRemove(at: number): void {
    const buttons = this.host.nativeElement.querySelectorAll<HTMLButtonElement>('button[data-tdot-remove]');
    (buttons[at] ?? buttons[Math.min(at, buttons.length) - 1])?.focus();
  }

  /** The focus left a row: unless it went to another field of the row or its open fields, the row no longer counts as edited. */
  leaveRow(event: FocusEvent, key: string): void {
    const next = event.relatedTarget;
    const row = next instanceof Element ? next.closest<HTMLElement>('tr[data-tdot-key]') : null;
    if (row?.dataset['tdotKey'] !== key && this.editing() === key) {
      this.editing.set(undefined);
    }
  }

  /** What a row's fields are named after: the point's name, or its proposed ID. */
  nameOf(p: NewPoint): string {
    return String(p.base['name'] ?? p.base['id'] ?? '');
  }

  /** A line read out: its kind, the point, then the names, as the same lines of other rows differ only in these. */
  lineKind(line: NameLine): string {
    return line.kind === 'none' || line.kind === 'method' ? '' : KIND_LABEL[line.kind];
  }

  lineText(line: NameLine): string {
    return line.parts.map(part => part.text).join(this.separator(line));
  }
}
