import { ConflictException } from '@nestjs/common';
import { type AccountsTemplate, BOOK_PARTS, BusinessKind, type ChartTemplateContent } from '@saha-textile/contracts';
import {
	istDay,
	latestVersion,
	mergeCharts,
	monthEnd,
	StaleVersionError,
	starterTemplates,
	unlockedFor,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { ConvertController, ConvertService, lockFrom } from '../src/ledger/convert';
import { dayChecks, dayRefusal } from './day-checks';

/** Convert to another kind of business (Postings and Convert brief AC1, AC2; AC-D1, AC-D2). */

type Row = Record<string, unknown>;
const at = '2026-11-01T00:00:00.000Z';

const group = (id: string, systemKey: string | null, parentId: string | null, nature = 'equity') => ({
	id,
	systemKey,
	roles: [],
	name: id,
	parentId,
	nature,
	tradingAccount: false,
	order: 0,
	createdAt: at,
	updatedAt: at,
});
const ledger = (id: string, systemKey: string | null, groupId: string, nature = 'equity', active = true) => ({
	id,
	systemKey,
	roles: [],
	name: id,
	groupId,
	nature,
	handPosting: true,
	active,
	createdAt: at,
	updatedAt: at,
	updatedBy: null,
});
const chartOf = (o: { noOwners?: boolean } = {}) => ({
	groups: [
		...(o.noOwners ? [] : [group('grp_capital_account', 'capital_account', null)]),
		group('grp_incomes', 'direct_incomes', null, 'income'),
		group('grp_current_assets', 'current_assets', null, 'asset'),
	],
	ledgers: [
		ledger('led_capital', 'capital', 'grp_capital_account'),
		ledger('led_drawings', 'drawings', 'grp_capital_account'),
		ledger('led_old', null, 'grp_capital_account', 'equity', false),
		ledger('led_sales', 'sales', 'grp_incomes', 'income'),
		ledger('led_bank', 'bank', 'grp_current_assets', 'asset'),
	],
});
/** CH-FIRM: partners' capital under the owners' group, and a group whose parent the books lack. */
const firm = {
	versions: [
		{
			version: 1,
			content: {
				kind: 'chart',
				groups: [
					{
						key: 'capital_account',
						name: "Partners' capital",
						parentKey: null,
						nature: 'equity',
						tradingAccount: false,
						roles: [],
					},
					{
						key: 'partners_current',
						name: "Partners' current accounts",
						parentKey: 'capital_account',
						nature: 'equity',
						tradingAccount: false,
						roles: [],
					},
					{
						key: 'appropriation',
						name: 'Appropriation',
						parentKey: 'not_in_books',
						nature: 'equity',
						tradingAccount: false,
						roles: [],
					},
				],
				ledgers: [
					{ key: 'capital', name: 'Capital', groupKey: 'capital_account', handPosting: true, roles: [] },
					{
						key: 'partner_current',
						name: 'Partner A: current',
						groupKey: 'partners_current',
						handPosting: true,
						roles: [],
					},
					{
						key: 'interest_on_capital',
						name: 'Interest on capital',
						groupKey: 'appropriation',
						handPosting: true,
						roles: [],
					},
				],
			},
		},
	],
};

/** The places balances are read for: every one, or the ones named. */
interface Places {
	every: boolean;
	ids: string[];
}

interface Options {
	superAdmin?: boolean;
	profile?: Row | null;
	setUp?: boolean;
	chart?: unknown;
	/** The new kind's chart template; CH-FIRM above unless given. */
	template?: (code: string) => unknown;
	balances?: (day: string, places: Places) => Record<string, number>;
	locks?: Row[];
	booksStartOn?: string;
	/** What saving the company's profile meets, press by press; it is saved once none is left. */
	profileFails?: Error[];
	/** An entry came into the old months each time they were judged. */
	postedMeanwhile?: boolean;
}

function setup(o: Options = {}) {
	const saves = {
		groups: [] as Row[],
		ledgers: [] as Row[],
		locks: [] as Row[],
		profiles: [] as Row[],
		audit: [] as Row[],
	};
	const posted: Row[] = [];
	/** The months whose entries the opening voucher rests on, each time they were judged. */
	const judged: string[][] = [];
	const chart = o.chart ?? chartOf();
	const templates = {
		booksSetUp: vi.fn(async () => o.setUp ?? true),
		get: vi.fn(async (code: string) => o.template?.(code) ?? firm),
		installUnlocked: vi.fn(async () => undefined),
	};
	const service = new ConvertService(
		{
			isSuperAdmin: async () => o.superAdmin ?? true,
			chart: async () => chart,
			post: async (request: Row) => (posted.push(request), { id: 'jv_open' }),
			savedUnlessPosted: async (months: string[], work: () => Promise<(context: object) => Promise<unknown>>) => {
				judged.push(months);
				const save = await work();
				return o.postedMeanwhile ? null : { saved: await save({ session: 's' }) };
			},
		} as never,
		templates as never,
		{
			balancesAt: async (day: string, places: Places) =>
				o.balances
					? o.balances(day, places)
					: places.every
						? { led_capital: -1_000, led_drawings: 300, led_sales: -500, led_bank: 1_200 }
						: { led_capital: -1_000, led_drawings: 300, led_sales: -500 },
			saveGroup: async (g: Row) => void saves.groups.push(g),
			saveLedger: async (l: Row) => void saves.ledgers.push(l),
		} as never,
		{
			getProfile: async () =>
				o.profile === undefined
					? { kind: 'proprietorship', legalName: 'K.R. Marketing', updatedAt: at }
					: o.profile,
			saveProfile: async (p: Row, expected: string | null) => {
				const failure = o.profileFails?.shift();
				if (failure) throw failure;
				saves.profiles.push({ ...p, expected });
			},
		} as never,
		{
			list: async () => o.locks ?? [{ month: '2026-09', part: 'sales', state: 'locked' }],
			save: async (locks: Row[]) => void saves.locks.push(...locks),
		} as never,
		{
			list: async () => [
				{ id: 'loc_wh', active: true },
				{ id: 'loc_gone', active: false },
			],
		} as never,
		{ append: async (entry: Row) => void saves.audit.push(entry) } as never,
		dayChecks({ booksStartOn: o.booksStartOn ?? null }),
	);
	return { service, saves, posted, templates, judged };
}

const owner = { userId: 'adm_owner', permissions: ['accounts.lock'] } as never;
const query = { kind: 'partnership', lastDay: '2026-10-31' } as const;

describe('who may convert', () => {
	it('is the super admin, once the books are set up', async () => {
		await expect(setup({ superAdmin: false }).service.preview(query, owner)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ message: 'convert_super_admin_only' })] },
		});
		for (const o of [{ profile: null }, { setUp: false }])
			await expect(setup(o).service.preview(query, owner)).rejects.toMatchObject({
				response: { issues: [expect.objectContaining({ message: 'convert_books_not_set_up' })] },
			});
	});
});

