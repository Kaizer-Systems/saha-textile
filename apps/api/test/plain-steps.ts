import type { TransactionManagerPort } from '@saha-textile/core-domain';

/** Steps of a service built by hand on stores in memory: the work runs once, with nothing to undo. */
export const plainSteps: TransactionManagerPort = { withTransaction: (work) => work({}) };
