import { describe, expect, it } from 'vitest';

import {
	type DrawnLayer,
	TRANSFER_LEDGERS,
	branchInvoice,
	carrierClaimOf,
	carrierClaimProblem,
	claimWriteOffPosting,
	dispatchBlockers,
	drawnValueINR,
	gstinsInOneState,
	oneRate,
	splitArrived,
	transferDispatchPosting,
	transferEWayBillProblem,
	transferLeftAt,
	transferLeftOn,
	transferReceivePosting,
	transferConsignmentINR,
	transferOutlookINR,
	transferRegistrationProblem,
	transitLossInputTax,
} from '../src/locations/transfer-rules';
import { aboveEWayBillLimit } from '../src/edocs/eway-limit';
import { HSN_RATES } from '../src/templates/law-packs';

/** RS-HSN-RATES as shipped (owner lock 12 Dec 2026: rates are data), read on a day after the 22 Sep 2025 bands. */
const RATES = HSN_RATES.entries;
const DAY = '2026-01-15';

/** Stock transfers (accounts brief N): the postings, the branch invoice, the layers that travel, and Dispatch's checks. */

const sum = (rows: { debitPaise?: number; creditPaise?: number }[], side: 'debitPaise' | 'creditPaise') =>
	rows.reduce((total, row) => total + (row[side] ?? 0), 0);

describe('a transfer within one GSTIN', () => {
	it('moves the cost into Stock in transit on dispatch, and on receipt into the receiver’s stock less what is short', () => {
		expect(transferDispatchPosting({ crossGstin: false, costINR: 46_200, igstINR: 0 })).toEqual([
			{ role: 'stock_in_transit', at: 'sender', debitPaise: 4_620_000 },
			{ role: 'stock_in_hand', at: 'sender', creditPaise: 4_620_000 },
		]);
		const received = transferReceivePosting({
			crossGstin: false,
			costINR: 18_600,
			arrivedCostINR: 18_290,
			igstINR: 0,
			short: 'carrier_claim',
		});
		expect(received).toEqual([
			{ role: 'stock_in_hand', at: 'receiver', debitPaise: 1_829_000 },
			{ role: 'carrier_claims_receivable', at: 'receiver', debitPaise: 31_000 },
			{ role: 'stock_in_transit', at: 'sender', creditPaise: 1_860_000 },
		]);
		expect(
			transferReceivePosting({
				crossGstin: false,
				costINR: 100,
				arrivedCostINR: 100,
				igstINR: 0,
				short: 'transit_loss',
			}),
		).toHaveLength(2);
		// Nothing arrived: it is all a loss.
		expect(
			transferReceivePosting({
				crossGstin: false,
				costINR: 100,
				arrivedCostINR: 0,
				igstINR: 0,
				short: 'transit_loss',
			}),
		).toEqual([
			{ role: 'transit_loss', at: 'receiver', debitPaise: 10_000 },
			{ role: 'stock_in_transit', at: 'sender', creditPaise: 10_000 },
		]);
	});
});

