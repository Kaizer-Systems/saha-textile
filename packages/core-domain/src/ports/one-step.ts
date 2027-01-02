import type { TransactionContext, TransactionManagerPort } from './transaction-manager.port';

/** What a use case needs to save several records as one. Scripts and tests may leave it out. */
export interface OneStepDeps {
	transactions?: Pick<TransactionManagerPort, 'withTransaction'> | null;
}

/**
 * Everything `work` saves is saved whole or not at all, in the step its caller runs or in one of its own. `work` may run
 * again from its start when somebody else saved one of its records at the same moment, so it keeps nothing outside itself.
 */
export const inOneStep = <T>(
	{ transactions }: OneStepDeps,
	work: (context?: TransactionContext) => Promise<T>,
): Promise<T> => (transactions ? transactions.withTransaction(work) : work());
