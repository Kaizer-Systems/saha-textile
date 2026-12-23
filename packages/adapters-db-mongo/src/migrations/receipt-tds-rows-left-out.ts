import { LedgerEntry } from '@saha-textile/contracts';

import { TdsReceivableModel } from '../models/cash.model';
import { LedgerEntryModel } from '../models/orders-build.model';

interface TdsRow {
	amountINR: number;
	section: string;
	receiptId: string;
}

interface ReceiptRow {
	businessId: string;
	documentNumber?: string | null;
	at: string;
	by: string;
}

/**
 * Migration 0064 (24 Dec 2026). Release step 0026 was to give every business receipt with TDS the row that takes the
 * TDS off the customer's account. It asked "has this receipt its TDS row?" with a filter on the row's `kind`, which
 * the account row's schema did not declare, and a filter on an undeclared path is dropped while strictQuery is on: the
 * question became "has this receipt any row?", the answer was always yes, and the step added nothing. Receipts
 * recorded before the TDS row was written with the receipt still show the TDS as owed.
 *
 * This step does what 0026 was to do, with `kind` declared: each receipt whose TDS stands (not a receipt taken back
 * as entered wrongly, whose TDS is reversed with it) and that has no TDS row gets it, as a receipt recorded today
 * writes it: the receipt's own document, number and moment, the section in the note. Only that row is added: no
 * receipt, voucher or other row changes. The books' own leg for such a receipt (TDS receivable debited, Debtors
 * credited) is posted by the API's start-up check, which follows these rows and leaves a locked or filed month to
 * the books' own rules.
 *
 * Safe to run twice, and by two runners at once: a receipt that has its TDS row is left alone, and the row's id is
 * made from its receipt (`led_tds_<receipt id>`), written only when missing. Copied values: the row keeps the
 * receipt's business, number, moment and the TDS amount and section as recorded, on purpose (a row is a record of its
 * day).
 */
export async function addReceiptTdsRowsLeftOut(): Promise<string> {
	const deducted = await TdsReceivableModel.find({ receiptId: { $type: 'string' }, reversed: { $ne: true } })
		.sort({ _id: 1 })
		.lean<TdsRow[]>()
		.exec();
	let added = 0;
	for (const tds of deducted) {
		const documentId = tds.receiptId;
		if (await LedgerEntryModel.exists({ documentId, kind: 'tdsDeducted' }).exec()) continue;
		const receipt = await LedgerEntryModel.findOne({ documentId, kind: 'receipt' }).lean<ReceiptRow>().exec();
		if (!receipt) continue;
		const { id, ...rest } = LedgerEntry.parse({
			id: `led_tds_${documentId}`,
			businessId: receipt.businessId,
			side: 'receivable',
			kind: 'tdsDeducted',
			amountINR: -tds.amountINR,
			documentType: 'receipt',
			documentId,
			documentNumber: receipt.documentNumber ?? null,
			dueOn: null,
			note: tds.section,
			reversalOf: null,
			agreement: null,
			at: receipt.at,
			by: receipt.by,
		});
		const done = await LedgerEntryModel.updateOne(
			{ _id: id },
			{ $setOnInsert: { _id: id, ...rest } },
			{ upsert: true },
		).exec();
		added += done.upsertedCount;
	}
	return added
		? `${added} ${added === 1 ? 'receipt' : 'receipts'} with TDS got the row that clears it from the customer's account (release step 0026 had added none); the books take their TDS leg at the API's next start`
		: 'every business receipt with TDS has its row on the customer account';
}
