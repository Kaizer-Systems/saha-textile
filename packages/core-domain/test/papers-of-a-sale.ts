import type {
	CreditNote,
	CreditNoteLine,
	DebitNote,
	GiftCardPromoBack,
	Order,
	TaxInvoice,
	TaxRuleEntry,
} from '@saha-textile/contracts';

import {
	promoCarryingPaise,
	promoLeftPaise,
	promoMeasure,
	promoShareAgain,
	spreadDiscount,
} from '../src/gift-cards/gift-card-rules';
import { gstr1 } from '../src/gst/gstr1-rules';
import {
	creditedByLines,
	creditLinesFor,
	creditNotePosting,
	creditNoteProblems,
	debitNotePosting,
	deliveryShareLine,
	invoiceLeft,
	keptPieceLines,
	linesByWhatIsLeft,
	linesOverTheirInvoice,
	moneyTakenBefore,
	noteTotals,
	notSentLines,
	piecesGoneBefore,
	PIECES_CANCELLED_REASON,
	priceAdjustmentLines,
	restockCost,
} from '../src/invoicing/credit-note-rules';
import { lineLeft } from '../src/invoicing/line-part';
import { creditNoteRefundShares, type RefundSharePayment } from '../src/invoicing/refund-voucher-rules';
import { buildInvoiceLines, invoicePosting, runningInvoiceTotals } from '../src/invoicing/tax-invoice-rules';
import { wholeRupeePaise } from '../src/orders/whole-rupees';
import { GST_LAW, HSN_RATES } from '../src/templates/law-packs';

/**
 * One sale played out on paper: its tax invoice, every credit note on it, the money back, the books and GSTR-1. Nothing
 * here works out an amount of its own: each paper is made by the rules the API makes it with, in the API's order (a
 * draft, the drafts that follow another note, the last look when it is issued). What is checked is what must hold
 * whatever is sold and in whatever order it comes back. The test beside it plays a share of the cases; the full sweep is
 * run by hand over the same function.
 */

const DAY = '2027-01-02';
const inPaise = (inr: number): number => Math.round(inr * 100);
const sumOf = (amounts: readonly number[]): number => amounts.reduce((sum, amount) => sum + amount, 0);
const COLUMNS = ['taxableINR', 'cgstINR', 'sgstINR', 'igstINR', 'totalINR'] as const;
type Column = (typeof COLUMNS)[number];
const HEADS = COLUMNS.slice(0, 4);

/** Every GST rate the rule data holds, each on a heading of its own, in force today and for any price. */
export const RATES: readonly TaxRuleEntry[] = [
	...new Map(HSN_RATES.entries.map((entry) => [entry.ratePercent, entry])).values(),
]
	.sort((a, b) => a.ratePercent - b.ratePercent)
	.map(({ hsnRate: _anyPrice, ...entry }, at) => ({ ...entry, code: String(5001 + at), to: null }));

export interface SoldLine {
	unitPaise: number;
	quantity: number;
	/** Which of `RATES`. */
	rate: number;
}
export interface Sale {
	/** Sold to another State: IGST; else CGST and SGST. */
	interState?: boolean;
	/** No GST on the paper: a seller under composition, or an export under a LUT. */
	untaxed?: 'composition' | 'export';
	lines: readonly SoldLine[];
	/** A coupon's or a sale event's money off, shared over the lines. */
	offPaise?: number;
	/** Promotional gift card money, shared over the lines as a discount is. */
	promoPaise?: number;
	deliveryPaise?: number;
	/** Whole rupees paid by these; what they leave is paid by the gateway. */
	paidBy?: Partial<Record<'wallet' | 'giftCard' | 'setOff', number>>;
}
export type Act =
	/** A draft, by its name: pieces that came back, pieces the buyer keeps for our fault, pieces an older note cancels. */
	| { do: 'back' | 'kept' | 'older'; line: number; pieces: number; as: number }
	/** A draft: a price agreed lower. */
	| { do: 'cut'; line: number; paise: number; as: number }
	/** A price agreed lower by so much of what the line has left, and the note issued at once. */
	| { do: 'cutAtOnce'; line: number; percent: number; as: number }
	/** Pieces cancelled before they left: drafted and issued in one step. */
	| { do: 'unsent'; line: number; pieces: number; delivery?: boolean; as: number }
	/** `before`: issued under the rules of an earlier release (`playSale`'s third argument). */
	| { do: 'issue'; note: number; before?: boolean }
	| { do: 'undo'; note: number; by: 'cancel' | 'debitNote' };

