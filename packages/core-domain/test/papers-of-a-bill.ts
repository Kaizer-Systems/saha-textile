import type { PurchaseReturn } from '@saha-textile/contracts';

import { billTotals, type MoneyRow, purchaseEntryPosting, purchaseReturnPosting } from '../src/ledger/money-postings';
import { computePurchaseEntry, type PurchaseTaxType } from '../src/purchasing/purchase-entry-math';
import { computeReturnTotals, returnByItsBill, type ReturnedBill } from '../src/purchasing/purchase-return-rules';
import type { Draw } from './sales-to-play';
import { RATES } from './papers-of-a-sale';

/**
 * One supplier's bill played out on paper: its purchase entry, every return to the supplier, and the books. Each paper is
 * made by the rules the API makes it with: a draft by what stands when it is made, and once more when it is sent. The
 * test beside it plays a share of the cases; the full sweep is run by hand over the same function.
 */

const inPaise = (inr: number): number => Math.round(inr * 100);
const sumOf = (amounts: readonly number[]): number => amounts.reduce((sum, amount) => sum + amount, 0);
const COLUMNS = ['taxableINR', 'cgstINR', 'sgstINR', 'igstINR', 'totalINR'] as const;

export interface BillLine {
	unitPaise: number;
	quantity: number;
	ratePct: number;
	free?: boolean;
	metre?: boolean;
}
export interface Bill {
	taxType: PurchaseTaxType;
	pricesIncludeGst?: boolean;
	freightPaise?: number;
	freightRatePct?: number;
	/** The GST is claimed; else it is part of the goods' cost (a buyer under composition, a blocked credit). */
	claimed: boolean;
	lines: readonly BillLine[];
}
export type BillAct =
	/** A return's draft, by its name: pieces of one or more lines. */
	| { do: 'draft'; picks: readonly { line: number; pieces: number }[]; as: number }
	| { do: 'send'; doc: number }
	/** A sent return taken back: its pieces are on the bill again. */
	| { do: 'cancel'; doc: number };

/** The purchase entry of a bill, as much of it as returns read. */
export function entered(bill: Bill): { entry: ReturnedBill; totalINR: number; taxableINR: number } {
	const math = computePurchaseEntry({
		taxType: bill.taxType,
		pricesIncludeGst: !!bill.pricesIncludeGst,
		freightINR: (bill.freightPaise ?? 0) / 100,
		freightGstRatePct: bill.freightRatePct ?? 0,
		roundOffINR: 0,
		printedTotalINR: null,
		itcClaimable: bill.claimed,
		priceChangeWarnPct: 100,
		marginFloorPct: 0,
		lines: bill.lines.map((line, at) => ({
			lineId: `l${at}`,
			soldBy: line.metre ? 'metre' : 'piece',
			quantity: line.quantity,
			unitPriceINR: line.unitPaise / 100,
			freeOnBill: !!line.free,
			gstRatePct: line.ratePct,
			sellingPriceINR: 0,
			lastPriceINR: null,
			hsnOnBill: null,
			productHsn: null,
			disabled: false,
			notOrdered: false,
		})),
	});
	return {
		entry: {
			taxType: bill.taxType,
			totals: math.totals,
			lines: math.lines.map((line, at) => ({ ...line, quantity: (bill.lines[at] as BillLine).quantity })),
		},
		totalINR: math.totals.totalINR,
		taxableINR: math.totals.taxableINR,
	};
}

