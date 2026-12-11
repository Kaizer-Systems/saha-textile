import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { CompanyProfile } from '@saha-textile/contracts';

import { filtersOf, INSIGHTS_FRESH_MS, InsightsContext } from '../src/insights/insights-context';
import { runInsightsRefresh } from '../src/insights/insights-refresh';

import { context, fakeRepo, NOW, principal, SETTINGS, type FakeRepo } from './insights-fixtures';

/** Business Insights: who may see what, fresh summaries, and the dates asked for. */

describe('the shared fakes', () => {
	it('answer the reads a test leaves alone with nothing, and save what they are given', async () => {
		// The fakes are vi.fn() mocks; called here as the plain functions they stand in for.
		const repo = fakeRepo() as unknown as Record<keyof FakeRepo, (...args: unknown[]) => Promise<unknown>>;
		const range = { from: '2026-11-01', to: '2026-11-29' };
		for (const read of [
			repo.returnsGrouped,
			repo.orderKinds,
			repo.summaryLines,
			repo.kinds,
			repo.suppliers,
			repo.orderPaths,
			repo.deliveries,
			repo.returnReasons,
			repo.charts,
			repo.boards,
		])
			expect(await read(range)).toEqual([]);
		expect(await repo.reportNames([], [])).toEqual({ orders: {}, customers: {} });
		expect(await repo.openingStock([], range)).toEqual(new Map());
		expect(await repo.received([], range)).toEqual(new Map());
		expect(await repo.undeliveredByState(range)).toEqual(new Map());
		expect(await repo.searchMisses(range)).toEqual({ daily: true, rows: [] });
		expect(await repo.chart('c1')).toBeNull();
		expect(await repo.board('b1')).toBeNull();
		const owner = { id: 'u-owner', name: 'Owner' };
		expect(await repo.saveChart('c1', { title: 'Sales' }, owner)).toMatchObject({ id: 'c1', ownerId: 'u-owner' });
		expect(await repo.saveBoard('b1', { title: 'Mine' }, owner)).toMatchObject({ id: 'b1', ownerName: 'Owner' });
	});
});

describe('filtersOf', () => {
	it('keeps the filter bar and drops dates and chart choices', () => {
		expect(
			filtersOf({
				preset: 'this_fy',
				compare: 'none',
				dim: 'kind',
				top: 10,
				state: 'WB',
				market: 'india',
				kind: 'k1',
			}),
		).toEqual({ state: 'WB', market: 'india', kind: 'k1' });
	});
});

