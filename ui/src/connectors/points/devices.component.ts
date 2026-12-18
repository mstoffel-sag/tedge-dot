import { Component, ElementRef, computed, inject, input, output, signal } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';

import type { DeviceState } from '../../shared/last-values';

/** A device as the tabs and the list show it. */
export interface DeviceEntry {
  index: number;
  name: string;
  /** Where it connects, in a few characters. */
  address: string;
  points: number;
  /** A field of the device or of its points has a problem. */
  error: boolean;
  /** `enabled = false`: kept in the file, but not connected. */
  disabled: boolean;
  /** With a gateway: what its child device last sent. */
  state?: DeviceState;
}

/**
 * The devices of a file as tabs, up to five, with Add device last. The selected tab is the tab
 * stop; the arrow keys, Home and End select another and move the focus to it.
 */
@Component({
  selector: 'tdot-device-tabs',
  imports: [CoreModule],
  template: `
    <ul class="nav nav-tabs" role="tablist" [attr.aria-label]="'Devices' | translate" (keydown)="onKey($event)">
      @for (d of devices(); track d.index) {
        <li role="presentation" [class.active]="d.index === selected()">
          <a
            role="tab"
            href
            [id]="panelId() + '-tab-' + d.index"
            [attr.aria-controls]="panelId()"
            [attr.tabindex]="d.index === selected() ? 0 : -1"
            [attr.aria-selected]="d.index === selected()"
            (click)="$event.preventDefault(); select.emit(d.index)"
          >
            <span [class.text-muted]="d.disabled">{{ d.name || ('Device' | translate) + ' ' + (d.index + 1) }}</span>
            <span class="text-muted">({{ d.points }})</span>
            @if (d.disabled) {
              <span class="tag tag--default m-l-4">{{ 'Disabled' | translate }}</span>
            }
            @if (d.error) {
              <i class="text-danger m-l-4" c8yIcon="exclamation-circle" role="img" [attr.aria-label]="'Has problems' | translate"></i>
            }
          </a>
        </li>
      }
      <li role="presentation">
        <a href class="text-primary" (click)="$event.preventDefault(); add.emit()"><i c8yIcon="plus-circle"></i> {{ 'Add device' | translate }}</a>
      </li>
    </ul>
  `,
  styles: [
    `
      /* Codex's tabs are 48px high, and 64px below 1200px with the icon on top: made for a page, not
         for a row between small buttons. */
      .nav-tabs > li > a {
        display: flex;
        flex-direction: row;
        align-items: center;
        height: 36px;
        padding-top: 0;
        padding-bottom: 0;
      }
      .nav-tabs > li > a > i {
        display: inline-flex;
        align-items: center;
        margin: 0;
      }
      .nav-tabs > li > a.text-primary > i {
        margin-right: 8px;
        color: inherit;
      }
      .nav-tabs > li > a > span {
        margin-left: 4px;
      }
      /* Room for a finger. */
      @media (max-width: 767px) {
        .nav-tabs > li > a {
          height: 44px;
        }
      }
    `,
  ],
})
export class DeviceTabsComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly devices = input.required<readonly DeviceEntry[]>();
  readonly selected = input(0);
  /** The id of the element the tabs control; each tab's id is this with `-tab-` and its index. */
  readonly panelId = input.required<string>();
  readonly select = output<number>();
  readonly add = output<void>();

  onKey(event: KeyboardEvent): void {
    const tabs = [...this.host.querySelectorAll<HTMLElement>('[role="tab"]')];
    const at = tabs.indexOf(event.target as HTMLElement);
    const to = at < 0 ? -1 : { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (to === undefined || to < 0) {
      return;
    }
    event.preventDefault();
    const next = (to + tabs.length) % tabs.length;
    this.select.emit(this.devices()[next].index);
    tabs[next].focus();
  }
}

