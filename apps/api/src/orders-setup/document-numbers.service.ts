import { randomInt } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import type {
	DocumentNumberingSettings,
	NumberHolder,
	NumberedDocumentType,
	PaperReturnMonth,
} from '@saha-textile/contracts';
import {
	COMPANY_NUMBER_SCOPE,
	DuplicateOrderKeyError,
	GST_YEAR_SET,
	NumberAlreadyIssuedError,
	NumberingSettingsUnreadableError,
	countFits,
	firstMomentOf,
	handedCounters,
	istDay,
	moneyPaper,
	orderMoneyNature,
	orderSeriesKey,
	orderYearOf,
	paperDay,
	parseSeriesNumber,
	renderChildNumber,
	renderRandomOrderNumber,
	renderYearMonthOrderNumber,
	renderSequencedOrderNumber,
	renderSeriesNumber,
	seriesKey,
	seriesScope,
	seriesScopeKind,
	seriesYearOf,
	yearNamedBy,
	type CompanyRepository,
	type DocumentNumberingRepository,
	type MoneyNature,
	type NumberAllocatorPort,
	type NumberingYears,
	type RegistrationSeriesType,
	type TaxInvoiceRepository,
	type TransactionContext,
	type VoucherType,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { codedRefusal } from '../common/coded-refusal';
import { yearStartMonthOf } from '../common/company-year';
import { GstLocations } from '../gst/gst-locations';
import {
	COMPANY_REPOSITORY,
	DOCUMENT_NUMBERING_REPOSITORY,
	NUMBER_ALLOCATOR,
	TAX_INVOICE_REPOSITORY,
} from '../infra/tokens';

/**
 * What a document says of itself when it takes its number (numbering review, 23 Dec 2026). The date is required and
 * is the document's own date (India day). Which day is the paper's one date, and so decides the year in the number,
 * is fixed by the type in core `PAPER_KINDS` (N7): the document's own date, or, for a receipt, a refund or a payment
 * paper, the day it is issued. The scope is fixed by the type:
 * a series each GST registration counts for itself must name the registration that issues the paper (null only for a
 * company with no GST registration, which then counts for itself); a series the company counts takes none. The money
 * papers and vouchers (core `VOUCHER_TYPES`) always name it, whichever way they are counted today, so moving one
 * between "GST paper" and "ordinary" is a change of its one entry in core `PAPER_KINDS` and of no caller.
 */
export type NumberFor<Type extends NumberedDocumentType> = {
	/**
	 * The document's own date: an India day (`YYYY-MM-DD`), or the instant the document is made (a `Date` or an ISO
	 * time), which is read as its India day. For a money paper it is the day the money was received or paid, as typed.
	 */
	date: string | Date;
	/** The record the number is printed on, for the register of issued numbers. */
	holder?: NumberHolder;
	/** Who takes the number. */
	by?: string | null;
	/** The GSTR-1 whose table 13 lists a paper entered late (`PaperMonths.monthsFor`), for the register. */
	reportedIn?: PaperReturnMonth;
} & (Type extends RegistrationSeriesType | VoucherType
	? { gstRegistrationId: string | null }
	: { gstRegistrationId?: never });

/**
 * What a receipt or a payment says of itself when its paper is numbered (N4): its date, where the money was taken or
 * paid, the record the number is printed on and the person.
 */
export interface MoneyPaperOn {
	/**
	 * The day the money was received or paid (an India day as typed, or the moment it is recorded), as `NumberFor.date`.
	 * Whether the paper is dated and numbered by it or by the day it is issued is the paper's entry in core `PAPER_KINDS`.
	 */
	date: string | Date;
	/**
	 * The place the money was taken or paid at: its GST registration issues the paper, by the one location rule
	 * (`GstLocations.registrationIdAt`). Null: no place is known, so the home registration issues it.
	 */
	locationId?: string | null;
	/** Instead of a place, the registration itself, when the paper this money settles already names one (a self-invoice). */
	gstRegistrationId?: string | null;
	holder: NumberHolder;
	by: string | null;
}

/**
 * The money a paper is for (N4): its kind, as the service that takes or pays it knows it. Money on an order names the
 * order instead: it is an advance until the order has an issued tax invoice, and against the invoice after.
 */
export type MoneyFor =
	{ money: Exclude<MoneyNature, 'orderAdvance' | 'orderInvoiced'> } | { money: 'order'; orderId: string };

/** A money paper as issued: its number, the paper it is, and the GST registration that issued it (null: the company). */
export interface IssuedMoneyPaper {
	number: string;
	paper: VoucherType;
	/** Copied value: kept as issued on purpose; the register's line keeps the same scope. */
	gstRegistrationId: string | null;
}

const INDIA_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether a save failed because its order number is already given: the order's own unique key refused it, or the
 * register of issued numbers already holds the number a counting format printed. The caller skips the number
 * (`DocumentNumbersService.skipOrderNumber`) and tries again; the sale is not stopped.
 */
export function isOrderNumberClash(error: unknown): boolean {
	if (error instanceof DuplicateOrderKeyError) return error.key === 'orderNumber';
	if (!(error instanceof ConflictException)) return false;
	const body = error.getResponse() as { issues?: Array<{ code?: string; params?: { series?: unknown } }> };
	return !!body.issues?.some((issue) => issue.code === 'number_already_issued' && issue.params?.series === 'order');
}

/**
 * Issues document numbers (`DocumentNumberingPolicy`, `DEC-NUMBERING`): the one allocator, which nothing bypasses.
 * A number is taken only inside the save that posts the document, together with its line in the register of issued
 * numbers, so a draft or a failed save never uses one up; the first number a series issues locks its format. The
 * year a number belongs to comes from data by the paper's type: GST's financial year (rule set RS-YEARS) for GST
 * papers, the company's books year (Settings › Company) for every other; no month is written here.
 */
@Injectable()
export class DocumentNumbersService {
	constructor(
		@Inject(DOCUMENT_NUMBERING_REPOSITORY) private readonly numbering: DocumentNumberingRepository,
		@Inject(NUMBER_ALLOCATOR) private readonly allocator: NumberAllocatorPort,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		/** N4: the one rule for which GST registration a place's papers are issued under. */
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'registrationIdAt' | 'home'>,
		/** N4: an order with an issued tax invoice takes a money receipt; before that, a receipt voucher. */
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder'>,
	) {}

	/** The saved formats. A saved record that cannot be read refuses the number: the defaults are never printed instead. */
	private async settings(): Promise<DocumentNumberingSettings> {
		try {
			return await this.numbering.get();
		} catch (error) {
			if (!(error instanceof NumberingSettingsUnreadableError)) throw error;
			throw new ConflictException(
				codedRefusal('numbering_settings_unreadable', 'The document numbering settings cannot be read'),
			);
		}
	}

	/** What decides a number's year: GST's years from the installed RS-YEARS, the books month from Settings › Company. */
	async years(): Promise<NumberingYears> {
		// One read after the other: a caller's transaction may hold a session, which takes one operation at a time.
		const gstYears = await this.templates.ruleSetEntries(GST_YEAR_SET);
		const booksStartMonth = yearStartMonthOf(await this.company.getProfile());
		return { gstYears, booksStartMonth };
	}

	/** The counter a document of this type and date takes, with the year its number prints. */
	private async counter<Type extends NumberedDocumentType>(type: Type, on: NumberFor<Type>) {
		const settings = await this.settings();
		const format = settings.series[type];
		const own = typeof on.date === 'string' && INDIA_DAY.test(on.date) ? on.date : istDay(on.date);
		// N7: the paper's one date, by its type: its own date, or the day it is issued (today in India).
		const day = paperDay(type, own, istDay(new Date()));
		const year = seriesYearOf(type, day, await this.years());
		if (!year) {
			throw new BadRequestException(
				codedRefusal('number_year_unknown', `No GST financial year is in force on ${day}`, 'date', { day }),
			);
		}
		const key = seriesKey(type, format, seriesScope(type, on.gstRegistrationId ?? null), year);
		return { settings, format, day, year, key };
	}

	/**
	 * The next number of a series, taken inside the caller's transaction with its line in the register. `on` names the
	 * document's own date and, for a series a GST registration counts, that registration (accounts brief GS: each
	 * return lists its own). A receipt or a payment names its money instead of a type (N4): which paper that money
	 * takes, and so which series, is one table (core `MONEY_PAPERS`), never the caller's choice.
	 */
	async issue<Type extends NumberedDocumentType>(
		type: Type,
		on: NumberFor<Type>,
		context: TransactionContext,
	): Promise<string>;
	/** The number of the paper for money received or paid (`issueMoney`, which also says which paper it is). */
	async issue(money: MoneyFor, on: MoneyPaperOn, context: TransactionContext): Promise<string>;
	async issue<Type extends NumberedDocumentType>(
		what: Type | MoneyFor,
		on: NumberFor<Type> | MoneyPaperOn,
		context: TransactionContext,
	): Promise<string> {
		if (typeof what === 'object') return (await this.issueMoney(what, on as MoneyPaperOn, context)).number;
		return this.issueOf(what, on as NumberFor<Type>, context);
	}

	private async issueOf<Type extends NumberedDocumentType>(
		type: Type,
		on: NumberFor<Type>,
		context: TransactionContext,
	): Promise<string> {
		const { settings, format, day, year, key } = await this.counter(type, on);
		const line = await this.take(
			() =>
				this.allocator.issue(
					key,
					(count) => renderSeriesNumber(format, year, count),
					{
						day,
						holder: on.holder ?? null,
						by: on.by ?? null,
						at: new Date().toISOString(),
						reportedIn: on.reportedIn,
					},
					context,
				),
			type,
		);
		if (!countFits(format, line.count)) {
			throw new ConflictException(
				codedRefusal('series_full', `The ${type} series has used every number its digits allow`, 'number', {
					type,
				}),
			);
		}
		if (!settings.lockedTypes.includes(type)) await this.numbering.lock(type, context);
		return line.number;
	}

	/**
	 * The GST registration a place's papers are issued and numbered under, by the one location rule
	 * (`GstLocations.registrationIdAt`: its own link, else the home registration); with no place, the home registration;
	 * null for a company with no GST registration.
	 */
	async registrationAt(locationId: string | null | undefined): Promise<string | null> {
		return locationId ? this.places.registrationIdAt(locationId) : ((await this.places.home())?.id ?? null);
	}

	/**
	 * N4: the paper for money that came in or went out, numbered in the caller's transaction. Which paper a kind of
	 * money takes is core `MONEY_PAPERS` (a GST voucher, or the ordinary paper beside it); a GST voucher is
	 * counted by the registration of the place the money was taken or paid at, an ordinary paper by the company. Money
	 * on an order follows the books (`BooksPostingService.paymentReceived`): an order with no issued tax invoice takes
	 * a receipt voucher (an advance, s.31(3)(d)); one that has takes a money receipt.
	 */
	async issueMoney(what: MoneyFor, on: MoneyPaperOn, context: TransactionContext): Promise<IssuedMoneyPaper> {
		const nature =
			what.money === 'order'
				? orderMoneyNature(
						(await this.invoices.listForOrder(what.orderId)).some((invoice) => invoice.status === 'issued'),
					)
				: what.money;
		const paper = moneyPaper(nature);
		const registration =
			on.gstRegistrationId !== undefined ? on.gstRegistrationId : await this.registrationAt(on.locationId);
		const number = await this.issueOf(
			paper,
			{ date: on.date, gstRegistrationId: registration, holder: on.holder, by: on.by },
			context,
		);
		return { number, paper, gstRegistrationId: seriesScopeKind(paper) === 'gstRegistration' ? registration : null };
	}

	/**
	 * N4: the GST registration a refund voucher is issued under. Rule 51 refunds a receipt voucher, so it is that
	 * voucher's registration, read from the register by the receipt's number and the payment that holds it; a receipt
	 * issued before vouchers were counted by registration, or copied from a business receipt, has none there, and the
	 * registration of the order's place issues the refund voucher (`registrationAt`).
	 */
	async refundRegistration(
		receipt: { number: string | null; paymentId: string },
		locationId: string | null,
	): Promise<string | null> {
		const lines = receipt.number ? await this.allocator.findIssued(['receipt'], receipt.number) : [];
		const line = lines.find((issued) => issued.holder?.id === receipt.paymentId);
		return line && line.scope !== COMPANY_NUMBER_SCOPE ? line.scope : this.registrationAt(locationId);
	}

	/**
	 * The paper a printed number was issued on (a receipt's `RC/…` or `MR/…`: a GST receipt voucher or a money
	 * receipt), from the register; null for a number the register does not hold. A print takes its title from it.
	 */
	async paperOf(number: string, among: readonly VoucherType[]): Promise<VoucherType | null> {
		const [line] = await this.allocator.findIssued(among, number);
		return line ? (line.series as VoucherType) : null;
	}

	/**
	 * The number issued just before a number in its own series, scope and year, from the register: its text; '' when
	 * the number is the first there (the first of a year, or the first after an opening number, which carries on from
	 * another system's last number); false when the count before it was never issued (a gap). A number the register
	 * does not hold is not judged: ''. Every number of a series is in the register whichever record holds it, so an
	 * invoice for stock sent to another GST registration, kept on its transfer, is not a gap in the tax invoices.
	 */
	async previousInSeries(type: NumberedDocumentType, number: string): Promise<string | false> {
		const [line] = await this.allocator.findIssued([type], number);
		if (!line || line.count <= 1) return '';
		const before = number.replace(/\d+$/, (digits) => String(line.count - 1).padStart(digits.length, '0'));
		const sameSeries = (await this.allocator.findIssued([type], before)).some(
			(other) => other.scope === line.scope && other.year === line.year && other.count === line.count - 1,
		);
		if (sameSeries) return before;
		const { series, scope, year } = line;
		const [stand] = await this.allocator.stands([{ series, scope, year }]);
		return stand?.opening?.lastNumber === line.count - 1 ? '' : false;
	}

	/**
	 * A number a paper keeps instead of taking a new one (a journal voucher's later version, and the reversal of the
	 * version it replaces, keep their voucher's number): its line is written in the register when the register has
	 * none for it, in the caller's transaction, naming the record that holds it. A voucher first numbered through the
	 * allocator already has its line, and nothing is written; one numbered before the register gets its line here
	 * instead of waiting for release step 0039 to be run again. Text that is not a number of this series (another
	 * prefix, typed by hand) is left alone. No counter moves and nothing already in the register changes.
	 */
	async keepIssued<Type extends NumberedDocumentType>(
		type: Type,
		number: string,
		on: NumberFor<Type>,
		context: TransactionContext,
	): Promise<void> {
		const settings = await this.settings();
		const format = settings.series[type];
		const parsed = parseSeriesNumber(number);
		if (!parsed || parsed.prefix !== format.prefix) return;
		const day = typeof on.date === 'string' && INDIA_DAY.test(on.date) ? on.date : istDay(on.date);
		// The year printed in the number (its century from the paper's date); with none printed, the paper's own year.
		const year = parsed.year ? yearNamedBy(parsed.year, day) : seriesYearOf(type, day, await this.years());
		if (!year) return;
		await this.allocator.keepFound(
			{
				...seriesKey(type, format, seriesScope(type, on.gstRegistrationId ?? null), year),
				count: parsed.count,
				number,
				// Not the day that decided the year when the number was first taken, which this paper does not know.
				day: null,
				holder: on.holder ?? null,
				issuedBy: on.by ?? null,
				issuedAt: new Date().toISOString(),
				source: 'found',
			},
			context,
		);
	}

	/** The register's refusal of a number already issued, as a coded answer a screen can word. */
	private async take<T>(work: () => Promise<T>, series: string): Promise<T> {
		try {
			return await work();
		} catch (error) {
			if (!(error instanceof NumberAlreadyIssuedError)) throw error;
			throw new ConflictException(
				codedRefusal('number_already_issued', error.message, 'number', { number: error.number, series }),
			);
		}
	}

	/**
	 * For a save that found no paper of ours with a detail on it and goes on as if there were none: it meets every step
	 * that is issuing one at this moment on the counter its number comes from, so one of the two runs again and sees what
	 * the other saved. Called after the papers were looked up, in the save's own step; no number is taken.
	 */
	async meetIssuing(gstRegistrationIds: readonly string[], context: TransactionContext): Promise<void> {
		const { series } = await this.settings();
		const keys = handedCounters(series, gstRegistrationIds, istDay(new Date()), await this.years());
		await this.allocator.meet(keys, context);
	}

	/** The number the next document of a series would get, without taking it (accounts brief E1's note). */
	async preview<Type extends NumberedDocumentType>(type: Type, on: NumberFor<Type>): Promise<string> {
		const { format, year, key } = await this.counter(type, on);
		return renderSeriesNumber(format, year, await this.allocator.peek(key));
	}

	/**
	 * A new order number in the current format (OD18 Final: `ST-YYMM-NNNNNN`, the IST year and month the
	 * record is created, then crypto-random digits). Uniqueness is the order's unique index on the
	 * stripped form; the caller retries on a clash. A format that counts takes its count and its register line as a
	 * series does, in the company's books year. `day` is the order's own, for one keyed after the day it was taken: the
	 * month or year in its number is that day's.
	 */
	async orderNumber(context: TransactionContext, at: Date, day = istDay(at)): Promise<string> {
		const settings = await this.settings();
		const format = settings.order;
		if (format.kind === 'yearMonthRandom')
			return renderYearMonthOrderNumber(format, new Date(firstMomentOf(day)), () => randomInt(0, 10));
		if (format.kind === 'randomGroups') return renderRandomOrderNumber(format, () => randomInt(0, 10));
		const year = orderYearOf(day, await this.years());
		// A sequenced format always has a counter: only the random kinds, answered above, have none.
		const key = orderSeriesKey(format, year) as NonNullable<ReturnType<typeof orderSeriesKey>>;
		const line = await this.take(
			() =>
				this.allocator.issue(
					key,
					(count) => renderSequencedOrderNumber(format, year, count),
					{ day, holder: null, by: null, at: at.toISOString() },
					context,
				),
			'order',
		);
		return line.number;
	}

	/**
	 * B-24: after an order number met one already given (`isOrderNumberClash`), makes the next try take another
	 * number. A random format draws new digits by itself. A format that counts took its count inside the save that
	 * was undone, so the same count would come back: its counter is moved past that count here, outside any
	 * transaction. An order number is not a GST series, so it may skip a number; nothing here touches a series.
	 */
	async skipOrderNumber(at: Date, day = istDay(at)): Promise<void> {
		const format = (await this.settings()).order;
		const key = orderSeriesKey(format, orderYearOf(day, await this.years()));
		if (key) await this.allocator.skip(key);
	}

	/** `ST-48213-90761/P1`, `/R1`, `/Q1`: the nth child of an order. */
	async childNumber(
		kind: 'parcel' | 'return' | 'paymentRequest',
		orderNumber: string,
		sequence: number,
	): Promise<string> {
		const settings = await this.settings();
		return renderChildNumber(orderNumber, settings[kind], sequence);
	}
}