describe('InsightsContext', () => {
	it('reads the clock and today in India by default', () => {
		const ctx = new InsightsContext(fakeRepo() as never, {} as never, {} as never, {} as never);
		expect(ctx.now()).toBeInstanceOf(Date);
		expect(ctx.today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it('opens every tab to the Administrator and named ones to other roles', async () => {
		const ctx = context(fakeRepo(), {
			'u-owner': { displayName: 'Owner' },
			'u-mgr': { username: 'manager' },
			'u-x': { email: 'x@saha-textile.test' },
		});
		const owner = await ctx.viewer(principal());
		expect(owner).toMatchObject({ admin: true, name: 'Owner', roleIds: ['r-admin'] });
		expect(owner.tabs).toEqual([
			'overview',
			'sales',
			'products',
			'customers',
			'money',
			'deep',
			'boards',
			'reports',
		]);
		const manager = await ctx.viewer(principal(['insights.index'], 'u-mgr'));
		expect(manager).toMatchObject({ admin: false, name: 'manager', tabs: ['overview', 'sales'] });
		expect((await ctx.viewer(principal([], 'u-x'))).name).toBe('x@saha-textile.test');
		expect((await ctx.viewer(principal([], 'u-gone'))).name).toBe('u-gone');
	});

	it('is closed without a signed-in person, or when the Administrator role is missing', async () => {
		const ctx = context(fakeRepo());
		await expect(ctx.viewer(undefined)).rejects.toBeInstanceOf(ForbiddenException);
		const noRole = new InsightsContext(
			fakeRepo() as never,
			{ findByKey: async () => null } as never,
			{ listActiveForUser: async () => [{ roleId: 'r-admin' }] } as never,
			{ findById: async () => null } as never,
		);
		expect((await noRole.viewer(principal())).admin).toBe(false);
	});

	it('carries the company’s year start: Settings › Company, the setting’s default until it is saved', async () => {
		const repos = [
			fakeRepo() as never,
			{ findByKey: async () => null } as never,
			{ listActiveForUser: async () => [] } as never,
			{ findById: async () => null } as never,
		] as const;
		const saved = new InsightsContext(...repos, {
			getProfile: async () => ({ financialYearStartMonth: 1 }),
		} as never);
		expect((await saved.viewer(principal())).yearStartMonth).toBe(1);
		const unsaved = new InsightsContext(...repos, { getProfile: async () => null } as never);
		expect((await unsaved.viewer(principal())).yearStartMonth).toBe(
			CompanyProfile.parse({}).financialYearStartMonth,
		);
		expect((await new InsightsContext(...repos).viewer(principal())).yearStartMonth).toBe(
			CompanyProfile.parse({}).financialYearStartMonth,
		);
	});

	it('refuses a tab the role does not have, and a figure that needs a permission', async () => {
		const ctx = context(fakeRepo());
		await expect(ctx.allow(principal(['insights.index'], 'u-mgr'), ['deep'])).rejects.toBeInstanceOf(
			ForbiddenException,
		);
		const viewer = await ctx.allow(principal(['insights.index'], 'u-mgr'), ['deep', 'sales']);
		expect(() => ctx.need(viewer, 'stock.cost')).toThrow(ForbiddenException);
		expect(() => ctx.need({ ...viewer, permissions: new Set(['stock.cost']) }, 'stock.cost')).not.toThrow();
	});

	it('resolves dates, refusing an unknown season and passing other errors on', () => {
		const ctx = context(fakeRepo());
		const viewer = { settings: SETTINGS, yearStartMonth: 4 };
		expect(ctx.resolve({ preset: 'this_month', compare: 'none' }, viewer).range).toEqual({
			from: '2026-11-01',
			to: '2026-11-29',
		});
		// Owner lock (12 Dec 2026): the financial years follow the company's year start the viewer carries.
		expect(ctx.resolve({ preset: 'this_fy', compare: 'none' }, { ...viewer, yearStartMonth: 7 }).range).toEqual({
			from: '2026-07-01',
			to: '2026-11-29',
		});
		expect(() => ctx.resolve({ preset: 'season', season: 'gone', compare: 'none' }, viewer)).toThrow(
			BadRequestException,
		);
		expect(() => ctx.resolve({ preset: 'season', compare: 'none', season: 'x' }, null as never)).toThrow(TypeError);
		expect(ctx.slice({ from: '2026-11-01', to: '2026-11-02' }, { preset: 'x', kind: 'k' })).toEqual({
			range: { from: '2026-11-01', to: '2026-11-02' },
			filters: { kind: 'k' },
		});
	});

	it("carries the builder's conditions on the slice, not among the filters", () => {
		const ctx = context(fakeRepo());
		const conditions = { match: 'all', filters: [{ field: 'state', op: 'is', values: ['WB'] }] };
		expect(
			ctx.slice({ from: '2026-11-01', to: '2026-11-02' }, { preset: 'x', source: 'returns', conditions }),
		).toEqual({
			range: { from: '2026-11-01', to: '2026-11-02' },
			filters: {},
			conditions,
		});
	});

	it('refuses conditions on a field the source lacks or a test the field does not take, at any depth', () => {
		const ctx = context(fakeRepo());
		const group = (field: string, op: string, inner: object[] = []) => ({
			match: 'all',
			filters: [{ field, op, values: ['1'] }],
			groups: inner,
		});
		expect(() => ctx.checkConditions('sales', group('state', 'contains') as never)).not.toThrow();
		expect(() => ctx.checkConditions('sales', group('hour', 'between') as never)).not.toThrow();
		expect(() => ctx.checkConditions('sales', group('product', 'is') as never)).toThrow(BadRequestException);
		expect(() => ctx.checkConditions('sales', group('state', 'gt') as never)).toThrow(BadRequestException);
		expect(() => ctx.checkConditions('sales', group('hour', 'contains') as never)).toThrow(BadRequestException);
		expect(() =>
			ctx.checkConditions('sales', { match: 'any', filters: [], groups: [group('nope', 'is')] } as never),
		).toThrow(BadRequestException);
		expect(() => ctx.checkConditions('sales', { match: 'any', filters: [] })).not.toThrow();
	});

	it('answers from fresh summaries and refreshes stale ones once at a time', async () => {
		const fresh = context(fakeRepo());
		expect(await fresh.fresh()).toBe(NOW.toISOString());
		let release: () => void = () => {};
		const repo = fakeRepo({
			refreshState: vi.fn(async () => ({
				watermark: null,
				refreshedAt: new Date(NOW.getTime() - INSIGHTS_FRESH_MS - 1).toISOString(),
			})),
			refresh: vi.fn(() => new Promise((resolve) => (release = () => resolve({ orders: 1, rows: 2 })))),
		});
		const ctx = context(repo);
		const first = ctx.fresh();
		const second = ctx.fresh();
		await new Promise((resolve) => setTimeout(resolve, 0));
		release();
		expect(await first).toBe(NOW.toISOString());
		expect(await second).toBe(NOW.toISOString());
		expect(repo.refresh).toHaveBeenCalledTimes(1);
		expect(repo.refresh.mock.calls[0]?.[0]).toMatchObject({ mode: 'changed', settings: SETTINGS });
		const never = context(fakeRepo({ refreshState: vi.fn(async () => ({ watermark: null, refreshedAt: null })) }));
		await never.fresh();
	});
});

describe('runInsightsRefresh', () => {
	it('refreshes with the current settings', async () => {
		const repo = fakeRepo({ refresh: vi.fn(async () => ({ orders: 3, rows: 7 })) });
		expect(await runInsightsRefresh(repo as never, 'recent', NOW)).toEqual({ orders: 3, rows: 7 });
		expect(repo.refresh).toHaveBeenCalledWith({ mode: 'recent', settings: SETTINGS, now: NOW });
	});
});
