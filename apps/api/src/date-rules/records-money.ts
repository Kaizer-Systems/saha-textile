import { Inject, Injectable } from '@nestjs/common';
import type {
	CreditNote,
	MONEY_DATE_FIELDS,
	Order,
	OrderPayment,
	PaymentDispute,
	RefundVoucher,
	Shipment,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type BusinessRepository,
	type CreditNoteRepository,
	type DateRecordFacts,
	type OrderPaymentRepository,
	type PaymentDisputeRepository,
	type RefundVoucherRepository,
	type ShipmentRepository,
} from '@saha-textile/core-domain';

import {
	ADMIN_ORDER_REPOSITORY,
	BUSINESS_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYMENT_DISPUTE_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	SHIPMENT_REPOSITORY,
} from '../infra/tokens';
import type { DateReader } from './date-records';

/** Money for an order comes in on or after the day the order was made (one being made now: today). */
export const paymentFacts = (order: Pick<Order, 'createdAt'>): DateRecordFacts => ({
	follows: [{ event: 'order', on: order.createdAt }],
});

/** The bank's certificate for money from abroad is made on or after the day the money came in. */
export const firaFacts = (receivedOn: string | null): DateRecordFacts => ({
	follows: [{ event: 'received', on: receivedOn }],
});

type Paid = Pick<OrderPayment, 'receivedOn' | 'recordedAt'>;
/** A payment's own day; one taken before that was kept has the day it was recorded. */
const paidOn = (payment: Paid | undefined) => payment && (payment.receivedOn ?? payment.recordedAt);

/** A refund made in PayPal follows the note or voucher it pays, and always the payment it gives back. */
export const paypalRefundFacts = (
	payment: Paid | undefined,
	pays: { note?: Pick<CreditNote, 'date'> | null; voucher?: Pick<RefundVoucher, 'date'> | null } = {},
): DateRecordFacts => ({
	follows: [
		{ event: 'credit_note', on: pays.note?.date },
		{ event: 'refund_voucher', on: pays.voucher?.date },
		{ event: 'received', on: paidOn(payment) },
	],
});

/** A dispute is opened on or after the day of the payment it is about. */
export const disputeOpenedFacts = (payment: Paid | undefined): DateRecordFacts => ({
	follows: [{ event: 'received', on: paidOn(payment) }],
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
		@Inject(REFUND_VOUCHER_REPOSITORY) vouchers: Pick<RefundVoucherRepository, 'get'>,
		@Inject(PAYMENT_DISPUTE_REPOSITORY) disputes: Pick<PaymentDisputeRepository, 'get'>,
		@Inject(SHIPMENT_REPOSITORY) shipments: Pick<ShipmentRepository, 'listByOrder'>,
	) {
		const order = async (id: string | undefined) => (id ? orders.findById(id) : null);
		const paypal = async (orderId: string) => paypalPaymentOf(await payments.listByOrder(orderId));
		const taken = { ask: ['order.payment', 'order.create'], enter: 'order.payment' } as const;
		const books = { ask: ['accounts.post'], enter: 'accounts.post' } as const;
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
				read: async ({ record }, now) => {
					const saved = record ? await order(record) : { createdAt: now.toISOString() };
					return saved && paymentFacts(saved);
				},
			},
			// The day the money came in stands in the same form, so the form itself holds the two in order.
			'payment.firaDate': {
				...taken,
				place: 'order',
				read: async ({ record }) => (record && !(await order(record)) ? null : {}),
			},
			'businessReceipt.receivedOn': {
				...taken,
				ask: ['order.payment'],
				place: null,
				// Money before any bill is an advance, so nothing but the books limits it.
				read: async ({ record }) => (record && (await businesses.findById(record)) ? {} : null),
			},
			'paypalRefund.date': {
				...books,
				place: 'order',
				// `row`: the credit note or refund voucher picked; a cancelled order's payment has none.
				read: async ({ record, row }) => {
					const saved = await order(record);
					if (!saved) return null;
					const ofOrder = <T extends { orderId: string }>(paper: T | null) =>
						paper?.orderId === saved.id ? paper : null;
					return paypalRefundFacts(await paypal(saved.id), {
						note: row ? ofOrder(await notes.get(row)) : null,
						voucher: row ? ofOrder(await vouchers.get(row)) : null,
					});
				},
			},
			'dispute.openedOn': {
				...books,
				place: 'order',
				read: async ({ record }) => {
					const saved = await order(record);
					return saved && disputeOpenedFacts(await paypal(saved.id));
				},
			},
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
		};
	}
}
