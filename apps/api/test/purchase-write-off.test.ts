import type { PurchaseEntry, PurchaseReturn } from '@saha-textile/contracts';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { PurchaseReturnUndoController } from '../src/purchasing/purchase-return-undo.controller';
import { PurchaseReturnWriteOffController } from '../src/purchasing/purchase-return-write-off.controller';
import { PurchaseReturnWriteOffService } from '../src/purchasing/purchase-return-write-off.service';

/**
 * "The supplier will not take them back": what a goods check kept out, written off to Stock loss with its input tax
 * taken back, and undone (the entries themselves run on a real database in goods-check-returns-replica-set).
 */

const TODAY = '2026-11-24';
const REASON = { reason: 'Supplier closed', version: 3 };
const refusal = (code: string) => ({ response: { message: code } });

const kept = (over: Record<string, unknown> = {}) =>
	({
		id: 'pr_1',
		origin: 'goods_check',
		kind: 'goods',
		status: 'draft',
		reason: 'damaged_on_arrival',
		purchaseEntryId: 'pe_1',
		purchaseEntryNumber: 'PE/26-27/000007',
		supplierName: 'Bishnupur Weavers',
		locationId: 'loc_main',
		lines: [{ lineId: 'prl_1', entryLineId: 'pel_1', sku: 'SAR-1', quantity: 1 }],
		taxableINR: 1000,
		cgstINR: 25,
		sgstINR: 25,
		igstINR: 0,
		totalINR: 1050,
		version: 3,
		...over,
	}) as unknown as PurchaseReturn;
const written = (over: Record<string, unknown> = {}) => ({
	id: 'prw_1',
	on: '2026-11-20',
	reason: 'Supplier closed',
	at: '2026-11-20T06:00:00.000Z',
	by: 'adm_1',
	byName: 'Rina',
	valueINR: 1000,
	inputTaxINR: 50,
	voucherNumbers: ['JV/26-27/000031', 'JV/26-27/000032'],
	...over,
});

interface Options {
	doc?: PurchaseReturn | null;
	entry?: Partial<PurchaseEntry> | null;
	others?: PurchaseReturn[];
	/** The kinds of entry whose books are closed today. */
	shut?: string[];
	held?: string | null;
	home?: string | null;
}
function build(options: Options = {}) {
	const saved = { returns: [] as PurchaseReturn[], entries: [] as PurchaseEntry[] };
	const texts: string[] = [];
	const dayOpenFor = vi.fn(async (_on: string, kind: string, _registration: string | null, _mayPost: boolean) => {
		return !(options.shut ?? []).includes(kind);
	});
	const undoByKeys = vi.fn(async () => undefined);
	const registrationIdAt = vi.fn(async ({ id }: { id: string }) => `gst_of_${id}`);
	const keptOutWrittenOff = vi.fn(async () => ['JV/26-27/000041', 'JV/26-27/000042']);
	const service = new PurchaseReturnWriteOffService(
		{
			findById: async () => (options.doc === undefined ? kept() : options.doc),
			forEntry: async () => options.others ?? [],
			save: async (next: PurchaseReturn, version: number) => {
				saved.returns.push(next);
				return version + 1;
			},
		} as never,
		{
			findById: async () =>
				options.entry === null
					? null
					: {
							id: 'pe_1',
							status: 'posted',
							itcClaimable: true,
							version: 8,
							taxType: 'intra_state',
							lines: [
								{
									lineId: 'pel_1',
									missing: 1,
									quantity: 1,
									taxableINR: 1000,
									taxINR: 50,
									freightShareINR: 0,
								},
							],
							totals: { cgstINR: 25, sgstINR: 25, igstINR: 0 },
							...options.entry,
						},
			save: async (next: PurchaseEntry, version: number) => {
				saved.entries.push(next);
				return version + 1;
			},
		} as never,
		{
			today: () => TODAY,
			nameOf: async (actor: string | null) => (actor ? 'Rina' : 'Someone'),
			guardStale: async <T>(work: () => Promise<T>) => work(),
			inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ tx: 1 }),
			record: async (entry: { text: string }) => void texts.push(entry.text),
		} as never,
		{ registrationIdAt, defaultId: async () => (options.home === undefined ? 'loc_home' : options.home) } as never,
		{ keptOutWrittenOff } as never,
		{ dayOpenFor, undoHold: async () => options.held ?? null, undoByKeys } as never,
	);
	return { service, saved, texts, dayOpenFor, undoByKeys, registrationIdAt, keptOutWrittenOff };
}
const by = { userId: 'adm_1', permissions: ['accounts.lock'] } as never;

