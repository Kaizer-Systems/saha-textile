import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { CashRepository, TransactionContext, TransactionManagerPort } from '@saha-textile/core-domain';

import { CASH_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

/** How often a return is worked out again when something else of its GSTIN was saved meanwhile. */
const TRIES = 3;

const turnOf = (gstRegistrationId: string): string => `gst-returns:${gstRegistrationId}`;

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
		return this.turns.takeTurns([turnOf(gstRegistrationId)], null, context);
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
		const turn = turnOf(gstRegistrationId);
		for (let tried = 0; tried < TRIES; tried += 1) {
			const before = await this.turns.turnsTaken(turn);
			const save = await work();
			const closed = await this.transactions.withTransaction(async (context) => {
				if ((await this.turns.turnsTaken(turn, context)) !== before) return null;
				await this.turns.takeTurns([turn], null, context);
				return { saved: await save(context) };
			});
			if (closed) return closed.saved;
		}
		throw new ConflictException(accountsRefusal('gst_draft_changed'));
	}
}
