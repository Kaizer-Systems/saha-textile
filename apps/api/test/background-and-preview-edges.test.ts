import { NotFoundException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BundleStockService } from '../src/catalog/bundles/bundle-stock.service';
import { UNDO_SEND_SWEEP_MS, UndoSendDispatcher } from '../src/mailboxes/undo-send.dispatcher';
import { PagePreviewService } from '../src/page-builder/page-preview.service';
import type { JobDefinition } from '../src/infra/cluster/scheduled-jobs';
import { SHOP_PAYMENT_SWEEP_MS, ShopPaymentSweep } from '../src/shop-checkout/shop-payment-sweep';

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe('bundle stock kept current', () => {
	const stock = { setsPossible: 2, state: 'in_stock', soldOutPieces: [], soldOutChoices: [] };
	const setup = (listContaining: (id: string) => Promise<Array<{ productId: string }>>) => {
		const bundles = {
			listContaining: vi.fn(listContaining),
			listFilledFrom: vi.fn(async (_ids: readonly string[]): Promise<Array<{ productId: string }>> => []),
			readForStock: vi.fn(async (id: string) =>
				id === 'prd_gone_set' ? null : { bundle: { productId: id }, stockRevision: 4 },
			),
			saveStock: vi.fn(async (_id: string, _stock: unknown, _revision: number) => true),
		};
		const products = {
			findById: async (id: string) =>
				id === 'prd_set_a' ? { type: 'bundle', categoryIds: [], lowStockThreshold: 3 } : null,
		};
		const reader = { resolve: async (row: unknown) => row, stock: vi.fn(() => stock) };
		return {
			service: new BundleStockService(bundles as never, products as never, reader as never),
			bundles,
			reader,
		};
	};

	it('refreshes each set holding the pieces once, with its own low-stock line or none, and skips a set gone', async () => {
		const { service, bundles, reader } = setup(async (id) =>
			id === 'prd_piece_1'
				? [{ productId: 'prd_set_a' }, { productId: 'prd_set_b' }, { productId: 'prd_gone_set' }]
				: [{ productId: 'prd_set_a' }],
		);
		expect(await service.refreshContaining(['prd_piece_1', 'prd_piece_2', 'prd_piece_1'])).toBe(3);
		expect(bundles.saveStock.mock.calls).toEqual([
			['prd_set_a', stock, 4],
			['prd_set_b', stock, 4],
		]);
		expect(reader.stock).toHaveBeenNthCalledWith(1, expect.anything(), 3);
		expect(reader.stock).toHaveBeenNthCalledWith(2, expect.anything(), null);
	});

	it('reads a set again when it was saved meanwhile, and gives up on one that never holds still', async () => {
		const { service, bundles } = setup(async () => []);
		bundles.saveStock.mockResolvedValueOnce(false);
		await service.refreshBundle('prd_set_a');
		expect(bundles.readForStock).toHaveBeenCalledTimes(2);
		bundles.saveStock.mockResolvedValue(false);
		await expect(service.refreshBundle('prd_set_a')).rejects.toThrow('the stock of set prd_set_a changed 10 times');
	});

	it('reaches the set itself, the sets holding a piece and the sets its categories fill', async () => {
		const { service, bundles } = setup(async () => [{ productId: 'prd_set_b' }]);
		bundles.listFilledFrom.mockResolvedValueOnce([{ productId: 'prd_set_b' }, { productId: 'prd_set_c' }]);
		expect(await service.setsOf('prd_set_a')).toEqual(['prd_set_a', 'prd_set_b', 'prd_set_c']);
		expect(await service.setsOf('prd_unknown')).toEqual(['prd_set_b']);
	});

	it('never throws when the refresh fails, whatever it throws', async () => {
		expect(
			await setup(async () => Promise.reject(new Error('database down'))).service.refreshContaining(['p']),
		).toBe(0);
		expect(await setup(async () => Promise.reject('not an error')).service.refreshContaining(['p'])).toBe(0);
	});
});

