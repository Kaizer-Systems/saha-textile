import {
	ConflictException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	type OnModuleInit,
	Optional,
} from '@nestjs/common';
import type { AdminOrderDetail, TaxInvoice } from '@saha-textile/contracts';
import {
	invoiceDues,
	istDay,
	type OrderSettingsRepository,
	reminderOn,
	type TaxInvoiceRepository,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { ORDER_SETTINGS_REPOSITORY, TAX_INVOICE_REPOSITORY } from '../infra/tokens';
import { AdminOrdersService, type Actor } from './admin-orders.service';
import { CreditRemindersService, type ReminderOutcome } from './credit-reminders.service';

/** How often the round looks; a reminder's own days are the store's setting. */
export const CREDIT_REMINDER_ROUND_MS = 60 * 60_000;
/** The round's lease: one copy sends at a time; a copy that stops lets it lapse after this. */
export const CREDIT_REMINDER_LEASE_MS = 20 * 60_000;
const PAGE = 100;
/** At most this many pages a round, the earliest due first; the rest wait for the next round. */
const PAGES = 20;
/** The hour of the day in India. */
const indiaHour = (now: Date): number => new Date(now.getTime() + 5.5 * 3_600_000).getUTCHours();

/** Why "Send a reminder now" sent nothing, as the screen words it. */
const REFUSALS: Readonly<Record<Exclude<ReminderOutcome, 'sent'>, [code: string, words: string]>> = {
	already_sent: ['reminder_already_sent', 'A reminder was already sent for this invoice today'],
	switched_off: ['reminder_switched_off', 'Payment reminders are switched off in Settings › Communications'],
	no_email: ['reminder_no_email', 'This buyer has no email address on the order'],
	failed: ['reminder_failed', 'The reminder could not be sent; try again'],
};

/**
 * The timed round of payment reminders, and "Send a reminder now" (Order to Invoice brief, picture 18: "by email 3 days
 * before, on the day, 7 days after, then every 7 days until it is paid").
 *
 * The round (`credit-reminder-round`, one API copy at a time under its lease, through the lease registry) reads,
 * within the store's sending hours, the issued invoices on credit that are due within the days before, and for each
 * asks core which reminder falls today
 * (`reminderOn`). What is still due on the invoice is the order money rule's figure, read then; an invoice with nothing
 * left due is marked settled and not read again. Each reminder is claimed on its invoice before its email goes
 * (`CreditRemindersService.send`), so a lapsed lease, a second copy or a retry sends it once. While the message is
 * switched off the round reads nothing and claims nothing.
 */
@Injectable()
export class CreditReminderRound implements OnModuleInit {
	private readonly logger = new Logger('CreditReminderRound');

	constructor(
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly invoices: Pick<
			TaxInvoiceRepository,
			'get' | 'listForOrder' | 'listOnCredit' | 'markCreditSettled'
		>,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: Pick<OrderSettingsRepository, 'get'>,
		@Inject(AdminOrdersService) private readonly orders: Pick<AdminOrdersService, 'get' | 'moneyOf' | 'detail'>,
		@Inject(CreditRemindersService) private readonly reminders: Pick<CreditRemindersService, 'messageOn' | 'send'>,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'credit-reminder-round',
				every: CREDIT_REMINDER_ROUND_MS,
				leaseMs: CREDIT_REMINDER_LEASE_MS,
				// A run row only when a reminder went, or the round failed.
				record: 'work-only',
				run: async ({ signal }) => {
					const done = await this.sweep(new Date(), signal);
					return done.sent ? `${done.sent} reminders sent` : undefined;
				},
			}),
		);
	}

	/** What is still due on one invoice now, by the order money rule; null when its order can no longer be read. */
	private async dueOn(
		invoice: TaxInvoice,
	): Promise<{ dueINR: number; order: Awaited<ReturnType<AdminOrdersService['get']>> } | null> {
		const order = await this.orders.get(invoice.orderId).catch(() => null);
		if (!order) return null;
		const { money } = await this.orders.moneyOf(order);
		const issued = (await this.invoices.listForOrder(order.id)).filter((row) => row.status === 'issued');
		const dues = invoiceDues({ dueINR: money.dueINR, worthINR: money.worthINR, invoices: issued });
		return { dueINR: order.status === 'cancelled' ? 0 : (dues.get(invoice.id) ?? 0), order };
	}

	/**
	 * One round. A failure on one invoice never stops the rest; the round stops between invoices when it is told to.
	 * Outside the store's sending hours (`creditReminders.sendFromHour` to `sendUntilHour`), or with the message
	 * switched off, it does nothing.
	 */
	async sweep(now = new Date(), signal?: AbortSignal): Promise<{ sent: number; settled: number }> {
		// The sending hours are the store's own setting (India time), like the reminder days.
		const { creditReminders } = await this.settings.get();
		const hour = indiaHour(now);
		if (hour < creditReminders.sendFromHour || hour >= creditReminders.sendUntilHour)
			return { sent: 0, settled: 0 };
		if (!(await this.reminders.messageOn())) return { sent: 0, settled: 0 };
		const today = istDay(now);
		const dueBy = istDay(new Date(now.getTime() + creditReminders.daysBefore * 86_400_000));
		let sent = 0;
		let settled = 0;
		for (let page = 1; page <= PAGES; page += 1) {
			const rows = await this.invoices.listOnCredit({ dueBy, page, pageSize: PAGE });
			for (const invoice of rows) {
				if (signal?.aborted) return { sent, settled };
				const credit = invoice.credit;
				if (!credit) continue;
				try {
					const state = await this.dueOn(invoice);
					if (!state) continue;
					if (state.dueINR <= 0) {
						await this.invoices.markCreditSettled(invoice.id, today);
						settled += 1;
						continue;
					}
					const due = reminderOn(credit.dueOn, today, creditReminders);
					if (!due || invoice.reminders?.some((reminder) => reminder.key === due.key)) continue;
					if ((await this.reminders.send(state.order, invoice, state.dueINR, due, null, now)) === 'sent')
						sent += 1;
				} catch (error) {
					this.logger.warn(
						`Reminder for ${invoice.number} skipped: ${error instanceof Error ? error.message : 'unknown'}`,
					);
				}
			}
			// Settled rows leave the list, so a short page is the end; a full one may hide more behind it.
			if (rows.length < PAGE) break;
		}
		return { sent, settled };
	}

	/**
	 * "Send a reminder now" on the order page's Credit card: one reminder for this invoice, at once, whatever the day.
	 * One a day for an invoice: a second press the same day (or two people pressing together) finds the claim taken.
	 */
	async sendNow(orderId: string, invoiceId: string, actor: Actor, now = new Date()): Promise<AdminOrderDetail> {
		const invoice = await this.invoices.get(invoiceId);
		if (!invoice || invoice.orderId !== orderId || invoice.status !== 'issued' || !invoice.credit)
			throw new NotFoundException(
				codedRefusal('reminder_invoice_missing', 'No such invoice on credit', 'invoiceId'),
			);
		const state = await this.dueOn(invoice);
		if (!state || state.dueINR <= 0)
			throw new ConflictException(
				codedRefusal('reminder_nothing_due', 'Nothing is due on this invoice', 'invoiceId'),
			);
		const today = istDay(now);
		const outcome = await this.reminders.send(
			state.order,
			invoice,
			state.dueINR,
			{ key: `asked:${today}`, stage: 'asked', on: today },
			actor.id,
			now,
		);
		if (outcome !== 'sent') {
			const [code, words] = REFUSALS[outcome];
			throw new ConflictException(codedRefusal(code, words, 'invoiceId'));
		}
		return this.orders.detail(orderId, now);
	}
}
