import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
	type CreditNote,
	type DebitNote,
	FaultReturnReason,
	type OrderReturn,
	TaxInvoice,
} from '@saha-textile/contracts';
import {
	FAULT_RETURN_REASONS,
	GST_LAW,
	LAW_YEARS,
	splitTax,
	StockMovementRefusedError,
	wholeRupees,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { ReturnsService } from '../src/returns/returns.service';
import { cashPaymentsOver, person } from './cash-box-people';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('cn_undo_problem_', 'ord_problem_', 'ret_problem_', 'rf_problem_');

/** Returns, credit notes and debit notes end to end, with in-memory stores (accounts brief B1–B11). */

const invoice = (patch: Record<string, unknown> = {}) =>
	TaxInvoice.parse({
		id: 'ti_1',
		number: 'TI/26-27/000145',
		date: '2026-11-18',
		gstRegistrationId: 'reg_wb',
		gstin: '19DBYPS6736R1ZZ',
		locationId: 'loc_bar',
		orderId: 'ord_1',
		orderNumber: 'ST-2611-482190',
		shipmentId: 'shp_1',
		seller: { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: 'Barasat', stateCode: '19' },
		buyer: { name: 'Ananya Das', gstin: null, address: 'Kolkata', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		lines: [
			{
				lineId: 'a',
				sku: 'BAN-3',
				title: 'Banarasi',
				hsn: '5007',
				quantity: 2,
				unitPriceINR: 4_680,
				ratePercent: 5,
				taxableINR: 8_914.29,
				cgstINR: 222.85,
				sgstINR: 222.86,
				totalINR: 9_360,
			},
			{
				lineId: 'b',
				sku: 'COT-1',
				title: 'Cotton',
				hsn: '5208',
				quantity: 1,
				unitPriceINR: 4_680,
				ratePercent: 5,
				taxableINR: 4_457.14,
				cgstINR: 111.43,
				sgstINR: 111.43,
				totalINR: 4_680,
			},
		],
		shippingINR: 0,
		taxableINR: 13_371.43,
		cgstINR: 334.28,
		sgstINR: 334.29,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 14_040,
		createdAt: '2026-11-18T10:00:00.000Z',
		...patch,
	});

const order = {
	id: 'ord_1',
	orderNumber: 'ST-2611-482190',
	lines: [
		{ lineId: 'a', productId: 'p_a', variationId: 'v_a', sku: 'BAN-3', unitCostINR: 3_120, quantity: 2 },
		{ lineId: 'b', productId: 'p_b', variationId: null, sku: 'COT-1', unitCostINR: null, quantity: 1 },
		{ lineId: 'c', productId: 'p_c', variationId: null, sku: 'NOV-1', returnable: false, quantity: 1 },
	],
};

interface Options {
	/** `led_cash` is the ledger of this location's cash box; left out, it is plain Cash, which is no location's. */
	box?: string;
	shipments?: unknown[];
	payments?: unknown[];
	gateway?: null | { outcome: string; refusalCode?: string | null };
	paypal?: boolean;
	refundCalls?: unknown[];
	noBase?: boolean;
	delivered?: string | null;
	invoices?: TaxInvoice[];
	noVariant?: boolean;
	locks?: unknown[];
	/** GST returns filed; the tests push to it for one filed meanwhile. */
	filings?: unknown[];
	windowDays?: number;
	noOrder?: boolean;
	business?: boolean;
	/** A counter sale: no parcel, delivered on the day of its bill. */
	counter?: boolean;
	refunds?: unknown[];
	/** The buyer's customer id, and the wallet's moves (owner, 29 Nov). */
	customerId?: string;
	wallet?: boolean;
	/** The order's PayPal mark-up on its rate record (CA A2.10); none on orders saved before rates were kept. */
	markupPercent?: number;
	/** Wallet brief W24: what the business account owes on unpaid invoices (no set-off service when left out). */
	owed?: number;
	/** RS-GST's entries; null: no template service (the limit is then unknown); `inForce` false: its entries are gone. */
	law?: null | { inForce: boolean };
	/** The credit note store is down (A-37: an insert error that is not a duplicate is passed on). */
	insertFails?: boolean;
	/** Order to Invoice brief, picture 17: the order's stock-out notes (no note store when left out). */
	stockOutNotes?: unknown[];
	/** What the gateway's own refund list says of our refund (RR-03); 'throw' when it does not answer. */
	listed?: 'completed' | 'failed' | 'review' | 'none' | 'throw';
	/** The payment's cap has no room for this refund: another copy took it meanwhile. */
	noRoom?: boolean;
	/** Where the order was delivered. */
	country?: string;
	/** Stock refuses the pieces, or cannot be written. */
	moveFails?: Error;
	/** A-73: the locations of the invoice's GST registration, and the switched-off and other ones beside them. */
	places?: { id: string; active: boolean; here: boolean }[];
}

const SERIES = { creditNote: 'CN', debitNote: 'DN', commercialCreditNote: 'CC', commercialDebitNote: 'CD' };

function setup(options: Options = {}) {
	const invoices = options.invoices ?? [invoice()];
	const returns: OrderReturn[] = [];
	let returnsDown = false;
	const notes: CreditNote[] = [];
	const setOffs: Array<[number, string]> = [];
	const debits: DebitNote[] = [];
	const moves: {
		quantityDelta: number;
		heldDelta: number;
		reasonCode: string | null;
		on?: string | null;
		locationId?: string;
	}[] = [];
	/** Where each layer was made. */
	const layerPlaces: (string | null | undefined)[] = [];
	const consumed: string[] = [];
	/** Audit V-11: the voucher day each layer was made and drawn by. */
	const layerDays: { made: (string | null | undefined)[]; drawn: (string | null | undefined)[] } = {
		made: [],
		drawn: [],
	};
	const holds = new Map<string, { id: string; status: string; locationId?: string }>();
	const posted: {
		date: string;
		source: { type: string };
		lines: { ledger: { role?: string }; locationId?: string }[];
	}[] = [];
	const entries: { kind: string; amountINR: number; documentNumber: string | null; by: string }[] = [];
	const audit: string[] = [];
	const walletMoves: unknown[] = [];
	/** What was numbered, and in whose series: a GST registration's, or the company's own (no registration). */
	const numbered: { type: string; gstRegistrationId?: string }[] = [];
	/** The ledgers asked for at first use, by role. */
	const ensured: string[] = [];
	const logged: { action: string; entityType: string; diffs: unknown[]; metadata: Record<string, unknown> }[] = [];
	let n = 0;
	const answer = async (input: unknown) => {
		options.refundCalls?.push(input);
		asked.push(input as (typeof asked)[number]);
		if (options.gateway?.outcome === 'throw') throw new Error('timeout');
		return { outcome: options.gateway?.outcome ?? 'accepted', refusalCode: options.gateway?.refusalCode ?? null };
	};
	/** Every refund the gateway heard of, and the claims given back to their payments. */
	const asked: { refundReference: string; amountMinor: number }[] = [];
	const released: [string, number][] = [];
	const fetchRefunds = async () => {
		if (options.listed === 'throw') throw new Error('timeout');
		return options.listed === undefined || options.listed === 'none'
			? []
			: asked.map((row) => ({ ...row, state: options.listed, auditRecord: {} }));
	};
	const service = new ReturnsService(
		{
			findById: async (id: string) =>
				options.noOrder || id !== 'ord_1'
					? null
					: {
							...order,
							...(options.counter ? { channel: 'counter', createdAt: NOW.toISOString() } : {}),
							...(options.markupPercent
								? { currencyRecord: { markupPercent: options.markupPercent } }
								: {}),
							...(options.business ? { placedWith: 'onAccount' } : {}),
							...(options.country ? { addresses: { delivery: { country: options.country } } } : {}),
							buyer: options.business
								? { kind: 'business', businessId: 'biz_1' }
								: options.customerId
									? { customerId: options.customerId }
									: null,
						},
			update: async (next: object) => next,
		} as never,
		{
			listByOrder: async () =>
				options.shipments ??
				(options.delivered === null
					? [
							{
								id: 'shp_1',
								number: 'P1',
								lineIds: ['a', 'b', 'c'],
								courierName: 'DTDC',
								trackingNumber: '',
								deliveredOn: null,
								challans: [],
							},
						]
					: [
							{
								id: 'shp_1',
								number: 'P1',
								lineIds: ['a', 'b', 'c'],
								courierName: 'DTDC',
								trackingNumber: 'D475',
								deliveredOn: options.delivered ?? '2026-11-21',
								challans: [],
							},
							{
								id: 'shp_2',
								number: 'P2',
								lineIds: [],
								courierName: '',
								trackingNumber: '',
								deliveredOn: null,
								challans: [],
							},
						]),
		} as never,
		{
			listForOrder: async () => invoices,
			get: async (id: string) => invoices.find((i) => i.id === id) ?? null,
			findByShipment: async (id: string) => invoices.find((i) => i.shipmentId === id) ?? null,
		} as never,
		{
			insert: async (r: OrderReturn) => void returns.push(r),
			get: async (id: string) => returns.find((r) => r.id === id) ?? null,
			listForOrder: async () => [...returns],
			save: async (r: OrderReturn, expected: string) => {
				if (returnsDown) throw new Error('db_down');
				const i = returns.findIndex((x) => x.id === r.id);
				if (returns[i]?.updatedAt !== expected) throw new Error('return_changed');
				returns[i] = r;
			},
		} as never,
		{
			insert: async (note: CreditNote) => {
				if (options.insertFails) throw new Error('db_down');
				if (notes.some((x) => x.id === note.id)) throw new Error('duplicate_credit_note');
				notes.push(note);
			},
			get: async (id: string) => notes.find((x) => x.id === id) ?? null,
			listForOrder: async () => [...notes],
			listForInvoice: async (id: string) => notes.filter((x) => x.invoiceId === id),
			list: async () => ({ items: notes, total: notes.length }),
			save: async (note: CreditNote, version: number) => {
				const i = notes.findIndex((x) => x.id === note.id);
				if (notes[i]?.version !== version) throw new Error('credit_note_changed');
				const next = { ...note, version: version + 1 };
				notes[i] = next;
				return next;
			},
			deleteDraft: async (id: string) => {
				const i = notes.findIndex((x) => x.id === id && x.status === 'draft');
				if (i < 0) throw new Error('credit_note_not_draft');
				notes.splice(i, 1);
			},
		} as never,
		{
			insert: async (d: DebitNote) => void debits.push(d),
			get: async (id: string) => debits.find((d) => d.id === id) ?? null,
			listForOrder: async () => [...debits],
		} as never,
		{
			move: async (m: (typeof moves)[number]) => {
				if (options.moveFails) throw options.moveFails;
				moves.push(m);
				return { ledgerId: 'l', onHandAfter: 0, heldAfter: 0 };
			},
			consumeLayer: async (id: string, _quantity: number, _context: unknown, on?: string | null) => {
				consumed.push(id);
				layerDays.drawn.push(on);
			},
		} as never,
		{
			createLayer: async (
				layer: { id: string; locationId?: string | null },
				_context: unknown,
				on?: string | null,
			) => {
				layerDays.made.push(on);
				layerPlaces.push(layer.locationId);
				return layer;
			},
		} as never,
		{
			save: async (hold: { id: string; status: string }) => void holds.set(hold.id, hold),
			findById: async (id: string) => holds.get(id) ?? null,
		} as never,
		{
			listForProduct: async () =>
				options.noVariant ? [] : [{ id: 'v_other' }, { id: 'v_base', isBaseVariant: true }],
		} as never,
		{ get: async () => (options.windowDays === undefined ? null : { windowDays: options.windowDays }) } as never,
		{ list: async () => options.locks ?? [] } as never,
		{ list: async () => options.filings ?? [] } as never,
		{ append: async (row: (typeof logged)[number]) => (audit.push(row.action), void logged.push(row)) } as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{
			issue: async (type: keyof typeof SERIES, on: { gstRegistrationId?: string }) => (
				numbered.push({ type, ...(on.gstRegistrationId ? { gstRegistrationId: on.gstRegistrationId } : {}) }),
				`${SERIES[type]}/26-27/00000${++n}`
			),
			childNumber: async (_kind: string, orderNumber: string, i: number) => `${orderNumber}/R${i}`,
		} as never,
		{
			post: async (request: (typeof posted)[number]) => (posted.push(request), { id: `jv_${posted.length}` }),
			ensureRoleLedger: async (role: string) => (
				ensured.push(role),
				role === 'paypal_markup_refunded' ? 'led_markup' : 'led_wallet'
			),
			isSuperAdmin: async (principal?: { userId: string }) => principal?.userId === 'adm_super',
			chart: async () => ({
				ledgers: [
					{ id: 'led_cash', groupId: 'g_cash' },
					{ id: 'led_rent', groupId: 'g_exp' },
					{ id: 'led_cod', groupId: 'g_exp', systemKey: 'cod_receivable' },
				],
				groups: [
					{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
					{ id: 'g_exp', systemKey: 'indirect_expenses', parentId: null },
				],
			}),
		} as never,
		{
			listByOrder: async () => options.payments ?? [],
			save: async () => undefined,
			claimRefund: async () => !options.noRoom,
			releaseRefund: async (id: string, paise: number) => void released.push([id, paise]),
		} as never,
		{ append: async (entry: (typeof entries)[number]) => (entries.push(entry), entry) } as never,
		{ listForOrder: async () => options.refunds ?? [] } as never,
		options.gateway === null
			? null
			: ({
					inr: { gateway: 'ccavenue', refundPayment: answer, fetchRefunds },
					paypal: options.paypal ? { gateway: 'paypal', refundPayment: answer } : null,
				} as never),
		options.wallet ? ({ move: async (input: unknown) => (walletMoves.push(input), input) } as never) : null,
		options.owed === undefined
			? null
			: ({
					view: async () => ({ owedINR: options.owed }),
					apply: async (_orderId: string, amountINR: number, reference: string) => (
						setOffs.push([amountINR, reference]),
						Math.min(amountINR, options.owed as number)
					),
				} as never),
		undefined,
		// The s.34(2) limit from RS-GST (owner lock 12 Dec 2026).
		options.law === null
			? null
			: ({
					ruleSetEntries: async () =>
						options.law?.inForce === false ? [] : [...GST_LAW.entries, ...LAW_YEARS.entries],
				} as never),
		undefined,
		options.stockOutNotes ? ({ forOrder: async () => options.stockOutNotes } as never) : null,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		options.places
			? ({
					under: async () => ({
						all: options.places,
						home: null,
						here: new Set(options.places?.filter((place) => place.here).map((place) => place.id)),
					}),
				} as never)
			: undefined,
		cashPaymentsOver(async () => (options.box ? [{ ledgerId: 'led_cash', locationId: options.box }] : [])),
	);
	return {
		/** From now on the store of returns fails. */
		returnsDown: () => void (returnsDown = true),
		service,
		returns,
		notes,
		debits,
		moves,
		consumed,
		layerDays,
		layerPlaces,
		holds,
		posted,
		audit,
		logged,
		invoices,
		entries,
		walletMoves,
		setOffs,
		asked,
		released,
		numbered,
		ensured,
	};
}

const NOW = new Date('2026-11-25T05:00:00.000Z');
const startWrite = (lines: { lineId: string; quantity: number }[]) => ({
	lines,
	reason: 'damaged_on_arrival' as const,
	how: 'pickup' as const,
	refundTo: 'original_payment' as const,
	// Owner, 7 Dec 2026: only a refund to the wallet carries the buyer's request.
	buyerAsked: null,
	note: '',
	shipmentId: null as string | null,
});

/** A return asked, received and checked; then its credit note draft. */
async function checkedDraft(
	made: ReturnType<typeof setup>,
	outcome: 'restock' | 'damaged' | 'write_off' = 'restock',
	lineId = 'a',
) {
	const asked = await made.service.start('ord_1', startWrite([{ lineId, quantity: 1 }]), 'adm_1', NOW);
	await made.service.step(asked.id, { to: 'received' }, 'adm_1', NOW);
	await made.service.check(asked.id, { lines: [{ lineId, outcome, note: 'Zari pulled' }] }, 'adm_1', NOW);
	return { asked, draft: await made.service.fromReturn(asked.id, 'adm_1', NOW) };
}

describe('a credit note refunded outside Refund now (W11, review B9)', () => {
	it('marks it paid as given, with the business account’s refund and its return reading Refunded', async () => {
		const made = setup({ business: true });
		const { asked, draft } = await checkedDraft(made);
		const refund = {
			status: 'paid' as const,
			paidAt: NOW.toISOString(),
			paidBy: 'adm_1',
			method: 'paypal' as const,
			reference: '8AB12345CD678901E',
			voucherId: 'jv_7',
			paymentId: 'pay_1',
			currency: 'GBP',
			amount: 94.34,
			wallet: null,
			buyerAsked: null,
		};
		const saved = await made.service.paidElsewhere(
			draft,
			refund,
			{ way: 'paypal', amountINR: draft.totalINR },
			'adm_1',
			NOW,
			{} as never,
		);
		expect(saved.refund).toMatchObject({ method: 'paypal', reference: '8AB12345CD678901E' });
		expect(made.entries.at(-1)).toMatchObject({ kind: 'refund', amountINR: draft.totalINR });
		expect(made.returns.find((r) => r.id === asked.id)?.status).toBe('refunded');
		// A note whose return is gone still gets paid.
		const gone = await made.service.paidElsewhere(
			{ ...saved, returnId: 'ret_gone' },
			refund,
			{ way: 'paypal', amountINR: draft.totalINR },
			null,
			NOW,
			{} as never,
		);
		expect(gone.refund?.method).toBe('paypal');
		// A note not from a return, on a person's order: no account, no return.
		const plain = setup({ delivered: null });
		const note = await plain.service.undelivered('ord_1', 'shp_1', null, NOW);
		await plain.service.paidElsewhere(
			note,
			refund,
			{ way: 'paypal', amountINR: note.totalINR },
			null,
			NOW,
			{} as never,
		);
		expect(plain.entries).toEqual([]);
	});
});

describe('the order’s returns card and starting a return (B1, B2)', () => {
	it('shows what can come back, the window from delivery and the s.34 deadline', async () => {
		const view = await setup().service.view('ord_1', '2026-11-25');
		expect(view).toMatchObject({
			invoiceNumber: 'TI/26-27/000145',
			deliveredOn: '2026-11-21',
			windowEnds: '2026-11-28',
			windowOpen: true,
			deadline: '2027-11-30',
		});
		expect(view.parcels).toEqual([
			{
				shipmentId: 'shp_1',
				number: 'P1',
				courier: 'DTDC · D475',
				delivered: true,
				status: 'delivered',
				deliveredOn: '2026-11-21',
				windowEnds: '2026-11-28',
				windowOpen: true,
				pieces: [
					{ lineId: 'a', quantity: 2 },
					{ lineId: 'b', quantity: 1 },
					{ lineId: 'c', quantity: 1 },
				],
			},
			{
				shipmentId: 'shp_2',
				number: 'P2',
				courier: '',
				delivered: false,
				status: 'shipped',
				deliveredOn: null,
				windowEnds: null,
				windowOpen: false,
				pieces: [],
			},
		]);
		expect(view.returnable.map((r) => [r.lineId, r.bought, r.returnable])).toEqual([
			['a', 2, true],
			['b', 1, true],
		]);
		const none = await setup({ invoices: [], delivered: null, windowDays: 3 }).service.view('ord_1', '2026-11-25');
		expect(none).toMatchObject({ invoiceId: null, deadline: null, windowOpen: false, returnable: [] });
		// s.34(2) "or the annual return, if earlier": the GSTIN's GSTR-9 of the invoice's year filed on 1 September.
		const gstr9 = { gstRegistrationId: 'reg_wb', returnType: 'GSTR-9', month: '2027-03', filedOn: '2027-09-01' };
		const annual = await setup({ filings: [gstr9] }).service.view('ord_1', '2026-11-25');
		expect(annual.deadline).toBe('2027-09-01');
		// With no rule set to read, the limit is not known.
		expect((await setup({ law: null }).service.view('ord_1', '2026-11-25')).deadline).toBeNull();
		await expect(setup({ noOrder: true }).service.view('ord_1')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('counts a split order’s window from each parcel’s own delivery day (OD11 Q3)', async () => {
		const parcel = (id: string, deliveredOn: string | null, pieces: { lineId: string; quantity: number }[]) => ({
			id,
			number: id.toUpperCase(),
			lineIds: pieces.map((p) => p.lineId),
			pieces,
			courierName: 'DTDC',
			trackingNumber: id,
			deliveredOn,
			challans: [],
		});
		const made = setup({
			shipments: [
				parcel('p1', '2026-11-18', [
					{ lineId: 'a', quantity: 1 },
					{ lineId: 'b', quantity: 1 },
				]),
				parcel('p2', '2026-11-24', [{ lineId: 'a', quantity: 1 }]),
			],
		});
		const view = await made.service.view('ord_1', '2026-11-26');
		expect(view.parcels.map((p) => [p.number, p.windowEnds, p.windowOpen])).toEqual([
			['P1', '2026-11-25', false],
			['P2', '2026-12-01', true],
		]);
		const at = new Date('2026-11-26T05:00:00Z');
		// P1's Cotton is past its window; one Banarasi came in P2 and can still come back, but not two.
		await expect(made.service.start('ord_1', startWrite([{ lineId: 'b', quantity: 1 }]), null, at)).rejects.toThrow(
			'return_window_closed:COT-1',
		);
		await expect(made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 2 }]), null, at)).rejects.toThrow(
			'return_window_closed:BAN-3',
		);
		await expect(
			made.service.start('ord_1', { ...startWrite([{ lineId: 'a', quantity: 1 }]), shipmentId: 'p1' }, null, at),
		).rejects.toThrow('return_window_closed:BAN-3');
		await expect(
			made.service.start('ord_1', { ...startWrite([{ lineId: 'a', quantity: 1 }]), shipmentId: 'zz' }, null, at),
		).rejects.toThrow('return_parcel_unknown');
		const back = await made.service.start(
			'ord_1',
			{ ...startWrite([{ lineId: 'a', quantity: 1 }]), shipmentId: 'p2' },
			null,
			at,
		);
		expect(back.lines).toEqual([expect.objectContaining({ lineId: 'a', quantity: 1 })]);
		expect(back.shipmentId).toBe('p2');
		// P2's one Banarasi is now asked back: P1's, past its window, can't follow it (review A9), named or not.
		for (const shipmentId of ['p2', null])
			await expect(
				made.service.start('ord_1', { ...startWrite([{ lineId: 'a', quantity: 1 }]), shipmentId }, null, at),
			).rejects.toThrow('return_window_closed:BAN-3');
		// Both parcels open: a return named to P2 leaves P1's own piece free to come back from P1.
		const both = setup({
			shipments: [
				parcel('p1', '2026-11-24', [{ lineId: 'a', quantity: 1 }]),
				parcel('p2', '2026-11-24', [{ lineId: 'a', quantity: 1 }]),
			],
		});
		await both.service.start(
			'ord_1',
			{ ...startWrite([{ lineId: 'a', quantity: 1 }]), shipmentId: 'p2' },
			null,
			at,
		);
		const fromP1 = await both.service.start(
			'ord_1',
			{ ...startWrite([{ lineId: 'a', quantity: 1 }]), shipmentId: 'p1' },
			null,
			at,
		);
		expect(fromP1.shipmentId).toBe('p1');
		// A line no parcel holds (the Cotton here) is left to the order's own window.
		const loose = setup({ shipments: [parcel('p2', '2026-11-24', [{ lineId: 'a', quantity: 2 }])] });
		await loose.service.start('ord_1', startWrite([{ lineId: 'b', quantity: 1 }]), null, at);
		expect(
			(await loose.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 2 }]), null, at)).lines,
		).toEqual([expect.objectContaining({ lineId: 'a', quantity: 2 })]);
		// The same when the first return named no parcel: its piece comes off the open ones first.
		const unnamed = setup({
			shipments: [
				parcel('p1', '2026-11-18', [{ lineId: 'a', quantity: 1 }]),
				parcel('p2', '2026-11-24', [{ lineId: 'a', quantity: 1 }]),
			],
		});
		await unnamed.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), null, at);
		await expect(
			unnamed.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), null, at),
		).rejects.toThrow('return_window_closed:BAN-3');
	});

	it('lets the order’s own window decide when no parcel was sent (a counter sale)', async () => {
		const made = setup({ shipments: [], counter: true });
		const back = await made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), null, NOW);
		expect(back.lines).toEqual([expect.objectContaining({ lineId: 'a', quantity: 1 })]);
	});

	it('starts a return within the window, numbering it R1, R2…', async () => {
		const made = setup();
		const first = await made.service.start(
			'ord_1',
			startWrite([
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'b', quantity: 0 },
			]),
			'adm_1',
			NOW,
		);
		expect(first).toMatchObject({
			number: 'ST-2611-482190/R1',
			status: 'asked',
			lines: [{ lineId: 'a', quantity: 1 }],
		});
		const second = await made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), 'adm_1', NOW);
		expect(second.number).toBe('ST-2611-482190/R2');
		expect(made.audit).toContain('returns.start');
	});

	it('refuses after the window, nothing picked, unknown or unreturnable lines, and too many pieces', async () => {
		const late = setup();
		await expect(
			late.service.start(
				'ord_1',
				startWrite([{ lineId: 'a', quantity: 1 }]),
				null,
				new Date('2026-12-01T05:00:00Z'),
			),
		).rejects.toThrow('return_window_closed');
		const made = setup({
			invoices: [invoice({ lines: [...invoice().lines, { ...invoice().lines[1]!, lineId: 'c', sku: 'NOV-1' }] })],
		});
		await expect(
			made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 0 }]), null, NOW),
		).rejects.toThrow('return_nothing_picked');
		await expect(
			made.service.start('ord_1', startWrite([{ lineId: 'zz', quantity: 1 }]), null, NOW),
		).rejects.toThrow('return_line_unknown');
		// Sold as not returnable: refused for the buyer's own reasons, taken back for a fault of the shop or the courier.
		for (const reason of ['size_or_fit', 'changed_mind', 'other'] as const)
			await expect(
				made.service.start('ord_1', { ...startWrite([{ lineId: 'c', quantity: 1 }]), reason }, null, NOW),
			).rejects.toThrow('return_not_returnable:NOV-1');
		expect(
			(await made.service.start('ord_1', startWrite([{ lineId: 'c', quantity: 1 }]), null, NOW)).lines,
		).toEqual([expect.objectContaining({ lineId: 'c', quantity: 1 })]);
		await expect(
			made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 3 }]), null, NOW),
		).rejects.toThrow('return_too_many:BAN-3');
		const split = setup({
			invoices: [
				invoice({ lines: [invoice().lines[0]!] }),
				invoice({ id: 'ti_2', shipmentId: 'shp_2', lines: [invoice().lines[1]!] }),
			],
		});
		await expect(
			split.service.start(
				'ord_1',
				startWrite([
					{ lineId: 'a', quantity: 1 },
					{ lineId: 'b', quantity: 1 },
				]),
				null,
				NOW,
			),
		).rejects.toThrow('return_line_unknown');
	});
});