describe('a transfer to another GSTIN (N8)', () => {
	it('is supplied at cost with IGST against the branch account, and the receiver takes credit only on what arrived', () => {
		const out = transferDispatchPosting({ crossGstin: true, costINR: 10_000, igstINR: 500 });
		expect(out).toEqual([
			{ role: 'branch_account', at: 'sender', debitPaise: 1_050_000 },
			{ role: 'branch_transfer_sales', at: 'sender', creditPaise: 1_000_000 },
			{ role: 'output_igst', at: 'sender', creditPaise: 50_000 },
			{ role: 'cost_of_goods_sold', at: 'sender', debitPaise: 1_000_000 },
			{ role: 'stock_in_hand', at: 'sender', creditPaise: 1_000_000 },
		]);
		expect(sum(out, 'debitPaise')).toBe(sum(out, 'creditPaise'));
		expect(transferDispatchPosting({ crossGstin: true, costINR: 100, igstINR: 0 })).toHaveLength(4);
		const back = transferReceivePosting({
			crossGstin: true,
			costINR: 10_000,
			arrivedCostINR: 8_000,
			igstINR: 500,
			short: 'transit_loss',
		});
		expect(back).toEqual([
			{ role: 'stock_in_hand', at: 'receiver', debitPaise: 800_000 },
			{ role: 'input_igst', at: 'receiver', debitPaise: 40_000 },
			{ role: 'transit_loss', at: 'receiver', debitPaise: 210_000 },
			{ role: 'branch_account', at: 'receiver', creditPaise: 1_050_000 },
		]);
		expect(sum(back, 'debitPaise')).toBe(sum(back, 'creditPaise'));
		// All arrived, no tax: just stock against the branch account; none arrived: all of it a loss.
		expect(
			transferReceivePosting({
				crossGstin: true,
				costINR: 100,
				arrivedCostINR: 100,
				igstINR: 0,
				short: 'transit_loss',
			}),
		).toEqual([
			{ role: 'stock_in_hand', at: 'receiver', debitPaise: 10_000 },
			{ role: 'branch_account', at: 'receiver', creditPaise: 10_000 },
		]);
		expect(
			transferReceivePosting({
				crossGstin: true,
				costINR: 0,
				arrivedCostINR: 0,
				igstINR: 0,
				short: 'carrier_claim',
			}),
		).toEqual([{ role: 'branch_account', at: 'receiver', creditPaise: 0 }]);
	});

	it('works out the branch invoice line by line, naming a line with no HSN or no rate', () => {
		const invoice = branchInvoice(
			[
				{ sku: 'SAREE', hsn: '5007', quantity: 2, valueINR: 6_000 },
				{ sku: 'KURTA', hsn: '6211', quantity: 1, valueINR: 3_000 },
				{ sku: 'NOHSN', hsn: null, quantity: 1, valueINR: 10 },
				{ sku: 'TOY', hsn: '9503', quantity: 1, valueINR: 10 },
				{ sku: 'ZERO', hsn: '5007', quantity: 0, valueINR: 0 },
			],
			false,
			DAY,
			RATES,
		);
		expect(invoice.problems).toEqual([
			{ sku: 'NOHSN', problem: 'hsn_missing' },
			{ sku: 'TOY', problem: 'hsn_rate_missing' },
		]);
		expect(invoice.lines.map((l) => [l.sku, l.ratePercent, l.igstINR])).toEqual([
			['SAREE', 5, 300],
			['KURTA', 18, 540],
			['ZERO', 5, 0],
		]);
		expect([invoice.taxableINR, invoice.igstINR, invoice.totalINR]).toEqual([9_000, 840, 9_840]);
	});

	it('gives each line back with what else it carries, so its tax is kept under its own id', () => {
		const { lines } = branchInvoice(
			[
				{ lineId: 'l1', sku: 'KURTA', hsn: '6211', quantity: 1, valueINR: 2_000 },
				{ lineId: 'l2', sku: 'KURTA', hsn: '6211', quantity: 1, valueINR: 3_000 },
			],
			true,
			DAY,
			RATES,
		);
		expect(lines.map((l) => [l.lineId, l.ratePercent, l.cgstINR, l.sgstINR])).toEqual([
			['l1', 5, 50, 50],
			['l2', 18, 270, 270],
		]);
	});
});

describe('the cost layers that travel (D15)', () => {
	const drawn = [
		{ layerId: 'new', quantity: 2, unitCostINR: 320, receivedAt: '2026-11-10T00:00:00.000Z' },
		{ layerId: 'old', quantity: 1, unitCostINR: 300, receivedAt: '2026-10-01T00:00:00.000Z' },
	];

	it('values what was drawn, and gives what arrived the oldest layers, what is short the newest', () => {
		expect(drawnValueINR(drawn)).toBe(940);
		expect(splitArrived(drawn, 2)).toEqual({
			arrived: [
				{ layerId: 'old', quantity: 1, unitCostINR: 300, receivedAt: '2026-10-01T00:00:00.000Z' },
				{ layerId: 'new', quantity: 1, unitCostINR: 320, receivedAt: '2026-11-10T00:00:00.000Z' },
			],
			short: [{ layerId: 'new', quantity: 1, unitCostINR: 320, receivedAt: '2026-11-10T00:00:00.000Z' }],
			shortValueINR: 320,
		});
		expect(splitArrived(drawn, 0)).toMatchObject({ arrived: [], shortValueINR: 940 });
		expect(splitArrived(drawn, 0).short.map((l) => [l.layerId, l.quantity])).toEqual([
			['old', 1],
			['new', 2],
		]);
		expect(splitArrived(drawn, 3)).toMatchObject({ short: [], shortValueINR: 0 });
	});
});

