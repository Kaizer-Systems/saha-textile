import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AssetDisposal, type FixedAsset, type FixedAssetWrite } from '@saha-textile/contracts';
import { ACCUMULATED_DEPRECIATION, assetRulesOn, istDay } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesModule } from '../src/accounts-templates/accounts-templates.module';
import { AppModule } from '../src/app.module';
import { AssetUndoService } from '../src/assets/asset-undo.service';
import { AssetsController } from '../src/assets/assets.controller';
import { AssetsModule } from '../src/assets/assets.module';
import { AssetsService } from '../src/assets/assets.service';
import { RecurringService } from '../src/assets/recurring.service';
import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { CashModule } from '../src/cash/cash.module';
import { DateRulesModule } from '../src/date-rules/date-rules.module';
import { GstModule } from '../src/gst/gst.module';
import { LedgerModule } from '../src/ledger/ledger.module';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('assets_problem_', 'undo_problem_', 'eb_problem_');

import { cashPaymentsOver, person } from './cash-box-people';
import { dayChecks, dayRefusal } from './day-checks';

/** Fixed assets and their monthly depreciation (accounts brief R1–R4). */

const at = '2026-12-01T06:00:00.000Z';
const now = new Date(at);
const refusal = (code: string) => ({ response: { message: code } });
const accountant = { userId: 'adm_acc', permissions: ['accounts.post'] } as never;

const CHART = {
	groups: [{ id: 'g_fa', systemKey: 'fixed_assets' }],
	ledgers: [
		{ id: 'led_furniture', groupId: 'g_fa', name: 'Furniture and fittings', roles: [] },
		{ id: 'led_dep', groupId: 'g_exp', name: 'Depreciation', roles: ['depreciation'] },
	],
};

const write = (over: Partial<FixedAssetWrite> = {}): FixedAssetWrite => ({
	name: 'Billing counter',
	categoryKey: 'furniture',
	locationId: 'loc_bar',
	costINR: 60_000,
	putToUseOn: '2026-04-10',
	method: 'slm',
	lifeMonths: 120,
	residualINR: 0,
	run: 'monthly',
	taxRatePct: 10,
	inputGst: 'claimed',
	reference: 'BILL-9',
	acquisition: { kind: 'post', ledgerId: 'led_hdfc' },
	...over,
});

/** An asset in the register, rupees as kept, paise for what it has taken. */
const asset = (id: string, over: Partial<FixedAsset> = {}): FixedAsset => ({
	name: `Asset ${id}`,
	categoryKey: 'furniture',
	locationId: 'loc_bar',
	costINR: 120_000,
	putToUseOn: '2026-04-10',
	method: 'slm',
	lifeMonths: 120,
	residualINR: 0,
	run: 'monthly',
	taxRatePct: 10,
	inputGst: 'claimed',
	reference: '',
	id,
	tag: `FA-${id}`,
	status: 'active',
	disposedOn: null,
	disposalINR: null,
	accumulatedPaise: 700_000,
	depreciatedThrough: '2026-10',
	charges: [],
	disposal: null,
	disposalRuns: 0,
	salesTakenBack: [],
	cancellation: null,
	assetLedgerId: 'led_furniture',
	acquisitionVoucherId: null,
	createdBy: 'adm_acc',
	createdAt: at,
	updatedAt: at,
	version: 3,
	...over,
});

