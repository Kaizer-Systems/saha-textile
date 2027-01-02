import type { JournalLine, JournalVoucher, PeriodLock, VoucherDraft } from '@saha-textile/contracts';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';

/**
 * The general ledger over books kept in memory, for tests of one rule at a time: a short chart (cash, a bank, rent,
 * purchases with input tax, reverse-charge tax, creditors), two places under one registration, and every store as a
 * spy a test can make answer otherwise. Each part is given by its name on the service, so a new part never moves one.
 */

const group = (id: string, systemKey: string, nature: string) => ({ id, systemKey, nature, parentId: null });
export const BOOK_GROUPS = [
	group('g_cash', 'cash_in_hand', 'asset'),
	group('g_bank', 'bank_accounts', 'asset'),
	group('g_loans', 'loans_and_advances', 'asset'),
	group('g_costs', 'indirect_expenses', 'expense'),
	group('g_owed', 'sundry_creditors', 'liability'),
	group('g_tax', 'duties_and_taxes', 'liability'),
];
const ledger = (id: string, groupId: string, roles: string[] = [], over: Record<string, unknown> = {}) => ({
	id,
	groupId,
	roles,
	name: id.slice(4),
	active: true,
	handPosting: true,
	...over,
});
export const BOOK_LEDGERS = [
	ledger('led_cash', 'g_cash'),
	ledger('led_bank', 'g_bank'),
	ledger('led_rent', 'g_costs'),
	ledger('led_purchases', 'g_costs', ['purchases']),
	ledger('led_cgst_in', 'g_loans', ['input_cgst']),
	ledger('led_sgst_in', 'g_loans', ['input_sgst']),
	ledger('led_rcm', 'g_tax', ['rcm_payable']),
	ledger('led_creditors', 'g_owed', ['sundry_creditors']),
];

/** A line in rupees: money in on the debit side is above nought, on the credit side below. */
export const line = (ledgerId: string, inr: number, over: Partial<JournalLine> = {}): JournalLine => ({
	ledgerId,
	locationId: 'loc_shop',
	gstRegistrationId: 'reg_wb',
	debitPaise: inr > 0 ? Math.round(inr * 100) : 0,
	creditPaise: inr < 0 ? Math.round(-inr * 100) : 0,
	narration: '',
	...over,
});

export const entry = (over: Partial<JournalVoucher> = {}): JournalVoucher =>
	({
		id: 'jv_rent',
		number: 'JV/26-27/000010',
		kind: 'payment',
		date: '2026-11-05',
		narration: 'November rent',
		lines: [line('led_rent', 15_000), line('led_bank', -15_000)],
		source: null,
		reversalOfId: null,
		reversedById: null,
		reverseOn: null,
		idempotencyKey: 'rent-november',
		attachments: [],
		totalPaise: 15_000_00,
		createdBy: 'adm_ca',
		createdAt: '2026-11-05T06:00:00.000Z',
		version: 1,
		firstVersionId: null,
		supersededById: null,
		replaced: false,
		editReason: null,
		...over,
	}) as JournalVoucher;

export const lock = (month: string, part: string, state: string, over: Partial<PeriodLock> = {}): PeriodLock =>
	({
		month,
		part,
		state,
		reason: 'Return filed',
		by: 'adm_ca',
		at: '2026-12-01T05:00:00.000Z',
		...over,
	}) as PeriodLock;

export const filed = (returnType: string, month: string, over: Record<string, unknown> = {}) => ({
	gstRegistrationId: 'reg_wb',
	gstin: '19DBYPS6736R1ZZ',
	returnType,
	month,
	months: [month],
	arn: 'AA1911260012345',
	filedOn: '2026-12-11',
	by: 'adm_ca',
	at: '2026-12-11T05:00:00.000Z',
	...over,
});

export interface BenchOptions {
	vouchers?: JournalVoucher[];
	drafts?: VoucherDraft[];
	locks?: PeriodLock[];
	filings?: ReturnType<typeof filed>[];
	profile?: Record<string, unknown> | null;
	registrations?: unknown[];
	/** Parts of the service given (or taken away with null) by the name they have on it. */
	parts?: Record<string, unknown>;
}

