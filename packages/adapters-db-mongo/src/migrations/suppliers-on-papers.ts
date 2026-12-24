import type { SupplierOnPaper } from '@saha-textile/contracts';
import { supplierOnPaper } from '@saha-textile/core-domain';

import {
	type AggregateDoc,
	PurchaseInvoiceModel,
	PurchaseOrderModel,
	PurchaseReturnModel,
	SupplierModel,
} from '../models/purchasing.model';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const orNull = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** A purchase paper already issued, as this step reads it. */
interface IssuedPaper {
	kind: 'purchase entry' | 'purchase return' | 'purchase order';
	model: typeof PurchaseInvoiceModel;
	id: string;
	number: string;
	supplierId: string;
	/** When it was posted or sent: a supplier changed after it may print other details than the paper carried. */
	issuedAt: string;
	kept: boolean;
}

const fields = { _id: 1, number: 1, supplierId: 1, supplierOnPaper: 1, postedAt: 1, sentAt: 1, status: 1 } as const;

/** The supplier as its record stands today, read loosely (a party saved before the supplier contract still prints). */
function blockOf(doc: AggregateDoc): SupplierOnPaper {
	const address = (doc.address ?? {}) as { line?: unknown; city?: unknown; pin?: unknown };
	return supplierOnPaper(
		{
			legalName: text(doc.legalName) || text(doc.name),
			gstin: orNull(doc.gstin),
			stateCode: text(doc.stateCode),
			stateName: text(doc.stateName),
			address: { line: text(address.line), city: text(address.city), pin: text(address.pin) },
			phone: orNull(doc.phone),
			email: orNull(doc.email),
		},
		'atMigration',
	);
}

/**
 * Migration 0079. A purchase paper keeps the supplier as it was issued to them (C-04): a purchase entry when it is
 * posted, a purchase return when it is sent, a purchase order when it is first sent. Papers issued before the block
 * existed print the supplier's record as it is today. This step gives each of them the block, from the supplier's
 * record as it stands on the day it runs, marked `atMigration`, and lists the papers whose supplier was changed after
 * the paper was issued, for staff to compare with the copy the supplier holds.
 *
 * Only the block is written, and only where a paper has none: no amount, number, line, status, version or voucher
 * changes, and a block written when a paper was issued is never replaced. A paper whose supplier record is gone keeps
 * printing the name it holds and is listed.
 *
 * Safe to run twice: a paper that has its block is left as it is; the papers to compare are listed again.
 */
export async function keepSuppliersOnPapers(): Promise<string> {
	const [entries, returns, orders] = await Promise.all([
		PurchaseInvoiceModel.find({ number: { $type: 'string' } })
			.select(fields)
			.lean<AggregateDoc[]>()
			.exec(),
		PurchaseReturnModel.find({ number: { $type: 'string' } })
			.select(fields)
			.lean<AggregateDoc[]>()
			.exec(),
		PurchaseOrderModel.find({ status: { $ne: 'draft' } })
			.select(fields)
			.lean<AggregateDoc[]>()
			.exec(),
	]);
	const papers: IssuedPaper[] = [
		...entries.map((doc) => ({
			kind: 'purchase entry' as const,
			model: PurchaseInvoiceModel,
			doc,
			at: doc.postedAt,
		})),
		...returns.map((doc) => ({
			kind: 'purchase return' as const,
			model: PurchaseReturnModel,
			doc,
			at: doc.sentAt,
		})),
		// An order is issued when it is first sent; one closed or cancelled without ever being sent has no paper.
		...orders.map((doc) => ({ kind: 'purchase order' as const, model: PurchaseOrderModel, doc, at: doc.sentAt })),
	]
		.filter(({ at }) => !!text(at))
		.map(({ kind, model, doc, at }) => ({
			kind,
			model,
			id: doc._id,
			number: text(doc.number),
			supplierId: text(doc.supplierId),
			issuedAt: text(at),
			kept: !!doc.supplierOnPaper,
		}));
	const ids = [...new Set(papers.filter((paper) => !paper.kept).map((paper) => paper.supplierId))];
	const suppliers = ids.length
		? await SupplierModel.find({ _id: { $in: ids } })
				.lean<AggregateDoc[]>()
				.exec()
		: [];
	const byId = new Map(suppliers.map((doc) => [doc._id, doc]));
	let kept = 0;
	const compare: string[] = [];
	const missing: string[] = [];
	for (const paper of papers.filter((one) => !one.kept)) {
		const supplier = byId.get(paper.supplierId);
		if (!supplier) {
			missing.push(`${paper.kind} ${paper.number}`);
			continue;
		}
		// Filled only where the paper still has no block: one written at issue meanwhile is never replaced.
		const written = await paper.model.collection.updateOne(
			{ _id: paper.id, supplierOnPaper: { $exists: false } } as never,
			{ $set: { supplierOnPaper: blockOf(supplier) } },
		);
		kept += written.modifiedCount;
		const changed = text(supplier.updatedAt);
		if (changed && changed > paper.issuedAt)
			compare.push(
				`${paper.kind} ${paper.number} (issued ${paper.issuedAt.slice(0, 10)}; ${text(supplier.legalName) || text(supplier.name)} changed ${changed.slice(0, 10)})`,
			);
	}
	const parts = [`${kept} purchase ${kept === 1 ? 'paper keeps' : 'papers keep'} its supplier as on today`];
	if (compare.length)
		parts.push(
			`${compare.length} issued before their supplier was last changed, to compare with the copy the supplier holds: ${compare.join('; ')}`,
		);
	if (missing.length)
		parts.push(`${missing.length} with no supplier record, printing the name they hold: ${missing.join('; ')}`);
	return parts.join('; ');
}
