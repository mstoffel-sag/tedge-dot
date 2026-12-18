import { Component, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { IManagedObject, InventoryService } from '@c8y/client';
import { AlertService, CoreModule, ModalService, Permissions, Status } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';
import { RepositoryService, RepositoryType } from '@c8y/ngx-components/repository/shared';
import { BsDropdownModule } from 'ngx-bootstrap/dropdown';
import { BsModalService } from 'ngx-bootstrap/modal';
import { PopoverDirective } from 'ngx-bootstrap/popover';

import { FileEditorComponent } from '../connectors/file-editor.component';
import type { Config } from '../generated/config-builder';
import { ConnectorOperationsService } from '../shared/connector-operations.service';
import type { Draft } from '../shared/drafts';
import { type VersionChanges, installedOf, versionChanges } from '../shared/file-changes';
import { type FileCheckOptions, checkFile } from '../shared/file-checks';
import { declaresConnectionAlarm } from '../shared/connection-alarm';
import { packagedLibraries } from '../shared/libraries';
import { declaresFirstLibrary, deviceNameClashes, effectiveServiceName, offlineSince, serviceNameClash, versionWarnings } from '../shared/gateway-checks';
import { type GatewayFile, draftIsInstalled, readsOnDiscard } from '../shared/gateway-files';
import { type Confirmation, type InstallResult, type Step, followPending, install } from '../shared/install-flow';
import { measurementChanges } from '../shared/measurement-changes';
import { alertFailure } from '../shared/errors';
import { readFailure } from '../shared/missing-file';
import { fileOfType } from '../shared/naming';
import { serviceNameOf, setServiceName } from '../shared/service-name';
import { canAddEntries } from '../shared/permissions';
import { maskSecrets } from '../shared/secrets';
import { AddFileComponent } from './add-file.component';
import { ConfirmInstallComponent } from './confirm-install.component';
import { ReplaceEntryComponent } from './replace-entry.component';
import { DiffViewComponent } from './diff-view.component';
import { GatewayFilesService, HISTORY_SIZE, type HistoryEntry, keyOf } from './gateway-files.service';
import { fullTime, stepLabel, statusLabel } from './labels';

type View = 'form' | 'toml' | 'changes' | 'history';

/** How long a step may run before the pane says that it waits for the gateway, in milliseconds. */
const SLOW_AFTER = 15_000;

/** The libraries the packages install, which need no declaring. */
const PACKAGED = packagedLibraries();

/**
 * The selected file of a gateway's OT connectors tab: its status, path and service, the editor's
 * form and TOML views, the Changes and History views, and Install with its steps. Unsent changes
 * are drafts (see drafts.ts), kept until they are installed or discarded.
 */
@Component({
  selector: 'tdot-file-pane',
  imports: [CoreModule, RouterLink, BsDropdownModule, PopoverDirective, FileEditorComponent, DiffViewComponent],
  template: `
    @let f = file();
    <div class="card-header separator d-flex a-i-center gap-8 flex-wrap">
      <i [c8yIcon]="f.file.kind === 'library' ? 'list' : 'plug'" class="text-muted"></i>
      <div class="card-title text-truncate m-r-8">{{ f.file.name }}.toml</div>
      <span class="tdot-type text-muted small text-truncate" [title]="f.file.type">{{ f.file.type }}</span>
      <div class="m-l-auto d-flex a-i-center gap-8">
        <div class="btn-group btn-group-sm" role="group" [attr.aria-label]="'View' | translate">
          @for (v of views; track v.id) {
            <button type="button" class="btn btn-default" [class.active]="view() === v.id" [attr.aria-pressed]="view() === v.id" [disabled]="!editable()" (click)="show(v.id)">
              {{ v.label | translate }}
              @if (v.id === 'changes' && f.changes.length) {
                <span class="badge m-l-4">{{ f.changes.length }}</span>
              }
            </button>
          }
        </div>
        <div class="dropdown" dropdown container="body" placement="bottom right">
          <button type="button" class="btn btn-default btn-sm btn-icon dropdown-toggle c8y-dropdown" dropdownToggle [attr.aria-label]="'More' | translate">
            <i c8yIcon="ellipsis-v"></i>
          </button>
          <ul class="dropdown-menu dropdown-menu-right" *dropdownMenu>
            <li><button type="button" (click)="pickEntry()">{{ 'Replace with repository entry' | translate }}</button></li>
            <li><button type="button" (click)="upload.click()">{{ 'Replace with uploaded file' | translate }}</button></li>
            <li class="divider"></li>
            @if (canAdd) {
              <li><button type="button" [disabled]="!editable()" (click)="saveToRepository()">{{ 'Save to repository' | translate }}</button></li>
            }
            <li><button type="button" [disabled]="!editable()" (click)="download()">{{ 'Download' | translate }}</button></li>
          </ul>
        </div>
        <input #upload type="file" accept=".toml,text/plain" class="hidden" (change)="onUpload(upload)" />
      </div>
    </div>

    @if (steps().length) {
      <div class="tdot-steps-panel p-16 separator-bottom bg-level-1" role="status" aria-live="polite">
        <div class="d-flex a-i-center m-b-8">
          <strong>{{ panelTitle() | translate }}</strong>
          @if (startedAt(); as t) {
            <span class="text-muted small m-l-8">{{ 'Started' | translate }} {{ t }}</span>
          }
          <div class="m-l-auto">
            @if (result()?.kind === 'failed' || result()?.kind === 'stopped') {
              <button type="button" class="btn btn-default btn-sm" [disabled]="!canInstall()" (click)="install()">{{ 'Retry' | translate }}</button>
              <button type="button" class="btn btn-default btn-sm" (click)="closeSteps()">{{ 'Edit' | translate }}</button>
            } @else if (!running()) {
              <button type="button" class="btn btn-clean btn-sm" [attr.aria-label]="'Close' | translate" (click)="closeSteps()"><i c8yIcon="times"></i></button>
            }
          </div>
        </div>
        <ol class="list-unstyled tdot-steps m-b-0">
          @for (s of visibleSteps(); track s.id) {
            <li class="d-flex gap-8">
              <i [c8yIcon]="stepIcon(s)" [class]="stepClass(s)"></i>
              <div>
                <div>{{ stepLabel(s) | translate }}</div>
                <div class="text-muted small">
                  @if (s.operationId) {
                    <a [routerLink]="['/device', device().id, 'control']">{{ s.detail || ('Operation' | translate) }}</a>
                  } @else {
                    {{ s.detail }}
                  }
                </div>
              </div>
            </li>
          }
        </ol>
        @if (result()?.kind === 'pending') {
          <p class="text-muted small m-t-8 m-b-0">{{ pendingNote() | translate }}</p>
        } @else if (running() && offline()) {
          <p class="text-muted small m-t-8 m-b-0">{{ 'Waiting for the gateway to connect.' | translate }}</p>
        } @else if (slow()) {
          <p class="text-muted small m-t-8 m-b-0">{{ 'Waiting for the gateway.' | translate }}</p>
        }
      </div>
    }

    <!-- Status, path and service scroll away with the form, leaving it the pane's height. -->
    <div class="inner-scroll flex-grow" #scroller>
      <div class="tdot-facts p-16 separator-bottom">
        <div>
          <p class="text-label-small m-b-4">{{ 'Status' | translate }}</p>
          <div class="d-flex flex-wrap a-i-center text-nowrap tdot-status">
            <span>{{ paneStatus() }}</span>
            @if (f.status.kind === 'written') {
              <button type="button" class="btn btn-link btn-sm p-0" (click)="checkData()">{{ 'Check data' | translate }}</button>
            }
            @if (f.status.kind !== 'new') {
              <button type="button" class="btn btn-link btn-sm p-0" [disabled]="f.status.kind === 'reading' || f.status.kind === 'installing'" (click)="sync()">
                {{ 'Sync from gateway' | translate }}
              </button>
            }
          </div>
        </div>
        <div class="min-width-0">
          <p class="text-label-small m-b-4">{{ 'Path' | translate }}</p>
          <code style="word-break: break-all">{{ f.file.path }}</code>
        </div>
        @if (serviceName(); as service) {
          <div>
            <p class="text-label-small m-b-4">{{ 'Service' | translate }}</p>
            <span>{{ service }}</span>
          </div>
        }
        @if (fromUpload(); as name) {
          <div>
            <p class="text-label-small m-b-4">{{ 'Source' | translate }}</p>
            <span>{{ 'From uploaded file' | translate }} {{ name }}</span>
          </div>
        } @else if (fromEntry(); as entry) {
          <div>
            <p class="text-label-small m-b-4">{{ 'Source' | translate }}</p>
            <span>{{ 'From entry' | translate }} {{ entry }}</span>
          </div>
        }
      </div>
      <div class="p-16 tdot-body">
        @if (offline(); as since) {
          <div class="alert alert-warning" role="status">{{ 'Gateway offline since' | translate }} {{ since }}</div>
        }
        @for (w of versionNotes(); track w) {
          <div class="alert alert-warning" role="status">{{ w }}</div>
        }
        @if (f.status.kind === 'new') {
          <div class="alert alert-info" role="status">{{ f.file.type }} {{ 'is new on this gateway. Install declares it first.' | translate }}</div>
        }
        @if (serviceClash(); as other) {
          <div class="alert alert-danger" role="alert">
            {{ 'Service name used by' | translate }} {{ other }}.toml
            <button type="button" class="btn btn-default btn-sm m-l-8" (click)="useOwnServiceName()">{{ 'Use' | translate }} {{ ownServiceName() }}</button>
          </div>
        }
        @if (movedOn()) {
          <div class="alert alert-warning" role="status">{{ 'The gateway file changed since this edit started.' | translate }}</div>
        }
        @if (readFailed() !== undefined) {
          <div class="alert alert-warning" role="status">{{ 'Read failed' | translate }}{{ readFailed() ? ': ' + readFailed() : '' }}</div>
        }

        @if (f.status.kind === 'missing' && (!f.draft || removal())) {
          <!-- Also above content from an earlier send or snapshot: a change to it and Install create the file again.
               While its removal runs, it stays with the steps, also over a change made meanwhile. -->
          <c8y-ui-empty-state
            class="flex-no-shrink"
            [class.m-b-16]="editable()"
            [icon]="'file-text'"
            [title]="'Not on gateway' | translate"
            [subtitle]="'Declared, but no file at this path' | translate"
            [horizontal]="true"
          >
            <p class="m-b-0"><code style="word-break: break-all">{{ f.file.path }}</code></p>
            <div class="d-flex flex-wrap gap-8 m-t-8">
              <button type="button" class="btn btn-primary" [disabled]="!!removal()" (click)="startFile()">{{ 'Create file' | translate }}</button>
              <button type="button" class="btn btn-default" [class.btn-pending]="!!removal()" [disabled]="!canRemoveDeclaration()" (click)="removeDeclaration()">
                {{ 'Remove declaration' | translate }}
              </button>
            </div>
            <p class="small text-muted m-t-8 m-b-0" role="status">{{ removal()?.step ?? '' | translate }}</p>
          </c8y-ui-empty-state>
        }
        @if (editable()) {
          @switch (view()) {
            @case ('changes') {
              @if (before() === text()) {
                <p class="m-b-0">
                  <span class="text-muted m-r-8">{{ 'Nothing to install' | translate }}</span>
                  <button type="button" class="btn btn-link p-0" (click)="show('history')">{{ 'Show history' | translate }}</button>
                </p>
              } @else {
                <tdot-diff-view class="tdot-fill" [before]="before()" [after]="text()" />
              }
            }
            @case ('history') {
              <div class="tdot-history">
                <ul class="list-unstyled m-b-0 flex-no-shrink">
                  @for (h of shownHistory(); track h.id) {
                    <li>
                      <button
                        type="button"
                        class="btn btn-link p-0"
                        [class.text-bold]="h.id === historyPick()?.id"
                        [attr.aria-current]="h.id === historyPick()?.id ? 'true' : null"
                        (click)="pickHistory(h)"
                      >
                        {{ time(h.time) }}
                      </button>
                    </li>
                  } @empty {
                    <li class="text-muted">{{ (history() ? 'No snapshots' : 'Loading') | translate }}</li>
                  }
                </ul>
                @if (historyPick(); as h) {
                  <div class="tdot-version" #version>
                    <div class="d-flex a-i-center m-b-8">
                      <strong>{{ time(h.time) }}</strong>
                      <button type="button" class="btn btn-default btn-sm m-l-auto" [disabled]="historyText() === undefined" (click)="loadHistory()">{{ 'Open in editor' | translate }}</button>
                    </div>
                    <div class="m-b-16" role="status">
                      @if (versionChanges(); as v) {
                        @if (v.note) {
                          <p class="text-muted m-b-0">{{ v.note | translate }}</p>
                        } @else {
                          <p class="text-label-small m-b-4">{{ 'Changed since the version before' | translate }}</p>
                          <ul class="list-unstyled m-b-0">
                            @for (c of v.changes; track c.id) {
                              <li class="m-b-4">
                                <strong class="text-break-word">{{ c.title }}</strong>
                                @for (d of c.details; track $index) {
                                  <div class="text-break-word">{{ d }}</div>
                                }
                              </li>
                            }
                          </ul>
                        }
                      } @else {
                        <p class="text-muted m-b-0">{{ 'Loading' | translate }}</p>
                      }
                    </div>
                    @if (historyText() !== undefined) {
                      <div class="tdot-text">
                        <pre tabindex="0" [attr.aria-label]="f.file.name + '.toml, ' + time(h.time)">{{ maskedHistory() }}</pre>
                      </div>
                    }
                  </div>
                }
              </div>
            }
            @default {
              <tdot-file-editor
                [class.tdot-fill]="view() === 'toml'"
                [kind]="f.file.kind"
                [file]="f.file.type"
                [text]="text()"
                (textChange)="onText($event)"
                [checks]="checks()"
                [catalog]="files.catalog()"
                [protocolFixed]="true"
                [fileName]="f.file.name"
                [view]="view() === 'toml' ? 'toml' : 'form'"
                (viewChange)="view.set($event)"
                [editorId]="'tdot-pane-toml'"
                [checkOptions]="checkOptions()"
                [gateway]="device().id ? device() : undefined"
                [libraryDevices]="libraryDevices()"
                [canAddEntries]="canAdd"
                [installed]="installed()"
                (libraryCreated)="files.addLibrary($event)"
              />
            }
          }
        } @else if (f.status.kind !== 'missing') {
          <c8y-ui-empty-state [icon]="'file-text'" [title]="emptyTitle() | translate" [horizontal]="true"></c8y-ui-empty-state>
        }
      </div>
    </div>

    <div class="card-footer separator d-flex a-i-center gap-8">
      @if (f.changes.length) {
        <button
          type="button"
          class="btn btn-link btn-sm p-0"
          aria-haspopup="dialog"
          [attr.aria-expanded]="changesPopover.isOpen()"
          [popover]="changeList"
          [popoverTitle]="changesText()"
          placement="top"
          container="body"
          [outsideClick]="true"
          (onShown)="focusChanges()"
          (keydown.escape)="changesPopover.hide()"
          #changesPopover="bs-popover"
          #changesButton
        >
          <i c8yIcon="pencil"></i> {{ changesText() }}
        </button>
        <!-- At the end of the page: it takes the focus, and Escape and Tab give it back. -->
        <ng-template #changeList>
          <div
            class="tdot-changes"
            role="dialog"
            tabindex="-1"
            [attr.aria-label]="changesText()"
            (keydown.escape)="changesButton.focus(); changesPopover.hide()"
            (keydown.tab)="changesButton.focus(); changesPopover.hide()"
            (keydown.shift.tab)="changesButton.focus(); changesPopover.hide(); $event.preventDefault()"
            #changesRegion
          >
            <ul class="list-unstyled m-b-8">
              @for (c of f.changes; track c.id) {
                <li class="m-b-8">
                  <strong class="text-break-word">{{ c.title }}</strong>
                  @for (d of c.details; track $index) {
                    <div class="text-break-word">{{ d }}</div>
                  }
                </li>
              }
            </ul>
            <p class="text-muted small m-b-0">{{ 'Not installed yet. The full diff is under Changes.' | translate }}</p>
          </div>
        </ng-template>
      }
      <!-- On a narrow screen the reason takes a line above the buttons. -->
      <div class="m-l-auto d-flex flex-wrap a-i-center j-c-end gap-8">
        @if (otherInstall(); as other) {
          <span class="text-muted small">{{ 'Installing' | translate }} {{ other }}.toml</span>
        } @else if (otherRemoval(); as other) {
          <span class="text-muted small">{{ 'Removing the declaration of' | translate }} {{ other }}.toml</span>
        } @else if (problemsText(); as problems) {
          <button type="button" class="btn btn-link btn-sm p-0 text-danger" (click)="showProblems()">
            <i c8yIcon="exclamation-circle"></i> {{ problems }}
          </button>
        }
        <div class="text-nowrap">
          <button class="btn btn-default" type="button" [disabled]="!f.draft || running()" (click)="discard()">{{ 'Discard' | translate }}</button>
          <button class="btn btn-primary" type="button" [class.btn-pending]="running()" [disabled]="!canInstall()" (click)="install()">{{ 'Install' | translate }}</button>
        </div>
      </div>
    </div>
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        height: 100%;
      }
      :host > .card-header,
      :host > .tdot-steps-panel,
      :host > .card-footer {
        flex-shrink: 0;
      }
      :host > .inner-scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
      }
      /* The type gives way first, so the view buttons keep their line when Changes gets its number. */
      .tdot-type {
        flex: 1 1 88px;
        min-width: 0;
      }
      /* The TOML view, the diff and a version's text take the room that is left in the pane, with
         a minimum height. When that applies, the pane scrolls. */
      :host > .inner-scroll,
      .tdot-body,
      .tdot-version {
        display: flex;
        flex-direction: column;
      }
      .tdot-facts {
        flex-shrink: 0;
      }
      .tdot-body {
        flex: 1 0 auto;
      }
      .tdot-history {
        display: flex;
        flex: 1 0 auto;
        gap: 24px;
      }
      .tdot-version {
        flex: 1 1 0;
        min-width: 0;
      }
      .tdot-text {
        flex: 1 0 var(--tdot-editor-min-height, 240px);
        position: relative;
      }
      .tdot-text > pre {
        position: absolute;
        inset: 0;
        margin: 0;
        overflow: auto;
      }
      /* Below md the page scrolls, not the pane, and Discard and Install stay at the bottom of
         the screen. */
      @media (max-width: 991px) {
        :host {
          height: auto;
          --tdot-editor-min-height: max(320px, 60vh);
        }
        :host > .inner-scroll {
          overflow: visible;
        }
        /* Codex sticks card headers in a grid card's scrolling column; the page scrolls here. */
        :host > .card-header {
          position: static;
        }
        :host > .card-footer {
          position: sticky;
          bottom: 0;
          z-index: 20; /* above the points table's header, which Codex puts at 15 */
          background-color: var(--c8y-component-background-default, var(--c8y-root-component-background-default));
        }
        /* Above the footer, also when that has two lines. */
        :host ::ng-deep .tdot-checks {
          scroll-margin-bottom: 112px;
        }
      }
      /* On a phone the view buttons and More share one line. */
      @media (max-width: 767px) {
        .btn-group-sm > .btn {
          padding-left: 8px;
          padding-right: 8px;
        }
        .tdot-history {
          flex-direction: column;
        }
        .tdot-version {
          flex: 1 0 auto;
          scroll-margin-top: 80px;
        }
      }
      /* On the narrowest screens, the number is only beside Install, which stays in view there. */
      @media (max-width: 359px) {
        .btn-group-sm > .btn {
          padding-left: 4px;
          padding-right: 4px;
        }
        .btn-group-sm > .btn > .badge {
          display: none !important; /* Codex's badge is !important, too. */
        }
      }
      .tdot-facts {
        display: flex;
        flex-wrap: wrap;
        column-gap: 32px;
        row-gap: 12px;
      }
      /* The status changes during an install: with a width of its own, the others stay where they are. */
      .tdot-facts > :first-child {
        flex: 0 1 352px;
      }
      .tdot-status {
        column-gap: 8px;
      }
      .tdot-steps {
        display: flex;
        flex-wrap: wrap;
        column-gap: 32px;
        row-gap: 8px;
      }
      /* Stretched to a step's two lines, the spinner would circle around its box. */
      .tdot-steps i {
        align-self: flex-start;
      }
      .tdot-changes {
        max-height: 40vh;
        overflow: auto;
        outline: none;
      }
    `,
  ],
})
export class FilePaneComponent {
  readonly files = inject(GatewayFilesService);
  private readonly ops = inject(ConnectorOperationsService);
  private readonly inventory = inject(InventoryService);
  private readonly repository = inject(RepositoryService);
  private readonly alert = inject(AlertService);
  private readonly modal = inject(ModalService);
  private readonly bsModal = inject(BsModalService);
  private readonly router = inject(Router);
  private readonly permissions = inject(Permissions);