function build(
	options: {
		assets?: FixedAsset[];
		chart?: unknown;
		posted?: Record<string, { id: string }>;
		insertFails?: unknown;
		saveFails?: unknown;
	} = {},
) {
	const store = new Map((options.assets ?? []).map((a) => [a.id, a]));
	const repo = {
		list: async () => [...store.values()],
		get: async (id: string) => store.get(id) ?? null,
		count: vi.fn(async (_context?: unknown) => store.size),
		insert: vi.fn(async (next: FixedAsset, _context?: unknown) => {
			if (options.insertFails !== undefined) throw options.insertFails;
			store.set(next.id, next);
		}),
		save: vi.fn(async (next: FixedAsset, expectedVersion: number, _context?: unknown) => {
			if (options.saveFails !== undefined) throw options.saveFails;
			if (store.get(next.id)?.version !== expectedVersion) throw new Error('fixed_asset_changed');
			const saved = { ...next, version: expectedVersion + 1 };
			store.set(next.id, saved);
			return saved;
		}),
	};
	let made = 0;
	let posted = 0;
	const ledger = {
		chart: async () => options.chart ?? CHART,
		ensureRoleLedger: vi.fn(async (_role: string, _name: string, _group: string, _by: string | null) => {
			if (!((options.chart ?? CHART) as typeof CHART).groups.length)
				throw new BadRequestException('books_not_set_up');
			return `led_new_${++made}`;
		}),
		post: vi.fn(async (request: { date: string }, _context: unknown, _by: string | null) => ({
			id: `jv_${++posted}`,
			date: request.date,
		})),
	};
	const service = new AssetsService(
		repo as never,
		ledger as never,
		{ findVoucherByKey: async (key: string) => options.posted?.[key] ?? null } as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		dayChecks(),
		undefined,
		cashPaymentsOver(async () => [{ ledgerId: 'led_cash', locationId: 'loc_bar' }]),
	);
	return { service, repo, ledger, store };
}

describe('the fixed asset register (R1, R4)', () => {
	it('lists the register, and refuses an asset that isn’t in it', async () => {
		const { service } = build({ assets: [asset('a1')] });
		expect((await service.list()).map((a) => a.id)).toEqual(['a1']);
		expect((await service.get('a1')).tag).toBe('FA-a1');
		const missing = service.get('a9');
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(missing).rejects.toMatchObject(refusal('fixed_asset_not_found'));
	});
});

describe('adding a fixed asset (R2)', () => {
	it('tags it, puts it in its kind’s ledger, and posts its purchase against the ledger it was paid from', async () => {
		const { service, ledger, repo } = build({ assets: [asset('a1'), asset('a2')] });
		const added = await service.create(write(), accountant, now);
		expect(ledger.ensureRoleLedger).not.toHaveBeenCalled();
		expect(added).toMatchObject({
			name: 'Billing counter',
			tag: 'FA-0003',
			status: 'active',
			assetLedgerId: 'led_furniture',
			acquisitionVoucherId: 'jv_1',
			accumulatedPaise: 0,
			depreciatedThrough: null,
			createdBy: 'adm_acc',
			createdAt: at,
			version: 0,
		});
		expect(added).not.toHaveProperty('acquisition');
		expect(ledger.post).toHaveBeenCalledWith(
			{
				kind: 'journal',
				date: '2026-04-10',
				narration: 'Fixed asset FA-0003 · Billing counter',
				source: { type: 'fixedAsset', id: added.id, number: 'FA-0003' },
				idempotencyKey: `fixedAsset:${added.id}`,
				lines: [
					{ ledger: { id: 'led_furniture' }, locationId: 'loc_bar', debitPaise: 6_000_000 },
					{ ledger: { id: 'led_hdfc' }, locationId: 'loc_bar', creditPaise: 6_000_000 },
				],
				mayPostWhenClosed: false,
			},
			{ session: 'tx' },
			'adm_acc',
		);
		expect(repo.insert).toHaveBeenCalledWith(added, { session: 'tx' });
	});

	it('is bought out of a cash box only by somebody who works there (R4-18)', async () => {
		const chart = {
			groups: [...CHART.groups, { id: 'g_cash', systemKey: 'cash_in_hand', parentId: null }],
			ledgers: [...CHART.ledgers, { id: 'led_cash', groupId: 'g_cash', name: 'Till at Baranagar', roles: [] }],
		};
		const bought = write({ acquisition: { kind: 'post', ledgerId: 'led_cash' } });
		const elsewhere = build({ chart });
		await expect(elsewhere.service.create(bought, person('adm_gar'), now)).rejects.toMatchObject({
			status: 403,
			response: { issues: [{ code: 'location_out_of_scope', params: { cashBox: 1 } }] },
		});
		expect(elsewhere.ledger.post).not.toHaveBeenCalled();
		expect(elsewhere.store.size).toBe(0);
		for (const by of [person('adm_bar'), person('adm_owner', true)]) {
			const own = build({ chart });
			expect(await own.service.create(bought, by, now)).toMatchObject({ acquisitionVoucherId: 'jv_1' });
		}
		// One already in the books names the ledger that holds its cost: no money moves, so no box is asked about.
		expect(
			await build({ chart }).service.create(write({ acquisition: { kind: 'books' } }), person('adm_gar'), now),
		).toMatchObject({ acquisitionVoucherId: null });
	});

	it('makes the kind’s ledger when the chart hasn’t got it, and posts nothing for a purchase already in the books', async () => {
		const { service, ledger } = build();
		const added = await service.create(
			write({ categoryKey: 'computers', acquisition: { kind: 'books' } }),
			undefined,
		);
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'fixed_asset_computers',
			'Computers',
			'fixed_assets',
			null,
		);
		expect(ledger.post).not.toHaveBeenCalled();
		expect(added).toMatchObject({
			tag: 'FA-0001',
			assetLedgerId: 'led_new_1',
			acquisitionVoucherId: null,
			createdBy: null,
		});
	});

	it('refuses a kind it doesn’t know, a residual value above cost, and books with no Fixed assets group', async () => {
		const refused = build().service.create(write({ categoryKey: 'jewellery' }), accountant);
		await expect(refused).rejects.toBeInstanceOf(BadRequestException);
		await expect(refused).rejects.toMatchObject(refusal('asset_category_unknown'));
		await expect(build().service.create(write({ residualINR: 60_001 }), accountant)).rejects.toMatchObject(
			refusal('asset_residual_above_cost'),
		);
		await expect(
			build({ chart: { groups: [], ledgers: [] } }).service.create(write(), accountant),
		).rejects.toMatchObject(refusal('books_not_set_up'));
	});

	it('says someone saved first when its tag was just taken, and passes on any other failure', async () => {
		const taken = build({ insertFails: new Error('fixed_asset_tag_taken') }).service.create(write(), accountant);
		await expect(taken).rejects.toBeInstanceOf(ConflictException);
		await expect(taken).rejects.toMatchObject(refusal('fixed_asset_changed'));
		const diskFull = new Error('disk full');
		await expect(build({ insertFails: diskFull }).service.create(write(), accountant)).rejects.toBe(diskFull);
		const odd = { code: 'not an error' };
		await expect(build({ insertFails: odd }).service.create(write(), accountant)).rejects.toBe(odd);
	});
});

