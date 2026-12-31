import { ConflictException, Inject, Injectable } from '@nestjs/common';
import {
	gstReturnTurn,
	type CashRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { savedUnlessMoved } from '../infra/saved-unless-moved';
import { CASH_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

/**
 * One GSTIN's turn between closing a return (approving it, or recording it as filed outside) and entering a paper late:
 * a paper is told which return takes it from the returns still open, and a return's figures hold every paper told so.
 * Each takes a write on one small row (`CashRepository.takeTurns`), so of two at once, in one copy of the app or two,
 * the second starts again on what the first saved.
 */
@Injectable()
export class GstReturnTurns {
	constructor(
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns' | 'turnsTaken'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	/** Takes the GSTIN's turn inside the transaction that issues a paper. */
	take(gstRegistrationId: string, context: TransactionContext): Promise<void> {
		return this.turns.takeTurns([gstReturnTurn(gstRegistrationId)], null, context);
	}

	/**
	 * Closes a return. `work` checks it against the books, which is too long for a transaction, and gives the save; the
	 * save is then written in the GSTIN's turn, unless a paper was entered or another return closed in between: then
	 * `work` checks again on what they saved.
	 */
	async close<T>(
		gstRegistrationId: string,
		work: () => Promise<(context: TransactionContext) => Promise<T>>,
	): Promise<T> {
		const closed = await savedUnlessMoved(this.turns, this.transactions, [gstReturnTurn(gstRegistrationId)], work);
		if (!closed) throw new ConflictException(accountsRefusal('gst_draft_changed'));
		return closed.saved;
	}
}
