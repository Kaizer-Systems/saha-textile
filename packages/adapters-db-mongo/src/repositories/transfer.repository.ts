import { StockTransfer, TRANSFER_CHIPS, type BranchInvoice, type TransferChip } from '@saha-textile/contracts';
import {
	firstMomentAfter,
	monthEnd,
	type TransactionContext,
	type TransferRepository,
	firstMomentOf,
} from '@saha-textile/core-domain';

import type { AggregateDoc } from '../models/purchasing.model';
import { StockTransferModel } from '../models/transfer.model';
import { sessionFrom } from '../transaction-manager';

const transferOf = (doc: AggregateDoc): StockTransfer => {
	const { _id, ...rest } = doc;
	return StockTransfer.parse({ ...rest, id: _id });
};
const docOf = (transfer: StockTransfer) => {
	const { id, ...rest } = transfer;
	return { _id: id, ...rest };
};
const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CHIP_FILTERS: Record<TransferChip, Record<string, unknown>> = {
	all: {},
	requested: { status: 'requested' },
	packing: { status: 'packing' },
	in_transit: { status: 'in_transit' },
	received_short: { status: 'received_short' },
};

/** Stock transfers in MongoDB (`stockTransfers`); every write takes the caller's transaction. */
export class MongoTransferRepository implements TransferRepository {
	async insert(transfer: StockTransfer, context?: TransactionContext): Promise<void> {
		await StockTransferModel.create([docOf(transfer)], { session: sessionFrom(context) });
	}

	async get(id: string, context?: TransactionContext): Promise<StockTransfer | null> {
		const doc = await StockTransferModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? transferOf(doc) : null;
	}

	async save(transfer: StockTransfer, expectedVersion: number, context?: TransactionContext): Promise<StockTransfer> {
		const next = { ...transfer, version: expectedVersion + 1 };
		const result = await StockTransferModel.replaceOne(
			{ _id: transfer.id, version: expectedVersion },
			docOf(next),
			{
				session: sessionFrom(context),
			},
		).exec();
		if (result.matchedCount === 0) throw new Error('transfer_changed');
		return next;
	}

	async list(query: Parameters<TransferRepository['list']>[0]) {
		const re = query.search ? new RegExp(escapeRegex(query.search), 'i') : null;
		const base: Record<string, unknown> = {
			createdAt: { $gte: firstMomentOf(query.from), $lt: firstMomentAfter(query.to) },
			...(query.locationIds
				? {
						$or: [
							{ fromLocationId: { $in: [...query.locationIds] } },
							{ toLocationId: { $in: [...query.locationIds] } },
						],
					}
				: {}),
			...(re
				? {
						$and: [
							{
								$or: [
									{ number: re },
									{ challanNumber: re },
									{ 'lines.sku': re },
									{ 'lines.title': re },
								],
							},
						],
					}
				: {}),
		};
		const [docs, total, ...counts] = await Promise.all([
			StockTransferModel.find({ ...base, ...CHIP_FILTERS[query.chip] })
				.sort({ createdAt: -1, _id: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			StockTransferModel.countDocuments({ ...base, ...CHIP_FILTERS[query.chip] }).exec(),
			...TRANSFER_CHIPS.map((chip) =>
				StockTransferModel.countDocuments({ ...base, ...CHIP_FILTERS[chip] }).exec(),
			),
		]);
		return {
			items: docs.map(transferOf),
			total,
			counts: Object.fromEntries(TRANSFER_CHIPS.map((chip, i) => [chip, counts[i] as number])) as Record<
				TransferChip,
				number
			>,
		};
	}

	async inTransit(variantIds: readonly string[]): Promise<Record<string, number>> {
		if (!variantIds.length) return {};
		const rows = await StockTransferModel.aggregate<{ _id: string; quantity: number }>([
			{ $match: { status: 'in_transit', 'lines.variantId': { $in: [...variantIds] } } },
			{ $unwind: '$lines' },
			{ $match: { 'lines.variantId': { $in: [...variantIds] } } },
			{ $group: { _id: '$lines.variantId', quantity: { $sum: '$lines.packed' } } },
		]).exec();
		return Object.fromEntries(rows.map((row) => [row._id, row.quantity]));
	}

	async onTheWayTo(locationId: string, variantIds: readonly string[]): Promise<Record<string, number>> {
		if (!variantIds.length) return {};
		// Asked for or packing: what is asked; on the way: what was packed.
		const rows = await StockTransferModel.aggregate<{ _id: string; quantity: number }>([
			{
				$match: {
					toLocationId: locationId,
					status: { $in: ['requested', 'packing', 'in_transit'] },
					'lines.variantId': { $in: [...variantIds] },
				},
			},
			{ $unwind: '$lines' },
			{ $match: { 'lines.variantId': { $in: [...variantIds] } } },
			{
				$group: {
					_id: '$lines.variantId',
					quantity: {
						$sum: { $cond: [{ $eq: ['$status', 'in_transit'] }, '$lines.packed', '$lines.quantity'] },
					},
				},
			},
		]).exec();
		return Object.fromEntries(rows.map((row) => [row._id, row.quantity]));
	}

	async inTransitFrom(month: string): Promise<StockTransfer[]> {
		const docs = await StockTransferModel.find({
			status: 'in_transit',
			timeline: {
				$elemMatch: {
					status: 'in_transit',
					at: { $gte: firstMomentOf(`${month}-01`), $lt: firstMomentAfter(monthEnd(month)) },
				},
			},
		})
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(transferOf);
	}

	async branchInvoicesFrom(
		gstin: string,
		from: string,
		to: string,
	): Promise<Array<StockTransfer & { branchInvoice: BranchInvoice }>> {
		return this.branchInvoices('branchInvoice.fromGstin', gstin, from, to);
	}

	async branchInvoicesTo(
		gstin: string,
		from: string,
		to: string,
	): Promise<Array<StockTransfer & { branchInvoice: BranchInvoice }>> {
		return this.branchInvoices('branchInvoice.toGstin', gstin, from, to);
	}

	/** Branch invoices dated between two days whose sending or receiving GSTIN is the one given. */
	private async branchInvoices(
		side: 'branchInvoice.fromGstin' | 'branchInvoice.toGstin',
		gstin: string,
		from: string,
		to: string,
	): Promise<Array<StockTransfer & { branchInvoice: BranchInvoice }>> {
		const docs = await StockTransferModel.find({ [side]: gstin, 'branchInvoice.date': { $gte: from, $lte: to } })
			.sort({ 'branchInvoice.date': 1, number: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		// The query matched on the invoice, so every one has it.
		return docs
			.map(transferOf)
			.filter((t): t is StockTransfer & { branchInvoice: BranchInvoice } => !!t.branchInvoice);
	}
}
