import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { IManagedObject, InventoryService } from '@c8y/client';
import { AlertService, CoreModule } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';
import { BsModalRef } from 'ngx-bootstrap/modal';

import { Latest, stillListed } from '../shared/choices';
import { errorText } from '../shared/errors';
import { type ExistingScan, type ScanScope, canScan, currentScan, needsPause, scanDevices, scopeProblem } from '../shared/namespace-scan';
import { NamespaceService } from '../shared/namespace.service';
import { scanGatewaysQuery } from '../shared/queries';

type State = 'pick' | 'running' | 'done' | 'error';

const NODE_CLASSES = ['Variable', 'Method', 'Object'];

/**
 * Asks a gateway to scan the address space of one of its OPC UA devices with
 * c8y_ScanAddressSpace, waits for the operation and reports the new namespace file. Opened from
 * the OT connectors page (pick a gateway) or from a gateway's tab (`gateway` set).
 */
@Component({
  selector: 'tdot-scan-dialog',
  imports: [CoreModule],
  template: `
    <div class="modal-header dialog-header">
      <i c8yIcon="search"></i>
      <h4>{{ 'Scan address space' | translate }}</h4>
    </div>
    <div class="modal-body">
      @switch (state()) {
        @case ('pick') {
          @if (!gateway) {
            <c8y-form-group>
              <label for="tdot-scan-gw">{{ 'Gateway' | translate }}</label>
              <input id="tdot-scan-gw" class="form-control" [(ngModel)]="term" (ngModelChange)="search($event)"
                [placeholder]="'Search gateways that can scan, by name' | translate" />
            </c8y-form-group>
            <div class="list-group">
              @if (searching()) {
                <c8y-loading></c8y-loading>
              } @else {
                @for (g of gateways(); track g.id) {
                  <button type="button" class="list-group-item" [class.active]="picked()?.id === g.id" (click)="pick(g)">{{ g['name'] }}</button>
                } @empty {
                  @if (searched() !== undefined) {
                    <p class="text-muted">
                      {{ (searched() ? 'No gateway found.' : 'No gateway announces c8y_ScanAddressSpace. It needs tedge-dot with the scan operation and opcua-scan.') | translate }}
                    </p>
                  }
                }
              }
            </div>
          }
          @if (picked()) {
            <c8y-form-group>
              <label for="tdot-scan-device">{{ 'OPC UA device' | translate }}</label>
              <select id="tdot-scan-device" class="form-control" [ngModel]="device()" (ngModelChange)="device.set($event)">
                @if (!device()) {
                  <option value="" disabled>{{ (devicesLoading() ? 'Loading' : 'Choose a device') | translate }}</option>
                }
                @for (d of devices(); track d.id) {
                  <option [value]="d['name']">{{ d['name'] }}</option>
                }
              </select>
              <c8y-messages [helpMessage]="'The scan connects with this device\\'s settings from its connector file on the gateway. A successful scan replaces the device\\'s current namespace file.' | translate"></c8y-messages>
            </c8y-form-group>
            @if (devicesError(); as e) {
              <div class="alert alert-danger" role="alert">{{ e }}</div>
            }
            @if (existing(); as e) {
              <div class="alert alert-info d-flex a-i-center gap-16" role="status">
                <span class="flex-grow">
                  {{ device() }} {{ 'already has a namespace file from this gateway' | translate }}:
                  {{ 'scanned' | translate }} {{ (e.meta?.scannedAt ?? e.lastUpdated) | c8yDate }}@if (e.meta?.nodes !== undefined) {, {{ e.meta?.nodes }} {{ 'nodes' | translate }}}@if (e.meta?.points !== undefined) {, {{ e.meta?.points }} {{ 'points' | translate }}}.
                  {{ 'Scanning again replaces it once the new scan succeeds; a failed scan keeps it.' | translate }}
                </span>
                @if (onOpen) {
                  <button type="button" class="btn btn-default btn-sm" (click)="openExisting(e.id)">{{ 'Open it instead' | translate }}</button>
                }
              </div>
            }
            <div class="row">
              <div class="col-sm-6">
                <c8y-form-group>
                  <label for="tdot-scan-root">{{ 'Start at node' | translate }}</label>
                  <input id="tdot-scan-root" class="form-control" placeholder="i=85" [(ngModel)]="scope.root" (ngModelChange)="problem.set(undefined)" />
                  <c8y-messages [helpMessage]="'Empty: Objects' | translate"></c8y-messages>
                </c8y-form-group>
              </div>
              <div class="col-sm-3">
                <c8y-form-group>
                  <label for="tdot-scan-depth">{{ 'Depth' | translate }}</label>
                  <input id="tdot-scan-depth" class="form-control" [placeholder]="'unlimited' | translate" [(ngModel)]="scope.depth" (ngModelChange)="problem.set(undefined)" />
                </c8y-form-group>
              </div>
              <div class="col-sm-3">
                <c8y-form-group>
                  <label for="tdot-scan-max">{{ 'Children per node' | translate }}</label>
                  <input id="tdot-scan-max" class="form-control" [placeholder]="'no limit' | translate" [(ngModel)]="scope.maxChildren" (ngModelChange)="problem.set(undefined)" />
                </c8y-form-group>
              </div>
            </div>
            <div class="row">
              <div class="col-sm-6">
                <c8y-form-group>
                  <label for="tdot-scan-include">{{ 'Include' | translate }}</label>
                  <textarea id="tdot-scan-include" class="form-control" rows="3" placeholder="Objects/Factory/**" [(ngModel)]="scope.include" (ngModelChange)="problem.set(undefined)"></textarea>
                  <c8y-messages [helpMessage]="'One browse-path pattern per line; * within a name, ** across levels.' | translate"></c8y-messages>
                </c8y-form-group>
              </div>
              <div class="col-sm-6">
                <c8y-form-group>
                  <label for="tdot-scan-exclude">{{ 'Exclude' | translate }}</label>
                  <textarea id="tdot-scan-exclude" class="form-control" rows="3" placeholder="**/Diagnostics/**" [(ngModel)]="scope.exclude" (ngModelChange)="problem.set(undefined)"></textarea>
                </c8y-form-group>
              </div>
            </div>
            <c8y-form-group>
              <label>{{ 'Node classes' | translate }}</label>
              <div>
                @for (c of nodeClasses; track c) {
                  <label class="c8y-checkbox checkbox-inline">
                    <input type="checkbox" [checked]="types().includes(c)" (change)="toggleType(c)" />
                    <span></span>
                    <span>{{ c }}</span>
                  </label>
                }
              </div>
              <c8y-messages [helpMessage]="'The objects above them are always kept.' | translate"></c8y-messages>
            </c8y-form-group>
            <c8y-form-group>
              <label class="c8y-switch">
                <input type="checkbox" [(ngModel)]="scope.pauseConnector" />
                <span></span>
                <span>{{ 'Pause the connector during the scan' | translate }}</span>
              </label>
              <c8y-messages
                [helpMessage]="'For servers that allow only a few sessions, such as small PLCs: this device\\'s connector stops while the scan runs and starts again right after it, so its values have a gap. Other connectors keep running.' | translate"
              ></c8y-messages>
            </c8y-form-group>
            @if (problem(); as p) {
              <div class="alert alert-warning" role="alert">{{ p }}</div>
            }
          }
        }
        @case ('running') {
          <p><i c8yIcon="spinner" class="icon-spin"></i> {{ 'Scanning' | translate }} {{ device() }} ({{ status() }})…</p>
          <p class="text-muted">{{ 'Large address spaces take minutes. You can close this dialog; the scan goes on and its file appears in the list.' | translate }}</p>
        }
        @case ('done') {
          <div class="alert alert-success" role="status">{{ 'The namespace file is ready.' | translate }}</div>
        }
        @case ('error') {
          <div class="alert alert-danger" role="alert">{{ error() }}</div>
          @if (pauseHelps()) {
            <p>
              {{ 'The server has no session left for the scan while the connector is connected. Scanning with the connector paused frees its session; this device\\'s values have a gap while the scan runs.' | translate }}
            </p>
          }
        }
      }
    </div>
    <div class="modal-footer">
      @if (state() === 'pick') {
        <button type="button" class="btn btn-default" (click)="close()">{{ 'Cancel' | translate }}</button>
        <button type="button" class="btn btn-primary" [disabled]="!canStart()" (click)="start()">{{ (existing() ? 'Scan again' : 'Scan') | translate }}</button>
      } @else if (state() === 'done') {
        <button type="button" [class]="onOpen ? 'btn btn-default' : 'btn btn-primary'" (click)="close()">{{ 'Close' | translate }}</button>
        @if (onOpen) {
          <button type="button" class="btn btn-primary" (click)="open()">{{ openLabel | translate }}</button>
        }
      } @else if (state() === 'error' && pauseHelps()) {
        <button type="button" class="btn btn-default" (click)="close()">{{ 'Close' | translate }}</button>
        <button type="button" class="btn btn-primary" (click)="scanPaused()">{{ 'Scan with the connector paused' | translate }}</button>
      } @else {
        <button type="button" class="btn btn-default" (click)="close()">{{ 'Close' | translate }}</button>
      }
    </div>
  `,
})
export class ScanDialogComponent implements OnInit {
  private readonly inventory = inject(InventoryService);
  private readonly namespaces = inject(NamespaceService);
  private readonly modalRef = inject(BsModalRef);
  private readonly alert = inject(AlertService);
  private readonly destroyRef = inject(DestroyRef);