  readonly file = input.required<GatewayFile>();
  /** The file was discarded and is gone from the list. */
  readonly removed = output<void>();

  readonly views: { id: View; label: string }[] = [
    { id: 'form', label: gettext('Form') },
    { id: 'toml', label: 'TOML' },
    { id: 'changes', label: gettext('Changes') },
    { id: 'history', label: gettext('History') },
  ];
  readonly canAdd = canAddEntries(roles => this.permissions.hasAnyRole(roles));
  readonly stepLabel = stepLabel;
  readonly time = fullTime;

  private readonly changesRegion = viewChild<ElementRef<HTMLElement>>('changesRegion');
  readonly changesText = computed(() => {
    const n = this.file().changes.length;
    return `${n} ${n === 1 ? 'change' : 'changes'}`;
  });

  readonly view = signal<View>('form');
  readonly text = signal('');
  /** This file's install from the tab, kept by the service while another file is selected. */
  private readonly installRun = computed(() => this.files.installs().get(this.file().file.type));
  private readonly followed = computed(() => followPending(this.installRun()?.steps ?? [], this.installRun()?.result, this.files.operations()));
  readonly steps = computed<Step[]>(() => this.followed().steps);
  readonly result = computed<InstallResult | undefined>(() => this.followed().result);
  readonly running = computed(() => !!this.installRun()?.running);
  /** Install's question is open: the install waits for the user, not for the gateway. */
  private readonly asking = signal(false);
  /** The step that runs, with how far it is: one that stays the same waits for the gateway. */
  private readonly runningStep = computed(() => {
    const step = this.running() && !this.asking() ? this.steps().find(s => s.state === 'running') : undefined;
    return step && `${this.file().file.type} ${step.id} ${step.detail ?? ''}`;
  });
  /** The gateway takes long: Cumulocity reports one that just went offline as available for up to an hour. */
  readonly slow = signal(false);
  readonly startedAt = computed(() => {
    const started = this.installRun()?.started;
    return started ? fullTime(started) : undefined;
  });
  /** The name of another file whose install runs: the tab installs one file at a time. */
  readonly otherInstall = computed(() => {
    const type = this.files.installing();
    return type && type !== this.file().file.type ? fileOfType(type)?.name : undefined;
  });
  /** The name of another file whose declaration is being removed: it edits the list an install may declare in. */
  readonly otherRemoval = computed(() => {
    const type = this.files.removing();
    return type && type !== this.file().file.type ? fileOfType(type)?.name : undefined;
  });
  /** This file's Remove declaration, with its step, while it runs. */
  readonly removal = computed(() => {
    const removal = this.files.removal();
    return removal?.type === this.file().file.type ? removal : undefined;
  });
  /** Remove declaration edits the gateway's list: not while an install or another removal does. */
  readonly canRemoveDeclaration = computed(() => this.file().status.kind === 'missing' && !this.files.installing() && !this.files.removing());
  /** The type whose snapshot request is being created; then the file's status says Reading. */
  readonly requested = signal<string | undefined>(undefined);
  /** The gateway's content can't be loaded, such as a sent file whose binary is gone. */
  readonly unreadable = computed(() => {
    const source = this.file().source;
    return !!source && this.files.unreadable().has(keyOf(source));
  });
  /** What the pane says while it has no content to show. */
  readonly emptyTitle = computed(() => {
    const kind = this.file().status.kind;
    if (kind === 'reading' || this.requested() === this.file().file.type) {
      return gettext('Reading');
    }
    return kind === 'unknown' || this.unreadable() || !this.file().source ? gettext('Not read') : gettext('Loading');
  });
  /** The gateway's reason when the newest operation of the file is a read that failed. */
  readonly readFailed = computed(() => readFailure(this.files.operations(), this.file().file.type));
  readonly history = signal<HistoryEntry[] | undefined>(undefined);
  readonly shownHistory = computed(() => this.history()?.slice(0, HISTORY_SIZE));
  readonly historyPick = signal<HistoryEntry | undefined>(undefined);
  /** The picked version's text; undefined while it loads, and when it can't be read. */
  readonly historyText = signal<string | undefined>(undefined);
  /** What changed in the picked version; undefined while it and the one before it load. */
  readonly versionChanges = signal<VersionChanges | undefined>(undefined);

