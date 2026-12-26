import { Inject, Injectable } from '@nestjs/common';
import type { DateRulesSettings, TaxRuleEntry } from '@saha-textile/contracts';
import {
	type CompanyRepository,
	type DateFacts,
	type DateField,
	DATE_MEANING_RULES,
	type DateMeaningRule,
	type DateRulesRepository,
	financialYearSpan,
	type GstReturnRepository,
	istDay,
	type PeriodLockRepository,
	RECORDS_KEPT_SETS,
	recordsKeptFrom,
	type YearCloseRepository,
	yearStanding,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { yearStartMonthOf } from '../common/company-year';
import { BooksStartReader } from '../company/books-start';
import {
	COMPANY_REPOSITORY,
	DATE_RULES_REPOSITORY,
	GST_RETURN_REPOSITORY,
	PERIOD_LOCK_REPOSITORY,
	YEAR_CLOSE_REPOSITORY,
} from '../infra/tokens';
import { filedGstMonths } from '../ledger/filed-gst';
import type { DatePerson } from './date-person';

/**
 * The facts a date's limits are worked out from (core `dateBounds`), read at the moment they are needed: nothing is kept
 * between two requests, so every copy of the API answers alike and a month locked a minute ago counts. Only what the
 * field's rule asks for is read (a plan needs no books, an order's day no month locks), and one read after the other: a
 * route may ask inside its own transaction, whose session takes one operation at a time.
 */
@Injectable()
export class DateFactsReader {
	constructor(
		@Inject(DATE_RULES_REPOSITORY) private readonly settings: Pick<DateRulesRepository, 'get'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(BooksStartReader) private readonly books: Pick<BooksStartReader, 'booksStart'>,
		@Inject(PERIOD_LOCK_REPOSITORY) private readonly locks: Pick<PeriodLockRepository, 'list'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(YEAR_CLOSE_REPOSITORY) private readonly years: Pick<YearCloseRepository, 'list'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	async read(
		field: DateField,
		person: DatePerson | null,
		now: Date,
	): Promise<DateFacts & { settings: DateRulesSettings }> {
		const rule: DateMeaningRule = { ...DATE_MEANING_RULES[field.meaning], ...field };
		const settings = await this.settings.get();
		const profile = await this.company.getProfile();
		const yearStartMonth = yearStartMonthOf(profile);
		const facts = {
			now: now.toISOString(),
			booksStartOn: null as string | null,
			yearStartMonth,
			years: [] as DateFacts['years'],
			locks: [] as DateFacts['locks'],
			filedGst: [] as DateFacts['filedGst'],
			settings,
			// A job or a courier's message has nobody's rights to limit it.
			accountant: person?.accountant ?? true,
			mayPostWhenClosed: person?.mayPostWhenClosed ?? false,
			recordsKeptFrom: null as string | null,
		};
		// With no day set, the one the books themselves give, as a posting reads it; empty books have none, and no day is
		// too early for them.
		if (rule.floor === 'books' || rule.floor === 'books_eve')
			facts.booksStartOn = profile?.booksStartOn ?? (await this.books.booksStart()).proposed;
		if (rule.floor === 'records') {
			const law: TaxRuleEntry[] = [];
			for (const code of RECORDS_KEPT_SETS) law.push(...(await this.templates.ruleSetEntries(code)));
			facts.recordsKeptFrom = recordsKeptFrom(istDay(now), law);
		}
		if (rule.shut && rule.shut !== 'closed_year') {
			facts.locks = await this.locks.list();
			facts.filedGst = filedGstMonths(await this.filings.list());
		}
		if (rule.shut)
			facts.years = (await this.years.list()).map((record) => {
				const { from, to } = financialYearSpan(record.year, yearStartMonth);
				return { from, to, standing: yearStanding(record) };
			});
		return facts;
	}
}
