import { DEFAULT_DOCUMENT_NUMBERING, type NumberSeriesKey } from '@saha-textile/contracts';
import { counterId } from '@saha-textile/adapters-db-mongo';
import {
	CreditNoteUsedMeanwhileError,
	LAW_YEARS,
	StaleVersionError,
	StockMovementRefusedError,
} from '@saha-textile/core-domain';
import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { DocumentNumbersService } from '../src/orders-setup/document-numbers.service';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import type { PurchaseLocations } from '../src/purchasing/purchase-locations';
import { dayChecks } from './day-checks';
import { AGARTALA, HOME, MAIN, purchasePlaces } from './purchase-places-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * Purchase returns and debit notes (r01–r04), with the debit note and a supplier's refund in the books (Postings and
 * Convert brief P1). Every store is in memory; the books are a recorder.
 */

type Row = Record<string, unknown>;
const at = '2026-11-20T05:00:00.000Z';
const TODAY = '2026-11-24';

/** A line of the bill, charged at its cost for each unit (a metre is ten of them) and 5% GST. */
const entryLine = (o: Row = {}): Row => {
	const line = {
		lineId: 'l1',
		productId: 'p1',
		variantId: 'v1',
		sku: 'SAR-1',
		title: 'Saree',
		optionsLabel: 'Red',
		soldBy: 'piece',
		imageUrl: null,
		gstRatePct: 5,
		quantity: 10,
		accepted: 10,
		missing: 0,
		unitCostINR: 100 as number | null,
		...o,
	};
	const taxableINR = ((line.unitCostINR ?? 0) * line.quantity) / (line.soldBy === 'metre' ? 10 : 1);
	return { taxableINR, taxINR: taxableINR / 20, freightShareINR: 0, ...line };
};
const LINES = [
	entryLine(),
	entryLine({ lineId: 'l2', variantId: 'v2', sku: 'MTR-1', soldBy: 'metre', unitCostINR: 400 }),
];
/** The bill's GST, in its two halves. */
const gstOf = (lines: Row[]) => {
	const half = lines.reduce((sum, line) => sum + (line['taxINR'] as number), 0) / 2;
	return { cgstINR: half, sgstINR: half, igstINR: 0 };
};
const entryOf = (o: Row = {}): Row => ({
	id: 'pe_1',
	number: 'PE/26-27/000007',
	status: 'posted',
	supplierId: 'sup_1',
	supplierName: 'Bose Textiles',
	taxType: 'intra_state',
	itcClaimable: true,
	lines: LINES,
	totals: { totalINR: 5_000, ...gstOf((o['lines'] as Row[] | undefined) ?? LINES) },
	paidINR: 0,
	creditedINR: 0,
	paymentStatus: 'unpaid',
	version: 3,
	...o,
});
const returnOf = (o: Row = {}): Row => ({
	id: 'pr_1',
	number: null,
	kind: 'return_goods',
	status: 'draft',
	origin: 'manual',
	purchaseEntryId: 'pe_1',
	purchaseEntryNumber: 'PE/26-27/000007',
	supplierId: 'sup_1',
	supplierName: 'Bose Textiles',
	taxType: 'intra_state',
	reason: 'damaged_on_arrival',
	noteToSupplier: null,
	photoAssetIds: [],
	lines: [
		{
			lineId: 'prl_1',
			entryLineId: 'l1',
			productId: 'p1',
			variantId: 'v1',
			sku: 'SAR-1',
			soldBy: 'piece',
			quantity: 2,
			taxableINR: 200,
			taxINR: 10,
			totalINR: 210,
		},
	],
	taxableINR: 200,
	cgstINR: 5,
	sgstINR: 5,
	igstINR: 0,
	totalINR: 210,
	challanNumber: null,
	courier: null,
	docket: null,
	sentAt: null,
	sentBy: null,
	settlements: [],
	settledINR: 0,
	settledAt: null,
	settledBy: null,
	holdId: null,
	createdBy: 'adm_a',
	createdAt: at,
	updatedAt: at,
	updatedBy: null,
	version: 2,
	...o,
});

/** The cost layer the entry made for one of its lines, as the stock reads return it. */
const layerOf = (line: string, left: number, locationId: string | null = null): Row => ({
	id: line.replace('l', 'lay_'),
	sourceType: 'purchase_invoice',
	purchaseInvoiceId: 'pe_1',
	sourceLineId: line,
	entryLineId: line,
	quantityRemaining: left,
	receivedAt: '2026-11-01T00:00:00.000Z',
	locationId,
});

interface Options {
	entries?: Row[];
	returns?: Row[];
	layers?: Row[];
	/** Layers read again inside the send are gone (stock moved meanwhile). */
	layersGoneLater?: boolean;
	facts?: Record<string, Row>;
	holds?: Row[];
	/** The hold as the sending step finds it, when it changed since the check. */
	holdInStep?: Row | null;
	claim?: 'new' | 'seen';
	moveFails?: unknown;
	saveFails?: unknown;
	outbox?: 'none' | 'fails';
	/** Each variant's stock split by location (§1); none: not split yet. */
	split?: Row[];
	places?: PurchaseLocations;
}

/** The supplier's record on the day the return is sent, copied onto the note and the challan. */
const SUPPLIER = {
	id: 'sup_1',
	legalName: 'Bose Textiles Pvt Ltd',
	gstin: '19AAACB1234C1Z5',
	stateCode: '19',
	stateName: 'West Bengal',
	address: { line: '4 Burrabazar', city: 'Kolkata', pin: '700007' },
	phone: null,
	email: 'bills@bose-textiles.test',
};

