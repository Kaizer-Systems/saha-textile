import { ConflictException, Inject, Injectable } from '@nestjs/common';
import {
	closedFromMonth,
	closedUpTo,
	closeUpToPlan,
	type CompanyRepository,
	type GeneralLedgerRepository,
	istDay,
	type PeriodLockRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { COMPANY_REPOSITORY, GENERAL_LEDGER_REPOSITORY, PERIOD_LOCK_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from './accounts-refusal';
import { LedgerService } from './ledger.service';

/** What a lock set from Settings › Purchases and stock says as its reason on Accounts › Periods and locks. */
const REASON = 'Books closed up to, in Settings › Purchases and stock';

/**
 * "Books closed up to" on Settings › Purchases and stock (developer, 26 Dec 2026): the box sets the ordinary month locks
 * of purchases and stock, and reads its day from them. The day is kept nowhere else, so what is locked or opened on
 * Accounts › Periods and locks moves it too, and the two can't say different things.
 */
@Injectable()
export class ClosedUpTo {
	constructor(
		@Inject(PERIOD_LOCK_REPOSITORY) private readonly periods: Pick<PeriodLockRepository, 'list'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly books: Pick<GeneralLedgerRepository, 'postedDays'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'lockPeriods'>,
	) {}

	private async standing(now: Date, context?: TransactionContext) {
		const today = istDay(now);
		// One read after the other: `move` reads them inside the settings' own transaction (MC-04).
		const locks = await this.periods.list(context);
		const booksStartOn = (await this.company.getProfile())?.booksStartOn ?? null;
		const days = booksStartOn ? [] : (await this.books.postedDays()).map(({ first }) => first).sort();
		const first = closedFromMonth({ booksStartOn, oldestEntryOn: days[0] ?? null, locks });
		return { locks, first, today, from: closedUpTo(locks, first, today) };
	}

	/** The last day purchases and stock are both closed up to; null when the first month of the books is open. */
	async day(now = new Date()): Promise<string | null> {
		return (await this.standing(now)).from;
	}

	/**
	 * Closes both up to `to`, or opens what lies after it (null: everything), by the rules of every month lock: opening
	 * is the Administrator's, a month whose GST return is filed or whose year is closed stays shut, and an opened month
	 * locks itself again at the end of the day. `seen` is the day the person was shown: when a lock moved it meanwhile, or
	 * the page is of a version that doesn't say, nothing is changed.
	 */
	async move(
		{ seen, to }: { seen: string | null | undefined; to: string | null },
		principal: AuthenticatedPrincipal | undefined,
		context: TransactionContext,
		now = new Date(),
	): Promise<void> {
		const standing = await this.standing(now, context);
		if (standing.from !== seen) throw new ConflictException(accountsRefusal('period_lock_changed'));
		for (const { part, months, state } of closeUpToPlan({ ...standing, to }))
			await this.ledger.lockPeriods({ months, parts: [part], state, reason: REASON }, principal, context);
	}
}
