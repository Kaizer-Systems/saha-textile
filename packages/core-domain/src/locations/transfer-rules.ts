import type { ChartTemplateLedger, StockTransfer, TaxRuleEntry } from '@saha-textile/contracts';

import { endMoment } from '../days/days';
import { rateCameInAt } from '../invoicing/stock-adjustment-rules';
import { istDay } from '../purchasing/fiscal-year';
import { toPaise } from '../purchasing/money';
import { hsnRateOn } from '../templates/law-values';

/**
 * Stock transfers between locations (accounts brief N; owner-approved D15, D19). Pure: the API moves the stock and
 * posts with these. A transfer within one GSTIN only moves stock at cost through Stock in transit; to another GSTIN it is
 * a supply between two persons under GST, made at cost with IGST (CGST and SGST between two GSTINs of one State), the
 * branch accounts cancelling out across the company.
 */

/** Rupees to whole paise, half away from zero (owner's money rule, 19 Dec 2026): a cost × pieces can land on a half paisa. */
const paise = (inr: number): number => toPaise(inr);
const rupees = (p: number): number => p / 100;

/** Shared chart v4: where a piece lost on the way goes, or the claim on the carrier for it (N6). */
export const TRANSFER_LEDGERS: ChartTemplateLedger[] = [
	{
		key: 'transit_loss',
		name: 'Transit loss',
		groupKey: 'indirect_expenses',
		handPosting: false,
		roles: ['transit_loss'],
		ruleSetCode: null,
		source: '',
	},
	{
		key: 'carrier_claims_receivable',
		name: 'Claims on carriers',
		groupKey: 'loans_and_advances',
		handPosting: false,
		roles: ['carrier_claims_receivable'],
		ruleSetCode: null,
		source: '',
	},
];

/**
 * The India day a transfer left: its In transit step. The delivery challan carries it, and an undo is never dated before
 * it. The last change (`updatedAt`) moves on when the goods are received or a claim is recorded; it stands in only for a
 * transfer that has no such step.
 */
export function transferLeftOn(transfer: Pick<StockTransfer, 'timeline' | 'updatedAt'>): string {
	return istDay(transferLeftAt(transfer));
}

/** The moment the goods left: both places' details on the transfer's papers are those of this moment. */
export function transferLeftAt(transfer: Pick<StockTransfer, 'timeline' | 'updatedAt'>): string {
	return transfer.timeline.find((step) => step.status === 'in_transit')?.at ?? transfer.updatedAt;
}

/** A posting row for one end of the transfer: the sending location or the receiving one. */
export interface TransferPostingRow {
	role: string;
	at: 'sender' | 'receiver';
	debitPaise?: number;
	creditPaise?: number;
}

/** What a short piece becomes: a claim on the carrier, or a loss the business bears. */
export type ShortPieces = 'carrier_claim' | 'transit_loss';

/** A drawn cost layer: what the pieces cost and since when, carried to the receiving location. */
export interface DrawnLayer {
	layerId: string;
	quantity: number;
	unitCostINR: number;
	receivedAt: string;
	/** Audit R-04: the GST rate on the bill the pieces came in on; absent on transfers shipped before it was kept. */
	inputTaxRatePct?: number | null;
}

/** A line's value at cost from the layers it drew on. */
export function drawnValueINR(drawn: readonly DrawnLayer[]): number {
	return rupees(drawn.reduce((sum, d) => sum + paise(d.unitCostINR * d.quantity), 0));
}

/**
 * Which drawn layers the pieces that arrived take, oldest first; what didn't arrive is taken from the newest.
 * Returns the layers to create at the receiving location and the cost of what is short.
 */
export function splitArrived(
	drawn: readonly DrawnLayer[],
	arrived: number,
): { arrived: DrawnLayer[]; short: DrawnLayer[]; shortValueINR: number } {
	const ordered = [...drawn].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
	const kept: DrawnLayer[] = [];
	const short: DrawnLayer[] = [];
	let left = arrived;
	let shortPaise = 0;
	for (const layer of ordered) {
		const take = Math.min(left, layer.quantity);
		if (take > 0) kept.push({ ...layer, quantity: take });
		if (layer.quantity > take) short.push({ ...layer, quantity: layer.quantity - take });
		left -= take;
		shortPaise += paise(layer.unitCostINR * (layer.quantity - take));
	}
	return { arrived: kept, short, shortValueINR: rupees(shortPaise) };
}