  /** Set by the opener: the gateway to scan on; else the dialog asks. */
  gateway?: IManagedObject;
  /** Set by the opener: the device to preselect when the gateway has it. */
  preferredDevice?: string;
  /** Nothing is selected when the gateway doesn't have `preferredDevice`, or none is named: the user chooses. */
  chooseDevice = false;
  /**
   * Set by the opener: called with the new namespace file's id, and whether the user still watches
   * the dialog. One who closed it has gone on: the file is then only listed, not opened.
   */
  onScanned?: (id: string, watching: boolean) => void;
  /** Set by the opener: leads on with a namespace file, after a scan or in place of one. */
  onOpen?: (id: string) => void;
  /** Set by the opener: what the button after a scan says, where it leads. */
  openLabel: string = gettext('Browse server');

  term = '';
  scope: ScanScope = {};
  readonly nodeClasses = NODE_CLASSES;
  readonly types = signal<string[]>(['Variable', 'Method']);
  readonly gateways = signal<IManagedObject[]>([]);
  readonly searching = signal(false);
  /** The term of the last search that finished; undefined before one did, and after a failed one. */
  readonly searched = signal<string | undefined>(undefined);
  private readonly searches = new Latest();
  private readonly picks = new Latest();
  readonly picked = signal<IManagedObject | undefined>(undefined);
  readonly devices = signal<IManagedObject[]>([]);
  readonly devicesLoading = signal(false);
  /** Why the picked gateway's devices can't be listed. */
  readonly devicesError = signal<string | undefined>(undefined);
  readonly device = signal('');
  readonly state = signal<State>('pick');
  readonly status = signal('PENDING');
  readonly error = signal('');
  readonly resultId = signal<string | undefined>(undefined);
  readonly problem = signal<string | undefined>(undefined);
  /** Whether the failed scan would likely work with the connector paused. */
  readonly pauseHelps = signal(false);
  /** While a search runs, the list with the picked gateway doesn't show. */
  readonly canStart = computed(() => !!this.picked() && !!this.device() && !this.searching());
  /** The picked gateway's namespace files, to tell when the device already has one. */
  readonly stored = signal<ExistingScan[]>([]);
  /** The namespace file a scan of the selected device would replace. */
  readonly existing = computed(() => {
    const gateway = this.picked();
    return gateway ? currentScan(this.stored(), String(gateway.id), this.device()) : undefined;
  });

