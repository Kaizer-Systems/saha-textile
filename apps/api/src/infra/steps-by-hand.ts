import { type CashRepository, partyFields, type TransactionManagerPort } from '@saha-textile/core-domain';

import type { DetailChangesService } from '../details/detail-changes.service';

/**
 * For a service made by hand (a unit test): its saves run one after the other, in no transaction. The app always wires the
 * real `TRANSACTION_MANAGER`, and a script hands it over.
 */
export const STEPS_BY_HAND: TransactionManagerPort = { withTransaction: (work) => work({}) };

/** The same for a turn: nobody else saves at the same moment. The app always wires the real `CASH_REPOSITORY`. */
export const TURNS_BY_HAND: Pick<CashRepository, 'takeTurns'> = { takeTurns: () => Promise.resolve() };

/** The same for details papers carry: none carries the old ones, so nothing is asked and no row is written. */
export const NO_PAPERS_BY_HAND: Pick<DetailChangesService, 'keep' | 'keepParty'> = {
	keep: ({ rows, next }) => Promise.resolve({ rows: rows && [...rows], shown: next, diffs: [], said: {} }),
	keepParty: ({ rows, is }) =>
		Promise.resolve({ rows: rows && [...rows], shown: partyFields(is), diffs: [], said: {} }),
};
