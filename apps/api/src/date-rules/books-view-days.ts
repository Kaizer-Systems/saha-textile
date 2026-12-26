import { Inject, Injectable } from '@nestjs/common';
import type { GeneralLedgerRepository } from '@saha-textile/core-domain';

import { GENERAL_LEDGER_REPOSITORY } from '../infra/tokens';
import type { DayChecks } from './check-day';
import { DateRulesService } from './date-rules.service';
import { viewedBooks } from './records-books';

/**
 * A day the books are only looked at on (a trial balance, a bank's reconciliation): nothing after today, and nothing
 * before the books' eve unless an older entry stands. Nobody's rights limit it further.
 */
@Injectable()
export class BooksViewDays {
	constructor(
		@Inject(DateRulesService) private readonly dates: DayChecks,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly books: Pick<GeneralLedgerRepository, 'postedDays'>,
	) {}

	/** `path`: what the route calls the day. */
	async check(day: string, path: string, now = new Date()): Promise<void> {
		const record = await viewedBooks(this.books);
		await this.dates.check('booksView.asAt', day, { person: null, now, record, path });
	}
}