/** The rules an earlier release made its notes by. */
export interface RulesBefore {
	creditLinesFor: typeof creditLinesFor;
	noteTotals: typeof noteTotals;
}

type Note = CreditNote & { as: number };
/** What a piece cost: six tenths of its price, to the paisa. */
const costOf = (line: SoldLine): number => Math.round(line.unitPaise * 0.6) / 100;

/** What a note gives back before its Round off, in paise. */
const noteMoneyOf = (note: Note): number => sumOf(HEADS.map((column) => inPaise(note[column])));

/** The sale's order lines and tax invoice. */
function invoiced(sale: Sale) {
	const offs = (totalPaise: number, net: readonly number[]) => {
		const shares = spreadDiscount(
			net.map((netPaise, at) => ({ lineId: `l${at}`, netPaise })),
			totalPaise,
		);
		return net.map((_, at) => shares.get(`l${at}`) ?? 0);
	};
	const gross = sale.lines.map((line) => line.unitPaise * line.quantity);
	const coupon = offs(sale.offPaise ?? 0, gross);
	const afterCoupon = gross.map((paise, at) => paise - (coupon[at] as number));
	const promo = offs(sale.promoPaise ?? 0, afterCoupon);
	const net = afterCoupon.map((paise, at) => paise - (promo[at] as number));
	const built = buildInvoiceLines(
		sale.lines.map((line, at) => ({
			lineId: `l${at}`,
			sku: `SKU-${at}`,
			title: 'Saree',
			hsn: (RATES[line.rate] as TaxRuleEntry).code,
			quantity: line.quantity,
			unit: 'PCS',
			lineTotalINR: (net[at] as number) / 100,
		})),
		{
			interState: !!sale.interState,
			shippingINR: (sale.deliveryPaise ?? 0) / 100,
			composition: sale.untaxed === 'composition',
			zeroRated: sale.untaxed === 'export',
			on: DAY,
			rates: RATES,
		},
	);
	const invoice = {
		id: 'ti',
		number: 'INV/1',
		date: DAY,
		status: 'issued',
		buyer: { gstin: null },
		placeOfSupply: sale.interState ? '27' : '19',
		interState: !!sale.interState,
		lines: built.lines,
		...runningInvoiceTotals(built.totals, []),
	} as unknown as TaxInvoice;
	const order = {
		lines: sale.lines.map((line, at) => ({
			lineId: `l${at}`,
			quantity: line.quantity,
			lineTotalINR: (gross[at] as number) / 100,
			couponINR: ((coupon[at] as number) + (promo[at] as number)) / 100,
			promoINR: (promo[at] as number) / 100,
		})),
	} as unknown as Order;
	return { invoice, order };
}

