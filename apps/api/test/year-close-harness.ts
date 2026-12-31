import { StaleRevisionError, type YearCloseRecord } from '@saha-textile/core-domain';
import { vi } from 'vitest';

import { YearCloseService } from '../src/ledger/year-close';
import { dayChecks } from './day-checks';

/** Closing a financial year on books held in memory: every check done by default, so each test undoes only its own. */

export const YEAR = '2026-27';
export const at = '2027-04-20T06:00:00.000Z';
export const now = new Date(at);
export const refusal = (code: string) => ({ response: { message: code } });
export const ca = { userId: 'adm_ca', permissions: ['accounts.lock'] } as never;

export const CHART = {
	groups: [
		{ id: 'g_inc', parentId: null, nature: 'income', systemKey: 'sales_accounts', name: 'Sales' },
		{ id: 'g_exp', parentId: null, nature: 'expense', systemKey: 'indirect_expenses', name: 'Expenses' },
		{ id: 'g_res', parentId: null, nature: 'equity', systemKey: 'reserves_and_surplus', name: 'Reserves' },
		{ id: 'g_susp', parentId: null, nature: 'asset', systemKey: 'suspense_account', name: 'Suspense' },
		{ id: 'g_susp_inner', parentId: 'g_susp', nature: 'asset', systemKey: null, name: 'Unknown receipts' },
		// A group under one the chart no longer has.
		{ id: 'g_stray', parentId: 'g_missing', nature: 'asset', systemKey: null, name: 'Stray' },
		{ id: 'g_ca', parentId: null, nature: 'asset', systemKey: 'current_assets', name: 'Current assets' },
	],
	ledgers: [
		{ id: 'led_sales', groupId: 'g_inc', roles: [] },
		{ id: 'led_rent', groupId: 'g_exp', roles: [] },
		{ id: 'led_pl', groupId: 'g_res', roles: ['profit_and_loss'] },
		{ id: 'led_susp', groupId: 'g_susp', roles: [] },
		{ id: 'led_susp_inner', groupId: 'g_susp_inner', roles: [] },
		{ id: 'led_gateway', groupId: 'g_ca', roles: ['gateway_clearing'] },
		{ id: 'led_stray', groupId: 'g_stray', roles: [] },
		{ id: 'led_lost', groupId: 'g_gone', roles: [] },
		{ id: 'led_cash', groupId: 'g_ca', roles: [] },
	],
};
/** Sales of ₹1,000 and rent of ₹400 at the bar; nothing moved at the shop. */
export const BALANCES: Record<string, Record<string, number>> = {
	'2027-03-31|loc_bar': { led_sales: -100_000, led_rent: 40_000 },
	'2027-03-31|': { led_susp: -500, led_susp_inner: 300, led_gateway: 200, led_stray: 7_000, led_cash: 9_999 },
};
/** The closing lines those balances need: ₹600 of profit to the Profit and loss account. */
export const WANTED = [
	{ ledgerId: 'led_sales', locationId: 'loc_bar', debitPaise: 100_000, creditPaise: 0 },
	{ ledgerId: 'led_rent', locationId: 'loc_bar', debitPaise: 0, creditPaise: 40_000 },
	{ ledgerId: 'led_pl', locationId: 'loc_bar', debitPaise: 0, creditPaise: 60_000 },
];

export const record = (over: Partial<YearCloseRecord> = {}): YearCloseRecord => ({
	year: YEAR,
	accrualsConfirmedBy: 'adm_acc',
	accrualsConfirmedAt: '2027-04-10T06:00:00.000Z',
	suspenseNote: 'Carried: unidentified deposit',
	closingVoucherId: null,
	profitPaise: null,
	closedBy: null,
	closedAt: null,
	updatedAt: '2027-04-10T06:00:00.000Z',
	...over,
});
export const terms = (from: string, over: Record<string, unknown> = {}) => ({
	from,
	kind: 'regular',
	scheme: 'monthly',
	...over,
});