/** The devices of a file as a list, from six on: filter, each one's address and state, Add device last. */
@Component({
  selector: 'tdot-device-list',
  imports: [CoreModule],
  host: { class: 'd-flex d-col' },
  template: `
    <div class="input-group input-group-sm m-b-8">
      <input
        type="search"
        class="form-control"
        [placeholder]="'Filter devices' | translate"
        [attr.aria-label]="'Filter devices' | translate"
        [value]="term()"
        (input)="term.set($any($event.target).value)"
      />
      <span class="input-group-addon"><i c8yIcon="search"></i></span>
    </div>
    <div class="list-group flex-grow inner-scroll m-b-0" role="listbox" [attr.aria-label]="'Devices' | translate">
      @for (d of shown(); track d.index) {
        <button type="button" role="option" class="list-group-item text-left" [class.active]="d.index === selected()" [attr.aria-selected]="d.index === selected()" (click)="select.emit(d.index)">
          <span class="d-flex a-i-center">
            <strong class="text-truncate" [class.text-muted]="d.disabled">{{ d.name || ('Device' | translate) + ' ' + (d.index + 1) }}</strong>
            @if (d.disabled) {
              <span class="tag tag--default m-l-4">{{ 'Disabled' | translate }}</span>
            }
            @if (d.error) {
              <i class="text-danger m-l-4" c8yIcon="exclamation-circle" role="img" [attr.aria-label]="'Has problems' | translate"></i>
            }
            <small class="m-l-auto text-muted text-truncate p-l-8">{{ d.address }}</small>
          </span>
          @if (d.state; as s) {
            <small class="d-block" [class.text-warning-dark]="s.kind === 'unavailable'" [class.text-muted]="s.kind !== 'unavailable'">
              @switch (s.kind) {
                @case ('data') {
                  <i class="text-success" c8yIcon="check-circle"></i> {{ 'Data' | translate }} {{ s.time | c8yDate: 'shortTime' }}
                }
                @case ('unavailable') {
                  <i c8yIcon="exclamation-triangle"></i>
                  @if (s.since) {
                    {{ 'No data since' | translate }} {{ s.since | c8yDate: 'shortTime' }}
                  } @else {
                    {{ 'Unavailable' | translate }}
                  }
                }
                @case ('no-device') {
                  {{ 'No device yet' | translate }}
                }
                @default {
                  {{ 'No data' | translate }}
                }
              }
            </small>
          }
        </button>
      } @empty {
        <p class="text-muted p-8">{{ 'No device matches.' | translate }}</p>
      }
    </div>
    <button type="button" class="btn btn-link text-left p-l-0" (click)="add.emit()"><i c8yIcon="plus-circle"></i> {{ 'Add device' | translate }}</button>
  `,
})
export class DeviceListComponent {
  readonly devices = input.required<readonly DeviceEntry[]>();
  readonly selected = input(0);
  readonly select = output<number>();
  readonly add = output<void>();

  readonly term = signal('');
  /** The filter matches the name and the address. */
  readonly shown = computed(() => {
    const term = this.term().trim().toLowerCase();
    return term ? this.devices().filter(d => `${d.name} ${d.address}`.toLowerCase().includes(term)) : this.devices();
  });
}

/** The selected device's line: where it connects, a few details, its newest data and Edit. */
@Component({
  selector: 'tdot-device-line',
  imports: [CoreModule],
  template: `
    <div class="card m-b-8">
      <div class="card-block p-8 d-flex a-i-center gap-8 tdot-line">
        <i class="text-muted" c8yIcon="plug"></i>
        <div class="flex-grow min-width-0 tdot-line-text">
          <span class="text-monospace" [title]="address()">{{ address() || ('No address' | translate) }}</span>
          @if (details().length) {
            <span class="text-muted m-l-8">{{ details().join(' · ') }}</span>
          }
        </div>
        @if (state(); as s) {
          <span class="small text-nowrap" [class.text-warning-dark]="s.kind === 'unavailable'" [class.text-muted]="s.kind !== 'data' && s.kind !== 'unavailable'">
            @switch (s.kind) {
              @case ('data') {
                <i class="text-success" c8yIcon="check-circle"></i> {{ 'Data' | translate }} {{ s.time | c8yDate: 'mediumTime' }}
              }
              @case ('unavailable') {
                <i c8yIcon="exclamation-triangle"></i>
                {{ s.since ? ('No data since' | translate) + ' ' + (s.since | c8yDate: 'shortTime') : ('Unavailable' | translate) }}
              }
              @case ('no-device') {
                {{ 'No device yet' | translate }}
              }
              @default {
                {{ 'No data' | translate }}
              }
            }
          </span>
        }
        <button type="button" class="btn btn-default btn-sm" (click)="edit.emit()">
          <i c8yIcon="pencil"></i> {{ 'Edit' | translate }}
          @if (error()) {
            <i class="text-danger m-l-4" c8yIcon="exclamation-circle" role="img" [attr.aria-label]="'Has problems' | translate"></i>
          }
        </button>
      </div>
    </div>
  `,
  // On a small screen the address and details wrap rather than end in an ellipsis, with the state
  // and Edit on the next line. Codex's text-truncate is !important, so the line truncates here.
  styles: [
    `
      .tdot-line-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      @media (max-width: 767px) {
        .tdot-line {
          flex-wrap: wrap;
        }
        .tdot-line-text {
          flex-basis: calc(100% - 24px);
          white-space: normal;
          overflow-wrap: anywhere;
        }
      }
    `,
  ],
})
export class DeviceLineComponent {
  readonly address = input('');
  readonly details = input<readonly string[]>([]);
  readonly state = input<DeviceState>();
  /** A field Device settings show has a problem. */
  readonly error = input(false);
  readonly edit = output<void>();
}