/** A line of the branch invoice to another GSTIN: at cost, IGST at the item's rate. */
export interface BranchInvoiceLine {
	sku: string;
	hsn: string | null;
	quantity: number;
	valueINR: number;
}

export type BranchInvoiceProblem = { sku: string; problem: 'hsn_missing' | 'hsn_rate_missing' };

/** A branch invoice line's tax: IGST between States; CGST and SGST, half the rate each, between two GSTINs of one State. */
export interface BranchTax {
	igstINR: number;
	cgstINR: number;
	sgstINR: number;
}

/** REQUEST-37: two GSTINs are in one State when their first two digits (the State code) match. */
export function gstinsInOneState(fromGstin: string, toGstin: string): boolean {
	return fromGstin.slice(0, 2) === toGstin.slice(0, 2);
}

/**
 * The branch transfer's taxable value and tax, line by line; a line with no rate is a problem, not ₹0 tax. Between two
 * GSTINs of one State (`intraState`) the tax is CGST and SGST, each worked at half the rate; otherwise IGST. Each line's
 * rate is the one RS-HSN-RATES (`rates`, as installed) gives its HSN at its value per piece on the day of supply. What
 * else a line carries (its id, its title) comes back with it.
 */
export function branchInvoice<L extends BranchInvoiceLine>(
	lines: readonly L[],
	intraState: boolean,
	/** The day of supply, which picks the rates in force (audit F-08). */
	on: string,
	rates: readonly TaxRuleEntry[],
): BranchTax & {
	problems: BranchInvoiceProblem[];
	lines: Array<L & BranchTax & { ratePercent: number }>;
	taxableINR: number;
	totalINR: number;
} {
	const problems: BranchInvoiceProblem[] = [];
	const out: Array<L & BranchTax & { ratePercent: number }> = [];
	for (const line of lines) {
		if (!line.hsn) {
			problems.push({ sku: line.sku, problem: 'hsn_missing' });
			continue;
		}
		const unit = line.quantity > 0 ? line.valueINR / line.quantity : 0;
		const rate = hsnRateOn(rates, line.hsn, unit, on);
		if (rate === null) {
			problems.push({ sku: line.sku, problem: 'hsn_rate_missing' });
			continue;
		}
		const half = rupees(Math.round((paise(line.valueINR) * rate) / 200));
		const whole = rupees(Math.round((paise(line.valueINR) * rate) / 100));
		out.push({
			...line,
			ratePercent: rate,
			igstINR: intraState ? 0 : whole,
			cgstINR: intraState ? half : 0,
			sgstINR: intraState ? half : 0,
		});
	}
	const total = (pick: (l: BranchTax & BranchInvoiceLine) => number) => out.reduce((s, l) => s + paise(pick(l)), 0);
	const taxablePaise = total((l) => l.valueINR);
	const igstPaise = total((l) => l.igstINR);
	const cgstPaise = total((l) => l.cgstINR);
	const sgstPaise = total((l) => l.sgstINR);
	return {
		problems,
		lines: out,
		taxableINR: rupees(taxablePaise),
		igstINR: rupees(igstPaise),
		cgstINR: rupees(cgstPaise),
		sgstINR: rupees(sgstPaise),
		totalINR: rupees(taxablePaise + igstPaise + cgstPaise + sgstPaise),
	};
}

/**
 * What a transfer's consignment is worth for Rule 138's e-way bill limit (`aboveEWayBillLimit` compares): on a delivery
 * challan within one GSTIN the goods at cost, as no tax is charged; on a branch invoice to another GSTIN what the invoice
 * comes to with its tax.
 */
export function transferConsignmentINR(sent: { valueINR: number }, invoice: { totalINR: number } | null): number {
	return invoice?.totalINR ?? sent.valueINR;
}

/**
 * The same for a transfer that has not left yet, as Dispatch will judge it: its lines at cost and, when it goes to another
 * GSTIN, the tax its branch invoice would charge on the day `tax` names. A line Dispatch would refuse (no HSN, or no rate
 * for it) leaves the cost.
 */