export interface Options {
	saved?: YearCloseRecord | null;
	/** Other years' records, by year. */
	others?: Record<string, YearCloseRecord>;
	chart?: typeof CHART;
	balances?: Record<string, Record<string, number>>;
	banks?: unknown[];
	summary?: Record<string, { lastDate: string | null }>;
	bankLines?: Record<string, { status: string }[]>;
	/** A-27: what the year-end stock service makes of the year (every warehouse settled by default). */
	stock?: { stock: unknown; posted: number; open: number; unsettled: number };
	/** The locations; the bar a warehouse, the shop not, by default. */
	locations?: unknown[];
	assets?: unknown[];
	runs?: unknown[];
	/** Who is on the books (B13 note 5); one person all year by default. */
	employees?: { joinedOn: string; leftOn: string | null }[];
	registrations?: unknown[];
	filings?: unknown[];
	cashOpen?: number;
	moving?: number;
	vouchers?: Record<string, unknown>;
	profile?: unknown;
	/** Whether the person is a super admin (the owner). */
	superAdmin?: boolean;
	/** C-10: the people who may lock months, by user id; not given, the service has no access reader at all. */
	lockHolders?: string[];
	/** RS-YEARS's entries in force (none by default). */
	yearRules?: unknown[];
}

/** Every month of the year, its payroll posted. */
export const ALL_RUNS = [
	'2026-04',
	'2026-05',
	'2026-06',
	'2026-07',
	'2026-08',
	'2026-09',
	'2026-10',
	'2026-11',
	'2026-12',
	'2027-01',
	'2027-02',
	'2027-03',
].map((month) => ({ month, status: 'posted' }));
export const SETTLED = { stock: { yearEnd: '2027-03-31', locations: [] }, posted: 1, open: 0, unsettled: 0 };

