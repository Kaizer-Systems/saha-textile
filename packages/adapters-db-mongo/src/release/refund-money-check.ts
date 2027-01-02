import { randomUUID } from 'node:crypto';

import { AuditLog, type CreditNote } from '@saha-textile/contracts';
import { gaveBackINR, noteGaveBack, type ReleaseStep } from '@saha-textile/core-domain';

import { OrderModel } from '../models/index';
import { PaymentModel } from '../models/orders-build.model';
import { PaymentDisputeModel } from '../models/payment-dispute.model';
import { CreditNoteModel, RefundVoucherModel } from '../models/returns.model';
import { MongoAuditLogRepository } from '../repositories/governance.repository';

/** What is wrong with one order's refunds, for a person to put right. */
export type RefundMoneyFault =
	/** Refund vouchers and credit note refunds add up to more than the order's payments. */
	| 'refunded_more_than_paid'
	/** One payment's refund vouchers add up to more than the payment. */
	| 'payment_refunded_more_than_paid'
	/** A payment reads as refunded (in whole or part) with no refund voucher, credit note refund or lost dispute. */
	| 'refunded_without_voucher'
	/** A cancelled order still holds a received payment with money left and no refund voucher for it. */
	| 'cancelled_with_money_and_no_voucher';

export interface RefundMoneyRow {
	orderId: string;
	orderNumber: string | null;
	fault: RefundMoneyFault;
	paymentId: string | null;
	paidINR: number;
	refundedINR: number;
}

/** How many rows the release's own words name; the audit rows hold every one. */
const NAMED = 20;
const CAME_IN = ['received', 'partRefunded', 'refunded'];
const paise = (value: unknown): number => Math.round((typeof value === 'number' ? value : 0) * 100);

interface PaymentRow {
	_id: string;
	orderId: string;
	state: string;
	amountINR: number;
	refundedINR?: number;
	receiptNumber?: string | null;
}

const NOTE_MONEY = { orderId: 1, totalINR: 1, debitNoteId: 1, status: 1, refund: 1 };
type NoteRow = Pick<CreditNote, 'orderId' | 'totalINR' | 'debitNoteId' | 'status' | 'refund'>;

/**
 * The money one credit note's refund paid back, in paise. A refund settled before its amount was kept, whose documents
 * do not prove it (release step 0115), is read by the note's total while the note stands.
 */
function notePaidBack(note: NoteRow): number {
	const back = noteGaveBack(note.refund);
	if (!back) return note.status === 'issued' && !note.debitNoteId ? paise(note.totalINR) : 0;
	return paise(gaveBackINR(back.filter((one) => one.way !== 'account' && one.way !== 'set_off')));
}

/**
 * Orders whose refunds do not tie with their payments (audit verdict, 23 Dec 2026: A-38, A-76, RR-01, RR-02). Reads
 * only: nothing is changed, no posted document is touched. Each row is for the accountant: a refund paid twice is taken
 * back from the buyer or written off through the books; a refund with no voucher gets one from the order's page.
 */
