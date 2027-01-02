import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
	type AdminOrderDetail,
	type InvoiceReminder,
	messageWent,
	type Order,
	type TaxInvoice,
} from '@saha-textile/contracts';
import {
	FIRST_SEND_KEY,
	firstSentOn,
	invoiceDues,
	istDay,
	type BusinessRepository,
	type MessageOutcomes,
	nextReminders,
	type NotificationAttachment,
	type NotificationKind,
	type NotificationPort,
	type NotificationResult,
	type NotificationSendCheck,
	type NotificationStop,
	type NotificationTemplateRepository,
	type NotificationVariable,
	type OrderMoney,
	type OrderNoticeChannel,
	orderNoticeKey,
	type OrderSettingsRepository,
	type PaymentRequestRepository,
	type ReminderDue,
	reminderDaysWords,
	reminderToSend,
	type TaxInvoiceRepository,
	type TransactionManagerPort,
	type WaitingMessage,
} from '@saha-textile/core-domain';

import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import {
	BUSINESS_REPOSITORY,
	MESSAGE_OUTBOX_REPOSITORY,
	NOTIFICATION_PORT,
	NOTIFICATION_TEMPLATE_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	PAYMENT_REQUEST_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { type WaitingMessageOutcome, WaitingMessages } from '../infra/waiting-messages';
import { InvoicePdfService } from '../invoicing/invoice-pdf.service';
import { noticeMoney, noticeWaitingId } from './order-notices.service';
import { payLinkToSend, PayLinks } from './pay-links';

/** The reminder's message: its template, and the row that switches it in Settings › Communications. */
export const PAYMENT_REMINDER_TEMPLATE = 'payment_reminder';
const REMINDER_KIND = { channel: 'email', category: 'transactional', templateKey: PAYMENT_REMINDER_TEMPLATE } as const;
/** The tax invoice's own email ("Send tax invoice"), with the invoice attached: its template and its row. */
export const TAX_INVOICE_TEMPLATE = 'tax_invoice';
const INVOICE_KIND = { channel: 'email', category: 'transactional', templateKey: TAX_INVOICE_TEMPLATE } as const;
/** How many coming reminder days the order page's Credit card names. */
const NEXT_REMINDERS_SHOWN = 3;

const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** "21 Jan 2027" for a calendar day. */
const dayWords = (day: string): string => DAY.format(new Date(`${day}T00:00:00Z`));
const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : 'unknown');

/** What became of one press of "Send tax invoice", or of one reminder. */
export type InvoiceSendOutcome =
	/** The email was handed to the provider. */
	| 'sent'
	/** A message already went for this invoice today, or this very message went before: nothing was sent now. */
	| 'already_sent'
	/** The message is switched off for email in Settings › Communications, or email is off: nothing was claimed. */
	| 'switched_off'
	/** The email's template is switched off, or not registered for sending yet (Settings › Notifications). */
	| 'template_off'
	/** This server has no email provider, or the period's plan is used up. */
	| 'cannot_send'
	/** The buyer has no email address. */
	| 'no_email'
	/** The invoice's PDF could not be made, so there was nothing to attach. */
	| 'no_file'
	/**
	 * The provider did not take it, or an earlier try under its key has no answer yet: the claim was given back, so it can
	 * be tried again in a little while.
	 */
	| 'failed';

/** The outcomes that stop every message of the kind, whoever it is for: the timed round stops at the first. */
export const STOPS_ALL: ReadonlySet<InvoiceSendOutcome> = new Set(['switched_off', 'template_off', 'cannot_send']);

/** Why a kind of message cannot go now, as an outcome the screen words. */
const STOPPED: Readonly<Record<NotificationStop, InvoiceSendOutcome>> = {
	suppressed_channel_disabled: 'switched_off',
	suppressed_use_disabled: 'switched_off',
	template_disabled: 'template_off',
	suppressed_plan_limit: 'cannot_send',
	no_provider: 'cannot_send',
};
const isStop = (status: string): status is NotificationStop => Object.hasOwn(STOPPED, status);

/**
 * The emails about a tax invoice: the invoice itself ("Send tax invoice") and, for an invoice on credit, its payment
 * reminders (owner, 24 Dec 2026); and what the order page's Credit card says about them (Order to Invoice brief,
 * picture 18).
 *
 * Both go through the notification port with the invoice's PDF attached, each under its own row in Settings ›
 * Communications (`tax_invoice` and `payment_reminder`, both on from the start: owner, 25 Dec 2026). Right with two copies,
 * a double press and a retry: the message is first claimed on the invoice by one guarded write (`claimReminder`: one
 * message per key and one a day for an invoice), and only the caller that got the claim sends; the send itself carries
 * the same key and day (`orderNoticeKey`, as every message of an order), so the outbox keeps one message. A message
 * that did not go gives the claim back, whatever stopped it: a server that stops in between leaves the claim on the
 * waiting list, and another one gives it back (`settleLeft`). While the message is switched off nothing is claimed, so
 * switching it on later still sends the reminder whose days it is in.
 */