describe('one asset for one opening of the form (R5-15)', () => {
	const form = (over: Record<string, unknown> = {}) => ({ ...write(over), requestKey: 'fixed-asset-1' });
	const code = (error: { getResponse: () => { issues: unknown } }) => error.getResponse().issues;
	const said = (tag: string) => [
		{ path: 'request', code: 'asset_already_added', message: 'asset_already_added', params: { tag } },
	];

	it('answers a second press with the first one’s asset, and posts its purchase once', async () => {
		const { service, ledger, store } = build();
		const added = await service.add(form(), accountant, now);
		expect(added.id).toBe('fa_fixed-asset-1');
		expect(await service.add(form(), accountant, now)).toEqual(added);
		expect(ledger.post).toHaveBeenCalledTimes(1);
		expect(store.size).toBe(1);
	});

	it('finds the asset the other press added at the same moment', async () => {
		const { service, repo, store } = build({ insertFails: new Error('fixed_asset_tag_taken') });
		const other = { ...asset('fa_fixed-asset-1'), ...write(), acquisitionVoucherId: 'jv_9' };
		repo.insert.mockImplementationOnce(async () => {
			store.set(other.id, other);
			throw new Error('fixed_asset_tag_taken');
		});
		expect((await service.add(form(), accountant, now)).acquisitionVoucherId).toBe('jv_9');
	});

	it.each([
		['another cost', { costINR: 61_000 }],
		['another name', { name: 'Glass counter' }],
		['another kind', { categoryKey: 'computers' }],
		['another place', { locationId: 'loc_other' }],
		['another day', { putToUseOn: '2026-11-02' }],
		['a purchase already in the books', { acquisition: { kind: 'books' } }],
	])('refuses the same form with other details, by the first one’s tag: %s', async (_what, over) => {
		const { service, ledger } = build();
		const { tag } = await service.add(form(), accountant, now);
		const refused = await service.add(form(over), accountant, now).catch((error) => error);
		expect(refused).toBeInstanceOf(ConflictException);
		expect(code(refused)).toEqual(said(tag));
		expect(ledger.post).toHaveBeenCalledTimes(1);
	});
});

