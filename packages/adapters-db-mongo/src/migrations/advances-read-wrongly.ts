import type { ChartOfAccounts, JournalVoucher, OrderPayment } from '@saha-textile/contracts';
import {
	advanceMoved,
	advanceReadWrongly,
	isOwedAgain,
	orderAdvanceKeys,
	resolveRole,
	type AdvanceStep,
	type OrderAdvanceDocuments,
} from '@saha-textile/core-domain';

import { JournalVoucherModel } from '../models/ledger.model';
import { PaymentModel } from '../models/orders-build.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { MongoGiftCardRepository } from '../repositories/gift-card.repository';
import { MongoGeneralLedgerRepository, MongoTaxInvoiceRepository } from '../repositories/ledger.repository';
import { MongoAdminOrderRepository, MongoOrderPaymentRepository } from '../repositories/orders-build.repository';
import { MongoPaymentDisputeRepository } from '../repositories/payment-dispute.repository';
import { MongoDebitNoteRepository, MongoRefundVoucherRepository } from '../repositories/returns.repository';

/** The one ledger playing a role; null when none, or several, does. */
export const roleLedger = (chart: ChartOfAccounts, role: string): string | null => {
	try {
		return resolveRole(chart.ledgers, role).id;
	} catch {
		return null;
	}
};
export const rupees = (paise: number): string => `₹${(paise / 100).toFixed(2)}`;

/** An order's number, its payments, and every document whose entry moves its Customer advance. */
export async function advanceDocumentsOf(
	orderId: string,
): Promise<Omit<OrderAdvanceDocuments, 'payments'> & { orderNumber: string; payments: OrderPayment[] }> {
	const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);
	const order = await new MongoAdminOrderRepository().findById(orderId);
	return {
		orderId,
		orderNumber: order?.orderNumber ?? orderId,
		payments: await new MongoOrderPaymentRepository().listByOrder(orderId),
		usedOnPaymentIds: (order?.moneyLeft?.usedOn ?? []).map((use) => use.paymentId),
		invoiceIds: ids(await new MongoTaxInvoiceRepository().listForOrder(orderId)),
		refundIds: ids(await new MongoRefundVoucherRepository().listForOrder(orderId)),
		disputeIds: ids(await new MongoPaymentDisputeRepository().listForOrder(orderId)),
		debitNoteIds: ids(await new MongoDebitNoteRepository().listForOrder(orderId)),
		giftCardIds: ids(await new MongoGiftCardRepository().cardsForOrder(orderId)),
	};
}

/** An order's entries on Customer advances as the books took them, reversals included, oldest first. */
async function stepsOf(
	order: Awaited<ReturnType<typeof advanceDocumentsOf>>,
	advances: string,
	debtors: string | null,
): Promise<AdvanceStep[]> {
	const books = new MongoGeneralLedgerRepository();
	const keys = orderAdvanceKeys(order);
	const steps: (AdvanceStep & { at: string })[] = [];
	for (const { key, counts, undoneApart } of keys) {
		const entry = await books.findVoucherByKey(key);
		if (!entry) continue;
		const moved = advanceMoved(entry, counts, advances);
		const uses = key.startsWith('taxInvoice:') || key.startsWith('debitNote:');
		steps.push({
			at: entry.createdAt,
			number: entry.number,
			what: uses ? 'uses' : counts === 'net' && key.startsWith('receipt:') ? 'pays' : 'other',
			movedPaise: moved,
			toDebtorsPaise: debtors ? Math.max(0, advanceMoved(entry, 'net', debtors)) : 0,
		});
		const undo: JournalVoucher | null = entry.reversedById
			? await books.getVoucher(entry.reversedById)
			: undoneApart
				? await books.findVoucherByKey(undoneApart)
				: null;
		// The undo turns the entry's own lines round, so what it takes back is what the entry moved.
		if (undo)
			steps.push({
				at: undo.createdAt,
				number: undo.number,
				what: 'other',
				movedPaise: -moved,
				toDebtorsPaise: 0,
			});
	}
	// What a payment taken back left owed on Customers since: it is no receipt, and takes nothing.
	for (const { id } of order.payments.filter(({ state }) => state === 'void'))
		for (const entry of await books.vouchersOfSource('orderPayment', id))
			if (isOwedAgain(entry.idempotencyKey, id))
				steps.push({
					at: entry.createdAt,
					number: entry.number,
					what: 'other',
					movedPaise: advanceMoved(entry, 'net', advances),
					toDebtorsPaise: 0,
				});
	return steps.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Migration 0105 (review R2-06). A receipt on an order puts its money in Customer advances, and the order's next tax
 * invoice uses it. Until 24 Dec 2026 a receipt taken back with "Cheque bounced" or "Payment entered wrongly" was still
 * counted as held, so the invoice (or debit note) after it used money that wasn't there: Customer advances went below
 * nothing and the customer's debt is missing from Debtors. A receipt after that went to Debtors, not to the advance.
 *
 * This step adds up again, entry by entry, each order that had a receipt reversed, and names every entry that read the
 * advance wrongly, with the amount and what Customer advances still lacks for that order.
 *
 * It changes nothing: no voucher, invoice, order or month, filed or not. The GST on those papers is right; only which
 * of the two ledgers holds the amount is wrong.
 *
 * Safe to run twice: it only reads.
 */
export async function listAdvancesReadWrongly(): Promise<string> {
	const chart = await new MongoGeneralLedgerRepository().chart();
	const none = 'no invoice, debit note or receipt used an advance whose receipt had been taken back';
	const advances = roleLedger(chart, 'customer_advances');
	if (!advances) return none;
	const reversed = await JournalVoucherModel.find(
		{ 'source.type': 'orderPayment', reversedById: { $type: 'string' }, reversalOfId: null },
		{ source: 1 },
	)
		.setOptions({ strictQuery: false })
		.lean<AggregateDoc[]>()
		.exec();
	const paymentIds = reversed.map((doc) => (doc.source as { id: string }).id);
	const orderIds = (await PaymentModel.distinct('orderId', { _id: { $in: paymentIds } }).exec()) as string[];
	const debtors = roleLedger(chart, 'debtors_control');
	const said: string[] = [];
	for (const orderId of [...orderIds].sort()) {
		const order = await advanceDocumentsOf(orderId);
		const steps = await stepsOf(order, advances, debtors);
		const wrong = advanceReadWrongly(steps);
		if (!wrong.length) continue;
		const left = steps.reduce((sum, step) => sum + step.movedPaise, 0);
		said.push(
			`order ${order.orderNumber}: ${wrong.map((one) => `${one.number} by ${rupees(one.paise)}`).join(', ')}; Customer advances is short by ${rupees(Math.max(0, -left))} for it now`,
		);
	}
	if (!said.length) return none;
	return `FOR THE ACCOUNTANT: a receipt on these orders was taken back, and an entry after it still counted its money: ${said.join('. Also ')}. Post them on Accounts › Periods and locks moves what is short to Customers, where it is owed. Nothing was changed`;
}
