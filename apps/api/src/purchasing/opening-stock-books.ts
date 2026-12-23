import { Inject, Injectable } from '@nestjs/common';
import type { OpeningStockBooksCheck } from '@saha-textile/contracts';
import {
	type CompanyRepository,
	type GeneralLedgerRepository,
	type OpeningStockRepository,
	openingStockInBooks,
	EVERY_PLACE,
} from '@saha-textile/core-domain';

import { COMPANY_REPOSITORY, GENERAL_LEDGER_REPOSITORY, OPENING_STOCK_REPOSITORY } from '../infra/tokens';

/** The day before a `YYYY-MM-DD` day. */
const dayBefore = (day: string): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * Audit F-05: opening stock is loaded on its own screen (pieces and cost layers) and its value is keyed into the books
 * through the opening balances, apart. This ties the two: every posted load at cost against Stock in hand in the books
 * at the end of the day before they start. A difference means the books' stock will not follow the pieces as they sell.
 */
@Injectable()
export class OpeningStockBooks {
	constructor(
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'chart' | 'balancesAt'>,
		@Inject(OPENING_STOCK_REPOSITORY) private readonly loads: Pick<OpeningStockRepository, 'list'>,
	) {}

	async check(): Promise<OpeningStockBooksCheck> {
		const [profile, loads] = await Promise.all([this.company.getProfile(), this.loads.list()]);
		const openingStockPaise = loads.reduce((sum, load) => sum + Math.round(load.totalValueINR * 100), 0);
		const start = profile?.booksStartOn ?? null;
		if (!start)
			return {
				booksStartOn: null,
				openingStockINR: openingStockPaise / 100,
				booksINR: null,
				differenceINR: null,
				agrees: false,
			};
		const [chart, balancesPaise] = await Promise.all([
			this.books.chart(),
			this.books.balancesAt(dayBefore(start), EVERY_PLACE),
		]);
		const { booksPaise, differencePaise, agrees } = openingStockInBooks({
			chart,
			balancesPaise,
			openingStockPaise,
		});
		return {
			booksStartOn: start,
			openingStockINR: openingStockPaise / 100,
			booksINR: booksPaise / 100,
			differenceINR: differencePaise / 100,
			agrees,
		};
	}
}
