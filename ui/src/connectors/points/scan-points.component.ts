import { Component, Injector, afterNextRender, inject, input, signal, viewChild } from '@angular/core';
import type { IManagedObject } from '@c8y/client';
import { CoreModule } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import { FillDrawerDirective } from '../drawers/drawer-parts';
import { NamespaceTreeComponent } from './namespace-tree.component';
import { ScanChoiceComponent } from './scan-choice.component';
import { ScanPreviewComponent } from './scan-preview.component';
import { ScanRowsComponent } from './scan-rows.component';
import { ScanPointsState } from './scan-points.state';

export { SCAN_POINTS_PROVIDERS, ScanPointsState } from './scan-points.state';

/**
 * The part of Browse server and Add device where nodes become points: the choice of the namespace
 * file, the tree and the new points, side by side, or the points below on a narrow screen. The
 * points are rows to name, or Preview of what Add creates. Its state is the host's `ScanPointsState`.
 */
@Component({
  selector: 'tdot-scan-points',
  imports: [CoreModule, FillDrawerDirective, NamespaceTreeComponent, ScanChoiceComponent, ScanPreviewComponent, ScanRowsComponent],
  host: { class: 'd-block' },
  template: `
    <tdot-scan-choice [gateway]="gateway()" [device]="device()" [installed]="installed()" [ofLibrary]="ofLibrary()" [openLabel]="openLabel()">
      <ng-content />
    </tdot-scan-choice>
    @if (state.index(); as ix) {
      <div class="row">
        <div class="col-xs-12 col-md-5 col-lg-4 m-b-16">
          <tdot-namespace-tree [index]="ix" mode="check" [selection]="state.selection()" [read]="state.read()" tdotFillDrawer (selectionChange)="state.select($event)" />
        </div>
        <div class="col-xs-12 col-md-7 col-lg-8">
          @if (state.points().length) {
            <div class="btn-group m-b-8" role="tablist" [attr.aria-label]="'New points' | translate">
              <button type="button" role="tab" class="btn btn-default btn-sm" [class.active]="view() === 'points'" [attr.aria-selected]="view() === 'points'" (click)="view.set('points')">
                {{ 'Points' | translate }} <span class="badge m-l-4" role="status">{{ state.points().length }}</span>
              </button>
              <button type="button" role="tab" class="btn btn-default btn-sm" [class.active]="view() === 'preview'" [attr.aria-selected]="view() === 'preview'" (click)="view.set('preview')">
                {{ 'Preview' | translate }}
              </button>
            </div>
            @if (view() === 'points') {
              <tdot-scan-rows (remove)="remove($event)" />
            } @else {
              <tdot-scan-preview [preview]="state.preview()" [limited]="state.points().length > 5000" />
            }
          } @else {
            <p class="text-muted p-8">{{ empty | translate }}</p>
          }
        </div>
      </div>
    } @else if (state.fileId() && !state.fileError()) {
      <c8y-loading />
    }
  `,
})
export class ScanPointsComponent {
  readonly state = inject(ScanPointsState);
  private readonly injector = inject(Injector);
  private readonly tree = viewChild(NamespaceTreeComponent);

  /** On a gateway's tab: the gateway, which can scan. */
  readonly gateway = input<IManagedObject>();
  readonly device = input<string>();
  readonly installed = input(true);
  readonly ofLibrary = input(false);
  readonly openLabel = input<string>(gettext('Browse server'));

  readonly empty = gettext('Tick the nodes to read.');
  /** The new points to name, or what Add creates. */
  readonly view = signal<'points' | 'preview'>('points');

  /** Removes a new point; with the last one gone, the focus goes back to the tree, as the table goes too. */
  remove(key: string): void {
    this.state.remove(key);
    if (!this.state.points().length) {
      afterNextRender(() => this.tree()?.focus(), { injector: this.injector });
    }
  }
}
