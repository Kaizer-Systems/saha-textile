import { Inject, Injectable } from '@nestjs/common';
import {
	type CompanyRepository,
	type GeneralLedgerRepository,
	type LocationRepository,
	openingGstCredit,
	EVERY_PLACE,
	type PlaceSet,
	type TaxHeads,
} from '@saha-textile/core-domain';

import { COMPANY_REPOSITORY, GENERAL_LEDGER_REPOSITORY, LOCATION_REPOSITORY } from '../infra/tokens';

/** The day before a `YYYY-MM-DD` day. */
const dayBefore = (day: string): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** What a GSTIN's first GSTR-3B here starts from. */
export interface GstOpening {
	carriedIn: TaxHeads | undefined;
	/** Credit earlier returns took back in 4(B)(2) and may still be claimed again. */
	toReclaim: TaxHeads | undefined;
	/** Nobody recorded where the credit ledger stood, or the return was recorded as filed elsewhere. */
	opening: 'unanswered' | 'filed_elsewhere' | null;
}

/**
 * Audit V-01: the credit a GSTIN's first GSTR-3B worked out here starts from. It is the electronic credit ledger's
 * balance after the last return filed elsewhere, as a person recorded it from the portal (`GstRegistration.openingCredit`),
 * or nil when no return was filed before. Until it is recorded the return is worked out with the Input ledgers'
 * balances on the eve of the books and can't be approved: those balances still hold the last outside month's credit when
 * the opening trial balance was taken before that month's set-off, and it would count twice.
 *
 * With several GSTINs, only the opening lines tagged to the stores in the registration's State count, because each GSTIN
 * has its own credit ledger on the portal.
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

	/** What the first return over these months (one, or a quarter's three) starts from. */
	async forFirst(gstRegistrationId: string, months: readonly string[]): Promise<GstOpening> {
		const record = (await this.company.listRegistrations()).find((r) => r.id === gstRegistrationId)?.openingCredit;
		if (record) {
			if (record.lastPeriod && record.lastPeriod >= (months[0] as string))
				return { carriedIn: undefined, toReclaim: undefined, opening: 'filed_elsewhere' };
			return { carriedIn: record.credit, toReclaim: record.toReclaim, opening: null };
		}
		for (const month of months) {
			const eve = await this.forMonth(gstRegistrationId, month);
			if (eve) return { carriedIn: eve.credit, toReclaim: undefined, opening: 'unanswered' };
		}
		return { carriedIn: undefined, toReclaim: undefined, opening: 'unanswered' };
	}

	/** The Input ledgers on the eve of the books, and that day, when the books start in the month; else undefined. */
	async forMonth(gstRegistrationId: string, month: string): Promise<{ credit: TaxHeads; on: string } | undefined> {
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
		const on = dayBefore(start);
		const [chart, balances] = await Promise.all([this.books.chart(), this.books.balancesAt(on, locationIds)]);
		return { credit: openingGstCredit(chart.ledgers, balances), on };
	}
}
