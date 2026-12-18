import { Component, Injectable, OnInit, computed, effect, inject, input, signal, untracked } from '@angular/core';
import type { IManagedObject } from '@c8y/client';
import { CoreModule } from '@c8y/ngx-components';

import type { Config } from '../../generated/config-builder';
import type { NamespaceIndex } from '../../shared/namespace-file';
import { serverTypeOf } from '../../shared/namespace-match';
import { currentKey } from '../../shared/namespace-pick';
import { keptIn, nodeOfKey, proposedPoint } from '../../shared/namespace-points';
import { FillDrawerDirective } from '../drawers/drawer-parts';
import { NamespaceTreeComponent } from './namespace-tree.component';
import { ScanChoiceComponent, ScanChoiceState } from './scan-choice.component';

/** A picked node or field: its proposed point, and the data type the server reports for the node. */
export interface PickedNode {
  point: Config;
  serverType?: string;
  /** What a namespace file proposes for the node the point has now, when one read here holds it. */
  former?: Config;
  /** The scan's namespace table, which the point's ids are numbered in. */
  namespaces?: string[];
}

/** Browse's choice of the namespace file, with the pick: another file drops it, a new scan of the server keeps it. */
@Injectable()
export class BrowseChoiceState extends ScanChoiceState {
  /** The key of the picked point. */
  readonly picked = signal<string | undefined>(undefined);

  protected override opened(index: NamespaceIndex | undefined, before: NamespaceIndex | undefined): void {
    // The pick goes with the point at the same address in the new scan.
    const picked = this.picked();
    if (picked) {
      this.picked.set(index && before ? keptIn(before, index, [picked]).get(picked) : undefined);
    }
  }
}

/**
 * Browse in a point's drawer: picks the point's node in a namespace file of the device's server,
 * with the choice of the file that Browse server and Add device have (design.md of
 * browse-server-drawer, D3). It offers only what fits the point's access, and marks what the
 * point has now. The drawer reads the choice from `node` when its Use node is chosen.
 */
@Component({
  selector: 'tdot-node-browser',
  imports: [CoreModule, FillDrawerDirective, NamespaceTreeComponent, ScanChoiceComponent],
  providers: [BrowseChoiceState, { provide: ScanChoiceState, useExisting: BrowseChoiceState }],
  host: { class: 'd-block' },
  template: `
    <tdot-scan-choice [gateway]="gateway()" [device]="device()" [installed]="installed()" [ofLibrary]="ofLibrary()" />
    @if (state.index(); as ix) {
      <tdot-namespace-tree [index]="ix" mode="pick" [method]="method()" [picked]="state.picked()" [current]="current()" tdotFillDrawer (pick)="state.picked.set($event)" />
    } @else if (state.fileId() && !state.fileError()) {
      <c8y-loading />
    }
  `,
})
export class NodeBrowserComponent implements OnInit {
  readonly state = inject(BrowseChoiceState);

  readonly protocol = input('opcua');
  /** The servers whose namespace files come first, in this order. */
  readonly endpoints = input<readonly string[]>([]);
  readonly ofLibrary = input(false);
  /** The device to scan for the point: its own, or the only one that uses its library. */
  readonly device = input<string>();
  /** Whether the gateway's file has `device`, which a scan needs. */
  readonly installed = input(true);
  /** The point as the device gets it, and the namespace table its address is numbered in. */
  readonly point = input<Config>();
  readonly pointNamespaces = input<readonly string[]>();
  /** The point is a method by its access in force. */
  readonly method = input(false);
  /** On a gateway's tab: the gateway, whose scans these servers are in and which can scan its devices. */
  readonly gateway = input<IManagedObject>();

  /** What the file that holds the point's node proposes for it; kept when another file opens. */
  private readonly former = signal<Config | undefined>(undefined);
  readonly current = computed(() => {
    const index = this.state.index();
    return index && currentKey(index, this.point(), this.pointNamespaces());
  });
  /** The picked node or field, or undefined while none is. */
  readonly node = computed<PickedNode | undefined>(() => {
    const index = this.state.index();
    const key = this.state.picked();
    const point = index && key ? proposedPoint(index, key) : undefined;
    return point && index && key
      ? { point, serverType: serverTypeOf(index.byId.get(nodeOfKey(key)), point), former: this.former(), namespaces: index.file.namespaces }
      : undefined;
  });

  constructor() {
    effect(() => {
      const current = this.current();
      const index = this.state.index();
      if (current && index) {
        untracked(() => this.former.set(proposedPoint(index, current)));
      }
    });
  }

  ngOnInit(): void {
    const gateway = this.gateway()?.id;
    this.state.configure(this.protocol(), this.endpoints(), gateway === undefined ? undefined : String(gateway));
  }
}