  readonly device = this.files.device;
  /** The gateway's content of the file, once loaded. */
  readonly gatewayText = computed(() => this.files.textOf(this.file().source));
  /** What the change started from: the draft's base, else the gateway's content. */
  readonly base = computed(() => this.file().draft?.base ?? this.gatewayText() ?? '');
  /** Whether the gateway has no file to compare with: a new file, or one Not on gateway. */
  private readonly noGatewayFile = computed(() => this.file().status.kind === 'new' || !!this.file().absent);
  /** What Changes and Install compare the change with: the gateway's content now, else the base; nothing for a file not on the gateway. */
  readonly before = computed(() => (this.noGatewayFile() ? '' : (this.gatewayText() ?? this.base())));
  /** What the form marks as not installed yet: the differences from the gateway's content. A file not on the gateway has no marks. */
  readonly installed = computed(() =>
    this.file().draft?.isNew || this.noGatewayFile() ? undefined : installedOf(this.before(), this.file().changes)
  );
  /** Whether there is something to edit: a draft, or the gateway's content. */
  readonly editable = computed(() => !!this.file().draft || this.gatewayText() !== undefined);
  readonly movedOn = computed(() => {
    const draft = this.file().draft;
    const current = this.gatewayText();
    // Not for this pane's own install, and not once the gateway has the change.
    return !!draft && !draft.isNew && !this.running() && current !== undefined && current !== draft.base && current !== draft.text;
  });
  readonly checkOptions = computed<FileCheckOptions>(() => ({
    catalog: this.files.catalog(),
    protocol: this.file().file.protocol,
    unknownLibrariesAsWarnings: true,
  }));
  readonly checks = computed(() => checkFile(this.file().file.kind, this.text(), this.checkOptions()));
  /** A library's: the servers of the devices here that use it. */
  readonly libraryDevices = computed(() => this.files.devicesOfLibrary(this.file()));
  readonly serviceName = computed(() => (this.file().file.kind === 'connector' ? effectiveServiceName(this.text()) : undefined));
  readonly ownServiceName = computed(() => serviceNameOf(this.file().file.name));
  private readonly others = computed(() =>
    this.files
      .files()
      .filter(o => o.file.kind === 'connector' && o.file.type !== this.file().file.type && o.status.kind !== 'new' && o.status.kind !== 'missing')
      .flatMap(o => {
        const text = this.files.textOf(o.source);
        return text === undefined ? [] : [{ name: o.file.name, text }];
      })
  );
  readonly serviceClash = computed(() => (this.file().file.kind === 'connector' ? serviceNameClash(this.serviceName(), this.others()) : undefined));
  readonly offline = computed(() => {
    const since = offlineSince(this.device());
    return since ? fullTime(since) : undefined;
  });
  readonly versionNotes = computed(() => {
    const f = this.file().file;
    const onTab = this.files.files().map(o => ({ file: o.file, isNew: o.status.kind === 'new' }));
    const first = declaresFirstLibrary(f, this.checks().config, onTab, PACKAGED);
    return versionWarnings(this.device(), { firstLibraryOfProtocol: first, connectionAlarm: f.kind === 'connector' && declaresConnectionAlarm(this.checks().config) });
  });
  /** The file a change was uploaded from. */
  readonly fromUpload = computed(() => this.file().draft?.uploaded);
  readonly fromEntry = computed(() => (this.fromUpload() ? undefined : (this.file().draft?.source?.name ?? this.sentEntry())));
  /** The repository entry whose binary the gateway's last send used, if any. */
  readonly sentEntry = signal<string | undefined>(undefined);
  readonly paneStatus = computed(() => statusLabel(this.file().status, true));
  readonly panelTitle = computed(() => {
    const r = this.result();
    if (this.running()) return gettext('Installing');
    if (r?.kind === 'failed' || r?.kind === 'stopped') return gettext('Install failed');
    if (r?.kind === 'pending') return gettext('Install pending');
    return gettext('Installed');
  });
  /** Without libraries there is no step for them; a send the gateway picked up later isn't read back. */
  readonly visibleSteps = computed(() =>
    this.steps().filter(s => !(s.id === 'libraries' && s.state === 'skipped') && !(s.id === 'readBack' && s.state === 'waiting' && this.result()?.kind === 'written'))
  );
  /** A pending send runs when the gateway connects; a pending library's leaves the file unsent. */
  readonly pendingNote = computed(() =>
    this.steps().some(s => s.id === 'libraries' && s.state === 'pending')
      ? gettext('Install again once the gateway has the libraries.')
      : this.steps().some(s => s.id === 'send' && s.state === 'waiting')
        ? gettext('The gateway has the libraries. Install again.')
        : gettext('Runs when the gateway connects.')
  );
  readonly canInstall = computed(() => {
    const f = this.file();
    return (
      !this.files.installing() &&
      !this.files.removing() &&
      !!f.draft &&
      f.status.kind !== 'installing' &&
      !this.checks().syntax &&
      this.checks().fields.length === 0 &&
      !this.serviceClash()
    );
  });
  /** Why Install is disabled, beside it: the problems themselves stand below the file's content. */
  readonly problemsText = computed(() => {
    const n = this.checks().syntax ? 1 : this.checks().fields.length;
    return this.file().draft && n ? `${n} ${n === 1 ? 'problem' : 'problems'}` : '';
  });
  readonly maskedHistory = computed(() => maskSecrets(this.historyText() ?? ''));

