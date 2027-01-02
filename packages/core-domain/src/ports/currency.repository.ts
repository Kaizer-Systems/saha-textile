import type { Currency } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

export interface CurrencyRepository {
	findByCode(code: string): Promise<Currency | null>;
	listEnabled(): Promise<Currency[]>;
	listAll(context?: TransactionContext): Promise<Currency[]>;
	upsert(currency: Currency, context?: TransactionContext): Promise<Currency>;
}
