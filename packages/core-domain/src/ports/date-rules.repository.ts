import type { DateRulesSettings } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** Settings › Date rules: the company's own numbers. */
export interface DateRulesRepository {
	/** The numbers as saved; the approved starting ones while nobody has saved any. */
	get(): Promise<DateRulesSettings>;
	/**
	 * Saves over the revision that was read and answers the record as saved; `StaleRevisionError` when somebody else saved
	 * first. Joins the caller's transaction when given.
	 */
	save(
		settings: DateRulesSettings,
		expectedRevision: number,
		context?: TransactionContext,
	): Promise<DateRulesSettings>;
}
