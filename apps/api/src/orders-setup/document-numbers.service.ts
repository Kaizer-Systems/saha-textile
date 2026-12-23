import { randomInt } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import type { DocumentNumberingSettings, NumberHolder, NumberedDocumentType } from '@saha-textile/contracts';
import {
	GST_YEAR_SET,
	NumberAlreadyIssuedError,
	NumberingSettingsUnreadableError,
	countFits,
	istDay,
	orderSeriesKey,
	orderYearOf,
	renderChildNumber,
	renderRandomOrderNumber,
	renderYearMonthOrderNumber,
	renderSequencedOrderNumber,
	renderSeriesNumber,
	seriesKey,
	seriesScope,
	seriesYearOf,
	type CompanyRepository,
	type DocumentNumberingRepository,
	type NumberAllocatorPort,
	type NumberingYears,
	type RegistrationSeriesType,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { codedRefusal } from '../common/coded-refusal';
import { yearStartMonthOf } from '../common/company-year';
import { COMPANY_REPOSITORY, DOCUMENT_NUMBERING_REPOSITORY, NUMBER_ALLOCATOR } from '../infra/tokens';

/**
 * What a document says of itself when it takes its number (numbering review, 23 Dec 2026). The date is required and
 * is the document's own date (India day): it alone decides the year in the number. The scope is fixed by the type:
 * a series each GST registration counts for itself must name the registration that issues the paper (null only for a
 * company with no GST registration, which then counts for itself); a series the company counts takes none.
 */
export type NumberFor<Type extends NumberedDocumentType> = {
	/**
	 * The document's own date: an India day (`YYYY-MM-DD`), or the instant the document is made (a `Date` or an ISO
	 * time), which is read as its India day.
	 */
	date: string | Date;
	/** The record the number is printed on, for the register of issued numbers. */
	holder?: NumberHolder;
	/** Who takes the number. */
	by?: string | null;
} & (Type extends RegistrationSeriesType ? { gstRegistrationId: string | null } : { gstRegistrationId?: never });

const INDIA_DAY = /^\d{4}-\d{2}-\d{2}$/;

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
		const day = typeof on.date === 'string' && INDIA_DAY.test(on.date) ? on.date : istDay(on.date);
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
	 * return lists its own).
	 */
	async issue<Type extends NumberedDocumentType>(
		type: Type,
		on: NumberFor<Type>,
		context: TransactionContext,
	): Promise<string>;
	/**
	 * The call shape of before 23 Dec 2026, kept only until the last callers (another builder's files) have moved to
	 * the one above; removed in the same chunk.
	 */
	async issue(type: NumberedDocumentType, context: TransactionContext, at?: Date, scope?: string): Promise<string>;
	async issue<Type extends NumberedDocumentType>(
		type: Type,
		second: NumberFor<Type> | TransactionContext,
		third?: TransactionContext | Date,
		scope?: string,
	): Promise<string> {
		const moved = 'date' in second && !(third instanceof Date);
		const on = (
			moved ? second : { date: (third as Date | undefined) ?? new Date(), gstRegistrationId: scope ?? null }
		) as NumberFor<Type>;
		const context = (moved ? third : second) as TransactionContext;
		const { settings, format, day, year, key } = await this.counter(type, on);
		const line = await this.take(
			() =>
				this.allocator.issue(
					key,
					(count) => renderSeriesNumber(format, year, count),
					{ day, holder: on.holder ?? null, by: on.by ?? null, at: new Date().toISOString() },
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

	/** The number the next document of a series would get, without taking it (accounts brief E1's note). */
	async preview<Type extends NumberedDocumentType>(type: Type, on: NumberFor<Type>): Promise<string> {
		const { format, year, key } = await this.counter(type, on);
		return renderSeriesNumber(format, year, await this.allocator.peek(key));
	}

	/**
	 * A new order number in the current format (OD18 Final: `ST-YYMM-NNNNNN`, the IST year and month the
	 * record is created, then crypto-random digits). Uniqueness is the order's unique index on the
	 * stripped form; the caller retries on a clash. A format that counts takes its count and its register line as a
	 * series does, in the company's books year.
	 */
	async orderNumber(context: TransactionContext, at: Date): Promise<string> {
		const settings = await this.settings();
		const format = settings.order;
		if (format.kind === 'yearMonthRandom') return renderYearMonthOrderNumber(format, at, () => randomInt(0, 10));
		if (format.kind === 'randomGroups') return renderRandomOrderNumber(format, () => randomInt(0, 10));
		const day = istDay(at);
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
