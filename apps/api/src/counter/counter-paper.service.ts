import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import type { CounterPaperLeaf, CounterPaperPlan, OrderLine, PaperReturnMonths } from '@saha-textile/contracts';
import {
	type CashRepository,
	countedOn,
	istDay,
	type TaxInvoiceRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { OrderStock } from '../admin-orders/order-stock';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { EDocsService } from '../edocs/edocs.service';
import { PaperMonths } from '../gst/paper-months';
import { CASH_REPOSITORY, TAX_INVOICE_REPOSITORY } from '../infra/tokens';
import type { PaperInvoice } from '../invoicing/invoices.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { mayPostWhenClosed } from '../ledger/may-post';
import { type OpenLeaf, PaperBooksService } from '../orders-setup/paper-books.service';
import { FoundPieces, type PiecesLacking, type PiecesSold } from '../purchasing/found-pieces.service';

/** A leaf that a sale is entered from: its book and number, the day written on it, and who enters it. */
export interface SaleLeaf extends OpenLeaf {
	day: string;
	/** What the edit log says of a day keyed later than it was. */
	stamp: Awaited<ReturnType<DateRulesService['check']>>;
	mayPostWhenClosed: boolean;
}

/** Where the books take a leaf's sale: the day, why its own month doesn't, and the pieces that must come in first. */
export interface LeafBooks {
	postOn: string | null;
	why: Awaited<ReturnType<LedgerService['bookDayFor']>>['why'];
	lacking: PiecesLacking[];
}

const WHY: Record<NonNullable<LeafBooks['why']>, NonNullable<CounterPaperPlan['why']>> = {
	gst_filed: 'gst_filed',
	period_locked: 'month_locked',
	period_closed_for_staff: 'month_closed',
};

/**
 * What only a sale from a paper book needs at the counter (date rules, version 2, pictures 3 and 4, approved 26 Dec
 * 2026): the leaf itself, the day the books take it, the pieces no place has, and its line in the book. The sale is
 * priced, sold, invoiced and paid by `CounterSalesService`, as every counter bill is.
 */
@Injectable()
export class CounterPaperService {
	constructor(
		private readonly books: PaperBooksService,
		private readonly dates: DateRulesService,
		private readonly ledger: LedgerService,
		private readonly stock: OrderStock,
		private readonly found: FoundPieces,
		private readonly edocs: EDocsService,
		private readonly months: PaperMonths,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForGstin'>,
		@Inject(CASH_REPOSITORY) private readonly cash: Pick<CashRepository, 'boxes' | 'lastSheetOn'>,
	) {}

	/** The leaf as it may be entered now, with its day judged; refused in words when it may not. */
	async open(
		{ bookId, leaf, day }: CounterPaperLeaf,
		locationId: string,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<SaleLeaf> {
		const open = await this.books.leafToEnter(bookId, Number(leaf), locationId);
		const stamp = await this.dates.check('paperLeaf.day', day, {
			person: datePersonOf(principal),
			now,
			path: 'paper.day',
		});
		return { ...open, day, stamp, mayPostWhenClosed: mayPostWhenClosed(principal) };
	}

	/**
	 * A business's sale while the company must register its e-invoices is no paper bill: it is entered as an ordinary
	 * bill of today, and the leaf is marked cancelled (picture 3's refusals).
	 */
	async refuseBusiness({ day }: SaleLeaf, gstin: string): Promise<void> {
		if (gstin && (await this.edocs.eInvoiceEnabled(day)))
			throw new BadRequestException(accountsRefusal('counter_paper_business_buyer'));
	}

	/** What the leaf took from stock, by item. */
	piecesOf(lines: OrderLine[]): Promise<PiecesSold[]> {
		return this.stock.routingLines({ lines });
	}

	/**
	 * The day the books take the sale: its own while its month is open for the sale and, when pieces have to come in for
	 * it, for stock; else the first open day. Both papers carry the same day.
	 */
	async booksFor(
		leaf: SaleLeaf,
		sold: readonly PiecesSold[],
		now: Date,
		context?: TransactionContext,
	): Promise<LeafBooks> {
		const lacking = await this.found.lacking(sold, context);
		const { postOn, why } = await this.ledger.bookDayFor(
			leaf.day,
			lacking.length ? ['taxInvoice', 'stockAdjustment'] : ['taxInvoice'],
			leaf.registration.id,
			leaf.mayPostWhenClosed,
			istDay(now),
		);
		return { postOn, why, lacking };
	}

	/** Refused when no month can take the sale, or when another day does by now than the one the screen showed. */
	agreed({ postOn, why }: LeafBooks, shown: string): void {
		if (!postOn) throw new BadRequestException(accountsRefusal(`voucher_problem:${why}`));
		if (postOn !== shown) throw new ConflictException(accountsRefusal('counter_paper_day_moved', { day: postOn }));
	}

	/**
	 * The leaf as its tax invoice takes it: the number and the day on the paper, the day the books take it, and the
	 * returns it goes into. Those are asked in the sale's transaction, where no return of the GSTIN is closed meanwhile.
	 */
	async invoiceOf(
		leaf: SaleLeaf,
		{ lacking }: LeafBooks,
		booksOn: string,
		context: TransactionContext,
		now: Date,
	): Promise<PaperInvoice> {
		return {
			number: leaf.number,
			day: leaf.day,
			booksOn,
			months: await this.months.monthsFor(leaf.registration.id, leaf.day, context, now),
			...(lacking.length ? { alongside: 'stockAdjustment' } : {}),
			mayPostWhenClosed: leaf.mayPostWhenClosed,
		};
	}

	/** Pieces the leaf sold that no place has come in as found, right before the sale takes them. */
	bringIn(
		leaf: SaleLeaf,
		{ lacking }: LeafBooks,
		booksOn: string,
		actor: string | null,
		context: TransactionContext,
		now: Date,
	) {
		return this.found.bringIn(
			lacking,
			{
				number: leaf.number,
				locationId: leaf.book.locationId,
				booksOn,
				key: `leaf:${leaf.book.id}:${leaf.leaf}`,
				mayPostWhenClosed: leaf.mayPostWhenClosed,
			},
			actor,
			context,
			now,
		);
	}

	/** The first open day for the money, when the month it was taken in is shut for it; null: its own day. */
	async moneyBooksOn(leaf: SaleLeaf, now: Date): Promise<string | null> {
		const { postOn, why } = await this.ledger.bookDayFor(
			leaf.day,
			['orderPayment'],
			leaf.registration.id,
			leaf.mayPostWhenClosed,
			istDay(now),
		);
		if (!postOn) throw new BadRequestException(accountsRefusal(`voucher_problem:${why}`));
		return postOn === leaf.day ? null : postOn;
	}

	/**
	 * The shop's day-sheet box, where the leaf's cash was put on its day: of two, the one whose sheet counted that day. It
	 * needs no sheet open now. The payment is entered for the leaf's day, so its cash goes the way of every late cash entry:
	 * onto the closed sheet of that day (`LateCashEntries`).
	 */
	async till(locationId: string, day: string): Promise<string> {
		const [first, ...others] = (await this.cash.boxes()).filter(
			(one) => one.active && one.locationId === locationId && one.kind === 'day_sheet',
		);
		if (!first) throw new BadRequestException(accountsRefusal('cash_box_not_found'));
		if (others.length)
			for (const box of [first, ...others]) {
				const sheet = await this.cash.lastSheetOn(box.id, day);
				if (sheet && countedOn(sheet, day)) return box.ledgerId;
			}
		return first.ledgerId;
	}

	/**
	 * The GSTR-1 that takes the leaf when its own month's is closed (picture 3: "December's GSTR-1, as a missed invoice of
	 * 28 Nov 2026"); null while its own month takes it.
	 */
	private async laterReturn({ registration, day }: SaleLeaf, now: Date): Promise<CounterPaperPlan['laterReturn']> {
		const { reportedIn, filedOn } = await this.months.preview(registration.id, day, now);
		return reportedIn ? { month: reportedIn === 'none' ? null : reportedIn, filedOn } : null;
	}

	/** The leaf's own line, in the sale's transaction, with the items that came in as found and wait for a count. */
	entered(
		leaf: SaleLeaf,
		{ lacking }: LeafBooks,
		sale: { orderId: string; orderNumber: string; invoiceId: string; reportedIn: PaperReturnMonths['reportedIn'] },
		by: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const countAgain = lacking.map(({ fact, quantity }) => ({
			variantId: fact.variantId,
			locationId: leaf.book.locationId,
			units: quantity,
			countedIn: null,
		}));
		return this.books.entered(
			leaf,
			{
				...sale,
				...(countAgain.length ? { countAgain } : {}),
			},
			by,
			at,
			context,
		);
	}

	/** What the leaf's line was refused with, in words; any other error as it is. */
	refusal(error: unknown, leaf: SaleLeaf): Promise<unknown> {
		return this.books.refusal(error, leaf.book, leaf.leaf);
	}

	/** Where the leaf goes, for the counter's card, before anything is saved (picture 3). */
	async plan(leaf: SaleLeaf, lines: OrderLine[], totalINR: number, now: Date): Promise<CounterPaperPlan> {
		const { postOn, why } = await this.booksFor(leaf, await this.piecesOf(lines), now);
		return {
			number: leaf.number,
			booksOn: postOn,
			why: why && WHY[why],
			laterReturn: await this.laterReturn(leaf, now),
			repeat: lines.length ? await this.repeatOf(leaf, totalINR) : null,
		};
	}

	/** Another bill of the same shop, day and amount (picture 3, note 3): it warns, since two real sales can be alike. */
	private async repeatOf(leaf: SaleLeaf, totalINR: number): Promise<CounterPaperPlan['repeat']> {
		const bills = await this.invoices.listForGstin(leaf.registration.gstin, leaf.day, leaf.day);
		const same = bills.find(
			(bill) =>
				bill.status === 'issued' && bill.locationId === leaf.book.locationId && bill.totalINR === totalINR,
		);
		return same ? { number: same.number, orderId: same.orderId } : null;
	}
}
