import { describe, expect, it, vi } from 'vitest';

import { StockAdjustmentBooks } from '../src/purchasing/stock-adjustment-books';
import { StockAdjustmentPages } from '../src/purchasing/stock-adjustment-pages';
import { StockApprovalsService } from '../src/purchasing/stock-approvals.service';
import { StockService } from '../src/purchasing/stock.service';
import { StockWriter, type StockChange } from '../src/purchasing/stock-writer';
import { AGARTALA, MAIN, purchasePlaces } from './purchase-places-memory';
import { hsnRateTemplates } from './hsn-rates-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * Found while writing the brief "Locations, refunds and money from abroad" (§1, approved 7 Dec 2026): a write-off
 * took the oldest pieces of the item from any location and was booked at the default warehouse. Now it draws the
 * layers where it happens and is booked there; pieces found come in there; a reversal goes back there.
 */

const fact = { variantId: 'var_1', productId: 'prd_1', sku: 'SAR-1', soldBy: 'piece', hsnCode: '5007' };
const layer = (id: string, receivedAt: string, remaining: number, unitCostINR: number, locationId?: string | null) => ({
	id,
	variantId: 'var_1',
	receivedAt,
	sourceType: 'purchase_invoice',
	sourceNumber: `PE/${id}`,
	purchaseInvoiceId: null,
	sourceLineId: null,
	quantityReceived: remaining,
	quantityRemaining: remaining,
	unitCostINR,
	inputTaxRatePct: 5,
	...(locationId === undefined ? {} : { locationId }),
});
// The oldest pieces sit at Agartala; Barasat (the default) has a layer placed before locations and one of its own.
const open = [
	layer('lay_aga', '2026-01-01T00:00:00.000Z', 3, 100, 'loc_aga'),
	layer('lay_unplaced', '2026-02-01T00:00:00.000Z', 1, 200),
	layer('lay_main', '2026-03-01T00:00:00.000Z', 4, 300, 'loc_main'),
];

function writerWith(locations: { list: () => Promise<unknown[]> } | null) {
	const moves: Record<string, unknown>[] = [];
	const created: Record<string, unknown>[] = [];
	const writer = new StockWriter(
		{
			items: async () => new Map([['var_1', fact]]),
			openLayers: async () => open,
			layersOf: async () => open,
		} as never,
		{
			consumeLayer: async () => undefined,
			move: async (movement: { quantityDelta: number; heldDelta: number }) => {
				moves.push(movement);
				return { onHandAfter: 8 + movement.quantityDelta, heldAfter: movement.heldDelta };
			},
		} as never,
		{ createLayer: async (row: Record<string, unknown>) => void created.push(row) } as never,
		{ findById: async () => null, save: async () => undefined } as never,
		locations as never,
	);
	return { writer, moves, created };
}

const change = (over: Partial<StockChange> = {}): StockChange => ({
	variantId: 'var_1',
	action: 'remove',
	quantity: 2,
	reasonCode: 'damage',
	holdReason: null,
	holdId: null,
	note: 'Stained.',
	referenceType: 'stock_adjustment',
	referenceId: 'adj_1',
	referenceNumber: 'SA/1',
	actor: 'adm_1',
	approver: 'adm_1',
	source: 'manual_adjustment',
	...over,
});

describe('the stock writer at a location', () => {
	const places = { list: async () => [MAIN, AGARTALA] };

	it('writes off the oldest pieces where the write-off happens, never another location’s', async () => {
		const { writer, moves } = writerWith(places);
		const aga = await writer.apply(change({ locationId: 'loc_aga' }), {});
		expect([aga.valueINR, aga.locationId, aga.layers.map((l) => l.source)]).toEqual([
			200,
			'loc_aga',
			['PE/lay_aga'],
		]);
		// No place named: the default stock location, whose unplaced layer is its own and the oldest there.
		const main = await writer.apply(change(), {});
		expect([main.valueINR, main.locationId, main.layers.map((l) => l.source)]).toEqual([
			500,
			'loc_main',
			['PE/lay_unplaced', 'PE/lay_main'],
		]);
		expect(moves.map((move) => move['locationId'])).toEqual(['loc_aga', 'loc_main']);
	});

	it('brings found pieces in where they were found', async () => {
		const { writer, created, moves } = writerWith(places);
		await writer.apply(
			change({ action: 'add', reasonCode: 'manual_recount_correction', locationId: 'loc_aga' }),
			{},
		);
		expect(created[0]).toMatchObject({ locationId: 'loc_aga', quantityReceived: 2 });
		expect(moves[0]).toMatchObject({ locationId: 'loc_aga', quantityDelta: 2 });
	});

	it('without the locations kept, leaves stock unplaced and draws every unplaced layer as before', async () => {
		const { writer, moves, created } = writerWith(null);
		expect(await writer.placeOf(null)).toBeNull();
		expect(await writer.placeOf('loc_aga')).toBe('loc_aga');
		expect((await writer.layersAt(open, null)).map((l) => l.id)).toEqual(['lay_unplaced']);
		await writer.apply(change({ action: 'add', reasonCode: 'manual_recount_correction' }), {});
		expect(moves[0]).not.toHaveProperty('locationId');
		expect(created[0]).toMatchObject({ locationId: null });
	});
});

