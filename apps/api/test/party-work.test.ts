import { Location, Order, type PurchaseOrder } from '@saha-textile/contracts';
import { type OpenWork, type PartyOnRecord, StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PartyWorkService } from '../src/details/party-work.service';

/**
 * The open work of a business or a supplier that changed its details ("When a detail changes", approved 31 Dec 2026,
 * pictures 6 and 7): which orders' tax becomes IGST, which of them take the new details, and what the drafts left out and
 * an order the supplier already has go out with.
 */
const AT = '2027-01-02T06:00:00.000Z';
const MADE = '2026-04-01T05:00:00.000Z';
const STEP = { session: 'tx' } as never;
const party = (legalName: string, stateCode: string, line: string): PartyOnRecord => ({
	legalName,
	gstin: null,
	pan: null,
	stateCode,
	stateName: stateCode,
	address: { line, city: 'Kolkata', pin: '700004' },
	phone: null,
	email: null,
});
const WAS = party('Nila Traders', '19', '12 Example Street');
const IS = party('Nila Traders LLP', '10', '9 Example Lane');
const REGISTERED: PartyOnRecord = { ...WAS, gstin: '19AAPFN4821K1Z5' };

const place = (id: string, stateCode: string) =>
	Location.parse({
		id,
		name: id,
		shortCode: id.toUpperCase(),
		warehouse: true,
		stateCode,
		createdAt: MADE,
		updatedAt: MADE,
	});
const address = (line1: string, gstStateCode: string | null = '19') => ({
	...{ fullName: 'Nila Traders', line1, city: 'Kolkata', state: 'West Bengal', gstStateCode },
	...{ postalCode: '700004', country: 'India', countryCode: 'IN' },
});
const order = (id: string, more: object = {}) =>
	Order.parse({
		...{ id, orderNumber: `ORD-${id}`, currency: 'INR', lines: [], subtotalINR: 0, subtotalPaid: 0 },
		...{ totalINR: 0, totalPaid: 0, channel: 'admin', status: 'placed', revision: 4 },
		buyer: { kind: 'business', businessId: 'biz_1', name: 'Nila Traders' },
		addresses: { billing: address('12 Example Street'), delivery: address('12 Example Street') },
		...more,
	});
const paper = (id: string, more: object = {}) =>
	({ id, version: 2, supplierName: 'Nila Traders', ...more }) as unknown as PurchaseOrder;
const row = (kind: OpenWork['kind'], id: string, number: string | null = `NO-${id}`): OpenWork => ({
	...{ kind, id, number, day: '2026-12-20', amountINR: 100 },
});

function setup(
	found: {
		work?: OpenWork[];
		sent?: OpenWork[];
		orders?: Order[];
		papers?: PurchaseOrder[];
		places?: Location[];
	} = {},
) {
	const orders = new Map((found.orders ?? []).map((one) => [one.id, one]));
	const papers = new Map((found.papers ?? []).map((one) => [one.id, one]));
	const store = () => ({
		findById: vi.fn(async (id: string) => papers.get(id) ?? null),
		save: vi.fn(async (_paper: unknown, version: number | null) => (version ?? 0) + 1),
	});
	const [purchaseOrders, purchaseReturns] = [store(), store()];
	const shopOrders = {
		findById: vi.fn(async (id: string) => orders.get(id) ?? null),
		update: vi.fn(async (next: Order) => next),
	};
	const openWork = vi.fn(async () => ({ work: found.work ?? [], sent: found.sent ?? [] }));
	const service = new PartyWorkService(
		{ openWork },
		shopOrders,
		purchaseOrders,
		purchaseReturns as never,
		{ list: async () => found.places ?? [place('hat', '19')] },
		{ getSettings: async () => null },
	);
	const settle = (change: Partial<Record<'take' | 'leave' | 'sendAgain', string[]>>) =>
		service.settle(
			'biz_1',
			{ was: WAS, is: IS, change: { take: [], leave: [], sendAgain: [], ...change }, by: 'usr_1', at: AT },
			STEP,
		);
	return { service, shopOrders, purchaseOrders, purchaseReturns, openWork, settle };
}