export function transferOutlookINR(
	lines: readonly BranchInvoiceLine[],
	tax: { intraState: boolean; on: string; rates: readonly TaxRuleEntry[] } | null,
): number {
	const valueINR = rupees(lines.reduce((sum, line) => sum + paise(line.valueINR), 0));
	const built = tax && branchInvoice(lines, tax.intraState, tax.on, tax.rates);
	return transferConsignmentINR({ valueINR }, built?.problems.length ? null : built);
}

const HEADS = ['igst', 'cgst', 'sgst'] as const;
const headPaise = (input: { igstINR: number; cgstINR?: number; sgstINR?: number }) => ({
	igst: paise(input.igstINR),
	cgst: paise(input.cgstINR ?? 0),
	sgst: paise(input.sgstINR ?? 0),
});

/**
 * Dispatch: within one GSTIN the pieces leave the sender's stock for Stock in transit at cost; to another GSTIN the
 * sender supplies them at cost with its tax (IGST, or CGST and SGST within one State) against the branch account, and
 * their cost leaves its stock.
 */
export function transferDispatchPosting(input: {
	crossGstin: boolean;
	costINR: number;
	igstINR: number;
	cgstINR?: number;
	sgstINR?: number;
}): TransferPostingRow[] {
	const cost = paise(input.costINR);
	if (!input.crossGstin)
		return [
			{ role: 'stock_in_transit', at: 'sender', debitPaise: cost },
			{ role: 'stock_in_hand', at: 'sender', creditPaise: cost },
		];
	const tax = headPaise(input);
	const taxTotal = tax.igst + tax.cgst + tax.sgst;
	return [
		{ role: 'branch_account', at: 'sender', debitPaise: cost + taxTotal },
		{ role: 'branch_transfer_sales', at: 'sender', creditPaise: cost },
		...HEADS.filter((head) => tax[head]).map((head) => ({
			role: `output_${head}`,
			at: 'sender' as const,
			creditPaise: tax[head],
		})),
		{ role: 'cost_of_goods_sold', at: 'sender', debitPaise: cost },
		{ role: 'stock_in_hand', at: 'sender', creditPaise: cost },
	];
}

/**
 * Receipt: what arrived (good or damaged) enters the receiver's stock at the cost it left at; what is short becomes a
 * claim on the carrier or a transit loss. Across GSTINs the receiver takes input tax only on what arrived (no credit
 * on goods lost), each head's share of the short pieces going into the claim or the loss, against the branch account.
 */
export function transferReceivePosting(input: {
	crossGstin: boolean;
	costINR: number;
	arrivedCostINR: number;
	igstINR: number;
	cgstINR?: number;
	sgstINR?: number;
	short: ShortPieces;
}): TransferPostingRow[] {
	const cost = paise(input.costINR);
	const arrived = paise(input.arrivedCostINR);
	const shortCost = cost - arrived;
	const shortRole = input.short === 'carrier_claim' ? 'carrier_claims_receivable' : 'transit_loss';
	if (!input.crossGstin)
		return [
			...(arrived ? [{ role: 'stock_in_hand', at: 'receiver' as const, debitPaise: arrived }] : []),
			...(shortCost ? [{ role: shortRole, at: 'receiver' as const, debitPaise: shortCost }] : []),
			{ role: 'stock_in_transit', at: 'sender', creditPaise: cost },
		];
	const tax = headPaise(input);
	const credit = HEADS.map((head) => ({ head, paise: cost ? Math.round((tax[head] * arrived) / cost) : 0 }));
	const taxTotal = tax.igst + tax.cgst + tax.sgst;
	const shortTax = taxTotal - credit.reduce((s, c) => s + c.paise, 0);
	return [
		...(arrived ? [{ role: 'stock_in_hand', at: 'receiver' as const, debitPaise: arrived }] : []),
		...credit
			.filter((c) => c.paise)
			.map((c) => ({ role: `input_${c.head}`, at: 'receiver' as const, debitPaise: c.paise })),
		...(shortCost + shortTax
			? [{ role: shortRole, at: 'receiver' as const, debitPaise: shortCost + shortTax }]
			: []),
		{ role: 'branch_account', at: 'receiver', creditPaise: cost + taxTotal },
	];
}

