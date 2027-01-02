import type { Currency } from '@saha-textile/contracts';
import type { CurrencyRepository, TransactionContext } from '@saha-textile/core-domain';

import { toCurrency } from '../mappers';
import { type CurrencyDoc, CurrencyModel } from '../models/index';
import { sessionFrom } from '../transaction-manager';

export class MongoCurrencyRepository implements CurrencyRepository {
	async findByCode(code: string): Promise<Currency | null> {
		const doc = await CurrencyModel.findById(code).lean<CurrencyDoc>().exec();
		return doc ? toCurrency(doc) : null;
	}

	async listEnabled(): Promise<Currency[]> {
		const docs = await CurrencyModel.find({ enabled: true }).lean<CurrencyDoc[]>().exec();
		return docs.map(toCurrency);
	}

	async listAll(context?: TransactionContext): Promise<Currency[]> {
		const docs = await CurrencyModel.find()
			.session(sessionFrom(context) ?? null)
			.lean<CurrencyDoc[]>()
			.exec();
		return docs.map(toCurrency);
	}

	async upsert(currency: Currency, context?: TransactionContext): Promise<Currency> {
		const { code, ...rest } = currency;
		const doc = await CurrencyModel.findByIdAndUpdate(
			code,
			{ $set: rest },
			{ upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, session: sessionFrom(context) },
		)
			.lean<CurrencyDoc>()
			.exec();
		return toCurrency(doc as CurrencyDoc);
	}
}