/** Plays a bill and says, in words, everything that does not hold. */
export function playBill(bill: Bill, acts: readonly BillAct[]) {
	const wrong: string[] = [];
	const { entry, totalINR, taxableINR } = entered(bill);
	const billed = { ...entry.totals, taxableINR, totalINR };
	const docs: PurchaseReturn[] = [];
	const books = new Map<string, number>();
	const post = (what: string, rows: readonly MoneyRow[], sign = 1) => {
		const moves = rows.map((row) => sign * ((row.debitPaise ?? 0) - (row.creditPaise ?? 0)));
		if (sumOf(moves)) wrong.push(`${what}: its entry is out by ${sumOf(moves)} paise`);
		rows.forEach(({ ledger }, at) => {
			const role = (ledger as { role: string }).role;
			books.set(role, (books.get(role) ?? 0) + (moves[at] as number));
		});
	};
	post('the bill', purchaseEntryPosting(billTotals(billed, bill.claimed)));
	const named = (as: number) => docs.findIndex((doc) => doc.id === `return ${as}`);
	for (const act of acts) {
		if (act.do === 'draft') {
			const picks = act.picks.map(({ line, pieces }) => ({ entryLineId: `l${line}`, quantity: pieces }));
			const { lines, ...totals } = computeReturnTotals(entry, picks, docs);
			docs.push({
				id: `return ${act.as}`,
				status: 'draft',
				writeOff: null,
				...totals,
				lines: picks.map((pick, at) => ({ ...pick, ...lines[at] })),
			} as unknown as PurchaseReturn);
			continue;
		}
		const at = named(act.doc);
		const doc = docs[at] as PurchaseReturn;
		if (act.do === 'cancel') {
			docs[at] = { ...doc, status: 'cancelled' };
			post(`${doc.id} cancelled`, purchaseReturnPosting(billTotals(doc, bill.claimed)), -1);
			continue;
		}
		const sent = { ...returnByItsBill(doc, entry, docs), status: 'sent' as const };
		docs[at] = sent;
		post(sent.id, purchaseReturnPosting(billTotals(sent, bill.claimed)));
		if (COLUMNS.some((column) => sent[column] < 0)) wrong.push(`${sent.id}: a column below nothing`);
		const heads = sumOf(COLUMNS.slice(0, 4).map((column) => inPaise(sent[column])));
		if (heads !== inPaise(sent.totalINR)) wrong.push(`${sent.id}: its columns don't make its total`);
		if (sumOf(sent.lines.map((line) => inPaise(line.totalINR))) !== heads)
			wrong.push(`${sent.id}: its lines don't make its total`);
		const standing = docs.filter((one) => one.status === 'sent');
		for (const column of COLUMNS)
			if (sumOf(standing.map((one) => inPaise(one[column]))) > inPaise(billed[column]))
				wrong.push(`${sent.id}: more ${column} back than the bill has`);
	}
	const standing = docs.filter((doc) => doc.status === 'sent');
	const back = (at: number) =>
		sumOf(standing.flatMap((doc) => doc.lines).map((l) => (l.entryLineId === `l${at}` ? l.quantity : 0)));
	if (bill.lines.every((line, at) => back(at) === line.quantity)) {
		for (const column of COLUMNS) {
			const returned = sumOf(standing.map((doc) => inPaise(doc[column])));
			if (returned !== inPaise(billed[column]))
				wrong.push(
					`all went back: ${column} ₹${returned / 100} on the returns, ₹${billed[column]} on the bill`,
				);
		}
		// The goods, the GST credit taken and the supplier's account: all at nil.
		for (const [role, paise] of books) if (paise) wrong.push(`books: ${role} at ${paise} paise when all went back`);
	}
	return { wrong, billed, docs };
}

/**
 * Any supplier's bill: one to four lines at any rate, some free, some by the metre, with freight at a rate of its own,
 * claimed or in the cost; its pieces going back in any order, some drafted together, some cancelled and sent again.
 */
export function anyBill(draw: Draw): { bill: Bill; acts: BillAct[] } {
	const rate = () => (draw(4) ? (RATES[draw(RATES.length)] as (typeof RATES)[number]).ratePercent : 0);
	const lines = Array.from({ length: 1 + draw(4) }, () => ({
		unitPaise: 1 + draw(draw(6) ? 500_000 : 100),
		quantity: 1 + draw(draw(3) ? 5 : 12),
		ratePct: rate(),
		free: !draw(9),
		metre: !draw(6),
	}));
	// Freight needs a line to be shared on.
	if (lines.every((line) => line.free)) (lines[0] as (typeof lines)[number]).free = false;
	const bill: Bill = {
		taxType: (['intra_state', 'inter_state', 'none'] as const)[draw(5) ? draw(2) : 2] as PurchaseTaxType,
		pricesIncludeGst: !draw(2),
		...(draw(3) ? { freightPaise: 1 + draw(50_000), freightRatePct: rate() } : {}),
		claimed: !!draw(2),
		lines: lines.map((line) => (line.metre ? { ...line, unitPaise: line.unitPaise + 100 } : line)),
	};
	const out = lines.map((line) => line.quantity);
	const open: { as: number; picks: { line: number; pieces: number }[] }[] = [];
	const sent: typeof open = [];
	const acts: BillAct[] = [];
	const stopsAt = draw(5) ? 0 : draw(sumOf(out));
	for (let as = 0, cancels = draw(4); ;) {
		if (sumOf(out) <= stopsAt && !open.length) break;
		const what = draw(6);
		if (open.length && (what < 3 || sumOf(out) <= stopsAt)) {
			const [next] = open.splice(draw(open.length), 1) as [(typeof open)[number]];
			acts.push({ do: 'send', doc: next.as });
			sent.push(next);
		} else if (cancels && sent.length && what === 3) {
			cancels -= 1;
			const [back] = sent.splice(draw(sent.length), 1) as [(typeof sent)[number]];
			acts.push({ do: 'cancel', doc: back.as });
			for (const { line, pieces } of back.picks) (out[line] as number) += pieces;
		} else {
			const picks = out.flatMap((left, line) => {
				const pieces = draw(left + 1);
				return pieces ? [{ line, pieces }] : [];
			});
			if (!picks.length) continue;
			for (const { line, pieces } of picks) (out[line] as number) -= pieces;
			acts.push({ do: 'draft', picks, as });
			open.push({ as, picks });
			as += 1;
		}
	}
	return { bill, acts };
}