describe('changing and disposing of an asset (R4)', () => {
	const { acquisition: _acquisition, costINR: _cost, putToUseOn: _put, ...editable } = write();
	const edit = (over: Record<string, unknown> = {}) => ({ ...editable, version: 3, ...over }) as never;

	it('changes the details over the version read, and refuses once it is disposed of', async () => {
		const { service } = build({ assets: [asset('a1'), asset('a_gone', { status: 'disposed' })] });
		expect(await service.update('a1', edit({ name: 'Counter' }), now)).toMatchObject({
			name: 'Counter',
			costINR: 120_000,
			updatedAt: at,
			version: 4,
		});
		const stale = service.update('a1', edit());
		await expect(stale).rejects.toBeInstanceOf(ConflictException);
		await expect(stale).rejects.toMatchObject(refusal('fixed_asset_changed'));
		await expect(service.update('a_gone', edit())).rejects.toMatchObject(refusal('fixed_asset_disposed'));
	});

	it('checks the kind and keeps the residual value within its cost', async () => {
		const { service } = build({ assets: [asset('a1')] });
		await expect(service.update('a1', edit({ categoryKey: 'jewellery' }))).rejects.toMatchObject(
			refusal('asset_category_unknown'),
		);
		await expect(service.update('a1', edit({ residualINR: 120_001 }))).rejects.toMatchObject(
			refusal('asset_residual_above_cost'),
		);
	});

	it('passes on any other failure to save', async () => {
		const diskFull = new Error('disk full');
		await expect(build({ assets: [asset('a1')], saveFails: diskFull }).service.update('a1', edit())).rejects.toBe(
			diskFull,
		);
		const odd = { code: 'not an error' };
		await expect(build({ assets: [asset('a1')], saveFails: odd }).service.update('a1', edit())).rejects.toBe(odd);
	});

	it('disposes of it once, not before it was put to use, keeping the day and what it fetched', async () => {
		const chart = {
			groups: [...CHART.groups, { id: 'g_bank', systemKey: 'bank_accounts' }],
			ledgers: [...CHART.ledgers, { id: 'led_hdfc', groupId: 'g_bank', name: 'HDFC', roles: [], active: true }],
		};
		const { service, ledger } = build({ assets: [asset('a1')], chart });
		const going = (over: Record<string, unknown>) =>
			AssetDisposal.parse({ on: '2026-11-20', proceedsINR: 0, version: 3, ...over });
		await expect(service.dispose('a1', going({ on: '2026-04-09' }), accountant, now)).rejects.toMatchObject(
			dayRefusal('fixed_asset_disposed_before_use'),
		);
		await expect(service.dispose('a1', going({ on: '2026-12-02' }), accountant, now)).rejects.toMatchObject(
			dayRefusal('asset_disposal_in_future'),
		);
		const sold = going({ proceedsINR: 15_000, receivedInLedgerId: 'led_hdfc' });
		expect(await service.dispose('a1', sold, accountant, now)).toMatchObject({
			status: 'disposed',
			disposedOn: '2026-11-20',
			disposalINR: 15_000,
			disposal: { voucherId: 'jv_1', bookedOn: '2026-11-20' },
			updatedAt: at,
			version: 4,
		});
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({ idempotencyKey: 'fixedAssetDisposal:a1:1' });
		await expect(
			service.dispose('a1', going({ on: '2026-11-21', version: 4 }), accountant, now),
		).rejects.toMatchObject(refusal('fixed_asset_disposed'));
	});
});

