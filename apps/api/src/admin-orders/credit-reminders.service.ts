import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { AdminOrderDetail, InvoiceReminder, Order, TaxInvoice } from '@saha-textile/contracts';
import {
	invoiceDues,
	istDay,
	type BusinessRepository,
	type NotificationPort,
	type NotificationSendCheck,
	type NotificationVariable,
	type OrderMoney,
	type OrderSettingsRepository,
	type PaymentRequestRepository,
	type ReminderDue,
	reminderDates,
	reminderDaysWords,
	type TaxInvoiceRepository,
} from '@saha-textile/core-domain';

import { APP_CONFIG } from '../config/app-config';
import {
	BUSINESS_REPOSITORY,
	NOTIFICATION_PORT,
	ORDER_SETTINGS_REPOSITORY,
	PAYMENT_REQUEST_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
} from '../infra/tokens';
import { InvoicePdfService } from '../invoicing/invoice-pdf.service';
import { noticeMoney } from './order-notices.service';
import { payLinkToSend, PayLinks } from './pay-links';

/** The reminder's message: its template, and the row that switches it in Settings › Communications. */
export const PAYMENT_REMINDER_TEMPLATE = 'payment_reminder';
const REMINDER_KIND = { channel: 'email', category: 'transactional', templateKey: PAYMENT_REMINDER_TEMPLATE } as const;

const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** "21 Jan 2027" for a calendar day. */
const dayWords = (day: string): string => DAY.format(new Date(`${day}T00:00:00Z`));

/** What became of one reminder. */
export type ReminderOutcome =
	/** The email was handed to the provider. */
	| 'sent'
	/** Someone (another API copy, an earlier run) already has this reminder: nothing was sent now. */
	| 'already_sent'
	/** "Payment reminder" is switched off in Settings › Communications, or email is off: nothing was claimed. */
	| 'switched_off'
	/** The business has no email address on its order. */
	| 'no_email'
	/** The provider did not take it: the claim was given back, so the next run tries again. */
	| 'failed';