describe('a write-off’s place and its books', () => {
	const stockFact = {
		...fact,
		title: { en: 'Saree' },
		optionsLabel: '',
		galleryAssetId: null,
		onHand: 8,
		held: 0,
		reserved: 0,
		tracked: true,
	};

	function service(places: ReturnType<typeof purchasePlaces> | null) {
		const writer = {
			facts: vi.fn(async () => stockFact),
			// §2 (part 2): the change is judged on the location's own share; here every place holds all 8.
			stockAt: vi.fn(async () => ({ onHand: 8, held: 0, reserved: 0 })),
			valueOf: vi.fn(async (_f: unknown, quantity: number, locationId: string | null) => ({
				parts: [],
				valueINR: quantity * 100,
				breakdown: `${quantity} at ${locationId}`,
				layers: [],
			})),
			apply: vi.fn(async (c: StockChange) => ({
				onHandBefore: 8,
				heldBefore: 0,
				onHandAfter: 6,
				heldAfter: 0,
				valueINR: 200,
				breakdown: '',
				holdId: null,
				layers: [],
				locationId: c.locationId ?? 'loc_main',
			})),
		};
		const saved: Record<string, unknown>[] = [];
		const books = {
			number: vi.fn(async () => 'SA/1'),
			posted: vi.fn(async (_adjustment: unknown) => ({
				number: 'SA/1',
				outcome: 'writtenOff',
				itcReversedINR: 10,
				journalNumber: 'JV/1',
			})),
			preview: vi.fn(async () => ({ number: 'SA/1', itcINR: 10, journalNumber: 'JV/1' })),
		};
		const stock = new StockService(
			{} as never,
			{ findById: async () => null } as never,
			{
				findByRequestKey: async () => null,
				save: async (row: Record<string, unknown>) => void saved.push(row),
			} as never,
			{} as never,
			{} as never,
			writer as never,
			{
				nameOf: async () => 'Rina',
				thumbnails: async () => new Map(),
				inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}),
				record: async () => undefined,
			} as never,
			books as never,
			places,
		);
		return { stock, writer, saved, books };
	}
	const write = (over: Record<string, unknown> = {}) =>
		({
			variantId: 'var_1',
			action: 'remove',
			quantity: 2,
			reasonCode: 'damage',
			holdReason: null,
			holdId: null,
			note: 'Stained in the rain',
			photoAssetIds: [],
			requestKey: 'wo-key-0001',
			locationId: null,
			...over,
		}) as never;
	const owner = { userId: 'adm_1', permissions: ['stock.approve', 'stock.cost'] } as never;
	const staff = { userId: 'adm_2', permissions: [] } as never;

	it('happens at the place named (one in reach) and is booked there, never at one nobody chose', async () => {
		const at = service(purchasePlaces({ locations: [MAIN, AGARTALA], scope: { current: 'loc_aga' } }));
		// The header's location is not a choice: the change itself says where.
		await expect(at.stock.adjust(write(), owner)).rejects.toMatchObject({
			response: { message: 'location_needed' },
		});
		await at.stock.adjust(write({ locationId: 'loc_aga' }), owner);
		expect(at.writer.apply.mock.calls[0]?.[0]).toMatchObject({ locationId: 'loc_aga' });
		expect(at.books.posted.mock.calls[0]?.[0]).toMatchObject({ locationId: 'loc_aga' });
		expect(at.saved[0]).toMatchObject({ locationId: 'loc_aga', status: 'applied' });
		const named = service(purchasePlaces({ locations: [MAIN, AGARTALA] }));
		expect((await named.stock.preview(write({ locationId: 'loc_main' }), owner)).costBreakdown).toBe(
			'2 at loc_main',
		);
		// A preview with no one signed in (the kiosk) is checked as a step the system takes.
		expect((await named.stock.preview(write({ locationId: 'loc_aga' }), undefined)).refusal).toBeNull();
		const fenced = service(
			purchasePlaces({ locations: [MAIN, AGARTALA], scope: { all: false, ids: ['loc_main'] } }),
		);
		await expect(fenced.stock.adjust(write({ locationId: 'loc_aga' }), owner)).rejects.toMatchObject({
			response: { message: 'location_out_of_scope' },
		});
	});

	it('waits for approval with its place kept; without the locations kept, as written', async () => {
		const fenced = service(
			purchasePlaces({ locations: [MAIN, AGARTALA], scope: { all: false, ids: ['loc_aga'] } }),
		);
		const asked = await fenced.stock.adjust(write({ locationId: 'loc_aga' }), staff);
		expect(asked.request).toMatchObject({ status: 'pending', locationId: 'loc_aga' });
		const bare = service(null);
		await bare.stock.adjust(write({ locationId: 'loc_x' }), owner);
		expect(bare.writer.apply.mock.calls[0]?.[0]).toMatchObject({ locationId: 'loc_x' });
	});

	it('is approved where it was asked for, and a request from before locations at the default place', async () => {
		const posted: unknown[] = [];
		const apply = vi.fn(async (c: StockChange) => ({
			onHandBefore: 8,
			onHandAfter: 6,
			heldBefore: 0,
			heldAfter: 0,
			valueINR: 200,
			breakdown: '',
			holdId: null,
			layers: [],
			locationId: c.locationId ?? 'loc_main',
		}));
		const approvals = (found: Record<string, unknown>) =>
			new StockApprovalsService(
				{ findById: async () => found, save: async () => undefined, claim: async () => true } as never,
				{
					facts: async () => ({ ...stockFact, held: 0 }),
					holdById: async () => null,
					placeOf: async (id: string | null | undefined) => id ?? 'loc_main',
					stockAt: async () => ({ onHand: 8, held: 0, reserved: 0 }),
					apply,
				} as never,
				{} as never,
				{
					nameOf: async () => 'Asha',
					inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}),
					record: async () => undefined,
				} as never,
				{
					number: async () => 'SA/2',
					posted: async (adjustment: unknown) => (
						posted.push(adjustment),
						{ number: 'SA/2', journalNumber: 'JV/2' }
					),
				} as never,
			);
		const asked = {
			id: 'adj_9',
			kind: 'adjustment',
			variantId: 'var_1',
			action: 'remove',
			quantity: 2,
			reasonCode: 'damage',
			holdId: null,
			note: 'x',
			status: 'pending',
			requestedBy: 'adm_2',
		};
		await approvals({ ...asked, locationId: 'loc_aga' }).approve('adj_9', owner);
		await approvals(asked).approve('adj_9', owner);
		expect(apply.mock.calls.map(([c]) => c.locationId)).toEqual(['loc_aga', 'loc_main']);
		expect(posted.map((p) => (p as { locationId: string }).locationId)).toEqual(['loc_aga', 'loc_main']);
	});

	it('is reversed where the original changed the stock', async () => {
		const original = {
			id: 'adj_1',
			kind: 'adjustment',
			variantId: 'var_1',
			action: 'remove',
			quantity: 2,
			reasonCode: 'damage',
			status: 'applied',
			number: 'SA/1',
			valueAtCostINR: 200,
			locationId: 'loc_aga',
		};
		const apply = vi.fn(async (c: StockChange) => ({
			onHandBefore: 6,
			onHandAfter: 8,
			valueINR: 200,
			breakdown: '',
			layers: [],
			locationId: c.locationId ?? 'loc_main',
		}));
		const saved: Record<string, unknown>[] = [];
		const pages = (found: Record<string, unknown>) =>
			new StockAdjustmentPages(
				{
					findById: async () => found,
					save: async (row: Record<string, unknown>) => void saved.push(row),
					claim: async () => true,
				} as never,
				{ facts: async () => fact, apply } as never,
				{
					nameOf: async () => 'Moulik',
					inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}),
					record: async () => undefined,
				} as never,
				{ reversed: async () => ({ number: 'SA/3', journalNumber: 'JV/3' }) } as never,
				{ isSuperAdmin: async () => true } as never,
				{} as never,
			);
		await pages(original).reverse('adj_1', { reason: 'Found them' } as never, owner);
		await pages({ ...original, locationId: undefined }).reverse('adj_1', { reason: 'Found them' } as never, owner);
		expect(apply.mock.calls.map(([c]) => c.locationId)).toEqual(['loc_aga', null]);
		expect(saved.filter((row) => row['reverses']).map((row) => row['locationId'])).toEqual(['loc_aga', 'loc_main']);
	});

	it('hands its place to the books, and none for one made before', async () => {
		const stockAdjusted = vi.fn(async (_adjustment: unknown) => ({ journalNumber: 'JV/1', itcINR: null }));
		const adjustmentBooks = new StockAdjustmentBooks(
			{ issue: async () => 'SA/1', preview: async () => 'SA/1' } as never,
			{ stockAdjusted } as never,
			hsnRateTemplates,
		);
		const base = {
			id: 'adj_1',
			action: 'add' as const,
			quantity: 1,
			reasonCode: null,
			outcome: null,
			hsnCode: null,
			valueINR: 0,
		};
		await adjustmentBooks.posted({ ...base, locationId: 'loc_aga' }, 'SA/1', {} as never, null);
		await adjustmentBooks.posted(base, 'SA/1', {} as never, null);
		expect(stockAdjusted.mock.calls.map(([a]) => (a as { locationId: string | null }).locationId)).toEqual([
			'loc_aga',
			null,
		]);
	});
});
