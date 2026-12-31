import { ConflictException, Inject, Injectable } from '@nestjs/common';
import {
	booksEve,
	booksMonthTurn,
	type CashRepository,
	type CompanyRepository,
	financialYearOfDay,
	monthOf,
	OPENING_STOCK_TURN,
	type OpeningStockRepository,
	type TransactionContext,
	type TransactionManagerPort,
	type YearCloseRepository,
	yearStanding,
} from '@saha-textile/core-domain';

import { yearStartMonthOf } from '../common/company-year';
import {
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	OPENING_STOCK_REPOSITORY,
	TRANSACTION_MANAGER,
	YEAR_CLOSE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { refuse } from './purchasing-refusals';

/**
 * The day opening stock stands on: the day before the books start (owner, 26 Dec 2026). A load reads the start that is
 * in force, and follows it when it moves.
 */
@Injectable()
export class OpeningStockDays {
	constructor(
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(YEAR_CLOSE_REPOSITORY) private readonly years: Pick<YearCloseRepository, 'get'>,
		@Inject(OPENING_STOCK_REPOSITORY)
		private readonly loads: Pick<OpeningStockRepository, 'receivedBetween' | 'moveTo'>,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	/**
	 * The day the books start, for a load keyed now. Refused while none is set, since none is made up for it, and once
	 * the first year is closed or signed off: its figures no longer change.
	 */
	async start(): Promise<string> {
		const profile = await this.company.getProfile();
		const start = profile?.booksStartOn;
		if (!start)
			throw refuse(
				'opening_needs_books_start',
				'Set the day the books start in Settings › Company first: opening stock is what the shop held the day before.',
			);
		const first = await this.years.get(financialYearOfDay(start, yearStartMonthOf(profile)).label);
		if (yearStanding(first) !== 'open')
			throw refuse('opening_year_closed', 'The first year of the books is closed, so no opening stock is added.');
		return start;
	}

	/**
	 * Holds the books' start as it is until the caller's transaction ends; with the day a load stands `on`, their first
	 * year too, whose close takes that day's month as well (`LedgerService.savedUnlessPosted`).
	 */
	async hold(context: TransactionContext, on?: string): Promise<void> {
		await this.turns.takeTurns([OPENING_STOCK_TURN, ...(on ? [booksMonthTurn(monthOf(on))] : [])], null, context);
	}

	/**
	 * Refuses a start before goods a posted load says came later: those rows would lie inside the books, where goods come
	 * on a purchase entry. Rows that lay there already are not this move's doing.
	 */
	async refuseMove(current: string | null, next: string, context?: TransactionContext): Promise<void> {
		if (!current || next >= current) return;
		const count = await this.loads.receivedBetween(next, current, context);
		if (count) throw new ConflictException(accountsRefusal('books_start_opening_received', { count, from: next }));
	}

	/** Saves a profile whose books start moves, and takes the loads' day with it, in one transaction. */
	async moveWith(
		start: { from: string; to: string },
		save: (context: TransactionContext) => Promise<void>,
	): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			await this.hold(context);
			// Asked again: a load may have been posted since the person was answered.
			await this.refuseMove(start.from, start.to, context);
			await save(context);
			await this.loads.moveTo(booksEve(start.to), context);
		});
	}
}