function setup(o: Options = {}) {
	const entries = new Map((o.entries ?? [entryOf()]).map((row) => [row['id'] as string, row]));
	const returns = new Map((o.returns ?? [returnOf()]).map((row) => [row['id'] as string, row]));
	const audit: { action: string; text: string }[] = [];
	const saves: Row[] = [];
	const entrySaves: Row[] = [];
	const holdSaves: Row[] = [];
	const moves: Row[] = [];
	const removed: string[] = [];
	const outbox: unknown[] = [];
	const listed: unknown[] = [];
	let layerReads = 0;
	const books = {
		purchaseReturnSent: vi.fn(async () => null),
		purchaseReturnSettled: vi.fn(async () => null),
		supplierBank: vi.fn(async (named?: string | null) => named ?? null),
	};
	// Every counter a number is taken from, with its period: the company's PR series for the return's own note, and
	// the one DC series of the registration it is sent under (DC@<registration>).
	const counters: string[] = [];
	const allocator = {
		issue: async (key: NumberSeriesKey, print: (count: number) => string) => {
			counters.push(counterId(key));
			const count = key.series === 'purchaseReturnNote' ? 3 : 9;
			return { ...key, count, number: print(count) };
		},
	};
	const documentNumbers = new DocumentNumbersService(
		{ get: async () => DEFAULT_DOCUMENT_NUMBERING, lock: async () => undefined } as never,
		allocator as never,
		// GST's year by the shipped RS-YEARS; the books year from April.
		{ ruleSetEntries: async () => LAW_YEARS.entries },
		{ getProfile: async () => null },
		// A company with no GST registration; no order has a tax invoice.
		{ registrationIdAt: async () => null, home: async () => null },
		{ listForOrder: async () => [] },
	);
	const service = new PurchaseReturnsService(
		{
			findById: async (id: string) => returns.get(id) ?? null,
			forEntry: async () => [...returns.values()],
			list: async (query: unknown) => (listed.push(query), { items: [], total: 0, counts: {} }),
			save: async (doc: Row, expected: number | null) => {
				if (o.saveFails) throw o.saveFails;
				saves.push(doc);
				returns.set(doc['id'] as string, doc);
				return (expected ?? 0) + 1;
			},
			remove: async (id: string) => void removed.push(id),
			claimSendKey: async () => o.claim ?? 'new',
		} as never,
		{
			findById: async (id: string) => entries.get(id) ?? null,
			save: async (entry: Row) => (entrySaves.push(entry), 4),
		} as never,
		{
			layersForEntry: async () => {
				if (o.layersGoneLater && layerReads++ > 0) return [];
				return o.layers ?? [layerOf('l1', 10)];
			},
			items: async () => new Map(Object.entries(o.facts ?? { v1: { onHand: 10, held: 0, reserved: 0 } })),
		} as never,
		{
			findById: async (id: string, context?: object) =>
				context && o.holdInStep !== undefined
					? o.holdInStep
					: ((o.holds ?? []).find((row) => row['id'] === id) ?? null),
			save: async (hold: Row) => void holdSaves.push(hold),
		} as never,
		{
			consumeLayer: async (...args: unknown[]) => void moves.push({ consumed: args }),
			move: async (move: Row) => {
				if (o.moveFails) throw o.moveFails;
				moves.push(move);
			},
			locationStock: async () => o.split ?? [],
		} as never,
		{
			today: () => TODAY,
			guardStale: async <T>(work: () => Promise<T>) => {
				try {
					return await work();
				} catch (error) {
					if (error instanceof StaleVersionError) throw new ConflictException('stale');
					throw error;
				}
			},
			inTransaction: <T>(work: (context: object) => Promise<T>) => work({}),
			adding: <T>(_kind: string, work: (context: object) => Promise<T>) => work({}),
			record: async (input: { action: string; text: string }) => void audit.push(input),
			nameOf: async () => 'Asha',
			activity: async (type: string, ids: string[]) => [{ type, ids }],
		} as never,
		books as never,
		o.places ?? purchasePlaces(),
		documentNumbers,
		o.outbox === 'none'
			? null
			: ({
					request: async (ids: unknown) => {
						if (o.outbox === 'fails') throw new Error('queue down');
						outbox.push(ids);
					},
				} as never),
		{ findById: async (id: string) => (id === SUPPLIER.id ? SUPPLIER : null) } as never,
		dayChecks({ now: `${TODAY}T06:00:00.000Z` }),
	);
	return { service, books, audit, saves, entrySaves, holdSaves, moves, removed, outbox, listed, returns, counters };
}

const issues = (error: unknown) =>
	(error as { response?: { issues?: { code: string; message: string }[] } }).response?.issues ?? [];
async function refusal(work: Promise<unknown>): Promise<string[]> {
	try {
		await work;
	} catch (error) {
		const coded = issues(error).map((issue) => issue.code);
		return coded.length ? coded : [(error as Error).message];
	}
	throw new Error('expected a refusal');
}
const write = (o: Row = {}) =>
	({
		purchaseEntryId: 'pe_1',
		kind: 'return_goods',
		reason: 'damaged_on_arrival',
		noteToSupplier: null,
		photoAssetIds: [],
		lines: [{ entryLineId: 'l1', quantity: 2 }],
		holdId: null,
		version: 2,
		...o,
	}) as never;

describe('reading returns', () => {
	it('lists with today, opens one, and lists an entry’s', async () => {
		const { service, listed } = setup();
		await service.list({ page: 1 } as never);
		await service.list({ page: 1 } as never, ['loc_mad']);
		expect(listed).toEqual([
			{ page: 1, today: TODAY, reach: null },
			{ page: 1, today: TODAY, reach: ['loc_mad'] },
		]);
		expect(await service.get('pr_1')).toMatchObject({ id: 'pr_1' });
		expect(await refusal(service.get('pr_x'))).toEqual(['purchase_return_not_found']);
		expect(await service.forEntry('pe_1')).toHaveLength(1);
		// An entry that isn't there answers as one out of reach does (V-19).
		expect(await refusal(service.forEntry('pe_x'))).toEqual(['purchase_entry_not_found']);
		expect(await service.activity('pr_1')).toEqual([{ type: 'purchase_return', ids: ['pr_1'] }]);
	});
});