describe('an order delivered abroad (Settings › Orders, Returns from abroad)', () => {
	it('says no return is taken from there, and refuses one, while the setting is off', async () => {
		const made = setup({ country: 'US' });
		expect((await made.service.view('ord_1', '2026-11-25')).noReturnFromAbroad).toEqual({
			deliveryCountry: 'US',
			homeCountry: 'IN',
		});
		await expect(
			made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), 'adm_1', NOW),
		).rejects.toThrow('return_delivered_abroad');
		expect(made.returns).toEqual([]);
		const home = setup({ country: 'IN' });
		expect((await home.service.view('ord_1', '2026-11-25')).noReturnFromAbroad).toBeUndefined();
	});
});

describe('a return’s steps and check (B3)', () => {
	it('books a pickup then receives, or receives straight away, and checks each piece', async () => {
		const made = setup();
		const asked = await made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), 'adm_1', NOW);
		const booked = await made.service.step(asked.id, { to: 'pickup_booked' }, 'adm_1', NOW);
		await expect(made.service.step(asked.id, { to: 'pickup_booked' }, 'adm_1', NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
		await expect(made.service.check(asked.id, { lines: [] }, 'adm_1', NOW)).rejects.toThrow('return_not_received');
		await made.service.step(booked.id, { to: 'received' }, 'adm_1', NOW);
		await expect(made.service.check(asked.id, { lines: [] }, 'adm_1', NOW)).rejects.toThrow(
			'return_check_incomplete',
		);
		const checked = await made.service.check(
			asked.id,
			{ lines: [{ lineId: 'a', outcome: 'damaged', note: '' }] },
			'adm_1',
			NOW,
		);
		expect(checked).toMatchObject({ status: 'checked', lines: [{ outcome: 'damaged' }] });
		expect(checked.timeline.map((t) => t.status)).toEqual(['asked', 'pickup_booked', 'received', 'checked']);
		const again = await made.service.check(
			asked.id,
			{ lines: [{ lineId: 'a', outcome: 'restock', note: '' }] },
			'adm_1',
			NOW,
		);
		expect(again.timeline).toHaveLength(4);
		await expect(made.service.getReturn('ret_x')).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('a return handed in at another store (A-73)', () => {
	const places = [
		{ id: 'loc_bar', active: true, here: true },
		{ id: 'loc_gar', active: true, here: true },
		{ id: 'loc_shut', active: false, here: true },
		{ id: 'loc_delhi', active: true, here: false },
	];
	const askedFor = async (made: ReturnType<typeof setup>) =>
		made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), 'adm_1', NOW);
	/** Handed in at Gariahat, checked and credited. */
	const atGariahat = async (outcome: 'restock' | 'damaged') => {
		const made = setup({ places });
		const asked = await askedFor(made);
		const received = await made.service.step(asked.id, { to: 'received', atLocationId: 'loc_gar' }, 'adm_1', NOW);
		await made.service.check(asked.id, { lines: [{ lineId: 'a', outcome, note: '' }] }, 'adm_1', NOW);
		const draft = await made.service.fromReturn(asked.id, 'adm_1', NOW);
		return { made, received, issued: await made.service.issue(draft.id, 0, 'adm_1', NOW) };
	};
	const stockAt = (lines: { ledger: { role?: string }; locationId?: string }[] | undefined) =>
		(lines ?? []).map((line) => [line.ledger.role === 'stock_in_hand', line.locationId]);

	it('puts the pieces, their layer and their hold into that store, and the rest of the note at the invoice’s place', async () => {
		const { made, received, issued } = await atGariahat('damaged');
		expect(received).toMatchObject({ status: 'received', receivedAtLocationId: 'loc_gar' });
		expect(issued).toMatchObject({ locationId: 'loc_bar', stockLocationId: 'loc_gar' });
		expect(made.moves).toMatchObject([{ quantityDelta: 1, heldDelta: 1, locationId: 'loc_gar' }]);
		expect(made.layerPlaces).toEqual(['loc_gar']);
		expect(made.holds.get(issued.lines[0]!.holdId!)).toMatchObject({ status: 'open', locationId: 'loc_gar' });
		const lines = stockAt(made.posted.at(-1)?.lines);
		expect(lines.filter(([stock]) => stock)).toEqual([[true, 'loc_gar']]);
		expect(new Set(lines.filter(([stock]) => !stock).map(([, place]) => place))).toEqual(new Set(['loc_bar']));
	});

	it('takes them out of that store again when the note is cancelled or undone by a debit note', async () => {
		const cancelled = await atGariahat('damaged');
		await cancelled.made.service.cancel(
			cancelled.issued.id,
			{ reason: 'Made against the wrong invoice' },
			{ userId: 'adm_super', permissions: [] } as never,
			NOW,
		);
		const debited = await atGariahat('restock');
		await debited.made.service.debitNote(debited.issued.id, { reason: 'The buyer kept the piece' }, 'adm_1', NOW);
		for (const { made } of [cancelled, debited]) {
			expect(made.moves.at(-1)).toMatchObject({ quantityDelta: -1, locationId: 'loc_gar' });
			expect(stockAt(made.posted.at(-1)?.lines).filter(([stock]) => stock)).toEqual([[true, 'loc_gar']]);
		}
	});

	it('keeps to the invoice’s own place when that is the one named', async () => {
		const made = setup({ places });
		const asked = await askedFor(made);
		const received = await made.service.step(asked.id, { to: 'received', atLocationId: 'loc_bar' }, 'adm_1', NOW);
		expect(received).not.toHaveProperty('receivedAtLocationId');
	});

	it('is refused at a place that is switched off or unknown, or of another GST registration', async () => {
		const made = setup({ places });
		const asked = await askedFor(made);
		const at = (atLocationId: string) =>
			made.service.step(asked.id, { to: 'received', atLocationId }, 'adm_1', NOW);
		await expect(at('loc_shut')).rejects.toThrow('return_place_unknown');
		await expect(at('loc_gone')).rejects.toThrow('return_place_unknown');
		await expect(at('loc_delhi')).rejects.toMatchObject({
			response: { issues: [{ code: 'return_place_other_gstin', params: { gstin: invoice().gstin } }] },
		});
		expect(made.returns[0]?.status).toBe('asked');
		const unwired = setup();
		const other = await askedFor(unwired);
		await expect(
			unwired.service.step(other.id, { to: 'received', atLocationId: 'loc_gar' }, 'adm_1', NOW),
		).rejects.toThrow('return_place_unknown');
	});
});

describe('credit note drafts (B4, B10, B11)', () => {
	it('drafts from a checked return at the piece’s cost, once, with the delivery share', async () => {
		const made = setup();
		const { asked, draft } = await checkedDraft(made);
		expect(draft).toMatchObject({
			status: 'draft',
			kind: 'goods_returned',
			reason: 'Damaged on arrival',
			totalINR: 4_680,
			deadline: '2027-11-30',
		});
		expect(draft.lines.map((l) => [l.lineId, l.unitCostINR, l.delivery])).toEqual([
			['a', 3_120, false],
			['delivery', null, true],
		]);
		expect((await made.service.fromReturn(asked.id, 'adm_1', NOW)).id).toBe(draft.id);
		const unchecked = await made.service.start('ord_1', startWrite([{ lineId: 'b', quantity: 1 }]), 'adm_1', NOW);
		await expect(made.service.fromReturn(unchecked.id, null, NOW)).rejects.toThrow('return_not_checked');
	});

	it('drafts a price adjustment with the tax inside, refusing one that lowers nothing', async () => {
		const made = setup({ business: true });
		const note = await made.service.priceAdjustment(
			'ord_1',
			{
				lines: [{ lineId: 'b', lowerByINR: 500 }],
				reason: 'Agreed after the sale',
				refundTo: 'customer_account',
			},
			'adm_1',
			NOW,
		);
		expect(note).toMatchObject({ kind: 'price_adjustment', totalINR: 500, cgstINR: 11.9 });
		expect(note.lines.some((l) => l.delivery)).toBe(false);
		await expect(
			made.service.priceAdjustment(
				'ord_1',
				{ lines: [{ lineId: 'b', lowerByINR: 0 }], reason: 'x', refundTo: 'original_payment' },
				null,
				NOW,
			),
		).rejects.toThrow('credit_note_problem:nothing_to_credit');
		// F-17: a buyer with no business account has no account to keep the money on.
		await expect(
			setup().service.priceAdjustment(
				'ord_1',
				{ lines: [{ lineId: 'b', lowerByINR: 500 }], reason: 'x', refundTo: 'customer_account' },
				null,
				NOW,
			),
		).rejects.toThrow('refund_customer_account_business_only');
		await expect(
			setup({ customerId: 'cus_1' }).service.start(
				'ord_1',
				{ ...startWrite([{ lineId: 'a', quantity: 1 }]), refundTo: 'customer_account' },
				'adm_1',
				NOW,
			),
		).rejects.toThrow('refund_customer_account_business_only');
		const business = setup({ business: true });
		const kept = await business.service.start(
			'ord_1',
			{ ...startWrite([{ lineId: 'a', quantity: 1 }]), refundTo: 'customer_account' },
			'adm_1',
			NOW,
		);
		expect(kept.refundTo).toBe('customer_account');
	});

	it('refuses a price cut on pieces of two invoices by their SKUs, and drafts nothing (R1-11)', async () => {
		const second = invoice({ id: 'inv_2', number: 'TI/26-27/000002' });
		second.lines = second.lines.slice(0, 2).map((line, at) => ({ ...line, lineId: `d${at}`, sku: `BAN-d${at}` }));
		const made = setup({ invoices: [invoice(), second] });
		const cut = (lineIds: string[]) =>
			made.service.priceAdjustment(
				'ord_1',
				{
					lines: lineIds.map((lineId) => ({ lineId, lowerByINR: 200 })),
					reason: 'Agreed after the sale',
					refundTo: 'original_payment',
				},
				'adm_1',
				NOW,
			);
		await expect(cut(['a', 'd0', 'd1'])).rejects.toThrow(/^credit_note_problem:one_invoice_only:BAN-d0, BAN-d1$/);
		await expect(cut(['a', 'gone'])).rejects.toThrow('return_line_unknown');
		expect(made.notes).toEqual([]);
		// One for each invoice, as the refusal asks.
		expect([await cut(['a']), await cut(['d0', 'd1'])].map((note) => [note.invoiceId, note.totalINR])).toEqual([
			['ti_1', 200],
			['inv_2', 400],
		]);
	});

	it('drafts the whole parcel brought back, once, and only for that order’s issued invoice', async () => {
		const made = setup({ delivered: null });
		const note = await made.service.undelivered('ord_1', 'shp_1', 'adm_1', NOW);
		expect(note).toMatchObject({ kind: 'undelivered', shipmentId: 'shp_1', totalINR: 14_040 });
		expect(note.lines.filter((l) => !l.delivery).map((l) => [l.lineId, l.quantity, l.outcome])).toEqual([
			['a', 2, 'restock'],
			['b', 1, 'restock'],
		]);
		expect((await made.service.undelivered('ord_1', 'shp_1', 'adm_1', NOW)).id).toBe(note.id);
		await expect(made.service.undelivered('ord_2', 'shp_1', null, NOW)).rejects.toBeInstanceOf(NotFoundException);
		await expect(made.service.undelivered('ord_1', 'shp_x', null, NOW)).rejects.toBeInstanceOf(NotFoundException);
		const cancelledInvoice = setup({ invoices: [invoice({ status: 'cancelled' })] });
		await expect(cancelledInvoice.service.undelivered('ord_1', 'shp_1', null, NOW)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		// A-37: a parcel the buyer received never came back undelivered (its pieces come back as a return).
		await expect(setup().service.undelivered('ord_1', 'shp_1', null, NOW)).rejects.toThrow(
			'credit_note_parcel_delivered',
		);
		await expect(
			setup({
				shipments: [{ id: 'shp_1', number: 'P1', lineIds: ['a', 'b'], status: 'delivered' }],
			}).service.undelivered('ord_1', 'shp_1', null, NOW),
		).rejects.toThrow('credit_note_parcel_delivered');
		// Two presses at once make one draft: the second finds the first by the parcel's note id.
		const twice = setup({ delivered: null });
		const [a, b] = await Promise.all([
			twice.service.undelivered('ord_1', 'shp_1', null, NOW),
			twice.service.undelivered('ord_1', 'shp_1', null, NOW),
		]);
		expect(a.id).toBe(b.id);
		expect(twice.notes).toHaveLength(1);
		await expect(
			setup({ delivered: null, insertFails: true }).service.undelivered('ord_1', 'shp_1', null, NOW),
		).rejects.toThrow('db_down');
	});

	it('credits only the pieces that travelled in the parcel, on the invoice that holds each line (review A3)', async () => {
		const parcel = (id: string, pieces: { lineId: string; quantity: number }[]) => ({
			id,
			number: id,
			lineIds: pieces.map((p) => p.lineId),
			pieces,
			courierName: 'DTDC',
			trackingNumber: 'D1',
			deliveredOn: null,
		});
		// Line a went 1 + 1 in two parcels; the invoice was issued with the first.
		const split = setup({
			shipments: [
				parcel('shp_1', [
					{ lineId: 'a', quantity: 1 },
					{ lineId: 'b', quantity: 1 },
				]),
				parcel('shp_2', [{ lineId: 'a', quantity: 1 }]),
			],
		});
		const back = await split.service.undelivered('ord_1', 'shp_2', null, NOW);
		expect(back.lines.filter((l) => !l.delivery).map((l) => [l.lineId, l.quantity])).toEqual([['a', 1]]);
		expect(back.invoiceId).toBe('ti_1');
		// Pieces on two invoices: one note each, the first returned.
		const two = setup({
			invoices: [
				invoice({ lines: [invoice().lines[0]!] }),
				invoice({ id: 'ti_2', number: 'KRM/26-27/0002', shipmentId: 'shp_9', lines: [invoice().lines[1]!] }),
			],
			shipments: [
				parcel('shp_1', [
					{ lineId: 'a', quantity: 2 },
					{ lineId: 'b', quantity: 1 },
				]),
			],
		});
		const first = await two.service.undelivered('ord_1', 'shp_1', null, NOW);
		expect(first.invoiceId).toBe('ti_1');
		expect(two.notes.map((n) => n.invoiceId)).toEqual(['ti_1', 'ti_2']);
	});

	it('saves fewer pieces or a new reason on a draft, refusing a stale version and an issued note', async () => {
		const made = setup({ delivered: null });
		const note = await made.service.undelivered('ord_1', 'shp_1', 'adm_1', NOW);
		const saved = await made.service.saveDraft(
			note.id,
			{ version: 0, lines: [{ lineId: 'a', quantity: 1 }], reason: 'One came back' },
			'adm_1',
		);
		expect(saved).toMatchObject({ version: 1, reason: 'One came back', totalINR: 9_360 });
		await expect(made.service.saveDraft(note.id, { version: 0, lines: [] }, null)).rejects.toBeInstanceOf(
			ConflictException,
		);
		const priced = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'a', lowerByINR: 100 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		expect(
			(await made.service.saveDraft(priced.id, { version: 0, lines: [{ lineId: 'a', quantity: 1 }] }, null))
				.totalINR,
		).toBe(100);
		await made.service.issue(priced.id, 1, null, NOW);
		await expect(made.service.saveDraft(priced.id, { version: 2, lines: [] }, null)).rejects.toThrow(
			'credit_note_not_draft',
		);
		await expect(made.service.creditNote('cn_x')).rejects.toBeInstanceOf(NotFoundException);
		expect((await made.service.listCreditNotes({} as never)).total).toBe(2);
	});

	it('deletes a draft and frees its return for a new one', async () => {
		const made = setup();
		const { asked, draft } = await checkedDraft(made);
		await made.service.deleteDraft(draft.id, 'adm_1');
		expect(made.returns.find((r) => r.id === asked.id)?.creditNoteId).toBeNull();
		const price = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'a', lowerByINR: 100 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		await made.service.deleteDraft(price.id, null);
		await made.service.issue((await made.service.fromReturn(asked.id, null, NOW)).id, 0, null, NOW);
		await expect(made.service.deleteDraft(made.notes[0]!.id, null)).rejects.toBeInstanceOf(ConflictException);
	});

	it('refuses a draft issued a moment before in words, and passes any other failure on', async () => {
		const made = setup();
		const { draft } = await checkedDraft(made);
		const { notes } = made.service as unknown as { notes: { deleteDraft: () => Promise<void> } };
		const failing = (message: string) => {
			notes.deleteDraft = async () => {
				throw new Error(message);
			};
			return expect(made.service.deleteDraft(draft.id, null)).rejects;
		};
		await failing('credit_note_not_draft').toBeInstanceOf(ConflictException);
		await failing('db_down').toThrow('db_down');
	});
});

describe('issuing a credit note (B4 → B5)', () => {
	it('numbers it, puts the piece back at its cost, posts it and moves the return on, in one go', async () => {
		const made = setup();
		const { asked, draft } = await checkedDraft(made);
		const issued = await made.service.issue(draft.id, draft.version, 'adm_1', NOW);
		expect(issued).toMatchObject({
			number: 'CN/26-27/000001',
			status: 'issued',
			voucherId: 'jv_1',
			refund: { status: 'due' },
		});
		expect(issued.lines[0]).toMatchObject({ layerId: expect.stringMatching(/^lay_/), holdId: null });
		// Audit V-11: the piece and its layer come back on the note's voucher day.
		expect(made.moves).toEqual([
			expect.objectContaining({ quantityDelta: 1, heldDelta: 0, reasonCode: 'restock', on: '2026-11-25' }),
		]);
		expect(made.layerDays.made).toEqual(['2026-11-25']);
		expect(made.posted[0]?.source.type).toBe('creditNote');
		expect(made.returns.find((r) => r.id === asked.id)?.status).toBe('credit_note');
	});

	it('holds a damaged piece, adds nothing back for a written-off one, and keeps money on account when asked', async () => {
		const damaged = setup();
		const { draft } = await checkedDraft(damaged, 'damaged');
		const issued = await damaged.service.issue(draft.id, 0, null, NOW);
		expect(damaged.moves[0]).toMatchObject({ quantityDelta: 1, heldDelta: 1 });
		expect(damaged.holds.get(issued.lines[0]!.holdId!)).toMatchObject({ status: 'open' });
		const written = setup();
		const off = await checkedDraft(written, 'write_off');
		await written.service.issue(off.draft.id, 0, null, NOW);
		expect(written.moves).toEqual([]);
		const kept = setup({ business: true });
		const price = await kept.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'a', lowerByINR: 100 }], reason: 'x', refundTo: 'customer_account' },
			null,
			NOW,
		);
		expect((await kept.service.issue(price.id, 0, null, NOW)).refund?.status).toBe('kept');
	});

	it('credits a return after a price adjustment with only what is left of the line (V-21)', async () => {
		const made = setup();
		const price = await made.service.priceAdjustment(
			'ord_1',
			{
				lines: [{ lineId: 'a', lowerByINR: 300 }],
				reason: 'Agreed after the sale',
				refundTo: 'original_payment',
			},
			null,
			NOW,
		);
		await made.service.issue(price.id, 0, null, NOW);
		// Both pieces of the line come back: ₹9,360 invoiced, ₹300 already given back, ₹9,060 left.
		const asked = await made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 2 }]), 'adm_1', NOW);
		await made.service.step(asked.id, { to: 'received' }, 'adm_1', NOW);
		await made.service.check(asked.id, { lines: [{ lineId: 'a', outcome: 'restock', note: '' }] }, 'adm_1', NOW);
		const draft = await made.service.fromReturn(asked.id, 'adm_1', NOW);
		expect(draft.totalINR).toBe(9_060);
		const issued = await made.service.issue(draft.id, 0, null, NOW);
		expect(issued.status).toBe('issued');
		const goods = issued.lines.filter((l) => !l.delivery);
		expect(goods.map((l) => [l.quantity, l.totalINR])).toEqual([[2, 9_060]]);
		// One piece at a time: the first takes half of what is left, the last the rest.
		const halves = setup();
		const lowered = await halves.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'a', lowerByINR: 300 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		await halves.service.issue(lowered.id, 0, null, NOW);
		const { draft: first } = await checkedDraft(halves);
		expect(first.totalINR).toBe(4_530);
		await halves.service.issue(first.id, 0, null, NOW);
		const { draft: last } = await checkedDraft(halves);
		expect(last.totalINR).toBe(4_530);
		await halves.service.issue(last.id, 0, null, NOW);
	});

	it('refuses a return of pieces whose price was all given back, and withdraws a return before its note (A-78)', async () => {
		const made = setup();
		const all = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 4_680 }], reason: 'Given free', refundTo: 'original_payment' },
			null,
			NOW,
		);
		await made.service.issue(all.id, 0, null, NOW);
		await expect(
			made.service.start('ord_1', startWrite([{ lineId: 'b', quantity: 1 }]), 'adm_1', NOW),
		).rejects.toThrow('return_nothing_left_to_credit');
		// A return raised by mistake: withdrawn before its pieces arrive, with its reason, logged, and its pieces free
		// to come back later.
		const mistake = await made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 2 }]), 'adm_1', NOW);
		await made.service.step(mistake.id, { to: 'pickup_booked' }, 'adm_1', NOW);
		const withdrawn = await made.service.step(
			mistake.id,
			{ to: 'cancelled', reason: 'Wrong order picked' },
			'adm_1',
			NOW,
		);
		expect(withdrawn.status).toBe('cancelled');
		expect(made.logged.find((r) => r.action === 'returns.withdraw')?.metadata).toEqual({
			number: mistake.number,
			reason: 'Wrong order picked',
		});
		await expect(made.service.step(mistake.id, { to: 'cancelled', reason: 'Again' }, 'adm_1', NOW)).rejects.toThrow(
			'return_step_refused',
		);
		const again = await made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 2 }]), 'adm_1', NOW);
		expect(again.lines[0]?.quantity).toBe(2);
		expect(
			(await made.service.step(again.id, { to: 'cancelled', reason: 'Buyer kept them' }, 'adm_1', NOW)).status,
		).toBe('cancelled');
		// Once its credit note is made, a return is undone by the note, never withdrawn.
		const noted = setup();
		const { asked: withNote } = await checkedDraft(noted);
		await expect(
			noted.service.step(withNote.id, { to: 'cancelled', reason: 'Too late' }, 'adm_1', NOW),
		).rejects.toThrow('return_step_refused');
	});

	it('refuses to withdraw a return whose pieces arrived, received or checked, so no piece is left outside stock (A-78)', async () => {
		const made = setup();
		const arrived = await made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), 'adm_1', NOW);
		await made.service.step(arrived.id, { to: 'received' }, 'adm_1', NOW);
		const refusedAt = async () => {
			const refusal = await made.service
				.step(arrived.id, { to: 'cancelled', reason: 'Buyer changed mind' }, 'adm_1', NOW)
				.catch((error: unknown) => error);
			expect(refusal).toBeInstanceOf(ConflictException);
			expect((refusal as ConflictException).getResponse()).toMatchObject({
				issues: [
					{
						code: 'return_withdraw_after_receipt',
						path: 'to',
						message:
							'The pieces of this return have arrived, so it can no longer be withdrawn; finish it with its credit note.',
					},
				],
			});
			return (await made.service.getReturn(arrived.id)).status;
		};
		expect(await refusedAt()).toBe('received');
		await made.service.check(arrived.id, { lines: [{ lineId: 'a', outcome: 'restock', note: '' }] }, 'adm_1', NOW);
		expect(await refusedAt()).toBe('checked');
		expect(made.logged.some((r) => r.action === 'returns.withdraw')).toBe(false);
	});

	it('tells the second of two people on one return that it changed; a fault of the store stays a fault', async () => {
		const made = setup();
		const asked = await made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), 'adm_1', NOW);
		const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
		const both = await Promise.allSettled([
			made.service.step(asked.id, { to: 'received' }, 'adm_1', later(1)),
			made.service.step(asked.id, { to: 'pickup_booked' }, 'adm_2', later(2)),
		]);
		expect(both.map((one) => one.status)).toEqual(['fulfilled', 'rejected']);
		const { reason } = both[1] as PromiseRejectedResult;
		expect(reason).toBeInstanceOf(ConflictException);
		expect((reason as ConflictException).getResponse()).toMatchObject({ issues: [{ code: 'return_changed' }] });
		expect((await made.service.getReturn(asked.id)).status).toBe('received');
		made.returnsDown();
		await expect(
			made.service.check(asked.id, { lines: [{ lineId: 'a', outcome: 'restock', note: '' }] }, 'adm_1', later(3)),
		).rejects.toThrow('db_down');
	});

	/** Two sarees at this price on one line of a tax invoice, with nothing else on it. */
	const twoAt = (priceINR: number) => {
		const split = splitTax(2 * priceINR, 5, false);
		const { totalINR, ...tax } = split;
		const sold = { ...invoice().lines[0]!, unitPriceINR: priceINR, ...split };
		return { sold, made: setup({ invoices: [invoice({ lines: [sold], ...tax, ...wholeRupees(totalINR) })] }) };
	};

	it.each([999, 1_650, 2_500, 3_300])(
		'credits the second of two equal pieces at ₹%d, whose halves of taxable value and GST come to a paisa more',
		async (priceINR) => {
			const { sold, made } = twoAt(priceINR);
			for (const piece of ['first', 'last']) {
				const { draft } = await checkedDraft(made);
				const issued = await made.service.issue(draft.id, 0, null, NOW);
				expect([piece, issued.status, issued.lines[0]?.totalINR, issued.totalINR]).toEqual([
					piece,
					'issued',
					priceINR,
					priceINR,
				]);
			}
			// The line is given back to the last paisa in every column, and there is no third piece.
			const back = (column: 'taxableINR' | 'cgstINR' | 'sgstINR' | 'totalINR') =>
				made.notes.reduce((sum, note) => sum + Math.round((note.lines[0]?.[column] ?? 0) * 100), 0) / 100;
			expect([back('taxableINR'), back('cgstINR'), back('sgstINR'), back('totalINR')]).toEqual([
				sold.taxableINR,
				sold.cgstINR,
				sold.sgstINR,
				sold.totalINR,
			]);
			await expect(checkedDraft(made)).rejects.toThrow('return_too_many:BAN-3');
		},
	);

	it.each([999, 1_650, 2_500, 3_300])(
		'issues both of two drafts at ₹%d a piece that were written before either was issued',
		async (priceINR) => {
			const { sold, made } = twoAt(priceINR);
			const { draft: first } = await checkedDraft(made);
			const { draft: second } = await checkedDraft(made);
			expect(await made.service.issue(first.id, 0, null, NOW)).toMatchObject({
				status: 'issued',
				totalINR: priceINR,
			});
			// The other draft follows in the same step: both pieces together are the line, in every column.
			const { version } = await made.service.creditNote(second.id);
			expect(await made.service.issue(second.id, version, null, NOW)).toMatchObject({
				status: 'issued',
				totalINR: priceINR,
			});
			for (const column of ['taxableINR', 'cgstINR', 'sgstINR', 'totalINR'] as const)
				expect(
					made.notes.reduce((sum, note) => sum + Math.round((note.lines[0]?.[column] ?? 0) * 100), 0),
				).toBe(Math.round(sold[column] * 100));
		},
	);

	it('works the other drafts of an invoice out again when a note is issued or undone, and says so in their log', async () => {
		const { made } = twoAt(999);
		const { draft: first } = await checkedDraft(made);
		const { draft: second } = await checkedDraft(made);
		expect([first.taxableINR, second.taxableINR]).toEqual([951.44, 951.44]);
		const issued = await made.service.issue(first.id, 0, null, NOW);
		const followed = await made.service.creditNote(second.id);
		expect(followed).toMatchObject({ status: 'draft', version: 1, taxableINR: 951.42, totalINR: 999 });
		const lines = () => made.logged.filter((row) => row.action === 'creditNote.save');
		expect(lines().at(-1)).toMatchObject({
			diffs: [{ field: 'taxable', before: 951.44, after: 951.42 }],
		});
		// Whoever had the older figures open is told, and can issue it once it is opened again.
		await expect(made.service.issue(second.id, 0, null, NOW)).rejects.toThrow('credit_note_changed');
		// The issued note undone: the draft is for the first piece again, as it was written.
		await made.service.cancel(
			issued.id,
			{ reason: 'Wrong piece' },
			{ userId: 'adm_super', permissions: [] } as never,
			NOW,
		);
		expect(await made.service.creditNote(second.id)).toMatchObject({
			version: 2,
			taxableINR: 951.44,
			cgstINR: 23.78,
		});
		expect(lines()).toHaveLength(2);
		expect(await made.service.issue(second.id, 2, null, NOW)).toMatchObject({ totalINR: 999 });
	});

	it('refuses an issued note, a stale version, a lost note, more than the invoice, and a piece with no stock record', async () => {
		const made = setup();
		const { draft } = await checkedDraft(made);
		await expect(made.service.issue('cn_x', 0, null, NOW)).rejects.toBeInstanceOf(NotFoundException);
		await expect(made.service.issue(draft.id, 5, null, NOW)).rejects.toThrow('credit_note_changed');
		await made.service.issue(draft.id, 0, null, NOW);
		await expect(made.service.issue(draft.id, 1, null, NOW)).rejects.toThrow('credit_note_not_draft');
		// One of the two pieces came back with its ₹4,680: as much is left on the line for a price cut.
		const discount = {
			lines: [{ lineId: 'a', lowerByINR: 4_500 }],
			reason: 'x',
			refundTo: 'original_payment' as const,
		};
		const first = await made.service.priceAdjustment('ord_1', discount, null, NOW);
		const second = await made.service.priceAdjustment('ord_1', discount, null, NOW);
		await made.service.issue(first.id, 0, null, NOW);
		await expect(made.service.issue(second.id, 0, null, NOW)).rejects.toThrow(
			'credit_note_problem:more_than_the_line:BAN-3 ₹180',
		);
		const lost = setup({ noVariant: true, delivered: null });
		const parcel = await lost.service.undelivered('ord_1', 'shp_1', null, NOW);
		await expect(lost.service.issue(parcel.id, 0, null, NOW)).rejects.toThrow('variant_missing:COT-1');
		// An invoice that holds none of the parcel's pieces gives it nothing to credit (review A3: by piece, not invoice).
		const missing = setup({ invoices: [invoice({ lines: [{ ...invoice().lines[0]!, lineId: 'z' }] })] });
		await expect(missing.service.undelivered('ord_1', 'shp_1', null, NOW)).rejects.toThrow('invoice_not_found');
		// A returned piece whose line the order no longer has can't be put back.
		const asked = await missing.service.start('ord_1', startWrite([{ lineId: 'z', quantity: 1 }]), 'adm_1', NOW);
		await missing.service.step(asked.id, { to: 'received' }, 'adm_1', NOW);
		await missing.service.check(asked.id, { lines: [{ lineId: 'z', outcome: 'restock', note: '' }] }, 'adm_1', NOW);
		const ghost = await missing.service.fromReturn(asked.id, 'adm_1', NOW);
		await expect(missing.service.issue(ghost.id, 0, null, NOW)).rejects.toThrow('order_line_missing:BAN-3');
	});
});