@Injectable()
export class CreditRemindersService {
	private readonly logger = new Logger('CreditReminders');

	constructor(
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly invoices: Pick<TaxInvoiceRepository, 'claimReminder' | 'releaseReminder'>,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: Pick<OrderSettingsRepository, 'get'>,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: Pick<BusinessRepository, 'findById'>,
		@Inject(PAYMENT_REQUEST_REPOSITORY)
		private readonly requests: Pick<PaymentRequestRepository, 'listByOrder' | 'findById' | 'rekeyToken'>,
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort & Partial<NotificationSendCheck>,
		/** Whether an email's template is registered for sending, to say so in words when a send fails for want of it. */
		@Inject(NOTIFICATION_TEMPLATE_REPOSITORY)
		private readonly templates: Pick<NotificationTemplateRepository, 'findByKey'>,
		/** Our pay links are worked out, never stored (`PayLinks`); the shop's address is for the link to the order. */
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(WaitingMessages) private readonly waiting: Pick<WaitingMessages, 'onSend' | 'keep' | 'done'>,
		@Inject(MESSAGE_OUTBOX_REPOSITORY) private readonly outcomes: MessageOutcomes,
		@Optional() @Inject(InvoicePdfService) private readonly pdf: Pick<InvoicePdfService, 'render'> | null = null,
	) {
		waiting.onSend('invoice', (message) => this.settleLeft(message));
	}

	/** Why a kind of message cannot go now; null when it would be tried. */
	private async stopped(kind: NotificationKind): Promise<NotificationStop | null> {
		if (this.notifications.stoppedNow) return this.notifications.stoppedNow(kind);
		return (await this.notifications.isChannelEnabled('email', 'transactional'))
			? null
			: 'suppressed_channel_disabled';
	}

	/** Whether a reminder would be tried now: its row in Settings › Communications, and the email channel, are on. */
	async messageOn(): Promise<boolean> {
		return (await this.stopped(REMINDER_KIND)) === null;
	}

	/**
	 * Picture 18: every invoice of the order that is on credit with what is still due on it (the Tax invoice card's
	 * "Not paid yet"), and for the Credit card the one still unpaid (the earliest due) with the days its reminders go.
	 * Empty when no invoice of the order is on credit. Nothing is stored: the dues come from the order money rule's
	 * figures the caller read for this request.
	 */
	async picture(
		invoices: readonly TaxInvoice[],
		money: Pick<OrderMoney, 'dueINR' | 'worthINR'>,
		now = new Date(),
	): Promise<Pick<NonNullable<AdminOrderDetail['credit']>, 'invoices' | 'unpaid'>> {
		const issued = invoices.filter((invoice) => invoice.status === 'issued');
		const dues = invoiceDues({ dueINR: money.dueINR, worthINR: money.worthINR, invoices: issued });
		const onCredit = issued.flatMap((invoice) =>
			// `invoiceDues` answers for every invoice it is given.
			invoice.credit ? [{ invoice, dueOn: invoice.credit.dueOn, dueINR: dues.get(invoice.id) as number }] : [],
		);
		if (!onCredit.length) return {};
		const rows = onCredit.map(({ invoice, dueOn, dueINR }) => ({ invoiceId: invoice.id, dueOn, dueINR }));
		const [first] = onCredit.filter((row) => row.dueINR > 0).sort((a, b) => a.dueOn.localeCompare(b.dueOn));
		if (!first) return { invoices: rows };
		const { creditReminders } = await this.settings.get();
		const sentOn = firstSentOn(first.invoice);
		const today = istDay(now);
		// Today's own reminder, while the round has not sent it yet, then the days after today.
		const waiting = reminderToSend(first.invoice, { dueOn: first.dueOn, today }, creditReminders);
		return {
			invoices: rows,
			unpaid: {
				invoiceId: first.invoice.id,
				invoiceNumber: first.invoice.number,
				dueOn: first.dueOn,
				dueINR: first.dueINR,
				reminders: {
					// The reminders follow the first send; until someone sends the invoice none goes.
					firstSentOn: sentOn,
					next: [
						...(waiting ? [today] : []),
						...nextReminders({ dueOn: first.dueOn, sentOn, today }, creditReminders, NEXT_REMINDERS_SHOWN),
					].slice(0, NEXT_REMINDERS_SHOWN),
					overdueEveryDays: creditReminders.overdueEveryDays,
					on: await this.messageOn(),
					lastSentAt: first.invoice.reminders?.at(-1)?.at ?? null,
				},
			},
		};
	}

