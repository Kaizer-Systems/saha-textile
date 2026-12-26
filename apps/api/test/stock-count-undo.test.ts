import type { AdjustmentRequest, StockCount } from '@saha-textile/contracts';
import { Reflector } from '@nestjs/core';
import { StockMovementRefusedError, countGainKey } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { StockCountUndoController, StockCountUndoService } from '../src/purchasing/stock-count-undo.service';

/**
 * Reversing a posted stock count: counts posted before their cost layers were kept, two presses at one moment, and a
 * count booked to a year that is still open (the whole of it runs on a real database in stock-count-reverse).
 */

const NOW = new Date('2026-11-24T06:00:00.000Z');
const refusal = (code: string) => ({ response: { message: code } });
const line = (variantId: string, difference: number, over: Record<string, unknown> = {}) => ({
	variantId,
	productId: `p_${variantId}`,
	sku: variantId.toUpperCase(),
	title: variantId,
	soldBy: 'piece',
	counted: 5,
	expected: 5 - difference,
	difference,
	valueINR: difference * 310,
	note: null,
	...over,
});
const count = (over: Record<string, unknown> = {}) =>
	({
		id: 'sc_1',
		number: 'SC/26-27/000004',
		label: 'Sarees',
		status: 'posted',
		startedAt: '2026-11-20T05:00:00.000Z',
		locationId: 'loc_main',
		lines: [line('v1', -2)],
		posting: null,
		yearEnd: null,
		totals: {
			skus: 1,
			differences: 1,
			netPieces: -2,
			netValueINR: -620,
			missingPieces: 2,
			foundPieces: 0,
			missingTenths: 0,
			foundTenths: 0,
		},
		updatedBy: null,
		version: 5,
		...over,
	}) as unknown as StockCount;

interface Options {
	/** What each read finds, one after another (the last again). */
	counts?: (StockCount | null)[];
	superAdmin?: boolean;
	/** The layers an item has now. */
	layers?: { id: string; sourceType: string; sourceNumber: string }[];
	/** The vouchers of the count, by the key they were posted under. */
	vouchers?: Record<string, { id: string; date: string; reversedById: string | null }>;
	yearEnd?: { year: string; closed: boolean } | null;
	saveError?: unknown;
	home?: string | null;
}
function build(options: Options = {}) {
	const reads = [...(options.counts ?? [count()])];
	const created: Record<string, unknown>[] = [];
	const released: Record<string, unknown>[] = [];
	const consumed: unknown[][] = [];
	const moves: Record<string, unknown>[] = [];
	const reversals: { id: string; date: string; step: boolean | undefined }[] = [];
	const records: AdjustmentRequest[] = [];
	const saved: StockCount[] = [];
	const texts: string[] = [];
	const number = vi.fn(async (_context: unknown, _at: Date) => 'SA/26-27/0009');
	const service = new StockCountUndoService(
		{
			findById: async () => (reads.length > 1 ? reads.shift() : reads[0]),
			save: async (next: StockCount) => {
				saved.push(next);
				return next.version + 1;
			},
		} as never,
		{
			save: async (request: AdjustmentRequest) => {
				if (options.saveError) throw options.saveError;
				records.push(request);
			},
		} as never,
		{ layersOf: async () => options.layers ?? [] } as never,
		{
			move: async (movement: Record<string, unknown>) => void moves.push(movement),
			consumeLayer: async (...args: unknown[]) => void consumed.push(args),
		} as never,
		{
			createLayer: async (layer: Record<string, unknown>) => void created.push(layer),
			releaseFifo: async (release: Record<string, unknown>) => void released.push(release),
		} as never,
		{
			placeOf: async (id: string | null) => id ?? (options.home === undefined ? 'loc_home' : options.home),
		} as never,
		{
			inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ tx: 1 }),
			guardStale: async <T>(work: () => Promise<T>) => work(),
			nameOf: async () => 'Rina',
			record: async (entry: { text: string }) => void texts.push(entry.text),
		} as never,
		{ number, inputTaxDay: async (from: string) => `${from} (open)` } as never,
		{
			isSuperAdmin: async () => options.superAdmin ?? true,
			voucherByKey: async (key: string) => options.vouchers?.[key] ?? null,
			reverseForDocument: async (
				id: string,
				write: { date: string },
				_context: unknown,
				_actor: string,
				_mayPost: boolean,
				step: { yearEndStep: boolean },
			) => {
				reversals.push({ id, date: write.date, step: step.yearEndStep });
				return { number: `JV/${id}` };
			},
		} as never,
		{ nearestYearEnd: async () => options.yearEnd ?? null } as never,
	);
	const reverse = () =>
		service.reverse('sc_1', { reason: 'Counted twice' }, { userId: 'adm_1', permissions: [] } as never, NOW);
	return { service, reverse, created, released, consumed, moves, reversals, records, saved, texts, number };
}

