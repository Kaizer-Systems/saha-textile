import type { CreditNote, OrderLine, TaxInvoice, TaxInvoiceLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	invoiceLeft,
	moneyTakenBefore,
	notSentLines,
	noteTotals,
	piecesGoneBefore,
} from '../src/invoicing/credit-note-rules';
import { runningInvoiceTotals, splitTax } from '../src/invoicing/tax-invoice-rules';
import { invoiceMoney, noteMoney, orderMoney, type OrderMoney } from '../src/orders/order-money';
import { shrinkLine } from '../src/orders/shipments';
import { wholeRupeePaise } from '../src/orders/whole-rupees';

/**
 * What the buyer paid, the order's tax invoices and its credit notes always close: a whole-rupee order that leaves from
 * several places, with pieces cancelled by credit notes before the next place is invoiced and after the last one. Every
 * paper here is made by the rules that make the real ones (the invoice's lines and running total, the "not sent" note's
 * shares and its closing, the order line that keeps the rest), and the order's money is read by the one rule.
 */
type Line = Pick<OrderLine, 'lineId' | 'quantity' | 'lineTotalINR' | 'lineTotalPaid' | 'couponINR'> & {
	leftOut?: { quantity: number }[];
};
interface Place {
	/** The line's exact amount after its coupon, in paise; its pieces; how many of them can't go. */
	paise: number;
	pieces: number;
	leftOut?: number;
	couponPaise?: number;
}
type Cancel = { place: number; pieces: number };
interface Case {
	places: Place[];
	deliveryPaise?: number;
	/** Pieces cancelled by a credit note once the first `after` places are invoiced. */
	cancels: (Cancel & { after: number })[];
}

const paise = (inr: number) => Math.round(inr * 100);
const sum = (rows: readonly { totalINR: number }[]) => rows.reduce((total, row) => total + paise(row.totalINR), 0);

/** Plays one order out and says where its money and its papers stand after every step. */
function play({ places, deliveryPaise = 0, cancels }: Case) {
	let lines = places.map((place, index): Line => ({
		lineId: `l${index}`,
		quantity: place.pieces,
		lineTotalINR: (place.paise + (place.couponPaise ?? 0)) / 100,
		lineTotalPaid: (place.paise + (place.couponPaise ?? 0)) / 100,
		couponINR: (place.couponPaise ?? 0) / 100,
	}));
	const invoices: TaxInvoice[] = [];
	const notes: CreditNote[] = [];
	const asked = wholeRupeePaise(places.reduce((total, place) => total + place.paise, 0) + deliveryPaise);
	const money = (): OrderMoney =>
		orderMoney({
			cancelled: false,
			wholeRupees: true,
			lines,
			couponINR: lines.reduce((total, line) => total + paise(line.couponINR), 0) / 100,
			shippingINR: deliveryPaise / 100,
			payments: [{ id: 'p', amountINR: asked / 100, state: 'received' }],
			creditNotes: notes.map((note) => noteMoney(note)),
			invoices: invoices.map(invoiceMoney),
		});
	const invoice = (index: number) => {
		const place = places[index] as Place;
		if (place.leftOut)
			lines = lines.map((l) =>
				l.lineId === `l${index}` ? { ...l, leftOut: [{ quantity: place.leftOut as number }] } : l,
			);
		const good = place.pieces - (place.leftOut ?? 0);
		if (!good) return;
		// As the API bills part of a line: the line less the share of the pieces that stay behind.
		const net = place.paise - Math.round((place.paise * (place.leftOut ?? 0)) / place.pieces);
		const goods = {
			lineId: `l${index}`,
			quantity: good,
			ratePercent: 5,
			...splitTax(net / 100, 5, false),
		} as TaxInvoiceLine;
		const delivery = !invoices.length && deliveryPaise ? splitTax(deliveryPaise / 100, 5, false) : null;
		const head = (field: 'taxableINR' | 'cgstINR' | 'sgstINR') =>
			(paise(goods[field]) + paise(delivery?.[field] ?? 0)) / 100;
		const totals = runningInvoiceTotals(
			{
				taxableINR: head('taxableINR'),
				cgstINR: head('cgstINR'),
				sgstINR: head('sgstINR'),
				igstINR: 0,
				shippingINR: delivery ? deliveryPaise / 100 : 0,
				roundOffINR: 0,
				totalINR: 0,
			},
			invoices,
		);
		invoices.push({
			id: `ti${index}`,
			status: 'issued',
			lines: [goods],
			extraDeliveryINR: 0,
			...totals,
		} as unknown as TaxInvoice);
	};
	const cancel = ({ place, pieces }: Cancel) => {
		const on = invoices.find((row) => row.id === `ti${place}`) as TaxInvoice;
		const own = notes.filter((note) => note.invoiceId === on.id);
		const back = notSentLines(
			on,
			[{ lineId: `l${place}`, quantity: pieces, unitCostINR: 1, sold: true }],
			piecesGoneBefore(own),
			moneyTakenBefore(own),
			{ credit: false },
		);
		notes.push({
			id: `cn${notes.length}`,
			invoiceId: on.id,
			kind: 'not_sent',
			reason: '',
			status: 'issued',
			debitNoteId: null,
			refund: { status: 'due' },
			lines: back,
			...noteTotals(back, invoiceLeft(on, own)),
		} as unknown as CreditNote);
		lines = lines.flatMap((line) => {
			if (line.lineId !== `l${place}`) return [line];
			const kept = shrinkLine(line as OrderLine, line.quantity - pieces);
			return kept ? [kept as Line] : [];
		});
	};
	const wrong: string[] = [];
	const look = (step: number) => {
		const now = money();
		const papers = sum(invoices) - sum(notes);
		if (paise(now.dueINR)) wrong.push(`after ${step}: ₹${now.dueINR} due on a paid order`);
		if (paise(now.toRefundINR)) wrong.push(`after ${step}: ₹${now.toRefundINR} to refund with no document`);
		if (invoices.length === places.length && paise(now.worthINR) !== papers)
			wrong.push(`after ${step}: worth ₹${now.worthINR}, its papers ₹${papers / 100}`);
	};
	for (let index = 0; index < places.length; index += 1) {
		invoice(index);
		look(index + 1);
		for (const row of cancels.filter((entry) => entry.after === index + 1)) {
			cancel(row);
			look(index + 1);
		}
	}
	const end = money();
	// Paid, less what the invoices say, plus what the notes give back, is what is owed back: nothing is left over.
	const owed = asked - (sum(invoices) - sum(notes));
	if (paise(end.owedBackINR) !== owed)
		wrong.push(`at the end: ₹${end.owedBackINR} owed back, ₹${owed / 100} by the papers`);
	return { wrong, asked, invoiced: sum(invoices), noted: sum(notes), money: end, invoices, notes };
}

