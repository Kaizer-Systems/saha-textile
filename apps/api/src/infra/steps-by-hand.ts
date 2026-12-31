import type { TransactionManagerPort } from '@saha-textile/core-domain';

/**
 * For a service made by hand (a unit test): its saves run one after the other, in no transaction. The app always wires the
 * real `TRANSACTION_MANAGER`, and a script hands it over.
 */
export const STEPS_BY_HAND: TransactionManagerPort = { withTransaction: (work) => work({}) };