export async function refundMoneyFaults(): Promise<RefundMoneyRow[]> {
	const vouchers = await RefundVoucherModel.find(
		{},
		{ paymentId: 1, orderId: 1, amountINR: 1, chargeINR: 1, status: 1 },
	)
		.lean<{ paymentId: string; orderId: string; amountINR: number; chargeINR?: number; status: string }[]>()
		.exec();
	// What each credit note's refund really gave back: a note undone since too, whose money did go. Money kept on a
	// business buyer's own account, or set off against their other invoices, is no refund.
	const notes = (
		await CreditNoteModel.find({ 'refund.status': { $in: ['paid', 'due'] } }, NOTE_MONEY)
			.setOptions({ strictQuery: false })
			.lean<NoteRow[]>()
			.exec()
	)
		.map((note) => ({ orderId: note.orderId, paise: notePaidBack(note) }))
		.filter((note) => note.paise > 0);
	const lost = await PaymentDisputeModel.find({ status: 'lost' }, { paymentId: 1 })
		.lean<{ paymentId: string }[]>()
		.exec();
	const orderIds = new Set<string>([...vouchers.map((v) => v.orderId), ...notes.map((n) => n.orderId)]);
	const cancelled = await OrderModel.find({ status: 'cancelled' }, { _id: 1 }).lean<{ _id: string }[]>().exec();
	for (const order of cancelled) orderIds.add(String(order._id));
	const refundedPayments = await PaymentModel.find(
		{ $or: [{ state: 'refunded' }, { refundedINR: { $gt: 0 } }] },
		{ orderId: 1 },
	)
		.lean<{ orderId: string }[]>()
		.exec();
	for (const payment of refundedPayments) orderIds.add(payment.orderId);

	const byPayment = new Map<string, number>();
	const byOrder = new Map<string, number>();
	for (const voucher of vouchers) {
		const amount = paise(voucher.amountINR) + paise(voucher.chargeINR);
		byPayment.set(voucher.paymentId, (byPayment.get(voucher.paymentId) ?? 0) + amount);
		byOrder.set(voucher.orderId, (byOrder.get(voucher.orderId) ?? 0) + amount);
	}
	const notesByOrder = new Map<string, number>();
	for (const note of notes) notesByOrder.set(note.orderId, (notesByOrder.get(note.orderId) ?? 0) + note.paise);
	const disputed = new Set(lost.map((dispute) => dispute.paymentId));
	const cancelledIds = new Set(cancelled.map((order) => String(order._id)));

	const rows: RefundMoneyRow[] = [];
	for (const orderId of [...orderIds].sort()) {
		const payments = await PaymentModel.find({ orderId, state: { $in: CAME_IN } })
			.lean<PaymentRow[]>()
			.exec();
		if (!payments.length) continue;
		const order = await OrderModel.findById(orderId, { orderNumber: 1 }).lean<{ orderNumber?: string }>().exec();
		const orderNumber = order?.orderNumber ?? null;
		const paid = payments.reduce((sum, payment) => sum + paise(payment.amountINR), 0);
		const back = (byOrder.get(orderId) ?? 0) + (notesByOrder.get(orderId) ?? 0);
		const row = (fault: RefundMoneyFault, paymentId: string | null, paidPaise: number, refunded: number) =>
			rows.push({
				orderId,
				orderNumber,
				fault,
				paymentId,
				paidINR: paidPaise / 100,
				refundedINR: refunded / 100,
			});
		if (back > paid) row('refunded_more_than_paid', null, paid, back);
		for (const payment of payments) {
			const amount = paise(payment.amountINR);
			const onVouchers = byPayment.get(payment._id) ?? 0;
			const says = payment.state === 'refunded' ? amount : paise(payment.refundedINR);
			if (onVouchers > amount) row('payment_refunded_more_than_paid', payment._id, amount, onVouchers);
			if (says > 0 && !onVouchers && !disputed.has(payment._id) && !notesByOrder.has(orderId))
				row('refunded_without_voucher', payment._id, amount, says);
			if (cancelledIds.has(orderId) && payment.receiptNumber && says < amount && onVouchers < amount)
				row('cancelled_with_money_and_no_voucher', payment._id, amount, Math.max(says, onVouchers));
		}
	}
	return rows;
}

export const REFUND_FAULT_WORDS: Record<RefundMoneyFault, string> = {
	refunded_more_than_paid: 'refunds add up to more than was paid',
	payment_refunded_more_than_paid: 'one payment was refunded more than it paid',
	refunded_without_voucher: 'a payment reads as refunded with no refund voucher',
	cancelled_with_money_and_no_voucher: 'cancelled, and a payment still has money with no refund voucher',
};

/** "ST-2612-000001: refunds add up to more than was paid (paid ₹5,550, refunded ₹7,400)" for the first twenty. */
export function describeRefundMoney(rows: readonly RefundMoneyRow[]): string {
	if (!rows.length) return 'every order’s refunds tie with its payments';
	const named = rows
		.slice(0, NAMED)
		.map(
			(row) =>
				`${row.orderNumber ?? row.orderId}: ${REFUND_FAULT_WORDS[row.fault]} (paid ₹${row.paidINR}, refunded ₹${row.refundedINR})`,
		);
	const more = rows.length > NAMED ? `; and ${rows.length - NAMED} more in Governance › Audit` : '';
	return `${rows.length} to look at, nothing changed: ${named.join('; ')}${more}`;
}

/**
 * Lists (never changes) the orders whose refunds do not tie with their payments, in the release's own words and as
 * warning rows in Governance › Audit. Runs at every release, so a fault made by an older copy still serving during the
 * switch is listed by the next one. The release never stops for them.
 */
export function refundMoneyCheckStep(clock: () => Date = () => new Date()): ReleaseStep {
	return {
		key: 'refund-money-check',
		label: 'Refunds tie with payments',
		cadence: 'every-release',
		needed: async () => ({ needed: true, reason: 'list orders whose refunds do not tie with their payments' }),
		run: async () => {
			const rows = await refundMoneyFaults();
			const audit = new MongoAuditLogRepository();
			for (const row of rows)
				await audit.append(
					AuditLog.parse({
						id: `aud_${randomUUID()}`,
						audience: 'system',
						action: 'refund.money_check',
						entityType: 'order',
						entityId: row.orderId,
						severity: 'warn',
						retentionTier: 'books',
						metadata: { ...row },
						createdAt: clock().toISOString(),
					}),
				);
			return describeRefundMoney(rows);
		},
		check: async () => ({ ok: true, detail: describeRefundMoney(await refundMoneyFaults()) }),
	};
}
