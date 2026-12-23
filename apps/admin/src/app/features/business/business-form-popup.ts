import { Component, inject } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';

import { Button } from '@shared/ui/button/button';

import { BusinessForm } from './business-form';

/**
 * "+ Add business" on Create order and at the counter (owner, 23 Dec 2026: "save it first. add a business is allowed as
 * a popup by clicking on that button in the same screen without leaving the order screen"): the business form as it is
 * (Customers › Businesses › Add business), in the admin's pop-up. It closes with the business saved, or with nothing on
 * Cancel; the bill stays as it was underneath.
 */
@Component({
	selector: 'app-business-form-popup',
	imports: [TranslocoModule, Button, BusinessForm],
	template: `
		<div class="modal-header">
			<h3
				class="fw-semibold"
				id="business_form_popup_title"
			>
				{{ 'biz_add_business' | transloco }}
			</h3>
			<app-button
				[title]="'close' | transloco"
				[class]="'btn btn-close'"
				[spinner]="false"
				[id]="'business_form_popup_close'"
				(click)="modal.dismiss()"
			>
				<i class="ri-close-line"></i>
			</app-button>
		</div>
		<div class="modal-body">
			<app-business-form
				[inPopup]="true"
				(saved)="modal.close($event)"
				(cancelled)="modal.dismiss()"
			/>
		</div>
	`,
})
export class BusinessFormPopup {
	readonly modal = inject(NgbActiveModal);
}
