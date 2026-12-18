import { Component, DestroyRef, ElementRef, OnInit, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { IManagedObject } from '@c8y/client';
import { AlertService, CoreModule } from '@c8y/ngx-components';
import { SharedRepositoryModule } from '@c8y/ngx-components/repository/shared';
import { BsModalService } from 'ngx-bootstrap/modal';

import { EditorDrawersService } from '../connectors/drawers/editor-drawer';
import { ConnectorOperationsService } from '../shared/connector-operations.service';
import type { GatewayFile } from '../shared/gateway-files';
import type { ManagedFile } from '../shared/naming';
import { AddFileComponent, type EntrySource } from './add-file.component';
import { FilePaneComponent } from './file-pane.component';
import { GatewayFilesService } from './gateway-files.service';
import { listLabel } from './labels';

/** Marks the navigations by which the tab puts the open file into the address. */
const OWN_ADDRESS = 'tdot-own-address';

/**
 * The OT connectors tab of a thin-edge.io gateway: the connector files and point libraries the
 * gateway manages, each with its status, and the selected one in an editor pane beside the list,
 * the way Device Management's Configuration tab shows a device's files. Changes stay drafts until
 * Install puts them on the gateway; Add file starts a new one.
 */
@Component({
  selector: 'tdot-device-tab',
  imports: [CoreModule, SharedRepositoryModule, FilePaneComponent],
  providers: [ConnectorOperationsService, GatewayFilesService],
  template: `
    <c8y-action-bar-item [placement]="'right'">
      <button class="btn btn-link" type="button" (click)="add()">
        <i c8yIcon="plus-circle"></i>
        {{ 'Add file' | translate }}
      </button>
    </c8y-action-bar-item>
    <c8y-action-bar-item [placement]="'right'">
      <button class="btn btn-link" type="button" (click)="reload()">
        <i c8yIcon="refresh" [class.icon-spin]="reloading()"></i>
        {{ 'Reload' | translate }}
      </button>
    </c8y-action-bar-item>

    <div class="card m-b-16 tdot-files">
      <div class="card--grid tdot-files-grid m-b-0 fit-h">
        <div class="card--grid__inner-scroll bg-level-1">
          <div class="p-l-16 p-r-16 p-t-8">
            <h5 class="legend form-block"><span>{{ 'Files' | translate }} {{ files.files().length }}</span></h5>
          </div>
          @if (!files.loaded()) {
            <c8y-loading></c8y-loading>
          } @else if (!files.files().length) {
            <c8y-ui-empty-state [icon]="'plug'" [title]="'No connector files' | translate" [horizontal]="true">
              <button class="btn btn-default btn-sm m-t-8" type="button" (click)="add()">{{ 'Add file' | translate }}</button>
            </c8y-ui-empty-state>
          }
          @for (group of groups(); track group.label) {
            @if (group.files.length) {
              <p class="text-label-small text-muted p-l-16 p-t-8 m-b-4">{{ group.label | translate }}</p>
              <c8y-list-group>
                @for (f of group.files; track f.file.type) {
                  <!-- A button to the keyboard: Tab reaches it, Enter or Space opens the file. -->
                  <c8y-li
                    [active]="f.file.type === selected()"
                    class="pointer tdot-file"
                    role="button"
                    tabindex="0"
                    [attr.aria-current]="f.file.type === selected() ? 'true' : null"
                    (click)="open(f.file.type)"
                    (keydown.enter)="open(f.file.type)"
                    (keydown.space)="$event.preventDefault(); open(f.file.type)"
                  >
                    <c8y-li-icon [icon]="group.icon" [status]="f.status.kind === 'failed' || f.status.kind === 'missing' ? 'status warning' : undefined"></c8y-li-icon>
                    <c8y-li-body>
                      <div class="text-truncate" [class.text-bold]="f.changes.length > 0" [title]="f.file.name + '.toml'">{{ f.file.name }}.toml</div>
                      <div class="small text-muted text-truncate" [title]="(protocolOf(f) ? protocolOf(f) + ' · ' : '') + listStatus(f)">
                        @if (protocolOf(f); as p) {
                          {{ p }} ·
                        }
                        {{ listStatus(f) }}
                      </div>
                    </c8y-li-body>
                  </c8y-li>
                }
              </c8y-list-group>
            }
          }
        </div>
        <div class="card--grid__inner-scroll d-flex d-col bg-component min-height-0 tdot-pane-col" #pane>
          @if (selectedFile(); as f) {
            <tdot-file-pane
              class="flex-grow min-height-0"
              [file]="f"
              (removed)="selected.set(undefined)"
            />
          } @else if (files.loaded() && files.files().length) {
            <c8y-ui-empty-state [icon]="'file-text'" [title]="'No file selected' | translate" [horizontal]="true"></c8y-ui-empty-state>
          }
        </div>
      </div>
    </div>
  `,
  styles: [
    `
      .tdot-file:focus-visible {
        outline: 2px solid var(--c8y-form-control-border-color-focus);
        outline-offset: -2px;
      }
      .tdot-pane-col {
        overflow: hidden;
      }
      /* From md up, the list and the editor are side by side in a card as high as the screen,
         each scrolling inside. Codex's 4/8 split, but the file list stops at 270px, so the room
         goes to the editor. */
      @media (min-width: 992px) {
        .tdot-files {
          height: max(560px, calc(100vh - 200px));
        }
        .tdot-files-grid {
          grid-template-columns: minmax(0, min(33.333%, 270px)) minmax(0, 1fr);
        }
      }
      /* Below md the list sits above the editor, and the page scrolls instead of the card. The
         one column is as wide as the card, not as its widest content, now that nothing clips. */
      @media (max-width: 991px) {
        .tdot-files-grid {
          grid-template-columns: minmax(0, 1fr);
        }
        .tdot-files .card--grid__inner-scroll,
        .tdot-pane-col {
          overflow: visible;
          height: auto;
        }
        /* An opened file stops below the shell's header and action bar. */
        .tdot-pane-col {
          scroll-margin-top: 120px;
        }
        /* Codex sticks card headers, such as the open point's, to the top of the scrolling
           column: with the page scrolling, that is below the shell's header. */
        .tdot-files .card--grid__inner-scroll ::ng-deep .card-header {
          top: var(--c8y-navbar-height, 48px);
        }
      }
    `,
  ],
})
export class DeviceTabComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly bsModal = inject(BsModalService);
  private readonly alert = inject(AlertService);
  private readonly drawers = inject(EditorDrawersService);
  private readonly destroyRef = inject(DestroyRef);
  readonly files = inject(GatewayFilesService);

  readonly device = this.files.device;
  readonly selected = signal<string | undefined>(undefined);
  readonly reloading = signal(false);
  private readonly pane = viewChild<ElementRef<HTMLElement>>('pane');
  private readonly filePane = viewChild(FilePaneComponent);

  readonly groups = computed(() => [
    { label: 'Connector files', icon: 'plug', files: this.files.files().filter(f => f.file.kind === 'connector') },
    { label: 'Point libraries', icon: 'list', files: this.files.files().filter(f => f.file.kind === 'library') },
  ]);
  readonly selectedFile = computed(() => this.files.files().find(f => f.file.type === this.selected()));

  constructor() {
    // The first file is selected until the user picks one; a file that went away hands over.
    effect(() => {
      const files = this.files.files();
      const selected = untracked(() => this.selected());
      if (files.length && (!selected || !files.some(f => f.file.type === selected)) && this.files.loaded()) {
        untracked(() => this.selected.set(files[0].file.type));
      }
    });
    // The address names the open file, so that a reload opens it again; no history entry per file.
    effect(() => {
      this.selected();
      untracked(() => this.writeAddress());
    });
    // Another file in the address, such as from a link, opens. What the tab wrote itself is open already,
    // or was: the user can have picked the next file by now.
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe(params => {
      if (this.router.currentNavigation()?.extras.info === OWN_ADDRESS) {
        return;
      }
      const file = params.get('file');
      if (file && (!this.files.loaded() || this.files.files().some(f => f.file.type === file))) {
        this.selected.set(file);
      } else {
        // No file, or one the gateway doesn't have: the open one stays, once this navigation is through.
        setTimeout(() => this.writeAddress());
      }
    });
    // A drawer edits a copy of its file, so it goes with the file.
    let shown: string | undefined;
    effect(() => {
      const file = this.selected();
      if (shown !== undefined && file !== shown) {
        untracked(() => this.drawers.closeAll());
      }
      shown = file;
    });
  }

  private writeAddress(): void {
    const file = this.selected();
    if (file && file !== this.route.snapshot.queryParamMap.get('file') && !this.destroyRef.destroyed) {
      void this.router.navigate([], { relativeTo: this.route, queryParams: { file }, queryParamsHandling: 'merge', replaceUrl: true, info: OWN_ADDRESS });
    }
  }

  ngOnInit(): void {
    const device: IManagedObject = this.route.snapshot.parent?.data['contextData'];
    const type = this.route.snapshot.queryParamMap.get('file') ?? undefined;
    if (type) {
      this.selected.set(type);
    }
    this.files.start(device);
  }

  /** Opens a file. Where the pane is below the list, the page goes there: else nothing seems to happen. */
  open(type: string): void {
    this.selected.set(type);
    if (matchMedia('(max-width: 991px)').matches) {
      setTimeout(() => this.pane()?.nativeElement.scrollIntoView({ block: 'start' }));
    }
  }

  async reload(): Promise<void> {
    this.reloading.set(true);
    try {
      await this.files.reload();
    } catch (e) {
      this.alert.addServerFailure(e);
    } finally {
      this.reloading.set(false);
    }
  }

  add(): void {
    this.bsModal.show(AddFileComponent, {
      initialState: {
        device: this.device(),
        existing: this.files.files().map(f => f.file.type),
        onCreated: (text: string, source?: EntrySource, file?: ManagedFile, uploaded?: string) => {
          if (!file) return;
          this.files.saveDraft(file.type, { text, base: '', started: new Date().toISOString(), kind: file.kind, protocol: file.protocol, isNew: true, source, uploaded });
          this.open(file.type);
        },
        onDeclared: (file: ManagedFile, operationId: string) => {
          this.open(file.type);
          void this.reload().then(() => this.files.followRead(operationId));
        },
      },
      class: 'modal-lg',
      ignoreBackdropClick: true,
    });
  }

  protocolOf(f: GatewayFile): string | undefined {
    return this.files.protocolOfFile(f);
  }

  listStatus(f: GatewayFile): string {
    return listLabel(f.status, f.changes.length, this.files.installing() === f.file.type);
  }

}
