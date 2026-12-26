import { Inject, Injectable } from '@nestjs/common';
import {
	filingMonths,
	type GstRegistration,
	type PurchaseEntry,
	type PurchaseTwoPlaces,
	type PurchaseTwoPlacesQuery,
} from '@saha-textile/contracts';
import {
	annualFiledOn,
	billClaimEndsOn,
	claimPeriodOf,
	creditFromDay,
	creditReturnOf,
	type CreditReturn,
	type GstReturnRepository,
	istDay,
	lateDocumentPlan,
	type PeriodLockRepository,
	purchaseBill,
	schemeOn,
	type SupplierRepository,
	termsOn,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { DRAFT_FACTS } from '../date-rules/records-books';
import { CreditReturns } from '../gst/credit-returns';
import { gstLaw } from '../gst/gst-law-entries';
import { GST_RETURN_REPOSITORY, PERIOD_LOCK_REPOSITORY, SUPPLIER_REPOSITORY } from '../infra/tokens';
import { filedGstMonths } from '../ledger/filed-gst';
import { mayPostWhenClosed } from '../ledger/may-post';
import { PurchaseLocations } from './purchase-locations';

/**
 * The two places a supplier's bill goes (developer, 26 Dec 2026): its day in the books, and the GSTR-3B its credit is
 * claimed in. A bill entered late goes into the books on the day its goods came while that month is open, even when the
 * month's GST return is filed; its credit then waits for the next return. Said under the days while the bill is entered,
 * and on the bill afterwards. Only read here: the posting (`lateDocumentPlan`) and the returns decide.
 */
@Injectable()
export class PurchaseTwoPlacesReader {
	constructor(
		@Inject(PERIOD_LOCK_REPOSITORY) private readonly locks: Pick<PeriodLockRepository, 'list'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findById'>,
		@Inject(PurchaseLocations) private readonly places: Pick<PurchaseLocations, 'registrationAt'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'booksSetUp' | 'ruleSetEntries'>,
		@Inject(CreditReturns) private readonly claimed: Pick<CreditReturns, 'onBill'>,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'problem'>,
	) {}

	/** Of a bill being entered; null for a day the rules refuse, which its box says. */
	async before(
		query: PurchaseTwoPlacesQuery,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PurchaseTwoPlaces | null> {
		const { billDate, goodsReceivedOn, supplierId, locationId } = query;
		const how = { person: datePersonOf(principal), now };
		if (await this.dates.problem('purchase.billDate', billDate, how)) return null;
		// A draft, as its calendar has it (`BooksDateRecords`): staff write goods of any day, and posting judges how old.
		if (await this.dates.problem('purchase.goodsReceivedOn', goodsReceivedOn, { ...how, record: DRAFT_FACTS }))
			return null;
		const open = (await this.templates.booksSetUp()) && (await this.takes(goodsReceivedOn, principal, now));
		const supplier = supplierId ? await this.suppliers.findById(supplierId) : null;
		const at = locationId ? await this.places.registrationAt({ id: locationId }) : null;
		// The entry's own test (`PurchaseEntryBuilder`): a supplier under composition charges no GST, and a buyer under it
		// claims none.
		const claims = supplier?.kind === 'regular' && !!at && termsOn(at, billDate)?.kind !== 'composition';
		const credit = claims
			? await this.returnOf(at, { billDate, creditFrom: creditFromDay(billDate, goodsReceivedOn) })
			: null;
		return this.answer(open ? goodsReceivedOn : null, open, credit);
	}

	/** Of a posted bill, whose voucher is dated `postedOn`: the return that claimed it, else the next one that can. */
	async after(
		entry: PurchaseEntry,
		postedOn: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PurchaseTwoPlaces> {
		const on = postedOn === entry.goodsReceivedOn ? postedOn : null;
		const bill = purchaseBill(entry);
		// An entry from before locations came to the home registration's.
		const at = bill ? await this.places.registrationAt({ id: entry.locationId ?? '' }) : null;
		let credit: CreditReturn | null = null;
		if (bill && at) {
			const { claimedIn } = await this.claimed.onBill(entry.id);
			const month = bill.creditFrom.slice(0, 7);
			const own = claimPeriodOf(month, schemeOn(at, month));
			credit = claimedIn
				? { creditIn: claimedIn, filedMonth: claimedIn > own ? own : null }
				: await this.returnOf(at, bill);
		}
		return this.answer(on, on !== null && (await this.takes(on, principal, now)), credit);
	}

	private answer(booksOn: string | null, booksOpen: boolean, credit: CreditReturn | null): PurchaseTwoPlaces {
		return { booksOn, booksOpen, creditIn: credit?.creditIn ?? null, filedMonth: credit?.filedMonth ?? null };
	}

	/** Whether the books take a purchase on its own day: its month is open to this person, its GST return filed or not. */
	private async takes(day: string, principal: AuthenticatedPrincipal | undefined, now: Date): Promise<boolean> {
		const plan = lateDocumentPlan({
			day,
			today: istDay(now),
			part: 'purchases',
			// Goods and what is owed for them restate nothing a GST return holds; the tax is the other place.
			lines: [],
			ledgers: new Map(),
			locks: await this.locks.list(),
			filedGst: filedGstMonths(await this.filings.list()),
			mayPostWhenClosed: mayPostWhenClosed(principal),
			sourceType: 'purchaseEntry',
		});
		return plan !== null && !plan.moved;
	}

	/** The GSTIN's first GSTR-3B still to be filed that may claim the bill, by the law in force on the bill's day. */
	private async returnOf(
		at: GstRegistration,
		bill: { billDate: string; creditFrom: string },
	): Promise<CreditReturn | null> {
		const filings = await this.filings.list();
		const law = await gstLaw(this.templates);
		return creditReturnOf({
			creditFrom: bill.creditFrom,
			filed: new Set(
				filings
					.filter((f) => f.gstRegistrationId === at.id && f.returnType === 'GSTR-3B')
					.flatMap((f) => filingMonths(f)),
			),
			schemeAt: (month) => schemeOn(at, month),
			endsOn: billClaimEndsOn(bill.billDate, law, annualFiledOn(filings, at.id, law)),
		});
	}
}
