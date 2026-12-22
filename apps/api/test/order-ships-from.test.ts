import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { afterTransferPlan, OrderShipsFromService } from '../src/routing/order-ships-from.service';

const saree = (lineId: string, variationId: string, over: Record<string, unknown> = {}) => ({
	lineId,
	productId: `p_${lineId}`,
	variationId,
	title: { en: lineId === 'a' ? 'Teal Paithani Weave Saree' : 'Blush Pink Georgette Saree' },
	sku: lineId === 'a' ? 'PAIT-TEA-04' : 'GEOR-PNK-05',
	quantity: 1,
	unitPriceINR: 1,
	unitPricePaid: 1,
	lineTotalINR: 1,
	lineTotalPaid: 1,
	held: true,
	...over,
});
const order = (patch: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-189027',
		currency: 'INR',
		status: 'placed',
		lines: [saree('a', 'v1')],
		subtotalINR: 1,
		subtotalPaid: 1,
		totalINR: 1,
		totalPaid: 1,
		...patch,
	});
const row = (variantId: string, locationId: string, onHand: number, reserved = 0) => ({
	variantId,
	productId: 'p',
	locationId,
	onHand,
	held: 0,
	reserved,
	updatedAt: null,
});
const place = (id: string, name: string, createdAt: string, over: Record<string, unknown> = {}) => ({
	id,
	name,
	shortCode: id.slice(4, 7).toUpperCase(),
	active: true,
	warehouse: true,
	shipsOnline: true,
	createdAt,
	...over,
});
const PLACES = [
	place('loc_bar', 'Barasat warehouse', '2026-11-01T00:00:00.000Z'),
	place('loc_mad', 'Madhyamgram shop', '2026-11-02T00:00:00.000Z'),
	place('loc_old', 'Old godown', '2026-11-03T00:00:00.000Z', { active: false }),
];

type Setup = {
	scope?: { all: boolean; ids: string[] };
	stock?: ReturnType<typeof row>[];
	transfers?: boolean;
};
const setup = (current: Order, options: Setup = {}) => {
	const calls: string[] = [];
	const asked: unknown[] = [];
	let saved: Order | null = null;
	const where = (o: Order) =>
		o.lines.map((l) => `${l.lineId}@${l.fromLocationId ?? o.shipsFromLocationId ?? 'default'}`).join(',');
	const service = new OrderShipsFromService(
		{
			findById: async () => current,
			update: async (next: Order) => ((saved = next), next),
		} as never,
		{
			locationStock: async () =>
				options.stock ?? [row('v1', 'loc_bar', 1, 1), row('v1', 'loc_mad', 4), row('v2', 'loc_mad', 2)],
		} as never,
		{ list: async () => PLACES } as never,
		{ withTransaction: (work: (c: object) => Promise<unknown>) => work({}) } as never,
		{ append: async () => undefined } as never,
		{
			variantIdOf: async (l: { variationId: string }) => l.variationId,
			routingLines: async (o: Order) =>
				o.lines.map((l) => ({
					key: l.lineId as string,
					variantId: l.variationId as string,
					quantity: l.quantity,
				})),
			nearOf: async () => [],
			release: async (o: Order) => void calls.push(`release ${where(o)}`),
			reserve: async (o: Order) => void calls.push(`reserve ${where(o)}`),
		} as never,
		{ get: async () => ({ mode: 'auto' }) } as never,
		{ scope: async () => options.scope ?? { all: true, ids: [] } } as never,
		options.transfers === false ? null : ({ request: async (w: unknown) => void asked.push(w) } as never),
	);
	return { service, calls, asked, saved: () => saved };
};
const write = (over: Record<string, unknown>) =>
	({ locationId: null, afterTransfer: false, revision: 0, reason: '', ...over }) as never;
const OWNER = { userId: 'adm_1', permissions: ['order.edit', 'transfer.create'] } as never;

