import { COMMUNICATION_USES, OrderSettings, type TaxInvoice } from '@saha-textile/contracts';
import {
	CommunicationSendGate,
	type CommunicationSwitchRepository,
	type NotificationKind,
	type NotificationMessage,
	type TaxInvoiceRepository,
} from '@saha-textile/core-domain';

import { CreditReminderRound } from '../src/admin-orders/credit-reminder-round';
import { CreditRemindersService } from '../src/admin-orders/credit-reminders.service';

/** One email handed to the mail provider. */
export interface Mailed {
	template: string;
	invoice: string;
	/** The invoice's id, the message's key and its India day, as the send key carries them. */
	key: string;
}

/** What every server shares: the invoices, the switches of Settings › Communications, and the emails that left. */
export interface SharedByServers {
	invoices: Pick<
		TaxInvoiceRepository,
		'get' | 'listForOrder' | 'listOnCredit' | 'markCreditSettled' | 'claimReminder' | 'releaseReminder'
	>;
	switches: Pick<CommunicationSwitchRepository, 'find'>;
	mailed: Mailed[];
	/** What an order still owes; its one invoice owes the same. */
	dueINR: (orderId: string) => number;
}

/**
 * One API server with the timed round of payment reminders and "Send tax invoice", as the app builds them: the real
 * round, sender and switch gate, over the starting states in contracts. Only the order, the PDF and the mail provider
 * stand outside it.
 */
export function reminderServer(shared: SharedByServers): CreditReminderRound {
	const gate = new CommunicationSendGate(COMMUNICATION_USES, shared.switches as CommunicationSwitchRepository);
	const stoppedNow = async ({ templateKey, channel }: NotificationKind) =>
		(await gate.allows(templateKey, channel)) ? null : ('suppressed_use_disabled' as const);
	const notifications = {
		stoppedNow,
		isChannelEnabled: async () => true,
		send: async (message: NotificationMessage) => {
			const stop = await stoppedNow(message);
			if (stop) return { status: stop, providerMessageId: null, outboxEntryId: 'o' };
			shared.mailed.push({
				template: message.templateKey,
				invoice: String(message.variables?.['invoice_number']),
				key: String(message.idempotencyKey),
			});
			return { status: 'sent' as const, providerMessageId: 'm', outboxEntryId: 'o' };
		},
	};
	const settings = { get: async () => OrderSettings.parse({}) };
	const orders = {
		get: async (id: string) => ({
			id,
			orderNumber: `ST-${id}`,
			status: 'delivered',
			buyer: { name: 'Nandini Boutique', email: 'accounts@example.test' },
		}),
		moneyOf: async (order: { id: string }) => ({ money: { dueINR: shared.dueINR(order.id), worthINR: 1_000 } }),
		detail: async (id: string) => ({ id }),
	};
	const reminders = new CreditRemindersService(
		shared.invoices,
		settings,
		{ findById: async () => null },
		{ listByOrder: async () => [], findById: async () => null, rekeyToken: async () => false } as never,
		notifications as never,
		{ findByKey: async () => null },
		{ media: { shopOrigin: 'https://shop.test' } } as never,
		{
			render: async (invoice: TaxInvoice) => ({ filename: `${invoice.id}.pdf`, pdf: Buffer.from('%PDF-1.7') }),
		} as never,
	);
	return new CreditReminderRound(shared.invoices, settings, orders as never, reminders);
}