  private readonly editor = viewChild(FileEditorComponent);
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly version = viewChild<ElementRef<HTMLElement>>('version');
  private lastType?: string;
  private lastSentUrl?: string;

  constructor() {
    effect(onCleanup => {
      const step = this.runningStep();
      this.slow.set(false);
      if (step) {
        const timer = setTimeout(() => this.slow.set(true), SLOW_AFTER);
        onCleanup(() => clearTimeout(timer));
      }
    });
    // Another file, or its content arriving: the editor shows the draft, else the gateway's file.
    effect(() => {
      const f = this.file();
      const current = this.gatewayText();
      untracked(() => {
        if (f.file.type !== this.lastType) {
          this.lastType = f.file.type;
          this.view.set('form');
          this.scroller()?.nativeElement.scrollTo({ top: 0 });
          this.history.set(undefined);
          this.historyPick.set(undefined);
          this.requested.set(undefined);
          this.sentEntry.set(undefined);
          this.text.set(f.draft?.text ?? current ?? '');
          this.lastSentUrl = sentUrlOf(f);
          void this.findSentEntry();
          this.readIfUnknown();
        } else {
          // A new send, such as an install, has its own source.
          if (sentUrlOf(f) !== this.lastSentUrl) {
            this.lastSentUrl = sentUrlOf(f);
            this.sentEntry.set(undefined);
            void this.findSentEntry();
          }
          if (!f.draft) {
            this.text.set(current ?? '');
          } else if (f.draft.text !== this.text()) {
            // A change made outside the editor, such as the new file of Add file or Create file.
            this.text.set(f.draft.text);
          }
        }
        // A change that is on the gateway now is done.
        if (draftIsInstalled(f, current) && !this.running()) {
          this.files.dropDraft(f.file.type);
        }
      });
    });
  }