/**
 * Payment reminders for a tax invoice on credit (Order to Invoice brief, picture 18, approved 22 Dec 2026): what the
 * order page's Credit card says about them, and the sending of one.
 *
 * A reminder goes through the notification port as the email `payment_reminder`, with the invoice attached, under
 * its own row in Settings › Communications ("Payment reminder": email only, off until the owner switches it on, as
 * its template waits for his approval). Right with two copies and a retry: the reminder is first claimed on the
 * invoice by one guarded write (`claimReminder`, by its key), and only the caller that got the claim sends; the send
 * itself carries the same key (`idempotencyKey`), so the outbox keeps one message. A send the provider did not take
 * gives the claim back. While the message is switched off nothing is claimed, so switching it on later still sends
 * the reminder whose days it is in.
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
		/** Our pay links are worked out, never stored (`PayLinks`). */
		@Inject(APP_CONFIG) private readonly payLinkConfig: ConstructorParameters<typeof PayLinks>[0],
		@Optional() @Inject(InvoicePdfService) private readonly pdf: Pick<InvoicePdfService, 'render'> | null = null,
	) {}

	/** Whether a reminder would be tried now: its row in Settings › Communications, and the email channel, are on. */
	async messageOn(): Promise<boolean> {
		const stopped = this.notifications.stoppedNow
			? await this.notifications.stoppedNow(REMINDER_KIND)
			: (await this.notifications.isChannelEnabled('email', 'transactional'))
				? null
				: 'suppressed_channel_disabled';
		return stopped === null;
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
	): Promise<Pick<NonNullable<AdminOrderDetail['credit']>, 'invoices' | 'unpaid'>> {
		const issued = invoices.filter((invoice) => invoice.status === 'issued');
		const dues = invoiceDues({ dueINR: money.dueINR, worthINR: money.worthINR, invoices: issued });
		const onCredit = issued.flatMap((invoice) =>
			invoice.credit ? [{ invoice, dueOn: invoice.credit.dueOn, dueINR: dues.get(invoice.id) ?? 0 }] : [],
		);
		if (!onCredit.length) return {};
		const rows = onCredit.map(({ invoice, dueOn, dueINR }) => ({ invoiceId: invoice.id, dueOn, dueINR }));
		const [first] = onCredit.filter((row) => row.dueINR > 0).sort((a, b) => a.dueOn.localeCompare(b.dueOn));
		if (!first) return { invoices: rows };
		const { creditReminders } = await this.settings.get();
		return {
			invoices: rows,
			unpaid: {
				invoiceId: first.invoice.id,
				invoiceNumber: first.invoice.number,
				dueOn: first.dueOn,
				dueINR: first.dueINR,
				reminders: {
					...reminderDates(first.dueOn, creditReminders),
					on: await this.messageOn(),
					lastSentAt: first.invoice.reminders?.at(-1)?.at ?? null,
				},
			},
		};
	}

	/** The business's name as the payment receipt uses it: its trade name, else its legal name, else the buyer's. */
	private async nameOf(order: Order): Promise<string> {
		const businessId = order.buyer?.businessId ?? null;
		const business = businessId ? await this.businesses.findById(businessId) : null;
		return business?.tradeName || business?.legalName || order.buyer?.name || '';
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
		return (await payLinkToSend(new PayLinks(this.payLinkConfig), this.requests, live)).link ?? '';
	}

	/**
	 * Sends one reminder for an invoice with `dueINR` still due on it. `by`: who pressed "Send a reminder now"; null
	 * for the timed round. The claim comes first; see the class note.
	 */
	async send(
		order: Order,
		invoice: TaxInvoice,
		dueINR: number,
		due: ReminderDue,
		by: string | null,
		now = new Date(),
	): Promise<ReminderOutcome> {
		const credit = invoice.credit;
		const email = order.buyer?.email ?? null;
		if (!credit) return 'failed';
		if (!email) return 'no_email';
		if (!(await this.messageOn())) return 'switched_off';
		const reminder: InvoiceReminder = { ...due, at: now.toISOString(), by };
		if (!(await this.invoices.claimReminder(invoice.id, reminder))) return 'already_sent';
		const today = istDay(now);
		const variables: Record<string, NotificationVariable> = {
			name: await this.nameOf(order),
			invoice_number: invoice.number,
			invoice_date: dayWords(invoice.date),
			order_number: order.orderNumber,
			amount: noticeMoney(dueINR, 'INR'),
			due_date: dayWords(credit.dueOn),
			days: reminderDaysWords(credit.dueOn, today),
			is_due_today: today === credit.dueOn,
			is_overdue: today > credit.dueOn,
			pay_url: await this.payUrl(order.id, now),
		};
		try {
			// A copy of the invoice goes with it (the template's own words). A reminder never fails for want of the file.
			const file = await this.pdf?.render(invoice, ['original']).catch(() => null);
			const result = await this.notifications.send({
				...REMINDER_KIND,
				destination: email,
				variables,
				...(order.userId ? { userId: order.userId } : {}),
				idempotencyKey: `invoice:${invoice.id}:${PAYMENT_REMINDER_TEMPLATE}:${reminder.key}`,
				...(file
					? { attachments: [{ fileName: file.filename, contentType: 'application/pdf', bytes: file.pdf }] }
					: {}),
			});
			if (result.status === 'failed' || result.status.startsWith('suppressed')) {
				await this.invoices.releaseReminder(invoice.id, reminder.key);
				return result.status === 'failed' ? 'failed' : 'switched_off';
			}
			return 'sent';
		} catch (error) {
			await this.invoices.releaseReminder(invoice.id, reminder.key);
			this.logger.warn(
				`Reminder ${reminder.key} for ${invoice.number} not sent: ${error instanceof Error ? error.message : 'unknown'}`,
			);
			return 'failed';
		}
	}
}
