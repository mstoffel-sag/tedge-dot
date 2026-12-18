import { ScrollingModule, CdkVirtualScrollViewport } from '@angular/cdk/scrolling';
import { Component, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';

import { type NamespaceIndex, type NamespaceNode, treeRows, truncatedWhy, visibleNodes, whyNoPoints } from '../../shared/namespace-file';
import { type PickRow, leaves, pickRows, pickSearch } from '../../shared/namespace-pick';
import { type NodeCheck, type NodeChecks, type Selection, SERVER_OBJECT, checkStates, pointKeysOf, toggleNode } from '../../shared/namespace-points';

/** A row of the tree, with its place among the rows of the same parent. */
interface TreeItem extends PickRow {
  pos: number;
  size: number;
  /** The index of the row of its parent, or -1. */
  parent: number;
}

/** The height of a row in pixels: the viewport draws only the rows in view, so all have this one. */
const ROW = 32;

let nextTreeId = 0;

/** The rows with their place among their siblings, for screen readers, and the row of their parent. */
function placed(rows: readonly PickRow[]): TreeItem[] {
  const items: TreeItem[] = rows.map(row => ({ ...row, pos: 0, size: 0, parent: -1 }));
  const stack: number[] = [];
  const count = new Map<number, number>();
  items.forEach((item, i) => {
    stack.length = Math.min(stack.length, item.depth);
    item.parent = item.depth > 0 ? (stack[item.depth - 1] ?? -1) : -1;
    const n = (count.get(item.parent) ?? 0) + 1;
    count.set(item.parent, n);
    item.pos = n;
    stack[item.depth] = i;
  });
  items.forEach(item => (item.size = count.get(item.parent) ?? 1));
  return items;
}

/**
 * A namespace file's tree, searchable, drawing only the rows in view. In `pick` mode one point is
 * picked, as Browse in a point's drawer does: a node's, or a field of a structure, which opens
 * like a folder. In `check` mode nodes are ticked, as Browse server and Add device do, with the
 * rules of namespace-points.ts; nodes the device reads already show ticked, with their note.
 *
 * The tree is one tab stop: the focus stays on it while rows come and go, and
 * `aria-activedescendant` names the current row (design.md of browse-server-drawer, D4). The keys
 * are those of the WAI-ARIA tree pattern; Space ticks, Enter picks. Below the rows, the current
 * node's details, in an area of one height so that the rows don't move.
 */
@Component({
  selector: 'tdot-namespace-tree',
  imports: [CoreModule, ScrollingModule],
  host: { class: 'd-flex d-col min-height-0' },
  styles: `
    .tdot-tree {
      flex: 1 1 0;
      min-height: 64px;
      border: 1px solid var(--c8y-root-component-border-color, #e1e1e1);
      border-radius: 4px;
    }
    .tdot-tree:focus-visible {
      outline: 2px solid var(--c8y-brand-primary, #1776bf);
      outline-offset: 1px;
    }
    .tdot-tree-row {
      height: ${ROW}px;
      padding-right: 8px;
      cursor: pointer;
      white-space: nowrap;
    }
    .tdot-tree-row:hover {
      background: var(--c8y-root-component-background-hover, rgba(0, 0, 0, 0.04));
    }
    .tdot-tree-row.tdot-current {
      background: var(--c8y-root-component-background-active, rgba(23, 118, 191, 0.12));
    }
    .tdot-tree:focus-visible .tdot-tree-row.tdot-current {
      box-shadow: inset 2px 0 0 var(--c8y-brand-primary, #1776bf);
    }
    .tdot-chevron {
      display: inline-flex;
      justify-content: center;
      width: 20px;
      flex: none;
    }
    .tdot-tree-row > .tag {
      align-self: center;
    }
    .tdot-tree-row .c8y-checkbox {
      margin: 0 4px 0 0;
      flex: none;
    }
    .tdot-tree-details {
      height: 88px;
      overflow: auto;
      flex: none;
    }
  `,
  template: `
    <div class="d-flex a-i-center flex-wrap gap-8 m-b-8">
      <div class="input-group input-group-sm flex-grow" style="min-width: 160px">
        <input type="search" class="form-control" [placeholder]="'Search nodes' | translate" [attr.aria-label]="'Search nodes' | translate" [value]="term()" (input)="search($any($event.target).value)" />
        <span class="input-group-addon"><i c8yIcon="search"></i></span>
      </div>
      @if (mode() === 'check') {
        <label class="c8y-checkbox m-0 text-nowrap">
          <input type="checkbox" [checked]="withPoints()" (change)="withPoints.set(!withPoints()); toFirstRow()" />
          <span></span>
          <span>{{ 'With points only' | translate }}</span>
        </label>
      }
    </div>
    @if (!rows().length) {
      <p class="text-muted p-8 m-0" role="status">{{ 'No node matches.' | translate }}</p>
    }
    <cdk-virtual-scroll-viewport
      class="tdot-tree"
      [class.hidden]="!rows().length"
      [itemSize]="rowHeight"
      role="tree"
      tabindex="0"
      [attr.aria-label]="'Nodes' | translate"
      [attr.aria-multiselectable]="mode() === 'check' ? true : null"
      [attr.aria-activedescendant]="focused() && current() && cursorRendered() ? rowId(cursor()) : null"
      (focus)="focused.set(true)"
      (blur)="focused.set(false)"
      (keydown)="onKey($event)"
    >
      <div
        *cdkVirtualFor="let row of rows(); let i = index; trackBy: track"
        role="treeitem"
        class="tdot-tree-row d-flex a-i-center"
        [id]="rowId(i)"
        [class.tdot-current]="i === cursor()"
        [style.padding-left.px]="4 + row.depth * 16"
        [attr.aria-level]="row.depth + 1"
        [attr.aria-posinset]="row.pos"
        [attr.aria-setsize]="row.size"
        [attr.aria-expanded]="row.hasChildren ? row.expanded : null"
        [attr.aria-checked]="ariaChecked(row)"
        [attr.aria-selected]="mode() === 'pick' && row.key ? isPicked(row) : null"
        [attr.aria-disabled]="disabled(row) ? true : null"
        [attr.aria-label]="label(row)"
        (mousedown)="$event.preventDefault()"
        (click)="clickRow(i, row)"
      >
        <span class="tdot-chevron" aria-hidden="true" (click)="row.hasChildren && toggle(row); $event.stopPropagation(); touch(i)">
          @if (row.hasChildren) {
            <i [c8yIcon]="row.expanded ? 'chevron-down' : 'chevron-right'"></i>
          }
        </span>
        @if (mode() === 'check') {
          @let c = checkOf(row.id);
          <span class="c8y-checkbox" aria-hidden="true" (click)="$event.stopPropagation(); touch(i); !disabled(row) && check(row.id)">
            <input type="checkbox" tabindex="-1" aria-hidden="true" style="pointer-events: none" [checked]="c.state === 'all'" [indeterminate]="c.state === 'some'" [disabled]="!c.taken || c.taken === c.read" />
            <span></span>
          </span>
        }
        <span class="text-truncate flex-grow" [class.text-muted]="muted(row)" [class.text-bold]="isPicked(row)">{{ row.field?.name ?? nameOf(row.id) }}</span>
        @if (row.key && row.key === currentKey()) {
          <span class="tag tag--info m-l-8">{{ 'Current' | translate }}</span>
        }
        @if (noteOf(row); as note) {
          <span class="tag tag--default m-l-8">{{ note }}</span>
        }
        @if (!row.field && row.id === serverObject) {
          <span class="tag tag--default m-l-8">{{ 'Diagnostics' | translate }}</span>
        }
        @if (row.field ? undefined : truncatedWhy(nodeOf(row.id)); as truncated) {
          <span class="tag tag--warning m-l-8" [title]="truncated | translate">{{ 'truncated' | translate }}</span>
        }
        @if (row.why; as why) {
          <i c8yIcon="ban" class="text-muted m-l-8" [title]="why | translate"></i>
        }
        <small class="text-muted m-l-8">{{ row.field ? row.field.datatype : nodeOf(row.id)?.datatype }}</small>
      </div>
    </cdk-virtual-scroll-viewport>
    <div class="tdot-tree-details small p-t-8" role="region" [attr.aria-label]="'Node details' | translate">
      @if (current(); as row) {
        @let node = nodeOf(row.id);
        <div class="text-truncate">
          <span class="text-medium">{{ row.field?.name ?? nameOf(row.id) }}</span>
          <span class="text-muted m-l-8">{{ row.field ? row.field.datatype : node?.datatype }}{{ !row.field && node?.unit ? ' · ' + node?.unit : '' }}</span>
        </div>
        <div class="text-muted text-truncate" [title]="pathOf(row.id)">{{ pathOf(row.id) }}</div>
        @if (!row.field && node?.description) {
          <div class="text-truncate" [title]="node?.description">{{ node?.description }}</div>
        }
        @if (!row.field && node?.value !== undefined) {
          <div class="text-truncate">{{ 'Value when scanned' | translate }}: <span class="text-monospace">{{ node?.value }}</span></div>
        }
        @if (row.why; as why) {
          <div class="text-muted">{{ why | translate }}</div>
        }
        @if (row.field ? undefined : truncatedWhy(node); as truncated) {
          <div class="text-warning-dark">{{ truncated | translate }}</div>
        }
      }
    </div>
  `,
})
export class NamespaceTreeComponent {
  private readonly injector = inject(Injector);
  private readonly viewport = viewChild(CdkVirtualScrollViewport);

  readonly index = input.required<NamespaceIndex>();
  readonly mode = input<'pick' | 'check'>('pick');
  /** Pick mode: the key of the picked point. */
  readonly picked = input<string>();
  /** Pick mode: the key of the node or field the point has now. */
  readonly currentKey = input<string>(undefined, { alias: 'current' });
  /** Pick mode: the point is a method, which takes only methods; any other takes none. */
  readonly method = input(false);
  /** Check mode: the ticked point keys. */
  readonly selection = input<Selection>(new Map());
  /** Check mode: the points the device reads already, by key, with what to say at them. */
  readonly read = input<ReadonlyMap<string, string>>(new Map());
  /** Pick mode: the key of the point picked, or undefined when a search hides it. */
  readonly pick = output<string | undefined>();
  readonly selectionChange = output<Map<string, object>>();

  readonly rowHeight = ROW;
  readonly serverObject = SERVER_OBJECT;
  readonly truncatedWhy = truncatedWhy;
  private readonly treeId = `tdot-tree-${nextTreeId++}`;
  readonly term = signal('');
  readonly withPoints = signal(false);
  readonly focused = signal(false);
  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  private readonly collapsed = signal<ReadonlySet<string>>(new Set());
  /** The current row, by its node id, or by its key for a field. */
  readonly cursorKey = signal<string | undefined>(undefined);

  readonly visible = computed(() => {
    const text = this.term().trim();
    return text || this.withPoints() ? visibleNodes(this.index(), { text, withPoints: this.withPoints() }) : undefined;
  });
  /** Pick mode: what the search leaves, with the fields of structures. */
  private readonly searched = computed(() => pickSearch(this.index(), this.method(), this.term()));
  readonly rows = computed<TreeItem[]>(() => {
    const index = this.index();
    if (this.mode() === 'pick') {
      return placed(pickRows(index, this.method(), this.expanded(), this.searched(), this.collapsed()));
    }
    return placed(treeRows(index, this.expanded(), this.visible(), this.collapsed()).map(row => ({ ...row, why: whyNoPoints(index.byId.get(row.id)!) })));
  });
  private readonly rowAt = computed(() => new Map(this.rows().map((row, i) => [this.track(i, row), i])));
  readonly cursor = computed(() => {
    const key = this.cursorKey();
    return Math.min(key === undefined ? 0 : (this.rowAt().get(key) ?? 0), Math.max(0, this.rows().length - 1));
  });
  readonly current = computed<TreeItem | undefined>(() => this.rows()[this.cursor()]);
  /** The rows the viewport draws: the wheel can scroll the current one out of them. */
  private readonly rendered = signal({ start: 0, end: 0 });
  /** Whether the current row is drawn, so that aria-activedescendant names an element there is. */
  readonly cursorRendered = computed(() => this.cursor() >= this.rendered().start && this.cursor() < this.rendered().end);
  /** Check mode: every node's checkbox, computed once per change of the ticks. */
  private readonly checks = computed<NodeChecks>(() => (this.mode() === 'check' ? checkStates(this.index(), this.selection(), this.read()) : new Map<string, NodeCheck>()));

  constructor() {
    // Another file: its roots and their children show at first, and the first row is the current one.
    effect(() => {
      const roots = this.index().roots;
      untracked(() => {
        this.expanded.set(new Set(roots));
        this.collapsed.set(new Set());
        this.cursorKey.set(undefined);
        this.viewport()?.scrollToOffset(0);
      });
    });
    // The viewport measures its height once; the drawer slides open and the window may change, so it
    // measures again at each change of its size, else it draws the rows of its first height only.
    effect(onCleanup => {
      const viewport = this.viewport();
      if (!viewport || typeof ResizeObserver === 'undefined') {
        return;
      }
      const observer = new ResizeObserver(() => viewport.checkViewportSize());
      observer.observe(viewport.elementRef.nativeElement);
      onCleanup(() => observer.disconnect());
    });
    effect(onCleanup => {
      const viewport = this.viewport();
      if (viewport) {
        const drawn = viewport.renderedRangeStream.subscribe(range => this.rendered.set(range));
        onCleanup(() => drawn.unsubscribe());
      }
    });
    // A search that hides what is picked: Use node would take one nobody sees.
    effect(() => {
      const picked = this.picked();
      if (picked && !leaves(this.index(), this.method(), this.searched(), picked)) {
        this.pick.emit(undefined);
      }
    });
  }

  readonly track = (_: number, row: PickRow) => (row.field ? row.key! : row.id);

  rowId(i: number): string {
    return `${this.treeId}-${i}`;
  }

  nameOf(id: string): string {
    const node = this.nodeOf(id);
    return node?.display_name || node?.browse_name || id;
  }

  nodeOf(id: string): NamespaceNode | undefined {
    return this.index().byId.get(id);
  }

  pathOf(id: string): string {
    return this.index().path.get(id) ?? id;
  }

  checkOf(id: string): NodeCheck {
    return this.checks().get(id) ?? { state: 'none', taken: 0, read: 0 };
  }

  /** Check mode: what the device reads of the node's own points, as its note says. */
  noteOf(row: PickRow): string | undefined {
    if (this.mode() !== 'check' || row.field) {
      return undefined;
    }
    const keys = pointKeysOf(this.index(), row.id);
    const read = keys.filter(k => this.read().has(k));
    if (!read.length) {
      return undefined;
    }
    const note = this.read().get(read[0])!;
    return read.length === keys.length ? note : `${note}: ${read.length} of ${keys.length}`;
  }

  ariaChecked(row: PickRow): 'true' | 'false' | 'mixed' | null {
    if (this.mode() !== 'check') {
      return null;
    }
    const c = this.checkOf(row.id);
    return !c.taken ? null : c.state === 'all' ? 'true' : c.state === 'some' ? 'mixed' : 'false';
  }

  /** Nothing to pick, or nothing to tick: no points, or all of them read already. */
  disabled(row: PickRow): boolean {
    if (this.mode() === 'pick') {
      return !row.key && !row.hasChildren;
    }
    const c = this.checkOf(row.id);
    return !c.taken || c.taken === c.read;
  }

  /** What a screen reader says for the row besides its states: the name and its notes. */
  label(row: PickRow): string {
    const notes = [
      row.key && row.key === this.currentKey() ? 'Current' : undefined,
      this.noteOf(row),
      !row.field && row.id === SERVER_OBJECT ? 'Diagnostics' : undefined,
      row.why,
      row.field ? undefined : truncatedWhy(this.nodeOf(row.id)),
    ].filter(Boolean);
    return [row.field?.name ?? this.nameOf(row.id), ...notes].join(', ');
  }

  /** Grayed out: nothing to pick or tick, and in pick mode also what opens but doesn't fit. */
  muted(row: PickRow): boolean {
    return this.mode() === 'pick' ? !row.key && (!row.hasChildren || !!row.why) : !this.checkOf(row.id).taken && !row.hasChildren;
  }

  isPicked(row: PickRow): boolean {
    return !!row.key && row.key === this.picked();
  }

  search(term: string): void {
    this.term.set(term);
    this.toFirstRow();
  }

  /** Other rows, after a search or With points only: the first one is current, and in view. */
  toFirstRow(): void {
    this.cursorKey.set(undefined);
    this.viewport()?.scrollToOffset(0);
  }

  setCursor(i: number): void {
    const row = this.rows()[i];
    if (row) {
      this.cursorKey.set(this.track(i, row));
      this.show(i);
    }
  }

  /** Gives the tree the focus, on the row it had. */
  focus(): void {
    this.viewport()?.elementRef.nativeElement.focus({ preventScroll: true });
  }

  /**
   * A click on a row, its arrow or its tick box: the cursor and the focus go there. A press on a row
   * doesn't move the focus by itself, so a click would leave it in the search or the file's list.
   */
  touch(i: number): void {
    this.setCursor(i);
    this.focus();
  }

  /** A click on the row's name picks or ticks it, or opens it when it has nothing of its own. */
  clickRow(i: number, row: PickRow): void {
    this.touch(i);
    if (this.mode() === 'pick') {
      row.key ? this.pick.emit(row.key) : row.hasChildren && this.toggle(row);
    } else if (pointKeysOf(this.index(), row.id).length) {
      this.check(row.id);
    } else if (row.hasChildren) {
      this.toggle(row);
    }
  }

  onKey(event: KeyboardEvent): void {
    const rows = this.rows();
    const i = this.cursor();
    const row = rows[i];
    if (!row) {
      return;
    }
    // The wheel can have scrolled the current row away: a key that acts on it brings it back first.
    if ([' ', 'Enter', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      this.show(i);
    }
    switch (event.key) {
      case 'ArrowDown':
        this.setCursor(Math.min(i + 1, rows.length - 1));
        break;
      case 'ArrowUp':
        this.setCursor(Math.max(i - 1, 0));
        break;
      case 'Home':
        this.setCursor(0);
        break;
      case 'End':
        this.setCursor(rows.length - 1);
        break;
      case 'ArrowRight':
        if (row.hasChildren && !row.expanded) {
          this.toggle(row);
        } else if (row.hasChildren) {
          this.setCursor(i + 1);
        }
        break;
      case 'ArrowLeft':
        if (row.hasChildren && row.expanded) {
          this.toggle(row);
        } else if (row.parent >= 0) {
          this.setCursor(row.parent);
        }
        break;
      case ' ':
        if (this.mode() === 'check') {
          if (!this.disabled(row)) this.check(row.id);
        } else if (row.key) {
          this.pick.emit(row.key);
        }
        break;
      case 'Enter':
        if (this.mode() === 'pick' && row.key) {
          this.pick.emit(row.key);
        } else if (row.hasChildren) {
          this.toggle(row);
        }
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  /** Scrolls the row into view, so that the current row is drawn and can be named. */
  private show(i: number): void {
    const viewport = this.viewport();
    if (!viewport) {
      return;
    }
    const top = i * ROW;
    const offset = viewport.measureScrollOffset('top');
    const height = viewport.getViewportSize();
    if (top < offset) {
      viewport.scrollToOffset(top);
    } else if (top + ROW > offset + height) {
      viewport.scrollToOffset(top + ROW - height);
    }
    afterNextRender(() => viewport.checkViewportSize(), { injector: this.injector });
  }

  toggle(row: PickRow): void {
    if (this.visible() || (this.mode() === 'pick' && this.searched())) {
      const next = new Set(this.collapsed());
      row.expanded ? next.add(row.id) : next.delete(row.id);
      this.collapsed.set(next);
    } else {
      const next = new Set(this.expanded());
      row.expanded ? next.delete(row.id) : next.add(row.id);
      this.expanded.set(next);
    }
  }

  check(id: string): void {
    this.selectionChange.emit(toggleNode(this.index(), this.selection(), id, this.read()));
  }
}