describe('Sent from (§1, 7 Dec 2026)', () => {
	const places = (over: Parameters<typeof purchasePlaces>[0] = {}) =>
		purchasePlaces({ locations: [MAIN, AGARTALA], ...over });
	const atMain = [layerOf('l1', 10, 'loc_main')];

	it('counts only what is at the location the return leaves from, and says where the rest is', async () => {
		const { service } = setup({
			layers: atMain,
			places: places(),
			split: [
				{ variantId: 'v1', locationId: 'loc_main', onHand: 7, held: 1, reserved: 0 },
				{ variantId: 'v1', locationId: 'loc_aga', onHand: 3, held: 0, reserved: 0 },
			],
		});
		const [main] = await service.returnable('pe_1', 'return_goods', null, null, 'loc_main');
		expect(main).toMatchObject({ onHand: 7, held: 1, freeToReturn: 6 });
		const [aga] = await service.returnable('pe_1', 'return_goods', null, null, 'loc_aga');
		expect(aga).toMatchObject({
			onHand: 3,
			freeToReturn: 0,
			capReason: 'Only 0 from this entry is at this location; 10 is at another.',
		});
		// Where nothing of the item is kept, nothing can go back from there.
		const [none] = await service.returnable('pe_1', 'return_goods', null, null, 'loc_other');
		expect(none).toMatchObject({ onHand: 0, freeToReturn: 0 });
	});

	it('starts from where the entry was received, and refuses a place outside the person’s reach', async () => {
		const { service, saves } = setup({
			entries: [entryOf({ locationId: 'loc_aga' })],
			layers: [layerOf('l1', 10, 'loc_aga')],
			places: places(),
		});
		const draft = {
			purchaseEntryId: 'pe_1',
			kind: 'return_goods',
			reason: 'damaged_on_arrival',
			lines: [{ entryLineId: 'l1', quantity: 2 }],
			holdId: null,
			version: 2,
		};
		expect(((await service.create(draft as never, 'adm_a')) as unknown as Row)['locationId']).toBe('loc_aga');
		const manager = { userId: 'adm_main', permissions: [] } as never;
		const fenced = setup({ places: places({ scope: { all: false, ids: ['loc_main'] } }) });
		expect(
			await refusal(fenced.service.create({ ...draft, locationId: 'loc_aga' } as never, 'adm_main', manager)),
		).toEqual(['location_out_of_scope']);
		// A draft keeps its Sent from when the form sends none.
		const kept = await service.update('pr_1', { ...draft, locationId: null } as never, 'adm_a');
		expect((kept as unknown as Row)['locationId']).toBe('loc_aga');
		expect(saves.length).toBe(2);
	});

	it('refuses a return when the business has no location that holds stock', async () => {
		const { service } = setup({ places: purchasePlaces({ locations: [] }) });
		expect(
			await refusal(
				service.create(
					{
						purchaseEntryId: 'pe_1',
						kind: 'return_goods',
						reason: 'other',
						lines: [],
						holdId: null,
					} as never,
					null,
				),
			),
		).toEqual(['sent_from_required']);
	});

	it('numbers the return on its own PR series, which the company counts, and the challan in the series of the GSTIN it is sent under', async () => {
		const send = { courier: null, docket: null, requestKey: 'send-key-0001' } as never;
		// Agartala has its own registration: its challans are counted under it; the note is the company's (owner, 23 Dec
		// 2026: "Their own series"), kept as issued with the paper it is and the challan's registration.
		const tripura = setup({
			entries: [entryOf({ locationId: 'loc_aga' })],
			returns: [returnOf({ locationId: 'loc_aga' })],
			layers: [layerOf('l1', 10, 'loc_aga')],
			places: places(),
		});
		const sent = (await tripura.service.send('pr_1', send, null)) as unknown as Row;
		expect(sent).toMatchObject({
			number: 'PR/26-27/000003',
			paper: 'purchaseReturnNote',
			challanNumber: 'DC/26-27/000009',
			challanRegistrationId: 'gst_tripura',
		});
		expect(tripura.counters).toEqual(['doc:purchaseReturnNote:2026-27', 'DC@gst_tripura:2026-27']);
		// The main warehouse has none of its own and falls under the home registration (Shop details' GSTIN): the
		// challan counter an order's parcels under that GSTIN take.
		const home = setup({
			returns: [returnOf({ locationId: 'loc_main' })],
			layers: atMain,
			places: places({ home: HOME }),
		});
		await home.service.send('pr_1', send, null);
		expect(home.counters).toEqual(['doc:purchaseReturnNote:2026-27', 'DC@gst_home:2026-27']);
		// A short-supply claim has its note and no challan, so it keeps no challan registration.
		const claim = setup({
			returns: [returnOf({ kind: 'short_supply', reason: 'short_supplied', locationId: 'loc_main' })],
			entries: [entryOf({ lines: [entryLine({ missing: 3 })] })],
			places: places({ home: HOME }),
		});
		const claimed = (await claim.service.send('pr_1', send, null)) as unknown as Row;
		expect(claimed['challanNumber']).toBeNull();
		expect(claimed).not.toHaveProperty('challanRegistrationId');
		expect(claim.counters).toEqual(['doc:purchaseReturnNote:2026-27']);
		// Goods-check pieces recorded before locations leave from the default stock location; with no location that
		// holds stock, the challan takes its series' counter of no registration.
		const checked = (places: PurchaseLocations) =>
			setup({ returns: [returnOf({ origin: 'goods_check', locationId: null })], places });
		const atDefault = checked(places({ home: HOME }));
		await atDefault.service.send('pr_1', send, null);
		expect(atDefault.counters).toEqual(['doc:purchaseReturnNote:2026-27', 'DC@gst_home:2026-27']);
		const nowhere = checked(purchasePlaces({ locations: [] }));
		await nowhere.service.send('pr_1', send, null);
		expect(nowhere.counters).toEqual(['doc:purchaseReturnNote:2026-27', 'DC:2026-27']);
	});

	it('takes the pieces out of stock at the location it is sent from', async () => {
		const { service, moves } = setup({
			returns: [returnOf({ locationId: 'loc_main' })],
			layers: atMain,
			places: places(),
		});
		await service.send('pr_1', { courier: null, docket: null, requestKey: 'send-key-0002' } as never, 'adm_b');
		expect(moves[1]).toMatchObject({ quantityDelta: -2, locationId: 'loc_main' });
	});
});

