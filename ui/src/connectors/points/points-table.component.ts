import { Component, DestroyRef, ElementRef, afterNextRender, afterRenderEffect, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import {
  type ActionControl,
  BuiltInActionType,
  CellRendererDefDirective,
  ColumnDirective,
  CoreModule,
  DataGridComponent,
  type BulkActionControl,
  type Column,
  type DisplayOptions,
  type Pagination,
} from '@c8y/ngx-components';
import { AlarmSeverityToIconPipe, AlarmSeverityToLabelPipe } from '@c8y/ngx-components/alarms';
import { gettext } from '@c8y/ngx-components/gettext';
import { type BsDropdownDirective, BsDropdownModule } from 'ngx-bootstrap/dropdown';
import { TooltipDirective } from 'ngx-bootstrap/tooltip';

import { type PointSource, pointSources } from '../../shared/add-device';
import type { LastValue } from '../../shared/last-values';
import { lastValueFits } from '../../shared/layout';
import { canList } from '../../shared/point-list';
import type { PointKind } from '../../shared/point-meta';
import type { PointView } from '../../shared/point-views';
import { FILTER_ORDER, type KindFilter, filterRows, kindCounts, searchText } from '../../shared/points-model';
import { EditorDrawersService } from '../drawers/editor-drawer';
import { hostWidth } from './host-width';
import { SOURCE_LABELS } from './new-points.component';

/** The kinds of In Cumulocity: the filter's label and the tag's icon. */
export const KINDS: Record<PointKind, { label: string; icon: string }> = {
  measurement: { label: gettext('Measurements'), icon: 'line-chart' },
  alarm: { label: gettext('Alarms'), icon: 'bell' },
  event: { label: gettext('Events'), icon: 'tasks' },
  parameter: { label: gettext('Parameters'), icon: 'sliders' },
  method: { label: gettext('Methods'), icon: 'play-circle' },
};

/** The filters of the table: the kinds, then the points that become nothing. */
const FILTERS: Record<KindFilter, { label: string; icon: string }> = { ...KINDS, none: { label: gettext('Not sent'), icon: 'ban' } };
/** The grid's title for each filter. */
const TITLES: Record<KindFilter | 'all', string> = {
  all: gettext('All points'),
  measurement: gettext('Measurement points'),
  alarm: gettext('Alarm points'),
  event: gettext('Event points'),
  parameter: gettext('Parameter points'),
  method: gettext('Method points'),
  none: gettext('Points not sent'),
};

const PAGE_SIZE = 100;

let nextId = 0;

/** Each column's minimum width in pixels; `checkbox` and `actions` are the grid's own columns. */
const MIN = { checkbox: 32, point: 120, cumulocity: 120, lastValue: 90, actions: 80 };

const NO_VALUE: Record<PointKind, string> = {
  measurement: gettext('No current value'),
  alarm: gettext('No alarm'),
  event: gettext('No event'),
  parameter: gettext('Not set'),
  method: gettext('Not called'),
};

/** A row to open in the point's drawer, and where the focus goes when the drawer closes. */
export interface OpenPoint {
  key: string;
  from: 'points' | 'edit';
}

/** A row with the text the grid's search looks in. */
type TableRow = PointView & { search: string };

/**
 * A device's points, or a library's, on the Codex data grid: what each is, what it becomes in
 * Cumulocity and, with a gateway, its last value. Kind filters above the grid and the search in
 * its header narrow the rows, and its title says what shows. A row, its Edit or Enter opens the
 * point; Delete at the row's end and in the bar of a selection asks first; Export takes the
 * selected points (design.md "Points table").
 */
@Component({
  selector: 'tdot-points-table',
  imports: [CoreModule, AlarmSeverityToIconPipe, AlarmSeverityToLabelPipe, BsDropdownModule, TooltipDirective, DataGridComponent, ColumnDirective, CellRendererDefDirective],
  host: { class: 'd-flex d-col', '[class.tdot-one-page]': 'kindRows().length <= pageSize' },
  template: `
    <div class="d-flex a-i-center flex-wrap gap-8 p-b-8">
      <div class="btn-group btn-group-sm tdot-kinds" role="group" [attr.aria-label]="'Filter by kind' | translate" #filterGroup>
        <button
          type="button"
          class="btn btn-default"
          [class.active]="!kind()"
          [attr.aria-pressed]="!kind()"
          [attr.aria-label]="labels() ? null : ('All' | translate)"
          (click)="filter(undefined)"
        >
          @if (labels()) {
            {{ 'All' | translate }}
          }
          <span class="badge m-l-4">{{ rows().length }}</span>
        </button>
        @for (k of shownKinds(); track k) {
          <button
            type="button"
            class="btn btn-default"
            [class.active]="kind() === k"
            [attr.aria-pressed]="kind() === k"
            [attr.aria-label]="filters[k].label | translate"
            [tooltip]="labels() ? '' : (filters[k].label | translate)"
            [delay]="500"
            (click)="filter(k)"
          >
            <i [c8yIcon]="filters[k].icon"></i>
            @if (labels()) {
              {{ filters[k].label | translate }}
            }
            <span class="badge m-l-4">{{ counts()[k] }}</span>
          </button>
        }
      </div>
      <!-- The menu goes to the end of the page (container="body"), out of the Tab order after the
           button: it takes the focus when it opens, and keeps it with the arrow keys. -->
      <div class="dropdown m-l-auto" dropdown container="body" #addDropdown="bs-dropdown" (onShown)="focusAddMenu()">
        <button type="button" class="btn btn-default btn-sm dropdown-toggle" dropdownToggle aria-haspopup="true" [attr.aria-controls]="addMenuId" #addButton>
          <i c8yIcon="plus-circle"></i> {{ 'Add points' | translate }} <span class="caret"></span>
        </button>
        <ul class="dropdown-menu dropdown-menu-right" *dropdownMenu role="menu" [id]="addMenuId" (keydown)="onAddMenuKey($event, addDropdown)">
          <li role="none"><button type="button" role="menuitem" (click)="add.emit()">{{ 'Add point' | translate }}</button></li>
          @for (s of sources(); track s) {
            <li role="none"><button type="button" role="menuitem" (click)="addFrom.emit(s)">{{ sourceLabels[s] | translate }}</button></li>
          }
        </ul>
      </div>
    </div>

    <!-- The grid's table is one tab stop for the rows (decorate): Enter opens the current one. The
         grid's own mark of the row clicked last would cover the color of a changed one. -->
    <div class="flex-grow" (keydown)="onKey($event)" (focusin)="onFocus($event)" #grid>
      <span class="sr-only" [id]="hintId">{{ 'Enter opens a point, Space selects it, arrow keys move' | translate }}. {{ place() }}</span>
      <span class="sr-only" aria-live="polite">{{ announcement() }}</span>
      <c8y-data-grid
        [title]="(title() | translate) + ' · ' + (titleCount() | translate: titleParams())"
        [columns]="columns()"
        [rows]="kindRows()"
        [pagination]="pagination()"
        [displayOptions]="displayOptions()"
        [selectable]="true"
        [selectionPrimaryKey]="'key'"
        [actionControls]="rowActions"
        [bulkActionControls]="bulkActions"
        [hideReload]="true"
        [activeClassName]="''"
        [configureColumnsEnabled]="false"
        (onBeforeSearch)="onSearch($event)"
        (rowClick)="onRowClick($any($event))"
        (itemsSelect)="selection.set($any($event))"
      >
        <c8y-column name="point">
          <ng-container *c8yCellRendererDef="let context">
            <span
              class="d-flex a-i-center min-width-0"
              [attr.data-point]="context.item.key"
              [attr.data-point-id]="context.item.id"
              [class.tdot-row-current]="context.item.key === current()"
              [class.tdot-row-changed]="changedKeys().has(context.item.key)"
            >
              @if (context.item.library) {
                <i class="m-r-4 text-muted" [c8yIcon]="'book'" aria-hidden="true"></i>
              }
              <span class="min-width-0">
                <span class="d-block text-truncate" [class.text-muted]="context.item.disabled" [title]="context.item.id">
                  {{ context.item.id }}
                  @if (changedKeys().has(context.item.key)) {
                    <span class="sr-only">{{ 'Not installed yet' | translate }}</span>
                  }
                  @if (errorKeys().has(context.item.key)) {
                    <i class="text-danger m-l-4" c8yIcon="exclamation-circle" role="img" [attr.aria-label]="'Has problems' | translate"></i>
                  }
                </span>
                <small class="d-block text-muted tdot-sub">
                  <span class="d-flex flex-wrap">
                    @if (context.item.address) {
                      <span class="text-truncate" [title]="context.item.address">{{ context.item.address }}</span>
                    }
                    @if (context.item.sub) {
                      <span>{{ context.item.sub }}</span>
                    }
                    @if (context.item.disabled) {
                      <span>{{ 'Disabled' | translate }}</span>
                    }
                    @if (context.item.library) {
                      <span class="text-truncate" [title]="context.item.library">{{ (context.item.inherited ? 'From' : 'Overrides') | translate }} {{ context.item.library }}</span>
                    }
                  </span>
                </small>
              </span>
            </span>
          </ng-container>
        </c8y-column>
        <c8y-column name="cumulocity">
          <ng-container *c8yCellRendererDef="let context">
            <span class="d-flex flex-wrap gap-4 min-width-0">
              @for (t of context.item.tags; track $index) {
                <span class="tag tag--default tdot-tag" [title]="t.severity ? t.text + ' · ' + (t.severity | AlarmSeverityToLabel) : t.text">
                  <i class="m-r-4" [c8yIcon]="iconOf(t.kind)"></i>
                  <span class="text-truncate">{{ t.text }}</span>
                  @if (t.severity) {
                    <!-- As in Cumulocity's alarm list. -->
                    <i class="status stroked-icon m-l-4" [ngClass]="t.severity | lowercase" [c8yIcon]="t.severity | AlarmSeverityToIcon" aria-hidden="true"></i>
                    <span class="sr-only"> · {{ t.severity | AlarmSeverityToLabel }}</span>
                  }
                </span>
              } @empty {
                <span class="text-muted">{{ 'Not sent' | translate }}</span>
              }
            </span>
          </ng-container>
        </c8y-column>
        <c8y-column name="lastValue">
          <ng-container *c8yCellRendererDef="let context">
            @if (lastValues()?.get(context.item.key)?.[0]; as v) {
              <span class="min-width-0">
                <span class="d-block text-truncate" [title]="v.text">{{ v.text }}</span>
                @if (v.time) {
                  <small class="d-block text-muted">{{ v.time | c8yDate: 'mediumTime' }}</small>
                }
              </span>
            } @else {
              <span class="text-muted">{{ noValue(context.item.kinds) ?? '' | translate }}</span>
            }
          </ng-container>
        </c8y-column>
        <c8y-ui-empty-state
          [icon]="rows().length ? 'search' : 'list'"
          [title]="(rows().length ? 'No matching points' : 'No points') | translate"
          [horizontal]="true"
        ></c8y-ui-empty-state>
      </c8y-data-grid>
    </div>
  `,
  // The grid is another component, so the rules for its rows reach in with ::ng-deep, scoped to
  // this table. A point that isn't installed yet carries the warning color, and while the points
  // have the focus the current row carries the theme's active colors.
  styles: [
    `
      /* A long type ends in an ellipsis before the severity, which always shows. */
      .tdot-tag {
        display: inline-flex;
        align-items: center;
        max-width: 100%;
        flex-shrink: 1;
      }
      .tdot-tag > i {
        flex: none;
      }
      /* Cumulocity outlines Minor only. Major's orange alone is 2:1 on the tag. */
      .tdot-tag > .status.major {
        --c8y-icon-stroke-color: var(--c8y-palette-orange-10);
      }
      /* The data type goes to a line of its own where a long address leaves it no room. Each part
         starts with its dot, and the dot of a line's first part is cut off at the left. */
      .tdot-sub {
        overflow: hidden;
      }
      .tdot-sub > span {
        margin-left: -12px;
      }
      .tdot-sub > span > span {
        max-width: 100%;
      }
      .tdot-sub > span > span::before {
        content: '·';
        display: inline-block;
        width: 12px;
        text-align: center;
      }
      /* The kind filters wrap when even their icons don't fit on one line. */
      .tdot-kinds {
        display: flex;
        flex-wrap: wrap;
        max-width: 100%;
      }
      .tdot-kinds > .btn {
        flex: none;
      }
      :host ::ng-deep table:focus-visible {
        outline: 2px solid var(--c8y-form-control-border-color-focus);
        outline-offset: 2px;
      }
      :host ::ng-deep tbody tr {
        cursor: pointer;
      }
      /* From 1200px, the grid shows Delete only while the row is hovered, which looks as if it were missing. */
      :host ::ng-deep tbody .showOnHover:not(.open) {
        opacity: 1;
      }
      /* A row's cells carry its color, as a row has no box in the grid. Below 992px, Codex stacks
         the cells with gaps, and the row carries it. */
      :host ::ng-deep tr:has(.tdot-row-changed) {
        --tdot-row: var(--c8y-palette-status-warning);
      }
      :host ::ng-deep table:focus tr:has(.tdot-row-current) {
        --tdot-row: var(--c8y-component-color-active, var(--c8y-root-component-color-active));
      }
      @media (min-width: 992px) {
        :host ::ng-deep tr:has(.tdot-row-changed) > td,
        :host ::ng-deep table:focus tr:has(.tdot-row-current) > td {
          background-color: color-mix(in srgb, var(--tdot-row) 12%, transparent);
        }
        :host ::ng-deep tr:has(.tdot-row-changed) > td:first-child,
        :host ::ng-deep table:focus tr:has(.tdot-row-current) > td:first-child {
          box-shadow: inset 3px 0 0 var(--tdot-row);
        }
      }
      @media (max-width: 991px) {
        :host ::ng-deep tr:has(.tdot-row-changed),
        :host ::ng-deep table:focus tr:has(.tdot-row-current) {
          background-color: color-mix(in srgb, var(--tdot-row) 12%, transparent);
          box-shadow: inset 3px 0 0 var(--tdot-row);
        }
        :host ::ng-deep tr:has(.tdot-row-changed) > td,
        :host ::ng-deep table:focus tr:has(.tdot-row-current) > td {
          background-color: transparent;
        }
      }
      /* On a phone, the bar of a selection is wider than the header it covers, and its Cancel was cut off. */
      @media (max-width: 767px) {
        :host ::ng-deep .table-data-grid-header-bulk-actions {
          flex-wrap: wrap;
          align-content: center;
          padding: 0 8px;
        }
        :host ::ng-deep .table-data-grid-header-bulk-actions > h4 {
          flex: 1 0 100%;
          margin: 0;
          padding: 0 8px;
        }
        :host ::ng-deep .table-data-grid-header-bulk-actions > .m-l-auto {
          margin-left: 0 !important;
        }
        :host ::ng-deep .table-data-grid-header-bulk-actions .btnbar-btn {
          padding: 8px;
        }
      }
      /* The arrow keys move a row into view below the headers that stick. */
      :host ::ng-deep tbody tr > td {
        scroll-margin-top: 100px;
      }
      :host ::ng-deep .table-data-grid-header > .h4 {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      /* The title has the number of points, so the pages show only when there are some. */
      :host(.tdot-one-page) ::ng-deep .table-data-grid-footer {
        display: none;
      }
      /* The grid centers its empty state in a quarter of the width. */
      :host ::ng-deep div:has(> c8y-ui-empty-state) {
        width: auto;
      }
    `,
  ],
})
export class PointsTableComponent {
  private readonly drawers = inject(EditorDrawersService);
  readonly grid = viewChild(DataGridComponent);
  private readonly gridHost = viewChild.required<ElementRef<HTMLElement>>('grid');
  private readonly addButton = viewChild<ElementRef<HTMLElement>>('addButton');
  private readonly filterGroup = viewChild<ElementRef<HTMLElement>>('filterGroup');
  /** The table's width, and the width the kind filters took the last time they had labels. */
  private readonly width = hostWidth();
  private readonly labelledWidth = signal(0);

  readonly rows = input.required<readonly PointView[]>();
  /** The device the points are of, or the library: the title names it. */
  readonly of = input('');
  /** Changes with the device shown: it starts on the first page, and a selection ends, as the row keys are positions. */
  readonly deviceKey = input<unknown>();
  /** Changes when the points came from elsewhere, such as Discard: a selection ends with it too. */
  readonly revision = input<unknown>();
  readonly protocol = input('');
  /** The points of a library, which takes none from another library. */
  readonly inLibrary = input(false);
  readonly errorKeys = input<ReadonlySet<string>>(new Set());
  /** The points with changes that are not installed yet. */
  readonly changedKeys = input<ReadonlySet<string>>(new Set());
  /** With a gateway: the last values by row key. Without, the column doesn't show. */
  readonly lastValues = input<ReadonlyMap<string, readonly LastValue[]>>();
  /** The kinds the last values were read for. Where a kind's weren't, its empty cell says nothing. */
  readonly valuesRead = input<ReadonlySet<PointKind>>();
  /** Asks before the own points among these rows are removed; resolves with whether they were. */
  readonly confirmRemove = input<(keys: string[]) => Promise<boolean>>(() => Promise.resolve(false));

  readonly open = output<OpenPoint>();
  readonly add = output<void>();
  readonly addFrom = output<PointSource>();
  /** Export of the selected points, in the table's order. */
  readonly exportPoints = output<string[]>();

  readonly sourceLabels = SOURCE_LABELS;
  /** The sources of Add device, in its words. */
  readonly sources = computed(() => pointSources(this.protocol()).filter(s => s !== 'library' || !this.inLibrary()));
  readonly filters = FILTERS;
  readonly kind = signal<KindFilter | undefined>(undefined);
  /** What the grid searches for, from its own search field. */
  readonly term = signal('');
  readonly selection = signal<readonly string[]>([]);
  readonly pageSize = PAGE_SIZE;
  /** The grid turns its pages on a copy of its own: a new object puts it on that page. */
  readonly pagination = signal<Pagination>({ pageSize: PAGE_SIZE, currentPage: 1 });
  readonly hintId = `tdot-points-hint-${nextId++}`;
  readonly addMenuId = `tdot-add-menu-${nextId++}`;
  /** The row the arrow keys moved to, or the point opened last. */
  private readonly chosen = signal<string | undefined>(undefined);
  /** Read out: the current row after an arrow key, the number of points after a filter or search. */
  readonly announcement = signal('');
  /** The kind filters show their labels while these fit; else a tooltip. */
  readonly labels = computed(() => this.width() >= this.labelledWidth());

  readonly counts = computed(() => kindCounts(this.rows()));
  /** The kinds the device has, so a filter never shows an empty table. */
  readonly shownKinds = computed(() => FILTER_ORDER.filter(k => this.counts()[k] > 0), { equal: (a, b) => a.join() === b.join() });
  /** The rows of the kind, which the grid's own search narrows further. */
  readonly kindRows = computed<TableRow[]>(() => (filterRows(this.rows(), this.kind(), '') as PointView[]).map(row => ({ ...row, search: searchText(row) })));
  /** The rows the grid shows, over all its pages. */
  readonly shown = computed(() => filterRows(this.kindRows(), undefined, this.term()) as TableRow[]);
  /** The row Enter opens: the chosen one while it shows, else the first. */
  readonly current = computed(() => {
    const chosen = this.chosen();
    return this.shown().some(r => r.key === chosen) ? chosen : this.shown()[0]?.key;
  });
  /** The current row's id and place, such as "status, 2 / 24". */
  readonly place = computed(() => {
    const at = this.shown().findIndex(r => r.key === this.current());
    return at < 0 ? '' : `${this.shown()[at].id}, ${at + 1} / ${this.shown().length}`;
  });

  readonly title = computed(() => TITLES[this.kind() ?? 'all']);
  readonly titleCount = computed(() => (this.shown().length === this.kindRows().length ? gettext('{{ count }} in {{ place }}') : gettext('{{ count }} of {{ total }} in {{ place }}')));
  readonly titleParams = computed(() => ({ count: this.shown().length, total: this.kindRows().length, place: this.of() }));
  readonly displayOptions = computed<DisplayOptions>(() => ({
    striped: false,
    bordered: false,
    gridHeader: true,
    filter: false,
    hover: true,
  }));
  readonly columns = computed<Column[]>(() => {
    const always = MIN.checkbox + MIN.point + MIN.cumulocity + MIN.actions;
    // The grid searches the values of the paths: the Point column's text has the point's id, name
    // and address. The other columns have none, as parsed TOML tables can't be turned into text.
    const column = (name: string, header: string, size: string, visible = true): Column => ({
      name,
      header,
      ...(name === 'point' ? { path: 'search' } : {}),
      gridTrackSize: size,
      visible,
      sortable: false,
      filterable: false,
      resizable: false,
    });
    return [
      column('point', gettext('Point'), `minmax(${MIN.point}px, 3fr)`),
      column('cumulocity', gettext('In Cumulocity'), `minmax(${MIN.cumulocity}px, 2.5fr)`),
      column('lastValue', gettext('Last value'), `minmax(${MIN.lastValue}px, 1.5fr)`, !!this.lastValues() && lastValueFits(this.width(), always, MIN.lastValue)),
    ];
  });

  readonly rowActions: ActionControl[] = [
    { type: BuiltInActionType.Edit, callback: (row: PointView) => this.openPoint(row.key, 'edit') },
    { type: BuiltInActionType.Delete, callback: (row: PointView) => void this.remove([row.key]), showIf: (row: PointView) => !row.inherited },
  ];
  readonly bulkActions: BulkActionControl[] = [
    {
      type: BuiltInActionType.Export,
      callback: keys => this.exportPoints.emit(this.selected(keys).map(r => r.key)),
      showIf: keys => this.selected(keys).some(r => canList(this.protocol(), r.point)),
    },
    {
      type: BuiltInActionType.Delete,
      callback: keys => void this.remove(keys),
      showIf: keys => this.selected(keys).some(r => !r.inherited),
    },
  ];

  /** The last click was on a checkbox or button of a row, which the row itself leaves alone. */
  private controlClicked = false;
  private barShown = false;

  constructor() {
    // Other kinds, such as another file's, may have room for their labels again.
    effect(() => {
      this.shownKinds();
      this.labelledWidth.set(0);
    });
    // While the labels show, measure them, so they give way to icons when the table is narrower.
    afterRenderEffect(() => {
      this.shownKinds();
      this.counts();
      const group = this.filterGroup()?.nativeElement;
      if (this.labels() && group) {
        // The filters wrap, so their width on one line is the sum of the buttons'.
        this.labelledWidth.set([...group.children].reduce((sum, b) => sum + (b as HTMLElement).offsetWidth, 0));
      }
    });
    // The grid renders its rows and the bar of a selection by itself, later than its inputs change.
    const rendered = new MutationObserver(() => this.decorate());
    afterNextRender(() => {
      const host = this.gridHost().nativeElement;
      host.addEventListener('click', e => (this.controlClicked = !!(e.target as Element).closest('td[data-type="icon"], button, a, label, input')), true);
      rendered.observe(host, { childList: true, subtree: true });
      this.decorate();
    });
    inject(DestroyRef).onDestroy(() => rendered.disconnect());
    // A filter that hides every row of a kind the device no longer has falls back to All.
    effect(() => {
      const kind = this.kind();
      if (kind && !this.counts()[kind]) {
        this.kind.set(undefined);
      }
    });
    // Another device, or a text from elsewhere: the keys are positions, which stand for other points there.
    effect(() => {
      this.deviceKey();
      this.revision();
      untracked(() => {
        this.chosen.set(undefined);
        this.deselect();
      });
    });
    // Another device keeps the search and the kind filter, and starts on its first page.
    let first = true;
    effect(() => {
      this.deviceKey();
      if (!first) {
        this.pagination.set({ pageSize: PAGE_SIZE, currentPage: 1 });
        this.announcement.set('');
      }
      first = false;
    });
    // A selected row that went away, such as an inherited point that got an override.
    effect(() => {
      const keys = new Set(this.rows().map(r => r.key));
      const gone = untracked(this.selection).filter(k => !keys.has(k));
      if (gone.length) {
        untracked(() => this.grid()?.setItemsSelected(gone, false));
      }
    });
  }

  /**
   * What the grid's markup lacks, set whenever it changed: the table as the points' tab stop, the
   * name of the search, each row's controls named after its point, and the header left to the bar
   * that covers it while points are selected. When the bar goes away with the button that had the
   * focus, the focus goes to the points.
   */
  private decorate(): void {
    const host = this.gridHost().nativeElement;
    const set = (element: Element | null, name: string, value: string) => {
      if (element && element.getAttribute(name) !== value) {
        element.setAttribute(name, value);
      }
    };
    const table = host.querySelector('table');
    set(table, 'tabindex', '0');
    set(table, 'aria-label', gettext('Points'));
    set(table, 'aria-describedby', this.hintId);
    set(host.querySelector('.data-grid__search-input input'), 'aria-label', gettext('Search points'));
    for (const row of host.querySelectorAll('tbody tr')) {
      const id = row.querySelector<HTMLElement>('[data-point-id]')?.dataset['pointId'];
      if (id) {
        set(row.querySelector('input[type="checkbox"]'), 'aria-label', id);
        set(row.querySelector('[data-cy="c8y-data-grid--edit-button-in-row"]'), 'aria-label', `${gettext('Edit')} ${id}`);
        set(row.querySelector('[data-cy="c8y-data-grid--remove-button-in-row"]'), 'aria-label', `${gettext('Delete')} ${id}`);
      }
    }
    const header = host.querySelector('.table-data-grid-header');
    const bar = header?.querySelector('.table-data-grid-header-bulk-actions');
    for (const part of header?.children ?? []) {
      part.toggleAttribute('inert', !!bar && !part.contains(bar));
    }
    if (this.barShown && !bar && this.focusLost()) {
      this.focusPoints();
    }
    this.barShown = !!bar;
  }

  private focusLost(): boolean {
    return !document.activeElement || document.activeElement === document.body;
  }

  /** What the Last value cell says when Cumulocity has nothing for the point's first kind; undefined while that isn't known. */
  noValue(kinds: readonly PointKind[]): string | undefined {
    if (!kinds.length) {
      return gettext('Not sent');
    }
    return this.valuesRead()?.has(kinds[0]) ? NO_VALUE[kinds[0]] : undefined;
  }

  iconOf(kind: PointKind): string {
    return KINDS[kind]?.icon ?? 'circle';
  }

  filter(kind: KindFilter | undefined): void {
    this.kind.set(kind);
    this.announceCount();
  }

  onSearch(term: string): void {
    this.term.set(term);
    this.announceCount();
  }

  private announceCount(): void {
    const n = this.shown().length;
    this.announcement.set(`${n} ${n === 1 ? 'point' : 'points'}`);
  }

  onRowClick(row: PointView): void {
    if (!this.controlClicked) {
      this.openPoint(row.key, 'points');
    }
  }

  private openPoint(key: string, from: OpenPoint['from']): void {
    this.chosen.set(key);
    if (from === 'points') {
      this.table()?.focus({ preventScroll: true });
    }
    this.open.emit({ key, from });
  }

  /** The keys of the rows in the table's order, for the arrows of the point's drawer. */
  keys(): string[] {
    return this.shown().map(r => r.key);
  }

  /** Makes row `key` the current one and puts the focus on it: on the points, or on its Edit. */
  focusPoints(key?: string, from: OpenPoint['from'] = 'points'): void {
    if (key) {
      this.chosen.set(key);
    }
    const row = key ? this.rowOf(key) : undefined;
    row?.firstElementChild?.scrollIntoView({ block: 'nearest' });
    const edit = from === 'edit' ? row?.querySelector<HTMLElement>('[data-cy="c8y-data-grid--edit-button-in-row"]') : undefined;
    (edit ?? this.table())?.focus({ preventScroll: true });
  }

  /** Makes row `key` the current one, under All when the filter hides it: a row that was just added. */
  reveal(key: string): void {
    if (!this.kindRows().some(r => r.key === key)) {
      this.kind.set(undefined);
    }
    this.chosen.set(key);
  }

  /** Puts the focus back on Add points. */
  focusAdd(): void {
    this.addButton()?.nativeElement.focus({ preventScroll: true });
  }

  /** The open menu's first item takes the focus, as the menu is not after the button in the page. */
  protected focusAddMenu(): void {
    requestAnimationFrame(() => this.addMenuItems()[0]?.focus());
  }

  /**
   * The arrow keys, Home and End move in the menu. Escape closes it and Tab leaves it, both from
   * the button, where the focus goes back.
   */
  protected onAddMenuKey(event: KeyboardEvent, dropdown: BsDropdownDirective): void {
    const items = this.addMenuItems();
    const at = items.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case 'ArrowDown':
        items[(at + 1) % items.length]?.focus();
        break;
      case 'ArrowUp':
        items[(at - 1 + items.length) % items.length]?.focus();
        break;
      case 'Home':
        items[0]?.focus();
        break;
      case 'End':
        items[items.length - 1]?.focus();
        break;
      case 'Escape':
      case 'Tab':
        dropdown.hide();
        this.focusAdd();
        if (event.key === 'Tab') {
          // The browser goes on from the button, to the search or, with Shift, before it.
          return;
        }
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  private addMenuItems(): HTMLElement[] {
    return [...(document.getElementById(this.addMenuId)?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])];
  }

  private table(): HTMLElement | null {
    return this.gridHost().nativeElement.querySelector('table');
  }

  private rowOf(key: string): HTMLElement | null {
    return this.gridHost().nativeElement.querySelector<HTMLElement>(`[data-point="${CSS.escape(key)}"]`)?.closest('tr') ?? null;
  }

  /** The selected rows in the table's order. */
  private selected(keys: readonly string[]): PointView[] {
    const chosen = new Set(keys);
    return this.rows().filter(r => chosen.has(r.key));
  }

  private deselect(): void {
    if (this.selection().length) {
      this.grid()?.cancel();
    }
  }

  /** Delete of a row or a selection; every Delete ends the selection, as it moves the positions. */
  private async remove(keys: string[]): Promise<void> {
    const opener = document.activeElement as HTMLElement | null;
    const removed = await this.confirmRemove()(keys);
    if (removed) {
      this.deselect();
    }
    // Once the confirmation is gone and the rows are new.
    const settle = (tries: number) => {
      if (tries && document.querySelector('modal-container')) {
        setTimeout(() => settle(tries - 1), 100);
      } else if (this.focusLost()) {
        if (!removed && opener?.isConnected) {
          opener.focus({ preventScroll: true });
        } else {
          this.focusPoints();
        }
      }
    };
    setTimeout(() => settle(20), 100);
  }

  /** On the table, the current row is one the grid's page shows; with the keyboard, it scrolls into view. */
  onFocus(event: FocusEvent): void {
    const table = this.table();
    if (!table || event.target !== table) {
      return;
    }
    const page = this.pageKeys();
    if (page.length && !page.includes(this.current() ?? '')) {
      this.chosen.set(page[0]);
    }
    // Not with the mouse: the row under it would move away before the click.
    if (table.matches(':focus-visible')) {
      this.rowOf(this.current() ?? '')?.firstElementChild?.scrollIntoView({ block: 'nearest' });
    }
  }

  private pageKeys(): string[] {
    return [...this.gridHost().nativeElement.querySelectorAll<HTMLElement>('[data-point]')].map(e => e.dataset['point']!);
  }

  /** On the points: up and down move the current row, Enter opens it and Space selects it. */
  onKey(event: KeyboardEvent): void {
    if (this.drawers.isOpen() || event.target !== this.table() || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const current = this.current();
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const page = this.pageKeys();
        const next = page[Math.min(page.length - 1, Math.max(0, page.indexOf(current ?? '') + (event.key === 'ArrowDown' ? 1 : -1)))];
        if (next) {
          this.chosen.set(next);
          this.announcement.set(this.place());
          this.rowOf(next)?.firstElementChild?.scrollIntoView({ block: 'nearest' });
        }
        break;
      }
      case 'Enter':
        if (current) {
          this.openPoint(current, 'points');
        }
        break;
      case ' ':
        if (current) {
          this.grid()?.setItemsSelected([current], !this.selection().includes(current));
        }
        break;
      default:
        return;
    }
    event.preventDefault();
  }
}