	/**
	 * Who a message about an order's invoice goes to. A business: its accounts contact as registered on Businesses
	 * today (the first contact with an email when the accounts contact has none), greeted by its trade name, else its
	 * legal name, exactly as its payment receipt goes; the address on the order when the business has none. Anyone
	 * else: the email and the name on the order, where every message about the order goes.
	 */
	private async recipient(order: Order): Promise<{ name: string; email: string | null }> {
		const businessId = order.buyer?.businessId ?? null;
		const business = businessId ? await this.businesses.findById(businessId) : null;
		const contact =
			business?.contacts.find((row) => row.isAccounts && row.email) ??
			business?.contacts.find((row) => !!row.email);
		return {
			name: business?.tradeName || business?.legalName || order.buyer?.name || '',
			email: contact?.email ?? order.buyer?.email ?? null,
		};
	}

	/**
	 * The order's payment link that can still be paid, when staff made one; else none. The link is built again from
	 * the request's id, as every message about a request does (`payLinkToSend`).
	 */
	private async payUrl(orderId: string, now: Date): Promise<string> {
		const live = (await this.requests.listByOrder(orderId)).find(
			(request) => request.status === 'active' && Date.parse(request.expiresAt) > now.getTime(),
		);
		if (!live) return '';
		return (await payLinkToSend(new PayLinks(this.config), this.requests, live)).link ?? '';
	}

	/** The invoice's PDF (the original copy) as an email's file; null when it could not be made. */
	private async file(invoice: TaxInvoice): Promise<NotificationAttachment | null> {
		try {
			const made = await this.pdf?.render(invoice, ['original']);
			return made ? { fileName: made.filename, contentType: 'application/pdf', bytes: made.pdf } : null;
		} catch (error) {
			this.logger.warn(`${invoice.number}: its PDF could not be made: ${wordsOf(error)}`);
			return null;
		}
	}

	/** How a send ended. A failed one says whether its template is missing: the provider's answer does not. */
	private async outcomeOf(kind: NotificationKind, status: NotificationResult['status']): Promise<InvoiceSendOutcome> {
		if (isStop(status)) return STOPPED[status];
		if (messageWent(status) === 'sent') return 'sent';
		const template = await this.templates.findByKey(kind.templateKey, kind.channel);
		return template?.emailTemplateId ? 'failed' : 'template_off';
	}

	/**
	 * Claims one message on its invoice, then sends it; the claim is given back when the message did not go, whatever
	 * stopped it. The claim and its place on the waiting list are one step. `variables` are worked out once the claim is
	 * held, so a second press works nothing out.
	 */
	private async sendClaimed(
		kind: NotificationKind & { channel: OrderNoticeChannel },
		order: Order,
		invoice: TaxInvoice,
		message: InvoiceReminder & { to: string; sentOn: string },
		file: NotificationAttachment,
		variables: () => Promise<Record<string, NotificationVariable>>,
	): Promise<InvoiceSendOutcome> {
		const { key, sentOn } = message;
		const place = `${invoice.id}:${key}:${sentOn}`;
		const id = noticeWaitingId(order.id, kind.templateKey, place);
		const sentAs = orderNoticeKey(order.id, { channel: kind.channel, template: kind.templateKey, place });
		const claimed = await this.transactions.withTransaction(async (context) => {
			if (!(await this.invoices.claimReminder(invoice.id, message, context))) return false;
			const about = { key, sentOn, sentAs };
			await this.waiting.keep({ id, kind: 'invoice', recordId: invoice.id, about }, context);
			return true;
		});
		if (!claimed) return 'already_sent';
		let outcome: InvoiceSendOutcome = 'failed';
		try {
			const result = await this.notifications.send({
				...kind,
				destination: message.to,
				variables: await variables(),
				...(order.userId ? { userId: order.userId } : {}),
				idempotencyKey: sentAs,
				attachments: [file],
			});
			outcome = await this.outcomeOf(kind, result.status);
		} catch (error) {
			this.logger.warn(`${kind.templateKey} ${key} for ${invoice.number} not sent: ${wordsOf(error)}`);
		}
		if (outcome !== 'sent') await this.invoices.releaseReminder(invoice.id, { key, sentOn });
		await this.waiting.done(id);
		return outcome;
	}