describe('what can go back', () => {
	it('starts only from a posted entry, and from an open hold', async () => {
		expect(await refusal(setup({ entries: [] }).service.returnable('pe_1', 'return_goods', null, null))).toEqual([
			'purchase_entry_not_found',
		]);
		expect(
			await refusal(
				setup({ entries: [entryOf({ status: 'draft' })] }).service.returnable(
					'pe_1',
					'return_goods',
					null,
					null,
				),
			),
		).toEqual(['entry_not_posted']);
		expect(await refusal(setup().service.returnable('pe_1', 'return_goods', 'hold_x', null))).toEqual([
			'hold_closed',
		]);
		expect(
			await refusal(
				setup({ holds: [{ id: 'hold_1', status: 'returned' }] }).service.returnable(
					'pe_1',
					'return_goods',
					'hold_1',
					null,
				),
			),
		).toEqual(['hold_closed']);
	});

	it('counts what went back before, from stock or as claims, leaving out the return being changed', async () => {
		const { service } = setup({
			entries: [
				entryOf({
					lines: [
						entryLine({ missing: 3 }),
						entryLine({ lineId: 'l2', variantId: 'v2', accepted: null, unitCostINR: null }),
						entryLine({ lineId: 'l3', variantId: 'v3', soldBy: 'metre', unitCostINR: null }),
					],
				}),
			],
			returns: [
				returnOf({
					id: 'pr_a',
					status: 'sent',
					lines: [
						{ entryLineId: 'l1', quantity: 2 },
						{ entryLineId: 'l2', quantity: 1 },
					],
				}),
				returnOf({
					id: 'pr_b',
					status: 'sent',
					origin: 'goods_check',
					lines: [{ entryLineId: 'l1', quantity: 5 }],
				}),
				returnOf({ id: 'pr_c', kind: 'short_supply', lines: [{ entryLineId: 'l1', quantity: 1 }] }),
				returnOf({ id: 'pr_me', lines: [{ entryLineId: 'l1', quantity: 4 }] }),
				// B7-ED5: a cancelled return's pieces are back, never counted as gone.
				returnOf({ id: 'pr_x', status: 'cancelled', lines: [{ entryLineId: 'l1', quantity: 6 }] }),
			],
		});
		const goods = await service.returnable('pe_1', 'return_goods', null, 'pr_me');
		expect(
			goods.map((row) => [row.entryLineId, row.received, row.returnedBefore, row.onHand, row.freeToReturn]),
		).toEqual([
			['l1', 10, 2, 10, 8],
			['l2', 0, 1, 0, 0],
			['l3', 10, 0, 0, 0],
		]);
		expect(goods.map((row) => row.unitCostINR)).toEqual([100, 0, 0]);
		const claims = await service.returnable('pe_1', 'short_supply', null, null);
		expect(claims[0]).toMatchObject({ returnedBefore: 1, freeToReturn: 2 });
	});

	it('keeps to the held variant when the return takes held pieces', async () => {
		const { service } = setup({ holds: [{ id: 'hold_1', status: 'open', variantId: 'v1', quantity: 3 }] });
		const rows = await service.returnable('pe_1', 'return_goods', 'hold_1', null);
		expect(rows.map((row) => [row.entryLineId, row.freeToReturn])).toEqual([['l1', 3]]);
	});

	it('names the goods check’s own return for damaged pieces, draft or sent (audit F-10)', async () => {
		const { service } = setup({
			returns: [
				returnOf({ id: 'pr_check', origin: 'goods_check', lines: [{ entryLineId: 'l1', quantity: 3 }] }),
				returnOf({
					id: 'pr_check_sent',
					origin: 'goods_check',
					status: 'settled',
					lines: [{ entryLineId: 'l1', quantity: 1 }],
				}),
				returnOf({ id: 'pr_manual', lines: [{ entryLineId: 'l1', quantity: 2 }] }),
			],
		});
		const rows = await service.returnable('pe_1', 'return_goods', null, null);
		expect(rows.map((row) => [row.entryLineId, row.keptOutAtCheck])).toEqual([
			['l1', { draft: 3, sent: 1, draftReturnId: 'pr_check' }],
			['l2', { draft: 0, sent: 0, draftReturnId: null }],
		]);
		// Editing the goods check's own draft leaves it out.
		const own = await service.returnable('pe_1', 'return_goods', null, 'pr_check');
		expect(own[0]?.keptOutAtCheck).toEqual({ draft: 0, sent: 1, draftReturnId: null });
	});
});

