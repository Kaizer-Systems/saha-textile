import { randomUUID } from 'node:crypto';

import {
	type BillKeyHolder,
	type BillKeyHolderKind,
	type BillKeyRow,
	BillSeenBeforeError,
	type SupplierBillRegisterPort,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { type SupplierBillKeyDoc, SupplierBillKeyModel } from '../models/index';
import { sessionFrom } from '../transaction-manager';

const toRow = (doc: SupplierBillKeyDoc): BillKeyRow => ({
	key: doc.key,
	holder: {
		kind: doc.holderKind as BillKeyHolderKind,
		id: doc.holderId,
		parentId: doc.holderParentId,
		number: doc.holderNumber,
		paperNumber: doc.paperNumber,
	},
	claimedAt: doc.claimedAt,
});

/**
 * The register of supplier papers (core `bill-register.ts`). The unique index on `key` is the guard: two documents
 * that claim one key at the same moment end with one row, and the other's transaction ends with nothing written.
 *
 * Copied values: a row keeps its holder's kind, id, number and the supplier's number as typed. They are written in the
 * same transaction as the holder's own save, written again whenever the holder is saved through `hold`, and removed
 * in the same transaction as its cancel, void, undo, reject or delete.
 */
export class MongoSupplierBillRegister implements SupplierBillRegisterPort {
	async hold(
		holder: BillKeyHolder,
		keys: readonly string[],
		at: string,
		context?: TransactionContext,
	): Promise<void> {
		const session = sessionFrom(context);
		const mine = { holderKind: holder.kind, holderId: holder.id };
		const wanted = [...new Set(keys)];
		// One operation after another: a session takes one at a time.
		await SupplierBillKeyModel.deleteMany({ ...mine, key: { $nin: wanted } }, { session }).exec();
		const held = await SupplierBillKeyModel.find(mine)
			.session(session ?? null)
			.lean<SupplierBillKeyDoc[]>()
			.exec();
		const copy = {
			holderParentId: holder.parentId,
			holderNumber: holder.number,
			paperNumber: holder.paperNumber,
		};
		// The holder's name and number follow it: the rows it keeps are rewritten with what it reads now.
		if (held.length) await SupplierBillKeyModel.updateMany(mine, { $set: copy }, { session }).exec();
		const have = new Set(held.map((row) => row.key));
		const fresh = wanted.filter((key) => !have.has(key));
		if (!fresh.length) return;
		try {
			await SupplierBillKeyModel.insertMany(
				fresh.map((key) => ({ _id: `sbk_${randomUUID()}`, key, ...mine, ...copy, claimedAt: at })),
				{ session },
			);
		} catch (error) {
			if ((error as { code?: number }).code === 11000) throw new BillSeenBeforeError(wanted);
			throw error;
		}
	}

	async release(holder: Pick<BillKeyHolder, 'kind' | 'id'>, context?: TransactionContext): Promise<void> {
		await SupplierBillKeyModel.deleteMany(
			{ holderKind: holder.kind, holderId: holder.id },
			{ session: sessionFrom(context) },
		).exec();
	}

	async heldByAnother(
		keys: readonly string[],
		own: Pick<BillKeyHolder, 'kind' | 'id'> | null,
	): Promise<BillKeyRow | null> {
		if (!keys.length) return null;
		const rows = await SupplierBillKeyModel.find({ key: { $in: [...keys] } })
			.sort({ claimedAt: 1 })
			.lean<SupplierBillKeyDoc[]>()
			.exec();
		const other = rows.find((row) => !own || row.holderKind !== own.kind || row.holderId !== own.id);
		return other ? toRow(other) : null;
	}
}