describe('pieces invoiced and cancelled before they left (OS-03, OS-04, NA-30)', () => {
	const notSent = (patch: Record<string, unknown> = {}) => ({
		invoiceId: 'ti_1',
		pieces: [{ lineId: 'a', quantity: 1 }],
		delivery: false,
		refundTo: 'original_payment' as const,
		...patch,
	});

	it('drafts a “not sent” note for the pieces at their recorded cost, and they are no longer the buyer’s to return', async () => {
		const made = setup();
		const note = await made.service.notSent('ord_1', notSent(), 'adm_1', NOW);
		expect(note).toMatchObject({ kind: 'not_sent', status: 'draft', invoiceId: 'ti_1', totalINR: 4_680 });
		expect(note.lines).toEqual([expect.objectContaining({ lineId: 'a', quantity: 1, unitCostINR: 3_120 })]);
		expect(made.logged.at(-1)).toMatchObject({ action: 'creditNote.draft', metadata: { kind: 'not_sent' } });
		const bought = async () =>
			(await made.service.view('ord_1', '2026-11-25')).returnable.find((row) => row.lineId === 'a')?.bought;
		expect(await bought()).toBe(1);
		// Cancelled, or undone by a debit note, it takes nothing out of what was bought.
		made.notes[0] = { ...note, status: 'cancelled' };
		expect(await bought()).toBe(2);
		made.notes[0] = { ...note, debitNoteId: 'dn_1' };
		expect(await bought()).toBe(2);
	});

	it('credits the invoice’s delivery once: a later note takes only what an earlier one left of it', async () => {
		const shipped = invoice({
			shippingINR: 120,
			taxableINR: 13_485.72,
			cgstINR: 337.14,
			sgstINR: 337.14,
			totalINR: 14_160,
		});
		const made = setup({ invoices: [shipped] });
		const first = await made.service.notSent('ord_1', notSent({ delivery: true }), null, NOW);
		expect(first.lines.filter((line) => line.delivery).map((line) => line.totalINR)).toEqual([120]);
		await made.service.issue(first.id, 0, null, NOW);
		const second = await made.service.notSent(
			'ord_1',
			notSent({ delivery: true, pieces: [{ lineId: 'b', quantity: 1 }] }),
			null,
			NOW,
		);
		expect(second.lines.filter((line) => line.delivery)).toEqual([]);
	});

	it('refuses an invoice of another order, or one no longer in force', async () => {
		const made = setup();
		await expect(made.service.notSent('ord_2', notSent(), null, NOW)).rejects.toThrow(
			'credit_note_problem:nothing_to_credit',
		);
		const cancelled = setup({ invoices: [{ ...invoice(), status: 'cancelled' } as TaxInvoice] });
		await expect(cancelled.service.notSent('ord_1', notSent(), null, NOW)).rejects.toThrow(
			'credit_note_problem:nothing_to_credit',
		);
	});

	it('takes a piece whose line has left the order at no cost, never as sold out of stock', async () => {
		const gone = { ...invoice().lines[0]!, lineId: 'gone', sku: 'OLD-1' };
		const made = setup({ invoices: [invoice({ lines: [gone] })] });
		const note = await made.service.notSent(
			'ord_1',
			notSent({ pieces: [{ lineId: 'gone', quantity: 1 }] }),
			null,
			NOW,
		);
		expect(note.lines[0]).toMatchObject({ lineId: 'gone', unitCostINR: null });
	});

	it('issues, never deletes, a draft for pieces that have left the order already', async () => {
		const made = setup();
		const draft = await made.service.priceAdjustment(
			'ord_1',
			{
				lines: [{ lineId: 'a', lowerByINR: 4_680, piecesCancelled: 1 }],
				reason: 'Pieces cancelled before they left',
				refundTo: 'original_payment',
			},
			null,
			NOW,
		);
		await expect(made.service.deleteDraft(draft.id, null)).rejects.toThrow(
			'credit_note_draft_for_cancelled_pieces',
		);
		expect(made.notes).toHaveLength(1);
	});
});

describe('two people at the same return (B-13)', () => {
	it('undoes the second draft when the return moved on meanwhile, and passes on any other failure', async () => {
		for (const [message, code] of [
			['return_changed', 'return_changed'],
			['db_down', 'db_down'],
		] as const) {
			const made = setup();
			const asked = await made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 1 }]), null, NOW);
			await made.service.step(asked.id, { to: 'received' }, null, NOW);
			await made.service.check(asked.id, { lines: [{ lineId: 'a', outcome: 'restock', note: '' }] }, null, NOW);
			const store = (made.service as unknown as { returns: { save: () => Promise<void> } }).returns;
			store.save = async () => {
				throw new Error(message);
			};
			await expect(made.service.fromReturn(asked.id, null, NOW)).rejects.toThrow(code);
		}
	});

	it('leaves the return linked to its own note when a stray second draft is deleted', async () => {
		const made = setup();
		const { asked, draft } = await checkedDraft(made);
		made.notes.push({ ...draft, id: 'cn_stray' });
		await made.service.deleteDraft('cn_stray', null);
		expect(made.returns.find((row) => row.id === asked.id)?.creditNoteId).toBe(draft.id);
	});
});

describe('undoing an issued credit note (B8, B9)', () => {
	const superAdmin = { userId: 'adm_super', permissions: [] } as never;

	it('says why it may be cancelled, and refuses someone who isn’t a super admin', async () => {
		const made = setup({
			filings: [{ gstRegistrationId: 'reg_wb', month: '2026-11', months: [], returnType: 'GSTR-3B' }],
		});
		const { draft } = await checkedDraft(made);
		await made.service.issue(draft.id, 0, null, NOW);
		expect(await made.service.cancelChecks(draft.id, superAdmin)).toMatchObject({
			monthFiled: true,
			allowed: false,
			month: '2026-11',
		});
		await expect(
			made.service.cancel(
				draft.id,
				{ reason: 'Wrong invoice' },
				{ userId: 'adm_1', permissions: [] } as never,
				NOW,
			),
		).rejects.toBeInstanceOf(ForbiddenException);
		await expect(made.service.cancel(draft.id, { reason: 'Wrong invoice' }, superAdmin, NOW)).rejects.toThrow(
			'credit_note_cancel_refused',
		);
		const closed = setup({ locks: [{ month: '2026-11', part: 'sales', state: 'locked' }] });
		const other = await checkedDraft(closed);
		expect((await closed.service.cancelChecks(other.draft.id, superAdmin)).booksClosed).toBe(true);
	});

	it('cancels everything it did: stock, layer, hold, the books, and the return back to Checked', async () => {
		const made = setup();
		const { asked, draft } = await checkedDraft(made, 'damaged');
		const issued = await made.service.issue(draft.id, 0, null, NOW);
		// Cancelled days later: the pieces leave on the note's own day, the day its opposite posting is dated (V-11).
		const cancelled = await made.service.cancel(
			issued.id,
			{ reason: 'Made against the wrong invoice' },
			superAdmin,
			new Date('2026-11-28T05:00:00.000Z'),
		);
		expect(cancelled).toMatchObject({
			status: 'cancelled',
			cancellation: { reason: 'Made against the wrong invoice' },
		});
		expect(made.moves.at(-1)).toMatchObject({
			quantityDelta: -1,
			heldDelta: -1,
			reasonCode: 'undone',
			on: '2026-11-25',
		});
		expect(made.consumed).toEqual([issued.lines[0]!.layerId]);
		expect(made.layerDays.drawn).toEqual(['2026-11-25']);
		expect(made.posted.at(-1)?.date).toBe('2026-11-25');
		expect(made.holds.get(issued.lines[0]!.holdId!)?.status).toBe('released');
		expect(made.posted.at(-1)?.source.type).toBe('creditNoteCancel');
		expect(made.returns.find((r) => r.id === asked.id)).toMatchObject({ status: 'checked', creditNoteId: null });
		await expect(made.service.cancel(issued.id, { reason: 'Again please' }, superAdmin, NOW)).rejects.toThrow(
			'credit_note_not_cancellable',
		);
	});

	it('takes a damaged piece that was let go since out of free stock, and leaves its hold as it was closed', async () => {
		const made = setup();
		const { draft } = await checkedDraft(made, 'damaged');
		const issued = await made.service.issue(draft.id, 0, null, NOW);
		const letGo = { ...made.holds.get(issued.lines[0]!.holdId!)!, status: 'released', closedBy: 'adm_9' };
		made.holds.set(letGo.id, letGo);
		await made.service.cancel(issued.id, { reason: 'Made against the wrong invoice' }, superAdmin, NOW);
		expect(made.moves.at(-1)).toMatchObject({ quantityDelta: -1, heldDelta: 0, reasonCode: 'undone' });
		expect(made.holds.get(letGo.id)).toEqual(letGo);
	});

	it('undoes a note with a debit note this month, pieces out again, once', async () => {
		const made = setup();
		const { asked, draft } = await checkedDraft(made);
		const issued = await made.service.issue(draft.id, 0, null, NOW);
		const debit = await made.service.debitNote(
			issued.id,
			{ reason: 'October already filed' },
			'adm_1',
			new Date('2026-12-02T05:00:00Z'),
		);
		expect(debit).toMatchObject({
			number: 'DN/26-27/000002',
			date: '2026-12-02',
			creditNoteNumber: issued.number,
			totalINR: 4_680,
		});
		// The pieces leave on the debit note's day, as its voucher (V-11).
		expect(made.moves.at(-1)).toMatchObject({ quantityDelta: -1, heldDelta: 0, on: '2026-12-02' });
		expect(made.layerDays.drawn).toEqual(['2026-12-02']);
		expect(made.notes.find((n) => n.id === issued.id)?.debitNoteId).toBe(debit.id);
		await expect(made.service.debitNote(issued.id, { reason: 'Twice over' }, null, NOW)).rejects.toThrow(
			'credit_note_not_undoable',
		);
		expect(await made.service.debitNoteById(debit.id)).toEqual(debit);
		await expect(made.service.debitNoteById('dn_x')).rejects.toBeInstanceOf(NotFoundException);
		// Its return is Checked again with no note, as a cancel leaves it, and the same pieces get a note of their own.
		expect(await made.service.getReturn(asked.id)).toMatchObject({ status: 'checked', creditNoteId: null });
		const again = await made.service.fromReturn(asked.id, null, NOW);
		expect(again).toMatchObject({ status: 'draft', returnId: asked.id, totalINR: 4_680 });
		expect(again.id).not.toBe(issued.id);
		const price = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 50 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		expect(
			(
				await made.service.debitNote(
					(await made.service.issue(price.id, 0, null, NOW)).id,
					{ reason: 'Undo the discount' },
					null,
					NOW,
				)
			).lines,
		).toHaveLength(1);
	});

	it('says which pieces are gone when stock refuses, and passes on a store that is down', async () => {
		for (const [error, code] of [
			[new StockMovementRefusedError('insufficient_stock'), 'credit_note_pieces_gone:BAN-3'],
			[new Error('db_down'), 'db_down'],
		] as const) {
			const options: Options = {};
			const made = setup(options);
			const { draft } = await checkedDraft(made);
			const issued = await made.service.issue(draft.id, 0, null, NOW);
			options.moveFails = error;
			await expect(made.service.debitNote(issued.id, { reason: 'Undo the return' }, null, NOW)).rejects.toThrow(
				code,
			);
		}
	});

	it('refuses a cancel when the refund was paid between the checks and the cancel', async () => {
		const made = setup();
		const { draft } = await checkedDraft(made);
		const issued = await made.service.issue(draft.id, 0, null, NOW);
		const store = (made.service as unknown as { notes: { get: (id: string, context?: unknown) => unknown } }).notes;
		const read = store.get;
		const paid = { ...issued, refund: { ...issued.refund, status: 'paid', method: 'gateway' } };
		store.get = async (id, context) => (context ? paid : read(id));
		await expect(made.service.cancel(issued.id, { reason: 'Wrong invoice' }, superAdmin, NOW)).rejects.toThrow(
			'credit_note_cancel_refused',
		);
		// One kept on the buyer's account gave nothing back outside it, so it can still be cancelled.
		const kept = { ...issued, refund: { ...issued.refund, status: 'kept', method: null } };
		store.get = async (id, context) => (context ? kept : read(id));
		expect((await made.service.cancel(issued.id, { reason: 'Wrong invoice' }, superAdmin, NOW)).status).toBe(
			'cancelled',
		);
	});

	it('can’t take pieces out when the order line has gone', async () => {
		const made = setup();
		const { draft } = await checkedDraft(made);
		const issued = await made.service.issue(draft.id, 0, null, NOW);
		Object.assign(
			made.notes.find((n) => n.id === issued.id)!,
			{ lines: issued.lines.map((l) => ({ ...l, lineId: l.delivery ? l.lineId : 'gone' })) },
		);
		await expect(made.service.debitNote(issued.id, { reason: 'Undo the return' }, null, NOW)).rejects.toThrow(
			'order_line_missing',
		);
	});

	it('cancels a price adjustment with no return, and one whose return was removed, and an old note with no layer or hold', async () => {
		const made = setup();
		const price = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'a', lowerByINR: 100 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		await made.service.issue(price.id, 0, null, NOW);
		expect((await made.service.cancel(price.id, { reason: 'Not agreed after all' }, superAdmin, NOW)).status).toBe(
			'cancelled',
		);
		const { asked, draft } = await checkedDraft(made, 'damaged');
		const issued = await made.service.issue(draft.id, 0, null, NOW);
		made.returns.splice(
			made.returns.findIndex((r) => r.id === asked.id),
			1,
		);
		Object.assign(
			made.notes.find((n) => n.id === issued.id)!,
			{ lines: issued.lines.map((l) => ({ ...l, layerId: null, holdId: null })) },
		);
		const before = made.consumed.length;
		expect((await made.service.cancel(issued.id, { reason: 'Return withdrawn' }, superAdmin, NOW)).status).toBe(
			'cancelled',
		);
		expect(made.consumed).toHaveLength(before);
	});
});

