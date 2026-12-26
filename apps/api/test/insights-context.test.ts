import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { CompanyProfile } from '@saha-textile/contracts';

import {
	filtersOf,
	INSIGHTS_FRESH_MS,
	INSIGHTS_WAIT_MS,
	INSIGHTS_WAIT_STEP_MS,
	InsightsContext,
} from '../src/insights/insights-context';
import {
	INSIGHTS_REFRESH_LEASE,
	INSIGHTS_REFRESH_LEASE_MS,
	runInsightsRefresh,
} from '../src/insights/insights-refresh';

import { MemoryLeases } from './cluster-memory-ports';

import { context, fakeRepo, NOW, principal, SETTINGS, type FakeRepo } from './insights-fixtures';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ins_problem_');

const refusal = (code: string) => expect.objectContaining({ code });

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
		const ctx = new InsightsContext(
			fakeRepo() as never,
			{} as never,
			{} as never,
			{} as never,
			new MemoryLeases(),
			'api-a',
		);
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

	it('is closed without a signed-in person, and names no one Administrator whom the session guard does not', async () => {
		const ctx = context(fakeRepo());
		await expect(ctx.viewer(undefined)).rejects.toBeInstanceOf(ForbiddenException);
		const noRole = new InsightsContext(
			fakeRepo() as never,
			{ findByKey: async () => null } as never,
			{ listActiveForUser: async () => [{ roleId: 'r-admin' }] } as never,
			{ findById: async () => null } as never,
			new MemoryLeases(),
			'api-a',
		);
		expect((await noRole.viewer({ ...principal(), administrator: false })).admin).toBe(false);
	});

	it('carries the company’s year start: Settings › Company, the setting’s default until it is saved', async () => {
		const repos = [
			fakeRepo() as never,
			{ findByKey: async () => null } as never,
			{ listActiveForUser: async () => [] } as never,
			{ findById: async () => null } as never,
			new MemoryLeases(),
			'api-a',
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
		for (const [permission, code] of [
			['stock.cost', 'insights_cost_permission_needed'],
			['accounts.index', 'insights_accounts_permission_needed'],
		] as const)
			expect(() => ctx.need({ ...viewer, permissions: new Set() }, permission)).toThrow(
				expect.objectContaining({ response: expect.objectContaining({ issues: [refusal(code)] }) }),
			);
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

	it('refreshes under the one Insights lease and gives it back (N-14)', async () => {
		const leases = new MemoryLeases();
		const repo = fakeRepo({
			refreshState: vi.fn(async () => ({ watermark: null, refreshedAt: null })),
			refresh: vi.fn(async () => {
				expect((await leases.read(INSIGHTS_REFRESH_LEASE))?.holder).toMatch(/^api-a:[0-9a-f]{8}$/);
				return { orders: 1, rows: 2 };
			}),
		});
		expect(await context(repo, undefined, leases).fresh()).toBe(NOW.toISOString());
		expect((await leases.read(INSIGHTS_REFRESH_LEASE))?.holder).toBe('');
	});

	it('waits for the refresh another copy or the worker is running, then answers from it', async () => {
		const leases = new MemoryLeases();
		await leases.acquire(INSIGHTS_REFRESH_LEASE, 'worker-b', 60_000);
		const stale = new Date(NOW.getTime() - INSIGHTS_FRESH_MS - 1).toISOString();
		const done = new Date(NOW.getTime() - 1_000).toISOString();
		const states = [stale, stale, done];
		const repo = fakeRepo({
			refreshState: vi.fn(async () => ({ watermark: null, refreshedAt: states.shift() ?? done })),
		});
		const ctx = context(repo, undefined, leases);
		const waits: number[] = [];
		ctx.wait = async (ms) => void waits.push(ms);
		expect(await ctx.fresh()).toBe(done);
		expect(repo.refresh).not.toHaveBeenCalled();
		expect(waits).toEqual([INSIGHTS_WAIT_STEP_MS, INSIGHTS_WAIT_STEP_MS]);
	});

	it('answers from the summaries as they stand when the other refresh is a long one', async () => {
		const leases = new MemoryLeases();
		await leases.acquire(INSIGHTS_REFRESH_LEASE, 'worker-b', 60_000);
		const stale = new Date(NOW.getTime() - INSIGHTS_FRESH_MS - 1).toISOString();
		const ctx = context(
			fakeRepo({ refreshState: vi.fn(async () => ({ watermark: null, refreshedAt: stale })) }),
			undefined,
			leases,
		);
		let waited = 0;
		ctx.wait = async (ms) => void (waited += ms);
		expect(await ctx.fresh()).toBe(stale);
		expect(waited).toBe(INSIGHTS_WAIT_MS);
		const never = context(
			fakeRepo({ refreshState: vi.fn(async () => ({ watermark: null, refreshedAt: null })) }),
			undefined,
			leases,
		);
		never.wait = async () => undefined;
		expect(await never.fresh()).toBe(NOW.toISOString());
	});

	it('waits on the real clock by default', async () => {
		vi.useFakeTimers();
		const waiting = context(fakeRepo()).wait(INSIGHTS_WAIT_STEP_MS);
		await vi.advanceTimersByTimeAsync(INSIGHTS_WAIT_STEP_MS);
		await expect(waiting).resolves.toBeUndefined();
		vi.useRealTimers();
	});

	it('fails the page when the refresh fails, and tries again on the next one', async () => {
		const repo = fakeRepo({
			refreshState: vi.fn(async () => ({ watermark: null, refreshedAt: null })),
			refresh: vi
				.fn()
				.mockRejectedValueOnce(new Error('no primary'))
				.mockResolvedValueOnce({ orders: 0, rows: 0 }),
		});
		const ctx = context(repo);
		await expect(ctx.fresh()).rejects.toThrow('no primary');
		expect(await ctx.fresh()).toBe(NOW.toISOString());
	});
});

describe('runInsightsRefresh', () => {
	it('refreshes with the current settings under the Insights lease', async () => {
		const leases = new MemoryLeases();
		const repo = fakeRepo({ refresh: vi.fn(async () => ({ orders: 3, rows: 7 })) });
		const acquire = vi.spyOn(leases, 'acquire');
		expect(await runInsightsRefresh(repo as never, 'recent', NOW, { leases, holder: 'worker-a' })).toEqual({
			orders: 3,
			rows: 7,
		});
		expect(repo.refresh).toHaveBeenCalledWith({ mode: 'recent', settings: SETTINGS, now: NOW });
		expect(acquire).toHaveBeenCalledWith(
			INSIGHTS_REFRESH_LEASE,
			expect.stringMatching(/^worker-a:[0-9a-f]{8}$/),
			INSIGHTS_REFRESH_LEASE_MS,
		);
	});

	it('does nothing while another holds the lease, and passes a failure on', async () => {
		const leases = new MemoryLeases();
		await leases.acquire(INSIGHTS_REFRESH_LEASE, 'api-b', 60_000);
		const repo = fakeRepo();
		expect(await runInsightsRefresh(repo as never, 'changed', NOW, { leases, holder: 'worker-a' })).toBeNull();
		expect(repo.refresh).not.toHaveBeenCalled();
		const failing = fakeRepo({ refresh: vi.fn().mockRejectedValueOnce(new Error('boom')) });
		await expect(
			runInsightsRefresh(failing as never, 'changed', NOW, { leases: new MemoryLeases(), holder: 'worker-a' }),
		).rejects.toThrow('boom');
	});
});
