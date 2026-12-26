import { Inject, Injectable } from '@nestjs/common';
import type {
	CreditNote,
	LedgerEntry,
	MONEY_DATE_FIELDS,
	Order,
	OrderPayment,
	PaymentDispute,
	Shipment,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type BusinessRepository,
	type CreditNoteRepository,
	type DateRecordFacts,
	type LedgerRepository,
	type OrderPaymentRepository,
	type PaymentDisputeRepository,
	type ShipmentRepository,
} from '@saha-textile/core-domain';

import {
	ADMIN_ORDER_REPOSITORY,
	BUSINESS_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYMENT_DISPUTE_REPOSITORY,
	SHIPMENT_REPOSITORY,
} from '../infra/tokens';
import type { DateReader } from './date-records';

/**
 * Money for an order comes in on or after the day the order was made. One being made now (null) has no day of its own to
 * choose yet, and its money may have come in before it was keyed: a transfer of the evening before follows only the books.
 */
export const paymentFacts = (order: Pick<Order, 'createdAt'> | null): DateRecordFacts => ({
	follows: order ? [{ event: 'order', on: order.createdAt }] : [],
});

/** The bank's certificate for money from abroad is made on or after the day the money came in. */
export const firaFacts = (receivedOn: string | null): DateRecordFacts => ({
	follows: [{ event: 'received', on: receivedOn }],
});

type Paid = Pick<OrderPayment, 'receivedOn' | 'recordedAt'>;
/**
 * A refund made in PayPal, and a dispute opened there, follow the payment they are about, never a paper of ours: the
 * shop may give the money back a day or two before it writes the credit note, and the books take each on its own day
 * (ruling 33). A payment taken before its own day was kept has the day it was recorded.
 */
export const afterPaymentFacts = (payment: Paid | undefined): DateRecordFacts => ({
	follows: [{ event: 'received', on: payment && (payment.receivedOn ?? payment.recordedAt) }],
});

/** It is closed, paid back and written off on or after the day it was opened. */
export const disputeStepFacts = (dispute: Pick<PaymentDispute, 'openedOn'>): DateRecordFacts => ({
	follows: [{ event: 'dispute', on: dispute.openedOn }],
});

/** The courier pays for a parcel on or after the day it left. */
export const courierClaimFacts = (
	note: Pick<CreditNote, 'shipmentId'>,
	parcels: readonly Pick<Shipment, 'id' | 'shippedOn'>[],
): DateRecordFacts => ({
	follows: [{ event: 'shipped', on: parcels.find(({ id }) => id === note.shipmentId)?.shippedOn }],
});

/** A set-off is undone on or after its own day. One recorded before its day was kept has the day of its row. */
export const setOffUndoFacts = (row: Pick<LedgerEntry, 'setOff' | 'at'>): DateRecordFacts => ({
	follows: [{ event: 'set_off', on: row.setOff?.on ?? row.at }],
});

/** The order's payment through PayPal that went through: the one a refund made there, or a dispute, is about. */
export const paypalPaymentOf = (payments: readonly OrderPayment[]): OrderPayment | undefined =>
	payments.find(
		(p) => p.method === 'gateway' && p.gateway?.id === 'paypal' && p.state !== 'failed' && p.state !== 'void',
	);

/** The days of an order's and a customer's money. */
@Injectable()
export class MoneyDateRecords {
	readonly readers: Readonly<Record<(typeof MONEY_DATE_FIELDS)[number], DateReader>>;

	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY) orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(ORDER_PAYMENT_REPOSITORY) payments: Pick<OrderPaymentRepository, 'listByOrder'>,
		@Inject(BUSINESS_REPOSITORY) businesses: Pick<BusinessRepository, 'findById'>,
		@Inject(CREDIT_NOTE_REPOSITORY) notes: Pick<CreditNoteRepository, 'get'>,
		@Inject(PAYMENT_DISPUTE_REPOSITORY) disputes: Pick<PaymentDisputeRepository, 'get'>,
		@Inject(SHIPMENT_REPOSITORY) shipments: Pick<ShipmentRepository, 'listByOrder'>,
		@Inject(LEDGER_REPOSITORY) accounts: Pick<LedgerRepository, 'forDocument'>,
	) {
		const paypal = async (orderId: string) => paypalPaymentOf(await payments.listByOrder(orderId));
		const taken = { ask: ['order.payment', 'order.create'], enter: 'order.payment' } as const;
		const books = { ask: ['accounts.post'], enter: 'accounts.post' } as const;
		const afterPayment: DateReader = {
			...books,
			place: 'order',
			read: async ({ record }) => {
				const saved = record ? await orders.findById(record) : null;
				return saved && afterPaymentFacts(await paypal(saved.id));
			},
		};
		const disputeStep: DateReader = {
			...books,
			place: 'paymentDispute',
			read: async ({ record }) => {
				const saved = record ? await disputes.get(record) : null;
				return saved && disputeStepFacts(saved);
			},
		};
		this.readers = {
			'payment.receivedOn': {
				...taken,
				place: 'order',
				// Create order: the order is made with its payment.
				read: async ({ record }) => {
					if (!record) return paymentFacts(null);
					const saved = await orders.findById(record);
					return saved && paymentFacts(saved);
				},
			},
			// The day the money came in stands in the same form, so the form itself holds the two in order.
			'payment.firaDate': {
				...taken,
				place: 'order',
				read: async ({ record }) => (record && !(await orders.findById(record)) ? null : {}),
			},
			'businessReceipt.receivedOn': {
				...taken,
				ask: ['order.payment'],
				place: null,
				// Money before any bill is an advance, so nothing but the books limits it.
				read: async ({ record }) => (record && (await businesses.findById(record)) ? {} : null),
			},
			'paypalRefund.date': afterPayment,
			'dispute.openedOn': afterPayment,
			'dispute.closedOn': disputeStep,
			'dispute.paidBackOn': disputeStep,
			'dispute.writtenOffOn': disputeStep,
			'courierClaim.receivedOn': {
				...books,
				place: 'creditNote',
				read: async ({ record }) => {
					const note = record ? await notes.get(record) : null;
					return note && courierClaimFacts(note, await shipments.listByOrder(note.orderId));
				},
			},
			// The business is the record and the set-off its row, as on the business's page.
			'setOff.undoneOn': {
				ask: ['business.settle'],
				enter: 'business.settle',
				place: null,
				read: async ({ record, row }) => {
					const rows = row ? await accounts.forDocument(row) : [];
					const setOff = rows.find(({ businessId, kind }) => businessId === record && kind === 'setOff');
					return setOff ? setOffUndoFacts(setOff) : null;
				},
			},
		};
	}
}