  /** The list of problems, which the form and the TOML view have at their end. */
  showProblems(): void {
    if (this.view() !== 'toml') {
      this.view.set('form');
    }
    setTimeout(() => this.scroller()?.nativeElement.querySelector('.tdot-checks')?.scrollIntoView({ block: 'nearest' }));
  }

  focusChanges(): void {
    setTimeout(() => this.changesRegion()?.nativeElement.focus({ preventScroll: true }));
  }

  /** The device the form shows; undefined for a library and without a form. */
  readonly shownDevice = () => this.editor()?.shownDevice();

  /**
   * The measurements of the device the form shows, or the file's only one while there is no form.
   * The gateway's child devices for a library, for several devices without a form, and for a device
   * Cumulocity doesn't know yet.
   */
  async checkData(): Promise<void> {
    const devices: Config[] = this.file().file.kind === 'connector' ? (this.checks().config?.['device'] ?? []) : [];
    const name = this.shownDevice() ?? (devices.length === 1 ? String(devices[0]['name'] ?? '') : '');
    const gateway = String(this.device().id);
    const child = name ? await this.files.childDeviceId(name) : undefined;
    void this.router.navigate(child ? ['/device', child, 'measurements'] : ['/device', gateway, 'child-devices']);
  }

  show(view: View): void {
    this.view.set(view);
    if (view === 'history') {
      // Each time: an install or a sync since the last time has a snapshot of its own.
      const type = this.file().file.type;
      const loaded = (entries: HistoryEntry[]) => this.file().file.type === type && this.history.set(entries);
      void this.files.history(type).then(loaded, () => loaded(this.history() ?? []));
    }
  }