describe('reversing a count posted before its cost layers were kept', () => {
	it('puts missing pieces back at the cost they left at, on a layer of their own', async () => {
		const { reverse, created, released, moves, records, texts } = build();
		expect(await reverse()).toMatchObject({
			version: 6,
			reversal: {
				adjustmentNumber: 'SA/26-27/0009',
				journalNumbers: [],
				reason: 'Counted twice',
				byName: 'Rina',
			},
		});
		expect(created).toEqual([
			expect.objectContaining({
				variantId: 'v1',
				sourceType: 'manual_adjustment',
				sourceNumber: 'SA/26-27/0009',
				unitCostINR: 310,
				quantityReceived: 2,
				quantityRemaining: 2,
				locationId: 'loc_main',
			}),
		]);
		expect(released).toEqual([]);
		expect(moves).toEqual([
			expect.objectContaining({ quantityDelta: 2, on: '2026-11-24', locationId: 'loc_main' }),
		]);
		// Before the books were set up no entry was posted, so none is named.
		expect(records[0]).toMatchObject({
			quantity: 2,
			valueAtCostINR: 620,
			journalNumber: null,
			reverses: 'sc_1',
			locationId: 'loc_main',
		});
		expect(texts).toEqual([
			'Rina reversed count SC/26-27/000004 with SA/26-27/0009: 2 pieces put back. Reason: Counted twice.',
		]);
	});

	it('takes found pieces off the layer the count made, by its adjustment number, else its own', async () => {
		const layers = [
			{ id: 'lay_other', sourceType: 'manual_adjustment', sourceNumber: 'SA/26-27/0001' },
			{ id: 'lay_bill', sourceType: 'purchase_invoice', sourceNumber: 'SC/26-27/000004' },
			{ id: 'lay_own', sourceType: 'manual_adjustment', sourceNumber: 'SC/26-27/000004' },
			{ id: 'lay_adj', sourceType: 'manual_adjustment', sourceNumber: 'SA/26-27/0002' },
		];
		const found = { lines: [line('v1', 3)] };
		const plain = build({ counts: [count(found)], layers });
		await plain.reverse();
		expect(plain.consumed).toEqual([['lay_own', 3, { tx: 1 }, '2026-11-24']]);
		expect(plain.moves).toEqual([expect.objectContaining({ quantityDelta: -3, guardLocation: true })]);
		const numbered = build({
			counts: [count({ ...found, posting: { adjustmentNumber: 'SA/26-27/0002', locationId: 'loc_shop' } })],
			layers,
		});
		await numbered.reverse();
		expect(numbered.consumed[0]?.[0]).toBe('lay_adj');
		expect(numbered.moves[0]).toMatchObject({ locationId: 'loc_shop' });
		// Its layer is no longer there: the pieces moved on.
		await expect(build({ counts: [count(found)] }).reverse()).rejects.toMatchObject(
			refusal('stock_moved_meanwhile'),
		);
	});

	it('of every location is put back where stock has no place yet, with its value left out when it had none', async () => {
		const doc = count({ locationId: null, totals: { ...count().totals, netValueINR: null } });
		const { reverse, moves, records } = build({ counts: [doc], home: null });
		await reverse();
		expect(moves[0]).not.toHaveProperty('locationId');
		expect(records[0]).toMatchObject({ valueAtCostINR: null, locationId: null });
	});
});

