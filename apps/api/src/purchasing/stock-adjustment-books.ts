import { Inject, Injectable } from '@nestjs/common';
import type {
	AdjustmentLayer,
	AdjustmentOutcome,
	AdjustmentPreview,
	AdjustmentRequest,
	InventoryReasonCode,
	NumberHolder,
} from '@saha-textile/contracts';
import {
	adjustmentInputTaxINR,
	hsnRateOn,
	istDay,
	lostInputTaxINR,
	reversesInputTax,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { hsnRates } from '../gst/gst-law-entries';
import { BooksPostingService } from '../ledger/books-posting';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';

/** What a write-off or addition carries into its number and the books. */
export interface AdjustmentToPost {
	id: string;
	action: 'remove' | 'add';
	quantity: number;
	reasonCode: InventoryReasonCode | null;
	outcome: AdjustmentOutcome | null;
	hsnCode: string | null;
	valueINR: number;
	/** The cost layers a removal drew (audit R-04): their input tax goes back at the rate each came in at. */
	layers?: readonly AdjustmentLayer[];
	/** Where the stock changed (§1, 2026-12-07): the voucher is booked there; left out, the stock location. */
	locationId?: string | null;
	/** The person waiting on it may post into a month closed for staff: pieces found with a paper leaf's sale. */
	mayPostWhenClosed?: boolean;
}

/**
 * Numbered stock adjustments (accounts brief D5, E1, E3): a write-off or addition takes its SA number when it is posted
 * (never while it waits) and goes to the books in one journal voucher, a write-off for a loss taking back its input tax
 * (s.17(5)(h), D9). E1's note shows the numbers it would take, without taking them.
 */
@Injectable()
export class StockAdjustmentBooks {
	constructor(
		@Inject(DocumentNumbersService) private readonly numbers: DocumentNumbersService,
		@Inject(BooksPostingService) private readonly books: BooksPostingService,
		/** Owner lock 12 Dec 2026: a layer that kept no rate is rated by RS-HSN-RATES, never a rate in code. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	/**
	 * The input tax on the pieces at cost: each drawn layer at the rate it came in at (audit R-04); without the layers
	 * (a count's line), the rate RS-HSN-RATES gives the HSN at the cost per piece on the adjustment's day, or nothing
	 * when the HSN has none. A layer that kept neither its rate nor its day is rated on the adjustment's day too.
	 */
	private async inputTaxINR(adjustment: AdjustmentToPost, at: Date): Promise<number> {
		const rates = await hsnRates(this.templates);
		const day = istDay(at);
		if (adjustment.layers?.length) return lostInputTaxINR(adjustment.hsnCode, adjustment.layers, rates, day);
		const rate = hsnRateOn(rates, adjustment.hsnCode, adjustment.valueINR / adjustment.quantity, day) ?? 0;
		return adjustmentInputTaxINR(adjustment.valueINR, rate);
	}

	/** Inside the posting's transaction, before the stock moves: its SA number (the stock ledger row carries it). */
	number(
		context: TransactionContext,
		at = new Date(),
		/** The record the number is for and the person, for the register of issued numbers, where the caller has them. */
		of: { holder?: NumberHolder; by?: string | null } = {},
	): Promise<string> {
		return this.numbers.issue('stockAdjustment', { date: at, ...of }, context);
	}

	/** Inside the same transaction, once the stock has moved: the voucher, and the fields the adjustment keeps. */
	async posted(
		adjustment: AdjustmentToPost,
		number: string,
		context: TransactionContext,
		actor: string | null,
		at = new Date(),
		/** A-27: a count's differences booked to the closing year (see BooksPostingService.stockAdjusted). */
		yearEnd?: { yearEndAdjustment: boolean; inputTaxOn: string; inputTaxNote: string },
	): Promise<Pick<AdjustmentRequest, 'number' | 'outcome' | 'itcReversedINR' | 'journalNumber'>> {
		const { journalNumber, itcINR } = await this.books.stockAdjusted(
			{
				id: adjustment.id,
				number,
				action: adjustment.action,
				outcome: adjustment.outcome,
				reasonCode: adjustment.reasonCode,
				valueINR: adjustment.valueINR,
				inputTaxINR: await this.inputTaxINR(adjustment, at),
				at: at.toISOString(),
				locationId: adjustment.locationId ?? null,
				mayPostWhenClosed: adjustment.mayPostWhenClosed,
			},
			context,
			actor,
			yearEnd,
		);
		return { number, outcome: adjustment.outcome, itcReversedINR: itcINR, journalNumber };
	}

	/** A-27: the day an input tax reversal found from one day to another goes into: the first open GST month. */
	inputTaxDay(fromDay: string, toDay: string, locationId: string | null): Promise<string> {
		return this.books.inputTaxDay(fromDay, toDay, locationId);
	}

	/** E3 Reverse, inside its transaction: the opposite adjustment's SA number and the voucher reversing the original's. */
	async reversed(
		original: { id: string; number: string },
		reversalId: string,
		context: TransactionContext,
		actor: string | null,
		at = new Date(),
	): Promise<{ number: string; journalNumber: string | null }> {
		const number = await this.numbers.issue(
			'stockAdjustment',
			{ date: at, holder: { kind: 'stockAdjustment', id: reversalId }, by: actor },
			context,
		);
		const journalNumber = await this.books.stockAdjustmentReversed(
			{
				id: original.id,
				number: original.number,
				reversalId,
				reversalNumber: number,
				at: at.toISOString(),
			},
			context,
			actor,
		);
		return { number, journalNumber };
	}

	/** The next SA number, not taken (E3's Reverse note). */
	nextNumber(at = new Date()): Promise<string> {
		return this.numbers.preview('stockAdjustment', { date: at });
	}

	/** E1's note: the SA number it would take and, once the books are set up, its voucher and the input tax reversed. */
	async preview(adjustment: AdjustmentToPost, at = new Date()): Promise<NonNullable<AdjustmentPreview['posting']>> {
		const number = await this.numbers.preview('stockAdjustment', { date: at });
		if (!(await this.books.willPost())) return { number, itcINR: null, journalNumber: null };
		const itcINR = reversesInputTax(adjustment.action, adjustment.outcome, adjustment.reasonCode)
			? await this.inputTaxINR(adjustment, at)
			: null;
		return { number, itcINR, journalNumber: await this.numbers.preview('journal', { date: at }) };
	}
}