describe('a month’s depreciation (R3)', () => {
	/** ₹1,000 a month each (straight line), two at the warehouse and one at the shop. */
	const ASSETS = [
		asset('a1'),
		// Put to use in November: its first month.
		asset('a2', {
			categoryKey: 'computers',
			costINR: 36_000,
			lifeMonths: 36,
			putToUseOn: '2026-11-05',
			accumulatedPaise: 0,
			depreciatedThrough: null,
		}),
		asset('a3', { locationId: 'loc_shop', costINR: 60_000, lifeMonths: 60, accumulatedPaise: 700_000 }),
		// Already depreciated for November, and one with nothing left to take.
		asset('a4', { depreciatedThrough: '2026-11' }),
		asset('a5', { accumulatedPaise: 12_000_000 }),
	];

	it('previews each asset’s depreciation and its book value after, or the journal the month was posted in', async () => {
		const run = await build({ assets: ASSETS }).service.preview('2026-11');
		expect(run).toMatchObject({ month: '2026-11', totalPaise: 300_000, voucherId: null });
		expect(run.rows.map((r) => [r.assetId, r.thisMonthPaise, r.bookValueAfterPaise])).toEqual([
			['a1', 100_000, 11_200_000],
			['a2', 100_000, 3_500_000],
			['a3', 100_000, 5_200_000],
		]);
		expect(run.rows[0]).toMatchObject({
			tag: 'FA-a1',
			name: 'Asset a1',
			method: 'slm',
			lifeMonths: 120,
			costPaise: 12_000_000,
		});
		const posted = await build({
			assets: ASSETS,
			posted: { 'depreciation:2026-11': { id: 'jv_dep' } },
		}).service.preview('2026-11');
		expect(posted).toEqual({
			month: '2026-11',
			rows: [],
			totalPaise: 0,
			voucherId: 'jv_dep',
			needResidual: [],
			needEarlier: [],
		});
	});

	it('posts the month once as one journal per location, making Accumulated depreciation, and keeps what each took', async () => {
		const { service, ledger, repo } = build({ assets: ASSETS });
		const run = await service.post('2026-11', accountant, now);
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'accumulated_depreciation',
			'Accumulated depreciation',
			'fixed_assets',
			'adm_acc',
		);
		expect(ledger.post).toHaveBeenCalledWith(
			{
				kind: 'journal',
				date: '2026-11-30',
				narration: 'Depreciation for 2026-11',
				source: { type: 'depreciation', id: '2026-11', number: null },
				idempotencyKey: 'depreciation:2026-11',
				lines: [
					{ ledger: { id: 'led_dep' }, locationId: 'loc_bar', debitPaise: 200_000 },
					{ ledger: { id: 'led_new_1' }, locationId: 'loc_bar', creditPaise: 200_000 },
					{ ledger: { id: 'led_dep' }, locationId: 'loc_shop', debitPaise: 100_000 },
					{ ledger: { id: 'led_new_1' }, locationId: 'loc_shop', creditPaise: 100_000 },
				],
				mayPostWhenClosed: false,
				late: 'automatic',
			},
			{ session: 'tx' },
			'adm_acc',
		);
		expect(
			repo.save.mock.calls.map(([saved, version, context]) => [
				saved.id,
				saved.accumulatedPaise,
				saved.depreciatedThrough,
				saved.updatedAt,
				version,
				context,
			]),
		).toEqual([
			['a1', 800_000, '2026-11', at, 3, { session: 'tx' }],
			['a2', 100_000, '2026-11', at, 3, { session: 'tx' }],
			['a3', 800_000, '2026-11', at, 3, { session: 'tx' }],
		]);
		expect(run).toMatchObject({ month: '2026-11', totalPaise: 300_000, voucherId: 'jv_1' });
		expect(run.rows).toHaveLength(3);
	});

	it('uses Accumulated depreciation when the chart has it, posting by nobody when no one is signed in', async () => {
		const chart = {
			...CHART,
			ledgers: [
				...CHART.ledgers,
				{ id: 'led_acc', groupId: 'g_fa', name: ACCUMULATED_DEPRECIATION.name, roles: [] },
			],
		};
		const { service, ledger } = build({ assets: [asset('a1')], chart });
		await service.post('2026-11', undefined);
		expect(ledger.ensureRoleLedger).not.toHaveBeenCalled();
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			lines: [expect.anything(), { ledger: { id: 'led_acc' }, locationId: 'loc_bar', creditPaise: 100_000 }],
		});
		expect(ledger.post.mock.calls[0]?.[2]).toBeNull();
	});

	it('refuses a month posted already, a month with nothing to take, a month before an earlier one, and books without depreciation', async () => {
		await expect(
			build({ assets: ASSETS, posted: { 'depreciation:2026-11': { id: 'jv_dep' } } }).service.post(
				'2026-11',
				accountant,
			),
		).rejects.toMatchObject(refusal('depreciation_posted'));
		await expect(build({ assets: ASSETS }).service.post('2026-03', accountant)).rejects.toMatchObject(
			refusal('depreciation_nothing'),
		);
		// September not posted yet, or put to use in August and never depreciated.
		for (const behind of [
			asset('a6', { depreciatedThrough: '2026-09' }),
			asset('a7', { putToUseOn: '2026-08-01', depreciatedThrough: null, accumulatedPaise: 0 }),
		])
			await expect(
				build({ assets: [asset('a1'), behind] }).service.post('2026-11', accountant),
			).rejects.toMatchObject(refusal('depreciation_earlier_month_first'));
		await expect(
			build({ assets: ASSETS, chart: { ...CHART, ledgers: CHART.ledgers.slice(0, 1) } }).service.post(
				'2026-11',
				accountant,
			),
		).rejects.toMatchObject(refusal('books_not_set_up'));
	});
});