describe('what a write-off would do today', () => {
	it('shows its cost, the input tax it takes back, and that it can be done', async () => {
		expect(await build().service.checks('pr_1')).toEqual({
			on: TODAY,
			booksOpen: true,
			valueINR: 1000,
			inputTaxINR: 50,
			entries: [],
			allowed: true,
		});
		// Its entry was voided since: the cost left the stock with it.
		expect(await build({ entry: { status: 'void' } }).service.checks('pr_1')).toMatchObject({ allowed: false });
	});

	it('shows a write-off’s own figures and entries, and whether they can be turned round', async () => {
		const doc = kept({ status: 'cancelled', writeOff: written({ valueINR: 900, inputTaxINR: 0 }) });
		expect(await build({ doc }).service.checks('pr_1')).toMatchObject({
			valueINR: 900,
			inputTaxINR: 0,
			entries: ['JV/26-27/000031', 'JV/26-27/000032'],
			booksOpen: true,
			allowed: true,
		});
		expect(await build({ doc, held: 'undo_bank_matched' }).service.checks('pr_1')).toMatchObject({
			booksOpen: false,
			allowed: false,
		});
	});

	it('is closed when stock, or purchases with input tax to move, are closed that day', async () => {
		const open = async (options: Options) => (await build(options).service.checks('pr_1')).booksOpen;
		expect(await open({ shut: ['purchaseReturn'] })).toBe(false);
		expect(await open({ shut: ['purchaseItcReversal'] })).toBe(false);
		// With no input tax claimed, the purchases part doesn't matter.
		expect(await open({ shut: ['purchaseItcReversal'], entry: { itcClaimable: false } })).toBe(true);
	});

	it('asks for the books of the GSTIN its goods came in at: its own place, else the default one, else none', async () => {
		const asked = async (options: Options) => {
			const { service, dayOpenFor } = build(options);
			await service.checks('pr_1', true);
			return dayOpenFor.mock.calls[0];
		};
		expect(await asked({})).toEqual([TODAY, 'purchaseReturn', 'gst_of_loc_main', true]);
		expect(await asked({ doc: kept({ locationId: null }) })).toEqual([
			TODAY,
			'purchaseReturn',
			'gst_of_loc_home',
			true,
		]);
		expect(await asked({ doc: kept({ locationId: null }), home: null })).toEqual([
			TODAY,
			'purchaseReturn',
			null,
			true,
		]);
	});

	it('says a return or an entry it can’t find is missing', async () => {
		await expect(build({ doc: null }).service.checks('pr_9')).rejects.toThrow('Purchase return not found');
		await expect(build({ entry: null }).service.checks('pr_1')).rejects.toThrow('Purchase entry not found');
	});
});

describe('writing it off', () => {
	it('posts it, cancels the return, and says what moved', async () => {
		const { service, saved, texts, keptOutWrittenOff } = build();
		const done = await service.writeOff('pr_1', REASON, by);
		expect(done).toMatchObject({
			status: 'cancelled',
			version: 4,
			writeOff: {
				on: TODAY,
				valueINR: 1000,
				inputTaxINR: 50,
				byName: 'Rina',
				voucherNumbers: ['JV/26-27/000041', 'JV/26-27/000042'],
			},
		});
		expect(keptOutWrittenOff).toHaveBeenCalledWith(
			expect.objectContaining({ writeOff: { id: done.writeOff?.id, on: TODAY } }),
			true,
			{ tx: 1 },
			'adm_1',
			true,
		);
		// The entry is saved too, so it can't be voided at the same moment.
		expect(saved.entries).toHaveLength(1);
		expect(texts).toEqual([
			'Rina wrote off ₹1,000 from PE/26-27/000007, not taken back by Bishnupur Weavers: Supplier closed Input tax ₹50 taken back. No stock moved.',
		]);
	});

	it('writes off what the other returns left of its bill, not what its draft said before they were sent', async () => {
		// Three pieces for ₹100 and ₹5 GST: two went back at ₹33.33 each, so the last one carries ₹33.34.
		const line = { lineId: 'pel_1', quantity: 3, taxableINR: 100, taxINR: 5, freightShareINR: 0, missing: 0 };
		const sent = kept({
			id: 'pr_2',
			status: 'sent',
			lines: [{ entryLineId: 'pel_1', quantity: 2, taxableINR: 66.66, taxINR: 3.34 }],
			cgstINR: 1.67,
			sgstINR: 1.67,
		});
		const options = {
			doc: kept({ taxableINR: 33.33, cgstINR: 0.84, sgstINR: 0.83, totalINR: 35 }),
			entry: { lines: [line], totals: { cgstINR: 2.5, sgstINR: 2.5, igstINR: 0 } } as never,
			others: [sent],
		};
		expect(await build(options).service.checks('pr_1')).toMatchObject({ valueINR: 33.34, inputTaxINR: 1.66 });
		const { service, saved } = build(options);
		await service.writeOff('pr_1', REASON, by);
		expect(saved.returns[0]).toMatchObject({
			taxableINR: 33.34,
			cgstINR: 0.83,
			sgstINR: 0.83,
			totalINR: 35,
			writeOff: { valueINR: 33.34, inputTaxINR: 1.66 },
		});
	});

	it('leaves one that was sent and cancelled with the figures of its paper, whatever went back since', async () => {
		const doc = kept({ status: 'cancelled', taxableINR: 980, totalINR: 1030 });
		expect(await build({ doc }).service.checks('pr_1')).toMatchObject({ valueINR: 980, inputTaxINR: 50 });
		const { service, saved } = build({ doc });
		await service.writeOff('pr_1', REASON, by);
		expect(saved.returns[0]).toMatchObject({ taxableINR: 980, writeOff: { valueINR: 980, inputTaxINR: 50 } });
	});

	it('of a bill without credit, or one not numbered, says so in plain words', async () => {
		const { service, texts } = build({
			doc: kept({ purchaseEntryNumber: null }),
			entry: { itcClaimable: false },
		});
		expect(await service.writeOff('pr_1', REASON, undefined)).toMatchObject({
			writeOff: { by: null, inputTaxINR: 0 },
		});
		expect(texts).toEqual([
			'Someone wrote off ₹1,050 from the bill, not taken back by Bishnupur Weavers: Supplier closed No stock moved.',
		]);
	});

	it('refuses one not made by a goods check, done already, unposted, claimed again, or on a closed day', async () => {
		const refused = async (options: Options, code: string) => {
			const { service, saved } = build(options);
			await expect(service.writeOff('pr_1', REASON, by)).rejects.toMatchObject(refusal(code));
			expect(saved.returns).toEqual([]);
		};
		await refused({ doc: kept({ origin: 'manual' }) }, 'return_write_off_not_allowed');
		await refused({ doc: kept({ status: 'cancelled', writeOff: written() }) }, 'return_already_written_off');
		await refused({ entry: { status: 'checked' } }, 'return_entry_not_posted');
		const claim = { kind: 'short_supply', reason: 'short_supplied' };
		await refused({ doc: kept(claim), others: [kept({ ...claim, id: 'pr_2' })] }, 'return_claimed_again');
		await refused({ shut: ['purchaseReturn'] }, 'return_books_locked');
	});
});