	/**
	 * A claim whose server stopped before it knew what became of the email. It stands only when the email went; else it is
	 * given back, so the invoice says again that it was not sent, a reminder goes with the next round, and the button
	 * sends it at once. Nothing is sent from here: what is due and the sending hours are the round's to look at again.
	 */
	private async settleLeft({ recordId, about }: WaitingMessage): Promise<WaitingMessageOutcome> {
		const sentAs = String(about['sentAs']);
		const { [sentAs]: status } = await this.outcomes.statusesOf([sentAs]);
		if (!status || messageWent(status) !== 'sent')
			await this.invoices.releaseReminder(recordId, {
				key: String(about['key']),
				sentOn: String(about['sentOn']),
			});
		return 'done';
	}

	/**
	 * Sends one reminder for an invoice on credit with `dueINR` still due on it. `by`: who pressed "Send a reminder
	 * now"; null for the timed round.
	 */
	async send(
		order: Order,
		invoice: TaxInvoice & { credit: NonNullable<TaxInvoice['credit']> },
		dueINR: number,
		due: ReminderDue,
		by: string | null,
		now = new Date(),
	): Promise<InvoiceSendOutcome> {
		const { dueOn } = invoice.credit;
		const { name, email } = await this.recipient(order);
		if (!email) return 'no_email';
		const stop = await this.stopped(REMINDER_KIND);
		if (stop) return STOPPED[stop];
		// The email says a copy of the invoice is attached, so with no file nothing is claimed and the next round tries.
		const file = await this.file(invoice);
		if (!file) return 'no_file';
		const today = istDay(now);
		return this.sendClaimed(
			REMINDER_KIND,
			order,
			invoice,
			// `sentOn` keeps the invoice to one message a day; `to` is kept as sent (the address of that day).
			{ ...due, at: now.toISOString(), by, sentOn: today, to: email },
			file,
			async () => ({
				name,
				invoice_number: invoice.number,
				invoice_date: dayWords(invoice.date),
				order_number: order.orderNumber,
				amount: noticeMoney(dueINR, 'INR'),
				due_date: dayWords(dueOn),
				days: reminderDaysWords(dueOn, today),
				is_due_today: today === dueOn,
				is_overdue: today > dueOn,
				pay_url: await this.payUrl(order.id, now),
			}),
		);
	}

	/**
	 * "Send tax invoice": emails one tax invoice, as a PDF, to the buyer's registered email address. The first time is
	 * the invoice's first send (`first`), which its payment reminders follow; a press on a later day sends it again
	 * (`again:<day>`). One message a day for an invoice, so a second press the same day, two people pressing together
	 * or two API copies send one. `dueINR`: what is still due on the invoice when it is on credit, else null.
	 * `several`: the order has more than one tax invoice.
	 */
	async sendInvoice(
		order: Order,
		invoice: TaxInvoice,
		dueINR: number | null,
		several: boolean,
		by: string | null,
		now = new Date(),
	): Promise<InvoiceSendOutcome> {
		const { email } = await this.recipient(order);
		if (!email) return 'no_email';
		const stop = await this.stopped(INVOICE_KIND);
		if (stop) return STOPPED[stop];
		// The invoice is the message: with no file there is nothing to send, and nothing is claimed.
		const file = await this.file(invoice);
		if (!file) return 'no_file';
		const today = istDay(now);
		const again = firstSentOn(invoice) !== null;
		const credit = invoice.credit ?? null;
		const owed = dueINR ?? 0;
		const unpaid = !!credit && owed > 0;
		return this.sendClaimed(
			INVOICE_KIND,
			order,
			invoice,
			{
				key: again ? `again:${today}` : FIRST_SEND_KEY,
				stage: again ? 'again' : 'first',
				on: today,
				at: now.toISOString(),
				by,
				sentOn: today,
				to: email,
			},
			file,
			async () => ({
				order_number: order.orderNumber,
				invoice_number: invoice.number,
				invoice_date: dayWords(invoice.date),
				// The buyer's own order page; an order with no shop account (a business order) has none.
				order_url: order.userId
					? shopLink(
							this.config.media.shopOrigin,
							order.locale ?? 'en',
							`/account/order/details/${encodeURIComponent(order.orderNumber)}`,
						)
					: '',
				several_invoices: several,
				is_unpaid: unpaid,
				amount: unpaid ? noticeMoney(owed, 'INR') : '',
				credit_days: unpaid ? credit.days : '',
				due_date: unpaid ? dayWords(credit.dueOn) : '',
				pay_url: unpaid ? await this.payUrl(order.id, now) : '',
			}),
		);
	}
}
