import { Component, computed, inject, input, output, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { dateLanguage, dateWords } from '@core/i18n/date-language';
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
	'reminder_template_off',
	'reminder_cannot',
	'reminder_no_email',
	'reminder_no_file',
	'reminder_failed',
	'reminder_nothing_due',
	'reminder_invoice_missing',
	'reminder_invoice_not_sent',
];

/**
 * Order to Invoice brief, picture 18, with the schedule of 24 Dec 2026: under the Credit card's rows, the next days the
 * email reminders of the order's unpaid tax invoice go ("28 Dec, 4 Jan and 11 Jan 2027. After the due day, every 2 days
 * until it is paid.") and "Send a reminder now". Until the tax invoice is sent to the buyer there are none, and the
 * card says so. The days, and whether reminders are switched on, are the server's; nothing is worked out here. Built from the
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
			@if (unpaid().reminders.on && !unpaid().reminders.firstSentOn) {
				<span class="text-muted">{{ 'ord_credit_reminders_wait' | transloco }}</span>
			} @else if (unpaid().reminders.on) {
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
				[disabled]="busy() || !unpaid().reminders.on || !unpaid().reminders.firstSentOn"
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

	/** The next days it goes, the year written once when they share it, then the gap past the due day. */
	readonly daysWords = computed(() => {
		const { next, overdueEveryDays } = this.unpaid().reminders;
		const last = next.at(-1) ?? '';
		const days = next.map((on) => this.day(on, on === last || on.slice(0, 4) !== last.slice(0, 4)));
		const lang = dateLanguage() === 'en' ? 'en-IN' : dateLanguage();
		return this.transloco.translate(
			overdueEveryDays === 1 ? 'ord_credit_reminders_next_daily' : 'ord_credit_reminders_next',
			{
				days: new Intl.ListFormat(lang, { type: 'conjunction' }).format(days),
				every: overdueEveryDays,
			},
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