/** EW6B: made 1 Dec, 4:10 pm and valid until 2 Dec, 11:59 pm, India time; checked at 1 Dec, 4:30 pm. */
const MADE = '2026-12-01T10:40:00.000Z';
const VALID = '2026-12-02T18:29:00.000Z';
const NOW = '2026-12-01T11:00:00.000Z';

describe('why Dispatch is off (N5)', () => {
	it('names every check not met, and none when all are', () => {
		expect(
			dispatchBlockers({
				lines: [
					{ quantity: 4, packed: 4 },
					{ quantity: 6, packed: 5 },
				],
				sealNumber: ' ',
				ewayBillNeeded: true,
				ewayBillNumber: null,
				ewayBillMadeAt: null,
				ewayBillValidUntil: null,
				now: NOW,
			}),
		).toEqual(['not_all_packed', 'seal_missing', 'eway_bill_missing']);
		expect(
			dispatchBlockers({
				lines: [{ quantity: 1, packed: 1 }],
				sealNumber: 'S-55120',
				ewayBillNeeded: true,
				ewayBillNumber: '341012345678',
				ewayBillMadeAt: MADE,
				ewayBillValidUntil: VALID,
				now: NOW,
			}),
		).toEqual([]);
		expect(
			dispatchBlockers({
				lines: [],
				sealNumber: 'S-1',
				ewayBillNeeded: false,
				ewayBillNumber: null,
				ewayBillMadeAt: undefined,
				ewayBillValidUntil: undefined,
				now: NOW,
			}),
		).toEqual([]);
	});

	it('keeps a typed e-way bill only with its two dates, and not yet ended (EW6B, EB-D6)', () => {
		const typed = (madeAt: string | null | undefined, validUntil: string | null | undefined, now = NOW) =>
			transferEWayBillProblem({ ewayBillNumber: '14102345679012', madeAt, validUntil, now });
		expect(transferEWayBillProblem({ ewayBillNumber: ' ', madeAt: null, validUntil: null, now: NOW })).toBeNull();
		expect(transferEWayBillProblem({ ewayBillNumber: null, madeAt: null, validUntil: null, now: NOW })).toBeNull();
		expect(typed(MADE, VALID)).toBeNull();
		expect([typed(null, VALID), typed(MADE, undefined)]).toEqual([
			'eway_bill_dates_missing',
			'eway_bill_dates_missing',
		]);
		// Its last minute, 11:59 pm, counts in full; ended at midnight, and after.
		expect(typed(MADE, VALID, '2026-12-02T18:29:59.999Z')).toBeNull();
		expect([
			typed(MADE, VALID, '2026-12-02T18:30:00.000Z'),
			typed(MADE, VALID, '2026-12-03T00:00:00.000Z'),
		]).toEqual(['eway_bill_ended', 'eway_bill_ended']);
		// Under the threshold a number typed anyway still needs its dates; Dispatch names the dates, not the number.
		expect(
			dispatchBlockers({
				lines: [],
				sealNumber: 'S-1',
				ewayBillNeeded: false,
				ewayBillNumber: '14102345679012',
				ewayBillMadeAt: MADE,
				ewayBillValidUntil: null,
				now: NOW,
			}),
		).toEqual(['eway_bill_dates_missing']);
	});

	it('adds the transit loss and carrier claim ledgers to the shared chart', () => {
		expect(TRANSFER_LEDGERS.map((l) => [l.key, l.groupKey])).toEqual([
			['transit_loss', 'indirect_expenses'],
			['carrier_claims_receivable', 'loans_and_advances'],
		]);
	});
});