export function ledgerBench(options: BenchOptions = {}) {
	const vouchers = [...(options.vouchers ?? [])];
	const drafts = new Map((options.drafts ?? []).map((draft) => [draft.id, draft]));
	const ledgers: Record<string, unknown>[] = [...BOOK_LEDGERS];
	const books = {
		seedChart: async () => false,
		chart: async () => ({ groups: BOOK_GROUPS, ledgers }),
		chartIn: async () => ({ groups: BOOK_GROUPS, ledgers }),
		addLedger: vi.fn(async (made: Record<string, unknown>) => void ledgers.push(made)),
		ledgersIn: vi.fn(async (groupIds: string[], _context: unknown) =>
			ledgers.filter((l) => groupIds.includes(l['groupId'] as string)),
		),
		/** Saved with their step: the chart doesn't show them before it ends. */
		addLedgers: vi.fn(async (_made: Record<string, unknown>[], _context: unknown) => undefined),
		findVoucherByKey: vi.fn(async (key: string) => vouchers.find((v) => v.idempotencyKey === key) ?? null),
		insertVoucher: vi.fn(async (voucher: JournalVoucher) => void vouchers.push(voucher)),
		markReversed: vi.fn(async (id: string, reversedById: string) => {
			const voucher = vouchers.find((v) => v.id === id);
			if (!voucher || voucher.reversedById) throw new Error('already_reversed');
			voucher.reversedById = reversedById;
		}),
		getVoucher: async (id: string) => vouchers.find((v) => v.id === id) ?? null,
		versionsOf: async (id: string) => vouchers.filter((v) => v.id === id || v.firstVersionId === id),
		vouchersOfSource: async (type: string, id: string) =>
			vouchers.filter((v) => v.source?.type === type && v.source.id === id),
		dueReversals: vi.fn(async (day: string) =>
			vouchers.filter((v) => v.reverseOn && v.reverseOn <= day && !v.reversedById),
		),
		balancesAt: vi.fn(async (_day: string, _places: unknown) => ({}) as Record<string, number>),
		statementLines: vi.fn(async () => []),
		getDraft: async (id: string) => drafts.get(id) ?? null,
		/** Taken once: a draft already posted answers with the voucher it became. */
		claimDraft: async (id: string, posted: { voucherId: string; number: string; at: string }) => {
			const draft = drafts.get(id);
			if (!draft) return null;
			if (!draft.postedVoucherId)
				Object.assign(draft, { postedVoucherId: posted.voucherId, postedNumber: posted.number });
			return draft;
		},
	};
	const periods = {
		list: vi.fn(async () => options.locks ?? []),
		save: vi.fn(
			async (_next: PeriodLock[], _stood: ReadonlyMap<string, string | null>, _context?: unknown) => undefined,
		),
	};
	const gstReturns = {
		list: vi.fn(async () => options.filings ?? []),
		remove: vi.fn(async () => true),
		insert: vi.fn(async () => undefined),
	};
	const audit = {
		append: vi.fn(async (_row: Record<string, unknown>, _context?: unknown) => undefined),
		appendAll: vi.fn(async (_rows: Record<string, unknown>[], _context: unknown) => undefined),
	};
	const place = { active: true, gstRegistrationId: 'reg_wb', warehouse: false, shipsOnline: false };
	let numbered = 100;
	const service = new (LedgerService as unknown as new () => LedgerService)();
	Object.assign(service, {
		books,
		periods,
		gstReturns,
		audit,
		company: {
			getProfile: async () => (options.profile === undefined ? { kind: 'proprietorship' } : options.profile),
			getRegistration: async () => null,
			listRegistrations: async () => options.registrations ?? [],
		},
		locationRepo: {
			list: async () => [
				{ id: 'loc_shop', ...place },
				{ id: 'loc_godown', ...place },
			],
		},
		tx: { withTransaction: (work: (context: object) => Promise<unknown>) => work({ session: 'tx' }) },
		admins: { findById: async (id: string) => ({ id, displayName: id === 'adm_ca' ? 'Rina Ghosh' : 'Owner' }) },
		numbers: {
			issue: async () => `JV/26-27/${String(++numbered).padStart(6, '0')}`,
			keepIssued: async () => undefined,
		},
		locations: {
			scope: async (principal?: { userId: string }) =>
				principal?.userId === 'adm_shop'
					? { all: false, ids: ['loc_shop'], current: 'loc_shop' }
					: { all: true, ids: ['loc_shop', 'loc_godown'], current: null },
		},
		templates: { startingChart: async () => ({ chart: { groups: [], ledgers: [] } }) },
		...options.parts,
	});
	return { service, books, periods, gstReturns, audit, vouchers, drafts, ledgers };
}

/** What an optimistic write says when someone else saved first. */
export const stale = () => new StaleRevisionError('record', 'id');

export const administrator = {
	userId: 'adm_owner',
	administrator: true,
	permissions: ['accounts.post', 'accounts.lock'],
} as never;
export const accountant = {
	userId: 'adm_ca',
	administrator: false,
	permissions: ['accounts.post'],
} as never;

/** A refusal's code and what it says beside it, or "done". */
export const refusal = (work: Promise<unknown>): Promise<unknown> =>
	work.then(
		() => 'done',
		(error: { response?: { message?: string; issues?: { params?: unknown }[] } }) => {
			if (!error.response) throw error;
			const params = error.response.issues?.[0]?.params;
			return params === undefined ? error.response.message : [error.response.message, params];
		},
	);