/**
 * Date rules, QG (developer, 26 Dec 2026): the invoice is of 18 November 2026, so a note on it lowers GST until 30
 * November 2027. One issued from 1 December 2027 on is a commercial credit note: the same money and the same goods, its
 * own series, and no GST moved.
 */
describe('a credit note after the last day to lower GST: a commercial one', () => {
	const LAST_DAY = new Date('2027-11-30T18:00:00.000Z'); // 11:30 at night in India
	const DAY_AFTER = new Date('2027-11-30T18:45:00.000Z'); // a quarter past midnight on 1 December
	const superAdmin = { userId: 'adm_super', permissions: [] } as never;
	const rows = (posted: { lines: unknown[] } | undefined) =>
		(posted?.lines ?? []).map((line) => {
			const { ledger, debitPaise, creditPaise } = line as {
				ledger: { role: string };
				debitPaise?: number;
				creditPaise?: number;
			};
			return [ledger.role, (debitPaise ?? 0) - (creditPaise ?? 0)];
		});

	it('is a GST note until midnight in India and a commercial one after, in the company’s own series', async () => {
		const inTime = setup();
		const before = await checkedDraft(inTime);
		expect(before.draft.commercial).toBe(false);
		expect(await inTime.service.issue(before.draft.id, 0, 'adm_1', LAST_DAY)).toMatchObject({
			number: 'CN/26-27/000001',
			date: '2027-11-30',
			commercial: false,
		});
		expect(inTime.numbered).toEqual([{ type: 'creditNote', gstRegistrationId: 'reg_wb' }]);
		expect(inTime.ensured).toEqual([]);

		const made = setup();
		const { asked, draft } = await checkedDraft(made);
		const issued = await made.service.issue(draft.id, 0, 'adm_1', DAY_AFTER);
		expect(issued).toMatchObject({
			number: 'CC/26-27/000001',
			date: '2027-12-01',
			commercial: true,
			deadline: '2027-11-30',
			totalINR: 4_680,
			refund: { status: 'due' },
		});
		expect(made.numbered).toEqual([{ type: 'commercialCreditNote' }]);
		expect(made.ensured).toEqual(['gst_borne_on_credit_notes']);
		// One of two sarees invoiced at 8,914.29 + 222.85 + 222.86 = ₹9,360. The piece that stays keeps its half of the
		// GST, 111.43 + 111.43, so 111.42 + 111.43 goes back, and 4,457.15 of the price: ₹4,680. The GST is the shop's cost.
		const posted = rows(made.posted[0]);
		expect(posted).toEqual([
			['sales_returns', 445_715],
			['gst_borne_on_credit_notes', 22_285],
			['debtors_control', -468_000],
			['stock_in_hand', 312_000],
			['cost_of_goods_sold', -312_000],
		]);
		expect(posted.reduce((sum, [, paise]) => sum + (paise as number), 0)).toBe(0);
		// The goods come back and the return moves on just as with a GST note.
		expect(made.moves).toEqual([
			expect.objectContaining({ quantityDelta: 1, reasonCode: 'restock', on: '2027-12-01' }),
		]);
		expect(made.returns.find((r) => r.id === asked.id)?.status).toBe('credit_note');
		expect(made.logged.at(-1)?.metadata).toMatchObject({ outputTaxINR: 0, gstBorneINR: 222.85 });
	});

	it('says what a draft would be today, and never issues a kind the person has not seen', async () => {
		const made = setup();
		const { draft } = await checkedDraft(made);
		expect(await made.service.creditNoteView(draft.id, LAST_DAY)).toMatchObject({ commercial: false });
		expect(await made.service.creditNoteView(draft.id, DAY_AFTER)).toMatchObject({ commercial: true });
		// The page was opened on the last day and Issue pressed after midnight: said, and nothing done.
		await expect(made.service.issue(draft.id, 0, 'adm_1', DAY_AFTER, false)).rejects.toThrow(
			'credit_note_kind_changed',
		);
		expect([made.numbered, made.posted, made.moves]).toEqual([[], [], []]);
		expect(await made.service.issue(draft.id, 0, 'adm_1', DAY_AFTER, true)).toMatchObject({ commercial: true });
		// Issued, it stays what it was issued as, whatever day its page is opened.
		expect(await made.service.creditNoteView(draft.id, LAST_DAY)).toMatchObject({
			status: 'issued',
			commercial: true,
		});
	});

	it('hears of an annual return filed since the draft was written, which ends the time earlier', async () => {
		const filings: unknown[] = [];
		const made = setup({ filings });
		const { draft } = await checkedDraft(made);
		filings.push({ gstRegistrationId: 'reg_wb', returnType: 'GSTR-9', month: '2027-03', filedOn: '2027-09-01' });
		const late = new Date('2027-09-02T05:00:00.000Z');
		expect(await made.service.issue(draft.id, 0, 'adm_1', late)).toMatchObject({
			commercial: true,
			deadline: '2027-09-01',
		});
	});

	it('covers a price agreed lower, pieces not sent and a parcel that came back or was lost', async () => {
		const made = setup();
		const price = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 525 }], reason: 'Agreed late', refundTo: 'original_payment' },
			'adm_1',
			DAY_AFTER,
		);
		expect(price).toMatchObject({ commercial: true, totalINR: 525 });
		await made.service.issue(price.id, 0, 'adm_1', DAY_AFTER);
		// ₹525 agreed lower: ₹500 off the sale, and the ₹25 of GST in it borne by the shop.
		expect(rows(made.posted[0])).toEqual([
			['sales_returns', 50_000],
			['gst_borne_on_credit_notes', 2_500],
			['debtors_control', -52_500],
		]);
		const back = await setup({ delivered: null }).service.undelivered('ord_1', 'shp_1', 'adm_1', DAY_AFTER);
		expect(back).toMatchObject({ kind: 'undelivered', commercial: true });
		const lost = await setup({ delivered: null }).service.lostInTransit(
			'ord_1',
			'shp_1',
			{ cause: 'lost', outcome: 'write_off', note: '' },
			'adm_1',
			DAY_AFTER,
		);
		expect(lost).toMatchObject({ kind: 'lost_in_transit', commercial: true });
	});

	it('is undone by a commercial debit note, or its cancelling, each its exact opposite', async () => {
		const undone = setup();
		const first = await checkedDraft(undone);
		await undone.service.issue(first.draft.id, 0, 'adm_1', DAY_AFTER);
		const debit = await undone.service.debitNote(
			first.draft.id,
			{ reason: 'Sent back by mistake' },
			'adm_1',
			DAY_AFTER,
		);
		expect(debit).toMatchObject({ number: 'CD/26-27/000002', commercial: true, totalINR: 4_680 });
		expect(undone.numbered.at(-1)).toEqual({ type: 'commercialDebitNote' });
		const opposite = rows(undone.posted[0]).map(([role, paise]) => [role, -(paise as number)]);
		expect(rows(undone.posted[1])).toEqual(opposite);
		const papers = (await undone.service.view('ord_1', '2027-12-01')).documents;
		expect(papers.filter((d) => d.commercial).map((d) => d.number)).toEqual(['CC/26-27/000001', 'CD/26-27/000002']);

		const cancelled = setup();
		const second = await checkedDraft(cancelled);
		await cancelled.service.issue(second.draft.id, 0, 'adm_1', DAY_AFTER);
		await cancelled.service.cancel(second.draft.id, { reason: 'Sent back by mistake' }, superAdmin, DAY_AFTER);
		expect(rows(cancelled.posted[1])).toEqual(rows(cancelled.posted[0]).map(([r, p]) => [r, -(p as number)]));
	});

	it('is told on the order’s card from the day after, and a draft is not named by it', async () => {
		const made = setup();
		await checkedDraft(made);
		expect(await made.service.view('ord_1', '2027-11-30')).toMatchObject({ deadlinePassed: false });
		const view = await made.service.view('ord_1', '2027-12-01');
		expect(view).toMatchObject({ deadline: '2027-11-30', deadlinePassed: true });
		expect(view.documents.some((d) => d.commercial)).toBe(false);
		expect(await setup({ invoices: [] }).service.view('ord_1', '2027-12-01')).toMatchObject({
			deadlinePassed: false,
		});
	});

	it('keeps the draft’s own last day when the rules no longer give one', async () => {
		const law = { inForce: true };
		const made = setup({ law });
		const { draft } = await checkedDraft(made);
		law.inForce = false;
		expect(await made.service.creditNoteView(draft.id, LAST_DAY)).toMatchObject({
			deadline: '2027-11-30',
			commercial: false,
		});
		expect(await made.service.issue(draft.id, 0, 'adm_1', DAY_AFTER)).toMatchObject({
			deadline: '2027-11-30',
			commercial: true,
		});
	});
});

describe('the parcel brought back and other edges', () => {
	it('puts back pieces with no option and no cost on the base variant (or the first) at nothing', async () => {
		for (const options of [{}, { noBase: true }]) {
			const made = setup({ ...options, delivered: null });
			const parcel = await made.service.undelivered('ord_1', 'shp_1', null, NOW);
			const issued = await made.service.issue(parcel.id, 0, null, NOW);
			expect(issued.lines.filter((l) => !l.delivery).map((l) => l.outcome)).toEqual(['restock', 'restock']);
			expect(made.moves).toHaveLength(2);
		}
	});

	it('issues even when its return was removed, and refuses a return whose invoice is gone', async () => {
		const made = setup();
		const { asked, draft } = await checkedDraft(made);
		made.returns.splice(
			made.returns.findIndex((r) => r.id === asked.id),
			1,
		);
		expect((await made.service.issue(draft.id, 0, null, NOW)).status).toBe('issued');
		const gone = setup();
		const entry = await gone.service.start('ord_1', startWrite([{ lineId: 'b', quantity: 1 }]), null, NOW);
		await gone.service.step(entry.id, { to: 'received' }, null, NOW);
		await gone.service.check(entry.id, { lines: [{ lineId: 'b', outcome: 'restock', note: '' }] }, null, NOW);
		gone.invoices.splice(0, 1);
		await expect(gone.service.fromReturn(entry.id, null, NOW)).rejects.toThrow('invoice_not_found');
	});

	it('drafts a returned line the order no longer has at no cost', async () => {
		const made = setup({ invoices: [invoice({ lines: [{ ...invoice().lines[0]!, lineId: 'z' }] })] });
		const entry = await made.service.start('ord_1', startWrite([{ lineId: 'z', quantity: 1 }]), null, NOW);
		await made.service.step(entry.id, { to: 'received' }, null, NOW);
		await made.service.check(entry.id, { lines: [{ lineId: 'z', outcome: 'write_off', note: '' }] }, null, NOW);
		expect((await made.service.fromReturn(entry.id, null, NOW)).lines[0]?.unitCostINR).toBeNull();
	});
});