/** Every check done: banks reconciled, a year-end count posted, March's payroll posted, accruals and suspense settled. */
export function build(options: Options = {}) {
	let saved = options.saved === undefined ? record() : options.saved;
	const others: Record<string, YearCloseRecord> = { ...options.others };
	const vouchers = new Map(Object.entries(options.vouchers ?? {}));
	const store = {
		get: vi.fn(async (year: string) => (year === YEAR ? saved : (others[year] ?? null))),
		list: vi.fn(async () => [...(saved ? [saved] : []), ...Object.values(others)]),
		// A save is taken only while the stored revision is the one read (NB-30).
		save: vi.fn(async (next: YearCloseRecord, _context?: unknown) => {
			const stored = next.year === YEAR ? saved : others[next.year];
			if ((next.revision ?? 0) !== (stored?.revision ?? 0)) throw new StaleRevisionError('yearClose', next.year);
			const kept = { ...next, revision: (next.revision ?? 0) + 1 };
			if (next.year === YEAR) saved = kept;
			else others[next.year] = kept;
			return kept;
		}),
	};
	const books = {
		balancesAt: vi.fn(
			async (day: string, places: { every: boolean; ids?: readonly string[] }) =>
				(options.balances ?? BALANCES)[`${day}|${places.every ? '' : places.ids?.join(',')}`] ?? {},
		),
		getVoucher: vi.fn(async (id: string) => vouchers.get(id) ?? null),
		balanceBefore: vi.fn(async () => 0),
		statementLines: vi.fn(async () => []),
		vouchersOfSource: vi.fn(async (type: string, id: string) =>
			[...vouchers.values()].filter((v) => {
				const { source } = v as { source?: { type: string; id: string } };
				return source?.type === type && source.id === id;
			}),
		),
	};
	const statements = {
		summary: async () =>
			options.summary ?? { bank_1: { lastDate: '2027-03-31' }, bank_2: { lastDate: '2027-04-05' } },
		inPeriod: vi.fn(async (id: string) => (options.bankLines ?? {})[id] ?? [{ status: 'accepted' }]),
	};
	let posted = 0;
	const ledger = {
		chart: async () => options.chart ?? CHART,
		post: vi.fn(
			async (
				request: {
					source: { type: string; id: string };
					lines: { ledger: { id: string }; locationId: string; debitPaise?: number; creditPaise?: number }[];
				},
				_context: unknown,
				_by: string | null,
			) => {
				const id = `jv_close_${++posted}`;
				vouchers.set(id, {
					id,
					source: request.source,
					reversedById: null,
					lines: request.lines.map((l) => ({
						ledgerId: l.ledger.id,
						locationId: l.locationId,
						debitPaise: l.debitPaise ?? 0,
						creditPaise: l.creditPaise ?? 0,
					})),
				});
				return { id };
			},
		),
		reverseForDocument: vi.fn(async (id: string, ..._rest: unknown[]) => {
			vouchers.set(id, { ...(vouchers.get(id) as object), reversedById: 'jv_undo' });
			return { id: 'jv_undo' };
		}),
		lockPeriods: vi.fn(async () => []),
		// Nobody else posts here: what the work gives is saved once, in one step.
		savedUnlessPosted: vi.fn(
			async (_months: string[], work: () => Promise<(context: unknown) => Promise<unknown>>) =>
				({ saved: await (await work())({ session: 'tx' }) }) as { saved: unknown } | null,
		),
		ensureRoleLedger: vi.fn(async (role: string) => `led_made_${role}`),
		isSuperAdmin: vi.fn(async () => options.superAdmin ?? true),
		nameOf: vi.fn(async (id: string) => `Name of ${id}`),
	};
	const yearEndStock = {
		evaluate: vi.fn(async (..._args: unknown[]) => options.stock ?? SETTLED),
		workedBack: vi.fn(async (...args: unknown[]) => ['workedBack', ...args]),
	};
	const transactions = {
		withTransaction: vi.fn(async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' })),
	};
	const log = { append: vi.fn(async (_entry: Record<string, unknown>, _context?: unknown) => undefined) };
	const access = options.lockHolders && {
		holdersOf: vi.fn(async (_permission: string) => (options.lockHolders ?? []).map((userId) => ({ userId }))),
	};
	const service = new YearCloseService(
		store as never,
		books as never,
		{
			list: async () =>
				options.locations ?? [
					{
						id: 'loc_bar',
						name: 'Bar',
						active: true,
						warehouse: true,
						createdAt: '2026-01-01T00:00:00.000Z',
					},
					{
						id: 'loc_shop',
						name: 'Shop',
						active: true,
						warehouse: false,
						createdAt: '2026-02-01T00:00:00.000Z',
					},
				],
		} as never,
		{
			unfinishedIn: async (month: string) => (month === '2026-06' ? Array(options.cashOpen ?? 0).fill({}) : []),
		} as never,
		{ list: async () => options.banks ?? [{ id: 'bank_1' }, { id: 'bank_2' }] } as never,
		statements as never,
		yearEndStock as never,
		{
			inTransitFrom: async (month: string) => (month === '2027-03' ? Array(options.moving ?? 0).fill({}) : []),
		} as never,
		{ list: async () => options.assets ?? [] } as never,
		{ list: async () => options.runs ?? ALL_RUNS } as never,
		{
			listRegistrations: async () => options.registrations ?? [],
			getProfile: async () => options.profile ?? null,
		} as never,
		{ list: async () => options.filings ?? [] } as never,
		ledger as never,
		transactions as never,
		{ list: async () => options.employees ?? [{ joinedOn: '2025-06-01', leftOn: null }] } as never,
		{ ruleSetEntries: async (code: string) => (code === 'RS-YEARS' ? (options.yearRules ?? []) : []) } as never,
		access as never,
		log as never,
		dayChecks(),
	);
	return {
		service,
		store,
		books,
		statements,
		ledger,
		transactions,
		vouchers,
		yearEndStock,
		log,
		access,
		others,
		saved: () => saved,
	};
}
export const stateOf = async (service: YearCloseService, key: string) =>
	(await service.view(YEAR)).checks.find((c) => c.key === key);