/**
 * REQUEST-37 (s.17(5)(h)): within one GSTIN, pieces short on arrival are goods lost, so the input tax claimed when they
 * were bought is taken back: each line's short value at its GST rate. A short line with no HSN or rate is named, since
 * its tax can't be worked out. A layer that kept no rate is rated by RS-HSN-RATES (`rates`) on the day it came in, or
 * on `day` (the arrival) when it never kept that day (`rateCameInAt`).
 */
export function transitLossInputTax(
	lines: readonly {
		sku: string;
		hsn: string | null;
		shortQuantity: number;
		shortValueINR: number;
		/** The layers the short pieces came from (audit R-04); each is taxed at the rate it came in at. */
		short: readonly DrawnLayer[];
	}[],
	rates: readonly TaxRuleEntry[],
	day: string,
): { taxINR: number; problems: BranchInvoiceProblem[] } {
	const problems: BranchInvoiceProblem[] = [];
	let tax = 0;
	for (const line of lines) {
		if (!line.shortQuantity || !line.shortValueINR) continue;
		if (!line.hsn) {
			problems.push({ sku: line.sku, problem: 'hsn_missing' });
			continue;
		}
		const partRates = line.short.map((part) => rateCameInAt(line.hsn, part, rates, day));
		if (partRates.includes(null)) {
			problems.push({ sku: line.sku, problem: 'hsn_rate_missing' });
			continue;
		}
		tax += line.short.reduce(
			(sum, part, i) =>
				sum + Math.round((paise(part.unitCostINR * part.quantity) * (partRates[i] as number)) / 100),
			0,
		);
	}
	return { taxINR: rupees(tax), problems };
}

/** What a claim on the carrier is worked out from: a transfer as kept once it is received. */
export interface ClaimedTransfer {
	short: ShortPieces | null;
	crossGstin: boolean;
	valueINR: number;
	branchInvoice: { igstINR: number; cgstINR?: number; sgstINR?: number } | null;
	lines: readonly { arrived: number | null; drawn: readonly DrawnLayer[] }[];
	claimEntries: readonly { kind: 'paid' | 'written_off'; amountINR: number; undone: object | null }[];
}

/** A claim on the carrier: what it was, what came in, what was written off, and what is still open. */
export interface CarrierClaim {
	amountINR: number;
	paidINR: number;
	writtenOffINR: number;
	openINR: number;
}

/** What the pieces that arrived cost, from each line's drawn layers and count: the figure the receive entry posts. */
export function arrivedCostINR(lines: readonly { arrived: number | null; drawn: readonly DrawnLayer[] }[]): number {
	return drawnValueINR(lines.flatMap((line) => splitArrived(line.drawn, line.arrived ?? 0).arrived));
}

/**
 * How a received transfer's claim on the carrier stands; null when none was made. The claim is the figure its receive
 * entry put on "Claims on carriers", worked out here by the same two rules from the layers and counts the transfer
 * keeps, so there is no second copy to fall behind. What was paid or written off counts while it is not undone.
 */
export function carrierClaimOf(transfer: ClaimedTransfer): CarrierClaim | null {
	if (transfer.short !== 'carrier_claim') return null;
	const claimed =
		transferReceivePosting({
			crossGstin: transfer.crossGstin,
			costINR: transfer.valueINR,
			arrivedCostINR: arrivedCostINR(transfer.lines),
			igstINR: transfer.branchInvoice?.igstINR ?? 0,
			cgstINR: transfer.branchInvoice?.cgstINR ?? 0,
			sgstINR: transfer.branchInvoice?.sgstINR ?? 0,
			short: 'carrier_claim',
		}).find((row) => row.role === 'carrier_claims_receivable')?.debitPaise ?? 0;
	const standing = (kind: 'paid' | 'written_off') =>
		transfer.claimEntries
			.filter((entry) => entry.kind === kind && !entry.undone)
			.reduce((sum, entry) => sum + paise(entry.amountINR), 0);
	const [paid, writtenOff] = [standing('paid'), standing('written_off')];
	return {
		amountINR: rupees(claimed),
		paidINR: rupees(paid),
		writtenOffINR: rupees(writtenOff),
		openINR: rupees(Math.max(0, claimed - paid - writtenOff)),
	};
}