describe('return drafts', () => {
	it('makes a return or a short-supply claim draft, priced from the entry, held pieces marked', async () => {
		const { service, audit } = setup({
			entries: [
				entryOf({
					lines: [
						entryLine({ missing: 2 }),
						entryLine({
							lineId: 'l2',
							variantId: 'v2',
							sku: 'MTR-1',
							soldBy: 'metre',
							unitCostINR: 400,
							quantity: 30,
							accepted: 30,
						}),
					],
				}),
			],
			facts: { v1: { onHand: 10, held: 0, reserved: 0 }, v2: { onHand: 30, held: 0, reserved: 0 } },
			layers: [layerOf('l1', 10), layerOf('l2', 30)],
			holds: [{ id: 'hold_1', status: 'open', variantId: 'v1', quantity: 2 }],
			returns: [],
		});
		const made = (await service.create(
			write({
				lines: [
					{ entryLineId: 'l1', quantity: 2 },
					{ entryLineId: 'l2', quantity: 25 },
				],
			}),
			'adm_a',
		)) as unknown as Row & { lines: Row[] };
		expect(made).toMatchObject({ origin: 'manual', status: 'draft', version: 1, taxableINR: 1_200 });
		expect(made.lines[1]).toMatchObject({ unitCostINR: 40, taxableINR: 1_000 });
		expect(audit[0]?.text).toContain(
			'made a return draft for Bose Textiles from PE/26-27/000007: 2 × SAR-1, 2.5 m × MTR-1, ₹1,260',
		);
		const claim = (await service.create(
			write({ kind: 'short_supply', reason: 'other', lines: [{ entryLineId: 'l1', quantity: 2 }] }),
			null,
		)) as unknown as Row;
		expect(claim).toMatchObject({ reason: 'short_supplied' });
		expect(audit[1]?.text).toContain('made a short-supply claim draft');
		const held = (await service.create(write({ holdId: 'hold_1' }), null)) as unknown as Row;
		expect(held['origin']).toBe('held');
	});

	it('refuses held pieces on a claim, a line not on the entry or outside the hold, and more than can go back', async () => {
		const { service } = setup({ holds: [{ id: 'hold_1', status: 'open', variantId: 'v1', quantity: 2 }] });
		expect(await refusal(service.create(write({ kind: 'short_supply', holdId: 'hold_1' }), null))).toEqual([
			'hold_not_for_claim',
		]);
		expect(await refusal(service.create(write({ lines: [{ entryLineId: 'lx', quantity: 1 }] }), null))).toEqual([
			'line_not_on_entry',
		]);
		expect(
			await refusal(
				service.create(write({ holdId: 'hold_1', lines: [{ entryLineId: 'l2', quantity: 1 }] }), null),
			),
		).toEqual(['line_not_on_entry']);
		const capped = await service
			.create(write({ holdId: 'hold_1', lines: [{ entryLineId: 'l1', quantity: 3 }] }), null)
			.catch((e: unknown) => e);
		expect(issues(capped)[0]?.message).toBe('Only 2 of SAR-1 can go back.');
		const sold = await setup({ layers: [layerOf('l1', 1)] })
			.service.create(write(), null)
			.catch((e: unknown) => e);
		expect(issues(sold)[0]?.message).toBe(
			'Only 1 of SAR-1 can go back. Only 1 from this entry is still in stock; the rest has sold.',
		);
	});

	it('changes only a draft, on its own entry, keeping its line ids and version', async () => {
		expect(
			await refusal(setup({ returns: [returnOf({ status: 'sent' })] }).service.update('pr_1', write(), null)),
		).toEqual(['return_change_draft_only']);
		expect(await refusal(setup().service.update('pr_1', write({ purchaseEntryId: 'pe_2' }), null))).toEqual([
			'entry_fixed',
		]);
		const { service } = setup({
			facts: { v1: { onHand: 10, held: 0, reserved: 0 }, v2: { onHand: 30, held: 0, reserved: 0 } },
			layers: [layerOf('l1', 10), layerOf('l2', 30)],
		});
		const changed = (await service.update(
			'pr_1',
			write({
				lines: [
					{ entryLineId: 'l1', quantity: 3 },
					{ entryLineId: 'l2', quantity: 1 },
				],
			}),
			'adm_b',
		)) as unknown as Row & { lines: Row[] };
		expect(changed.lines[0]?.['lineId']).toBe('prl_1');
		expect(changed.lines[1]?.['lineId']).toMatch(/^prl_/);
		expect(changed).toMatchObject({ version: 3, createdBy: 'adm_a', origin: 'manual' });
		expect(await setup().service.update('pr_1', write({ version: 7 }), null)).toMatchObject({ version: 8 });
		// Pieces the goods check kept out did arrive, so their draft can't become a claim for a short supply.
		const checked = setup({ returns: [returnOf({ origin: 'goods_check' })] });
		expect(await refusal(checked.service.update('pr_1', write({ reason: 'short_supplied' }), null))).toEqual([
			'return_pieces_arrived',
		]);
		const stale = setup({
			saveFails: new StaleVersionError('purchase_return', 'pr_1', { version: 9, updatedAt: at, updatedBy: null }),
		});
		await expect(stale.service.update('pr_1', write(), null)).rejects.toBeInstanceOf(ConflictException);
	});

	it('deletes only a draft', async () => {
		expect(await refusal(setup({ returns: [returnOf({ status: 'sent' })] }).service.remove('pr_1', null))).toEqual([
			'return_sent_stays',
		]);
		const { service, removed, audit } = setup();
		await service.remove('pr_1', 'adm_a');
		expect(removed).toEqual(['pr_1']);
		expect(audit[0]?.text).toBe('Asha deleted a return draft for Bose Textiles (₹210).');
	});
});

