import { Component, DestroyRef, Directive, ElementRef, afterEveryRender, computed, effect, inject, input, output, untracked } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';
import { CollapseDirective } from 'ngx-bootstrap/collapse';

import { FormState } from '../form-parts';

/**
 * The Codex markup of a bottom drawer's content: the title in `card-header` as `drawerTitle`, the
 * body in `inner-scroll`, and Cancel and Apply centered in `card-footer`. A drawer with other
 * buttons, such as Add device's steps, projects its own into `[footer]`, and controls beside the
 * title, such as a point's arrows, into `[header]`.
 */
@Component({
  selector: 'tdot-drawer-frame',
  imports: [CoreModule],
  host: { style: 'display: contents' },
  template: `
    <div class="card-header separator d-flex a-i-center gap-16">
      <div class="min-width-0">
        <span class="h4 card-title text-truncate" [class.d-block]="stacked()" id="drawerTitle">
          {{ title() | translate }}
          @if (subtitle() && !stacked()) {
            <span class="text-muted text-monospace small m-l-8">{{ subtitle() }}</span>
          }
        </span>
        @if (subtitle() && stacked()) {
          <small class="d-block text-muted text-truncate">{{ subtitle() }}</small>
        }
      </div>
      <ng-content select="[header]" />
    </div>
    <div class="inner-scroll flex-grow">
      <div class="card-block">
        <ng-content />
      </div>
    </div>
    <div class="card-footer text-center p-24 separator flex-no-shrink">
      <ng-content select="[footer]" />
      @if (buttons()) {
        <button type="button" class="btn btn-default" (click)="cancel.emit()">{{ 'Cancel' | translate }}</button>
        <button type="button" class="btn btn-primary" (click)="apply.emit()">{{ applyLabel() | translate }}</button>
      }
    </div>
  `,
})
export class DrawerFrameComponent {
  readonly title = input.required<string>();
  /** The file or device the drawer is about. */
  readonly subtitle = input<string>();
  /** The subtitle below the title, for a drawer with controls beside them in `[header]`. */
  readonly stacked = input(false);
  /** Cancel and Apply; off for a drawer that projects its own buttons. */
  readonly buttons = input(true);
  readonly applyLabel = input('Apply');
  readonly cancel = output<void>();
  readonly apply = output<void>();
}

/**
 * A section of a settings drawer: its title and a few words on the left, its fields on the right.
 * With `fold`, the title opens and closes the fields, and a closed section shows `summary`. A fold
 * opens by itself when `defaultOpen` holds, such as a value inside being set or having a problem,
 * and then stays open until the drawer closes.
 */
@Component({
  selector: 'tdot-drawer-section',
  imports: [CoreModule, CollapseDirective],
  host: { class: 'd-block separator-bottom p-t-16 p-b-8' },
  template: `
    <div class="row">
      <div class="col-xs-12 col-md-3">
        @if (fold(); as key) {
          <button
            type="button"
            class="btn-clean text-left text-medium m-b-4"
            [attr.aria-expanded]="open()"
            [attr.aria-controls]="regionId()"
            (click)="state?.toggle(key, defaultOpen())"
          >
            {{ title() | translate }} <i class="m-l-4" [c8yIcon]="open() ? 'chevron-up' : 'chevron-down'"></i>
          </button>
        } @else {
          <p class="text-medium m-b-4" role="heading" aria-level="3">{{ title() | translate }}</p>
        }
        @if (description(); as d) {
          <p class="text-muted small">{{ d | translate }}</p>
        }
      </div>
      <div class="col-xs-12 col-md-9">
        @if (fold() && !open() && summary(); as s) {
          <p class="text-muted p-t-4">{{ s | translate }}</p>
        }
        <div class="collapse" role="region" [id]="regionId()" [collapse]="!open()" [isAnimated]="true">
          <div class="row d-flex flex-wrap">
            <ng-content />
          </div>
        </div>
      </div>
    </div>
  `,
})
export class DrawerSectionComponent {
  readonly state = inject(FormState, { optional: true });
  readonly title = input.required<string>();
  readonly description = input<string>();
  /** The key the open state is kept under; without it, the section is always open. */
  readonly fold = input<string>();
  readonly defaultOpen = input(false);
  /** What a closed fold shows, such as the names of its fields. */
  readonly summary = input<string>();
  readonly open = computed(() => {
    const key = this.fold();
    return !key || !this.state || this.state.isOpen(key, this.defaultOpen());
  });
  readonly regionId = computed(() => `tdot-drawer-${(this.fold() ?? this.title()).replace(/[^a-z0-9]+/gi, '-')}`);

  constructor() {
    effect(() => {
      const key = this.fold();
      if (key && this.defaultOpen()) {
        untracked(() => this.state?.keepOpen(key));
      }
    });
  }
}

/** The least height of an element that fills the drawer, in a window too low for more. */
const LEAST_HEIGHT = 200;
/** Where the next column follows below, as much of it still shows. */
const PEEK = 40;

/** The space between the element and the footer where the drawer scrolls on. */
const GAP = 16;

/**
 * Gives an element the height that is left in its drawer, down to the footer: a namespace tree
 * scrolls by itself, so its room is the window's. What stands below it, such as Add device's Save
 * as library, keeps its place as long as all of it fits. It follows the drawer's size and what
 * appears around it.
 */
@Directive({ selector: '[tdotFillDrawer]' })
export class FillDrawerDirective {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    let observer: ResizeObserver | undefined;
    let frame = 0;
    // A step's content, such as Add device's points, renders before it is in the drawer: the
    // directive looks for the drawer after each render until it is there.
    const watch = afterEveryRender(() => {
      const scroller = this.host.parentElement?.closest<HTMLElement>('.inner-scroll');
      if (!scroller || observer) {
        return;
      }
      watch.destroy();
      const fit = () => this.fit(scroller);
      frame = requestAnimationFrame(fit);
      observer = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(fit);
      });
      observer.observe(scroller);
      [...scroller.children].forEach(content => observer!.observe(content));
    });
    inject(DestroyRef).onDestroy(() => {
      watch.destroy();
      observer?.disconnect();
      cancelAnimationFrame(frame);
    });
  }

  private fit(scroller: HTMLElement): void {
    const top = this.host.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const height = `${Math.max(LEAST_HEIGHT, Math.floor(this.left(scroller, scroller.clientHeight - top)))}px`;
    if (this.host.style.height !== height) {
      this.host.style.height = height;
    }
  }

  /** What is left for the element of the room from its top down to the footer. */
  private left(scroller: HTMLElement, room: number): number {
    let below = 0;
    let beside = 0;
    for (let element = this.host; element.parentElement && element.parentElement !== scroller; element = element.parentElement) {
      const parent = element.parentElement;
      const bottom = element.getBoundingClientRect().bottom;
      if (!parent.classList.contains('row')) {
        below += Math.max(0, parent.getBoundingClientRect().bottom - bottom);
        continue;
      }
      const next = element.nextElementSibling?.getBoundingClientRect();
      if (next && next.top >= bottom - 1) {
        return room - below - Math.min(next.height, PEEK);
      }
      beside = Math.max(beside, next?.height ?? 0);
    }
    // The column beside it is too long for what follows to show: the drawer scrolls there anyway.
    return room - (beside + below > room ? GAP : below);
  }
}

/** The fields of the settings drawers: three to a row next to the section's title. */
export const DRAWER_COLUMNS = 'col-xs-12 col-sm-6 col-md-4';