/** Plays a sale and says, in words, everything that does not hold. */
export function playSale(sale: Sale, acts: readonly Act[], rulesBefore?: RulesBefore) {
	const wrong: string[] = [];
	const { invoice, order } = invoiced(sale);
	const notes: Note[] = [];
	const debits: DebitNote[] = [];
	const books = new Map<string, number>();
	const post = (what: string, rows: readonly { role: string; debitPaise?: number; creditPaise?: number }[]) => {
		const balance = sumOf(rows.map((row) => (row.debitPaise ?? 0) - (row.creditPaise ?? 0)));
		if (balance) wrong.push(`${what}: its entry is out by ${balance} paise`);
		if (rows.some((row) => (row.debitPaise ?? 0) < 0 || (row.creditPaise ?? 0) < 0))
			wrong.push(`${what}: its entry has an amount below nothing`);
		for (const row of rows)
			books.set(row.role, (books.get(row.role) ?? 0) + (row.debitPaise ?? 0) - (row.creditPaise ?? 0));
	};
	const standing = () => notes.filter((note) => note.status === 'issued' && !note.debitNoteId);
	const credited = (but?: Note) => {
		const before = standing().filter((note) => note !== but);
		return { notes: before, pieces: piecesGoneBefore(before), taken: moneyTakenBefore(before) };
	};
	const totalsOf = (lines: readonly CreditNoteLine[], before: readonly Note[]) =>
		noteTotals(lines, invoiceLeft(invoice, before));

	let apart = 1;
	const mixed = acts.some((act) => act.do === 'issue' && act.before);
	const named = (as: number) => notes.find((note) => note.as === as);
	const draft = (
		as: number,
		kind: CreditNote['kind'],
		reason: string,
		goods: readonly CreditNoteLine[],
		delivery = true,
	) => {
		const lines = delivery ? [...goods, deliveryShareLine(invoice)] : [...goods];
		const note = {
			...invoice,
			as,
			id: `note ${as}`,
			number: null,
			invoiceId: invoice.id,
			kind,
			reason,
			status: 'draft',
			debitNoteId: null,
			lines,
			...totalsOf(lines, credited().notes),
		} as unknown as Note;
		notes.push(note);
		return note;
	};
	const workedOut = (note: Note, old?: RulesBefore) => {
		const before = credited(note);
		if (!old) {
			const lines = linesByWhatIsLeft(invoice.lines, note, before.pieces, before.taken);
			return { before, lines, totals: totalsOf(lines, before.notes) };
		}
		const goods = note.lines.filter((line) => !line.delivery);
		const lines = [
			...old.creditLinesFor(invoice.lines, goods as never, before.pieces, before.taken),
			...note.lines.filter((line) => line.delivery),
		];
		return { before, lines, totals: old.noteTotals(lines, invoiceLeft(invoice, before.notes)) };
	};
	/** The other drafts follow, in the step that issued or undid a note. */
	const draftsFollow = () => {
		for (const note of notes.filter((one) => one.status === 'draft')) {
			const { lines, totals } = workedOut(note);
			Object.assign(note, { lines, ...totals });
		}
	};
	const issue = (note: Note, old?: RulesBefore) => {
		const { before, lines, totals } = workedOut(note, old);
		for (const column of COLUMNS)
			if (!old && totals[column] !== note[column])
				wrong.push(`${note.id}: ${column} ₹${note[column]} on the draft, ₹${totals[column]} when it is issued`);
		const problems = [
			...linesOverTheirInvoice(lines, invoice.lines, before.taken).map(({ sku }) => `more_than_the_line:${sku}`),
			...creditNoteProblems({
				lines,
				invoice,
				creditedINR: sumOf(before.notes.map((one) => inPaise(one.totalINR))) / 100,
				creditedExactINR: creditedByLines(before.notes),
				creditedPieces: before.pieces,
				kind: note.kind,
			}),
		];
		if (problems.length) throw new Error(`${note.id}: refused, ${problems.join(', ')}`);
		Object.assign(note, { lines, ...totals, status: 'issued', number: `CN/${note.id}`, date: DAY });
		if (noteMoneyOf(note) + inPaise(note.roundOffINR) !== inPaise(note.totalINR))
			wrong.push(`${note.id}: taxable, GST and Round off don't make its total`);
		if (old) apart += 1;
		else if (Math.abs(note.roundOffINR) >= apart) wrong.push(`${note.id}: a Round off of ₹${note.roundOffINR}`);
		if (!Number.isInteger(note.totalINR) || note.totalINR < 0) wrong.push(`${note.id}: ₹${note.totalINR}`);
		for (const line of old ? [] : lines) {
			if (COLUMNS.some((column) => line[column] < 0)) wrong.push(`${note.id}: a column below nothing`);
			// After a note of an earlier release, whose columns could be a paisa off, the last one takes that paisa back.
			if (!mixed && sumOf(HEADS.map((column) => inPaise(line[column]))) !== inPaise(line.totalINR))
				wrong.push(`${note.id}: a line's columns don't make its total`);
		}
		post(note.id, creditNotePosting({ totals: note, restockCostINR: restockCost(lines), commercial: false }));
		const after = moneyTakenBefore(standing());
		for (const line of invoice.lines)
			for (const column of COLUMNS)
				if (inPaise(after.get(line.lineId)?.[column] ?? 0) > inPaise(line[column]))
					wrong.push(`${note.id}: gives back more ${column} than ${line.sku} has`);
		if (sumOf(standing().map((one) => inPaise(one.totalINR))) > inPaise(invoice.totalINR))
			wrong.push(`${note.id}: the notes state more than the invoice`);
	};
	const undo = (note: Note, by: 'cancel' | 'debitNote') => {
		const posted = { totals: note, restockCostINR: restockCost(note.lines), commercial: false };
		post(`undo of ${note.id}`, debitNotePosting(posted));
		// The notes before and after it were rounded with it: the next one puts their sum right.
		apart += 1;
		if (by === 'cancel') note.status = 'cancelled';
		else {
			const debit = { ...note, id: `dn-${note.id}`, number: `DN/${note.id}`, creditNoteId: note.id };
			debits.push(debit as unknown as DebitNote);
			note.debitNoteId = debit.id;
		}
	};

	const costINR = sumOf(sale.lines.map((line) => inPaise(costOf(line)) * line.quantity)) / 100;
	post('the invoice', invoicePosting({ totals: invoice, advanceINR: invoice.totalINR, costINR }));
	const unitCost = (at: number) => costOf(sale.lines[at] as SoldLine);
	for (const act of acts) {
		const before = credited();
		if (act.do === 'issue') issue(named(act.note) as Note, act.before ? rulesBefore : undefined);
		else if (act.do === 'undo') {
			const note = named(act.note);
			// A price cut of nothing was never made.
			if (note) undo(note, act.by);
		} else {
			const lineId = `l${act.line}`;
			const cut = (paise: number) =>
				draft(
					act.as,
					'price_adjustment',
					'Price agreed lower',
					priceAdjustmentLines(
						invoice.lines,
						[{ lineId, lowerByINR: paise / 100 }],
						before.pieces,
						before.taken,
					),
					false,
				);
			if (act.do === 'cut') cut(act.paise);
			else if (act.do === 'cutAtOnce') {
				const sold = invoice.lines[act.line] as (typeof invoice.lines)[number];
				const left = inPaise(lineLeft(sold, before.taken.get(lineId)).totalINR);
				const paise = Math.floor((left * act.percent) / 100);
				if (paise) issue(cut(paise));
			} else if (act.do === 'kept')
				draft(
					act.as,
					'price_adjustment',
					'Faulty',
					keptPieceLines(invoice.lines, [{ lineId, quantity: act.pieces }], before.pieces, before.taken),
					false,
				);
			else if (act.do === 'older')
				draft(
					act.as,
					'price_adjustment',
					PIECES_CANCELLED_REASON,
					priceAdjustmentLines(
						invoice.lines,
						[{ lineId, lowerByINR: 1, piecesCancelled: act.pieces }],
						before.pieces,
						before.taken,
					),
					false,
				);
			else if (act.do === 'unsent')
				issue(
					draft(
						act.as,
						'not_sent',
						'',
						notSentLines(
							invoice,
							[{ lineId, quantity: act.pieces, unitCostINR: unitCost(act.line), sold: true }],
							before.pieces,
							before.taken,
							{ credit: !!act.delivery },
						),
						false,
					),
				);
			else
				draft(
					act.as,
					'goods_returned',
					'Did not like it',
					creditLinesFor(
						invoice.lines,
						[
							{
								lineId,
								quantity: act.pieces,
								outcome: 'restock' as const,
								unitCostINR: unitCost(act.line),
							},
						],
						before.pieces,
						before.taken,
					),
				);
		}
		if (act.do === 'issue' || act.do === 'undo' || act.do === 'unsent' || act.do === 'cutAtOnce') draftsFollow();
	}

	// What is left on the invoice: nothing of any piece that is gone, and the delivery charge unless it was given back.
	const back = standing();
	const gone = piecesGoneBefore(back);
	const taken = moneyTakenBefore(back);
	const wholeBack = sale.lines.every((line, at) => (gone.get(`l${at}`) ?? 0) >= line.quantity);
	const deliveryBack =
		!sale.deliveryPaise || back.some((note) => note.lines.some((l) => l.delivery && l.totalINR > 0));
	for (const [at, line] of sale.lines.entries()) {
		const sold = invoice.lines[at] as (typeof invoice.lines)[number];
		if ((gone.get(sold.lineId) ?? 0) < line.quantity) continue;
		for (const column of COLUMNS)
			if (inPaise(taken.get(sold.lineId)?.[column] ?? 0) !== inPaise(sold[column]))
				wrong.push(`${sold.sku}: ₹${taken.get(sold.lineId)?.[column]} back of ${column} ₹${sold[column]}`);
	}
	const noted = (column: Column | 'roundOffINR') => sumOf(back.map((note) => inPaise(note[column])));
	const allBack = wholeBack && deliveryBack;
	const exact = sumOf(HEADS.map(noted));
	const due = allBack ? inPaise(invoice.totalINR) : Math.min(inPaise(invoice.totalINR), wholeRupeePaise(exact));
	// The last note puts the sum right, as far as a note can: one of ₹0 gives nothing back, and none asks money back.
	const last = notes.filter((note) => note.number).at(-1);
	const settles = last && back.includes(last) && noteMoneyOf(last) && acts.at(-1)?.do !== 'undo';
	if (settles && noted('totalINR') !== due && (last.totalINR || noted('totalINR') < due))
		wrong.push(`the notes state ₹${noted('totalINR') / 100}, the running total is ₹${due / 100}`);
	if (allBack)
		for (const column of [...COLUMNS, 'roundOffINR'] as const)
			if (noted(column) !== inPaise(invoice[column]))
				wrong.push(
					`all came back: ${column} ₹${noted(column) / 100} on the notes, ₹${invoice[column]} invoiced`,
				);

	// The money: each note's refund over the payments as they paid, and the customer's account at the end.
	let rest = inPaise(invoice.totalINR);
	const ways = (['wallet', 'giftCard', 'setOff'] as const).map((way) => {
		const paise = Math.min(rest, sale.paidBy?.[way] ?? 0);
		rest -= paise;
		return [way, paise] as const;
	});
	const pays = Object.fromEntries(
		[...ways, ['rest', rest] as const].map(([way, paise]) => [
			way,
			paise > 0 ? [{ id: way, paidPaise: paise, leftPaise: paise }] : [],
		]),
	) as Record<'rest' | 'wallet' | 'giftCard' | 'setOff', RefundSharePayment[]>;
	for (const note of back) {
		if (!note.totalINR) continue;
		for (const [way, paise] of creditNoteRefundShares(pays, inPaise(note.totalINR))) {
			const pay = Object.values(pays)
				.flat()
				.find((one) => one.id === way) as RefundSharePayment;
			if (paise < 0 || paise > pay.leftPaise)
				wrong.push(`${note.id}: ${paise} paise back by ${way}, which has ${pay.leftPaise} left`);
			pay.leftPaise -= paise;
		}
	}
	const kept = sumOf(
		Object.values(pays)
			.flat()
			.map((pay) => pay.leftPaise),
	);
	if (kept !== inPaise(invoice.totalINR) - noted('totalINR'))
		wrong.push(
			`₹${kept / 100} of the buyer's money kept, by the papers ₹${invoice.totalINR - noted('totalINR') / 100}`,
		);
	if (allBack && kept) wrong.push(`all came back, but ₹${kept / 100} was not paid back`);
	post('the money in', [
		{ role: 'bank', debitPaise: inPaise(invoice.totalINR) },
		{ role: 'customer_advances', creditPaise: inPaise(invoice.totalINR) },
	]);
	post('the money back', [
		{ role: 'debtors_control', debitPaise: noted('totalINR') },
		{ role: 'bank', creditPaise: noted('totalINR') },
	]);
	const expected: Record<string, number> = {
		customer_advances: 0,
		debtors_control: 0,
		bank: inPaise(invoice.totalINR) - noted('totalINR'),
		sales_returns: noted('taxableINR'),
		sales: -inPaise(invoice.taxableINR),
		output_cgst: noted('cgstINR') - inPaise(invoice.cgstINR),
		output_sgst: noted('sgstINR') - inPaise(invoice.sgstINR),
		output_igst: noted('igstINR') - inPaise(invoice.igstINR),
		rounding_off: noted('roundOffINR') - inPaise(invoice.roundOffINR),
	};
	for (const [role, paise] of Object.entries(expected))
		if ((books.get(role) ?? 0) !== paise) wrong.push(`books: ${role} at ${books.get(role)} paise, not ${paise}`);

	// Promotional gift card money goes back with its pieces, as a balance again.
	if (sale.promoPaise && back.every((note) => note.kind === 'goods_returned')) {
		const draws = [
			{ amountINR: sumOf(order.lines.map((line) => inPaise(line.promoINR ?? 0))) / 100, refundedINR: 0 },
		];
		const promoBacks: GiftCardPromoBack[] = [];
		for (const note of back) {
			const pieces = note.lines.filter((l) => !l.delivery).map(({ lineId, quantity }) => ({ lineId, quantity }));
			const share = promoShareAgain(
				{
					leftPaise: promoLeftPaise(draws),
					carryingPaise: promoCarryingPaise({ lines: order.lines, promoBacks }),
					valuePaise: promoMeasure(order.lines, pieces).valuePaise,
				},
				[],
			);
			(draws[0] as { refundedINR: number }).refundedINR += share.sharePaise / 100;
			promoBacks.push({
				amountINR: share.sharePaise / 100,
				valueINR: share.valuePaise / 100,
				reason: 'credit_note',
			} as unknown as GiftCardPromoBack);
		}
		if (wholeBack && promoLeftPaise(draws))
			wrong.push(`promotional money: ${promoLeftPaise(draws)} paise never came back`);
	}

	// GSTR-1: what the return reports is the invoice less its notes, in the tables and in the HSN summary.
	const numbered = notes.filter((note) => note.number);
	const { portal, problems } = gstr1({
		gstin: '19AAAAA0000A1Z5',
		month: DAY.slice(0, 7),
		invoices: [invoice],
		creditNotes: numbered,
		debitNotes: debits,
		originals: new Map([[invoice.id, invoice]]),
		hsnDigits: 4,
		law: GST_LAW.entries,
		issued: [],
		documentRows: [],
	});
	if (problems.length) wrong.push(`GSTR-1: ${problems.map(({ problem }) => problem).join(', ')}`);
	const hsn = portal.hsn.hsn_b2c;
	const reported = (pick: (row: (typeof hsn)[number]) => number) => sumOf(hsn.map((row) => inPaise(pick(row))));
	const rows = { taxableINR: 'txval', cgstINR: 'camt', sgstINR: 'samt', igstINR: 'iamt' } as const;
	for (const [column, field] of Object.entries(rows) as [keyof typeof rows, (typeof rows)[keyof typeof rows]][])
		if (reported((row) => row[field]) !== inPaise(invoice[column]) - noted(column))
			wrong.push(`GSTR-1: ${column} ${reported((row) => row[field])} paise, not the invoice less its notes`);

	return { wrong, invoice, notes };
}