describe('the words of a reversal', () => {
	it('say what went back and what was taken out, each in its own unit, leaving out what matched', async () => {
		const lines = [
			line('v1', -2),
			line('v2', 0),
			line('v3', 1),
			line('v4', -15, { soldBy: 'metre' }),
			line('v5', 0, { counted: null, difference: null }),
		];
		const posting = {
			adjustmentNumber: 'SA/26-27/0002',
			locationId: 'loc_main',
			layers: [
				{ variantId: 'v1', layerId: 'lay_1', quantity: 2 },
				{ variantId: 'v3', layerId: 'lay_3', quantity: 1 },
				{ variantId: 'v4', layerId: 'lay_4', quantity: 15 },
			],
		};
		const { reverse, texts, moves } = build({ counts: [count({ lines, posting })] });
		await reverse();
		expect(moves.map((move) => [move.variantId, move.quantityDelta])).toEqual([
			['v1', 2],
			['v3', -1],
			['v4', 15],
		]);
		expect(texts[0]).toBe(
			'Rina reversed count SC/26-27/000004 with SA/26-27/0009: 2 pieces and 1.5 m put back, 1 piece taken out. Reason: Counted twice.',
		);
	});
});

describe('a surplus that later bills took a part of', () => {
	it('gives back only what is left of it, says so, and turns the bill’s part of the gain round with it', async () => {
		// 3 were found over; a bill entered later brought 2 of them, so 1 is still the count's own.
		const took = {
			entryId: 'pe_1',
			number: 'PE/26-27/000007',
			units: 2,
			gainINR: 620,
			goodsOn: '2026-11-19',
			enteredOn: '2026-11-22',
		};
		const posting = {
			adjustmentNumber: 'SA/26-27/0002',
			locationId: 'loc_main',
			layers: [{ variantId: 'v1', layerId: 'lay_1', quantity: 3 }],
		};
		const { reverse, texts, moves, reversals } = build({
			counts: [count({ lines: [line('v1', 3, { cameWith: [took] })], posting })],
			vouchers: {
				'stockAdjustment:sc_1:v1': { id: 'jv_1', date: '2026-11-20', reversedById: null },
				[countGainKey('pe_1', 'sc_1')]: { id: 'jv_2', date: '2026-11-22', reversedById: null },
			},
		});
		await reverse();
		expect(moves.map((move) => [move.variantId, move.quantityDelta])).toEqual([['v1', -1]]);
		expect(reversals.map(({ id }) => id)).toEqual(['jv_1', 'jv_2']);
		expect(texts[0]).toBe(
			'Rina reversed count SC/26-27/000004 with SA/26-27/0009: 1 piece taken out, JV/jv_1, JV/jv_2. Reason: Counted twice.',
		);
	});
});

