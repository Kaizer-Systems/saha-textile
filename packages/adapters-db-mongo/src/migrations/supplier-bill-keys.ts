import {
	type BillKeyHolder,
	type NumberingYears,
	type SupplierPaper,
	billPhotoKeys,
	supplierPaperKeys,
} from '@saha-textile/core-domain';

import { ExpenseBillModel, FeeInvoiceModel } from '../models/bank.model';
import { ExpenseClaimModel, PettyExpenseModel } from '../models/cash.model';
import { MediaAssetModel } from '../models/media.model';
import {
	type AggregateDoc,
	LIVE_PURCHASE_ENTRY_STATUSES,
	PurchaseInvoiceModel,
	SupplierModel,
} from '../models/purchasing.model';
import { numberingYears } from '../repositories/purchasing.repository';
import { MongoSupplierBillRegister } from '../repositories/supplier-bill-register.repository';

/** A document already written that should hold keys in the register, with the moment it was written. */
interface Claim {
	holder: BillKeyHolder;
	keys: string[];
	at: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const orNull = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

const NAMES: Record<BillKeyHolder['kind'], string> = {
	purchaseEntry: 'purchase entry',
	expenseBill: 'expense bill',
	expenseBillCreditNote: "supplier's credit note",
	feeInvoice: 'fee invoice',
	pettyExpense: 'petty cash expense',
	expenseClaim: 'expense claim',
	supplierNote: "supplier's note",
	partyOpening: 'opening bill',
};
const named = (holder: BillKeyHolder): string =>
	`${NAMES[holder.kind]} ${holder.number ?? `draft ${holder.id}`}${holder.paperNumber ? ` (bill ${holder.paperNumber})` : ''}`;

/** The photo keys of each bill photo named, from the media library's own record of the file. */
async function photoKeysOf(mediaIds: readonly string[]): Promise<Map<string, string[]>> {
	const ids = [...new Set(mediaIds)];
	const assets = ids.length
		? await MediaAssetModel.find({ _id: { $in: ids } })
				.lean<Array<{ _id: string; sha256?: string | null }>>()
				.exec()
		: [];
	return new Map(assets.map((asset) => [asset._id, billPhotoKeys({ id: asset._id, sha256: asset.sha256 ?? null })]));
}

/** Every document written before the register that books a supplier's paper, oldest first. */
async function claimsAlreadyWritten(years: NumberingYears): Promise<Claim[]> {
	const paperKeys = (paper: SupplierPaper) => supplierPaperKeys(paper, years);
	const [entries, bills, invoices, petty, expenseClaims] = await Promise.all([
		PurchaseInvoiceModel.find({ status: { $in: [...LIVE_PURCHASE_ENTRY_STATUSES] } })
			.lean<AggregateDoc[]>()
			.exec(),
		ExpenseBillModel.find({ status: { $in: ['draft', 'posted'] } })
			.lean<AggregateDoc[]>()
			.exec(),
		// One with charges still to be paid made an expense bill of the same number, which holds the paper.
		FeeInvoiceModel.find({ status: 'matched', 'lines.how': { $ne: 'toBePaid' } })
			.lean<AggregateDoc[]>()
			.exec(),
		PettyExpenseModel.find({}).lean<AggregateDoc[]>().exec(),
		ExpenseClaimModel.find({ status: { $ne: 'rejected' } })
			.lean<AggregateDoc[]>()
			.exec(),
	]);
	const gstins = [
		...new Set(petty.map((row) => text((row.gst as { supplierGstin?: unknown } | null)?.supplierGstin))),
	].filter(Boolean);
	const parties = gstins.length
		? await SupplierModel.find({ gstin: { $in: gstins }, deletedAt: null })
				.lean<AggregateDoc[]>()
				.exec()
		: [];
	const partyOf = new Map(parties.map((party) => [text(party.gstin), party._id]));
	const photos = await photoKeysOf([...petty, ...expenseClaims].map((row) => text(row.billMediaId)).filter(Boolean));
	const claims: Claim[] = [];
	for (const entry of entries) {
		claims.push({
			holder: {
				kind: 'purchaseEntry',
				id: entry._id,
				parentId: null,
				number: orNull(entry.number),
				paperNumber: text(entry.billNumber),
			},
			keys: paperKeys({
				paper: 'bill',
				supplierId: text(entry.supplierId),
				supplierGstin: orNull(entry.supplierGstin),
				number: text(entry.billNumber),
				date: text(entry.billDate),
			}),
			at: text(entry.createdAt),
		});
	}
	for (const bill of bills) {
		claims.push({
			holder: {
				kind: 'expenseBill',
				id: bill._id,
				parentId: null,
				number: orNull(bill.number),
				paperNumber: text(bill.billNumber),
			},
			keys: paperKeys({
				paper: bill.againstBillId ? 'debit_note' : 'bill',
				supplierId: text(bill.supplierId),
				supplierGstin: orNull(bill.supplierGstin),
				number: text(bill.billNumber),
				date: text(bill.billDate),
			}),
			at: text(bill.createdAt),
		});
		const notes = (bill.creditNotes as Array<{ id: string; number: string; date: string }> | undefined) ?? [];
		for (const note of notes) {
			claims.push({
				holder: {
					kind: 'expenseBillCreditNote',
					id: note.id,
					parentId: bill._id,
					number: note.number,
					paperNumber: note.number,
				},
				keys: paperKeys({
					paper: 'credit_note',
					supplierId: text(bill.supplierId),
					supplierGstin: orNull(bill.supplierGstin),
					number: note.number,
					date: note.date,
				}),
				// A note carries no moment of its own: its own day, after the bills of that day.
				at: `${note.date}T23:59:59.999Z`,
			});
		}
	}
	for (const invoice of invoices) {
		claims.push({
			holder: {
				kind: 'feeInvoice',
				id: invoice._id,
				parentId: null,
				number: text(invoice.number),
				paperNumber: text(invoice.number),
			},
			keys: paperKeys({
				paper: 'bill',
				supplierId: text(invoice.supplierId),
				supplierGstin: orNull(invoice.supplierGstin),
				number: text(invoice.number),
				date: text(invoice.date),
			}),
			at: text(invoice.createdAt),
		});
	}
	for (const row of petty) {
		const gst = row.gst as { supplierGstin: string; billNumber: string; billDate: string } | null;
		claims.push({
			holder: {
				kind: 'pettyExpense',
				id: row._id,
				parentId: null,
				number: orNull(row.number),
				paperNumber: gst?.billNumber ?? '',
			},
			keys: [
				...(gst
					? paperKeys({
							paper: 'bill',
							supplierId: partyOf.get(gst.supplierGstin) ?? null,
							supplierGstin: gst.supplierGstin,
							number: gst.billNumber,
							date: gst.billDate,
						})
					: []),
				...(photos.get(text(row.billMediaId)) ?? []),
			],
			at: text(row.createdAt),
		});
	}
	for (const claim of expenseClaims) {
		claims.push({
			holder: {
				kind: 'expenseClaim',
				id: claim._id,
				parentId: null,
				number: orNull(claim.number),
				paperNumber: '',
			},
			keys: photos.get(text(claim.billMediaId)) ?? [],
			at: text(claim.createdAt),
		});
	}
	return claims.filter((claim) => claim.keys.length).sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Migration 0078. A supplier's paper is held once in the register of supplier papers (`supplierBillKeys`): the same
 * supplier, number and GST financial year, or the same bill photo, cannot stand as two documents, whichever kind they
 * are. Documents written before the register hold no key. This step gives each of them its keys, oldest first: live
 * purchase entries, expense bills that are not cancelled, the supplier's credit notes that stand on them, matched fee
 * invoices, GST bills and bill photos paid from petty cash, and the bill photos of expense claims that are not rejected.
 *
 * A document whose paper an older document already holds is a paper entered twice. It gets no key and is listed by
 * name with the document it repeats, for staff to cancel through its own Cancel, Void or credit-note undo (never in a
 * month whose GST return is filed without the correction route). Nothing else is written: no document, amount, number,
 * voucher or month changes.
 *
 * Safe to run twice: a document that holds its keys is left as it is, and the papers entered twice are listed again.
 */
export async function fillSupplierBillRegister(): Promise<string> {
	const register = new MongoSupplierBillRegister();
	const claims = await claimsAlreadyWritten(await numberingYears());
	let held = 0;
	const twice: string[] = [];
	for (const claim of claims) {
		const other = await register.heldByAnother(claim.keys, claim.holder);
		if (other) {
			twice.push(`${named(claim.holder)} repeats ${named(other.holder)}`);
			continue;
		}
		await register.hold(claim.holder, claim.keys, claim.at);
		held += 1;
	}
	const summary = `${held} ${held === 1 ? 'document holds' : 'documents hold'} their supplier papers in the register`;
	return twice.length
		? `${summary}; ${twice.length} entered twice, to be cancelled by staff: ${twice.join('; ')}`
		: `${summary}; none was entered twice`;
}
