import { randomUUID } from 'node:crypto';

import { LedgerEntryModel, TdsReceivableModel } from '../models/index';

interface TdsRow {
	amountINR: number;
	section: string;
	receiptId?: string | null;
}

interface ReceiptRow {
	businessId: string;
	documentNumber?: string | null;
	at: string;
	by: string;
}

/**
 * F-15 (audit, 12 Dec 2026): a business receipt with TDS the customer deducted wrote only the money received to the
 * customer's account, so the account kept showing the TDS as owed while the voucher had cleared it from Debtors. Each
 * such receipt gets its TDS row now, as a receipt recorded today writes it: the receipt's own document, number and
 * moment, the section in the note. A receipt that already has one is left alone, so running it again adds nothing.
 */
export async function addReceiptTdsRows(): Promise<string> {
	const deducted = await TdsReceivableModel.find({ receiptId: { $type: 'string' } })
		.lean<TdsRow[]>()
		.exec();
	let added = 0;
	for (const tds of deducted) {
		const documentId = tds.receiptId as string;
		if (await LedgerEntryModel.exists({ documentId, kind: 'tdsDeducted' }).exec()) continue;
		const receipt = await LedgerEntryModel.findOne({ documentId, kind: 'receipt' }).lean<ReceiptRow>().exec();
		if (!receipt) continue;
		await LedgerEntryModel.create({
			_id: `led_${randomUUID()}`,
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
		added += 1;
	}
	return `${added} ${added === 1 ? 'receipt' : 'receipts'} with TDS got the row that clears it from the customer's account`;
}
