import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { InsightStaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { canSee, InsightsStoreService } from '../src/insights/insights-store.service';

import { dateRulesOver, refusedDay } from './date-rules-memory';
import { context, fakeRepo, NOW, principal, SETTINGS } from './insights-fixtures';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ins_problem_');

/** Business Insights: Settings › Insights, day notes, saved charts and boards. */

const OWNER = principal(['insights.index', 'insights.create', 'insights.export', 'stock.cost', 'accounts.index']);
const MANAGER = principal(['insights.index', 'insights.create'], 'u-mgr');
const store = (repo = fakeRepo()) => ({
	repo,
	service: new InsightsStoreService(
		context(repo, { 'u-owner': { displayName: 'Owner' }, 'u-mgr': { displayName: 'Manager' } }),
		dateRulesOver(),
	),
});
const spec = {
	measure: 'sales',
	dim: 'month',
	split: null,
	type: 'bar',
	preset: 'this_fy',
	from: null,
	to: null,
	compare: 'none',
	filters: {},
	top: 12,
} as const;

describe('canSee', () => {
	const viewer = { userId: 'u1', admin: false, roleIds: ['r1'] };
	it('opens an item to its maker, everyone, its roles or the Administrator', () => {
		expect(canSee({ ownerId: 'u1', openTo: 'me', roleIds: [] }, viewer)).toBe(true);
		expect(canSee({ ownerId: 'u2', openTo: 'all', roleIds: [] }, viewer)).toBe(true);
		expect(canSee({ ownerId: 'u2', openTo: 'roles', roleIds: ['r1'] }, viewer)).toBe(true);
		expect(canSee({ ownerId: 'u2', openTo: 'roles', roleIds: ['r9'] }, viewer)).toBe(false);
		expect(canSee({ ownerId: 'u2', openTo: 'me', roleIds: [] }, viewer)).toBe(false);
		expect(canSee({ ownerId: 'u2', openTo: 'me', roleIds: [] }, { ...viewer, admin: true })).toBe(true);
	});
});

describe('access and settings', () => {
	it('tells the page what the person may see and do', async () => {
		const { service } = store();
		expect(await service.access(OWNER)).toMatchObject({
			cost: true,
			accounts: true,
			create: true,
			export: true,
			manage: false,
			attributes: [{ code: 'fabric' }],
			settings: SETTINGS,
		});
	});

	it('saves settings and rewrites the summaries when kinds or attributes change', async () => {
		const { repo, service } = store();
		const input = { ...SETTINGS, kindLevel: 2 };
		expect(await service.saveSettings(OWNER, input)).toMatchObject({ kindLevel: 2, revision: 4 });
		expect(repo.saveSettings).toHaveBeenCalledWith(input, 'Owner', NOW, undefined);
		expect(repo.refresh).toHaveBeenCalledWith(expect.objectContaining({ mode: 'all' }));
	});

	it('leaves the summaries alone when only seasons change, and logs a failed rebuild', async () => {
		const quiet = store();
		await quiet.service.saveSettings(OWNER, { ...SETTINGS, seasons: [] });
		expect(quiet.repo.refresh).not.toHaveBeenCalled();
		const failing = store(fakeRepo({ refresh: vi.fn(async () => Promise.reject(new Error('down'))) }));
		await failing.service.saveSettings(OWNER, {
			...SETTINGS,
			attributeRoles: { fabric: null, colour: null, occasion: null },
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(failing.repo.refresh).toHaveBeenCalled();
	});

	it('takes a season of any past year and one within the planning horizon, and judges only what changed', async () => {
		const { repo, service } = store();
		// Saved long ago, further ahead than plans go now.
		const [puja, , wedding] = SETTINGS.seasons;
		const far = { id: 'far', name: { en: 'Far' }, from: '2028-01-01', to: '2028-01-05' };
		const saved = { ...SETTINGS, seasons: [puja, wedding, far] } as typeof SETTINGS;
		repo.settings.mockResolvedValue(saved);
		const sent = (changed: Record<string, string>) =>
			refusedDay(
				service.saveSettings(OWNER, { ...saved, seasons: [puja, { ...wedding, ...changed }, far] } as never),
			);
		expect(await sent({})).toBe('taken');
		expect(await sent({ from: '2019-11-15', to: '2020-02-15' })).toBe('taken');
		expect(await sent({ from: '2027-11-15', to: '2027-11-29' })).toBe('taken');
		expect(await sent({ from: '2027-11-15', to: '2027-12-15' })).toEqual({
			code: 'date_beyond_horizon',
			path: 'seasons.1.to',
			field: 'insightSeason.to',
			sent: '2027-12-15',
			first: undefined,
			last: '2027-11-29',
		});
		expect(await sent({ from: '2027-02-16' })).toMatchObject({ code: 'date_after_end', path: 'seasons.1.from' });
		expect(repo.saveSettings).toHaveBeenCalledTimes(3);
	});

	it('refuses a stale save and passes other errors on', async () => {
		const stale = store(
			fakeRepo({ saveSettings: vi.fn(async () => Promise.reject(new InsightStaleRevisionError())) }),
		);
		await expect(stale.service.saveSettings(OWNER, SETTINGS)).rejects.toBeInstanceOf(ConflictException);
		const broken = store(fakeRepo({ saveSettings: vi.fn(async () => Promise.reject(new Error('disk'))) }));
		await expect(broken.service.saveSettings(OWNER, SETTINGS)).rejects.toThrow('disk');
	});

	it('rebuilds every summary on request', async () => {
		const { repo, service } = store(fakeRepo({ refresh: vi.fn(async () => ({ orders: 10, rows: 30 })) }));
		expect(await service.rebuild(OWNER)).toEqual({ orders: 10, rows: 30, refreshedAt: NOW.toISOString() });
		expect(repo.refresh).toHaveBeenCalledWith({ mode: 'all', settings: SETTINGS, now: NOW });
	});
});

describe('notes', () => {
	const note = {
		id: 'n1',
		day: '2026-11-20',
		text: 'Courier strike',
		by: 'Owner',
		createdById: 'u-owner',
		createdAt: NOW.toISOString(),
	};

	it('lists notes, marking the reader’s own', async () => {
		const { service } = store(
			fakeRepo({ notes: vi.fn(async () => [note, { ...note, id: 'n2', createdById: 'u-mgr' }]) }),
		);
		const { items } = await service.notes(OWNER, { preset: 'this_month', compare: 'none' } as never);
		expect(items.map((item) => [item.id, item.mine])).toEqual([
			['n1', true],
			['n2', false],
		]);
	});

	it('pins a note in the writer’s name', async () => {
		const { repo, service } = store();
		const added = await service.addNote(OWNER, { day: '2026-11-20', text: 'Sale started' });
		expect(added).toMatchObject({ day: '2026-11-20', text: 'Sale started', by: 'Owner', mine: true });
		expect(repo.addNote).toHaveBeenCalledWith(expect.objectContaining({ createdById: 'u-owner' }));
	});

	it('answers a second save of a note with it, marking whose it is', async () => {
		const { service } = store(fakeRepo({ note: vi.fn(async () => note) }));
		const { createdById: _maker, ...shown } = note;
		expect(await service.noteAdded(OWNER, 'n1')).toEqual({ ...shown, mine: true });
		expect(await service.noteAdded(MANAGER, 'n1')).toMatchObject({ mine: false });
		await expect(store().service.noteAdded(OWNER, 'gone')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('pins a note only to a day the charts can show: from the books’ first day to today in India', async () => {
		const { repo, service } = store();
		const sent = (day: string) => refusedDay(service.addNote(OWNER, { day, text: 'Sale started' }));
		expect(await sent('2020-04-01')).toBe('taken');
		expect(await sent('2020-03-31')).toMatchObject({ code: 'date_before_books', first: '2020-04-01' });
		expect(await sent('2062-05-01')).toEqual({
			code: 'date_after_today',
			path: 'day',
			field: 'insightNote.day',
			sent: '2062-05-01',
			first: '2020-04-01',
			last: '2026-11-29',
		});
		expect(repo.addNote).toHaveBeenCalledTimes(1);
	});

	it('lets the writer or someone who manages take a note off', async () => {
		const { repo, service } = store(fakeRepo({ note: vi.fn(async () => note) }));
		await service.deleteNote(OWNER, 'n1');
		expect(repo.deleteNote).toHaveBeenCalledWith('n1');
		await expect(service.deleteNote(MANAGER, 'n1')).rejects.toBeInstanceOf(ForbiddenException);
		await service.deleteNote(principal(['insights.manage'], 'u-mgr'), 'n1');
		await expect(store().service.deleteNote(OWNER, 'gone')).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('charts', () => {
	const chart = {
		id: 'c1',
		name: 'By month',
		spec,
		openTo: 'me',
		roleIds: [],
		ownerId: 'u-mgr',
		ownerName: 'Manager',
		revision: 0,
		createdAt: NOW.toISOString(),
		updatedAt: NOW.toISOString(),
	};

	it('lists the charts the viewer may see', async () => {
		const { service } = store(
			fakeRepo({
				charts: vi.fn(async () => [
					{ ...chart, ownerName: 'Before' },
					{ ...chart, id: 'c2', ownerId: 'u-other', ownerName: 'Gone since' },
				]),
			}),
		);
		expect((await service.charts(MANAGER)).items.map((item) => [item.id, item.mine])).toEqual([['c1', true]]);
		// Each maker by the name they have now; the one kept stands when the account is gone.
		const names = (await service.charts(OWNER)).items.map((item) => item.ownerName);
		expect(names).toEqual(['Manager', 'Gone since']);
	});

	it('answers a second save of a chart with it as it is now', async () => {
		const { service } = store(fakeRepo({ chart: vi.fn(async () => chart) }));
		expect(await service.chartAdded(MANAGER, 'c1')).toEqual({ ...chart, mine: true });
		expect(await service.chartAdded(OWNER, 'c1')).toMatchObject({ mine: false });
		await expect(store().service.chartAdded(OWNER, 'gone')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('saves a new chart, refusing a cost figure without stock.cost', async () => {
		const { service } = store();
		expect(await service.createChart(MANAGER, { name: 'By month', spec, openTo: 'me', roleIds: [] })).toMatchObject(
			{ ownerId: 'u-mgr', mine: true },
		);
		await expect(
			service.createChart(MANAGER, {
				name: 'Margin',
				spec: { ...spec, measure: 'margin' },
				openTo: 'me',
				roleIds: [],
			}),
		).rejects.toBeInstanceOf(ForbiddenException);
		await expect(
			service.createChart(MANAGER, { name: 'Two', spec: { ...spec, second: 'cost' }, openTo: 'me', roleIds: [] }),
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(
			await service.createChart(MANAGER, {
				name: 'Two',
				spec: { ...spec, second: 'orders' },
				openTo: 'me',
				roleIds: [],
			}),
		).toMatchObject({ mine: true });
	});

	it('refuses stock value and purchase spend without stock.cost, and running costs without the books', async () => {
		const { service } = store();
		for (const measure of ['stockValue', 'purchaseSpend'] as const)
			await expect(
				service.createChart(MANAGER, {
					name: 'Stock',
					spec: { ...spec, source: 'stock', measure },
					openTo: 'me',
					roleIds: [],
				}),
			).rejects.toBeInstanceOf(ForbiddenException);
		await expect(
			service.createChart(MANAGER, {
				name: 'Costs',
				spec: { ...spec, source: 'costs', measure: 'runningCost' },
				openTo: 'me',
				roleIds: [],
			}),
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(
			await service.createChart(OWNER, {
				name: 'Costs',
				spec: { ...spec, source: 'costs', measure: 'runningCost' },
				openTo: 'me',
				roleIds: [],
			}),
		).toMatchObject({ mine: true });
	});

	it('changes and deletes only the maker’s charts', async () => {
		const { repo, service } = store(
			fakeRepo({
				chart: vi.fn(async (id: string) => (id === 'c1' ? chart : null)),
				saveChart: vi.fn(async (id: string, input: object) => ({ ...chart, ...input, id, revision: 1 })),
			}),
		);
		expect(
			await service.updateChart(MANAGER, 'c1', { name: 'x', spec, openTo: 'all', roleIds: [], revision: 0 }),
		).toMatchObject({ mine: true });
		expect(
			await service.updateChart(principal(['insights.manage'], 'u-owner'), 'c1', {
				name: 'x',
				spec,
				openTo: 'all',
				roleIds: [],
				revision: 0,
			}),
		).toMatchObject({ mine: false });
		await expect(
			service.updateChart(principal(['insights.create'], 'u-x'), 'c1', {
				name: 'x',
				spec,
				openTo: 'all',
				roleIds: [],
			}),
		).rejects.toBeInstanceOf(ForbiddenException);
		await expect(
			service.updateChart(MANAGER, 'gone', { name: 'x', spec, openTo: 'all', roleIds: [] }),
		).rejects.toBeInstanceOf(NotFoundException);
		await service.deleteChart(MANAGER, 'c1');
		expect(repo.deleteChart).toHaveBeenCalledWith('c1');
		await expect(service.deleteChart(principal([], 'u-x'), 'c1')).rejects.toBeInstanceOf(ForbiddenException);
		await expect(service.deleteChart(MANAGER, 'gone')).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('boards', () => {
	const board = {
		id: 'b1',
		name: 'Monday',
		cards: [],
		dates: 'page',
		openTo: 'all',
		roleIds: [],
		homeFor: ['u-x'],
		ownerId: 'u-mgr',
		ownerName: 'Manager',
		revision: 2,
		createdAt: NOW.toISOString(),
		updatedAt: NOW.toISOString(),
	};
	const input = {
		name: 'Renamed',
		cards: [{ id: 'k1', widget: 'E2' as const, chartId: null, size: 'm' as const }],
		dates: 'page' as const,
		openTo: 'me' as const,
		roleIds: [],
		home: true,
		revision: 2,
	};

	it('answers a second save of a board with it as it is now', async () => {
		const { service } = store(fakeRepo({ board: vi.fn(async () => board) }));
		expect(await service.boardAdded(MANAGER, 'b1')).toMatchObject({ id: 'b1', name: 'Monday', mine: true });
		await expect(store().service.boardAdded(OWNER, 'gone')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('lists boards with whether each is mine and my home', async () => {
		const { service } = store(
			fakeRepo({
				boards: vi.fn(async () => [
					{ ...board, ownerName: 'Before' },
					{ ...board, id: 'b2', openTo: 'me', ownerId: 'u-y' },
				]),
			}),
		);
		expect(
			(await service.boards(principal([], 'u-x'))).items.map((item) => [
				item.id,
				item.mine,
				item.home,
				item.ownerName,
			]),
		).toEqual([['b1', false, true, 'Manager']]);
	});

	it('makes a board, home or not', async () => {
		const { repo, service } = store();
		await service.createBoard(MANAGER, { ...input, home: true });
		expect(repo.saveBoard.mock.calls[0]?.[1]).toMatchObject({ homeFor: ['u-mgr'], revision: undefined });
		await service.createBoard(MANAGER, { ...input, home: false });
		expect(repo.saveBoard.mock.calls[1]?.[1]).toMatchObject({ homeFor: [] });
	});

	it('lets the maker change a board and anyone who sees it take it as home', async () => {
		const { repo, service } = store(fakeRepo({ board: vi.fn(async (id: string) => (id === 'b1' ? board : null)) }));
		await service.updateBoard(MANAGER, 'b1', input);
		expect(repo.saveBoard.mock.calls[0]?.[1]).toMatchObject({ name: 'Renamed', homeFor: ['u-x', 'u-mgr'] });
		await service.updateBoard(principal([], 'u-x'), 'b1', { ...input, home: false });
		expect(repo.saveBoard.mock.calls[1]?.[1]).toMatchObject({ name: 'Monday', homeFor: [] });
		await expect(service.updateBoard(MANAGER, 'gone', input)).rejects.toBeInstanceOf(NotFoundException);
		const hidden = store(fakeRepo({ board: vi.fn(async () => ({ ...board, openTo: 'me' })) }));
		await expect(hidden.service.updateBoard(principal([], 'u-x'), 'b1', input)).rejects.toBeInstanceOf(
			NotFoundException,
		);
	});

	it('deletes only the maker’s boards', async () => {
		const { repo, service } = store(fakeRepo({ board: vi.fn(async (id: string) => (id === 'b1' ? board : null)) }));
		await service.deleteBoard(MANAGER, 'b1');
		expect(repo.deleteBoard).toHaveBeenCalledWith('b1');
		await expect(service.deleteBoard(principal([], 'u-x'), 'b1')).rejects.toBeInstanceOf(ForbiddenException);
		await expect(service.deleteBoard(MANAGER, 'gone')).rejects.toBeInstanceOf(NotFoundException);
	});
});