describe('sending a debit note', () => {
	const send = (requestKey = 'send-key-0001') => ({ courier: 'DTDC', docket: 'D-1', requestKey }) as never;

	it('returns the sent note for the same press, and refuses a second send', async () => {
		const sent = returnOf({ status: 'sent', sendRequestKey: 'send-key-0001' });
		expect(await setup({ returns: [sent] }).service.send('pr_1', send(), null)).toMatchObject({ status: 'sent' });
		expect(await refusal(setup({ returns: [sent] }).service.send('pr_1', send('other-key'), null))).toEqual([
			'return_already_sent',
		]);
		expect(
			await refusal(setup({ returns: [returnOf({ status: 'sent' })] }).service.send('pr_1', send(), null)),
		).toEqual(['return_already_sent']);
	});

	it('refuses a send already under way', async () => {
		expect(await refusal(setup({ claim: 'seen' }).service.send('pr_1', send(), null))).toEqual([
			'send_in_progress',
		]);
	});

	it('sends goods: numbers, stock out of the entry’s layer, the hold closed, the bill credited and the books', async () => {
		const { service, moves, holdSaves, entrySaves, books, audit, outbox, counters } = setup({
			returns: [returnOf({ holdId: 'hold_1' })],
			holds: [{ id: 'hold_1', status: 'open', variantId: 'v1', quantity: 2 }],
		});
		const sent = (await service.send('pr_1', send(), 'adm_b')) as unknown as Row;
		// The note is the company's PR series; the challan is its series' of no registration here (the main warehouse
		// has none, and no home GSTIN is saved).
		expect(counters).toEqual(['doc:purchaseReturnNote:2026-27', 'DC:2026-27']);
		expect(sent).toMatchObject({
			status: 'sent',
			number: 'PR/26-27/000003',
			challanNumber: 'DC/26-27/000009',
			courier: 'DTDC',
			sentBy: 'adm_b',
			// The supplier as their record stood that day, for every later print of the note and the challan.
			supplierOnPaper: { legalName: 'Bose Textiles Pvt Ltd', gstin: '19AAACB1234C1Z5', copied: 'atIssue' },
		});
		expect(moves[1]).toMatchObject({ quantityDelta: -2, heldDelta: -2, referenceNumber: 'PR/26-27/000003' });
		expect(holdSaves[0]).toMatchObject({ status: 'returned', closedBy: 'adm_b' });
		expect(entrySaves[0]).toMatchObject({ creditedINR: 210 });
		expect(books.purchaseReturnSent).toHaveBeenCalledWith(
			expect.objectContaining({ status: 'sent' }),
			true,
			{},
			'adm_b',
		);
		expect(audit[0]?.text).toContain('Stock −2 pieces. Delivery challan DC/26-27/000009.');
		expect(outbox).toEqual([['p1']]);
	});

	it('keeps the rest of a hold, and takes nothing from a hold on another variant', async () => {
		const partly = setup({
			returns: [returnOf({ holdId: 'hold_1' })],
			holds: [{ id: 'hold_1', status: 'open', variantId: 'v1', quantity: 5 }],
		});
		await partly.service.send('pr_1', send(), null);
		expect(partly.holdSaves[0]).toMatchObject({ quantity: 3 });
		const other = setup({
			returns: [returnOf({ holdId: 'hold_2' })],
			holds: [{ id: 'hold_2', status: 'open', variantId: 'v9', quantity: 5 }],
		});
		await other.service.send('pr_1', send(), null).catch(() => undefined);
		expect(other.moves.filter((m) => 'heldDelta' in m).map((m) => m['heldDelta'])).toEqual([]);
	});

	it('judges the hold again in its own step: closed, gone or short of the pieces since the check, nothing is sent', async () => {
		const meanwhile = async (now: Row | null) => {
			const s = setup({
				returns: [returnOf({ holdId: 'hold_1' })],
				holds: [{ id: 'hold_1', status: 'open', variantId: 'v1', quantity: 2 }],
				holdInStep: now,
			});
			return { code: await refusal(s.service.send('pr_1', send(), null)), saves: s.holdSaves };
		};
		const hold = { id: 'hold_1', variantId: 'v1', quantity: 2 };
		expect(await meanwhile({ ...hold, status: 'released' })).toEqual({ code: ['hold_closed'], saves: [] });
		expect(await meanwhile(null)).toEqual({ code: ['hold_closed'], saves: [] });
		expect(await meanwhile({ ...hold, status: 'open', quantity: 1 })).toEqual({
			code: ['return_pieces_moved'],
			saves: [],
		});
	});

	it('sends a short-supply claim or goods-check pieces without moving stock, and no challan for a claim', async () => {
		const claim = setup({
			returns: [returnOf({ kind: 'short_supply', reason: 'short_supplied' })],
			entries: [entryOf({ lines: [entryLine({ missing: 3 })] })],
			outbox: 'none',
		});
		const sent = (await claim.service.send('pr_1', send(), null)) as unknown as Row;
		expect(sent['challanNumber']).toBeNull();
		expect(claim.moves).toEqual([]);
		expect(claim.audit[0]?.text).toMatch(/No stock moved\.$/);
		const checked = setup({ returns: [returnOf({ origin: 'goods_check' })], entries: [] });
		expect(await refusal(checked.service.send('pr_1', send(), null))).toEqual(['purchase_entry_not_found']);
		const kept = setup({ returns: [returnOf({ origin: 'goods_check' })], outbox: 'fails' });
		await kept.service.send('pr_1', send(), null);
		expect(kept.moves).toEqual([]);
	});

	it('sends goods with no hold, crediting the bill from all its returns, and asks the search in the same step', async () => {
		const { service, holdSaves, entrySaves, moves } = setup({
			returns: [returnOf(), returnOf({ id: 'pr_2', status: 'sent', totalINR: 100 })],
		});
		await service.send('pr_1', send(), null);
		expect(holdSaves).toEqual([]);
		expect(moves[1]).toMatchObject({ heldDelta: 0 });
		expect(entrySaves[0]).toMatchObject({ creditedINR: 310 });
		expect(await refusal(setup({ outbox: 'fails' }).service.send('pr_1', send(), null))).toEqual(['queue down']);
		const gone = setup({ layersGoneLater: true });
		expect(await refusal(gone.service.send('pr_1', send(), null))).toEqual(['return_pieces_moved']);
	});

	it('gives back what the returns sent before it left of the bill, whatever its draft said', async () => {
		// Three pieces for ₹100 and ₹5 GST, each on a draft of its own at ₹33.33; the last one sent takes the rest.
		const third = entryLine({ quantity: 3, accepted: 3, unitCostINR: 33.3333, taxableINR: 100, taxINR: 5 });
		const draft = (id: string) => {
			const [line] = returnOf()['lines'] as Row[];
			const lines = [{ ...line, quantity: 1, taxableINR: 33.33, taxINR: 1.67, totalINR: 35 }];
			return returnOf({ id, lines, taxableINR: 33.33, cgstINR: 0.84, sgstINR: 0.83, totalINR: 35 });
		};
		const { service, returns, entrySaves } = setup({
			entries: [entryOf({ lines: [third] })],
			returns: [draft('pr_1'), draft('pr_2'), draft('pr_3')],
		});
		for (const id of ['pr_1', 'pr_2', 'pr_3']) await service.send(id, send(`send-key-${id}`), null);
		const sent = [...returns.values()];
		expect(sent.map((doc) => doc['taxableINR'])).toEqual([33.33, 33.34, 33.33]);
		const all = (column: string) =>
			sent.reduce((sum, doc) => sum + Math.round((doc[column] as number) * 100), 0) / 100;
		expect([all('taxableINR'), all('cgstINR'), all('sgstINR'), all('totalINR')]).toEqual([100, 2.5, 2.5, 105]);
		expect(entrySaves.at(-1)).toMatchObject({ creditedINR: 105 });
	});

	it('turns stock gone meanwhile into words, and passes other failures on', async () => {
		expect(await refusal(setup({ layers: [] }).service.send('pr_1', send(), null))).toEqual(['return_capped']);
		const noLayer = setup({ returns: [returnOf({ origin: 'goods_check', kind: 'return_goods' })] });
		Object.assign(noLayer.service, {});
		const moved = setup({ moveFails: new StockMovementRefusedError('v1') });
		expect(await refusal(moved.service.send('pr_1', send(), null))).toEqual(['return_pieces_moved']);
		const down = setup({ moveFails: new Error('db down') });
		expect(await refusal(down.service.send('pr_1', send(), null))).toEqual(['db down']);
	});
});