describe('ships from and Assign location (accounts brief M1; Order to Invoice brief, approved 22 Dec 2026)', () => {
	it('shows each piece’s free stock at each shipping place, and where it goes from', async () => {
		const view = await setup(order({ shipsFromLocationId: 'loc_bar' })).service.view('ord_1', undefined);
		expect(view).toMatchObject({
			current: 'loc_bar',
			open: true,
			split: false,
			splitByHand: false,
			afterTransfer: null,
		});
		// Barasat's one reserved piece is this order's own: free for it. A closed place is not listed.
		expect(view.locations.map((l) => l.id)).toEqual(['loc_bar', 'loc_mad']);
		expect(view.lines[0]).toMatchObject({ free: { loc_bar: 1, loc_mad: 4 }, goesFrom: 'loc_bar' });
		expect(view.suggestion).toEqual({ places: ['loc_bar'], lines: { a: 'loc_bar' } });
	});

	it('offers a waiting order the split worked out, and "after a transfer" from the place with most pieces', async () => {
		const waiting = order({ lines: [saree('a', 'v1'), saree('b', 'v2', { held: false })] });
		const stock = [row('v1', 'loc_bar', 4), row('v2', 'loc_mad', 2)];
		const view = await setup(waiting, { stock }).service.view('ord_1', undefined);
		expect(view).toMatchObject({ current: null, split: false });
		expect(view.lines.map((l) => l.goesFrom)).toEqual([null, null]);
		expect(view.suggestion).toEqual({ places: ['loc_bar', 'loc_mad'], lines: { a: 'loc_bar', b: 'loc_mad' } });
		expect(view.afterTransfer).toEqual({
			locationId: 'loc_bar',
			asks: [{ lineId: 'b', fromLocationId: 'loc_mad', quantity: 1 }],
		});
	});

	it('moves the order and its held pieces in one step, and writes who moved it from where to where', async () => {
		const { service, calls, saved } = setup(order({ shipsFromLocationId: 'loc_bar' }));
		await service.assign('ord_1', write({ locationId: 'loc_mad', reason: 'Barasat is closed today' }), OWNER);
		expect(calls).toEqual(['release a@loc_bar', 'reserve a@loc_mad']);
		expect(saved()?.shipsFromLocationId).toBe('loc_mad');
		expect(saved()?.history.at(-1)).toMatchObject({
			kind: 'shipsFrom',
			by: 'adm_1',
			from: 'Barasat warehouse',
			to: 'Madhyamgram shop',
			comment: 'Barasat is closed today',
			detail: { split: false, afterTransfer: false },
		});
	});

	it('splits into two parcels from two places, each line kept where it goes from', async () => {
		const two = order({ shipsFromLocationId: 'loc_bar', lines: [saree('a', 'v1'), saree('b', 'v2')] });
		const { service, calls, saved } = setup(two);
		await service.assign('ord_1', write({ lines: { a: 'loc_bar', b: 'loc_mad' } }), undefined);
		expect(calls).toEqual(['release a@loc_bar,b@loc_bar', 'reserve a@loc_bar,b@loc_mad']);
		expect(saved()?.shipsFromLocationId).toBe('loc_bar');
		expect(saved()?.history.at(-1)).toMatchObject({
			from: 'Barasat warehouse',
			to: 'Barasat warehouse + Madhyamgram shop',
			detail: { split: true },
		});
		const after = await setup(saved() as Order).service.view('ord_1', undefined);
		expect(after).toMatchObject({ split: true, splitByHand: true });
		expect(after.lines.map((l) => l.goesFrom)).toEqual(['loc_bar', 'loc_mad']);
		// The same split again changes nothing; a split naming one place only goes from that place.
		const same = saved() as Order;
		expect(
			await setup(same).service.assign('ord_1', write({ lines: { a: 'loc_bar', b: 'loc_mad' } }), undefined),
		).toBe(same);
		const back = setup(same);
		await back.service.assign('ord_1', write({ lines: { a: 'loc_mad', b: 'loc_mad' } }), undefined);
		expect(back.saved()?.lines.map((l) => l.fromLocationId)).toEqual([null, null]);
		expect(back.saved()?.shipsFromLocationId).toBe('loc_mad');
		await expect(
			setup(two).service.assign('ord_1', write({ lines: { a: 'loc_bar' } }), undefined),
		).rejects.toMatchObject({ message: 'ships_from_line_missing' });
		await expect(
			setup(two).service.assign('ord_1', write({ lines: { a: 'loc_bar', b: 'loc_old' } }), undefined),
		).rejects.toMatchObject({ message: 'location_cannot_ship' });
	});

	it('sends from one place after asking the other for its missing piece, with Transfers rights only', async () => {
		const waiting = order({ lines: [saree('a', 'v1'), saree('b', 'v2', { held: false })] });
		const stock = [row('v1', 'loc_bar', 4), row('v2', 'loc_mad', 2)];
		const ok = setup(waiting, { stock });
		await ok.service.assign('ord_1', write({ locationId: 'loc_bar', afterTransfer: true }), OWNER);
		expect(ok.asked).toEqual([
			{
				fromLocationId: 'loc_mad',
				toLocationId: 'loc_bar',
				lines: [{ variantId: 'v2', quantity: 1 }],
				neededBy: null,
				forOrderId: 'ord_1',
				note: 'Order ST-2612-189027',
			},
		]);
		expect(ok.saved()?.history.at(-1)).toMatchObject({ to: 'Barasat warehouse', detail: { afterTransfer: true } });
		const staff = { userId: 'adm_2', permissions: ['order.edit'] } as never;
		await expect(
			setup(waiting, { stock }).service.assign(
				'ord_1',
				write({ locationId: 'loc_bar', afterTransfer: true }),
				staff,
			),
		).rejects.toMatchObject({ message: 'transfer_not_allowed' });
		await expect(
			setup(waiting, { stock, transfers: false }).service.assign(
				'ord_1',
				write({ locationId: 'loc_bar', afterTransfer: true }),
				OWNER,
			),
		).rejects.toBeInstanceOf(ForbiddenException);
		await expect(
			setup(waiting, { stock }).service.assign(
				'ord_1',
				write({ locationId: 'loc_mad', afterTransfer: true }),
				OWNER,
			),
		).rejects.toMatchObject({ message: 'after_transfer_not_possible' });
		await expect(
			setup(order({ shipsFromLocationId: 'loc_bar' })).service.assign(
				'ord_1',
				write({ locationId: 'loc_bar', afterTransfer: true }),
				OWNER,
			),
		).rejects.toMatchObject({ message: 'after_transfer_not_possible' });
	});

	it('refuses a shipped order and a place outside the person’s own', async () => {
		await expect(
			setup(order({ status: 'shipped' })).service.assign('ord_1', write({ locationId: 'loc_mad' }), undefined),
		).rejects.toBeInstanceOf(BadRequestException);
		const staff = setup(order({ shipsFromLocationId: 'loc_bar' }), { scope: { all: false, ids: ['loc_bar'] } });
		await expect(staff.service.assign('ord_1', write({ locationId: 'loc_mad' }), undefined)).rejects.toBeInstanceOf(
			ForbiddenException,
		);
		// Someone who works at Barasat may hand its order back to Not assigned.
		await staff.service.assign('ord_1', write({ reason: 'Short of the saree' }), undefined);
		expect(staff.saved()?.shipsFromLocationId).toBeNull();
		expect(staff.saved()?.history.at(-1)).toMatchObject({ from: 'Barasat warehouse', to: null });
	});

	it('names a place that has since gone by its id in the history', async () => {
		const gone = setup(order({ shipsFromLocationId: 'loc_gone' }));
		await gone.service.assign('ord_1', write({ locationId: 'loc_mad' }), undefined);
		expect(gone.saved()?.history.at(-1)).toMatchObject({ from: 'loc_gone', to: 'Madhyamgram shop' });
	});
});