describe('the asset routes and module', () => {
	it('hand each call to the service with its permission and code, and are wired into the app', async () => {
		const assets = new Proxy(
			{},
			{
				get:
					(_t, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new AssetsController(assets as never, {} as never, {} as never);
		const body = { ...write(), requestKey: 'fixed-asset-1' };
		const disposal = AssetDisposal.parse({ on: '2026-11-20', proceedsINR: 0, version: 3 });
		const change = { name: 'x', version: 3 } as never;
		expect([
			await c.list(),
			c.preview('2026-11'),
			c.post('2026-11', accountant),
			c.post('2026-11'),
			c.get('a1'),
			c.create(body, accountant),
			c.create(body),
			c.update('a1', change),
			c.disposePreview('a1', disposal, accountant),
			c.dispose('a1', disposal, accountant),
		]).toEqual([
			// The register shows the assets of the locations the reader may see: with nobody signed in, none.
			[],
			['preview', '2026-11'],
			['post', '2026-11', accountant],
			['post', '2026-11', undefined],
			['get', 'a1'],
			['add', body, accountant],
			['add', body, undefined],
			['update', 'a1', change],
			['disposalPreview', 'a1', disposal, accountant],
			['dispose', 'a1', disposal, accountant],
		]);
		const perm = (m: Exclude<keyof AssetsController, 'recurring'>) =>
			new Reflector().get(PERMISSIONS_KEY, AssetsController.prototype[m]);
		expect((['list', 'preview', 'post', 'get', 'create', 'update', 'dispose'] as const).map(perm)).toEqual([
			['accounts.index'],
			['accounts.index'],
			['accounts.post'],
			['accounts.index'],
			['accounts.post'],
			['accounts.edit'],
			['accounts.post'],
		]);
		const code = (m: keyof AssetsController) => Reflect.getMetadata('__httpCode__', AssetsController.prototype[m]);
		expect([code('post'), code('dispose')]).toEqual([200, 200]);
		expect(Reflect.getMetadata('imports', AssetsModule)).toEqual([
			LedgerModule,
			GstModule,
			AccountsTemplatesModule,
			DateRulesModule,
			CashModule,
		]);
		expect(Reflect.getMetadata('providers', AssetsModule)).toEqual([
			AssetsService,
			AssetUndoService,
			RecurringService,
		]);
		expect(AppModule.forRoot({} as never).imports).toContain(AssetsModule);
	});

	it('hand the recurring entries to their service, reading with accounts.index and changing with accounts.edit', async () => {
		const recurring = {
			list: vi.fn(() => ['list']),
			create: vi.fn((...args: unknown[]) => ['create', ...args]),
			update: vi.fn((...args: unknown[]) => ['update', ...args]),
			remove: vi.fn(async () => undefined),
		};
		const c = new AssetsController({} as never, recurring as never, {} as never);
		const entry = { what: 'Shop rent' } as never;
		const change = { what: 'Shop rent', version: 1 } as never;
		expect([
			c.recurringList(),
			c.recurringCreate(entry, accountant),
			c.recurringCreate(entry),
			c.recurringUpdate('rec_1', change, accountant),
		]).toEqual([
			['list'],
			['create', entry, accountant],
			['create', entry, undefined],
			['update', 'rec_1', change, accountant],
		]);
		expect(await c.recurringDelete('rec_1', accountant)).toBeUndefined();
		expect(recurring.remove).toHaveBeenCalledWith('rec_1', accountant);
		const routes = ['recurringList', 'recurringCreate', 'recurringUpdate', 'recurringDelete'] as const;
		const perm = (m: (typeof routes)[number]) =>
			new Reflector().get(PERMISSIONS_KEY, AssetsController.prototype[m]);
		expect(routes.map(perm)).toEqual([['accounts.index'], ['accounts.edit'], ['accounts.edit'], ['accounts.edit']]);
		expect(Reflect.getMetadata('__httpCode__', AssetsController.prototype.recurringDelete)).toBe(204);
		// Declared before ":id", so "recurring" is never read as an asset's id.
		const order = Object.getOwnPropertyNames(AssetsController.prototype);
		for (const route of routes) expect(order.indexOf(route)).toBeLessThan(order.indexOf('get'));
	});

	it('offers the kinds of asset with their presets and the residual percent, before an asset by id', () => {
		const c = new AssetsController({} as never, {} as never, {} as never);
		const rules = assetRulesOn(istDay(new Date()));
		expect(c.categories()).toEqual({ categories: rules.categories, residualPercent: rules.residualPercent });
		expect(new Reflector().get(PERMISSIONS_KEY, AssetsController.prototype.categories)).toEqual([
			['accounts.index', 'expense_bill.create'],
		]);
		expect(Reflect.getMetadata('path', AssetsController.prototype.categories)).toBe('categories');
		// Routes are matched in the order they are declared: "categories" must come before ":id".
		const order = Object.getOwnPropertyNames(AssetsController.prototype);
		expect(order.indexOf('categories')).toBeLessThan(order.indexOf('get'));
	});
});

describe('equipment from an expense bill (brief 26 revision 10, H5)', () => {
	it('finds or makes its kind’s ledger, and refuses a kind it doesn’t know', async () => {
		const { service, ledger } = build();
		expect(await service.assetLedgerFor('furniture', null)).toBe('led_furniture');
		expect(await service.assetLedgerFor('computers', 'adm_acc')).toBe('led_new_1');
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'fixed_asset_computers',
			'Computers',
			'fixed_assets',
			'adm_acc',
		);
		await expect(service.assetLedgerFor('spaceships', null)).rejects.toThrow('asset_category_unknown');
	});

	const laptop = {
		name: 'Laptop for the accounts desk',
		categoryKey: 'computers',
		locationId: 'loc_gar',
		costINR: 62_000,
		putToUseOn: '2026-11-04',
		inputGst: 'claimed' as const,
	};
	const step = { session: 'the bill’s' };

	it('adds the line to the register, its purchase already in the books, with its kind’s life, rate and residual', async () => {
		const { service, ledger, repo } = build();
		// Judged before the bill is posted, saved in the step that posts it, under the bill's number.
		const judged = await service.forBill(laptop, accountant);
		expect(repo.insert).not.toHaveBeenCalled();
		const added = await service.addForBill(judged, 'EB/26-27/000042 · Dell', now, step);
		expect(repo.count).toHaveBeenCalledExactlyOnceWith(step);
		expect(repo.insert).toHaveBeenCalledExactlyOnceWith(added, step);
		expect(added).toMatchObject({
			name: 'Laptop for the accounts desk',
			reference: 'EB/26-27/000042 · Dell',
			categoryKey: 'computers',
			costINR: 62_000,
			method: 'slm',
			lifeMonths: 36,
			residualINR: 3_100,
			taxRatePct: 40,
			inputGst: 'claimed',
			acquisitionVoucherId: null,
		});
		expect(ledger.post).not.toHaveBeenCalled();
		await expect(service.forBill({ ...laptop, categoryKey: 'spaceships' }, accountant)).rejects.toThrow(
			'asset_category_unknown',
		);
	});

	it('undoes the bill’s step when the tag was just taken, and passes on any other failure', async () => {
		const adding = async (insertFails: unknown) => {
			const { service } = build({ insertFails });
			return service.addForBill(await service.forBill(laptop, accountant), 'EB/26-27/000042', now, step);
		};
		const taken = adding(new Error('fixed_asset_tag_taken'));
		await expect(taken).rejects.toBeInstanceOf(ConflictException);
		await expect(taken).rejects.toMatchObject(refusal('fixed_asset_changed'));
		const down = new Error('disk full');
		await expect(adding(down)).rejects.toBe(down);
	});
});
