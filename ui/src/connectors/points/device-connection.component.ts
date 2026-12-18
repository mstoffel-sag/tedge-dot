import { Component, computed, inject, input, model } from '@angular/core';
import { CoreModule } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';

import { protocolInfo } from '../../generated/config-builder';
import { pairError, pairHint, pairOf, securityPairs, withPair } from '../../shared/opcua-security';
import type { SignIn } from '../../shared/point-views';
import { FormFieldComponent, FormInputComponent, FormShapeComponent, FormState, type InputOption } from '../form-parts';

/**
 * Where a device connects, as Device settings and Add device ask for it: for OPC UA the endpoint,
 * the security as one choice and the sign-in; for Modbus the transport and only its fields; for
 * the other protocols the address the protocol defines. The sign-in is the host's to keep, as it
 * removes the keys of the choices not taken on Apply or Add.
 */
@Component({
  selector: 'tdot-device-connection',
  imports: [CoreModule, FormFieldComponent, FormInputComponent, FormShapeComponent],
  host: { style: 'display: contents' },
  template: `
    @switch (protocol()) {
      @case ('opcua') {
        <tdot-field [path]="address() + '/endpoint'" [label]="'Endpoint' | translate" columns="col-xs-12 col-md-8" />
        <tdot-input
          [label]="'Security' | translate"
          kind="choice"
          [options]="pairs"
          [value]="pair()"
          [placeholder]="'Not set' | translate"
          [hint]="pairHint() | translate"
          [error]="pairError()"
          [columns]="columns()"
          (valueChange)="setPair($any($event))"
        />
        @if (offersDeprecated() && deprecated()) {
          <tdot-field [path]="address() + '/allow_deprecated_security'" [label]="'Allow deprecated security' | translate" kind="check" [columns]="columns()" />
        }
        <fieldset class="col-xs-12 m-b-8">
          <legend class="small text-medium m-b-4">{{ 'Sign in' | translate }}</legend>
          <div class="d-flex flex-wrap gap-16">
            @for (o of signIns; track o.value) {
              <label class="c8y-radio">
                <input type="radio" name="tdot-sign-in" [checked]="signIn() === o.value" (change)="signIn.set($any(o.value))" />
                <span></span>
                <span>{{ o.label | translate }}</span>
              </label>
            }
          </div>
        </fieldset>
        @if (signIn() === 'user') {
          <tdot-field [path]="address() + '/user'" [label]="'User' | translate" />
          <tdot-field [path]="address() + '/password'" [label]="'Password' | translate" />
        } @else if (signIn() === 'certificate') {
          <tdot-field [path]="address() + '/user_certificate'" [label]="'Certificate' | translate" />
          <tdot-field [path]="address() + '/user_private_key'" [label]="'Private key' | translate" />
        }
      }
      @case ('modbus') {
        <fieldset class="col-xs-12 m-b-8">
          <legend class="small text-medium m-b-4">{{ 'Transport' | translate }}</legend>
          <div class="d-flex flex-wrap gap-16">
            @for (t of transports; track t.value) {
              <label class="c8y-radio">
                <input type="radio" name="tdot-transport" [checked]="transport() === t.value" (change)="setTransport($any(t.value))" />
                <span></span>
                <span>{{ t.label | translate }}</span>
              </label>
            }
          </div>
        </fieldset>
        @if (transport() === 'rtu') {
          <tdot-field [path]="address() + '/serial_port'" [label]="'Serial port' | translate" example="/dev/ttyRS485" />
          <tdot-field [path]="address() + '/baudrate'" [label]="'Baud rate' | translate" kind="integer" example="9600" />
          <tdot-field [path]="address() + '/parity'" [label]="'Parity' | translate" kind="choice" [options]="parities" />
          <tdot-field [path]="address() + '/stopbits'" [label]="'Stop bits' | translate" kind="integer" />
          <tdot-field [path]="address() + '/databits'" [label]="'Data bits' | translate" kind="integer" />
        } @else {
          <tdot-field [path]="address() + '/host'" [label]="'Host' | translate" />
          <tdot-field [path]="address() + '/port'" [label]="'Port' | translate" kind="integer" [placeholder]="'502'" />
        }
        <tdot-field [path]="address() + '/unit_id'" [label]="'Unit id' | translate" kind="integer" />
      }
      @case ('') {
        <p class="col-xs-12 text-muted">{{ 'Choose the protocol in Connector settings.' | translate }}</p>
      }
      @default {
        <tdot-shape class="col-xs-12" [base]="address()" [schema]="info().protocol_address" />
      }
    }
  `,
})
export class DeviceConnectionComponent {
  readonly state = inject(FormState);
  /** The device's index in the state's config. */
  readonly index = input.required<number>();
  readonly signIn = model<SignIn>('anonymous');
  /** Whether a deprecated pair brings the switch that allows it: Device settings have it in Advanced. */
  readonly offersDeprecated = input(false);
  readonly columns = input('col-xs-12 col-sm-6 col-md-4');

  readonly pairs: InputOption[] = securityPairs().map(p => ({ value: p.value, label: p.deprecated ? `${p.label} (deprecated)` : p.label }));
  readonly signIns: InputOption[] = [
    { value: 'anonymous', label: gettext('Anonymous') },
    { value: 'user', label: gettext('User and password') },
    { value: 'certificate', label: gettext('Certificate') },
  ];
  readonly transports: InputOption[] = [
    { value: 'tcp', label: 'TCP' },
    { value: 'rtu', label: gettext('RTU (serial)') },
  ];
  readonly parities = ['N', 'E', 'O'];

  readonly protocol = this.state.protocol;
  readonly info = computed(() => protocolInfo(this.protocol()));
  readonly address = computed(() => `/device/${this.index()}/protocol_address`);
  readonly transport = computed<'tcp' | 'rtu'>(() => (this.state.value(`${this.address()}/transport`) === 'rtu' ? 'rtu' : 'tcp'));
  readonly pair = computed(() => pairOf(this.state.value(this.address()))?.value);
  readonly deprecated = computed(() => !!pairOf(this.state.value(this.address()))?.deprecated);
  readonly pairError = computed(() => pairError(this.state.errors(), this.address()));
  /** What applies when the device's security is not set. */
  readonly pairHint = computed(() => pairHint(this.state.config(), this.index()));

  setPair(value: string | undefined): void {
    const pair = securityPairs().find(p => p.value === value);
    const address = withPair(this.state.value(this.address()) ?? {}, pair);
    if (this.offersDeprecated() && !pair?.deprecated) {
      delete address['allow_deprecated_security']; // its switch goes
    }
    this.state.set(this.address(), address);
  }

  setTransport(transport: 'tcp' | 'rtu'): void {
    this.state.set(`${this.address()}/transport`, transport);
  }
}