  ngOnInit(): void {
    if (this.gateway) {
      void this.pick(this.gateway);
    } else {
      void this.search('');
    }
  }

  async search(term: string): Promise<void> {
    const latest = this.searches.next();
    this.searching.set(true);
    try {
      const { data } = await this.inventory.list({ query: scanGatewaysQuery(term), pageSize: 20, withParents: false });
      // A slower answer to an earlier term doesn't replace a later one's.
      if (latest()) {
        this.show(data.filter(canScan));
        this.searched.set(term.trim());
      }
    } catch (e) {
      if (latest()) {
        this.show([]);
        this.searched.set(undefined);
        this.alert.addServerFailure(e);
      }
    } finally {
      if (latest()) {
        this.searching.set(false);
      }
    }
  }

  /** Lists gateways; one that was picked and isn't among them is picked no more. */
  private show(gateways: IManagedObject[]): void {
    this.gateways.set(gateways);
    if (this.picked() && !stillListed(this.picked(), gateways)) {
      this.picks.next();
      this.picked.set(undefined);
      this.clearDevices();
    }
  }

  private clearDevices(): void {
    this.stored.set([]);
    this.devices.set([]);
    this.device.set('');
    this.devicesError.set(undefined);
    this.devicesLoading.set(false);
  }

  async pick(gateway: IManagedObject): Promise<void> {
    const latest = this.picks.next();
    this.picked.set(gateway);
    this.clearDevices();
    this.devicesLoading.set(true);
    void this.namespaces
      .list(String(gateway.id))
      .then(entries => {
        if (latest()) {
          this.stored.set(entries.map(e => ({ id: String(e.mo.id), lastUpdated: e.mo['lastUpdated'], meta: e.meta })));
        }
      })
      .catch(() => undefined);
    try {
      const { data } = await this.inventory.childDevicesList(gateway.id, { pageSize: 2000 });
      if (!latest()) {
        return;
      }
      const devices = scanDevices(data as (IManagedObject & { name?: string })[]);
      this.devices.set(devices);
      const preferred = devices.find(d => d['name'] === this.preferredDevice);
      this.device.set((preferred ?? (this.chooseDevice ? undefined : devices[0]))?.['name'] ?? '');
    } catch (e) {
      if (latest()) {
        this.devicesError.set(errorText(e));
      }
    } finally {
      if (latest()) {
        this.devicesLoading.set(false);
      }
    }
  }

