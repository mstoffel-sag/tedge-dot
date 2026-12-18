import { Component, computed, inject, input, output } from '@angular/core';

import type { Config } from '../../generated/config-builder';
import type { PointContext } from '../../shared/in-force';
import { parameterNameProblem } from '../../shared/new-point-names';
import type { CardKind } from '../../shared/point-meta';
import { FormState } from '../form-parts';
import { PointCardsComponent } from './point-cards.component';

/**
 * The fields of one kind of a new point, below its line in Browse server's rows (design.md of
 * browse-server-drawer, D12): the card of the point's drawer, in a form of its own that holds the
 * point, so that the card writes the point's meta and says where each value comes from, as in the
 * drawer. A set name the flows would skip is the error of its field.
 */
@Component({
  selector: 'tdot-new-point-fields',
  imports: [PointCardsComponent],
  providers: [FormState],
  host: { class: 'd-block' },
  template: `<tdot-point-cards base="/point" [point]="point()" [context]="context()" [protocol]="protocol()" [deviceType]="deviceType()" [only]="kind()" />`,
})
export class NewPointFieldsComponent {
  private readonly state = inject(FormState);
  readonly point = input.required<Config>();
  readonly kind = input.required<CardKind>();
  /** The file and device the point goes to, which decide the names it inherits. */
  readonly config = input.required<Config>();
  readonly device = input<number>();
  readonly protocol = input('');
  readonly deviceType = input<string>();
  readonly pointChange = output<Config>();

  readonly context = computed<PointContext>(() => ({ config: this.config(), device: this.device(), point: this.point() }));

  constructor() {
    this.state.bind({
      config: () => ({ point: this.point() }),
      problems: () => {
        const problem = parameterNameProblem(this.point());
        return problem ? [{ path: `/point/meta/parameter/${problem.field}`, message: problem.message, label: problem.field }] : [];
      },
      apply: next => this.pointChange.emit(next['point']),
    });
  }
}