/** Plays every case and names the first few that do not close. */
function failures(cases: Iterable<Case>): { played: number; wrong: string[] } {
	const wrong: string[] = [];
	let played = 0;
	for (const one of cases) {
		played += 1;
		const found = play(one).wrong;
		if (found.length && wrong.length < 5) wrong.push(`${JSON.stringify(one)} → ${found.join('; ')}`);
	}
	return { played, wrong };
}

const TURNS = [0, 1, 24, 25, 47, 48, 49, 50, 51, 52, 75, 98, 99];

describe('what was paid, the tax invoices and the credit notes of an order close to zero', () => {
	it('one place: a piece of a line cancelled after its invoice, every paisa, one to three pieces', () => {
		function* cases(): Generator<Case> {
			for (let last = 0; last < 100; last += 1)
				for (const pieces of [2, 3])
					for (let gone = 1; gone <= pieces; gone += 1)
						yield {
							places: [{ paise: 200_000 + last, pieces }],
							cancels: [{ after: 1, place: 0, pieces: gone }],
						};
		}
		const { played, wrong } = failures(cases());
		expect(wrong).toEqual([]);
		expect(played).toBe(500);
	});

	it('two places: a note of part, and of all, of the first invoice before the second, then another after it', () => {
		function* cases(): Generator<Case> {
			for (let a = 0; a < 100; a += 1)
				for (const b of TURNS)
					for (const first of [1, 2, 3])
						for (const after of [
							null,
							{ after: 2, place: 1, pieces: 1 },
							{ after: 2, place: 1, pieces: 2 },
						])
							yield {
								places: [
									{ paise: 300_000 + a, pieces: 3 },
									{ paise: 200_000 + b, pieces: 2 },
								],
								deliveryPaise: 7_900,
								cancels: [{ after: 1, place: 0, pieces: first }, ...(after ? [after] : [])],
							};
		}
		expect(failures(cases()).wrong).toEqual([]);
	});

	it('two places: two notes on the first invoice, one on each side of the second', () => {
		function* cases(): Generator<Case> {
			for (let a = 0; a < 100; a += 1)
				for (const b of TURNS)
					yield {
						places: [
							{ paise: 300_000 + a, pieces: 3 },
							{ paise: 100_000 + b, pieces: 1 },
						],
						cancels: [
							{ after: 1, place: 0, pieces: 1 },
							{ after: 2, place: 0, pieces: 1 },
						],
					};
		}
		expect(failures(cases()).wrong).toEqual([]);
	});

	it('three and four places, with notes before the next invoice and after the last', () => {
		function* cases(): Generator<Case> {
			for (const a of TURNS)
				for (const b of TURNS)
					for (const c of TURNS) {
						const three = [
							{ paise: 200_000 + a, pieces: 2 },
							{ paise: 200_000 + b, pieces: 2 },
							{ paise: 200_000 + c, pieces: 2 },
						];
						yield {
							places: three,
							cancels: [
								{ after: 1, place: 0, pieces: 1 },
								{ after: 2, place: 1, pieces: 2 },
								{ after: 3, place: 2, pieces: 1 },
							],
						};
						yield {
							places: [...three, { paise: 100_048, pieces: 1 }],
							cancels: [
								{ after: 2, place: 0, pieces: 1 },
								{ after: 3, place: 1, pieces: 1 },
								{ after: 4, place: 0, pieces: 1 },
							],
						};
					}
		}
		expect(failures(cases()).wrong).toEqual([]);
	});

	it('a credit note taken back leaves its cancelled pieces to the lines: the papers are not read for them', () => {
		// Two sarees of ₹1,000.25 on an invoice of ₹2,001; one is off the order, and its note was cancelled.
		const order = (status: 'issued' | 'cancelled') =>
			orderMoney({
				cancelled: false,
				wholeRupees: true,
				lines: [{ lineId: 'a', quantity: 1, lineTotalINR: 1_000.25 }],
				couponINR: 0,
				shippingINR: 0,
				payments: [{ id: 'p', amountINR: 2_001, state: 'received' }],
				creditNotes: [
					{
						status,
						undone: false,
						piecesCancelled: true,
						totalINR: 1_000,
						exactINR: 1_000.25,
						refund: 'due',
					},
				],
				invoices: [{ status: 'issued', exactINR: 2_000.5, shippingINR: 0, lineIds: ['a'] }],
			});
		expect([order('issued').worthINR, order('issued').notesRefundableINR]).toEqual([1_001, 1_000]);
		expect([order('cancelled').worthINR, order('cancelled').toRefundINR]).toEqual([1_000, 1_001]);
	});

	it('reads an order coupon that is not on its lines as the order’s total does, and leaves an older order alone', () => {
		const input = {
			cancelled: false,
			lines: [
				{ lineId: 'a', quantity: 1, lineTotalINR: 600.4 },
				{ lineId: 'b', quantity: 1, lineTotalINR: 500 },
			],
			couponINR: 0.3,
			shippingINR: 0,
			payments: [],
			invoices: [
				invoiceMoney({
					status: 'issued',
					totalINR: 600,
					roundOffINR: -0.4,
					shippingINR: 0,
					lines: [{ lineId: 'a' }],
				}),
			],
		};
		expect(orderMoney({ ...input, wholeRupees: true }).worthINR).toBe(1_100);
		expect(orderMoney(input).worthINR).toBe(1_100.1);
		// A cancelled invoice bills nothing.
		const none = input.invoices.map((row) => ({ ...row, status: 'cancelled' as const }));
		expect(orderMoney({ ...input, wholeRupees: true, invoices: none }).worthINR).toBe(1_100);
	});

	it('with a coupon share, and a piece of the same line left out before another is cancelled', () => {
		function* cases(): Generator<Case> {
			for (let a = 0; a < 100; a += 1)
				for (const b of TURNS)
					for (const couponPaise of [0, 3_167])
						yield {
							places: [
								{ paise: 300_000 + a, pieces: 3, leftOut: 1, couponPaise },
								{ paise: 200_000 + b, pieces: 2, couponPaise },
							],
							cancels: [
								{ after: 1, place: 0, pieces: 1 },
								{ after: 2, place: 1, pieces: 1 },
							],
						};
		}
		expect(failures(cases()).wrong).toEqual([]);
	});
});