describe('the open work the window lists', () => {
	it('is asked for only while there is some', async () => {
		expect(await setup().service.any('biz_1', STEP)).toBe(false);
		const { service, openWork } = setup({ work: [row('order', 'a')] });
		expect(await service.any('biz_1', STEP)).toBe(true);
		expect(openWork).toHaveBeenCalledWith('biz_1', STEP);
	});

	it('marks the orders whose tax becomes IGST with the new State', async () => {
		const gone = row('order', 'gone');
		const { service, shopOrders } = setup({
			work: [...['near', 'far', 'else', 'bare'].map((id) => row('order', id)), gone, row('purchaseOrder', 'po')],
			sent: [row('purchaseOrder', 'sent')],
			orders: [
				order('near'),
				// Sent from another State already: its tax is IGST today.
				order('far', { shipsFromLocationId: 'pat' }),
				// Billed somewhere else than the registered address: it stays there.
				order('else', {
					addresses: { billing: address('4 Example Road'), delivery: address('4 Example Road') },
				}),
				order('bare', { addresses: undefined }),
			],
			places: [place('hat', '19'), place('pat', '10')],
		});
		const marked = async (stateCode?: string, registered?: boolean, was = REGISTERED) => {
			const { work, sent } = await service.list('biz_1', was, { stateCode, registered });
			expect(sent).toMatchObject([{ id: 'sent', igst: false }]);
			return work.filter((one) => one.igst).map((one) => one.id);
		};
		expect(await marked()).toEqual([]);
		expect(await marked('19')).toEqual([]);
		expect(shopOrders.findById).not.toHaveBeenCalled();
		expect(await marked('10')).toEqual(['near']);
		// Without a GSTIN it is charged by where its goods go, which the move doesn't change; with its first one it is not.
		expect(await marked('10', false)).toEqual([]);
		expect(await marked('10', undefined, WAS)).toEqual([]);
		expect(await marked('10', true, WAS)).toEqual(['near']);
	});

	it('marks none while no location says from where the goods go', async () => {
		const found = { work: [row('order', 'near')], orders: [order('near')], places: [] };
		const { work } = await setup(found).service.list('biz_1', REGISTERED, { stateCode: '10' });
		expect(work).toMatchObject([{ igst: false }]);
	});
});

describe('the open work once the details are saved', () => {
	it('gives a ticked order the new details over the copy it read, and leaves the others', async () => {
		const { settle, shopOrders } = setup({
			work: ['a', 'b', 'gone'].map((id) => row('order', id)),
			orders: [order('a'), order('b'), order('c')],
		});
		// The one that got its invoice since the window was opened is no open work any more.
		expect(await settle({ take: ['a', 'gone', 'c'] })).toEqual({ took: ['ORD-a'] });
		expect(shopOrders.update).toHaveBeenCalledOnce();
		expect(shopOrders.update).toHaveBeenCalledWith(
			expect.objectContaining({
				id: 'a',
				buyer: expect.objectContaining({ name: 'Nila Traders LLP' }),
				buyerBefore: [expect.objectContaining({ name: 'Nila Traders', until: AT })],
				updatedAt: AT,
			}),
			4,
			STEP,
		);
		const first = setup({ work: [row('order', 'a')], orders: [order('a', { revision: undefined })] });
		await first.settle({ take: ['a'] });
		expect(first.shopOrders.update).toHaveBeenCalledWith(expect.anything(), 0, STEP);
	});

	it('stops with the whole save when an order was changed meanwhile', async () => {
		const { settle, shopOrders } = setup({ work: [row('order', 'a')], orders: [order('a')] });
		shopOrders.update.mockRejectedValueOnce(new StaleRevisionError('order', 'a'));
		await expect(settle({ take: ['a'] })).rejects.toThrow(StaleRevisionError);
	});

	it('keeps the details from before on a draft left out, and today’s on every other', async () => {
		const left = { legalName: 'Nila & Co', copied: 'beforeChange' };
		const { settle, purchaseOrders, purchaseReturns } = setup({
			work: [
				row('purchaseOrder', 'po1'),
				row('purchaseOrder', 'po2'),
				row('purchaseOrder', 'po3'),
				row('purchaseReturn', 'pr1', null),
				row('purchaseReturn', 'gone', null),
			],
			papers: [
				paper('po1', { supplierOnPaper: left }),
				paper('po2'),
				paper('po3', { supplierOnPaper: left }),
				paper('pr1'),
			],
		});
		const done = await settle({ take: ['po1'], leave: ['po2', 'po3', 'pr1'] });
		expect(done).toEqual({ took: ['NO-po1', 'gone'], kept: ['NO-po2', 'NO-po3', 'pr1'] });
		const saved = purchaseOrders.save.mock.calls.map(([one]) => one);
		expect(saved).toMatchObject([
			{ id: 'po1', supplierOnPaper: null, supplierName: 'Nila Traders LLP', updatedBy: 'usr_1' },
			{ supplierOnPaper: { legalName: 'Nila Traders', copied: 'beforeChange' }, supplierName: 'Nila Traders' },
			// Left out of an earlier change too: it keeps what it was to go out with.
			{ supplierOnPaper: left },
		]);
		expect(purchaseReturns.save).toHaveBeenCalledOnce();
		expect(purchaseReturns.save).toHaveBeenCalledWith(expect.objectContaining({ id: 'pr1' }), 2, STEP);
	});

	it('marks a ticked order the supplier already has, and changes nothing on it', async () => {
		const held = { legalName: 'Nila Traders', copied: 'atIssue' };
		const { settle, purchaseOrders } = setup({
			sent: [row('purchaseOrder', 'po1'), row('purchaseOrder', 'po2', null), row('purchaseOrder', 'po3')],
			papers: [paper('po1', { supplierOnPaper: held }), paper('po2')],
		});
		expect(await settle({ sendAgain: ['po1', 'po2'] })).toEqual({ toSendAgain: ['NO-po1', 'po2'] });
		expect(purchaseOrders.save.mock.calls[0]).toEqual([
			{ ...paper('po1', { supplierOnPaper: held }), sendNewDetails: true, updatedAt: AT, updatedBy: 'usr_1' },
			2,
			STEP,
		]);
	});
});
