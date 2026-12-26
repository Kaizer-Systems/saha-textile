import { LedgerEntry, type Order } from '@saha-textile/contracts';
import {
	accountMoney,
	accountMoneyRow,
	chargedToAccount,
	fromPaise,
	holdLeftPaise,
	invoicedPieces,
	paymentCameIn,
	toPaise,
	undecidedLines,
} from '@saha-textile/core-domain';

import { toOrder } from '../mappers';
import { OrderModel } from '../models/index';
import { TaxInvoiceModel } from '../models/ledger.model';
import { LedgerEntryModel } from '../models/orders-build.model';
import { MongoOrderPaymentRepository } from '../repositories/orders-build.repository';
import { MongoPaymentDisputeRepository } from '../repositories/payment-dispute.repository';
import { MongoRefundVoucherRepository } from '../repositories/returns.repository';

interface InvoiceRow {
	totalINR: number;
	lines: { lineId: string; quantity: number }[];
}

/** How many orders the answer names; the rest are counted. */
const NAMED = 40;

/**
 * Migration 0117 (review R1-02, 24 Dec 2026): a business's account was lowered only by a payment typed on an order that
 * was on account already. A payment made while the order was still open, through our payment link, from the wallet or
 * from held money left the account asking for money it had, and a payment taken back on such an order never came on
 * again. Every order of a business is read with its payments, refund vouchers and lost disputes, and what each comes to
 * on the account (the same core rule the API writes by, `accountMoney`) is compared with the rows that paper has there:
 * only the difference is added.
 *
 * An order closed to account after a part payment also held too little of the credit limit (what was due, not the
 * whole order its invoices charge): while pieces still wait for their invoice, the hold is raised by what was paid
 * before, never above what is still to be invoiced.
 *
 * All of it is read from the documents themselves, so nothing is guessed. Rows are only appended: no payment, voucher,
 * invoice, order, earlier row, journal voucher or month changes. The answer names each order with the amount, so a
 * person who had corrected an account by another entry can take that entry back.
 *
 * Safe to run twice, and by two runners at once: a paper whose rows say what it comes to gets none, and each row's id is
 * made from its paper. Copied values: a row keeps its paper's number and amount as issued on purpose; a later change of
 * the paper adds its own row (`AccountHoldService.moneyFollows`).
 */
export async function bringAccountsToTheirOrdersMoney(now: () => Date = () => new Date()): Promise<string> {
	const at = now().toISOString();
	const payments = new MongoOrderPaymentRepository();
	const vouchers = new MongoRefundVoucherRepository();
	const disputes = new MongoPaymentDisputeRepository();
	const named: string[] = [];
	const append = async (entry: LedgerEntry): Promise<boolean> => {
		const { id, ...rest } = LedgerEntry.parse(entry);
		const done = await LedgerEntryModel.updateOne(
			{ _id: id },
			{ $setOnInsert: { _id: id, ...rest } },
			{ upsert: true },
		).exec();
		return done.upsertedCount > 0;
	};
	const rowsOf = async (documentId: string, businessId: string) =>
		(await LedgerEntryModel.find({ documentId, businessId }).lean().exec()).map((row) =>
			LedgerEntry.parse({ ...row, id: (row as { _id: string })._id }),
		);
	const docs = OrderModel.find({ 'buyer.businessId': { $type: 'string' } })
		.sort({ _id: 1 })
		.lean()
		.cursor();
	for await (const doc of docs) {
		const order: Order = toOrder(doc as never);
		const businessId = order.buyer?.kind === 'business' ? order.buyer.businessId : null;
		if (!businessId) continue;
		const base = {
			businessId,
			side: 'receivable' as const,
			dueOn: null,
			reversalOf: null,
			agreement: null,
			at,
			by: 'system',
		};
		const paid = await payments.listByOrder(order.id);
		const accountOrders = new Set<string>();
		for (const id of new Set(paid.flatMap((payment) => (payment.from ? [payment.from.orderId] : [])))) {
			const first = await OrderModel.findById(id).lean().exec();
			if (first && chargedToAccount(toOrder(first as never))) accountOrders.add(id);
		}
		let movedPaise = 0;
		for (const money of accountMoney({
			order,
			payments: paid,
			vouchers: await vouchers.listForOrder(order.id),
			disputes: await disputes.listForOrder(order.id),
			accountOrders,
		})) {
			const written = (await rowsOf(money.documentId, businessId)).filter(
				(row) => row.documentType === money.documentType,
			);
			const row = accountMoneyRow(money, written);
			if (row && (await append({ ...base, ...row }))) movedPaise += toPaise(row.amountINR);
		}
		const raisedPaise = await holdToRaise(order, paid, await rowsOf(order.id, businessId));
		const raised =
			raisedPaise > 0
				? await append({
						...base,
						id: `led_hold_paid_before_${order.id}`,
						kind: 'orderOnAccount',
						amountINR: fromPaise(raisedPaise),
						documentType: 'order',
						documentId: order.id,
						documentNumber: order.orderNumber,
						note: 'Paid before it went on account',
					})
				: false;
		if (movedPaise || raised)
			named.push(
				`order ${order.orderNumber}: ${[
					...(movedPaise ? [`₹${fromPaise(movedPaise).toFixed(2)} on the account`] : []),
					...(raised ? [`₹${fromPaise(raisedPaise).toFixed(2)} more held of the credit limit`] : []),
				].join(', ')}`,
			);
	}
	if (!named.length) return 'every business’s account already says what its orders’ payments come to';
	const more = named.length > NAMED ? `; and ${named.length - NAMED} more` : '';
	return `brought the accounts of ${named.length} ${named.length === 1 ? 'order' : 'orders'} to their payments: ${named.slice(0, NAMED).join('; ')}${more}`;
}

/** What an order closed to account after a part payment holds too little, in paise; 0 for every other order. */
async function holdToRaise(
	order: Order,
	paid: Awaited<ReturnType<MongoOrderPaymentRepository['listByOrder']>>,
	rows: readonly LedgerEntry[],
): Promise<number> {
	const hold = rows.find((row) => row.kind === 'orderOnAccount');
	if (!chargedToAccount(order) || order.status === 'cancelled' || !hold) return 0;
	const paidBefore = paid
		.filter((payment) => paymentCameIn(payment.state) && payment.recordedAt <= hold.at)
		.reduce((sum, payment) => sum + toPaise(payment.amountINR), 0);
	if (!paidBefore) return 0;
	const invoices = await TaxInvoiceModel.find({ orderId: order.id, status: 'issued' }).lean<InvoiceRow[]>().exec();
	if (!undecidedLines(order, invoicedPieces(invoices as never)).length) return 0;
	const toInvoice =
		toPaise(order.balance?.totalINR ?? order.totalINR) -
		invoices.reduce((sum, invoice) => sum + toPaise(invoice.totalINR), 0);
	return Math.max(0, Math.min(paidBefore, toInvoice - holdLeftPaise(rows, order.id)));
}
