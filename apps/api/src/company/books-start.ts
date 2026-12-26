import { Inject, Injectable } from '@nestjs/common';
import type { BooksStartState } from '@saha-textile/contracts';
import {
	booksFactsOf,
	type CompanyRepository,
	type GeneralLedgerRepository,
	proposeBooksStart,
} from '@saha-textile/core-domain';

import { COMPANY_REPOSITORY, GENERAL_LEDGER_REPOSITORY } from '../infra/tokens';

/**
 * DT-03: the books start as it stands, with the day proposed from the books when none is set; for a day nobody has
 * confirmed yet, also the day the books themselves give, so a person confirming it sees the two side by side.
 */
export async function booksStartOf(
	company: Pick<CompanyRepository, 'getProfile'>,
	books: Pick<GeneralLedgerRepository, 'postedDays'> | null,
): Promise<BooksStartState> {
	const [profile, posted] = await Promise.all([company.getProfile(), books?.postedDays()]);
	const facts = booksFactsOf(posted ?? []);
	const set = profile?.booksStartOn ?? null;
	const confirmedAt = profile?.booksStartConfirmedAt ?? null;
	const fromBooks = proposeBooksStart(facts);
	return {
		booksStartOn: set,
		confirmedAt,
		...(set ? { proposed: set, basis: 'set' as const } : fromBooks),
		...facts,
		...(set && !confirmedAt && fromBooks.proposed ? { fromBooks: fromBooks.proposed } : {}),
	};
}

/**
 * The same answer for the date rules, read past `CompanyService`: the company's own days ask the date rules, so the
 * date rules can't stand on the company's module.
 */
@Injectable()
export class BooksStartReader {
	constructor(
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly books: Pick<GeneralLedgerRepository, 'postedDays'>,
	) {}

	booksStart(): Promise<BooksStartState> {
		return booksStartOf(this.company, this.books);
	}
}
