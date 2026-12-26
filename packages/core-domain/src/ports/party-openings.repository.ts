import type { PartyOpening } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** The same bill or advance of the same party is entered already (the unique index's answer). */
export class OpeningEnteredError extends Error {
	constructor() {
		super('opening_already_entered');
		this.name = 'OpeningEnteredError';
	}
}

/** The opening balances of customers and suppliers, bill by bill. */
export interface PartyOpeningRepository {
	get(id: string, context?: TransactionContext): Promise<PartyOpening | null>;
	/** Raises `OpeningEnteredError` when the party has one standing of the same side, kind and number. */
	insert(opening: PartyOpening, context: TransactionContext): Promise<void>;
	/** Saves over the version it was read at; throws `opening_changed` when someone else saved it first. */
	save(opening: PartyOpening, expectedVersion: number, context: TransactionContext): Promise<PartyOpening>;
	/** A business's, both sides and those undone too, by day and number. Joins a transaction when one is given. */
	forBusiness(businessId: string, context?: TransactionContext): Promise<PartyOpening[]>;
	/** Every supplier's opening bill that stands, settled or not. */
	standingPayables(): Promise<PartyOpening[]>;
	/** Those that break up a balance an import brought in, and stand. */
	fromImports(context?: TransactionContext): Promise<PartyOpening[]>;
}
