import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { normalisePhone } from '@saha-textile/contracts/values';
import { phoneNumberFrom } from '@saha-textile/core-domain/order-rules';

import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';

import type { CounterBillBuyer } from './counter-desk';

/**
 * "+ Add customer" at the counter (Order to Invoice brief, picture 12: "phone and name only"): a copy of Create order's
 * Add customer pop-up (checkout/modal/add-customer-modal) with only its Name and Phone fields. They go on this bill as
 * the buyer; no account is made, as a walk-in at the counter needs none. A phone that belongs to a customer links the
 * sale to them on the server.
 */
@Component({
	selector: 'app-counter-customer-popup',
	imports: [TranslocoModule, FormsModule, FormFields, Button, TitleCaseDirective],
	template: `
		<div class="modal-header">
			<h3
				class="fw-semibold"
				id="counter_customer_title"
			>
				{{ 'add_customer' | transloco }}
			</h3>
			<app-button
				[title]="'close' | transloco"
				[class]="'btn btn-close'"
				[spinner]="false"
				[id]="'counter_customer_close'"
				(click)="modal.dismiss()"
			>
				<i class="ri-close-line"></i>
			</app-button>
		</div>
		<div class="modal-body">
			<form
				class="theme-form theme-form-2"
				(ngSubmit)="save()"
			>
				<app-form-fields
					[label]="'name' | transloco"
					[for]="'counter_customer_name'"
					[required]="true"
				>
					<input
						class="form-control"
						id="counter_customer_name"
						name="name"
						maxlength="120"
						appTitleCase
						[placeholder]="'enter_name' | transloco"
						[ngModel]="name()"
						(ngModelChange)="name.set($event)"
					/>
					@if (tried() && !name().trim()) {
						<div class="invalid-feedback d-block">{{ 'name_is_required' | transloco }}</div>
					}
				</app-form-fields>
				<app-form-fields
					[label]="'phone' | transloco"
					[for]="'counter_customer_phone'"
					[required]="true"
				>
					<input
						class="form-control"
						id="counter_customer_phone"
						name="phone"
						inputmode="tel"
						maxlength="20"
						[placeholder]="'enter_phone_number' | transloco"
						[ngModel]="phone()"
						(ngModelChange)="phone.set($event)"
					/>
					@if (tried() && !phoneOk()) {
						<div class="invalid-feedback d-block">
							{{
								(phone().trim()
									? 'counter_problem_counter_phone_unreadable'
									: 'phone_number_is_required'
								) | transloco: { phone: phone().trim() }
							}}
						</div>
					}
				</app-form-fields>
				<div class="button-box">
					<app-button
						[class]="'btn-md fw-bold btn btn-secondary'"
						[spinner]="false"
						[id]="'counter_customer_cancel'"
						[type]="'button'"
						(click)="modal.dismiss()"
					>
						{{ 'cancel' | transloco }}
					</app-button>
					<app-button
						[class]="'btn-theme btn-md fw-bold btn'"
						[spinner]="false"
						[id]="'counter_customer_save'"
					>
						{{ 'submit' | transloco }}
					</app-button>
				</div>
			</form>
		</div>
	`,
})
export class CounterCustomerPopup {
	readonly modal = inject(NgbActiveModal);

	readonly name = signal('');
	readonly phone = signal('');
	/** The form says what is missing only after Submit. */
	readonly tried = signal(false);

	/** A phone number as the counter keeps it: ten digits for an Indian one, or a + and the country's code. */
	phoneOk(): boolean {
		return phoneNumberFrom(this.phone().trim(), normalisePhone) !== null;
	}

	save(): void {
		this.tried.set(true);
		if (!this.name().trim() || !this.phoneOk()) return;
		this.modal.close({ name: this.name().trim(), phone: this.phone().trim() } satisfies CounterBillBuyer);
	}
}
