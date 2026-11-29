import { WalletEntry, type WalletListQuery, type WalletMove } from '@saha-textile/contracts';
import type { TransactionContext, WalletRepository } from '@saha-textile/core-domain';

import type { AggregateDoc } from '../models/purchasing.model';
import { CustomerWalletModel, WalletEntryModel } from '../models/wallet.model';
import { sessionFrom } from '../transaction-manager';

const entryOf = (doc: AggregateDoc): WalletEntry => {
	const { _id, ...rest } = doc;
	return WalletEntry.parse({ ...rest, id: _id });
};

/**
 * The customer wallet in Mongo (owner, 29 Nov 2026). `apply` writes the entry first (its unique key refuses a retry), then
 * moves the balance with one conditional update that never takes it below nothing; inside the caller's transaction a
 * refusal undoes the entry too.
 */
export class MongoWalletRepository implements WalletRepository {
	async apply(move: WalletMove, context?: TransactionContext): Promise<WalletEntry> {
		const session = sessionFrom(context);
		const delta = Math.round(move.amountINR * 100);
		const { id, ...rest } = move;
		await WalletEntryModel.create([{ _id: id, ...rest, balanceAfterINR: 0 }], { session }).catch(
			(error: unknown) => {
				if ((error as { code?: number }).code === 11000)
					throw new Error('duplicate_wallet_entry', { cause: error });
				throw error;
			},
		);
		// Money held for an open dispute can't be spent: what is not held must cover a spend.
		const filter =
			delta < 0
				? {
						_id: move.customerId,
						$expr: { $gte: [{ $subtract: ['$balancePaise', { $ifNull: ['$heldPaise', 0] }] }, -delta] },
					}
				: { _id: move.customerId };
		const wallet = await CustomerWalletModel.findOneAndUpdate(
			filter,
			{ $inc: { balancePaise: delta } },
			{ new: true, upsert: delta > 0, session: session ?? null },
		)
			.lean<AggregateDoc>()
			.exec();
		if (!wallet) throw new Error('wallet_balance_short');
		const balanceAfterINR = Number(wallet['balancePaise']) / 100;
		await WalletEntryModel.updateOne({ _id: id }, { $set: { balanceAfterINR } }, { session }).exec();
		return WalletEntry.parse({ ...move, balanceAfterINR });
	}

	async balance(customerId: string, context?: TransactionContext): Promise<number> {
		const wallet = await CustomerWalletModel.findById(customerId)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return wallet ? Number(wallet['balancePaise']) / 100 : 0;
	}

	async hold(customerId: string, amountINR: number, context?: TransactionContext): Promise<number> {
		const delta = Math.round(amountINR * 100);
		const held = { $ifNull: ['$heldPaise', 0] };
		// Holding: no more than the balance not yet held. Letting go: no more than is held.
		const fits = delta >= 0 ? { $gte: [{ $subtract: ['$balancePaise', held] }, delta] } : { $gte: [held, -delta] };
		const wallet = await CustomerWalletModel.findOneAndUpdate(
			{ _id: customerId, $expr: fits },
			{ $inc: { heldPaise: delta } },
			{ new: true, session: sessionFrom(context) ?? null },
		)
			.lean<AggregateDoc>()
			.exec();
		if (!wallet) throw new Error('wallet_hold_short');
		return Number(wallet['heldPaise']) / 100;
	}

	async held(customerId: string, context?: TransactionContext): Promise<number> {
		const wallet = await CustomerWalletModel.findById(customerId)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return Number(wallet?.['heldPaise'] ?? 0) / 100;
	}

	async findByKey(key: string, context?: TransactionContext): Promise<WalletEntry | null> {
		const doc = await WalletEntryModel.findOne({ key })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? entryOf(doc) : null;
	}

	async list(customerId: string, query: WalletListQuery): Promise<{ items: WalletEntry[]; total: number }> {
		const [docs, total] = await Promise.all([
			WalletEntryModel.find({ customerId })
				.sort({ at: -1, _id: -1 })
				.skip((query.page - 1) * query.pageSize)
				.limit(query.pageSize)
				.lean<AggregateDoc[]>()
				.exec(),
			WalletEntryModel.countDocuments({ customerId }).exec(),
		]);
		return { items: docs.map(entryOf), total };
	}

	async listForOrder(orderId: string): Promise<WalletEntry[]> {
		const docs = await WalletEntryModel.find({ orderId }).sort({ at: 1, _id: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(entryOf);
	}
}