describe('background rounds', () => {
	it('registers Undo Send under its lease every couple of seconds, recording only rounds that sent something', async () => {
		const inbox = { dispatchDue: vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(0) };
		const jobs = { register: vi.fn() };
		const dispatcher = new UndoSendDispatcher(inbox as never, jobs as never);
		dispatcher.onModuleInit();
		const job = jobs.register.mock.calls[0]?.[0] as JobDefinition;
		expect(job).toMatchObject({ name: 'undo-send', every: UNDO_SEND_SWEEP_MS, record: 'work-only' });
		await expect(job.run({} as never)).resolves.toBe('sent 2');
		await expect(job.run({} as never)).resolves.toBeUndefined();
		new UndoSendDispatcher(inbox as never).onModuleInit();
	});

	it('registers the shop payment round under its lease every minute, and says what it settled', async () => {
		const payments = { sweep: vi.fn(async () => ({ checked: 3, released: 1, cancelled: 0 })) };
		const jobs = { register: vi.fn() };
		const sweep = new ShopPaymentSweep(payments as never, jobs as never);
		sweep.onModuleInit();
		const job = jobs.register.mock.calls[0]?.[0] as JobDefinition;
		expect(job).toMatchObject({ name: 'shop-payment-round', every: SHOP_PAYMENT_SWEEP_MS });
		await expect(job.run({} as never)).resolves.toBe('checked 3, released 1, cancelled 0');
		payments.sweep.mockRejectedValueOnce(new Error('gateway down'));
		await expect(job.run({} as never)).rejects.toThrow('gateway down');
		new ShopPaymentSweep(payments as never).onModuleInit();
	});
});

describe('bundle builder preview codes', () => {
	const T0 = new Date('2026-11-24T10:00:00.000Z');
	const later = (ms: number) => new Date(T0.getTime() + ms);
	/** The stored codes, shared by every service made here, as two API copies share one database. */
	const codes = new Map<string, { target: string; by: string | null; expiresAt: string; usedAt: string | null }>();
	const tokens = {
		useCode: async () => null,
		findSession: async () => ({ layoutId: 'lay_1', revisionId: null }),
		createTargetCode: async (input: { codeHash: string; target: string; by: string | null; expiresAt: string }) =>
			void codes.set(input.codeHash, {
				target: input.target,
				by: input.by,
				expiresAt: input.expiresAt,
				usedAt: null,
			}),
		useTargetCode: async (hash: string, now: string) => {
			const row = codes.get(hash);
			if (!row || row.usedAt || row.expiresAt <= now) return null;
			row.usedAt = now;
			return { target: row.target };
		},
	};
	const service = (
		products: unknown = {
			findById: async (id: string) => (id === 'prd_set' ? { id, type: 'bundle' } : { id, type: 'simple' }),
		},
	) =>
		new PagePreviewService(
			tokens as never,
			{
				layout: async () => ({
					id: 'lay_1',
					pageType: 'home',
					draftRevisionId: null,
					lastLiveRevisionId: null,
				}),
				revision: vi.fn(async () => null),
			} as never,
			{
				shopLayout: async () => ({ settings: null }),
				drawn: async (_type: string, revision: unknown) => ({ revision }),
			} as never,
			products as never,
		);

	it('gives a code only for a bundle, and none without the product store', async () => {
		await expect(service(null).bundleCode('adm_1', 'prd_set', T0)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service().bundleCode('adm_1', 'prd_saree', T0)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service().bundleCode('adm_1', 'prd_missing_store_answer')).rejects.toBeInstanceOf(
			NotFoundException,
		);
		expect((await service().bundleCode('adm_1', 'prd_set')).code).toEqual(expect.any(String));
	});

	it('swaps a bundle code once within its minute, at whichever API copy the shop reaches', async () => {
		const { code } = await service().bundleCode('adm_1', 'prd_set', T0);
		const [stored] = [...codes.values()].slice(-1);
		expect(stored).toMatchObject({ target: 'bundle:prd_set', by: 'adm_1', expiresAt: later(60_000).toISOString() });
		expect([...codes.keys()]).not.toContain(code);
		// Another copy swaps it; a second swap anywhere is refused.
		expect(await service().exchange(code, later(10_000))).toMatchObject({ pageType: 'bundle' });
		await expect(service().exchange(code, later(11_000))).rejects.toBeInstanceOf(NotFoundException);
		const stale = await service().bundleCode('adm_1', 'prd_set', T0);
		await expect(service().exchange(stale.code, later(120_000))).rejects.toBeInstanceOf(NotFoundException);
	});

	it('draws a layout with no draft and nothing live as empty', async () => {
		const drawn = await service().layout('token', 'en', T0);
		expect(drawn).toEqual({ revision: null });
	});
});
