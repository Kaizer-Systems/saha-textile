import type { CashMoveRequest, CashMoveStatus } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Brief 26 B5: deposits and cash moves waiting for a second person (`cashMoveRequests`). */
export interface CashMoveRepository {
	insert(request: CashMoveRequest, context?: TransactionContext): Promise<void>;
	get(id: string, context?: TransactionContext): Promise<CashMoveRequest | null>;
	/** Refused with `cash_move_changed` when someone saved it since `expectedVersion`; the version goes up by one. */
	save(request: CashMoveRequest, expectedVersion: number, context?: TransactionContext): Promise<CashMoveRequest>;
	/** Those in these states, newest first; from or to these boxes when named. */
	list(query: { statuses: readonly CashMoveStatus[]; boxIds?: readonly string[] | null }): Promise<CashMoveRequest[]>;
}
