import type { TransactionContext, TransactionManagerPort } from '@saha-textile/core-domain';

/** The step's transaction in a unit test: whatever is saved in a step is handed this very object. */
export const STEP: TransactionContext = { session: 'tx' };

/** Steps as a unit test runs them: the work once, with `STEP`. What a step undoes is shown on a real database. */
export const inSteps: TransactionManagerPort = { withTransaction: (work) => work(STEP) };