describe('two GSTINs in one State, other States, and goods lost (REQUEST-37)', () => {
	it('reads one State from the GSTINs’ first two digits', () => {
		expect(gstinsInOneState('19DBYPS6736R1ZZ', '19DBYPS6736R2ZY')).toBe(true);
		expect(gstinsInOneState('19DBYPS6736R1ZZ', '21DBYPS6736R1ZX')).toBe(false);
	});

	it('bills a branch in the same State with CGST and SGST at half the rate each', () => {
		const invoice = branchInvoice(
			[
				{ sku: 'SAREE', hsn: '5007', quantity: 2, valueINR: 6_000.5 },
				{ sku: 'KURTA', hsn: '6211', quantity: 1, valueINR: 3_000 },
			],
			true,
			DAY,
			RATES,
		);
		// 2.5% of 6,000.50 = 150.0125 → 150.01 each; 9% of 3,000 = 270 each.
		expect(invoice.lines.map((l) => [l.sku, l.ratePercent, l.cgstINR, l.sgstINR, l.igstINR])).toEqual([
			['SAREE', 5, 150.01, 150.01, 0],
			['KURTA', 18, 270, 270, 0],
		]);
		expect([invoice.taxableINR, invoice.cgstINR, invoice.sgstINR, invoice.igstINR, invoice.totalINR]).toEqual([
			9_000.5, 420.01, 420.01, 0, 9_840.52,
		]);
	});

	it('posts CGST and SGST out at dispatch, and in on what arrived, the short share into the claim', () => {
		const out = transferDispatchPosting({
			crossGstin: true,
			costINR: 10_000,
			igstINR: 0,
			cgstINR: 250,
			sgstINR: 250,
		});
		expect(out.map((r) => [r.role, r.debitPaise ?? -(r.creditPaise ?? 0)])).toEqual([
			['branch_account', 1_050_000],
			['branch_transfer_sales', -1_000_000],
			['output_cgst', -25_000],
			['output_sgst', -25_000],
			['cost_of_goods_sold', 1_000_000],
			['stock_in_hand', -1_000_000],
		]);
		const back = transferReceivePosting({
			crossGstin: true,
			costINR: 10_000,
			arrivedCostINR: 8_000,
			igstINR: 0,
			cgstINR: 250,
			sgstINR: 250,
			short: 'carrier_claim',
		});
		expect(back.map((r) => [r.role, r.debitPaise ?? -(r.creditPaise ?? 0)])).toEqual([
			['stock_in_hand', 800_000],
			['input_cgst', 20_000],
			['input_sgst', 20_000],
			['carrier_claims_receivable', 210_000],
			['branch_account', -1_050_000],
		]);
		expect(sum(back, 'debitPaise')).toBe(sum(back, 'creditPaise'));
	});

	const layer = (unitCostINR: number, over: Partial<DrawnLayer> = {}): DrawnLayer => ({
		layerId: 'l',
		quantity: 1,
		unitCostINR,
		receivedAt: '2026-10-01T00:00:00.000Z',
		...over,
	});

	it('takes back the input tax of short pieces at the rate each came in at, not today’s (audit R-04)', () => {
		// A ₹1,100 kurta bought in Aug 2025 carried 12%; today's band would say 5%. A kept rate wins over either.
		const kurtas = [
			layer(1_100, { receivedAt: '2025-08-01T06:30:00.000Z' }),
			layer(1_100, { quantity: 2, receivedAt: '2025-10-01T06:30:00.000Z' }),
			layer(1_000, { inputTaxRatePct: 12 }),
			layer(1_000, { inputTaxRatePct: null }),
		];
		expect(
			transitLossInputTax(
				[{ sku: 'KURTA', hsn: '6211', shortQuantity: 5, shortValueINR: 5_300, short: kurtas }],
				RATES,
				DAY,
			),
		).toEqual({ taxINR: 132 + 110 + 120 + 50, problems: [] });
	});

	it('takes back the input tax of pieces lost within one GSTIN, at each short line’s rate, naming a line it can’t price', () => {
		expect(
			transitLossInputTax(
				[
					{ sku: 'SAREE', hsn: '5007', shortQuantity: 1, shortValueINR: 4_200, short: [layer(4_200)] },
					{ sku: 'KURTA', hsn: '6211', shortQuantity: 1, shortValueINR: 3_000, short: [layer(3_000)] },
					{ sku: 'ALL-HERE', hsn: null, shortQuantity: 0, shortValueINR: 0, short: [] },
					{ sku: 'FREE', hsn: '5007', shortQuantity: 2, shortValueINR: 0, short: [] },
				],
				RATES,
				DAY,
			),
		).toEqual({ taxINR: 750, problems: [] });
		expect(
			transitLossInputTax(
				[
					{ sku: 'NOHSN', hsn: null, shortQuantity: 1, shortValueINR: 10, short: [layer(10)] },
					{ sku: 'TOY', hsn: '9503', shortQuantity: 1, shortValueINR: 10, short: [layer(10)] },
				],
				RATES,
				DAY,
			),
		).toEqual({
			taxINR: 0,
			problems: [
				{ sku: 'NOHSN', problem: 'hsn_missing' },
				{ sku: 'TOY', problem: 'hsn_rate_missing' },
			],
		});
	});

	it('needs a registration at each end only when the goods leave the State', () => {
		const at = (
			fromStateCode: string | undefined,
			toStateCode: string | undefined,
			fromGstin: string | null,
			toGstin: string | null,
		) => transferRegistrationProblem({ fromStateCode, toStateCode, fromGstin, toGstin });
		expect(at('19', '19', null, null)).toBeNull();
		expect(at('19', '21', '19DBYPS6736R1ZZ', '21DBYPS6736R1ZX')).toBeNull();
		expect(at('19', '21', null, '21DBYPS6736R1ZX')).toBe('transfer_sender_unregistered');
		expect(at('19', '21', '19DBYPS6736R1ZZ', null)).toBe('transfer_receiver_unregistered');
	});
});

