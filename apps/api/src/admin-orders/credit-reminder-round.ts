import {
	ConflictException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	type OnModuleInit,
	Optional,
} from '@nestjs/common';
import type { AdminOrderDetail, OrderSettings, TaxInvoice } from '@saha-textile/contracts';
import {
	firstSentOn,
	invoiceDues,
	istDay,
	type OnCreditQuery,
	type OrderSettingsRepository,
	reminderToSend,
	type TaxInvoiceRepository,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { ORDER_SETTINGS_REPOSITORY, TAX_INVOICE_REPOSITORY } from '../infra/tokens';
import { AdminOrdersService, type Actor } from './admin-orders.service';
import { CreditRemindersService, type InvoiceSendOutcome, STOPS_ALL } from './credit-reminders.service';

/** How often the round looks; a reminder's own days are the store's setting. */
export const CREDIT_REMINDER_ROUND_MS = 60 * 60_000;
/** The round's lease: one copy sends at a time; a copy that stops lets it lapse after this. */
export const CREDIT_REMINDER_LEASE_MS = 20 * 60_000;
/** How many invoices are read at a time, the earliest due first. */
const PAGE = 100;
/** The hour of the day in India. */
const indiaHour = (now: Date): number => new Date(now.getTime() + 5.5 * 3_600_000).getUTCHours();

/** Why "Send a reminder now" sent nothing, as the screen words it. */
const REFUSALS = {
	already_sent: ['reminder_already_sent', 'A message was already sent for this invoice today'],
	switched_off: ['reminder_switched_off', 'Payment reminders are switched off in Settings › Communications'],
	template_off: [
		'reminder_template_off',
		'The payment reminder email’s template is not ready to send: it is switched off or not registered yet',
	],
	cannot_send: ['reminder_cannot', 'This server cannot send email now'],
	no_email: ['reminder_no_email', 'This buyer has no email address'],
	no_file: ['reminder_no_file', 'The invoice’s PDF could not be made, so nothing was sent'],
	failed: ['reminder_failed', 'The reminder could not be sent; try again'],
} as const satisfies Record<Exclude<InvoiceSendOutcome, 'sent'>, readonly [code: string, words: string]>;

/** Why "Send tax invoice" sent nothing, as the screen words it. */
const INVOICE_REFUSALS = {
	already_sent: ['invoice_send_already_today', 'A message was already sent for this invoice today'],
	switched_off: ['invoice_send_switched_off', 'The tax invoice email is switched off in Settings › Communications'],
	template_off: [
		'invoice_send_template_off',
		'The tax invoice email’s template is not ready to send: it is switched off or not registered yet',
	],
	cannot_send: ['invoice_send_cannot', 'This server cannot send email now'],
	no_email: ['invoice_send_no_email', 'This buyer has no email address'],
	no_file: ['invoice_send_no_file', 'The invoice’s PDF could not be made, so nothing was sent'],
	failed: ['invoice_send_failed', 'The tax invoice could not be sent; try again'],
} as const satisfies Record<Exclude<InvoiceSendOutcome, 'sent'>, readonly [code: string, words: string]>;

type CreditReminders = OrderSettings['creditReminders'];
type OnCredit = TaxInvoice & { credit: NonNullable<TaxInvoice['credit']> };
const isOnCredit = (invoice: TaxInvoice): invoice is OnCredit => !!invoice.credit;

/**
 * "Send tax invoice", the timed round of payment reminders, and "Send a reminder now" (owner, 24 Dec 2026).
 *
 * Sending the tax invoice to its buyer is the first message about it; for an invoice on credit the reminders follow
 * that day (core's `reminderToSend`: weekly, then before the due day, on it, and every other day past it). An invoice
 * nobody has sent gets none, and the Worklist names it.
 *
 * The round (`credit-reminder-round`, one API copy at a time under its lease, through the lease registry) reads the
 * issued invoices on credit that are not settled, a page after the last invoice read. What is still due on one is the
 * order money rule's figure, worked out then and never stored; one with nothing left due is marked settled, so
 * neither the round nor the Worklist reads it again until money that settled it is taken back. Reminders go only
 * within the store's sending hours and while the message is switched on: each is claimed on its invoice before its
 * email goes (`CreditRemindersService`), so a lapsed lease, a second copy or a retry sends it once.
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
		@Inject(CreditRemindersService)
		private readonly reminders: Pick<CreditRemindersService, 'messageOn' | 'send' | 'sendInvoice'>,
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

	/** Every invoice on credit that was sent (or that nobody has sent), page after page, the earliest due first. */
	private async *onCredit(sent: boolean, signal?: AbortSignal): AsyncGenerator<OnCredit> {
		let after: OnCreditQuery['after'] = null;
		for (;;) {
			const rows: OnCredit[] = (await this.invoices.listOnCredit({ sent, after, limit: PAGE })).filter(
				isOnCredit,
			);
			for (const invoice of rows) {
				if (signal?.aborted) return;
				yield invoice;
			}
			const last = rows.at(-1);
			if (!last || rows.length < PAGE) return;
			after = { dueOn: last.credit.dueOn, id: last.id };
		}
	}

	/** Whether reminders may go at this moment: the store's sending hours (India time) and the message's switch. */
	private async mayRemind({ sendFromHour, sendUntilHour }: CreditReminders, now: Date): Promise<boolean> {
		const hour = indiaHour(now);
		return hour >= sendFromHour && hour < sendUntilHour && (await this.reminders.messageOn());
	}

	/**
	 * One round: an invoice nobody has sent is only marked settled once nothing is due on it, so the Worklist stops
	 * naming it; one that was sent gets the reminder that falls today, when reminders may go. A failure on one invoice
	 * never stops the rest; the round stops between invoices when it is told to.
	 */
	async sweep(now = new Date(), signal?: AbortSignal): Promise<{ sent: number; settled: number }> {
		const { creditReminders } = await this.settings.get();
		const today = istDay(now);
		const done = { sent: 0, settled: 0 };
		/** What is still due, or null when there is nothing more to do for the invoice: it is paid, or cannot be read. */
		const owing = async (invoice: OnCredit) => {
			const state = await this.dueOn(invoice);
			if (!state) return null;
			if (state.dueINR > 0) return state;
			await this.invoices.markCreditSettled(invoice.id, today);
			done.settled += 1;
			return null;
		};
		const skipped = (invoice: OnCredit, error: unknown) =>
			this.logger.warn(
				`Reminder for ${invoice.number} skipped: ${error instanceof Error ? error.message : 'unknown'}`,
			);
		for await (const invoice of this.onCredit(false, signal))
			await owing(invoice).catch((error: unknown) => skipped(invoice, error));
		if (!(await this.mayRemind(creditReminders, now))) return done;
		for await (const invoice of this.onCredit(true, signal)) {
			try {
				const state = await owing(invoice);
				const due = state && reminderToSend(invoice, { dueOn: invoice.credit.dueOn, today }, creditReminders);
				if (!due) continue;
				const outcome = await this.reminders.send(state.order, invoice, state.dueINR, due, null, now);
				if (outcome === 'sent') done.sent += 1;
				if (!STOPS_ALL.has(outcome)) continue;
				// Nothing of this kind can go now, whoever it is for: every reminder waits for a later round.
				this.logger.warn(`Payment reminders cannot go now: ${REFUSALS[outcome as keyof typeof REFUSALS][1]}`);
				return done;
			} catch (error) {
				skipped(invoice, error);
			}
		}
		return done;
	}

	/**
	 * "Send a reminder now" on the order page's Credit card: one reminder for this invoice, at once, whatever the day.
	 * One a day for an invoice: a second press the same day (or two people pressing together) finds the claim taken.
	 */
	async sendNow(orderId: string, invoiceId: string, actor: Actor, now = new Date()): Promise<AdminOrderDetail> {
		const invoice = await this.invoices.get(invoiceId);
		if (!invoice || invoice.orderId !== orderId || invoice.status !== 'issued' || !isOnCredit(invoice))
			throw new NotFoundException(
				codedRefusal('reminder_invoice_missing', 'No such invoice on credit', 'invoiceId'),
			);
		// The reminders follow the first send: a reminder about an invoice the buyer never got would be the first word.
		if (!firstSentOn(invoice))
			throw new ConflictException(
				codedRefusal('reminder_invoice_not_sent', 'Send the tax invoice to the buyer first', 'invoiceId'),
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

	/**
	 * "Send tax invoice" on the order page's Tax invoice card: the invoice goes to the buyer's email address as a PDF.
	 * One message a day for an invoice (the sender's claim), so a second press the same day is refused in words.
	 */
	async sendInvoice(orderId: string, invoiceId: string, actor: Actor, now = new Date()): Promise<AdminOrderDetail> {
		const invoice = await this.invoices.get(invoiceId);
		if (!invoice || invoice.orderId !== orderId || invoice.status !== 'issued')
			throw new NotFoundException(codedRefusal('invoice_send_missing', 'No such issued invoice', 'invoiceId'));
		const state = await this.dueOn(invoice);
		if (!state) throw new NotFoundException(codedRefusal('invoice_send_missing', 'No such order', 'invoiceId'));
		const issued = (await this.invoices.listForOrder(orderId)).filter((row) => row.status === 'issued');
		const outcome = await this.reminders.sendInvoice(
			state.order,
			invoice,
			invoice.credit ? state.dueINR : null,
			issued.length > 1,
			actor.id,
			now,
		);
		if (outcome !== 'sent') {
			const [code, words] = INVOICE_REFUSALS[outcome];
			throw new ConflictException(codedRefusal(code, words, 'invoiceId'));
		}
		return this.orders.detail(orderId, now);
	}
}