describe('what a reversal refuses', () => {
	it('anyone but the super admin, and a count that isn’t there', async () => {
		await expect(build({ superAdmin: false }).reverse()).rejects.toMatchObject(refusal('reverse_super_admin_only'));
		await expect(build({ counts: [null] }).reverse()).rejects.toThrow('Stock count not found');
	});

	it('a count not posted yet, and one that found no difference, before anything moves', async () => {
		for (const [over, code] of [
			[{ status: 'counting' }, 'count_not_posted'],
			[{ lines: [line('v1', 0)] }, 'count_changed_nothing'],
			[{ reversal: { adjustmentNumber: 'SA/26-27/0008' } }, 'count_already_reversed'],
		] as const) {
			const refused = build({ counts: [count(over)] });
			await expect(refused.reverse()).rejects.toMatchObject(refusal(code));
			expect([refused.moves, refused.saved, refused.number.mock.calls]).toEqual([[], [], []]);
		}
	});

	it('the second of two presses, whether it reads the first’s work or finds its key taken', async () => {
		const reversed = count({ reversal: { adjustmentNumber: 'SA/26-27/0008' } });
		const second = build({ counts: [count(), reversed] });
		await expect(second.reverse()).rejects.toMatchObject(refusal('count_already_reversed'));
		expect(second.moves).toEqual([]);
		const duplicate = Object.assign(new Error('E11000'), { code: 11000 });
		await expect(build({ saveError: duplicate }).reverse()).rejects.toMatchObject(
			refusal('count_already_reversed'),
		);
		const down = new Error('the database is away');
		await expect(build({ saveError: down }).reverse()).rejects.toBe(down);
		await expect(build({ saveError: new StockMovementRefusedError('v1') }).reverse()).rejects.toMatchObject(
			refusal('stock_moved_meanwhile'),
		);
	});
});

describe('the days a reversal is booked on', () => {
	const closing = (over: Record<string, unknown> = {}) =>
		count({
			yearEnd: { year: '2025-26', yearEnd: '2026-03-31', differencesTo: 'closing_year', mayPostLocked: false },
			...over,
		});
	const vouchers = {
		'stockAdjustment:sc_1:v1': { id: 'jv_1', date: '2026-03-31', reversedById: null },
		'stockAdjustment:sc_1:v1:itc': { id: 'jv_2', date: '2026-04-01', reversedById: null },
	};

	it('is the closing year’s last day while that year is open, its input tax on an open day from its entry’s', async () => {
		const { reverse, reversals, number, texts, records } = build({
			counts: [closing()],
			vouchers,
			yearEnd: { year: '2025-26', closed: false },
		});
		await reverse();
		expect(number.mock.calls[0]?.[1]).toEqual(new Date('2026-03-31T06:30:00.000Z'));
		expect(reversals).toEqual([
			{ id: 'jv_1', date: '2026-03-31', step: true },
			// The entry is dated after the closing day: the search starts from the entry.
			{ id: 'jv_2', date: '2026-04-01 (open)', step: false },
		]);
		expect(records[0]?.journalNumber).toBe('JV/jv_1');
		expect(texts[0]).toContain('2 pieces put back, JV/jv_1, JV/jv_2. Reason');
	});

	it('is today once that year is closed or another is, and an entry reversed on its own page stays', async () => {
		const own = {
			...vouchers,
			'stockAdjustment:sc_1:v1:itc': { id: 'jv_2', date: '2026-04-01', reversedById: 'jv_9' },
		};
		for (const yearEnd of [{ year: '2025-26', closed: true }, { year: '2026-27', closed: false }, null]) {
			const { reverse, reversals } = build({ counts: [closing()], vouchers: own, yearEnd });
			await reverse();
			expect(reversals).toEqual([{ id: 'jv_1', date: '2026-11-24', step: false }]);
		}
	});
});

describe('the route', () => {
	it('reverses, then shows the count as the reader may see it; only for those who approve stock', async () => {
		const undo = { reverse: vi.fn(async () => undefined) };
		const counts = { get: vi.fn(async () => 'the count') };
		const controller = new StockCountUndoController(undo as never, counts as never);
		const by = { userId: 'adm_1', permissions: [] } as never;
		const body = { reason: 'Counted twice' };
		expect(await controller.reverse('sc_1', body, by)).toBe('the count');
		expect(undo.reverse).toHaveBeenCalledWith('sc_1', body, by);
		expect(counts.get).toHaveBeenCalledWith('sc_1', by);
		expect(new Reflector().get(PERMISSIONS_KEY, StockCountUndoController.prototype.reverse)).toEqual([
			'stock.approve',
		]);
	});
});
