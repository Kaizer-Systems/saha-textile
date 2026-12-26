import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { formatCode } from '@saha-textile/core-domain/gift-cards';
import { firstValueFrom } from 'rxjs';

import { type AdminCustomer, AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { PeriodPicker } from '@shared/ui/period-picker/period-picker';

import type { PromotionalGiftCardIssued } from '@saha-textile/contracts';

/**
 * Issue a promotional card (gift cards decision 5: only people with "Issue promotional gift cards", each card logged
 * with its reason). Not drawn, so it is the app's plainest popup form: the amount in hundreds, the reason, to a
 * customer's account or as a code to hand out, and its last day. The code shows once, after issuing.
 */
@Component({
	selector: 'app-promo-card-popup',
	templateUrl: './promo-card-popup.html',
	imports: [NumberDirective, TranslocoModule, FormsModule, PeriodPicker],
})
export class PromoCardPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(GiftCardsGateway);
	private readonly customers = inject(AdminCustomersGateway);
	private readonly transloco = inject(TranslocoService);

	readonly amount = signal(500);
	readonly reason = signal('');
	readonly to = signal<'customer' | 'code'>('customer');
	readonly query = signal('');
	readonly found = signal<AdminCustomer[]>([]);
	/** The customers could not be read: said under the empty list. */
	readonly unread = signal(false);
	readonly customerId = signal('');
	readonly expiresOn = signal('');
	readonly busy = signal(false);
	readonly problem = signal('');
	readonly issued = signal<PromotionalGiftCardIssued | null>(null);
	get today(): string {
		return todayInIndia();
	}

	readonly dayShown = (from: string): string => shortDate(from);

	/** Whole hundreds, a reason of five letters or more, a customer when it goes to one, and a last day. */
	ready(): boolean {
		return (
			this.amount() >= 100 &&
			this.amount() % 100 === 0 &&
			this.reason().trim().length >= 5 &&
			(this.to() === 'code' || !!this.customerId()) &&
			!!this.expiresOn() &&
			!this.busy()
		);
	}

	async find(): Promise<void> {
		const q = this.query().trim();
		this.unread.set(false);
		if (q.length < 2) return this.found.set([]);
		const page = await firstValueFrom(this.customers.list({ q, pageSize: 10 })).catch(() => null);
		this.unread.set(!page);
		this.found.set(page?.items ?? []);
	}

	name(customer: AdminCustomer): string {
		return [customer.displayName, customer.email ?? customer.phone].filter(Boolean).join(' · ');
	}

	async issue(): Promise<void> {
		this.busy.set(true);
		this.problem.set('');
		try {
			this.issued.set(
				await firstValueFrom(
					this.gateway.promotional({
						amountINR: this.amount(),
						reason: this.reason().trim(),
						customerId: this.to() === 'customer' ? this.customerId() : null,
						recipientName: '',
						expiresOn: this.expiresOn(),
					}),
				),
			);
		} catch (error) {
			this.problem.set(giftCardRefusal(error, this.transloco) ?? this.transloco.translate('gc_promo_failed'));
		} finally {
			this.busy.set(false);
		}
	}

	code(): string {
		return formatCode(this.issued()?.code ?? '');
	}

	async copy(): Promise<void> {
		await navigator.clipboard?.writeText(this.code());
	}

	done(): void {
		this.modal.close(this.issued());
	}
}
