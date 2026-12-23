import { Component, computed, inject, input, output, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { dateWords } from '@core/i18n/date-language';
import { orderRefusal } from '@core/orders/order-refusal';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import type { AdminOrderDetail } from '@saha-textile/contracts';

type Unpaid = NonNullable<NonNullable<AdminOrderDetail['credit']>['unpaid']>;

/** Refusals of "Send a reminder now" this card words itself (`ord_problem_…`). */
const REFUSALS: readonly string[] = [
	'reminder_already_sent',
	'reminder_switched_off',
	'reminder_no_email',
	'reminder_failed',
	'reminder_nothing_due',
	'reminder_invoice_missing',
];

/**
 * Order to Invoice brief, picture 18: under the Credit card's rows, the days the email reminders of the order's unpaid
 * tax invoice go ("18 Jan, 21 Jan and 28 Jan 2027, then every 7 days until it is paid.") and "Send a reminder now".
 * The days, and whether reminders are switched on, are the server's; nothing is worked out here. Built from the
 * card's own elements: a small paragraph and the Summary card's full-width outline button.
 */
@Component({
	selector: 'app-order-credit-reminders',
	imports: [TranslocoModule, ActsAtDirective, HasPermissionDirective],
	template: `
		<p
			class="small mt-3 mb-2"
			id="ord_credit_reminders"
		>
			@if (unpaid().reminders.on) {
				<span class="text-muted">{{ 'ord_credit_reminders' | transloco }}</span>
				{{ daysWords() }}
			} @else {
				<span class="text-muted">{{ 'ord_credit_reminders_off' | transloco }}</span>
			}
		</p>
		<div
			class="d-grid"
			*hasPermission="'order.send'"
		>
			<button
				appActsAt
				type="button"
				class="btn btn-outline"
				id="ord_credit_remind_now"
				[disabled]="busy() || !unpaid().reminders.on"
				(click)="send()"
			>
				<i class="ri-mail-send-line me-1"></i>
				{{ 'ord_credit_remind_now' | transloco }}
			</button>
		</div>
	`,
})
export class OrderCreditReminders {
	private readonly gateway = inject(OrdersGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly orderId = input.required<string>();
	readonly unpaid = input.required<Unpaid>();
	/** A reminder went: the page reads the order again. */
	readonly sent = output<void>();
	readonly busy = signal(false);

	/** "18 Jan" or "28 Jan 2027", month in the admin's language (BN-3), digits in English. */
	private day(iso: string, withYear: boolean): string {
		return dateWords(
			new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', {
				day: 'numeric',
				month: 'short',
				...(withYear ? { year: 'numeric' } : {}),
			}),
		);
	}

	/** The picture's sentence: the year is written once when the three days share it. */
	readonly daysWords = computed(() => {
		const { before, due, after, everyDays } = this.unpaid().reminders;
		const year = after.slice(0, 4);
		const params = {
			before: before ? this.day(before, before.slice(0, 4) !== year) : '',
			due: this.day(due, due.slice(0, 4) !== year),
			after: this.day(after, true),
			days: everyDays,
		};
		return this.transloco.translate(
			before ? 'ord_credit_reminder_days' : 'ord_credit_reminder_days_no_before',
			params,
		);
	});

	async send(): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.sendPaymentReminder(this.orderId(), this.unpaid().invoiceId));
			this.notifier.showSuccess(
				this.transloco.translate('ord_credit_reminder_sent', { number: this.unpaid().invoiceNumber }),
			);
			this.sent.emit();
		} catch (error) {
			const { code } = orderRefusal(error);
			this.notifier.showError(
				this.transloco.translate(REFUSALS.includes(code) ? `ord_problem_${code}` : 'ord_action_failed'),
			);
			// Someone else sent today's, or the invoice was paid meanwhile: the page shows it as it is now.
			if (code === 'reminder_already_sent' || code === 'reminder_nothing_due') this.sent.emit();
		} finally {
			this.busy.set(false);
		}
	}
}