describe('the preview', () => {
	it('lists the owners’ accounts and the profit so far, what they can go to, the months locked', async () => {
		const preview = await setup().service.preview(query, owner);
		expect(preview).toMatchObject({
			from: 'proprietorship',
			to: 'partnership',
			openingDate: '2026-11-01',
			problems: [],
		});
		expect(preview.rows).toEqual([
			{ from: 'led_capital', name: 'led_capital', balancePaise: -1_000 },
			{ from: 'led_drawings', name: 'led_drawings', balancePaise: 300 },
			{ from: 'profit', name: 'Profit up to the last day', balancePaise: -500 },
		]);
		expect(preview.targets).toEqual([
			{ ledgerId: 'led_capital', key: null, name: 'led_capital' },
			{ ledgerId: 'led_drawings', key: null, name: 'led_drawings' },
			{ ledgerId: null, key: 'partner_current', name: 'Partner A: current' },
		]);
		expect(preview.months[0]).toBe('2025-04');
		expect(preview.months.at(-1)).toBe('2026-10');
		const early = await setup().service.preview({ kind: 'llp', lastDay: '2026-02-28' }, owner);
		expect(early.months[0]).toBe('2024-04');
		// Books begun after the grid's first month lock from their own first month (browser check, 2 Dec: "20 months").
		const begun = setup({
			profile: { kind: 'proprietorship', legalName: 'K.R. Marketing', booksStartOn: '2026-04-01' },
		});
		expect((await begun.service.preview(query, owner)).months).toHaveLength(7);
		expect(lockFrom('2026-10-31', null, 4)).toBe('2025-04-01');
		expect(lockFrom('2026-10-31', '2024-04-01', 4)).toBe('2025-04-01');
		const same = await setup().service.preview({ kind: 'proprietorship', lastDay: '2026-10-30' }, owner);
		expect(same.problems).toEqual(['convert_same_kind', 'convert_last_day_not_month_end']);
	});
});

