import { Reflector } from '@nestjs/core';
import { PurchaseReturn as PurchaseReturnSchema } from '@saha-textile/contracts';
import { StaleVersionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { PurchaseReturnUndoController } from '../src/purchasing/purchase-return-undo.controller';
import { PurchaseReturnUndoService } from '../src/purchasing/purchase-return-undo.service';
import { PurchasingModule } from '../src/purchasing/purchasing.module';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pr_problem_', 'pur_problem_');

/**
 * B7-ED5 (brief "Refunds, fees and draft entries", round 7): a sent purchase return with nothing settled, cancelled:
 * "The goods never left" or "Goods sent back by the supplier". DN/26-27/000001 as drawn: 2 × ST-SEQ-3141-3141-base
 * from PE/25-26/000009 sent from Kolkata warehouse on 22 Dec 2026, ₹1,800 + IGST ₹90 = ₹1,890, entry JV/26-27/000236.
 */

type Row = Record<string, unknown>;
const TODAY = '2026-12-22';
const SENT = '2026-12-22T00:04:00.000Z';

const line = (o: Row = {}): Row => ({
	lineId: 'prl_1',
	entryLineId: 'pel_1',
	productId: 'p_seq',
	variantId: 'v_seq',
	sku: 'ST-SEQ-3141-3141-base',
	title: 'Antique Gold Gota Patti Sequin Saree',
	optionsLabel: 'single',
	soldBy: 'piece',
	imageUrl: null,
	quantity: 2,
	unitCostINR: 900,
	gstRatePct: 5,
	taxableINR: 1_800,
	taxINR: 90,
	totalINR: 1_890,
	...o,
});
const returnOf = (o: Row = {}): Row => ({
	id: 'pr_1',
	number: 'DN/26-27/000001',
	kind: 'return_goods',
	status: 'sent',
	origin: 'manual',
	purchaseEntryId: 'pe_9',
	purchaseEntryNumber: 'PE/25-26/000009',
	supplierId: 'sup_surat',
	supplierName: 'Surat Silk Mills LLP',
	locationId: 'loc_kol',
	taxType: 'inter_state',
	reason: 'quality_after_accepting',
	noteToSupplier: 'Weave pulls on two pieces found after accepting.',
	photoAssetIds: [],
	lines: [line()],
	taxableINR: 1_800,
	cgstINR: 0,
	sgstINR: 0,
	igstINR: 90,
	totalINR: 1_890,
	challanNumber: 'DC/26-27/000001',
	courier: 'DTDC',
	docket: 'D7712450981',
	sentAt: SENT,
	sentBy: 'adm_owner',
	settlements: [],
	settledINR: 0,
	settledAt: null,
	settledBy: null,
	holdId: null,
	createdBy: 'adm_owner',
	createdAt: SENT,
	updatedAt: SENT,
	updatedBy: 'adm_owner',
	version: 4,
	...o,
});
const entryOf = (o: Row = {}): Row => ({
	id: 'pe_9',
	number: 'PE/25-26/000009',
	itcClaimable: true,
	totals: { totalINR: 18_900 },
	paidINR: 0,
	creditedINR: 1_890,
	paymentStatus: 'unpaid',
	version: 7,
	...o,
});
const layer = (o: Row = {}): Row => ({
	id: 'layer_pe9_1',
	variantId: 'v_seq',
	sourceType: 'purchase_invoice',
	sourceLineId: 'pel_1',
	entryLineId: 'pel_1',
	unitCostINR: 900,
	quantityRemaining: 8,
	receivedAt: '2026-03-02T00:00:00.000Z',
	locationId: 'loc_kol',
	...o,
});

interface Options {
	doc?: Row;
	entry?: Row | null;
	layers?: Row[];
	hold?: Row | null;
	voucher?: Row | null;
	booksOpen?: boolean;
	settings?: Row;
	outbox?: 'none' | 'fails';
	stale?: boolean;
}

function setup(o: Options = {}) {
	const docs = new Map([['pr_1', returnOf(o.doc)]]);
	const entries = new Map(o.entry === null ? [] : [['pe_9', entryOf(o.entry ?? {})]]);
	const saves: Row[] = [];
	const entrySaves: Row[] = [];
	const released: Row[] = [];
	const created: { layer: Row; on: unknown }[] = [];
	const moves: Row[] = [];
	const holdSaves: Row[] = [];
	const reversed: [string, Row][] = [];
	const audit: Row[] = [];
	const outbox: unknown[] = [];
	const opened: Row[] = [];
	const voucher =
		o.voucher === undefined
			? { id: 'jv_236', number: 'JV/26-27/000236', lines: [{ gstRegistrationId: 'reg_wb' }] }
			: o.voucher;
	const service = new PurchaseReturnUndoService(
		{
			findById: async (id: string) => docs.get(id) ?? null,
			save: async (doc: Row, version: number) => {
				if (o.stale)
					throw new StaleVersionError('purchase_return', 'pr_1', {
						version: 5,
						updatedBy: 'adm_x',
						updatedAt: SENT,
					});
				saves.push(doc);
				docs.set(doc['id'] as string, doc);
				return version + 1;
			},
			forEntry: async () => [...docs.values(), returnOf({ id: 'pr_other', totalINR: 100 })],
		} as never,
		{
			findById: async (id: string) => entries.get(id) ?? null,
			save: async (entry: Row) => void entrySaves.push(entry),
		} as never,
		{ layersForEntry: async () => o.layers ?? [layer()] } as never,
		{
			findById: async () => o.hold ?? null,
			save: async (hold: Row) => void holdSaves.push(hold),
		} as never,
		{ move: async (input: Row) => void moves.push(input) } as never,
		{
			releaseFifo: async (input: Row) => void released.push(input),
			createLayer: async (row: Row, _c: unknown, on: unknown) => void created.push({ layer: row, on }),
		} as never,
		{
			today: () => TODAY,
			settings: async () => ({ booksClosedUpTo: null, ...o.settings }),
			nameOf: async (id: string | null) => (id === 'adm_owner' ? 'Owner' : 'Someone'),
			inTransaction: (work: (context: object) => Promise<unknown>) => work({}),
			guardStale: async (work: () => Promise<unknown>) => {
				try {
					return await work();
				} catch (error) {
					if (error instanceof StaleVersionError) throw new Error('stale_version', { cause: error });
					throw error;
				}
			},
			record: async (entry: Row) => void audit.push(entry),
		} as never,
		{
			place: async (id: string) => {
				if (!['loc_kol', 'loc_salt'].includes(id)) throw new Error('location_unknown');
				opened.push({ id });
				return { id };
			},
		} as never,
		{
			voucherByKey: async () => voucher,
			dayOpenFor: vi.fn(async () => o.booksOpen ?? true),
			reverseForDocument: async (id: string, write: Row) => (
				reversed.push([id, write]),
				{ id: 'jv_238', number: 'JV/26-27/000238' }
			),
		} as never,
		(o.outbox === 'none'
			? null
			: {
					request: async (ids: unknown) => {
						if (o.outbox === 'fails') throw new Error('queue down');
						outbox.push(ids);
					},
				}) as never,
	);
	const owner = { userId: 'adm_owner', permissions: ['purchase_return.send'] } as never;
	return {
		service,
		docs,
		saves,
		entrySaves,
		released,
		created,
		moves,
		holdSaves,
		reversed,
		audit,
		outbox,
		owner,
		opened,
	};
}

const write = (o: Row = {}) =>
	({
		how: 'never_left',
		on: null,
		locationId: null,
		courier: '',
		reason: 'The pickup never came; both pieces are still on our shelf.',
		version: 4,
		...o,
	}) as never;

describe('cancelling a sent purchase return (B7-ED5)', () => {
	it('checks it for the day: nothing settled, the books open, the cost layer still there; names its entry', async () => {
		const s = setup();
		expect(await s.service.checks('pr_1', undefined)).toEqual({
			on: TODAY,
			sentOn: TODAY,
			settled: false,
			booksOpen: true,
			layerFound: true,
			entry: 'JV/26-27/000236',
			itcClaimable: true,
			allowed: true,
		});
		const closed = setup({ settings: { booksClosedUpTo: '2026-12-31' }, voucher: null, entry: null });
		expect(await closed.service.checks('pr_1', '2026-12-22')).toMatchObject({
			booksOpen: false,
			entry: null,
			itcClaimable: true,
			allowed: false,
		});
		const settledOne = setup({ doc: { settledINR: 500, settlements: [{ how: 'credit_note' }] }, layers: [] });
		expect(await settledOne.service.checks('pr_1', undefined)).toMatchObject({
			settled: true,
			layerFound: false,
			allowed: false,
		});
		// Drawn from two layers when it was sent, and one of them is no longer the entry's: not all there.
		const drawn = [
			{ layerId: 'layer_pe9_1', quantity: 1 },
			{ layerId: 'layer_gone', quantity: 1 },
		];
		const partly = setup({ doc: { lines: [line({ drawn })] } });
		expect((await partly.service.checks('pr_1', undefined)).layerFound).toBe(false);
		// A claim for goods that never came moved no stock, so it needs no layer.
		const claim = setup({ doc: { kind: 'short_supply' }, layers: [] });
		expect((await claim.service.checks('pr_1', undefined)).layerFound).toBe(true);
		const unsent = setup({ doc: { sentAt: null, updatedAt: '2026-12-20T06:00:00.000Z', status: 'settled' } });
		expect(await unsent.service.checks('pr_1', undefined)).toMatchObject({ sentOn: '2026-12-20', allowed: false });
		await expect(setup().service.checks('pr_none', undefined)).rejects.toThrow('Purchase return not found');
	});

	it('"The goods never left": back onto the layer they left from, the entry reversed, the supplier credit back', async () => {
		const s = setup();
		const done = await s.service.undo('pr_1', write(), s.owner);
		expect(done).toMatchObject({
			status: 'cancelled',
			number: 'DN/26-27/000001',
			challanNumber: 'DC/26-27/000001',
			version: 5,
			cancellation: {
				how: 'never_left',
				on: TODAY,
				locationId: 'loc_kol',
				courier: '',
				by: 'adm_owner',
				byName: 'Owner',
				voucherId: 'jv_238',
				voucherNumber: 'JV/26-27/000238',
			},
		});
		expect(PurchaseReturnSchema.parse(s.saves[0]).status).toBe('cancelled');
		expect(s.released).toEqual([
			{ variantId: 'v_seq', allocations: [{ layerId: 'layer_pe9_1', quantity: 2 }], on: TODAY },
		]);
		expect(s.moves).toEqual([
			expect.objectContaining({
				variantId: 'v_seq',
				quantityDelta: 2,
				heldDelta: 0,
				source: 'purchase_return',
				reasonCode: 'purchase_return_cancelled',
				referenceNumber: 'DN/26-27/000001',
				on: TODAY,
				locationId: 'loc_kol',
			}),
		]);
		expect(s.reversed).toEqual([
			[
				'jv_236',
				{
					date: TODAY,
					reason: 'The pickup never came; both pieces are still on our shelf.',
					idempotencyKey: 'purchaseReturn:pr_1:cancel',
				},
			],
		]);
		// Only the other return is still taken off the bill.
		expect(s.entrySaves[0]).toMatchObject({ creditedINR: 100, paymentStatus: 'unpaid' });
		expect(s.audit[0]).toMatchObject({ action: 'purchase.return.cancel', entityId: 'pr_1' });
		expect(String(s.audit[0]!['text'])).toContain('JV/26-27/000238 reversed its entry');
		expect(s.outbox).toEqual([['p_seq']]);
		await expect(s.service.undo('pr_1', write({ version: 5 }), s.owner)).rejects.toThrow(
			'purchase_return_undo_not_sent',
		);
	});

	it('"Goods sent back by the supplier": in at the place they arrived on a layer at the same cost, dated that day', async () => {
		const s = setup();
		await expect(s.service.undo('pr_1', write({ how: 'came_back' }), s.owner)).rejects.toThrow(
			'purchase_return_undo_date_needed',
		);
		await expect(s.service.undo('pr_1', write({ how: 'came_back', on: '2026-12-21' }), s.owner)).rejects.toThrow(
			'purchase_return_undo_date_range',
		);
		await expect(s.service.undo('pr_1', write({ how: 'came_back', on: '2026-12-23' }), s.owner)).rejects.toThrow(
			'purchase_return_undo_date_range',
		);
		const done = await s.service.undo(
			'pr_1',
			write({
				how: 'came_back',
				on: TODAY,
				locationId: 'loc_salt',
				courier: 'DTDC D7712459034',
				reason: 'The supplier refused the return: the pulls are within their weave allowance.',
			}),
			s.owner,
		);
		expect(done.cancellation).toMatchObject({
			how: 'came_back',
			locationId: 'loc_salt',
			courier: 'DTDC D7712459034',
		});
		expect(s.released).toEqual([]);
		expect(s.created).toEqual([
			{
				layer: expect.objectContaining({
					variantId: 'v_seq',
					purchaseInvoiceId: 'pe_9',
					entryLineId: 'pel_1',
					sourceType: 'return_restock',
					sourceNumber: 'DN/26-27/000001',
					unitCostINR: 900,
					quantityReceived: 2,
					receivedAt: '2026-03-02T00:00:00.000Z',
					locationId: 'loc_salt',
					inputTaxRatePct: 5,
				}),
				on: TODAY,
			},
		]);
		expect(s.moves[0]).toMatchObject({ reasonCode: 'purchase_return_came_back', locationId: 'loc_salt' });
		expect(s.audit[0]).toMatchObject({ action: 'purchase.return.came_back' });
		// No place named: where it was sent from. A layer gone: at the line's own cost, dated the day it arrived.
		const home = setup({ layers: [] });
		await home.service.undo('pr_1', write({ how: 'came_back', on: TODAY }), home.owner);
		expect(home.opened).toEqual([{ id: 'loc_kol' }]);
		expect(home.created[0]!.layer).toMatchObject({ unitCostINR: 900, receivedAt: `${TODAY}T00:00:00.000Z` });
		// Asked by the system (no person): any location that holds stock; sent with no time kept: from its last change.
		const system = setup({ doc: { sentAt: null, updatedAt: '2026-12-21T06:00:00.000Z' } });
		await system.service.undo('pr_1', write({ how: 'came_back', on: '2026-12-21' }), undefined);
		expect(system.opened).toEqual([{ id: 'loc_kol' }]);
		const nowhere = setup({ doc: { locationId: null } });
		await expect(
			nowhere.service.undo('pr_1', write({ how: 'came_back', on: TODAY }), nowhere.owner),
		).rejects.toThrow('location_unknown');
	});

	it('puts pieces from a hold back into it: topped up while it is open, else opened again with just these', async () => {
		const closed = setup({
			doc: {
				holdId: 'hold_1',
				lines: [
					line(),
					line({ lineId: 'prl_2', quantity: 3 }),
					line({ lineId: 'prl_3', variantId: 'v_other' }),
				],
			},
			layers: [layer(), layer({ id: 'layer_2' })],
			hold: {
				id: 'hold_1',
				variantId: 'v_seq',
				quantity: 4,
				status: 'returned',
				closedAt: SENT,
				closedBy: 'adm_owner',
			},
		});
		closed.docs.set('pr_1', {
			...closed.docs.get('pr_1')!,
			lines: [line(), line({ lineId: 'prl_2', quantity: 3 })],
		});
		await closed.service.undo('pr_1', write(), closed.owner);
		expect(closed.moves.map((m) => m['heldDelta'])).toEqual([2, 3]);
		expect(closed.holdSaves).toEqual([
			{ id: 'hold_1', variantId: 'v_seq', quantity: 5, status: 'open', closedAt: null, closedBy: null },
		]);
		// Another return emptied it after this one, or the rest was released or written off: only this one's two are back.
		for (const status of ['returned', 'released', 'written_off']) {
			const since = setup({
				doc: { holdId: 'hold_1' },
				hold: { id: 'hold_1', variantId: 'v_seq', quantity: 1, status, closedAt: SENT, closedBy: 'adm_x' },
			});
			await since.service.undo('pr_1', write(), since.owner);
			expect(since.moves.map((m) => m['heldDelta'])).toEqual([2]);
			expect(since.holdSaves).toEqual([
				{ id: 'hold_1', variantId: 'v_seq', quantity: 2, status: 'open', closedAt: null, closedBy: null },
			]);
		}
		const open = setup({
			doc: {
				holdId: 'hold_1',
				lines: [line(), line({ lineId: 'prl_3', variantId: 'v_other', entryLineId: 'pel_3' })],
			},
			layers: [
				layer(),
				layer({ id: 'layer_3', sourceLineId: 'pel_3', entryLineId: 'pel_3', variantId: 'v_other' }),
			],
			hold: { id: 'hold_1', variantId: 'v_seq', quantity: 5, status: 'open', closedAt: null, closedBy: null },
		});
		await open.service.undo('pr_1', write(), open.owner);
		expect(open.moves.map((m) => m['heldDelta'])).toEqual([2, 0]);
		expect(open.holdSaves).toEqual([expect.objectContaining({ quantity: 7, status: 'open' })]);
		// Goods that came back are plain stock: no hold.
		const back = setup({ doc: { holdId: 'hold_1' }, hold: { id: 'hold_1', status: 'returned' } });
		await back.service.undo('pr_1', write({ how: 'came_back', on: TODAY }), back.owner);
		expect([back.holdSaves, back.moves[0]!['heldDelta']]).toEqual([[], 0]);
		// The hold gone since: nothing to put back into.
		const gone = setup({ doc: { holdId: 'hold_gone' }, hold: null });
		await gone.service.undo('pr_1', write(), gone.owner);
		expect(gone.holdSaves).toEqual([]);
	});

	it('refuses, here as in the pop-up: not sent, anything settled, the books closed, the layer gone, a missing entry', async () => {
		const draft = setup({ doc: { status: 'draft' } });
		await expect(draft.service.undo('pr_1', write(), draft.owner)).rejects.toMatchObject({
			response: { issues: [{ message: 'Only a sent return can be cancelled.' }] },
		});
		const settled = setup({ doc: { settledINR: 100 } });
		await expect(settled.service.undo('pr_1', write(), settled.owner)).rejects.toThrow(
			'purchase_return_undo_settled',
		);
		const locked = setup({ booksOpen: false });
		await expect(locked.service.undo('pr_1', write(), locked.owner)).rejects.toThrow(
			'purchase_return_undo_books_locked',
		);
		const gone = setup({ layers: [] });
		await expect(gone.service.undo('pr_1', write(), gone.owner)).rejects.toThrow('purchase_return_undo_layer_gone');
		const orphan = setup({ entry: null });
		await expect(orphan.service.undo('pr_1', write(), orphan.owner)).rejects.toThrow('Purchase entry not found');
		const stale = setup({ stale: true });
		await expect(stale.service.undo('pr_1', write(), stale.owner)).rejects.toThrow('stale_version');
	});

	it('moves no stock for a claim or the goods check’s own pieces, and posts nothing to reverse before the books were set up', async () => {
		const claim = setup({
			doc: { kind: 'short_supply', challanNumber: null },
			layers: [],
			voucher: null,
			outbox: 'none',
		});
		const done = await claim.service.undo('pr_1', write({ how: 'came_back', on: TODAY }), undefined);
		expect([claim.moves, claim.released, claim.created, claim.reversed, claim.opened]).toEqual([
			[],
			[],
			[],
			[],
			[],
		]);
		expect(done.cancellation).toMatchObject({
			by: null,
			byName: 'Someone',
			voucherId: null,
			locationId: 'loc_kol',
		});
		expect(String(claim.audit[0]!['text'])).not.toContain('Stock');
		const unplaced = setup({ doc: { kind: 'short_supply', locationId: null } });
		expect((await unplaced.service.undo('pr_1', write(), unplaced.owner)).cancellation?.locationId).toBeNull();
		const checked = setup({ doc: { origin: 'goods_check', purchaseEntryNumber: null }, outbox: 'fails' });
		await checked.service.undo('pr_1', write(), checked.owner);
		expect(checked.moves).toEqual([]);
		expect(String(checked.audit[0]!['text'])).toContain('the bill');
		// A search queue that fails never fails the undo.
		const down = setup({ outbox: 'fails' });
		await expect(down.service.undo('pr_1', write(), down.owner)).resolves.toMatchObject({ status: 'cancelled' });
		const quiet = setup({ outbox: 'none' });
		await expect(quiet.service.undo('pr_1', write(), quiet.owner)).resolves.toMatchObject({ status: 'cancelled' });
	});

	it('is behind purchase_return.send, wired into the API', async () => {
		const undos = { checks: vi.fn(async () => 'checks'), undo: vi.fn(async () => 'undo') };
		const c = new PurchaseReturnUndoController(undos as never);
		expect(await c.checks('pr_1', { on: TODAY })).toBe('checks');
		// A-22: whether the person may post into a month closed for staff goes with it.
		expect(undos.checks).toHaveBeenLastCalledWith('pr_1', TODAY, false);
		await c.checks('pr_1', { on: TODAY }, { userId: 'adm_ca', permissions: ['accounts.lock'] } as never);
		expect(undos.checks).toHaveBeenLastCalledWith('pr_1', TODAY, true);
		expect(await c.undo('pr_1', write(), undefined)).toBe('undo');
		const perm = (m: keyof PurchaseReturnUndoController) =>
			new Reflector().get(PERMISSIONS_KEY, PurchaseReturnUndoController.prototype[m]);
		expect([perm('checks'), perm('undo')]).toEqual([['purchase_return.send'], ['purchase_return.send']]);
		expect(Reflect.getMetadata('providers', PurchasingModule)).toContain(PurchaseReturnUndoService);
		expect(Reflect.getMetadata('controllers', PurchasingModule)).toContain(PurchaseReturnUndoController);
	});
});
