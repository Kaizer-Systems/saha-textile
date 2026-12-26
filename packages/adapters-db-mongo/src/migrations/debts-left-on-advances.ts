import { advanceMoved, advanceMoves, takenBackDebts } from '@saha-textile/core-domain';

import { PaymentModel } from '../models/orders-build.model';
import { MongoGeneralLedgerRepository } from '../repositories/ledger.repository';
import { advanceDocumentsOf, roleLedger, rupees } from './advances-read-wrongly';

/**
 * Migration 0137 (owner, 25 Dec 2026). A cheque that bounced, or a payment entered wrongly, after the order's tax invoice
 * had used its money left the customer's debt on Customer advances, below nothing, with nothing owed on Customers. Every
 * payment taken back moves that debt to Customers in its own step now (`BooksPostingService.owedAgain`). This names the
 * older ones that still stand, order by order, with the amount.
 *
 * What the payment had put into the advance and the advance is short of is certain: no other paper explains it, and
 * Accounts › Periods and locks › Post them books it. Anything the advance is short of beyond that is said apart, for a
 * person to look at: a receipt that never reached the books is the usual reason, and Post them posts that first.
 *
 * It changes nothing: no voucher, order, payment or month. Safe to run twice: it only reads.
 */
export async function listDebtsLeftOnAdvances(): Promise<string> {
	const none = 'no payment taken back left its debt on Customer advances';
	const books = new MongoGeneralLedgerRepository();
	const advances = roleLedger(await books.chart(), 'customer_advances');
	if (!advances) return none;
	const orderIds = (await PaymentModel.distinct('orderId', { state: 'void' }).exec()) as string[];
	const said: string[] = [];
	for (const orderId of [...orderIds].sort()) {
		const order = await advanceDocumentsOf(orderId);
		const moves = await advanceMoves(
			order,
			{
				byKey: (key) => books.findVoucherByKey(key),
				ofPayment: (paymentId) => books.vouchersOfSource('orderPayment', paymentId),
			},
			advances,
		);
		const taken: { putInPaise: number }[] = [];
		for (const payment of order.payments.filter(({ state }) => state === 'void')) {
			const entry = await books.findVoucherByKey(`receipt:${payment.id}`);
			taken.push({
				putInPaise: entry
					? Math.max(0, advanceMoved(entry, 'net', advances))
					: Math.round(payment.amountINR * 100),
			});
		}
		const owedPaise = takenBackDebts(moves, taken).reduce((sum, one) => sum + one.owedPaise, 0);
		if (!owedPaise) continue;
		const besides = -moves.reduce((sum, move) => sum + move.paise, 0) - owedPaise;
		said.push(
			`order ${order.orderNumber} ${rupees(owedPaise)}${besides ? ` (and ${rupees(besides)} short for another reason, to be looked at)` : ''}`,
		);
	}
	if (!said.length) return none;
	return `FOR THE ACCOUNTANT: a payment on these orders was taken back after its money was used, and what the customer owes again still sits on Customer advances: ${said.join('; ')}. Post them on Accounts › Periods and locks owes each again on Customers. Nothing was changed`;
}