describe('Refund now (B5)', () => {
	const paid = [
		{ method: 'upi', gateway: null, state: 'received' },
		{ method: 'gateway', gateway: { id: 'ccavenue', reference: null }, state: 'received' },
		{ method: 'gateway', gateway: { id: 'ccavenue', reference: 'pay_1' }, state: 'failed' },
		{ method: 'gateway', gateway: { id: 'ccavenue', reference: 'pay_0' }, state: 'refunded' },
		{
			id: 'pm_2',
			method: 'gateway',
			gateway: { id: 'ccavenue', reference: 'pay_2' },
			state: 'received',
			currency: 'INR',
			amount: 20_000,
			amountINR: 20_000,
		},
	];
	const issuedFrom = async (made: ReturnType<typeof setup>, lineId = 'a') => {
		const { asked, draft } = await checkedDraft(made, 'restock', lineId);
		return { asked, note: await made.service.issue(draft.id, 0, null, NOW) };
	};

	/** Brief "Gift cards" (7 Dec 2026): a gift card payment's share comes back to the gift card balance as new lots. */
	const giftCardsFake = () => {
		const lot = {
			cardId: 'gc_1',
			last4: '7Q4R',
			paidINR: 3_000,
			backINR: 0,
			until: '2027-03-08',
			why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
		};
		return {
			refundPreview: vi.fn((_payment: unknown, amountINR: number) => [{ ...lot, backINR: amountINR }]),
			refundToCards: vi.fn(async (payment: unknown, amountINR: number) => ({
				lots: [{ ...lot, backINR: amountINR }],
				payment: { ...(payment as object), giftCardDraws: [] },
			})),
		};
	};
	const giftPayment = (amountINR: number, id = 'pm_gc') => ({
		id,
		method: 'giftCard',
		gateway: null,
		state: 'received',
		currency: 'INR',
		amount: amountINR,
		amountINR,
		giftCardDraws: [
			{
				lotId: 'l',
				cardId: 'gc_1',
				last4: '7Q4R',
				lotKind: 'loaded',
				amountINR,
				expiresOn: '2027-01-10',
				refundedINR: 0,
			},
		],
	});
	const withGiftCards = (made: ReturnType<typeof setup>, payments: unknown[]) => {
		const giftCards = giftCardsFake();
		const saved: unknown[] = [];
		Object.assign(made.service, {
			giftCards,
			payments: {
				listByOrder: async () => payments,
				save: async (p: unknown) => (saved.push(p), p),
				claimRefund: async () => true,
				releaseRefund: async () => undefined,
			},
		});
		return { giftCards, saved };
	};

	it('splits a refund by how the order was paid, the gift card share back as new lots on its own voucher', async () => {
		const rupees = {
			id: 'pm_inr',
			method: 'gateway',
			gateway: { id: 'ccavenue', reference: 'CCA-9' },
			state: 'received',
			currency: 'INR',
			amount: 1_680,
			amountINR: 1_680,
		};
		const paid = [giftPayment(3_000), rupees];
		const made = setup({ payments: paid as never });
		const { giftCards, saved } = withGiftCards(made, paid);
		const { note } = await issuedFrom(made);
		const total = Math.round(note.totalINR * 100);
		const giftPaise = Math.round((total * 300_000) / 468_000);
		const split = await made.service.refundSplit(note.id, NOW);
		expect(split).toMatchObject({
			giftCardINR: giftPaise / 100,
			restINR: (total - giftPaise) / 100,
			walletINR: 0,
			paidINR: { giftCard: 3_000, wallet: 0, rest: 1_680 },
			giftCardLots: [expect.objectContaining({ backINR: giftPaise / 100, until: '2027-03-08' })],
		});
		const refunded = await made.service.refund(note.id, { how: 'gateway' }, 'adm_1', NOW);
		expect(refunded.refund).toMatchObject({
			method: 'gateway',
			giftCard: {
				amountINR: giftPaise / 100,
				reference: `GCN-${note.number}`,
				lots: [expect.objectContaining({ until: '2027-03-08' })],
			},
		});
		expect(giftCards.refundToCards).toHaveBeenCalledWith(
			paid[0],
			giftPaise / 100,
			{
				orderId: 'ord_1',
				orderNumber: note.orderNumber,
				document: { type: 'creditNote', id: note.id, number: note.number },
				by: 'adm_1',
				// B7-ED5: the first round.
				round: 0,
			},
			{},
			NOW,
		);
		expect(saved).toHaveLength(1);
		const giftVoucher = made.posted.find((p) =>
			p.lines.some((l) => (l.ledger as { id?: string }).id === 'led_wallet' && l.ledger),
		);
		expect(giftVoucher?.source.type).toBe('creditNoteRefund');
		// No gift card service to preview with: the split names no lots.
		Object.assign(made.service, { giftCards: null });
		expect((await made.service.refundSplit(note.id, NOW)).giftCardLots).toEqual([]);
	});

	it('gives all of a note back to the gift card balance when gift cards paid the whole order, two cards spread', async () => {
		const paid = [giftPayment(2_000, 'pm_a'), giftPayment(2_680, 'pm_b')];
		const made = setup({ payments: paid as never });
		const { giftCards } = withGiftCards(made, paid);
		const { note } = await issuedFrom(made);
		const refunded = await made.service.refund(note.id, { how: 'gateway' }, 'adm_1', NOW);
		const total = Math.round(note.totalINR * 100);
		const first = Math.round((total * 200_000) / 468_000);
		expect(refunded.refund).toMatchObject({
			status: 'paid',
			method: 'gift_card',
			amount: total / 100,
			paymentId: 'pm_a',
		});
		expect(giftCards.refundToCards.mock.calls.map((call) => call[1])).toEqual([first / 100, (total - first) / 100]);
		expect(made.returns[0]?.status).toBe('refunded');
		expect(made.logged.some((row) => row.action === 'creditNote.refund')).toBe(true);
		// A note with no return behind it (a parcel lost) is refunded all the same.
		const lost = setup({ payments: paid as never });
		withGiftCards(lost, paid);
		const lostNote = (await issuedFrom(lost)).note;
		lost.notes[0] = { ...(lost.notes[0] as CreditNote), kind: 'lost_in_transit', returnId: null };
		expect(
			(await lost.service.refund(lostNote.id, { how: 'wallet', buyerAsked: null }, null, NOW)).refund?.method,
		).toBe('gift_card');
		// A return that is no longer on file leaves nothing to mark.
		const gone = setup({ payments: paid as never });
		withGiftCards(gone, paid);
		const goneNote = (await issuedFrom(gone)).note;
		gone.notes[0] = { ...(gone.notes[0] as CreditNote), returnId: 'ret_gone' };
		expect((await gone.service.refund(goneNote.id, { how: 'gateway' }, null, NOW)).refund?.method).toBe(
			'gift_card',
		);
	});

	it('records a refund paid by hand from a cash or bank ledger, and the return as refunded', async () => {
		const made = setup();
		const { asked, note } = await issuedFrom(made);
		const refunded = await made.service.refund(
			note.id,
			{ how: 'by_hand', method: 'upi', ledgerId: 'led_cash', reference: 'UTR123456' },
			'adm_1',
			NOW,
		);
		expect(refunded.refund).toMatchObject({
			status: 'paid',
			method: 'upi',
			reference: 'UTR123456',
			voucherId: 'jv_2',
		});
		expect(made.posted.at(-1)?.source.type).toBe('creditNoteRefund');
		expect(made.returns.find((r) => r.id === asked.id)?.status).toBe('refunded');
		await expect(
			made.service.refund(
				note.id,
				{ how: 'by_hand', method: 'upi', ledgerId: 'led_cash', reference: 'UTR123456' },
				null,
				NOW,
			),
		).rejects.toThrow('credit_note_refund_not_due');
	});

	it('refuses a ledger that isn’t cash or bank, or one it doesn’t know', async () => {
		const made = setup();
		const { note } = await issuedFrom(made);
		for (const ledgerId of ['led_rent', 'led_x'])
			await expect(
				made.service.refund(
					note.id,
					{ how: 'by_hand', method: 'bank_transfer', ledgerId, reference: 'NEFT0001' },
					null,
					NOW,
				),
			).rejects.toThrow('credit_note_refund_needs_cash_or_bank');
	});

	it('refunds through the gateway the order was paid with, once, and says when it can’t', async () => {
		const made = setup({ payments: paid });
		const { note } = await issuedFrom(made);
		const refunded = await made.service.refund(note.id, { how: 'gateway' }, null, NOW);
		expect(refunded.refund).toMatchObject({
			method: 'gateway',
			reference: `CN${note.id.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 30),
		});
		const none = setup();
		await expect(
			none.service.refund((await issuedFrom(none)).note.id, { how: 'gateway' }, null, NOW),
		).rejects.toThrow('credit_note_refund_no_gateway_payment');
		const off = setup({ payments: paid, gateway: null });
		await expect(
			off.service.refund((await issuedFrom(off)).note.id, { how: 'gateway' }, null, NOW),
		).rejects.toThrow('credit_note_refund_gateway_unavailable');
		for (const [refusalCode, message] of [
			['E31', 'credit_note_refund_refused:E31'],
			[null, 'credit_note_refund_refused:gateway'],
		] as const) {
			const refused = setup({ payments: paid, gateway: { outcome: 'refused', refusalCode } });
			await expect(
				refused.service.refund((await issuedFrom(refused)).note.id, { how: 'gateway' }, null, NOW),
			).rejects.toThrow(message);
		}
	});

	it('gives a gateway payment back its share, never more than is left on it (FX8, rupee payments)', async () => {
		const refundCalls: { gatewayReference: string; amountMinor: number; currency: string }[] = [];
		const rupees = {
			id: 'pm_inr',
			method: 'gateway',
			gateway: { id: 'ccavenue', reference: 'CCA-9' },
			state: 'received',
			currency: 'INR',
			amount: 4_680,
			amountINR: 4_680,
		};
		const made = setup({ payments: [rupees], refundCalls });
		const first = await issuedFrom(made);
		const refunded = await made.service.refund(first.note.id, { how: 'gateway' }, null, NOW);
		expect(refundCalls[0]).toMatchObject({ gatewayReference: 'CCA-9', currency: 'INR' });
		expect(refunded.refund).toMatchObject({ paymentId: 'pm_inr', currency: 'INR', method: 'gateway' });
		// Nothing left on that payment for a second note of the same size.
		const second = await issuedFrom(made);
		await expect(made.service.refund(second.note.id, { how: 'gateway' }, null, NOW)).rejects.toThrow(
			'credit_note_refund_more_than_payment',
		);
		const off = setup({ payments: [rupees], gateway: null });
		await expect(
			off.service.refund((await issuedFrom(off)).note.id, { how: 'gateway' }, null, NOW),
		).rejects.toThrow('credit_note_refund_gateway_unavailable');
	});

	it('gives the last part of a payment in another currency all that is left of it, to the cent (FX8)', async () => {
		// One payment of an odd number of cents for two or three notes of ₹4,680 each.
		for (const [parts, asked] of [
			[2, [5_001, 5_000]],
			[3, [3_334, 3_334, 3_333]],
		] as const) {
			const refundCalls: { amountMinor: number; currency: string }[] = [];
			const dollars = {
				id: 'pm_usd',
				method: 'gateway',
				gateway: { id: 'ccavenue', reference: 'CCA-9' },
				state: 'received',
				currency: 'USD',
				amount: 100.01,
				amountINR: 4_680 * parts,
			};
			const made = setup({ payments: [dollars], refundCalls });
			for (const [index, minor] of asked.entries()) {
				// Line a has two pieces, line b one, each at the same price.
				const { note } = await issuedFrom(made, index < 2 ? 'a' : 'b');
				const refunded = await made.service.refund(note.id, { how: 'gateway' }, null, NOW);
				expect(refunded.refund).toMatchObject({
					currency: 'USD',
					amount: minor / 100,
					claims: [{ paymentId: 'pm_usd', paise: 468_000, amountMinor: minor }],
				});
			}
			expect(refundCalls.map((call) => [call.amountMinor, call.currency])).toEqual(
				asked.map((minor) => [minor, 'USD']),
			);
		}
	});

	it('counts what the order’s refund vouchers took of the payment too (FX8)', async () => {
		const refundCalls: { amountMinor: number }[] = [];
		const dollars = {
			id: 'pm_usd',
			method: 'gateway',
			gateway: { id: 'ccavenue', reference: 'CCA-9' },
			state: 'received',
			currency: 'USD',
			amount: 100.01,
			amountINR: 9_360,
		};
		const voucher = (amountINR: number, amount: number) => ({ paymentId: 'pm_usd', amountINR, amount });
		const made = setup({ payments: [dollars], refundCalls, refunds: [voucher(4_680, 50.01)] });
		await made.service.refund((await issuedFrom(made)).note.id, { how: 'gateway' }, null, NOW);
		expect(refundCalls.map((call) => call.amountMinor)).toEqual([5_000]);
		// The voucher took so much that the note’s rupees are not there any more.
		const short = setup({ payments: [dollars], refunds: [voucher(4_680.01, 50.01)] });
		await expect(
			short.service.refund((await issuedFrom(short)).note.id, { how: 'gateway' }, null, NOW),
		).rejects.toThrow('credit_note_refund_more_than_payment');
	});

	it('refunds a PayPal-paid order only to the customer’s wallet, in full, never through PayPal (owner, 29 Nov)', async () => {
		const refundCalls: unknown[] = [];
		const dollars = {
			id: 'pm_usd',
			method: 'gateway',
			gateway: { id: 'paypal', reference: 'CAP-9' },
			state: 'received',
			currency: 'USD',
			amount: 100,
			amountINR: 4_680,
		};
		const made = setup({ payments: [dollars], paypal: true, refundCalls, customerId: 'cus_1', wallet: true });
		const { note } = await issuedFrom(made);
		await expect(made.service.refund(note.id, { how: 'gateway' }, null, NOW)).rejects.toThrow(
			'credit_note_refund_paypal_to_wallet',
		);
		const byHand = {
			how: 'by_hand' as const,
			method: 'upi' as const,
			ledgerId: 'led_cash',
			reference: 'UTR000001',
		};
		await expect(made.service.refund(note.id, byHand, null, NOW)).rejects.toThrow(
			'credit_note_refund_paypal_to_wallet',
		);
		const refunded = await made.service.refund(note.id, { how: 'wallet', buyerAsked: null }, 'adm_1', NOW);
		expect(refundCalls).toEqual([]);
		expect(refunded.refund).toMatchObject({
			status: 'paid',
			method: 'wallet',
			paymentId: 'pm_usd',
			currency: 'INR',
			amount: note.totalINR,
			reference: expect.stringMatching(/^WCN/),
		});
		expect(made.posted.at(-1)?.lines.map((l) => l.ledger)).toEqual([
			{ role: 'debtors_control' },
			{ id: 'led_wallet' },
		]);
		expect(made.walletMoves).toEqual([
			expect.objectContaining({
				customerId: 'cus_1',
				kind: 'refund',
				amountINR: note.totalINR,
				document: { type: 'creditNote', id: note.id, number: note.number },
			}),
		]);
		// A refunded PayPal payment no longer binds; a rupee order can't ask for the wallet unless the buyer asked.
		const rupeeOrder = setup({ customerId: 'cus_1', wallet: true });
		await expect(
			rupeeOrder.service.refund(
				(await issuedFrom(rupeeOrder)).note.id,
				{ how: 'wallet', buyerAsked: null },
				null,
				NOW,
			),
		).rejects.toThrow('refund_wallet_needs_buyer_request');
		const refundedBefore = setup({
			payments: [{ ...dollars, state: 'refunded' }],
			customerId: 'cus_1',
			wallet: true,
		});
		await expect(
			refundedBefore.service.refund(
				(await issuedFrom(refundedBefore)).note.id,
				{ how: 'wallet', buyerAsked: null },
				null,
				NOW,
			),
		).rejects.toThrow('refund_wallet_needs_buyer_request');
		const guest = setup({ payments: [dollars], wallet: true });
		await expect(
			guest.service.refund((await issuedFrom(guest)).note.id, { how: 'wallet', buyerAsked: null }, null, NOW),
		).rejects.toThrow('refund_wallet_needs_customer');
		const noWallet = setup({ payments: [dollars], customerId: 'cus_1' });
		await expect(
			noWallet.service.refund(
				(await issuedFrom(noWallet)).note.id,
				{ how: 'wallet', buyerAsked: null },
				null,
				NOW,
			),
		).rejects.toThrow('refund_wallet_needs_customer');
		for (const state of ['failed', 'void']) {
			const gone = setup({ payments: [{ ...dollars, state }], customerId: 'cus_1', wallet: true });
			await expect(
				gone.service.refund((await issuedFrom(gone)).note.id, { how: 'wallet', buyerAsked: null }, null, NOW),
			).rejects.toThrow('refund_wallet_needs_buyer_request');
		}
	});

	describe('a faulty piece the buyer keeps (owner, 30 Nov Q8)', () => {
		const paypal = {
			id: 'pm_gbp',
			method: 'gateway',
			gateway: { id: 'paypal', reference: 'CAP-9' },
			state: 'received',
			currency: 'GBP',
			amount: 49.61,
			amountINR: 4_680,
		};
		const options = { payments: [paypal], paypal: true, customerId: 'cus_1', wallet: true, markupPercent: 6 };
		const keeps = (pieces: { lineId: string; quantity: number }[]) => ({
			lines: [],
			fault: { reason: 'damaged_on_arrival' as const, pieces },
			reason: 'A defect',
			refundTo: 'original_payment' as const,
		});

		it('takes the reasons a return gives everything back for, and no others', () => {
			expect(FaultReturnReason.options).toEqual(FAULT_RETURN_REASONS);
		});

		it('gives back all the buyer paid for it, the 6% included, and moves no stock', async () => {
			const made = setup(options);
			const draft = await made.service.priceAdjustment(
				'ord_1',
				keeps([{ lineId: 'a', quantity: 1 }]),
				'adm_1',
				NOW,
			);
			expect(draft).toMatchObject({
				kind: 'price_adjustment',
				fault: 'damaged_on_arrival',
				reason: 'A defect',
				returnId: null,
				totalINR: 4_680,
			});
			expect(draft.lines.map((l) => [l.lineId, l.quantity, l.piecesKept, l.totalINR])).toEqual([
				['a', 1, 1, 4_680],
			]);
			expect(made.logged.at(-1)?.metadata).toEqual({ kind: 'price_adjustment', fault: 'damaged_on_arrival' });
			const moves = made.moves.length;
			const note = await made.service.issue(draft.id, 0, null, NOW);
			expect(made.moves).toHaveLength(moves);
			expect(await made.service.refundSplit(note.id)).toMatchObject({
				walletINR: 4_680,
				restINR: 0,
				markupINR: 280.8,
				markupPercent: 6,
				markupWhy: 'damaged_on_arrival',
			});
			const refunded = await made.service.refund(note.id, { how: 'wallet', buyerAsked: null }, 'adm_1', NOW);
			expect(refunded.refund).toMatchObject({ method: 'wallet', amount: 4_680, markupINR: 280.8 });
			expect(made.posted.at(-1)?.lines).toEqual([
				expect.objectContaining({ ledger: { role: 'debtors_control' }, debitPaise: 468_000 }),
				expect.objectContaining({ ledger: { id: 'led_markup' }, debitPaise: 28_080 }),
				expect.objectContaining({ ledger: { id: 'led_wallet' }, creditPaise: 496_080 }),
			]);
		});

		it('keeps the 6% when the price was agreed lower for another reason', async () => {
			const made = setup(options);
			const cut = await made.service.priceAdjustment(
				'ord_1',
				{ lines: [{ lineId: 'a', lowerByINR: 300 }], reason: 'A small flaw', refundTo: 'original_payment' },
				'adm_1',
				NOW,
			);
			expect(cut.fault).toBeUndefined();
			await made.service.issue(cut.id, 0, null, NOW);
			expect(await made.service.refundSplit(cut.id)).toMatchObject({
				markupINR: 0,
				markupPercent: 6,
				markupWhy: 'price_adjustment',
			});
		});

		it('never gives the same piece back twice, by another note or by a return', async () => {
			const made = setup(options);
			await made.service.priceAdjustment('ord_1', keeps([{ lineId: 'a', quantity: 1 }]), null, NOW);
			// The draft already counts: one piece of the line is left.
			expect((await made.service.view('ord_1', '2026-11-25')).returnable[0]?.bought).toBe(1);
			await expect(
				made.service.priceAdjustment('ord_1', keeps([{ lineId: 'a', quantity: 2 }]), null, NOW),
			).rejects.toThrow('credit_note_problem:too_many_pieces');
			await expect(
				made.service.start('ord_1', startWrite([{ lineId: 'a', quantity: 2 }]), 'adm_1', NOW),
			).rejects.toThrow('return_too_many');
			const { draft } = await checkedDraft(made);
			expect(draft.totalINR).toBe(4_680);
			await expect(
				made.service.priceAdjustment('ord_1', keeps([{ lineId: 'a', quantity: 1 }]), null, NOW),
			).rejects.toThrow('credit_note_problem:too_many_pieces');
		});

		it('takes pieces of one invoice only, as a credit note quotes one', async () => {
			const second = invoice({ id: 'inv_2', number: 'TI/26-27/000002' });
			second.lines = second.lines.slice(1).map((line) => ({ ...line, lineId: 'd' }));
			const made = setup({ ...options, invoices: [invoice(), second] });
			const both = [
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'd', quantity: 1 },
			];
			await expect(made.service.priceAdjustment('ord_1', keeps(both), null, NOW)).rejects.toThrow(
				/^credit_note_problem:one_invoice_only:COT-1$/,
			);
			await expect(
				made.service.priceAdjustment('ord_1', keeps([{ lineId: 'gone', quantity: 1 }]), null, NOW),
			).rejects.toThrow('credit_note_problem:nothing_to_credit');
			const note = await made.service.priceAdjustment('ord_1', keeps([both[1]!]), null, NOW);
			expect([note.invoiceId, note.totalINR]).toEqual(['inv_2', 4_680]);
		});
	});

	it('gives the PayPal mark-up back with a return that wasn’t the customer’s choice, and keeps it otherwise (CA A2.10)', async () => {
		const pounds = {
			id: 'pm_gbp',
			method: 'gateway',
			gateway: { id: 'paypal', reference: 'CAP-9' },
			state: 'received',
			currency: 'GBP',
			amount: 49.61,
			amountINR: 4_680,
		};
		const options = { payments: [pounds], paypal: true, customerId: 'cus_1', wallet: true, markupPercent: 6 };
		// Damaged on arrival: the note and its 6% mark-up go to the wallet, the mark-up booked as our cost.
		const made = setup(options);
		const { note } = await issuedFrom(made);
		const total = Math.round(note.totalINR * 100);
		const markup = Math.round((total * 6) / 100);
		expect(await made.service.refundSplit(note.id)).toEqual({
			walletINR: total / 100,
			restINR: 0,
			markupINR: markup / 100,
			markupPercent: 6,
			markupWhy: 'damaged_on_arrival',
			paidFrom: [],
			walletAskable: true,
			giftCardINR: 0,
			giftCardLots: [],
			paidINR: { giftCard: 0, wallet: total / 100, rest: 0 },
			rest: [],
		});
		const refunded = await made.service.refund(note.id, { how: 'wallet', buyerAsked: null }, 'adm_1', NOW);
		expect(refunded.refund).toMatchObject({ method: 'wallet', amount: total / 100, markupINR: markup / 100 });
		expect(made.posted.at(-1)?.lines).toEqual([
			expect.objectContaining({ ledger: { role: 'debtors_control' }, debitPaise: total }),
			expect.objectContaining({ ledger: { id: 'led_markup' }, debitPaise: markup }),
			expect.objectContaining({ ledger: { id: 'led_wallet' }, creditPaise: total + markup }),
		]);
		expect(made.walletMoves).toEqual([
			expect.objectContaining({
				amountINR: (total + markup) / 100,
				note: `PayPal mark-up refunded: ₹${markup / 100}`,
			}),
		]);
		// A change of mind keeps it: the note's rupees only, two lines.
		const mind = setup(options);
		const kept = (await issuedFrom(mind)).note;
		mind.returns[0] = { ...(mind.returns[0] as OrderReturn), reason: 'changed_mind' };
		expect(await mind.service.refundSplit(kept.id)).toMatchObject({
			markupINR: 0,
			markupPercent: 6,
			markupWhy: 'changed_mind',
		});
		const back = await mind.service.refund(kept.id, { how: 'wallet', buyerAsked: null }, 'adm_1', NOW);
		expect(back.refund?.markupINR).toBeUndefined();
		expect(mind.posted.at(-1)?.lines).toHaveLength(2);
		expect(mind.walletMoves).toEqual([expect.not.objectContaining({ note: expect.anything() })]);
		// A parcel the courier lost gives it back, with no return behind it.
		const lost = setup(options);
		const lostNote = (await issuedFrom(lost)).note;
		lost.notes[0] = { ...(lost.notes[0] as CreditNote), kind: 'lost_in_transit', returnId: null };
		expect(await lost.service.refundSplit(lostNote.id)).toMatchObject({
			markupINR: markup / 100,
			markupWhy: 'lost_in_transit',
		});
		// Only the PayPal share carries a mark-up: none for the wallet's own share, none with no rate on record.
		const shared = setup({
			...options,
			payments: [
				{ ...pounds, amountINR: 3_276 },
				{
					...pounds,
					id: 'pm_w',
					method: 'wallet',
					gateway: null,
					currency: 'INR',
					amount: 1_404,
					amountINR: 1_404,
				},
			],
		});
		const sharedNote = (await issuedFrom(shared)).note;
		expect((await shared.service.refundSplit(sharedNote.id)).markupINR).toBe(
			Math.round((Math.round((total * 327_600) / 468_000) * 6) / 100) / 100,
		);
		const walletOnly = setup({ ...options, payments: [{ ...pounds, method: 'wallet', gateway: null }] });
		expect((await walletOnly.service.refundSplit((await issuedFrom(walletOnly)).note.id)).markupINR).toBe(0);
		const rupees = setup({ ...options, payments: [] });
		expect(await rupees.service.refundSplit((await issuedFrom(rupees)).note.id)).toMatchObject({
			walletINR: 0,
			markupINR: 0,
			markupPercent: 0,
			markupWhy: null,
		});
		const noRate = setup({ ...options, markupPercent: undefined });
		expect((await noRate.service.refundSplit((await issuedFrom(noRate)).note.id)).markupINR).toBe(0);
	});

	describe('a rupee refund to the wallet because the buyer asked (owner, 7 Dec 2026)', () => {
		const asked = { how: 'phone' as const, words: ' Keep it in my wallet, please ' };
		const kept = {
			how: 'phone',
			words: 'Keep it in my wallet, please',
			recordedBy: 'adm_1',
			recordedAt: NOW.toISOString(),
		};
		const upi = {
			id: 'pm_upi',
			method: 'upi',
			gateway: null,
			reference: 'UTR998877',
			receiptNumber: 'RC/26-27/000020',
			state: 'received',
			currency: 'INR',
			amount: 4_680,
			amountINR: 4_680,
		};

		it('starts a return to the wallet only with the buyer’s request and a customer account, and keeps it on the note', async () => {
			const toWallet = { ...startWrite([{ lineId: 'a', quantity: 1 }]), refundTo: 'wallet' as const };
			const made = setup({ payments: [upi], customerId: 'cus_1', wallet: true });
			await expect(made.service.start('ord_1', toWallet, 'adm_1', NOW)).rejects.toThrow(
				'refund_wallet_needs_buyer_request',
			);
			await expect(
				made.service.start('ord_1', { ...toWallet, buyerAsked: { how: 'email', words: '   ' } }, 'adm_1', NOW),
			).rejects.toThrow('refund_wallet_needs_buyer_request');
			const guest = setup({ payments: [upi], wallet: true });
			await expect(
				guest.service.start('ord_1', { ...toWallet, buyerAsked: asked }, 'adm_1', NOW),
			).rejects.toThrow('refund_wallet_needs_customer');
			const noWallet = setup({ payments: [upi], customerId: 'cus_1' });
			await expect(
				noWallet.service.start('ord_1', { ...toWallet, buyerAsked: asked }, 'adm_1', NOW),
			).rejects.toThrow('refund_wallet_needs_customer');
			expect(made.returns).toEqual([]);
			const entry = await made.service.start('ord_1', { ...toWallet, buyerAsked: asked }, 'adm_1', NOW);
			expect(entry).toMatchObject({ refundTo: 'wallet', buyerAsked: kept });
			expect(made.logged.find((row) => row.action === 'orderReturn.buyer_asked')?.metadata).toEqual({
				how: 'phone',
				words: 'Keep it in my wallet, please',
			});
			// Another way back keeps no request, even one sent.
			const usual = await made.service.start(
				'ord_1',
				{ ...startWrite([{ lineId: 'b', quantity: 1 }]), buyerAsked: asked },
				'adm_1',
				NOW,
			);
			expect(usual.buyerAsked).toBeNull();
			await made.service.step(entry.id, { to: 'received' }, 'adm_1', NOW);
			await made.service.check(
				entry.id,
				{ lines: [{ lineId: 'a', outcome: 'restock', note: '' }] },
				'adm_1',
				NOW,
			);
			const draft = await made.service.fromReturn(entry.id, 'adm_1', NOW);
			expect(draft).toMatchObject({ refundTo: 'wallet', buyerAsked: kept });
			// Issued, it waits for Refund now like any refund (never kept on the account).
			expect((await made.service.issue(draft.id, 0, null, NOW)).refund?.status).toBe('due');
		});

		it('pays all of a rupee note into the wallet on Refund now with the request, and refuses it without', async () => {
			const made = setup({ payments: [upi], customerId: 'cus_1', wallet: true });
			const { note } = await issuedFrom(made);
			expect(await made.service.refundSplit(note.id)).toMatchObject({
				paidFrom: [{ method: 'upi', gateway: null, reference: 'UTR998877' }],
				walletAskable: true,
			});
			await expect(
				made.service.refund(note.id, { how: 'wallet', buyerAsked: null }, 'adm_1', NOW),
			).rejects.toThrow('refund_wallet_needs_buyer_request');
			const paid = await made.service.refund(note.id, { how: 'wallet', buyerAsked: asked }, 'adm_1', NOW);
			const total = Math.round(note.totalINR * 100);
			expect(paid.refund).toMatchObject({
				status: 'paid',
				method: 'wallet',
				paymentId: 'pm_upi',
				currency: 'INR',
				amount: total / 100,
				wallet: null,
				buyerAsked: kept,
				reference: expect.stringMatching(/^WCN/),
			});
			expect(made.posted.at(-1)?.lines).toEqual([
				expect.objectContaining({ ledger: { role: 'debtors_control' }, debitPaise: total }),
				expect.objectContaining({ ledger: { id: 'led_wallet' }, creditPaise: total }),
			]);
			expect(made.walletMoves).toEqual([
				expect.objectContaining({ customerId: 'cus_1', kind: 'refund', amountINR: total / 100 }),
			]);
			expect(made.logged.find((row) => row.action === 'creditNote.buyer_asked')?.metadata).toEqual({
				how: 'phone',
				words: 'Keep it in my wallet, please',
			});
			// A note with no payment on record names nothing to go back to; the request still works.
			const none = setup({ customerId: 'cus_1', wallet: true });
			expect((await none.service.refundSplit((await issuedFrom(none)).note.id)).paidFrom).toEqual([]);
			// No customer account, or no wallet wired in: the wallet isn't offered.
			const guest = setup({ payments: [{ ...upi, reference: null }], wallet: true });
			expect(await guest.service.refundSplit((await issuedFrom(guest)).note.id)).toMatchObject({
				// A payment with no reference typed is named by its receipt.
				paidFrom: [{ method: 'upi', gateway: null, reference: 'RC/26-27/000020' }],
				walletAskable: false,
			});
			const unwired = setup({ payments: [upi], customerId: 'cus_1' });
			expect((await unwired.service.refundSplit((await issuedFrom(unwired)).note.id)).walletAskable).toBe(false);
		});

		it('sends a mixed PayPal and rupee note all to the wallet when the buyer asked, the mark-up on the PayPal share only', async () => {
			const pounds = {
				id: 'pm_gbp',
				method: 'gateway',
				gateway: { id: 'paypal', reference: 'CAP-9' },
				state: 'received',
				currency: 'GBP',
				amount: 20,
				amountINR: 1_404,
			};
			const card = {
				...upi,
				id: 'pm_card',
				method: 'gateway',
				gateway: { id: 'ccavenue', reference: 'CCA-1' },
				amountINR: 3_276,
				amount: 3_276,
			};
			const made = setup({
				payments: [pounds, card],
				customerId: 'cus_1',
				wallet: true,
				markupPercent: 6,
				paypal: true,
			});
			const { note } = await issuedFrom(made);
			const split = await made.service.refundSplit(note.id);
			const total = Math.round(note.totalINR * 100);
			const markup = Math.round(split.markupINR * 100);
			expect(markup).toBeGreaterThan(0);
			const paid = await made.service.refund(note.id, { how: 'wallet', buyerAsked: asked }, 'adm_1', NOW);
			expect(paid.refund).toMatchObject({
				method: 'wallet',
				paymentId: 'pm_gbp',
				amount: total / 100,
				wallet: null,
			});
			const refunds = made.posted.filter((p) => p.source.type === 'creditNoteRefund');
			expect(refunds).toHaveLength(1);
			expect(refunds[0]?.lines).toEqual([
				expect.objectContaining({ ledger: { role: 'debtors_control' }, debitPaise: total }),
				expect.objectContaining({ ledger: { id: 'led_markup' }, debitPaise: markup }),
				expect.objectContaining({ ledger: { id: 'led_wallet' }, creditPaise: total + markup }),
			]);
			expect(made.walletMoves).toEqual([expect.objectContaining({ amountINR: (total + markup) / 100 })]);
		});
	});

	it('sets Refund now off against what the business owes, in whole or in part with the rest paid back (W24)', async () => {
		const byHand = {
			how: 'by_hand' as const,
			method: 'upi' as const,
			ledgerId: 'led_cash',
			reference: 'UTR000001',
		};
		// All of it set off: the refund is kept, nothing posted or paid out.
		const whole = setup({ owed: 50_000 });
		const { note } = await issuedFrom(whole);
		const posted = whole.posted.length;
		const kept = await whole.service.refund(note.id, { how: 'set_off', rest: null }, 'adm_1', NOW);
		expect(kept.refund).toMatchObject({
			status: 'kept',
			method: 'set_off',
			setOffINR: note.totalINR,
			reference: note.number,
		});
		expect(whole.setOffs).toEqual([[note.totalINR, note.number]]);
		expect(whole.posted).toHaveLength(posted);
		// More than they owe: ₹1,000 set off, the rest paid by hand, the books and account moving by the rest only.
		const part = setup({ owed: 1_000 });
		const partNote = (await issuedFrom(part)).note;
		await expect(part.service.refund(partNote.id, { how: 'set_off', rest: null }, 'adm_1', NOW)).rejects.toThrow(
			'set_off_rest_needed',
		);
		const paid = await part.service.refund(partNote.id, { how: 'set_off', rest: byHand }, 'adm_1', NOW);
		expect(paid.refund).toMatchObject({ status: 'paid', method: 'upi', setOffINR: 1_000 });
		const rest = Math.round((partNote.totalINR - 1_000) * 100);
		expect(part.posted.at(-1)?.lines).toEqual([
			expect.objectContaining({ ledger: { role: 'debtors_control' }, debitPaise: rest }),
			expect.objectContaining({ ledger: { id: 'led_cash' }, creditPaise: rest }),
		]);
		// No set-off service in this composition.
		const none = setup();
		await expect(
			none.service.refund((await issuedFrom(none)).note.id, { how: 'set_off', rest: null }, 'adm_1', NOW),
		).rejects.toThrow('set_off_unavailable');
	});

	describe('in cash out of a cash box (R4-18)', () => {
		const slip = { ledgerId: 'led_cash', reference: 'Till 2 slip' };
		const byHand = { how: 'by_hand' as const, method: 'cash' as const, ...slip };
		const cash = {
			id: 'pm_cash',
			method: 'cash',
			state: 'received',
			currency: 'INR',
			amount: 50_000,
			amountINR: 50_000,
			reference: null,
			receiptNumber: 'RC/pm_cash',
		};
		const each = {
			how: 'each' as const,
			payments: [{ paymentId: 'pm_cash', way: { how: 'cash' as const, ...slip } }],
		};
		const setOff = { how: 'set_off' as const, rest: byHand };

		it.each([
			['by hand', byHand],
			['payment by payment', each],
			['the rest of a set-off', setOff],
		])('%s: only by somebody of the box’s own location, and by the system itself', async (_name, write) => {
			const atBaranagar = async () => {
				const made = setup({ box: 'loc_bar', payments: [cash], ...(write === setOff ? { owed: 1_000 } : {}) });
				return { made, note: (await issuedFrom(made)).note };
			};
			// Somebody of another location, and a person whose rights were not handed on: nothing has happened.
			for (const rights of [person('adm_gar'), undefined]) {
				const { made, note } = await atBaranagar();
				const before = made.posted.length;
				await expect(made.service.refund(note.id, write as never, 'adm_gar', NOW, rights)).rejects.toThrow(
					'location_out_of_scope',
				);
				expect([made.posted.length, made.setOffs]).toEqual([before, []]);
				expect((await made.service.creditNote(note.id)).refund).toEqual(note.refund);
			}
			for (const [by, rights] of [
				['adm_bar', person('adm_bar')],
				['adm_owner', person('adm_owner', true)],
				[null, undefined],
			] as const) {
				const { made, note } = await atBaranagar();
				const paid = await made.service.refund(note.id, write as never, by, NOW, rights);
				expect(paid.refund?.status).toBe('paid');
				expect(made.posted.at(-1)?.lines.at(-1)).toMatchObject({ ledger: { id: 'led_cash' } });
			}
		});
	});

	it('stays due for what a lost dispute didn’t take, which is refunded after it, and only then is its return refunded (R1-15)', async () => {
		const made = setup();
		const { note, asked } = await issuedFrom(made);
		const byHand = { how: 'by_hand', method: 'upi', ledgerId: 'led_cash', reference: 'UTR000001' } as const;
		const inDispute = {
			status: 'paid' as const,
			paidAt: NOW.toISOString(),
			paidBy: 'adm_1',
			method: 'paypal' as const,
			reference: 'PP-D-1',
			voucherId: 'jv_9',
			paymentId: 'pay_1',
			currency: 'INR',
			amount: 1_000,
			wallet: null,
			buyerAsked: null,
		};
		const due = await made.service.paidElsewhere(
			note,
			inDispute,
			{ way: 'dispute', amountINR: 1_000 },
			'adm_1',
			NOW,
			{} as never,
		);
		expect(due.refund).toMatchObject({
			status: 'due',
			method: null,
			gaveBack: [{ way: 'dispute', amountINR: 1_000 }],
		});
		const stateOf = () => made.returns.find((r) => r.id === asked.id)?.status;
		expect(stateOf()).not.toBe('refunded');
		const restINR = Math.round((note.totalINR - 1_000) * 100) / 100;
		expect((await made.service.creditNoteView(note.id)).refundableINR).toBe(restINR);
		// The rest is given back by hand: the books take the rest alone, and the note says both ways.
		const paid = await made.service.refund(note.id, byHand, 'adm_1', NOW);
		expect(made.posted.at(-1)?.lines[0]).toMatchObject({ debitPaise: Math.round(restINR * 100) });
		expect(paid.refund?.gaveBack).toEqual([
			{ way: 'dispute', amountINR: 1_000 },
			{ way: 'upi', amountINR: restINR },
		]);
		expect([paid.refund?.status, stateOf()]).toEqual(['paid', 'refunded']);
	});

	it('is settled when a lost dispute took all it can give back (R1-15)', async () => {
		const made = setup();
		const { note } = await issuedFrom(made);
		const settled = await made.service.paidElsewhere(
			note,
			{ status: 'paid', method: 'paypal', reference: 'PP-D-2' } as never,
			{ way: 'dispute', amountINR: note.totalINR },
			'adm_1',
			NOW,
			{} as never,
		);
		expect(settled.refund).toMatchObject({ status: 'paid', reference: 'PP-D-2' });
	});

	it('keeps the part set off earlier on a note whose rest is refunded in PayPal (W11, W24)', async () => {
		const made = setup({ owed: 1_000 });
		const { note } = await issuedFrom(made);
		// ₹1,000 is set off, then the rest finds no such bank ledger: the note stays due with its part set off.
		const rest = { how: 'by_hand' as const, method: 'upi' as const, ledgerId: 'led_none', reference: 'UTR000004' };
		await expect(made.service.refund(note.id, { how: 'set_off', rest }, 'adm_1', NOW)).rejects.toThrow();
		const due = await made.service.creditNote(note.id);
		expect(due.refund).toMatchObject({ status: 'due', setOffINR: 1_000 });
		const restINR = Math.round((note.totalINR - 1_000) * 100) / 100;
		const paid = await made.service.paidElsewhere(
			due,
			{
				status: 'paid',
				paidAt: NOW.toISOString(),
				paidBy: 'adm_1',
				method: 'paypal',
				reference: '8AB12345CD678901F',
				voucherId: 'jv_8',
				paymentId: 'pay_1',
				currency: 'GBP',
				amount: 40,
				wallet: null,
				buyerAsked: null,
			},
			{ way: 'paypal', amountINR: restINR },
			'adm_1',
			NOW,
			{} as never,
		);
		expect(paid.refund).toMatchObject({ status: 'paid', method: 'paypal', setOffINR: 1_000 });
		expect(paid.refund?.gaveBack).toEqual([
			expect.objectContaining({ way: 'set_off', amountINR: 1_000 }),
			expect.objectContaining({ way: 'paypal', amountINR: restINR }),
		]);
	});

	it('keeps on the account the share an earlier set-off paid, and pays out only real money (W24)', async () => {
		const setOffPay = {
			id: 'pm_so',
			method: 'setOff',
			gateway: null,
			state: 'received',
			currency: 'INR',
			amount: 1_404,
			amountINR: 1_404,
		};
		const upi = { ...setOffPay, id: 'pm_upi', method: 'upi', amount: 3_276, amountINR: 3_276 };
		const byHand = {
			how: 'by_hand' as const,
			method: 'upi' as const,
			ledgerId: 'led_cash',
			reference: 'UTR000002',
		};
		const mixed = setup({ payments: [setOffPay, upi] });
		const { note } = await issuedFrom(mixed);
		const total = Math.round(note.totalINR * 100);
		const kept = Math.round((total * 140_400) / 468_000);
		const paid = await mixed.service.refund(note.id, byHand, 'adm_1', NOW);
		expect(paid.refund).toMatchObject({ status: 'paid', setOffINR: kept / 100 });
		expect(mixed.posted.at(-1)?.lines).toEqual([
			expect.objectContaining({ debitPaise: total - kept }),
			expect.objectContaining({ ledger: { id: 'led_cash' }, creditPaise: total - kept }),
		]);
		// Paid only by set-off: nothing is paid out; the refund is kept.
		const only = setup({ payments: [setOffPay] });
		const keptAll = await only.service.refund((await issuedFrom(only)).note.id, byHand, 'adm_1', NOW);
		expect(keptAll.refund).toMatchObject({ status: 'kept', method: 'set_off', setOffINR: note.totalINR });
	});

	it('gives each share of an order paid partly from the wallet back where it came from, in proportion (wallet brief Q5 A)', async () => {
		const refundCalls: { gatewayReference: string; amountMinor: number; currency: string }[] = [];
		const fromWallet = {
			id: 'pm_wallet',
			method: 'wallet',
			gateway: null,
			state: 'received',
			currency: 'INR',
			amount: 1_404,
			amountINR: 1_404,
		};
		const card = {
			id: 'pm_card',
			method: 'gateway',
			gateway: { id: 'ccavenue', reference: 'CCA-1' },
			state: 'received',
			currency: 'INR',
			amount: 3_276,
			amountINR: 3_276,
		};
		const made = setup({ payments: [fromWallet, card], refundCalls, customerId: 'cus_1', wallet: true });
		const { note } = await issuedFrom(made);
		// 30% was paid from the wallet: its share (to the nearest paisa) goes back there; the rest to the card.
		const walletPaise = Math.round((Math.round(note.totalINR * 100) * 140_400) / 468_000);
		const cardPaise = Math.round(note.totalINR * 100) - walletPaise;
		// Wallet brief W10: the Refund now popup reads the same split before anything is refunded.
		expect(await made.service.refundSplit(note.id)).toEqual({
			walletINR: walletPaise / 100,
			restINR: cardPaise / 100,
			markupINR: 0,
			markupPercent: 0,
			markupWhy: 'damaged_on_arrival',
			paidFrom: [{ method: 'gateway', gateway: 'ccavenue', reference: 'CCA-1' }],
			walletAskable: true,
			giftCardINR: 0,
			giftCardLots: [],
			paidINR: { giftCard: 0, wallet: 1_404, rest: 3_276 },
			rest: [
				{
					paymentId: 'pm_card',
					method: 'gateway',
					gateway: 'ccavenue',
					reference: 'CCA-1',
					instrumentName: null,
					paidINR: 3_276,
					backINR: 3_276,
				},
			],
		});
		// Owner, 7 Dec 2026: the card's share goes to the wallet too only when the buyer asked.
		await expect(made.service.refund(note.id, { how: 'wallet', buyerAsked: null }, null, NOW)).rejects.toThrow(
			'refund_wallet_needs_buyer_request',
		);
		const refunded = await made.service.refund(note.id, { how: 'gateway' }, 'adm_1', NOW);
		expect(refundCalls).toEqual([expect.objectContaining({ gatewayReference: 'CCA-1', amountMinor: cardPaise })]);
		expect(refunded.refund).toMatchObject({
			method: 'gateway',
			paymentId: 'pm_card',
			amount: cardPaise / 100,
			wallet: {
				amountINR: walletPaise / 100,
				paymentId: 'pm_wallet',
				voucherId: expect.any(String),
				reference: expect.stringMatching(/^WCN/),
			},
		});
		const refunds = made.posted.filter((p) => p.source.type === 'creditNoteRefund');
		expect(refunds.map((p) => p.lines.map((l) => [l.ledger, (l as { creditPaise?: number }).creditPaise]))).toEqual(
			[
				[
					[{ role: 'debtors_control' }, undefined],
					[{ role: 'gateway_clearing' }, cardPaise],
				],
				[
					[{ role: 'debtors_control' }, undefined],
					[{ id: 'led_wallet' }, walletPaise],
				],
			],
		);
		expect(made.walletMoves).toEqual([
			expect.objectContaining({ customerId: 'cus_1', kind: 'refund', amountINR: walletPaise / 100 }),
		]);
		// Paid back by hand instead: the card's share by UPI, the wallet's share still to the wallet.
		const byHand = setup({ payments: [fromWallet, card], customerId: 'cus_1', wallet: true });
		const handNote = (await issuedFrom(byHand)).note;
		const hand = await byHand.service.refund(
			handNote.id,
			{ how: 'by_hand', method: 'upi', ledgerId: 'led_cash', reference: 'UTR000002' },
			null,
			NOW,
		);
		expect(hand.refund).toMatchObject({
			method: 'upi',
			paymentId: null,
			amount: null,
			wallet: { amountINR: walletPaise / 100 },
		});
	});

	it('refunds a note with no return, or whose return was removed, and never a kept, draft or undone note', async () => {
		const made = setup();
		const price = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'a', lowerByINR: 100 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		const issuedPrice = await made.service.issue(price.id, 0, null, NOW);
		const byHand = {
			how: 'by_hand' as const,
			method: 'upi' as const,
			ledgerId: 'led_cash',
			reference: 'UTR000001',
		};
		expect((await made.service.refund(issuedPrice.id, byHand, null, NOW)).refund?.status).toBe('paid');
		const { asked, note } = await issuedFrom(made);
		made.returns.splice(
			made.returns.findIndex((r) => r.id === asked.id),
			1,
		);
		expect((await made.service.refund(note.id, byHand, null, NOW)).refund?.status).toBe('paid');
		const business = setup({ business: true });
		const kept = await business.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 50 }], reason: 'x', refundTo: 'customer_account' },
			null,
			NOW,
		);
		await expect(business.service.refund(kept.id, byHand, null, NOW)).rejects.toThrow('credit_note_refund_not_due');
		await business.service.issue(kept.id, 0, null, NOW);
		await expect(business.service.refund(kept.id, byHand, null, NOW)).rejects.toThrow('credit_note_refund_not_due');
		// F-17: a note kept on a person's order before that was refused (nothing holds the money) is paid out now.
		const person = setup();
		const legacy = await person.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 50 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		const issuedLegacy = await person.service.issue(legacy.id, 0, null, NOW);
		const at = person.notes.findIndex((n) => n.id === legacy.id);
		person.notes[at] = {
			...issuedLegacy,
			refundTo: 'customer_account',
			refund: { ...issuedLegacy.refund!, status: 'kept' },
		};
		expect((await person.service.refund(legacy.id, byHand, null, NOW)).refund?.status).toBe('paid');
		// Kept after a set-off (a method recorded), or kept for an order that has gone, stays kept.
		person.notes[at] = {
			...issuedLegacy,
			refundTo: 'customer_account',
			refund: { ...issuedLegacy.refund!, status: 'kept', method: 'set_off' },
		};
		await expect(person.service.refund(legacy.id, byHand, null, NOW)).rejects.toThrow('credit_note_refund_not_due');
		person.notes[at] = { ...issuedLegacy, refund: { ...issuedLegacy.refund!, status: 'kept' } };
		await expect(person.service.refund(legacy.id, byHand, null, NOW)).rejects.toThrow('credit_note_refund_not_due');
		const other = setup();
		const undone = (await issuedFrom(other)).note;
		await other.service.debitNote(undone.id, { reason: 'Undo the return' }, null, NOW);
		await expect(other.service.refund(undone.id, byHand, null, NOW)).rejects.toThrow('credit_note_refund_not_due');
	});

	it('lists the notes still kept on account for buyers with no business account, for Refund now (F-17, read-only)', async () => {
		const person = setup();
		const adjust = async () =>
			person.service.issue(
				(
					await person.service.priceAdjustment(
						'ord_1',
						{ lines: [{ lineId: 'b', lowerByINR: 10 }], reason: 'x', refundTo: 'original_payment' },
						null,
						NOW,
					)
				).id,
				0,
				null,
				NOW,
			);
		const [owed, setOff, undone, due] = [await adjust(), await adjust(), await adjust(), await adjust()];
		const keep = (note: CreditNote, patch: Partial<CreditNote> = {}) => {
			const at = person.notes.findIndex((n) => n.id === note.id);
			person.notes[at] = {
				...note,
				refundTo: 'customer_account',
				refund: { ...note.refund!, status: 'kept' },
				...patch,
			};
		};
		keep(owed);
		// Kept after a set-off (a method recorded) or undone by a debit note: nothing is owed. A due note is not "kept".
		keep(setOff, { refund: { ...setOff.refund!, status: 'kept', method: 'set_off' } });
		keep(undone, { debitNoteId: 'dn_1' });
		const before = structuredClone(person.notes);
		expect((await person.service.personsKeptNotes()).items).toEqual([
			{
				id: owed.id,
				number: owed.number,
				date: owed.date,
				orderId: 'ord_1',
				orderNumber: owed.orderNumber,
				buyerName: owed.buyer.name,
				totalINR: owed.totalINR,
			},
		]);
		expect(due.refund?.status).toBe('due');
		expect(person.notes).toEqual(before);
		// A business buyer's kept note is held on its account: not listed.
		const business = setup({ business: true });
		const held = await business.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 50 }], reason: 'x', refundTo: 'customer_account' },
			null,
			NOW,
		);
		await business.service.issue(held.id, 0, null, NOW);
		expect((await business.service.personsKeptNotes()).items).toEqual([]);
		// Every issued note is read, a hundred at a time, until the last page.
		const page = vi.fn(async (query: { page: number }) => ({
			items: query.page === 1 ? [] : [person.notes.find((n) => n.id === owed.id)!],
			total: 101,
		}));
		const paged = { notes: { list: page }, refundOpen: async () => true };
		const listed = await ReturnsService.prototype.personsKeptNotes.call(paged as never);
		expect([page.mock.calls.length, listed.items.map((n) => n.id)]).toEqual([2, [owed.id]]);
		expect(page).toHaveBeenCalledWith(expect.objectContaining({ status: 'issued', page: 2, pageSize: 100 }));
	});
});

describe('a parcel the courier lost or damaged (CA D14, D14.2)', () => {
	const claim = { amountINR: 2_500, receivedOn: '2026-11-28', ledgerId: 'led_cash', reference: 'DTDC-CLM-91' };

	it('credits every piece of a lost parcel in full, written off with its input tax taken back', async () => {
		const made = setup({ delivered: null });
		const note = await made.service.lostInTransit(
			'ord_1',
			'shp_1',
			{ cause: 'lost', outcome: 'write_off', note: '' },
			'adm_1',
			NOW,
		);
		expect(note).toMatchObject({
			kind: 'lost_in_transit',
			reason: 'Parcel lost by the courier',
			refundTo: 'original_payment',
			totalINR: 14_040,
		});
		expect(note.courierClaim).toBeUndefined();
		expect(note.lines.filter((l) => !l.delivery).every((l) => l.outcome === 'write_off')).toBe(true);
		expect(
			(
				await made.service.lostInTransit(
					'ord_1',
					'shp_1',
					{ cause: 'lost', outcome: 'write_off', note: '' },
					null,
					NOW,
				)
			).id,
		).toBe(note.id);
		await made.service.issue(note.id, 0, 'adm_1', NOW);
		expect(made.moves).toEqual([]);
		expect(made.posted.map((p) => p.source.type)).toEqual(['creditNote', 'creditNoteInputTax']);
	});

	it('holds the pieces of a damaged parcel as damaged, with the note in its reason', async () => {
		const made = setup();
		const note = await made.service.lostInTransit(
			'ord_1',
			'shp_1',
			{ cause: 'damaged', outcome: 'damaged', note: 'Box crushed' },
			null,
			NOW,
		);
		expect(note.reason).toBe('Parcel damaged by the courier · Box crushed');
		await made.service.issue(note.id, 0, null, NOW);
		expect(made.moves.every((m) => (m as { heldDelta: number }).heldDelta > 0)).toBe(true);
	});

	it('refuses a lost-parcel note for a parcel the buyer received', async () => {
		const made = setup();
		await expect(
			made.service.lostInTransit('ord_1', 'shp_1', { cause: 'lost', outcome: 'write_off', note: '' }, null, NOW),
		).rejects.toThrow('credit_note_parcel_delivered_not_lost');
		expect(made.notes).toEqual([]);
	});

	it('refuses a lost-parcel note where the parcel already came back undelivered', async () => {
		const made = setup({ delivered: null });
		await made.service.undelivered('ord_1', 'shp_1', null, NOW);
		await expect(
			made.service.lostInTransit('ord_1', 'shp_1', { cause: 'lost', outcome: 'write_off', note: '' }, null, NOW),
		).rejects.toThrow('credit_note_parcel_already_credited');
	});

	it('records the courier’s compensation once, as Other income into a cash or bank ledger', async () => {
		const made = setup({ delivered: null });
		const draft = await made.service.lostInTransit(
			'ord_1',
			'shp_1',
			{ cause: 'lost', outcome: 'write_off', note: '' },
			null,
			NOW,
		);
		await expect(made.service.courierClaim(draft.id, claim, null, NOW)).rejects.toThrow(
			'credit_note_courier_claim_not_open',
		);
		const issued = await made.service.issue(draft.id, 0, null, NOW);
		await expect(
			made.service.courierClaim(issued.id, { ...claim, ledgerId: 'led_rent' }, null, NOW),
		).rejects.toThrow('credit_note_refund_needs_cash_or_bank');
		await expect(
			made.service.courierClaim(issued.id, { ...claim, ledgerId: 'led_none' }, null, NOW),
		).rejects.toThrow('credit_note_refund_needs_cash_or_bank');
		const netted = setup({ delivered: null });
		const nettedNote = await netted.service.lostInTransit(
			'ord_1',
			'shp_1',
			{ cause: 'lost', outcome: 'write_off', note: '' },
			null,
			NOW,
		);
		const nettedIssued = await netted.service.issue(nettedNote.id, 0, null, NOW);
		// A shut month: the day the person accepted goes to the books, the claim keeps the day the money came.
		const late = await netted.service.courierClaim(
			nettedIssued.id,
			{ ...claim, ledgerId: 'led_cod', bookOn: '2026-12-01' },
			null,
			NOW,
		);
		expect(late.courierClaim).toMatchObject({ ledgerId: 'led_cod', receivedOn: claim.receivedOn });
		expect(late.courierClaim).not.toHaveProperty('bookOn');
		expect(netted.posted.at(-1)).toMatchObject({ date: claim.receivedOn, late: { bookOn: '2026-12-01' } });
		const recorded = await made.service.courierClaim(issued.id, claim, 'adm_1', NOW);
		expect(recorded.courierClaim).toMatchObject({ ...claim, voucherId: 'jv_3', by: 'adm_1' });
		expect(made.posted[2]).not.toHaveProperty('late');
		expect(made.posted[2]).toMatchObject({
			date: '2026-11-28',
			source: { type: 'courierClaim' },
			lines: [
				{ ledger: { id: 'led_cash' }, debitPaise: 250_000 },
				{ ledger: { role: 'other_income' }, creditPaise: 250_000 },
			],
		});
		expect(made.audit).toContain('creditNote.courierClaim');
		await expect(made.service.courierClaim(issued.id, claim, null, NOW)).rejects.toThrow(
			'credit_note_courier_claim_recorded',
		);
		const returned = setup();
		const { draft: back } = await checkedDraft(returned);
		const goods = await returned.service.issue(back.id, 0, null, NOW);
		await expect(returned.service.courierClaim(goods.id, claim, null, NOW)).rejects.toThrow(
			'credit_note_courier_claim_not_open',
		);
	});

	it('the courier’s money goes into a cash box only by somebody who works there (R4-18)', async () => {
		const lost = async () => {
			const made = setup({ delivered: null, box: 'loc_bar' });
			const write = { cause: 'lost', outcome: 'write_off', note: '' } as const;
			const draft = await made.service.lostInTransit('ord_1', 'shp_1', write, null, NOW);
			const note = await made.service.issue(draft.id, 0, null, NOW);
			const entries = made.posted.length;
			const record = (rights: ReturnType<typeof person>) =>
				made.service.courierClaim(note.id, claim, rights.userId, NOW, false, rights);
			return { record, added: () => made.posted.length - entries };
		};
		const made = await lost();
		await expect(made.record(person('adm_gar'))).rejects.toThrow('location_out_of_scope');
		expect(made.added()).toBe(0);
		expect((await made.record(person('adm_bar'))).courierClaim).toMatchObject({ ledgerId: 'led_cash' });
		expect(made.added()).toBe(1);
		expect((await (await lost()).record(person('adm_owner', true))).courierClaim).toBeTruthy();
	});
});

describe('input tax on written-off pieces (D9) and a business buyer’s account', () => {
	const superAdmin = { userId: 'adm_super', permissions: [] } as never;
	const keys = (made: ReturnType<typeof setup>) => made.posted.map((p) => p.source.type);

	it('takes back a written-off piece’s input tax at Issue, and gives it back on Cancel or a debit note', async () => {
		const made = setup();
		const { draft } = await checkedDraft(made, 'write_off');
		const issued = await made.service.issue(draft.id, 0, 'adm_1', NOW);
		expect(keys(made)).toEqual(['creditNote', 'creditNoteInputTax']);
		expect(made.posted[1]?.lines.map((l) => l.ledger.role)).toEqual(['stock_loss', 'input_cgst', 'input_sgst']);
		expect(made.posted[1]).toMatchObject({ lines: [{ debitPaise: 15_600 }, { creditPaise: 7_800 }, {}] });
		await made.service.cancel(issued.id, { reason: 'Made against the wrong invoice' }, superAdmin, NOW);
		expect(keys(made).slice(2)).toEqual(['creditNoteCancel', 'creditNoteInputTaxCancel']);
		expect(made.posted[3]).toMatchObject({ lines: [{ creditPaise: 15_600 }, { debitPaise: 7_800 }, {}] });
		const undone = setup();
		const other = await checkedDraft(undone, 'write_off');
		await undone.service.issue(other.draft.id, 0, null, NOW);
		await undone.service.debitNote(other.draft.id, { reason: 'November already filed' }, null, NOW);
		expect(keys(undone)).toEqual(['creditNote', 'creditNoteInputTax', 'debitNote', 'debitNoteInputTax']);
		const restocked = setup();
		const back = await checkedDraft(restocked);
		await restocked.service.issue(back.draft.id, 0, null, NOW);
		expect(keys(restocked)).toEqual(['creditNote']);
	});

	it('puts a business buyer’s credit note, refund, debit note and cancel on its account', async () => {
		const made = setup({ business: true });
		const { draft } = await checkedDraft(made);
		const issued = await made.service.issue(draft.id, 0, 'adm_1', NOW);
		await made.service.refund(
			issued.id,
			{ how: 'by_hand', method: 'upi', ledgerId: 'led_cash', reference: 'UTR123456' },
			null,
			NOW,
		);
		expect(made.entries).toEqual([
			expect.objectContaining({
				kind: 'creditNote',
				amountINR: -4_680,
				documentNumber: issued.number,
				by: 'adm_1',
			}),
			expect.objectContaining({ kind: 'refund', amountINR: 4_680, by: 'system' }),
		]);
		const other = await checkedDraft(made);
		await made.service.issue(other.draft.id, 0, null, NOW);
		await made.service.debitNote(other.draft.id, { reason: 'November already filed' }, null, NOW);
		const third = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 50 }], reason: 'x', refundTo: 'customer_account' },
			null,
			NOW,
		);
		await made.service.issue(third.id, 0, null, NOW);
		await made.service.cancel(third.id, { reason: 'Not agreed after all' }, superAdmin, NOW);
		expect(made.entries.slice(2).map((e) => [e.kind, e.amountINR])).toEqual([
			['creditNote', -4_680],
			['debitNote', 4_680],
			['creditNote', -50],
			['reversal', 50],
		]);
		const shopper = setup();
		await shopper.service.issue((await checkedDraft(shopper)).draft.id, 0, null, NOW);
		expect(shopper.entries).toEqual([]);
	});
});

describe('the edit log, prints and the order’s documents (Q11, B1, B3)', () => {
	it('lists a return of cloth at its part of the invoice line, to the paisa', async () => {
		// 2.3 m at ₹175.55 a metre: ₹403.77, where ₹17.56 a tenth of a metre makes ₹403.88.
		const cloth = {
			lineId: 'a',
			sku: 'COT-9',
			title: 'Cotton lining',
			hsn: '5208',
			quantity: 23,
			unit: 'MTR',
			unitPriceINR: 17.56,
			ratePercent: 5,
			taxableINR: 384.54,
			cgstINR: 9.61,
			sgstINR: 9.62,
			totalINR: 403.77,
		};
		const { service } = setup({
			counter: true,
			shipments: [],
			invoices: [invoice({ lines: [cloth] }), invoice({ id: 'ti_2', lines: [cloth] })],
		});
		await service.start('ord_1', startWrite([{ lineId: 'a', quantity: 23 }]), null, NOW);
		const view = await service.view('ord_1', '2026-11-25');
		expect(view.documents.find((row) => row.kind === 'return')?.amountINR).toBe(403.77);
		expect(view.returnable[0]).toMatchObject({ bought: 23, invoiced: { quantity: 23, totalINR: 403.77 } });
	});

	const superAdmin = { userId: 'adm_super', permissions: [] } as never;

	it('logs each changed quantity and the reason, the system’s posting, refused cancels and prints', async () => {
		const made = setup({ business: true });
		const asked = await made.service.start(
			'ord_1',
			startWrite([
				{ lineId: 'a', quantity: 2 },
				{ lineId: 'b', quantity: 1 },
			]),
			'adm_1',
			NOW,
		);
		await made.service.step(asked.id, { to: 'received' }, 'adm_1', NOW);
		await made.service.check(
			asked.id,
			{
				lines: [
					{ lineId: 'a', outcome: 'restock', note: '' },
					{ lineId: 'b', outcome: 'restock', note: '' },
				],
			},
			'adm_1',
			NOW,
		);
		const draft = await made.service.fromReturn(asked.id, 'adm_1', NOW);
		await made.service.saveDraft(
			draft.id,
			{ version: 0, lines: [{ lineId: 'a', quantity: 1 }], reason: 'Torn pallu' },
			'adm_1',
		);
		await made.service.saveDraft(draft.id, { version: 1, lines: [] }, 'adm_1');
		expect(made.logged.filter((r) => r.action === 'creditNote.save').map((r) => r.diffs)).toEqual([
			[
				{ field: 'quantity:Banarasi', before: 2, after: 1 },
				{ field: 'reason', before: 'Damaged on arrival', after: 'Torn pallu' },
			],
			[],
		]);
		await made.service.saveDraft(draft.id, { version: 2, lines: [{ lineId: 'a', quantity: 0 }] }, 'adm_1');
		expect(made.logged.at(-1)?.diffs).toEqual([{ field: 'quantity:Banarasi', before: 1, after: 0 }]);
		const price = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 100 }], reason: 'x', refundTo: 'customer_account' },
			null,
			NOW,
		);
		await made.service.issue(price.id, 0, 'adm_1', NOW);
		expect(made.logged.find((r) => r.action === 'creditNote.posted')?.metadata).toMatchObject({
			stock: [],
			outputTaxINR: 4.76,
			refund: 'kept',
			totalINR: 100,
		});
		await expect(made.service.cancel(price.id, { reason: 'Wrong one' }, undefined, NOW)).rejects.toBeInstanceOf(
			ForbiddenException,
		);
		const filed = setup({
			filings: [{ gstRegistrationId: 'reg_wb', month: '2026-11', months: [], returnType: 'GSTR-3B' }],
		});
		const other = await checkedDraft(filed);
		await filed.service.issue(other.draft.id, 0, null, NOW);
		await expect(filed.service.cancel(other.draft.id, { reason: 'Wrong one' }, superAdmin, NOW)).rejects.toThrow(
			'credit_note_cancel_refused',
		);
		expect(made.logged.find((r) => r.action === 'creditNote.cancel_refused')?.metadata).toEqual({
			why: ['superAdmin'],
		});
		expect(filed.logged.find((r) => r.action === 'creditNote.cancel_refused')?.metadata).toEqual({
			why: ['monthFiled'],
		});
		await made.service.printed('orderReturn', asked.id, null);
		expect(made.logged.at(-1)).toMatchObject({ action: 'orderReturn.print', entityType: 'orderReturn' });
		expect((await made.service.returnNote(asked.id)).invoice.number).toBe('TI/26-27/000145');
	});

	it('lists every document of the order, with a debit note pointing at its credit note', async () => {
		const made = setup({
			payments: [
				{ id: 'pay_1', receiptNumber: 'RC/26-27/000011', receivedOn: '2026-11-17', amountINR: 14_040 },
				{ id: 'pay_2', receiptNumber: null, receivedOn: null, amountINR: 5 },
			],
			invoices: [invoice(), invoice({ id: 'ti_x', number: 'TI/26-27/000146', status: 'cancelled' })],
			refunds: [
				{ id: 'rf_1', number: 'RF/26-27/000001', date: '2026-11-20', amountINR: 2_600, status: 'refunded' },
				{ id: 'rf_2', number: 'RF/26-27/000002', date: '2026-11-21', amountINR: 1_000, status: 'failed' },
			],
		});
		const { draft } = await checkedDraft(made);
		await made.service.issue(draft.id, 0, null, NOW);
		const debit = await made.service.debitNote(draft.id, { reason: 'November already filed' }, null, NOW);
		await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 100 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		const view = await made.service.view('ord_1', '2026-11-25');
		expect(view.documents.map((d) => [d.kind, d.number, d.amountINR, d.status])).toEqual([
			['taxInvoice', 'TI/26-27/000145', 14_040, null],
			['taxInvoice', 'TI/26-27/000146', 14_040, 'cancelled'],
			['receipt', 'RC/26-27/000011', 14_040, null],
			['packingSlip', 'P1', null, null],
			['packingSlip', 'P2', null, null],
			['return', 'ST-2611-482190/R1', 4_680, 'checked'],
			['creditNote', 'CN/26-27/000001', 4_680, null],
			['creditNote', null, 100, 'draft'],
			['debitNote', debit.number, 4_680, null],
			['refundVoucher', 'RF/26-27/000001', 2_600, null],
			['refundVoucher', 'RF/26-27/000002', 1_000, 'failed'],
		]);
		expect(view.documents.find((d) => d.kind === 'debitNote')?.creditNoteId).toBe(draft.id);
		expect(made.logged.find((r) => r.action === 'debitNote.issue')).toMatchObject({ entityType: 'creditNote' });
	});

	it('lists each parcel’s delivery challan, the supplementary invoice and the stock-out notes (picture 17)', async () => {
		const challan = (id: string, number: string, totalINR: number) => ({
			id,
			number,
			date: '2026-12-22',
			totalINR,
		});
		const made = setup({
			shipments: [
				{
					id: 'shp_1',
					number: 'P1',
					lineIds: ['a'],
					deliveredOn: null,
					challans: [challan('dc_1', 'DC/1', 2_500)],
				},
				{
					id: 'shp_2',
					number: 'P2',
					lineIds: ['b'],
					deliveredOn: null,
					challans: [challan('dc_2', 'DC/2', 2_100)],
				},
			],
			stockOutNotes: [
				{ id: 'sn_1', number: 'SN/26-27/000004', status: 'invoiced', createdAt: '2026-12-21T19:00:00.000Z' },
				{ id: 'sn_0', number: 'SN/26-27/000003', status: 'cancelled', createdAt: '2026-12-21T05:00:00.000Z' },
			],
		});
		made.debits.push({
			id: 'dn_9',
			kind: 'extra_charge',
			number: 'DN/26-27/000001',
			date: '2026-12-23',
			totalINR: 80,
			creditNoteId: null,
		} as never);
		const view = await made.service.view('ord_1', '2026-12-23');
		expect(view.documents.map((d) => [d.kind, d.id, d.number, d.date, d.amountINR])).toEqual([
			['taxInvoice', 'ti_1', 'TI/26-27/000145', '2026-11-18', 14_040],
			['deliveryChallan', 'dc_1', 'DC/1', '2026-12-22', 2_500],
			['deliveryChallan', 'dc_2', 'DC/2', '2026-12-22', 2_100],
			['supplementaryInvoice', 'dn_9', 'DN/26-27/000001', '2026-12-23', 80],
			// The note's day in India; a cancelled note isn't listed, and packing slips give way to the notes.
			['stockOutNote', 'sn_1', 'SN/26-27/000004', '2026-12-22', null],
		]);
	});
});

describe('Refund now with one instruction per payment (brief "Refunds, fees and draft entries" §1)', () => {
	const pay = (id: string, method: string, amountINR: number, patch: Record<string, unknown> = {}) => ({
		id,
		method,
		gateway: null,
		state: 'received',
		currency: 'INR',
		amount: amountINR,
		amountINR,
		reference: null,
		receiptNumber: `RC/${id}`,
		...patch,
	});
	const online = (id = 'pm_on', amountINR = 3_000, reference = 'CCA-1') =>
		pay(id, 'gateway', amountINR, { gateway: { id: 'ccavenue', reference } });
	const issued = async (made: ReturnType<typeof setup>) => {
		const { asked, draft } = await checkedDraft(made);
		return { asked, note: await made.service.issue(draft.id, 0, null, NOW) };
	};
	/** The test chart with a bank account, for UPI sent back from our bank. */
	const withBank = (made: ReturnType<typeof setup>) => {
		const ledger = (made.service as unknown as { ledger: { chart: () => Promise<unknown> } }).ledger;
		Object.assign(ledger, {
			chart: async () => ({
				ledgers: [
					{ id: 'led_cash', groupId: 'g_cash' },
					{ id: 'led_bank', groupId: 'g_bank' },
					{ id: 'led_rent', groupId: 'g_exp' },
				],
				groups: [
					{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
					{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
					{ id: 'g_exp', systemKey: 'indirect_expenses', parentId: null },
				],
			}),
		});
		return made;
	};
	const each = (payments: unknown[]) => ({ how: 'each', payments }) as never;
	const keys = (made: ReturnType<typeof setup>) =>
		made.posted.map((p) => (p as unknown as { idempotencyKey: string }).idempotencyKey);
	const credit = (made: ReturnType<typeof setup>, i: number) => made.posted.at(i)?.lines.at(-1)?.ledger;

	it('keeps Start a return’s pick for each payment, and its credit note starts from it', async () => {
		const made = setup();
		const plan = [{ paymentId: 'pm_on', how: 'cash' as const }];
		const asked = await made.service.start(
			'ord_1',
			{ ...startWrite([{ lineId: 'a', quantity: 1 }]), refundWays: plan },
			'adm_1',
			NOW,
		);
		expect(asked.refundWays).toEqual(plan);
		await made.service.step(asked.id, { to: 'received' }, 'adm_1', NOW);
		await made.service.check(asked.id, { lines: [{ lineId: 'a', outcome: 'restock', note: '' }] }, 'adm_1', NOW);
		expect((await made.service.fromReturn(asked.id, 'adm_1', NOW)).refundWays).toEqual(plan);
	});

	it('lists each payment the rest goes back to, with what it paid and its share', async () => {
		const card = pay('pm_card', 'card', 2_000, { reference: '004512', instrumentName: 'Pine Labs › Plutus 2' });
		const made = setup({
			payments: [
				online(),
				pay('pm_upi', 'upi', 1_000, { reference: 'UTR-IN-1' }),
				card,
				pay('pm_cash', 'cash', 1_000),
			],
		});
		const { note } = await issued(made);
		expect((await made.service.refundSplit(note.id, NOW)).rest).toEqual([
			{
				paymentId: 'pm_on',
				method: 'gateway',
				gateway: 'ccavenue',
				reference: 'CCA-1',
				instrumentName: null,
				paidINR: 3_000,
				backINR: 2_005.71,
			},
			{
				paymentId: 'pm_upi',
				method: 'upi',
				gateway: null,
				reference: 'UTR-IN-1',
				instrumentName: null,
				paidINR: 1_000,
				backINR: 668.57,
			},
			{
				paymentId: 'pm_card',
				method: 'card',
				gateway: null,
				reference: '004512',
				instrumentName: 'Pine Labs › Plutus 2',
				paidINR: 2_000,
				backINR: 1_337.14,
			},
			{
				paymentId: 'pm_cash',
				method: 'cash',
				gateway: null,
				reference: 'RC/pm_cash',
				instrumentName: null,
				paidINR: 1_000,
				backINR: 668.58,
			},
		]);
	});

	it('gives each share back its own way, one voucher each, and the return reads Refunded', async () => {
		const refundCalls: { refundReference: string; amountMinor: number }[] = [];
		const made = withBank(
			setup({
				payments: [
					online(),
					pay('pm_upi', 'upi', 1_000),
					pay('pm_card', 'card', 1_000, { ledgerId: 'led_counter' }),
					pay('pm_card2', 'card', 1_000, { methodId: 'pm_pine', instrumentId: 'pm_plutus2' }),
					pay('pm_cash', 'cash', 1_000),
				],
				refundCalls,
			}),
		);
		const landings: unknown[][] = [];
		Object.assign(made.service, {
			paymentMethods: { landingFor: async (...args: unknown[]) => (landings.push(args), { id: 'led_plutus2' }) },
		});
		const { asked, note } = await issued(made);
		const refunded = await made.service.refund(
			note.id,
			each([
				{ paymentId: 'pm_on', way: { how: 'gateway' } },
				{ paymentId: 'pm_upi', way: { how: 'upi', ledgerId: 'led_bank', reference: 'UTR412345678901' } },
				{ paymentId: 'pm_card', way: { how: 'card_machine', reference: 'RFD7781' } },
				{ paymentId: 'pm_card2', way: { how: 'card_machine', reference: 'RFD004512' } },
				{ paymentId: 'pm_cash', way: { how: 'cash', ledgerId: 'led_cash', reference: 'Till 2 slip' } },
			]),
			'adm_1',
			NOW,
		);
		const cn = `CN${note.id.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 30);
		expect(refundCalls).toEqual([expect.objectContaining({ refundReference: cn, amountMinor: 200_571 })]);
		expect(refunded.refund).toMatchObject({
			status: 'paid',
			method: 'gateway',
			reference: cn,
			currency: 'INR',
			amount: 2_005.71,
		});
		expect(refunded.refund?.parts?.map((p) => [p.paymentId, p.how, p.amountINR, p.reference, p.ledgerId])).toEqual([
			['pm_on', 'gateway', 2_005.71, cn, null],
			['pm_upi', 'upi', 668.57, 'UTR412345678901', 'led_bank'],
			['pm_card', 'card_machine', 668.57, 'RFD7781', 'led_counter'],
			['pm_card2', 'card_machine', 668.57, 'RFD004512', 'led_plutus2'],
			['pm_cash', 'cash', 668.58, 'Till 2 slip', 'led_cash'],
		]);
		expect(landings).toEqual([['pm_pine', 'pm_plutus2', 'adm_1']]);
		expect(keys(made).slice(-5)).toEqual([
			`creditNoteRefund:${note.id}`,
			`creditNoteRefund:${note.id}:pm_upi`,
			`creditNoteRefund:${note.id}:pm_card`,
			`creditNoteRefund:${note.id}:pm_card2`,
			`creditNoteRefund:${note.id}:pm_cash`,
		]);
		expect(credit(made, -5)).toEqual({ role: 'gateway_clearing' });
		expect(credit(made, -1)).toEqual({ id: 'led_cash' });
		expect(made.returns.find((r) => r.id === asked.id)?.status).toBe('refunded');
		expect(made.logged.find((r) => r.action === 'creditNote.refund')?.metadata).toEqual({
			how: 'each',
			reference: cn,
		});
	});

	it('asks each payment for no more than earlier refunds left on it, the others giving the rest (R1-14)', async () => {
		const refundCalls: { amountMinor: number }[] = [];
		const made = setup({
			payments: [
				{ ...online(), refundClaimedINR: 2_000 },
				pay('pm_upi', 'upi', 5_000),
				{ ...pay('pm_gone', 'cash', 900), refundClaimedINR: 900 },
			],
			refundCalls,
		});
		const { note } = await issued(made);
		const split = await made.service.refundSplit(note.id, NOW);
		// ₹4,680 as they paid is ₹1,577.53, ₹2,629.21 and ₹473.26: the card has ₹1,000 left, the cash nothing.
		expect(split.rest?.map((row) => [row.paymentId, row.backINR])).toEqual([
			['pm_on', 1_000],
			['pm_upi', 3_680],
		]);
		expect(split.paidFrom.map((row) => row.method)).toEqual(['gateway', 'upi']);
		const refunded = await withBank(made).service.refund(
			note.id,
			each([
				{ paymentId: 'pm_on', way: { how: 'gateway' } },
				{ paymentId: 'pm_upi', way: { how: 'upi', ledgerId: 'led_bank', reference: 'UTR412345678901' } },
			]),
			'adm_1',
			NOW,
		);
		expect(refundCalls).toEqual([expect.objectContaining({ amountMinor: 100_000 })]);
		expect(refunded.refund?.claims).toEqual([
			expect.objectContaining({ paymentId: 'pm_on', paise: 100_000 }),
			expect.objectContaining({ paymentId: 'pm_upi', paise: 368_000 }),
		]);
	});

	it('goes on with the amounts it started with, whatever was refunded meanwhile (R1-14)', async () => {
		const refundCalls: { amountMinor: number; refundReference: string }[] = [];
		const options: Options = {
			payments: [{ ...online(), refundClaimedINR: 2_000 }, pay('pm_cash', 'cash', 5_000)],
			gateway: { outcome: 'throw' },
			refundCalls,
		};
		const made = setup(options);
		const { note } = await issued(made);
		const ways = each([
			{ paymentId: 'pm_on', way: { how: 'gateway' } },
			{ paymentId: 'pm_cash', way: { how: 'cash', ledgerId: 'led_cash', reference: 'Till 2 slip' } },
		]);
		await expect(made.service.refund(note.id, ways, 'adm_1', NOW)).rejects.toThrow('timeout');
		expect(made.notes.find((x) => x.id === note.id)?.refund?.sending?.shares).toEqual([
			{ paymentId: 'pm_on', paise: 100_000 },
			{ paymentId: 'pm_cash', paise: 368_000 },
		]);
		// Another refund gives its ₹2,000 back to the card meanwhile; only this one's own ₹1,000 stays claimed.
		// A payment taken since has no share in it.
		const since = pay('pm_late', 'upi', 500);
		options.payments = [{ ...online(), refundClaimedINR: 1_000 }, pay('pm_cash', 'cash', 5_000), since];
		options.gateway = { outcome: 'accepted' };
		expect((await made.service.refundSplit(note.id, NOW)).rest?.map((row) => row.backINR)).toEqual([1_000, 3_680]);
		const done = await made.service.refund(note.id, ways, 'adm_1', NOW);
		expect(done.refund?.parts?.map((part) => part.amountINR)).toEqual([1_000, 3_680]);
		expect(refundCalls.map((call) => call.amountMinor)).toEqual([100_000, 100_000]);
		expect(new Set(refundCalls.map((call) => call.refundReference)).size).toBe(1);
	});

	it('takes each gateway’s refund out of that gateway’s own clearing, one way or one per payment (A-10)', async () => {
		const gatewayMoney = vi.fn(async (gateway: string) => ({ id: `led_${gateway}` }));
		const one = setup({ payments: [online('pm_on', 4_680)] });
		Object.assign(one.service, { books: { gatewayMoney } });
		await one.service.refund((await issued(one)).note.id, { how: 'gateway' }, 'adm_1', NOW);
		expect(credit(one, -1)).toEqual({ id: 'led_ccavenue' });

		const two = setup({ payments: [online('pm_a', 3_000, 'CCA-A'), online('pm_b', 3_000, 'CCA-B')] });
		Object.assign(two.service, { books: { gatewayMoney } });
		await two.service.refund(
			(await issued(two)).note.id,
			each([
				{ paymentId: 'pm_a', way: { how: 'gateway' } },
				{ paymentId: 'pm_b', way: { how: 'gateway' } },
			]),
			'adm_1',
			NOW,
		);
		expect([credit(two, -2), credit(two, -1)]).toEqual([{ id: 'led_ccavenue' }, { id: 'led_ccavenue' }]);
		expect(gatewayMoney).toHaveBeenLastCalledWith('ccavenue', 'adm_1');
	});

	it('asks no gateway while where its money waits can’t be read (A-10)', async () => {
		const refundCalls: unknown[] = [];
		const made = setup({ payments: [online('pm_on', 4_680)], refundCalls });
		const gatewayMoney = async () => Promise.reject(new Error('db_down'));
		Object.assign(made.service, { books: { gatewayMoney } });
		const { note } = await issued(made);
		const ways = each([{ paymentId: 'pm_on', way: { how: 'gateway' } }]);
		await expect(made.service.refund(note.id, { how: 'gateway' }, 'adm_1', NOW)).rejects.toThrow('db_down');
		await expect(made.service.refund(note.id, ways, 'adm_1', NOW)).rejects.toThrow('db_down');
		expect(refundCalls).toEqual([]);
		expect(made.notes.find((x) => x.id === note.id)?.refund).not.toHaveProperty('sending');
	});

	it('names each later gateway share’s own reference, and a card machine with no clearing uses the shared one', async () => {
		const refundCalls: { refundReference: string }[] = [];
		const made = setup({
			payments: [
				pay('pm_cash', 'cash', 1_000),
				online('pm_a', 1_000, 'CCA-A'),
				online('pm_b', 1_000, 'CCA-B'),
				pay('pm_card', 'card', 1_680),
			],
			refundCalls,
		});
		const price = await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 4_680 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		const note = await made.service.issue(price.id, 0, null, NOW);
		const refunded = await made.service.refund(
			note.id,
			each([
				{ paymentId: 'pm_cash', way: { how: 'cash', ledgerId: 'led_cash', reference: 'Till 1' } },
				{ paymentId: 'pm_a', way: { how: 'gateway' } },
				{ paymentId: 'pm_b', way: { how: 'gateway' } },
				{ paymentId: 'pm_card', way: { how: 'card_machine', reference: 'RFD1' } },
			]),
			null,
			NOW,
		);
		expect(refundCalls.map((c) => c.refundReference)).toEqual([
			`CN2${note.id.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 30),
			`CN3${note.id.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 30),
		]);
		expect(refunded.refund).toMatchObject({ method: 'cash', reference: 'Till 1', currency: 'INR', amount: 1_000 });
		expect(credit(made, -1)).toEqual({ role: 'upi_card_clearing' });
	});

	it('pays the wallet’s own share with its mark-up, and a rupee share to the wallet the buyer asked for', async () => {
		const paypal = pay('pm_usd', 'gateway', 2_340, {
			gateway: { id: 'paypal', reference: 'CAP-9' },
			currency: 'USD',
			amount: 50,
		});
		const made = withBank(
			setup({
				payments: [paypal, pay('pm_upi', 'upi', 2_340)],
				customerId: 'cus_1',
				wallet: true,
				markupPercent: 6,
			}),
		);
		const { note } = await issued(made);
		const refunded = await made.service.refund(
			note.id,
			each([{ paymentId: 'pm_upi', way: { how: 'upi', ledgerId: 'led_bank', reference: 'UTR000777' } }]),
			'adm_1',
			NOW,
		);
		expect(refunded.refund).toMatchObject({
			method: 'upi',
			markupINR: 140.4,
			wallet: { amountINR: 2_340, paymentId: 'pm_usd', reference: expect.stringMatching(/^WCN/) },
			buyerAsked: null,
		});
		expect(made.posted.at(-1)?.lines.map((l) => l.ledger)).toEqual([
			{ role: 'debtors_control' },
			{ id: 'led_markup' },
			{ id: 'led_wallet' },
		]);
		expect(made.walletMoves).toEqual([
			expect.objectContaining({ amountINR: 2_480.4, note: 'PayPal mark-up refunded: ₹140.4' }),
		]);

		const asked = setup({
			payments: [pay('pm_wal', 'wallet', 2_340), pay('pm_card', 'card', 2_340)],
			customerId: 'cus_1',
			wallet: true,
		});
		const second = await issued(asked);
		const atRequest = await asked.service.refund(
			second.note.id,
			each([
				{
					paymentId: 'pm_card',
					way: { how: 'wallet', buyerAsked: { how: 'phone', words: 'Keep it in my wallet' } },
				},
			]),
			'adm_1',
			NOW,
		);
		expect(atRequest.refund).toMatchObject({
			method: 'wallet',
			buyerAsked: { how: 'phone', words: 'Keep it in my wallet' },
		});
		expect(atRequest.refund?.parts?.[0]).toMatchObject({
			how: 'wallet',
			reference: expect.stringMatching(/^WCN1/),
		});
		expect(asked.walletMoves).toEqual([expect.not.objectContaining({ note: expect.anything() })]);
		expect(asked.walletMoves).toEqual([expect.objectContaining({ amountINR: 4_680 })]);
		expect(asked.logged.find((r) => r.action === 'creditNote.buyer_asked')?.metadata).toEqual({
			how: 'phone',
			words: 'Keep it in my wallet',
		});
		// No wallet share of its own: only the rupee share the buyer asked for reaches the wallet.
		const rupeesOnly = setup({ payments: [pay('pm_card', 'card', 4_680)], customerId: 'cus_1', wallet: true });
		const third = await issued(rupeesOnly);
		const onlyAsked = await rupeesOnly.service.refund(
			third.note.id,
			each([{ paymentId: 'pm_card', way: { how: 'wallet', buyerAsked: { how: 'in_store', words: 'Wallet' } } }]),
			null,
			NOW,
		);
		expect(onlyAsked.refund?.wallet).toBeNull();
		expect(rupeesOnly.walletMoves).toEqual([expect.objectContaining({ amountINR: 4_680 })]);
	});

	it('brings the gift card share back as new lots, keeps a set-off payment’s share, and skips a share of nothing', async () => {
		const payments = [
			pay('pm_tiny', 'upi', 0.01),
			pay('pm_gc', 'giftCard', 2_000),
			pay('pm_so', 'setOff', 1_000),
			online('pm_on', 20_000),
		];
		const made = setup({ payments });
		const saved: unknown[] = [];
		Object.assign(made.service, {
			giftCards: {
				refundPreview: () => [],
				refundToCards: async (payment: unknown, amountINR: number) => ({
					lots: [
						{
							cardId: 'gc_1',
							last4: '7Q4R',
							paidINR: 2_000,
							backINR: amountINR,
							until: '2027-03-08',
							why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
						},
					],
					payment,
				}),
			},
			payments: {
				listByOrder: async () => payments,
				save: async (p: unknown) => (saved.push(p), p),
				claimRefund: async () => true,
				releaseRefund: async () => undefined,
			},
		});
		const { asked, note } = await issued(made);
		made.returns.splice(
			made.returns.findIndex((r) => r.id === asked.id),
			1,
		);
		const refunded = await made.service.refund(
			note.id,
			each([{ paymentId: 'pm_on', way: { how: 'gateway' } }]),
			null,
			NOW,
		);
		expect(refunded.refund?.parts?.map((p) => p.paymentId)).toEqual(['pm_on']);
		expect(refunded.refund).toMatchObject({ setOffINR: 203.48, giftCard: { amountINR: 406.96 }, amount: 4_069.56 });
		expect(saved).toHaveLength(1);
	});

	it('refuses before any gateway is asked: a way missing, not the payment’s kind, a wrong ledger, the wallet unasked', async () => {
		for (const [payments, ways, code] of [
			[[online()], [], 'refund_payment_way_missing'],
			[
				[pay('pm_upi', 'upi', 1_000)],
				[{ paymentId: 'pm_upi', way: { how: 'gateway' } }],
				'refund_payment_not_by_gateway',
			],
			[
				[pay('pm_upi', 'upi', 1_000)],
				[{ paymentId: 'pm_upi', way: { how: 'upi', ledgerId: 'led_cash', reference: 'UTR1' } }],
				'refund_upi_needs_bank',
			],
			[
				[online()],
				[{ paymentId: 'pm_on', way: { how: 'bank_transfer', ledgerId: 'led_x', reference: 'NEFT1' } }],
				'refund_needs_cash_or_bank',
			],
			[
				[online()],
				[{ paymentId: 'pm_on', way: { how: 'wallet', buyerAsked: null } }],
				'refund_wallet_needs_buyer_request',
			],
			[
				[online()],
				[{ paymentId: 'pm_on', way: { how: 'wallet', buyerAsked: { how: 'email', words: 'Wallet' } } }],
				'refund_wallet_needs_customer',
			],
		] as const) {
			const refundCalls: unknown[] = [];
			const made = withBank(setup({ payments: payments as never, refundCalls }));
			const { note } = await issued(made);
			await expect(
				made.service.refund(
					note.id,
					ways.length
						? each(ways as never)
						: ({ how: 'each', payments: [{ paymentId: 'pm_x', way: { how: 'gateway' } }] } as never),
					null,
					NOW,
				),
			).rejects.toThrow(code);
			expect(refundCalls).toEqual([]);
		}
		const noWallet = setup({ payments: [online()], customerId: 'cus_1' });
		await expect(
			noWallet.service.refund(
				(await issued(noWallet)).note.id,
				each([{ paymentId: 'pm_on', way: { how: 'wallet', buyerAsked: { how: 'email', words: 'Wallet' } } }]),
				null,
				NOW,
			),
		).rejects.toThrow('refund_wallet_needs_customer');
	});

	it('says when the gateway is away or refuses, and never gives a payment more than is left on it', async () => {
		const gatewayWay = each([{ paymentId: 'pm_on', way: { how: 'gateway' } }]);
		const off = setup({ payments: [online('pm_on', 4_680)], gateway: null });
		await expect(off.service.refund((await issued(off)).note.id, gatewayWay, null, NOW)).rejects.toThrow(
			'credit_note_refund_gateway_unavailable',
		);
		for (const [refusalCode, message] of [
			['E31', 'credit_note_refund_refused:E31'],
			[null, 'credit_note_refund_refused:gateway'],
		] as const) {
			const refused = setup({ payments: [online('pm_on', 4_680)], gateway: { outcome: 'refused', refusalCode } });
			await expect(
				refused.service.refund((await issued(refused)).note.id, gatewayWay, null, NOW),
			).rejects.toThrow(message);
		}
		// An earlier share paid in cash took nothing from the gateway; one refunded through it leaves nothing for another.
		const made = setup({ payments: [online('pm_on', 4_680)] });
		await made.service.priceAdjustment(
			'ord_1',
			{ lines: [{ lineId: 'b', lowerByINR: 10 }], reason: 'x', refundTo: 'original_payment' },
			null,
			NOW,
		);
		const first = await issued(made);
		await made.service.refund(
			first.note.id,
			each([{ paymentId: 'pm_on', way: { how: 'cash', ledgerId: 'led_cash', reference: 'Till 3' } }]),
			null,
			NOW,
		);
		const second = await issued(made);
		await made.service.refund(second.note.id, gatewayWay, null, NOW);
		const third = setup({ payments: [online('pm_on', 4_680)] });
		const one = await issued(third);
		await third.service.refund(one.note.id, gatewayWay, null, NOW);
		const two = await issued(third);
		await expect(third.service.refund(two.note.id, gatewayWay, null, NOW)).rejects.toThrow(
			'credit_note_refund_more_than_payment',
		);
	});

	it('records a refund the gateway already held, and stops where its list does not say it was made', async () => {
		const gatewayWay = each([{ paymentId: 'pm_on', way: { how: 'gateway' } }]);
		for (const [listed, answer] of [
			['completed', null],
			['failed', 'credit_note_refund_refused:gateway'],
			['none', 'credit_note_refund_refused:gateway'],
			['review', 'credit_note_refund_gateway_unanswered'],
			['throw', 'credit_note_refund_gateway_unanswered'],
		] as const) {
			const made = setup({ payments: [online('pm_on', 4_680)], gateway: { outcome: 'duplicate' }, listed });
			const { note } = await issued(made);
			const refund = made.service.refund(note.id, gatewayWay, null, NOW);
			if (!answer) expect((await refund).refund).toMatchObject({ status: 'paid', parts: [{ how: 'gateway' }] });
			else await expect(refund).rejects.toThrow(answer);
		}
	});

	it('sends a note with nothing but the wallet’s share to the wallet', async () => {
		const paypal = pay('pm_usd', 'gateway', 4_680, {
			gateway: { id: 'paypal', reference: 'CAP-9' },
			currency: 'USD',
			amount: 100,
		});
		const made = setup({ payments: [paypal], customerId: 'cus_1', wallet: true });
		const { note } = await issued(made);
		const refunded = await made.service.refund(
			note.id,
			each([{ paymentId: 'pm_usd', way: { how: 'gateway' } }]),
			null,
			NOW,
		);
		expect(refunded.refund?.method).toBe('wallet');
		expect(refunded.refund?.parts).toBeUndefined();
	});
});

describe('Refund now while the gateway has not answered an earlier one (RR-03)', () => {
	const online = {
		id: 'pm_on',
		method: 'gateway',
		gateway: { id: 'ccavenue', reference: 'CCA-1' },
		state: 'received',
		currency: 'INR',
		amount: 4_680,
		amountINR: 4_680,
		receiptNumber: 'RC/1',
	};
	const byHand = { how: 'by_hand', method: 'bank_transfer', ledgerId: 'led_cash', reference: 'NEFT0003' } as const;
	/** An issued note whose first Refund now got no answer: it reads "being sent", its payment claimed. */
	const unanswered = async (listed?: Options['listed']) => {
		const options: Options = { payments: [online], gateway: { outcome: 'throw' }, listed };
		const made = setup(options);
		const { draft } = await checkedDraft(made);
		const note = await made.service.issue(draft.id, 0, null, NOW);
		await expect(made.service.refund(note.id, { how: 'gateway' }, 'adm_1', NOW)).rejects.toThrow('timeout');
		expect(made.notes[0]?.refund?.sending).toMatchObject({
			by: 'adm_1',
			claims: [{ paymentId: 'pm_on', paise: 468_000 }],
		});
		options.gateway = { outcome: 'accepted' };
		return { made, options, id: note.id };
	};

	it('goes on with the same request: the same reference, claimed once', async () => {
		const { made, id } = await unanswered();
		const done = await made.service.refund(id, { how: 'gateway' }, 'adm_1', NOW);
		expect(done.refund).toMatchObject({ status: 'paid', method: 'gateway' });
		expect(new Set(made.asked.map((row) => row.refundReference)).size).toBe(1);
		expect(made.released).toEqual([]);
	});

	it('takes another way only when the gateway’s list says no refund was made, and gives the claim back first', async () => {
		for (const listed of ['none', 'failed'] as const) {
			const { made, id } = await unanswered(listed);
			const done = await made.service.refund(id, byHand, 'adm_1', NOW);
			expect(done.refund).toMatchObject({ status: 'paid', method: 'bank_transfer', reference: 'NEFT0003' });
			expect(done.refund?.sending ?? null).toBeNull();
			expect(made.released).toEqual([['pm_on', 468_000]]);
		}
	});

	it('refuses another way while the gateway cannot say, is still deciding, or made the refund', async () => {
		for (const [listed, code] of [
			['throw', 'credit_note_refund_gateway_unanswered'],
			['review', 'credit_note_refund_gateway_unanswered'],
			['completed', 'credit_note_refund_gateway_refunded'],
		] as const) {
			const { made, id } = await unanswered(listed);
			await expect(made.service.refund(id, byHand, 'adm_1', NOW)).rejects.toThrow(code);
			expect(made.notes[0]?.refund?.sending).toBeTruthy();
			expect(made.released).toEqual([]);
		}
		// The payment is gone, or names no gateway to ask: that is no answer either.
		for (const payments of [[], [{ ...online, gateway: null }], [{ ...online, gateway: { id: 'ccavenue' } }]]) {
			const { made, options, id } = await unanswered('none');
			options.payments = payments;
			await expect(made.service.refund(id, byHand, 'adm_1', NOW)).rejects.toThrow(
				'credit_note_refund_gateway_unanswered',
			);
		}
	});

	it('lets a new request keep the refunded part on its gateway, payment by payment', async () => {
		const stay = { how: 'each', payments: [{ paymentId: 'pm_on', way: { how: 'gateway' } }] } as never;
		const { made, options, id } = await unanswered('completed');
		options.gateway = { outcome: 'duplicate' };
		expect((await made.service.refund(id, stay, 'adm_1', NOW)).refund?.status).toBe('paid');
		const moved = await unanswered('completed');
		const cash = {
			how: 'each',
			payments: [{ paymentId: 'pm_on', way: { how: 'cash', ledgerId: 'led_cash', reference: 'Till 3' } }],
		} as never;
		await expect(moved.made.service.refund(moved.id, cash, 'adm_1', NOW)).rejects.toThrow(
			'credit_note_refund_gateway_refunded',
		);
	});

	it('gives a wallet share started with the gateway back too when another way is taken', async () => {
		const { made, id } = await unanswered('none');
		const note = made.notes[0]!;
		const sending = note.refund!.sending!;
		made.notes[0] = {
			...note,
			refund: {
				...note.refund!,
				sending: {
					...sending,
					claims: [{ paymentId: 'pm_w', paise: 10_000, gatewayReference: null }, ...sending.claims],
				},
			},
		};
		await made.service.refund(id, byHand, 'adm_1', NOW);
		expect(made.released).toEqual([
			['pm_w', 10_000],
			['pm_on', 468_000],
		]);
	});

	it('records what the gateway already held, and says so when its list does not settle it', async () => {
		for (const [listed, answer] of [
			['completed', null],
			['failed', 'credit_note_refund_refused:gateway'],
			['none', 'credit_note_refund_refused:gateway'],
			['review', 'credit_note_refund_gateway_unanswered'],
			['throw', 'credit_note_refund_gateway_unanswered'],
		] as const) {
			const made = setup({ payments: [online], gateway: { outcome: 'duplicate' }, listed });
			const { draft } = await checkedDraft(made);
			const note = await made.service.issue(draft.id, 0, null, NOW);
			const refund = made.service.refund(note.id, { how: 'gateway' }, null, NOW);
			if (!answer) expect((await refund).refund?.status).toBe('paid');
			else await expect(refund).rejects.toThrow(answer);
		}
	});

	it('refuses when the payment’s cap was taken by another copy, sending nothing', async () => {
		const made = setup({ payments: [online], noRoom: true });
		const { draft } = await checkedDraft(made);
		const note = await made.service.issue(draft.id, 0, null, NOW);
		await expect(made.service.refund(note.id, { how: 'gateway' }, null, NOW)).rejects.toThrow(
			'credit_note_refund_more_than_payment',
		);
		expect(made.asked).toEqual([]);
		const wallet = { ...online, method: 'wallet', gateway: null };
		const own = setup({ payments: [wallet], customerId: 'cus_1', wallet: true, noRoom: true });
		const mine = await checkedDraft(own);
		const kept = await own.service.issue(mine.draft.id, 0, null, NOW);
		await expect(own.service.refund(kept.id, { how: 'wallet', buyerAsked: null }, null, NOW)).rejects.toThrow(
			'credit_note_refund_more_than_payment',
		);
		expect(own.walletMoves).toEqual([]);
	});
});