describe('undoing a write-off', () => {
	const off = (over: Record<string, unknown> = {}) => kept({ status: 'cancelled', writeOff: written(), ...over });

	it('turns its entries round and gives the return back the status it had', async () => {
		const { service, saved, texts, undoByKeys } = build({ doc: off() });
		expect(await service.undo('pr_1', REASON, by)).toMatchObject({ status: 'draft', writeOff: null, version: 4 });
		expect(undoByKeys).toHaveBeenCalledWith(
			expect.arrayContaining([expect.stringContaining('prw_1')]),
			{ on: TODAY, reason: 'Supplier closed' },
			{ tx: 1 },
			'adm_1',
			true,
		);
		expect(saved.entries).toHaveLength(1);
		expect(texts).toEqual(['Rina undid the write-off of ₹1,000 from PE/26-27/000007: Supplier closed']);
		// One sent and then cancelled goes back to cancelled.
		const cancelled = build({ doc: off({ purchaseEntryNumber: null, cancellation: { reason: 'Kept' } }) });
		expect(await cancelled.service.undo('pr_1', REASON, undefined)).toMatchObject({ status: 'cancelled' });
		expect(cancelled.texts).toEqual(['Someone undid the write-off of ₹1,000 from the bill: Supplier closed']);
	});

	it('refuses one not written off, held by something later, or on a closed day', async () => {
		const refused = (options: Options, code: string) =>
			expect(build(options).service.undo('pr_1', REASON, by)).rejects.toMatchObject(refusal(code));
		await refused({}, 'return_not_written_off');
		await refused({ doc: off(), held: 'undo_gst_filed' }, 'undo_gst_filed');
		await refused({ doc: off(), shut: ['purchaseItcReversal'] }, 'return_books_locked');
	});
});

describe('the routes', () => {
	it('need the right to settle a return, and to send one for undoing its sending', async () => {
		const service = {
			checks: vi.fn(async () => 'checks'),
			writeOff: vi.fn(async () => 'written'),
			undo: vi.fn(async () => 'undone'),
		};
		const controller = new PurchaseReturnWriteOffController(service as never);
		expect([
			await controller.checks('pr_1', by),
			await controller.writeOff('pr_1', REASON, by),
			await controller.undo('pr_1', REASON, by),
		]).toEqual(['checks', 'written', 'undone']);
		expect(service.checks).toHaveBeenCalledWith('pr_1', true);
		const sending = { undo: vi.fn(async () => 'taken back') };
		const back = new PurchaseReturnUndoController(sending as never);
		expect(await back.undo('pr_1', REASON as never, by)).toBe('taken back');
		expect(sending.undo).toHaveBeenCalledWith('pr_1', REASON, by);
		const needs = (type: { prototype: object }, route: string) =>
			new Reflector().get(PERMISSIONS_KEY, (type.prototype as Record<string, never>)[route] as never);
		for (const route of ['checks', 'writeOff', 'undo'])
			expect(needs(PurchaseReturnWriteOffController, route)).toEqual(['purchase_return.settle']);
		expect(needs(PurchaseReturnUndoController, 'undo')).toEqual(['purchase_return.send']);
	});
});
