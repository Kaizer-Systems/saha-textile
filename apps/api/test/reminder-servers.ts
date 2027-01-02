import { COMMUNICATION_USES, OrderSettings, type TaxInvoice } from '@saha-textile/contracts';
import {
	CommunicationSendGate,
	type CommunicationSwitchRepository,
	type MessageOutcomes,
	type NotificationKind,
	type NotificationMessage,
	type NotificationPort,
	type TaxInvoiceRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { CreditReminderRound } from '../src/admin-orders/credit-reminder-round';
import { CreditRemindersService } from '../src/admin-orders/credit-reminders.service';
import type { WaitingMessages } from '../src/infra/waiting-messages';
import { waitingMessagesInMemory } from './waiting-messages-copy';

/** One email handed to the mail provider. */
export interface Mailed {
	template: string;
	invoice: string;
	/** The send key: the order's id, the template, and the invoice's id with the message's key and its India day. */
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
	/** The steps and the messages of servers that share a database; in memory when left out. */
	stores?: { transactions: TransactionManagerPort; waiting: WaitingMessages; outcomes: MessageOutcomes };
	/** Who sends, when it is not the one below that only keeps what it was given in `mailed`. */
	sender?: NotificationPort;
}

const inMemory = (): NonNullable<SharedByServers['stores']> => ({
	transactions: { withTransaction: (work) => work({} as never) },
	waiting: waitingMessagesInMemory().service,
	outcomes: { statusesOf: async () => ({}) },
});

/**
 * One API server with the timed round of payment reminders and "Send tax invoice", as the app builds them: the real
 * round, sender and switch gate, over the starting states in contracts. Only the order, the PDF and the mail provider
 * stand outside it.
 */
export function reminderServer(shared: SharedByServers): CreditReminderRound {
	const gate = new CommunicationSendGate(COMMUNICATION_USES, shared.switches as CommunicationSwitchRepository);
	const stoppedNow = async ({ templateKey, channel }: NotificationKind) =>
		(await gate.allows(templateKey, channel)) ? null : ('suppressed_use_disabled' as const);
	const notifications = shared.sender ?? {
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
	const { transactions, waiting, outcomes } = shared.stores ?? inMemory();
	const reminders = new CreditRemindersService(
		shared.invoices,
		settings,
		{ findById: async () => null },
		{ listByOrder: async () => [], findById: async () => null, rekeyToken: async () => false } as never,
		notifications as never,
		{ findByKey: async () => null },
		{ media: { shopOrigin: 'https://shop.test' } } as never,
		transactions,
		waiting,
		outcomes,
		{
			render: async (invoice: TaxInvoice) => ({ filename: `${invoice.id}.pdf`, pdf: Buffer.from('%PDF-1.7') }),
		} as never,
	);
	return new CreditReminderRound(shared.invoices, settings, orders as never, reminders);
}
