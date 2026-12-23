import { Inject, Injectable } from '@nestjs/common';
import {
	type CompanyRepository,
	type GeneralLedgerRepository,
	type LocationRepository,
	openingGstCredit,
	EVERY_PLACE,
	type PlaceSet,
} from '@saha-textile/core-domain';

import { COMPANY_REPOSITORY, GENERAL_LEDGER_REPOSITORY, LOCATION_REPOSITORY } from '../infra/tokens';

/** The day before a `YYYY-MM-DD` day. */
const dayBefore = (day: string): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * Audit V-01 (FY 2025-26 recheck): the input-tax credit brought into the books, for the first GSTR-3B they work out.
 * Only for the books' first month: a later month with no earlier 3B here had its credit used by returns filed
 * outside the app, so nothing is assumed. With several GSTINs, only the opening lines tagged to the stores in the
 * registration's State count, because each GSTIN has its own credit ledger on the portal.
 */
@Injectable()
export class OpeningGstCredit {
	constructor(
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile' | 'listRegistrations'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'chart' | 'balancesAt'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
	) {}

	async forMonth(
		gstRegistrationId: string,
		month: string,
	): Promise<{ igst: number; cgst: number; sgst: number } | undefined> {
		const start = (await this.company.getProfile())?.booksStartOn;
		if (!start || start.slice(0, 7) !== month) return undefined;
		const registrations = await this.company.listRegistrations();
		const registration = registrations.find((r) => r.id === gstRegistrationId);
		if (!registration) return undefined;
		// One GSTIN: the whole company's books, said in so many words. Several: the locations of this one's State.
		let locationIds: PlaceSet = EVERY_PLACE;
		if (registrations.length > 1) {
			const ids = (await this.locations.list())
				.filter((l) => l.stateCode === registration.stateCode)
				.map((l) => l.id);
			if (!ids.length) return undefined;
			locationIds = { every: false, ids };
		}
		const [chart, balances] = await Promise.all([
			this.books.chart(),
			this.books.balancesAt(dayBefore(start), locationIds),
		]);
		return openingGstCredit(chart.ledgers, balances);
	}
}