  toggleType(c: string): void {
    this.types.update(t => (t.includes(c) ? t.filter(x => x !== c) : [...t, c]));
    this.problem.set(undefined);
  }

  async start(): Promise<void> {
    const scope = { ...this.scope, types: this.types() };
    const problem = scopeProblem(scope);
    this.problem.set(problem);
    if (problem || !this.picked()) {
      return;
    }
    this.status.set('PENDING');
    this.state.set('running');
    try {
      const id = await this.namespaces.scan(this.picked()!, this.device(), scope, s => this.status.set(s));
      this.resultId.set(id);
      this.state.set('done');
      this.onScanned?.(id, !this.destroyRef.destroyed);
    } catch (e) {
      const message = errorText(e);
      this.error.set(message);
      this.pauseHelps.set(needsPause(message, scope));
      this.state.set('error');
    }
  }

  /** Scan again with the same scope, the connector paused. */
  scanPaused(): void {
    this.scope = { ...this.scope, pauseConnector: true };
    this.pauseHelps.set(false);
    void this.start();
  }

  openExisting(id: string): void {
    this.modalRef.hide();
    this.onOpen?.(id);
  }

  open(): void {
    const id = this.resultId();
    this.modalRef.hide();
    if (id) {
      this.onOpen?.(id);
    }
  }

  close(): void {
    this.modalRef.hide();
  }
}