describe('the rate a branch invoice prints (revision 6, C1)', () => {
	it('is the one rate every line shares, and none when the lines differ', () => {
		expect(oneRate([{ ratePercent: 5 }, { ratePercent: 5 }])).toBe(5);
		expect(oneRate([{ ratePercent: 5 }, { ratePercent: 12 }])).toBeNull();
		expect(oneRate([])).toBeNull();
	});
});

describe('the claim on the carrier for pieces lost on the way', () => {
	const layer = (quantity: number, unitCostINR: number, receivedAt = '2026-08-01T00:00:00.000Z'): DrawnLayer => ({
		layerId: `l_${unitCostINR}`,
		quantity,
		unitCostINR,
		receivedAt,
	});
	type Claimed = Parameters<typeof carrierClaimOf>[0];
	type Entry = Claimed['claimEntries'][number];
	const step = (kind: Entry['kind'], amountINR: number, undone: object | null = null): Entry => ({
		kind,
		amountINR,
		undone,
	});
	const received = (over: Partial<Claimed> = {}): Claimed => ({
		short: 'carrier_claim',
		crossGstin: false,
		valueINR: 4_000,
		branchInvoice: null,
		lines: [{ arrived: 2, drawn: [layer(4, 1_000)] }],
		claimEntries: [],
		...over,
	});

	it.each<[string, Partial<Claimed>, [number, number, number, number]]>([
		['nothing done yet', {}, [2_000, 0, 0, 2_000]],
		['paid in part', { claimEntries: [step('paid', 800)] }, [2_000, 800, 0, 1_200]],
		[
			'paid in two parts, to the paisa',
			{ claimEntries: [step('paid', 0.1), step('paid', 0.2)] },
			[2_000, 0.3, 0, 1_999.7],
		],
		[
			'the rest written off',
			{ claimEntries: [step('paid', 800), step('written_off', 1_200)] },
			[2_000, 800, 1_200, 0],
		],
		[
			'a payment undone while the write-off stands: only that much is open again',
			{ claimEntries: [step('paid', 800, {}), step('written_off', 1_200)] },
			[2_000, 0, 1_200, 800],
		],
		[
			'the newest layer is the one short',
			{
				valueINR: 2_100,
				lines: [{ arrived: 1, drawn: [layer(1, 1_100, '2026-09-01T00:00:00.000Z'), layer(1, 1_000)] }],
			},
			[1_100, 0, 0, 1_100],
		],
		['nothing arrived', { lines: [{ arrived: 0, drawn: [layer(4, 1_000)] }] }, [4_000, 0, 0, 4_000]],
		[
			'another GSTIN of the State: the tax on the short pieces is in it',
			{ crossGstin: true, branchInvoice: { igstINR: 0, cgstINR: 100, sgstINR: 100 } },
			[2_100, 0, 0, 2_100],
		],
		['another State', { crossGstin: true, branchInvoice: { igstINR: 200 } }, [2_100, 0, 0, 2_100]],
	])('%s', (_case, over, [amountINR, paidINR, writtenOffINR, openINR]) => {
		expect(carrierClaimOf(received(over))).toEqual({ amountINR, paidINR, writtenOffINR, openINR });
	});

	it('is none for a transfer that made none', () => {
		expect(carrierClaimOf(received({ short: null }))).toBeNull();
		expect(carrierClaimOf(received({ short: 'transit_loss' }))).toBeNull();
	});

	it.each([
		[null, 1, 'transfer_claim_none'],
		[{ amountINR: 0, paidINR: 0, writtenOffINR: 0, openINR: 0 }, 1, 'transfer_claim_none'],
		[{ amountINR: 500, paidINR: 500, writtenOffINR: 0, openINR: 0 }, 1, 'transfer_claim_settled'],
		[{ amountINR: 500, paidINR: 300, writtenOffINR: 0, openINR: 200 }, 200.01, 'transfer_claim_too_much'],
		[{ amountINR: 500, paidINR: 300, writtenOffINR: 0, openINR: 200 }, 200, null],
	] as const)('never takes more than is open (%#)', (claim, amountINR, problem) => {
		expect(carrierClaimProblem(claim, amountINR)).toBe(problem);
	});

	it('moves to Transit loss at the receiver when written off, with no input tax', () => {
		expect(claimWriteOffPosting(1_200.55)).toEqual([
			{ role: 'transit_loss', at: 'receiver', debitPaise: 120_055 },
			{ role: 'carrier_claims_receivable', at: 'receiver', creditPaise: 120_055 },
		]);
	});
});