  onText(text: string): void {
    this.text.set(text);
    const f = this.file();
    const draft = this.files.draft(f.file.type);
    // A change of a file the gateway no longer supports, such as after a removal, is a new file's.
    const isNew = draft?.isNew || (f.status.kind === 'new' ? true : undefined);
    const base = isNew && !draft?.isNew ? '' : (draft?.base ?? this.gatewayText() ?? '');
    if (!isNew && text === base) {
      this.files.dropDraft(f.file.type);
      return;
    }
    this.files.saveDraft(f.file.type, {
      text,
      base,
      started: draft?.started ?? new Date().toISOString(),
      kind: f.file.kind,
      protocol: f.file.protocol,
      isNew,
      source: draft?.source,
      uploaded: draft?.uploaded,
    });
  }

  /** Where the content came from after it was replaced: an entry, an uploaded file, or neither. */
  private setOrigin(origin: Pick<Draft, 'source' | 'uploaded'>): void {
    const type = this.file().file.type;
    const draft = this.files.draft(type);
    if (draft) {
      this.files.saveDraft(type, { ...draft, source: origin.source, uploaded: origin.uploaded });
    }
  }

  async discard(): Promise<void> {
    const f = this.file();
    const ok = await this.modal
      .confirm(gettext('Discard changes?'), `${f.file.name}.toml`, Status.WARNING, { ok: gettext('Discard'), cancel: gettext('Cancel') })
      .then(r => r !== false)
      .catch(() => false);
    if (!ok) {
      return;
    }
    // A file the gateway doesn't support is listed for its change only: without it, it leaves the list.
    const wasNew = f.status.kind === 'new';
    const unread = !wasNew && readsOnDiscard(f);
    // The steps of an install that has ended belong to the discarded change. One that waits for the gateway still runs.
    if (this.result() && this.result()?.kind !== 'pending') {
      this.closeSteps();
    }
    this.files.dropDraft(f.file.type);
    this.text.set(this.gatewayText() ?? '');
    if (wasNew) {
      this.removed.emit();
    } else if (unread) {
      // The gateway says whether the file is there; if not, the pane offers Create file and Remove declaration.
      this.read(f.file, () => undefined);
    }
  }

