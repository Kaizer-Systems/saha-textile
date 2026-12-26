import { Inject, Injectable } from '@nestjs/common';
import type { DateBoundsQuery, DateFieldId, PermissionCode } from '@saha-textile/contracts';
import type { DateRecordFacts } from '@saha-textile/core-domain';

import type { PlaceKind } from '../locations/place.decorator';
import { AttendanceDateRecords } from './records-attendance';
import { BooksDateRecords } from './records-books';
import { BusinessDateRecords } from './records-business';
import { CompanyDateRecords } from './records-company';
import { GiftCardDateRecords } from './records-gift-cards';
import { MoneyDateRecords } from './records-money';
import { OrderPaperDateRecords } from './records-order-papers';
import { OrderDateRecords } from './records-orders';
import { PayrollDateRecords } from './records-payroll';
import { PeopleDateRecords } from './records-people';
import { SaleEventDateRecords } from './records-sale-events';
import { TransferDateRecords } from './records-transfers';
import { ShopPlanDateRecords } from './records-shop-plans';

/** What the calendar of a field says of the record it is open on. */
export type DateAsked = Omit<DateBoundsQuery, 'field'>;

/** One date field's side of the API: who may ask for its limits, and what its record says about them. */
export interface DateReader {
	/** Any one of these rights opens the field's own screen, so any one may read its limits. */
	ask: readonly PermissionCode[];
	/** The right that enters it: somebody who also posts by hand is who a refused person is sent to (the role's limit). */
	enter: PermissionCode;
	/** The record's kind, for the place rule: a record elsewhere answers as if it didn't exist. Null: the whole company's. */
	place: PlaceKind | null;
	/**
	 * The record's own days; null when there is no such record. A new record (`record` left out) has few or none. `now` is
	 * for a day that a law's year or today limits; left out, the present moment.
	 */
	read(asked: DateAsked, now?: Date): Promise<DateRecordFacts | null>;
}

/**
 * Every date field's reader. An area keeps its own in `records-<area>.ts`, built from the same functions its write routes
 * hand to `DateRulesService.check`, so the calendar and the refusal read one set of facts. A field with no reader does
 * not compile.
 */
@Injectable()
export class DateRecords {
	private readonly byField: Readonly<Record<DateFieldId, DateReader>>;

	constructor(
		@Inject(OrderDateRecords) orders: Pick<OrderDateRecords, 'readers'>,
		@Inject(SaleEventDateRecords) saleEvents: Pick<SaleEventDateRecords, 'readers'>,
		@Inject(MoneyDateRecords) money: Pick<MoneyDateRecords, 'readers'>,
		@Inject(BooksDateRecords) books: Pick<BooksDateRecords, 'readers'>,
		@Inject(BusinessDateRecords) businesses: Pick<BusinessDateRecords, 'readers'>,
		@Inject(PayrollDateRecords) payroll: Pick<PayrollDateRecords, 'readers'>,
		@Inject(OrderPaperDateRecords) papers: Pick<OrderPaperDateRecords, 'readers'>,
		@Inject(TransferDateRecords) transfers: Pick<TransferDateRecords, 'readers'>,
		@Inject(GiftCardDateRecords) giftCards: Pick<GiftCardDateRecords, 'readers'>,
		@Inject(PeopleDateRecords) people: Pick<PeopleDateRecords, 'readers'>,
		@Inject(AttendanceDateRecords) attendance: Pick<AttendanceDateRecords, 'readers'>,
		@Inject(ShopPlanDateRecords) shopPlans: Pick<ShopPlanDateRecords, 'readers'>,
		@Inject(CompanyDateRecords) company: Pick<CompanyDateRecords, 'readers'>,
	) {
		this.byField = {
			...orders.readers,
			...saleEvents.readers,
			...money.readers,
			...books.readers,
			...businesses.readers,
			...payroll.readers,
			...papers.readers,
			...transfers.readers,
			...giftCards.readers,
			...people.readers,
			...attendance.readers,
			...shopPlans.readers,
			...company.readers,
		};
	}

	of(id: DateFieldId): DateReader {
		return this.byField[id];
	}
}
