import type { LedgerEntry, Order, OrderPayment } from '@saha-textile/contracts';

import { AccountHoldService } from '../src/invoicing/account-hold.service';

/**
 * The real account service on rows kept in a list, for a test that builds its order service by hand: what an order put
 * on account, and each payment on it, writes on the business's account.
 */
export function accountHoldOn(options: {
	rows: LedgerEntry[];
	business: unknown;
	outstandingINR?: number;
	payments?: () => readonly OrderPayment[];
	orders?: (id: string) => Order | null;
}): AccountHoldService {
	return new AccountHoldService(
		{
			append: async (entry: LedgerEntry) => {
				options.rows.push(entry);
				return entry;
			},
			forDocument: async (documentId: string) => options.rows.filter((row) => row.documentId === documentId),
			balance: async () =>
				(options.outstandingINR ?? 0) + options.rows.reduce((sum, row) => sum + row.amountINR, 0),
		},
		{ findById: async () => options.business as never },
		{ findById: async (id: string) => options.orders?.(id) ?? null },
		{ listByOrder: async () => [...(options.payments?.() ?? [])] },
		{ listForOrder: async () => [] },
		{ listForOrder: async () => [] },
		{ takeTurns: async () => undefined },
	);
}