describe('settling a debit note', () => {
	const sent = (o: Row = {}) => returnOf({ status: 'sent', number: 'DN/26-27/000003', sentAt: at, ...o });
	/** Settled on the 23rd, keyed on the 24th. */
	const KEYED = { date: '2026-11-23', keyedLate: 1, kind: 'supplierBills' };
	const settle = (o: Row = {}) =>
		({
			how: 'refund',
			reference: 'NEFT 1',
			date: '2026-11-23',
			amountINR: 100,
			attachmentAssetId: null,
			...o,
		}) as never;

	it('refuses a draft, a settled note, too much, nothing, a future day, a day before sending or closed books', async () => {
		const words = async (doc: Row, body: never) =>
			issues(
				await setup({ returns: [doc] })
					.service.settle('pr_1', body, null)
					.catch((e: unknown) => e),
			)[0];
		expect((await words(returnOf(), settle()))?.message).toBe('Send the return first.');
		expect((await words(sent({ status: 'settled' }), settle()))?.message).toBe('This return is already settled.');
		expect((await words(sent({ status: 'cancelled' }), settle()))?.message).toBe('This return is cancelled.');
		expect((await words(sent(), settle({ amountINR: 300 })))?.code).toBe('settle_too_much');
		expect((await words(sent(), settle({ amountINR: 0 })))?.code).toBe('amount_positive');
		expect((await words(sent(), settle({ date: '2026-11-30' })))?.code).toBe('settled_in_future');
		expect((await words(sent(), settle({ date: '2026-11-19' })))?.code).toBe('settled_before_sent');
		const theirs = settle({ how: 'credit_note', reference: 'CN-7', noteDate: '2026-12-02' });
		expect((await words(sent(), theirs))?.code).toBe('note_date_in_future');
	});

	it('keeps the bank a refund arrived in, and asks for none on a credit note', async () => {
		const { service, books } = setup({ returns: [sent()] });
		const part = await service.settle('pr_1', settle({ receivedInLedgerId: 'led_sbi' }), 'adm_b');
		expect(part.settlements[0]).toMatchObject({ how: 'refund', receivedInLedgerId: 'led_sbi' });
		expect(books.purchaseReturnSettled).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ receivedInLedgerId: 'led_sbi' }),
			{},
			'adm_b',
			KEYED,
		);
		books.supplierBank.mockClear();
		const other = setup({ returns: [sent()] });
		const written = await other.service.settle('pr_1', settle({ how: 'written_off', reference: null }), null);
		expect(other.books.supplierBank).not.toHaveBeenCalled();
		expect(written.settlements[0]).not.toHaveProperty('receivedInLedgerId');
	});

	it('says once for which day it was keyed: in the line of the refund’s entry, or in its own, with whom and how much', async () => {
		const said = async (voucher: object | null) => {
			const { service, books, audit } = setup({ returns: [sent()] });
			books.purchaseReturnSettled.mockResolvedValue(voucher as never);
			await service.settle('pr_1', settle(), 'adm_b');
			return (audit[0] as unknown as Row)['facts'];
		};
		expect(await said({ id: 'jv_1' })).toEqual({});
		expect(await said(null)).toEqual({
			date: '2026-11-23',
			keyedLate: 1,
			lateKind: 'supplierBills',
			late: {
				what: 'purchaseReturn',
				documentId: 'pr_1',
				number: 'DN/26-27/000003',
				party: sent()['supplierName'],
				amountPaise: 100_00,
				locationId: sent()['locationId'],
				voucherId: null,
				reason: null,
			},
		});
	});

	it('settles part with a refund into the books, then the rest by credit note', async () => {
		const { service, books, audit, entrySaves } = setup({ returns: [sent({ sentAt: null })] });
		const part = (await service.settle('pr_1', settle(), 'adm_b')) as unknown as Row;
		expect(part).toMatchObject({ status: 'sent', settledINR: 100, settledAt: null });
		expect(books.purchaseReturnSettled).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'pr_1' }),
			expect.objectContaining({ how: 'refund', amountINR: 100 }),
			{},
			'adm_b',
			KEYED,
		);
		expect(audit[0]?.text).toBe('Asha settled ₹100 of DN/26-27/000003 with a refund NEFT 1. ₹110 stays open.');
		expect(entrySaves).toHaveLength(1);
		const rest = await service.settle(
			'pr_1',
			settle({ how: 'credit_note', reference: null, amountINR: 110 }),
			'adm_b',
		);
		expect(rest).toMatchObject({ status: 'settled', settledBy: 'adm_b' });
		expect(audit[1]?.text).toBe('Asha settled ₹110 of DN/26-27/000003 with their credit note.');
		const gone = setup({ returns: [sent()], entries: [] });
		expect(await gone.service.settle('pr_1', settle(), null)).toMatchObject({ settledINR: 100 });
		expect(gone.entrySaves).toEqual([]);
	});
});

