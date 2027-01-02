import { Inject, Injectable } from '@nestjs/common';
import type { ChartOfAccounts } from '@saha-textile/contracts';
import {
	GST_INPUT_AWAITING_CLAIM,
	resolveRole,
	rolesOf,
	type GeneralLedgerRepository,
	type TaxHeads,
} from '@saha-textile/core-domain';

import { GENERAL_LEDGER_REPOSITORY } from '../infra/tokens';

/** One late bill's credit as its claim voucher moved it: the bill, the day claimed, and the tax by head in paise. */
export interface LateInputClaim {
	/** The bill the claim belongs to: an expense bill's or a purchase entry's id (the claim voucher's source). */
	billId: string;
	sourceType: string;
	/** The claim voucher's day: the first day of the first month whose return was not filed when the bill was booked. */
	date: string;
	tax: TaxHeads;
}

/** The documents whose own voucher puts a supplier's input tax in the books, and an expense bill's credit notes. */
const BOOKED = [
	'purchaseEntry',
	'expenseBill',
	'expenseBillCreditNote',
	'feeInvoice',
	'pettyExpense',
	'stockTransfer',
] as const;

/**
 * The credit of bills booked late (audit A-21; owner, 23 Dec 2026). A bill dated in a month whose return is filed
 * posts on its true day with its input tax on "GST input awaiting claim"; a second voucher (`<key>:claim`) moves the
 * tax to the input ledgers on the first day of the first unfiled month. That voucher's month is the return the credit
 * belongs to, whatever the bill's own date: the returns, the 2B match, the year's credit (GSTR-9) and the lost-credit
 * list all read it here, so the credit counts once, in that return, and never in the filed month of the bill.
 *
 * Read from the waiting ledger's own lines (few: one pair per late bill), never by scanning vouchers.
 */
@Injectable()
export class LateInputClaims {
	constructor(
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly ledger: Pick<
			GeneralLedgerRepository,
			'chart' | 'statementLines' | 'getVoucher' | 'standingFrom'
		>,
	) {}

	/** The chart's input tax ledger of each head; null before the books have them. */
	private headsOf(chart: ChartOfAccounts): Record<keyof TaxHeads, string> | null {
		try {
			return {
				igst: resolveRole(chart.ledgers, 'input_igst').id,
				cgst: resolveRole(chart.ledgers, 'input_cgst').id,
				sgst: resolveRole(chart.ledgers, 'input_sgst').id,
			};
		} catch {
			return null;
		}
	}

	/**
	 * The day the books took the input tax of a document whose voucher moved off its own day, its month being shut (core
	 * `lateDocumentPlan`), by the document: vouchers dated `from` or later that still stand. The books have that credit
	 * in the voucher's month and year. Tax that went on to the waiting ledger instead is `at`'s.
	 */
	async movedFrom(from: string): Promise<ReadonlyMap<string, string>> {
		const heads = this.headsOf(await this.ledger.chart());
		if (!heads) return new Map();
		const input = new Set(Object.values(heads));
		const vouchers = await this.ledger.standingFrom(BOOKED, from, '9999-12-31', { moved: true });
		return new Map(
			vouchers.flatMap(({ source, date, lines }) =>
				source && lines.some(({ ledgerId }) => input.has(ledgerId)) ? [[source.id, date] as const] : [],
			),
		);
	}

	/** Every standing claim at these locations (a claim turned round with its bill's undo no longer counts). */
	async at(here: ReadonlySet<string>): Promise<LateInputClaim[]> {
		if (!here.size) return [];
		const chart = await this.ledger.chart();
		const waiting = chart.ledgers.find((l) => rolesOf(l).includes(GST_INPUT_AWAITING_CLAIM.role));
		if (!waiting) return [];
		const ids = this.headsOf(chart);
		if (!ids) return [];
		const lines = await this.ledger.statementLines(waiting.id, '0000-01-01', '9999-12-31', {
			every: false,
			ids: [...here],
		});
		// A claim credits the waiting ledger; the bill's own voucher debited it.
		const voucherIds = [...new Set(lines.filter((line) => line.creditPaise > 0).map((line) => line.voucherId))];
		const claims: LateInputClaim[] = [];
		for (const id of voucherIds) {
			const voucher = await this.ledger.getVoucher(id);
			if (!voucher?.source || voucher.reversedById || voucher.reversalOfId) continue;
			if (!voucher.idempotencyKey?.endsWith(':claim')) continue;
			const tax: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
			for (const line of voucher.lines) {
				if (!here.has(line.locationId)) continue;
				for (const head of ['igst', 'cgst', 'sgst'] as const)
					if (line.ledgerId === ids[head]) tax[head] += line.debitPaise - line.creditPaise;
			}
			claims.push({ billId: voucher.source.id, sourceType: voucher.source.type, date: voucher.date, tax });
		}
		return claims;
	}
}
