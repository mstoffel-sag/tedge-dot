import { Component, inject } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';
import { BsModalRef } from 'ngx-bootstrap/modal';

import type { Confirmation } from '../shared/install-flow';

/**
 * The one question an install asks: the `[[files]]` entries it declares, the measurements it
 * renames or removes, and warnings that need a look. Remove declaration asks it, too, for the
 * entry it takes out.
 */
@Component({
  selector: 'tdot-confirm-install',
  imports: [CoreModule],
  template: `
    <div class="modal-header dialog-header">
      <i [c8yIcon]="icon"></i>
      <h4 class="modal-title">{{ (title || action) | translate }} {{ fileName }}?</h4>
    </div>
    <div class="modal-inner-scroll">
      <div class="modal-body">
        @if (question.block) {
          <p class="m-b-8">{{ blockLabel | translate }}</p>
          <pre class="m-b-16">{{ question.block }}</pre>
        }
        @if (note) {
          <p class="m-b-0">{{ note | translate }}</p>
        }
        @if (question.measurementChanges.length) {
          <p class="text-label-small m-b-4">{{ 'Measurements' | translate }}</p>
          <ul class="list-unstyled m-b-16">
            @for (c of question.measurementChanges; track c.device + c.from) {
              <li>
                <i [c8yIcon]="c.to ? 'pencil' : 'minus-circle'" class="text-warning"></i>
                {{ c.device }}: <code>{{ c.from }}</code>
                @if (c.to) {
                  → <code>{{ c.to }}</code>
                } @else {
                  {{ 'removed' | translate }}
                }
              </li>
            }
          </ul>
        }
        @if (question.warnings.length) {
          <p class="text-label-small m-b-4">{{ 'Warnings' | translate }}</p>
          <ul class="list-unstyled m-b-0">
            @for (w of question.warnings; track w) {
              <li><i c8yIcon="exclamation-triangle" class="text-warning"></i> {{ w }}</li>
            }
          </ul>
        }
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-default" type="button" (click)="close(false)">{{ 'Cancel' | translate }}</button>
      <button class="btn btn-primary" type="button" (click)="close(true)">{{ action | translate }}</button>
    </div>
  `,
})
export class ConfirmInstallComponent {
  private readonly ref = inject(BsModalRef);

  /** The verb of the title and the button: Install, or Declare for a file already on the gateway. */
  action = 'Install';
  /** The title's words before the file name, when they aren't the action's. */
  title = '';
  icon = 'upload';
  /** What happens to the `[[files]]` entries shown. */
  blockLabel = 'Added to tedge-configuration-plugin.toml';
  /** A line below the entries. */
  note = '';
  fileName = '';
  question: Confirmation = { warnings: [], measurementChanges: [] };
  answer: (ok: boolean) => void = () => undefined;

  close(ok: boolean): void {
    this.answer(ok);
    this.answer = () => undefined;
    this.ref.hide();
  }
}