describe('the day a transfer left', () => {
	const step = (status: string, at: string) => ({ status, at, by: 'adm_meera' });
	// Packed at 22:00 on 31 March, dispatched at 02:00 on 1 April in India (20:30 UTC on 31 March).
	const packed = step('packing', '2027-03-31T16:30:00.000Z');
	const left = step('in_transit', '2027-03-31T20:30:00.000Z');

	it('is the India day of its In transit step, whatever was done to it later', () => {
		const received = step('received_short', '2027-04-03T06:00:00.000Z');
		for (const [timeline, updatedAt] of [
			[[packed, left], left.at],
			[[packed, left, received], received.at],
			// A claim on the carrier is recorded: no step, but the transfer changes.
			[[packed, left, received], '2027-04-20T06:00:00.000Z'],
		] as const) {
			expect(transferLeftOn({ timeline, updatedAt } as never)).toBe('2027-04-01');
			expect(transferLeftAt({ timeline, updatedAt } as never)).toBe(left.at);
		}
	});

	it('is the day of its last change when it has no such step', () => {
		expect(transferLeftOn({ timeline: [packed], updatedAt: '2027-03-31T20:30:00.000Z' } as never)).toBe(
			'2027-04-01',
		);
		expect(transferLeftAt({ timeline: [packed], updatedAt: '2027-03-31T20:30:00.000Z' } as never)).toBe(
			'2027-03-31T20:30:00.000Z',
		);
	});
});

describe('the value a transfer’s e-way bill is judged on (Rule 138)', () => {
	const piece = (sku: string, valueINR: number, hsn: string | null = '5007') => ({
		sku,
		hsn,
		quantity: 1,
		valueINR,
	});
	const igst = { intraState: false, on: DAY, rates: RATES };
	const halves = { ...igst, intraState: true };
	const needed = (valueINR: number) => aboveEWayBillLimit(valueINR, 50_000);

	it('is the cost on a challan, and the invoice with its tax to another GSTIN', () => {
		const lines = [piece('a', 30_000), piece('b', 18_000)];
		expect(transferOutlookINR(lines, null)).toBe(48_000);
		expect(transferOutlookINR(lines, igst)).toBe(50_400);
		expect(transferOutlookINR(lines, halves)).toBe(50_400);
		expect([null, igst, halves].map((tax) => needed(transferOutlookINR(lines, tax)))).toEqual([false, true, true]);
	});

	it('needs no e-way bill at the limit exactly, and one a paisa above it', () => {
		expect(needed(transferOutlookINR([piece('a', 50_000)], null))).toBe(false);
		expect(needed(transferOutlookINR([piece('a', 50_000.01)], null))).toBe(true);
		expect(transferOutlookINR([piece('a', 47_619.05)], igst)).toBe(50_000);
		expect(needed(transferOutlookINR([piece('a', 47_619.05)], igst))).toBe(false);
		expect(needed(transferOutlookINR([piece('a', 47_619.06)], igst))).toBe(true);
	});

	it('leaves the cost for a line Dispatch would refuse, with no HSN or no rate', () => {
		expect(transferOutlookINR([piece('a', 48_000), piece('b', 100, null)], igst)).toBe(48_100);
		expect(transferOutlookINR([piece('a', 48_000, '0000')], igst)).toBe(48_000);
	});

	it('is what its papers came to once it has left', () => {
		expect(transferConsignmentINR({ valueINR: 48_000 }, null)).toBe(48_000);
		expect(transferConsignmentINR({ valueINR: 48_000 }, { totalINR: 50_400 })).toBe(50_400);
	});
});