describe('one supplier credit note for several returns (dd58b5c91)', () => {
	const DAY = '2026-11-22';
	const note = (o: Row = {}) =>
		({ how: 'credit_note', reference: 'CN 5', date: DAY, amountINR: 100, attachmentAssetId: null, ...o }) as never;
	/** The return settled with a note earlier: ₹60 of CN/5 of the same day, sent before returns had numbers of their own. */
	const older = returnOf({
		id: 'pr_0',
		status: 'settled',
		settlements: [
			{ id: 'prs_0', how: 'credit_note', reference: 'cn/5', date: DAY, amountINR: 60 },
			{ id: 'prs_1', how: 'refund', reference: 'NEFT', date: DAY, amountINR: 40 },
		],
	});
	function bench(o: { kept?: Row | null; clashes?: number; others?: Row[] } = {}) {
		const s = setup({ returns: [returnOf({ status: 'sent', number: 'PR/26-27/000003', sentAt: at })] });
		let clashes = o.clashes ?? 0;
		const saveCreditNote = vi.fn(async (_note: Row, _expected: number | null, _context: object) => {
			if (clashes-- > 0) throw new CreditNoteUsedMeanwhileError('key');
		});
		Object.assign((s.service as unknown as { returns: object }).returns, {
			forSupplier: async () => o.others ?? [older],
			creditNote: async () => o.kept ?? null,
			saveCreditNote,
		});
		return { ...s, saveCreditNote };
	}

	it('counts what earlier returns took of it, and keeps its total from the first share on', async () => {
		const { service, saveCreditNote } = bench();
		const settled = (await service.settle('pr_1', note({ noteTotalINR: 200 }), 'adm_b')) as unknown as Row;
		expect([settled['status'], settled['settledINR']]).toEqual(['sent', 100]);
		expect(saveCreditNote).toHaveBeenCalledWith(
			expect.objectContaining({ number: 'CN 5', date: DAY, totalPaise: 200_00, usedPaise: 160_00 }),
			null,
			{},
		);
	});

	it('refuses a total below what the note already settles, a share beyond it, and a note dated tomorrow', async () => {
		const words = async (o: Row) => {
			const { service, saves } = bench();
			const error = await service.settle('pr_1', note(o), 'adm_b').catch((e: unknown) => e);
			expect(saves).toEqual([]);
			return [issues(error)[0]?.code, issues(error)[0]?.message];
		};
		expect(await words({ noteTotalINR: 50 })).toEqual([
			'credit_note_below_used',
			'Credit note CN 5 already settles ₹60. Its total cannot be less.',
		]);
		expect(await words({ noteTotalINR: 150 })).toEqual([
			'credit_note_over_total',
			'Credit note CN 5 is for ₹150 and ₹90 of it is left. Settle at most that much with it.',
		]);
		expect((await words({ noteDate: '2026-11-25' }))[0]).toBe('note_date_in_future');
	});

	it('reads the note anew when another return used it at the same moment, and gives up after four tries', async () => {
		const once = bench({ clashes: 1 });
		expect(await once.service.settle('pr_1', note(), 'adm_b')).toMatchObject({ settledINR: 100 });
		expect(once.saveCreditNote).toHaveBeenCalledTimes(2);
		const always = bench({ clashes: 9 });
		await expect(always.service.settle('pr_1', note(), 'adm_b')).rejects.toBeInstanceOf(
			CreditNoteUsedMeanwhileError,
		);
		expect(always.saveCreditNote).toHaveBeenCalledTimes(4);
		expect(always.saves).toEqual([]);
	});

	it('says what a note settles so far: its total once kept, and nothing for one with no number to know it by', async () => {
		const query = { number: 'cn-5', date: DAY };
		expect(await bench().service.creditNoteUse('pr_1', query)).toEqual({
			number: 'cn-5',
			totalINR: null,
			usedINR: 60,
			leftINR: null,
			returns: [{ id: 'pr_0', number: '', amountINR: 60 }],
		});
		const kept = { number: 'CN/5', date: DAY, totalPaise: 200_00, usedPaise: 60_00 };
		expect(await bench({ kept }).service.creditNoteUse('pr_1', query)).toMatchObject({
			number: 'CN/5',
			totalINR: 200,
			leftINR: 140,
		});
		expect(await bench().service.creditNoteUse('pr_1', { number: '-', date: DAY })).toEqual({
			number: '-',
			totalINR: null,
			usedINR: 0,
			leftINR: null,
			returns: [],
		});
		// Settled with it all the same: such a note is counted nowhere.
		const unnamed = bench();
		await unnamed.service.settle('pr_1', note({ reference: '-' }), 'adm_b');
		expect(unnamed.saveCreditNote).not.toHaveBeenCalled();
	});
});

describe('the supplier and the reason a return keeps', () => {
	const send = { courier: null, docket: null, requestKey: 'send-key-0007' } as never;

	it('is not sent without the suppliers, and keeps none when the supplier’s record is gone', async () => {
		const without = setup();
		Object.assign(without.service, { supplierStore: null });
		expect(await refusal(without.service.send('pr_1', send, 'adm_b'))).toEqual(['supplier_store_unavailable']);
		expect(without.saves).toEqual([]);
		const gone = setup({ returns: [returnOf({ supplierId: 'sup_gone' })] });
		expect(await gone.service.send('pr_1', send, 'adm_b')).toMatchObject({ status: 'sent', supplierOnPaper: null });
	});

	it('goes out with the details from before when it was left out of their change', async () => {
		const before = { legalName: 'Bose Textiles', copied: 'beforeChange' };
		const { service } = setup({ returns: [returnOf({ supplierOnPaper: before })] });
		// Saving the draft again keeps them on it.
		expect(await service.update('pr_1', write(), 'adm_b')).toMatchObject({ supplierOnPaper: before });
		expect(await service.send('pr_1', send, 'adm_b')).toMatchObject({ supplierOnPaper: before });
	});

	it('goes out under the new name where it took their change', async () => {
		const { service } = setup({ returns: [returnOf({ supplierName: 'Bose Textiles Pvt Ltd' })] });
		expect(await service.send('pr_1', send, 'adm_b')).toMatchObject({
			supplierName: 'Bose Textiles Pvt Ltd',
			supplierOnPaper: { legalName: 'Bose Textiles Pvt Ltd', copied: 'atIssue' },
		});
	});

	it('stays short supplied on a draft the goods check made for pieces that never came', async () => {
		const short = returnOf({ kind: 'short_supply', origin: 'goods_check', reason: 'short_supplied' });
		const { service } = setup({ returns: [short] });
		const changed = write({ kind: 'short_supply', reason: 'other', noteToSupplier: 'Two never came' });
		expect(await service.update('pr_1', changed, 'adm_b')).toMatchObject({
			reason: 'short_supplied',
			noteToSupplier: 'Two never came',
		});
	});
});