describe('the "after a transfer" plan', () => {
	const lines = [
		{ lineId: 'a', variantId: 'v1', quantity: 3 },
		{ lineId: 'b', variantId: 'v1', quantity: 1 },
	];
	it('asks a line’s missing pieces from several places, and gives up when a piece is nowhere free', () => {
		const free = (stock: Record<string, number>) => (variantId: string, locationId: string) =>
			stock[`${locationId}|${variantId}`] ?? 0;
		expect(
			afterTransferPlan(lines, free({ 'bar|v1': 1, 'mad|v1': 1, 'gar|v1': 5 }), ['bar', 'mad', 'gar'], 'bar'),
		).toEqual({
			locationId: 'bar',
			asks: [
				{ lineId: 'a', fromLocationId: 'mad', quantity: 1 },
				{ lineId: 'a', fromLocationId: 'gar', quantity: 1 },
				{ lineId: 'b', fromLocationId: 'gar', quantity: 1 },
			],
		});
		expect(afterTransferPlan(lines, free({ 'bar|v1': 1 }), ['bar', 'mad'], 'bar')).toBeNull();
		expect(afterTransferPlan(lines, free({ 'bar|v1': 9 }), ['bar'], 'bar')).toBeNull();
		expect(afterTransferPlan(lines, free({}), ['bar'], undefined)).toBeNull();
	});
});
