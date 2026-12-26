import type { CreditNote, CreditNoteGaveBack } from '@saha-textile/contracts';
import {
	fromPaise,
	gaveBackFromEntries,
	gaveBackINR,
	keptOnAccountFrom,
	resolveRole,
	toPaise,
	type RefundEntry,
} from '@saha-textile/core-domain';

import type { AggregateDoc } from '../models/purchasing.model';
import { CreditNoteModel } from '../models/returns.model';
import { MongoGeneralLedgerRepository, MongoTaxInvoiceRepository } from '../repositories/ledger.repository';
import { MongoAdminOrderRepository, MongoOrderPaymentRepository } from '../repositories/orders-build.repository';
import { MongoCreditNoteRepository } from '../repositories/returns.repository';

const CAME_IN: ReadonlySet<string> = new Set(['received', 'partRefunded', 'refunded']);
const NAMED = 50;
const rupees = (value: number): string => `₹${value.toFixed(2)}`;

/** What a refund's entries took from Customers, by entry. */
async function entriesOf(refund: NonNullable<CreditNote['refund']>, debtors: string | null) {
	const books = new MongoGeneralLedgerRepository();
	const ids = [
		refund.voucherId,
		refund.wallet?.voucherId,
		refund.giftCard?.voucherId,
		...(refund.parts ?? []).map((part) => part.voucherId),
	].filter((id): id is string => !!id);
	const entries = new Map<string, RefundEntry>();
	for (const id of new Set(ids)) {
		const entry = await books.getVoucher(id);
		if (!entry || !debtors) continue;
		const paise = entry.lines
			.filter((line) => line.ledgerId === debtors)
			.reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);
		entries.set(id, { source: entry.source?.type ?? '', fromCustomersINR: fromPaise(Math.max(0, paise)) });
	}
	return entries;
}

/** What a note kept on a business buyer's own account moved there, where the order's papers say; else null. */
async function keptOf(note: CreditNote) {
	const payments = (await new MongoOrderPaymentRepository().listByOrder(note.orderId)).filter((payment) =>
		CAME_IN.has(payment.state),
	);
	const sum = (rows: readonly { amountINR: number }[]) =>
		fromPaise(rows.reduce((total, row) => total + toPaise(row.amountINR), 0));
	const notes = await new MongoCreditNoteRepository().listForOrder(note.orderId);
	const invoices = (await new MongoTaxInvoiceRepository().listForOrder(note.orderId)).filter(
		(invoice) => invoice.status === 'issued',
	);
	return keptOnAccountFrom({
		noteTotalINR: note.totalINR,
		onlyNote: notes.filter((other) => other.status !== 'cancelled').length === 1,
		invoicedINR: sum(invoices.map((invoice) => ({ amountINR: invoice.totalINR }))),
		receivedBeforeINR: sum(payments.filter((payment) => !!note.issuedAt && payment.recordedAt <= note.issuedAt)),
		receivedEverINR: sum(payments),
	});
}

/**
 * Migration 0115 (review R1-01 and R1-06). A credit note first lowers what its order owes, so its refund may give back
 * less than the note's total. A refund now keeps what it really gave back, by way (`refund.gaveBack`), and every reader
 * of that money counts it: what the order owes, a second return's refund, "Reverse this refund", a refund recorded in
 * PayPal, the business buyer's account. Refunds settled before kept no such amount and are read by the note's total.
 *
 * This step fills the amount for each of them whose documents prove it: the rupees each of its own entries took from
 * Customers (the money paid by hand or through a gateway, the wallet's share, the gift cards' share, a PayPal record, a
 * lost dispute), and the part set off that is written on the refund. A note kept on a business buyer's own account is
 * filled when nobody ever paid on its order (nothing moved), or when the order was fully paid before its only note (all
 * of it did). Any other is named for a person and stays read by its total, as before.
 *
 * No money, voucher, credit note, tax invoice or month changes, filed or not: only what the refund says of itself.
 *
 * Safe to run twice, and by two runners at once: a refund that has its amount is skipped, and each is written only
 * while it still has none and the note is the one that was read.
 */
export async function keepWhatCreditNoteRefundsGaveBack(): Promise<string> {
	const chart = await new MongoGeneralLedgerRepository().chart();
	let debtors: string | null = null;
	try {
		debtors = resolveRole(chart.ledgers, 'debtors_control').id;
	} catch {
		// Books with no Customers ledger yet have posted no refund either.
	}
	// The refund is part of the note's own document, not declared on its loose schema: the filter is kept by saying so.
	const docs = await CreditNoteModel.find({
		'refund.status': { $in: ['paid', 'kept'] },
		'refund.gaveBack': { $exists: false },
	})
		.setOptions({ strictQuery: false })
		.sort({ _id: 1 })
		.lean<AggregateDoc[]>()
		.exec();
	let filled = 0;
	const less: string[] = [];
	const toCheck: string[] = [];
	for (const doc of docs) {
		const note = await new MongoCreditNoteRepository().get(String(doc._id));
		if (!note?.refund) continue;
		const says = `${note.number ?? note.id} of order ${note.orderNumber}`;
		let back: CreditNoteGaveBack[] | null;
		if (note.refund.method === null) {
			// "Kept" for a buyer with no account of ours gave nothing back and reads as still due (F-17): nothing to say.
			const order = await new MongoAdminOrderRepository().findById(note.orderId);
			if (order && !order.buyer?.businessId) continue;
			back = await keptOf(note);
		} else {
			const entries = await entriesOf(note.refund, debtors);
			back = gaveBackFromEntries(note.refund, (id) => entries.get(id) ?? null);
		}
		if (!back) {
			toCheck.push(`${says} (${rupees(note.totalINR)})`);
			continue;
		}
		const saved = await CreditNoteModel.updateOne(
			{ _id: note.id, version: note.version, 'refund.gaveBack': { $exists: false } },
			{ $set: { 'refund.gaveBack': back } },
		)
			.setOptions({ strictQuery: false })
			.exec();
		if (!saved.modifiedCount) continue;
		filled += 1;
		const gave = gaveBackINR(back);
		if (toPaise(gave) !== toPaise(note.totalINR))
			less.push(`${says} gave back ${rupees(gave)} of its ${rupees(note.totalINR)}`);
	}
	const list = (rows: readonly string[]) =>
		`${rows.slice(0, NAMED).join('; ')}${rows.length > NAMED ? `; and ${rows.length - NAMED} more` : ''}`;
	const parts = [
		filled
			? `${filled === 1 ? '1 credit note refund now keeps' : `${filled} credit note refunds now keep`} what it gave back`
			: 'no settled credit note refund needed its amount',
	];
	if (less.length) parts.push(`less than the note's total, so the order's money reads rightly now: ${list(less)}`);
	if (toCheck.length)
		parts.push(
			`for a person to look at, nothing changed: the documents of these do not prove the amount, so each is still read by its total: ${list(toCheck)}`,
		);
	return parts.join('; ');
}