describe('converting', () => {
	const mapping = [
		{ from: 'led_capital', to: { key: 'partner_current' } },
		{ from: 'led_drawings', to: { ledgerId: 'led_capital' } },
		{ from: 'profit', to: { newName: 'Partner B: current' } },
	];

	it('refuses a target the preview didn’t offer, and anything that stops the conversion', async () => {
		for (const to of [{ ledgerId: 'led_bank' }, { key: 'interest_on_capital' }])
			await expect(
				setup().service.convert({ ...query, mapping: [{ from: 'led_capital', to }] } as never, owner),
			).rejects.toMatchObject({
				response: { issues: [expect.objectContaining({ message: 'convert_target_unknown:led_capital' })] },
			});
		await expect(setup().service.convert({ ...query, mapping: [] } as never, owner)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ message: 'convert_row_not_mapped:led_capital' })] },
		});
	});

	it('ends the old books with a month they had begun by, and one that is over', async () => {
		const before = setup({ booksStartOn: '2026-11-01' });
		await expect(before.service.convert({ ...query, mapping } as never, owner)).rejects.toMatchObject(
			dayRefusal('date_before_books'),
		);
		expect([before.posted, before.saves.locks]).toEqual([[], []]);
		const now = istDay(new Date());
		await expect(
			setup().service.convert({ ...query, lastDay: monthEnd(now), mapping } as never, owner),
		).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ message: 'convert_last_day_not_past' })] },
		});
	});

	it('adds the new kind’s chart, posts one opening voucher, locks the old months and changes the kind', async () => {
		const { service, saves, posted, templates } = setup();
		expect(await service.convert({ ...query, mapping } as never, owner)).toEqual({
			voucherId: 'jv_open',
			months: 19,
		});
		expect(saves.groups.map((g) => [g['id'], g['parentId']])).toEqual([
			['grp_partners_current', 'grp_capital_account'],
			['grp_appropriation', 'grp_not_in_books'],
		]);
		expect(saves.ledgers.map((l) => [l['id'], l['groupId']])).toEqual([
			['led_partner_current', 'grp_partners_current'],
			['led_interest_on_capital', 'grp_appropriation'],
			[expect.stringMatching(/^led_/), 'grp_capital_account'],
		]);
		const made = String(saves.ledgers.at(-1)?.['id']);
		expect(posted[0]).toMatchObject({
			kind: 'opening',
			date: '2026-11-01',
			idempotencyKey: 'convert:2026-10-31',
			mayPostWhenClosed: true,
			lines: [
				{ ledger: { id: 'led_capital' }, locationId: 'loc_wh', debitPaise: 1_000, creditPaise: 0 },
				{ ledger: { id: 'led_partner_current' }, locationId: 'loc_wh', debitPaise: 0, creditPaise: 1_000 },
				{ ledger: { id: 'led_drawings' }, creditPaise: 300 },
				{ ledger: { id: 'led_capital' }, debitPaise: 300 },
				{ ledger: { id: 'led_sales' }, debitPaise: 500 },
				{ ledger: { id: made }, creditPaise: 500 },
			],
		});
		// Every part of the books in each of the 19 months, but the one that was locked already.
		expect(saves.locks).toHaveLength(19 * BOOK_PARTS.length - 1);
		expect(saves.locks[0]).toMatchObject({ month: '2025-04', state: 'locked', reason: 'Converted to partnership' });
		expect(saves.profiles[0]).toMatchObject({ kind: 'partnership', expected: at });
		expect(templates.installUnlocked).toHaveBeenCalledWith('adm_owner');
		expect(saves.audit[0]).toMatchObject({
			action: 'company.convert',
			diffs: [{ field: 'kind', before: 'proprietorship', after: 'partnership' }],
			metadata: { voucherId: 'jv_open' },
		});
	});

	it('is a conflict in words when Settings › Company was saved meanwhile; pressed again it posts by the same key', async () => {
		const newer = new StaleVersionError('company_profile', 'company', {
			version: 0,
			updatedAt: '2026-11-02T00:00:00.000Z',
			updatedBy: 'adm_other',
		});
		const down = new Error('the store is down');
		const { service, saves, posted, templates } = setup({ profileFails: [newer, down] });
		const refused = await service.convert({ ...query, mapping } as never, owner).catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(ConflictException);
		expect(refused).toMatchObject({ response: { issues: [{ code: 'convert_company_changed' }] } });
		// The kind stays as it was, and no line says that the business was converted.
		expect([saves.profiles, saves.audit, templates.installUnlocked.mock.calls]).toEqual([[], [], []]);
		// Any other failure stays itself.
		await expect(service.convert({ ...query, mapping } as never, owner)).rejects.toBe(down);
		await service.convert({ ...query, mapping } as never, owner);
		expect(saves.profiles).toMatchObject([{ kind: 'partnership', expected: at }]);
		// The books keep one voucher to a key, so the three presses are one opening voucher.
		expect(new Set(posted.map((request) => request['idempotencyKey']))).toEqual(new Set(['convert:2026-10-31']));
	});

	it('opens and locks nothing when an entry came into the old months each time, and says so', async () => {
		const { service, saves, posted, judged } = setup({ postedMeanwhile: true });
		await expect(service.convert({ ...query, mapping } as never, owner)).rejects.toMatchObject({
			response: { issues: [{ code: 'convert_books_changed' }] },
		});
		expect([judged[0]?.length, judged[0]?.at(-1)]).toEqual([19, '2026-10']);
		expect([posted, saves.locks, saves.profiles, saves.audit]).toEqual([[], [], [], []]);
	});

	it('posts no voucher when nothing has a balance at any location, and names no one without a session', async () => {
		const { service, posted, saves } = setup({
			balances: (_day, places): Record<string, number> => (places.every ? { led_capital: -1_000 } : {}),
			locks: [],
		});
		expect(
			await service.convert(
				{ ...query, mapping: [{ from: 'led_capital', to: { key: 'partner_current' } }] } as never,
				undefined,
			),
		).toEqual({ voucherId: null, months: 19 });
		expect(posted).toEqual([]);
		expect(saves.audit[0]).toMatchObject({ actorUserId: null, metadata: { voucherId: null } });
	});

	it('posts the opening voucher by nobody without a session, who may not post in closed books', async () => {
		const { service, posted, saves } = setup();
		await service.convert({ ...query, mapping } as never, undefined);
		expect(posted[0]).toMatchObject({ kind: 'opening', mayPostWhenClosed: false });
		expect(saves.audit[0]).toMatchObject({ actorUserId: null, metadata: { voucherId: 'jv_open' } });
	});

	it('makes a ledger named for two rows once, and uses one of the name the owners’ accounts have already', async () => {
		const named = (...names: string[]) =>
			['led_capital', 'led_drawings', 'profit'].map((from, i) => ({ from, to: { newName: names[i] } }));
		const { service, saves, posted } = setup();
		await service.convert({ ...query, mapping: named('Partner A', ' partner a', 'LED_CAPITAL') } as never, owner);
		const made = saves.ledgers.filter((row) => row['systemKey'] === null);
		expect(made.map((row) => row['name'])).toEqual(['Partner A']);
		// Capital and drawings went to the one made; the profit to the owner's own Capital, which has that name.
		const lines = (posted[0] as { lines: { ledger: { id: string }; creditPaise: number; debitPaise: number }[] })
			.lines;
		expect(lines.map(({ ledger: { id }, debitPaise, creditPaise }) => [id, debitPaise - creditPaise])).toEqual([
			['led_capital', 1_000],
			[made[0]?.['id'], -1_000],
			['led_drawings', -300],
			[made[0]?.['id'], 300],
			['led_sales', 500],
			['led_capital', -500],
		]);
	});

	it('can’t make a new owners’ ledger in books with no owners’ group', async () => {
		const { service } = setup({ chart: chartOf({ noOwners: true }), balances: () => ({ led_sales: -500 }) });
		await expect(
			service.convert({ ...query, mapping: [{ from: 'profit', to: { newName: 'Partner A' } }] } as never, owner),
		).rejects.toThrow();
	});
});