  sync(): void {
    this.read(this.file().file, e => this.alert.addServerFailure(e));
  }

  closeSteps(): void {
    this.files.updateInstall(this.file().file.type, undefined);
  }

  async install(): Promise<void> {
    // Everything the install needs from the pane, taken now: another file may be selected while it runs.
    const f = this.file();
    const type = f.file.type;
    const fileName = `${f.file.name}.toml`;
    const text = this.text();
    const checks = this.checks();
    const versionNotes = this.versionNotes();
    const before = this.before();
    const source = f.draft?.source;
    this.files.updateInstall(type, { started: new Date().toISOString(), steps: [], running: true, result: undefined });
    let result: InstallResult | undefined;
    try {
      // Renamed or removed measurements, against what the gateway has now.
      const changes = f.draft?.isNew ? [] : measurementChanges(f.file, before, text, this.files.catalog());
      // The checks against the other connector files wait for their content.
      const others = f.file.kind === 'connector' ? await this.files.otherConnectorFiles(type) : { files: [], unread: [] };
      const clash = f.file.kind === 'connector' ? serviceNameClash(effectiveServiceName(text), others.files) : undefined;
      const problems = [
        ...(checks.syntax ? [`Line ${checks.syntax.line}: ${checks.syntax.message}`] : []),
        ...checks.fields.map(p => `${p.label}: ${p.message}`),
        ...(clash ? [`Service name used by ${clash}.toml`] : []),
      ];
      const warnings = [
        ...checks.warnings.map(p => `${p.label}: ${p.message}`),
        ...deviceNameClashes(text, others.files).map(c => `Device ${c.device} is also in ${c.file}.toml`),
        ...others.unread.map(name => `Not checked against ${name}.toml`),
        ...versionNotes,
      ];
      const entry = await this.unchangedEntry(source, text);
      const steps = this.files.installSteps(q => this.confirm(fileName, q), () => undefined);
      result = await install(steps, { file: f.file, text, problems, warnings, measurementChanges: changes, entry }, s =>
        this.files.updateInstall(type, { steps: s })
      );
      if (result.kind === 'written') {
        const now = this.files.draft(type);
        if (now && now.text !== text) {
          // Edited while it ran: the newer edit stays, as a change to what was installed.
          this.files.saveDraft(type, { ...now, base: text, isNew: undefined });
        } else {
          this.files.dropDraft(type);
        }
      }
    } catch (e) {
      this.alert.addServerFailure(e);
    } finally {
      this.files.updateInstall(type, result && result.kind !== 'cancelled' ? { running: false, result } : undefined);
    }
  }

  stepIcon(s: Step): string {
    return { done: 'check-circle', skipped: 'check-circle', running: 'circle-o-notch', failed: 'exclamation-circle', pending: 'clock-o', waiting: 'circle-o' }[s.state];
  }

  stepClass(s: Step): string {
    return { done: 'text-success', skipped: 'text-success', running: 'icon-spin text-info', failed: 'text-danger', pending: 'text-warning', waiting: 'text-muted' }[s.state];
  }

  useOwnServiceName(): void {
    const text = setServiceName(this.text(), this.ownServiceName());
    if (text !== undefined) {
      this.onText(text);
    }
  }

  /** Replace with repository entry: the entries of the file's type for this gateway, in a dialog. */
  pickEntry(): void {
    const deviceType = this.device()['type'];
    this.bsModal.show(ReplaceEntryComponent, {
      initialState: {
        scope: { type: this.file().file.type, deviceType: typeof deviceType === 'string' ? deviceType : undefined },
        current: this.text(),
        onReplace: (entry: IManagedObject, text: string) => this.replaceWith(entry, text),
      },
      class: 'modal-lg',
    });
  }

  private replaceWith(entry: IManagedObject, text: string): void {
    this.onText(text);
    this.setOrigin({ source: { entryId: String(entry.id), name: String(entry['name'] ?? '') } });
    this.view.set('changes');
  }

  async onUpload(input: HTMLInputElement): Promise<void> {
    const picked = input.files?.[0];
    const type = this.file().file.type;
    input.value = '';
    const text = await picked?.text();
    if (picked && text !== undefined && this.file().file.type === type) {
      this.onText(text);
      this.setOrigin({ uploaded: picked.name });
      this.view.set('changes');
    }
  }

  async saveToRepository(): Promise<void> {
    const f = this.file();
    try {
      await this.repository.create(
        {
          version: `${f.file.name}.toml (${this.device()['name'] ?? this.device().id})`,
          description: '',
          deviceType: undefined,
          configurationType: f.file.type,
          binary: { file: new File([this.text()], `${f.file.name}.toml`, { type: 'text/plain' }) },
        },
        RepositoryType.CONFIGURATION
      );
      this.alert.success(gettext('Saved to repository.'));
    } catch (e) {
      this.alert.addServerFailure(e);
    }
  }