/** Why money from the carrier, or a write-off, can't be put against a claim: none was made, none is open, or it is more. */
export function carrierClaimProblem(
	claim: CarrierClaim | null,
	amountINR: number,
): 'transfer_claim_none' | 'transfer_claim_settled' | 'transfer_claim_too_much' | null {
	if (!claim?.amountINR) return 'transfer_claim_none';
	if (!claim.openINR) return 'transfer_claim_settled';
	return paise(amountINR) > paise(claim.openINR) ? 'transfer_claim_too_much' : null;
}

/**
 * What the carrier won't pay leaves the claim for the loss. No input tax moves with it: within one GSTIN it was taken
 * back when the pieces were found missing (`transitLossInputTax`), and across GSTINs the receiver never took it and the
 * claim holds it already, so taking it back here would do it twice.
 */
export function claimWriteOffPosting(amountINR: number): TransferPostingRow[] {
	return [
		{ role: 'transit_loss', at: 'receiver', debitPaise: paise(amountINR) },
		{ role: 'carrier_claims_receivable', at: 'receiver', creditPaise: paise(amountINR) },
	];
}

/** The one GST rate every line of a branch invoice shares, for its print and page; null when they differ. */
export function oneRate(lines: readonly { ratePercent: number }[]): number | null {
	const rates = new Set(lines.map((l) => l.ratePercent));
	return rates.size === 1 ? (lines[0] as { ratePercent: number }).ratePercent : null;
}

/**
 * REQUEST-37: goods moved to a location in another State travel between two GSTINs, so each end needs its own GST
 * registration there; within one State a location without one simply shares the challan path.
 */
export function transferRegistrationProblem(input: {
	fromStateCode: string | undefined;
	toStateCode: string | undefined;
	fromGstin: string | null;
	toGstin: string | null;
}): 'transfer_sender_unregistered' | 'transfer_receiver_unregistered' | null {
	if (input.fromStateCode === input.toStateCode) return null;
	if (!input.fromGstin) return 'transfer_sender_unregistered';
	if (!input.toGstin) return 'transfer_receiver_unregistered';
	return null;
}

export type TransferEWayBillProblem = 'eway_bill_dates_missing' | 'eway_bill_ended';

/**
 * E-way bill actions brief EW6B (EB-D6): a number typed at packing is kept only with the portal's two dates, and the
 * goods can't leave on a bill that has already ended. That it was made no later than now, and ends after that, is the
 * date rules' (`transfer.ewayBillMadeAt`, `transfer.ewayBillValidUntil`).
 */
export function transferEWayBillProblem(input: {
	ewayBillNumber: string | null;
	madeAt: string | null | undefined;
	validUntil: string | null | undefined;
	now: string;
}): TransferEWayBillProblem | null {
	if (!input.ewayBillNumber?.trim()) return null;
	if (!input.madeAt || !input.validUntil) return 'eway_bill_dates_missing';
	return endMoment(input.validUntil) <= new Date(input.now) ? 'eway_bill_ended' : null;
}

/** N5: why Dispatch is off, one reason per unmet check; an empty list lets it go. */
export function dispatchBlockers(input: {
	lines: readonly { quantity: number; packed: number }[];
	sealNumber: string;
	ewayBillNeeded: boolean;
	ewayBillNumber: string | null;
	/** EW6B: the e-way bill's dates and the moment it would leave. */
	ewayBillMadeAt: string | null | undefined;
	ewayBillValidUntil: string | null | undefined;
	now: string;
}): Array<'not_all_packed' | 'seal_missing' | 'eway_bill_missing' | TransferEWayBillProblem> {
	const out: Array<'not_all_packed' | 'seal_missing' | 'eway_bill_missing' | TransferEWayBillProblem> = [];
	if (input.lines.some((l) => l.packed !== l.quantity)) out.push('not_all_packed');
	if (!input.sealNumber.trim()) out.push('seal_missing');
	if (input.ewayBillNeeded && !input.ewayBillNumber?.trim()) out.push('eway_bill_missing');
	const dates = transferEWayBillProblem({
		ewayBillNumber: input.ewayBillNumber,
		madeAt: input.ewayBillMadeAt,
		validUntil: input.ewayBillValidUntil,
		now: input.now,
	});
	if (dates) out.push(dates);
	return out;
}