/** The shipped library: the charts the books start from and Convert adds. */
const library = starterTemplates(at);
const shippedCharts = (kind: BusinessKind) =>
	mergeCharts(
		unlockedFor(
			library.filter((template) => template.kind === 'chart'),
			kind,
		).map((template) => latestVersion(template).content as ChartTemplateContent),
	);
/** The books of a kind as setting them up seeds them. */
const booksOf = (kind: BusinessKind) => {
	const chart = shippedCharts(kind);
	const natures = new Map(chart.groups.map((g) => [g.key, g.nature]));
	return {
		groups: chart.groups.map((g) => ({
			...group(`grp_${g.key}`, g.key, g.parentKey && `grp_${g.parentKey}`, g.nature),
			roles: g.roles,
		})),
		ledgers: chart.ledgers.map((l) =>
			ledger(`led_${l.key}`, l.key, `grp_${l.groupKey}`, String(natures.get(l.groupKey))),
		),
	};
};
const pairs = BusinessKind.options.flatMap((from) =>
	BusinessKind.options.filter((to) => to !== from).map((to) => ({ from, to })),
);

describe('every kind to every other, with the shipped charts', () => {
	it.each(pairs)('$from to $to', async ({ from, to }) => {
		const chart = booksOf(from);
		const { service, saves } = setup({
			chart,
			template: (code) => library.find((template: AccountsTemplate) => template.code === code),
			profile: { kind: from, legalName: 'K.R. Marketing', updatedAt: at },
			balances: () => ({ led_sales: -500 }),
		});
		const asked = { kind: to, lastDay: query.lastDay };
		const { problems, rows, targets } = await service.preview(asked, owner);
		expect([problems, rows.map((row) => row.from)]).toEqual([[], ['profit']]);
		const target = targets.find((t) => t.key) ?? targets[0];
		await service.convert(
			{
				...asked,
				mapping: [
					{
						from: 'profit',
						to: target?.key ? { key: target.key } : { ledgerId: String(target?.ledgerId) },
					},
				],
			} as never,
			owner,
		);
		// The books now hold the whole chart of the new kind, each ledger they took with the nature of the group it is in.
		const groups = [...chart.groups, ...saves.groups];
		const ledgers = [...chart.ledgers, ...saves.ledgers];
		const have = new Set([...groups, ...ledgers].map((row) => row['systemKey']));
		const wanted = shippedCharts(to);
		expect([...wanted.groups, ...wanted.ledgers].filter((row) => !have.has(row.key))).toEqual([]);
		expect(saves.ledgers.map((l) => l['nature'])).toEqual(
			saves.ledgers.map((l) => groups.find((g) => g['id'] === l['groupId'])?.['nature']),
		);
		expect(saves.profiles).toMatchObject([{ kind: to }]);
	});
});

describe('the routes', () => {
	it('preview with a GET and convert with a POST', async () => {
		const { service } = setup();
		const routes = new ConvertController(service);
		expect((await routes.preview(query, owner)).to).toBe('partnership');
		await expect(routes.run({ ...query, mapping: [] } as never, owner)).rejects.toThrow();
	});
});