  download(): void {
    const url = URL.createObjectURL(new Blob([this.text()], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.file().file.name}.toml`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async pickHistory(h: HistoryEntry): Promise<void> {
    this.historyPick.set(h);
    this.historyText.set(undefined);
    this.versionChanges.set(undefined);
    const all = this.history() ?? [];
    const older = all[all.findIndex(e => e.id === h.id) + 1];
    const [text, before] = await Promise.all([this.files.snapshotText(h.id), older ? this.files.snapshotText(older.id) : undefined]);
    if (this.historyPick()?.id === h.id) {
      this.historyText.set(text);
      this.versionChanges.set(versionChanges(text, older ? { text: before } : undefined, this.files.catalog()));
      // On a phone the version is below the dates, often out of view.
      if (matchMedia('(max-width: 767px)').matches) {
        setTimeout(() => this.version()?.nativeElement.scrollIntoView({ block: 'start' }));
      }
    }
  }

  /** The picked version becomes the file's change, after a question when it replaces another one. */
  async loadHistory(): Promise<void> {
    const f = this.file();
    const text = this.historyText();
    if (text === undefined) {
      return;
    }
    if (f.draft && f.draft.text !== text) {
      const ok = await this.modal
        .confirm(gettext('Replace changes?'), `${f.file.name}.toml`, Status.WARNING, { ok: gettext('Replace'), cancel: gettext('Cancel') })
        .then(r => r !== false)
        .catch(() => false);
      if (!ok || this.file().file.type !== f.file.type) {
        return;
      }
    }
    this.onText(text);
    this.setOrigin({});
    this.view.set('changes');
  }

  /** Not on the gateway: give the file content, from Add file's starts. */
  startFile(): void {
    const f = this.file();
    this.bsModal.show(AddFileComponent, {
      initialState: {
        device: this.device(),
        fixed: f.file,
        existing: this.files.files().map(o => o.file.type),
        onCreated: (text: string, source?: { entryId: string; name: string }, _file?: unknown, uploaded?: string) => {
          this.files.saveDraft(f.file.type, { text, base: '', started: new Date().toISOString(), kind: f.file.kind, protocol: f.file.protocol, isNew: true, source, uploaded });
          this.text.set(text);
        },
      },
      class: 'modal-lg',
      ignoreBackdropClick: true,
    });
  }

  /**
   * Not on the gateway: take its entry out of tedge-configuration-plugin.toml, after the user saw
   * it. No file is deleted, as there is none; the file leaves the list.
   */
  async removeDeclaration(): Promise<void> {
    const f = this.file();
    const confirm = (block: string) =>
      new Promise<boolean>(resolve => {
        const ref = this.bsModal.show(ConfirmInstallComponent, {
          initialState: {
            action: 'Remove',
            title: 'Remove the declaration of',
            icon: 'minus-circle',
            blockLabel: 'Removed from tedge-configuration-plugin.toml',
            note: 'No file is deleted.',
            fileName: `${f.file.name}.toml`,
            question: { block, warnings: [], measurementChanges: [] },
            answer: resolve,
          },
          class: 'modal-lg',
          ignoreBackdropClick: true,
        });
        ref.onHidden?.subscribe(() => resolve(false));
      });
    try {
      await this.files.removeDeclaration(f.file, confirm);
    } catch (e) {
      alertFailure(this.alert, e);
    }
  }

  /** The one question of the install of `fileName`. */
  private confirm(fileName: string, question: Confirmation): Promise<boolean> {
    this.asking.set(true);
    return new Promise<boolean>(resolve => {
      const ref = this.bsModal.show(ConfirmInstallComponent, {
        initialState: { fileName, question, answer: resolve },
        class: 'modal-lg',
        ignoreBackdropClick: true,
      });
      ref.onHidden?.subscribe(() => resolve(false));
    }).finally(() => this.asking.set(false));
  }

  /**
   * A file never read: one snapshot request on selection, so the pane has something to show. It
   * is quiet: when it is refused, the file stays Not read and Sync from gateway says why.
   */
  private readIfUnknown(): void {
    const f = this.file();
    if (f.status.kind === 'unknown' && !f.source && !f.draft) {
      this.read(f.file, () => undefined);
    }
  }

  /** Requests a snapshot of `file`; Reading shows until the request exists, then the status does. */
  private read(file: GatewayFile['file'], onError: (e: unknown) => void): void {
    this.requested.set(file.type);
    this.files
      .read(file)
      .catch(onError)
      .finally(() => {
        if (this.requested() === file.type) {
          this.requested.set(undefined);
        }
      });
  }

  /** The draft's repository entry, when the text is still that entry's: it is sent as it is. */
  private async unchangedEntry(source: Draft['source'], text: string): Promise<{ id: string; name: string; url: string } | undefined> {
    if (!source) {
      return undefined;
    }
    try {
      const { data } = await this.inventory.detail(source.entryId);
      return data['url'] && (await this.ops.entryText(data)) === text ? { id: String(data.id), name: String(data['name'] ?? ''), url: String(data['url']) } : undefined;
    } catch {
      return undefined;
    }
  }

  /** Names the repository entry whose binary the gateway's last send used. */
  private async findSentEntry(): Promise<void> {
    const f = this.file();
    if (f.source?.kind !== 'sent') {
      return;
    }
    const id = /\/inventory\/binaries\/(\d+)/.exec(f.source.url)?.[1];
    if (!id) {
      return;
    }
    try {
      const { data } = await this.inventory.list({
        query: `$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq '${f.file.type}' and url eq '*binaries/${id}')`,
        pageSize: 1,
      });
      const entry = data[0];
      if (entry && this.file().file.type === f.file.type) {
        this.sentEntry.set(String(entry['name'] ?? ''));
      }
    } catch {
      // No source line.
    }
  }
}

/** The URL of the file Cumulocity sent last, when the pane shows it. */
function sentUrlOf(f: GatewayFile): string | undefined {
  return f.source?.kind === 'sent' ? f.source.url : undefined;
}
