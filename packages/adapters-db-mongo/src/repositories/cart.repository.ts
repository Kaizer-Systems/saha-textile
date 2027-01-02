import type { Cart } from '@saha-textile/contracts';
import { accountCartId, type CartRepository, type TransactionContext } from '@saha-textile/core-domain';

import { toCart } from '../mappers';
import { type CartDoc, CartModel } from '../models/index';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

export class MongoCartRepository implements CartRepository {
	async findById(id: string): Promise<Cart | null> {
		const doc = await CartModel.findById(id, null, { session: sessionFrom() }).lean<CartDoc>().exec();
		return doc ? toCart(doc) : null;
	}

	async findByUserId(userId: string): Promise<Cart | null> {
		const doc = await CartModel.findOne({ userId }, null, { session: sessionFrom() }).lean<CartDoc>().exec();
		return doc ? toCart(doc) : null;
	}

	async findByGuestToken(guestTokenHash: string): Promise<Cart | null> {
		const doc = await CartModel.findOne({ guestToken: guestTokenHash }, null, { session: sessionFrom() })
			.lean<CartDoc>()
			.exec();
		return doc ? toCart(doc) : null;
	}

	async save(cart: Cart, context?: TransactionContext): Promise<Cart> {
		const { id, ...rest } = cart;
		const doc = await CartModel.findByIdAndUpdate(
			id,
			{ $set: rest },
			{ upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, session: sessionFrom(context) },
		)
			.lean<CartDoc>()
			.exec();
		return toCart(doc as CartDoc);
	}

	/**
	 * The claim and the account bag's write are one transaction. The guarded delete is the claim: two requests for the
	 * same guest bag conflict on that one document, and the one the database runs again finds it gone and writes
	 * nothing. The account's bag is read in the same session, so a change made to it meanwhile is a conflict too and
	 * never an overwritten line.
	 */
	async adoptGuestCart(
		input: Parameters<CartRepository['adoptGuestCart']>[0],
		context?: TransactionContext,
	): Promise<Cart | null> {
		const session = sessionFrom(context);
		if (!session) return new MongoTransactionManager().withTransaction((own) => this.adoptGuestCart(input, own));
		const taken = await CartModel.findOneAndDelete(
			{ _id: input.guestCartId, userId: null, guestToken: input.guestTokenHash },
			{ session },
		)
			.lean<CartDoc>()
			.exec();
		const accountDoc = await CartModel.findOne({ userId: input.userId }).session(session).lean<CartDoc>().exec();
		const account = accountDoc ? toCart(accountDoc) : null;
		if (!taken) return account;
		const guest = toCart(taken);
		if (!account) {
			const { userId } = input;
			return this.save({ ...guest, id: accountCartId(userId), userId, guestToken: null }, { session });
		}
		return this.save({ ...account, lines: input.merge(account.lines, guest.lines) }, { session });
	}

	async deleteById(id: string, context?: TransactionContext): Promise<void> {
		await CartModel.deleteOne({ _id: id }, { session: sessionFrom(context) }).exec();
	}
}
