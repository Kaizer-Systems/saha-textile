import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
	GstReturnFilingWrite,
	type AccountGroup,
	type ChartOfAccounts,
	type DocumentLock,
	type JournalVoucher,
	type Ledger,
	type PeriodLock,
	type VoucherDraft,
} from '@saha-textile/contracts';
import { StaleRevisionError, starterTemplates, type StatementLine } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { LedgerModule } from '../src/ledger/ledger.module';
import { LedgerService } from '../src/ledger/ledger.service';

import { dayChecks, dayRefusal } from './day-checks';
import { templatesFor } from './accounts-templates-memory';
import { STEP } from './steps';

class MemoryBooks {
	groups: AccountGroup[] = [];
	ledgers: Ledger[] = [];
	vouchers: JournalVoucher[] = [];
	async chart(): Promise<ChartOfAccounts> {
		return { groups: this.groups, ledgers: this.ledgers };
	}
	/** As the step read it then: what it adds after that doesn't show in it. */
	async chartIn(): Promise<ChartOfAccounts> {
		return { groups: [...this.groups], ledgers: [...this.ledgers] };
	}
	async seedChart(chart: ChartOfAccounts) {
		if (this.groups.length) return false;
		this.groups = chart.groups;
		this.ledgers = chart.ledgers;
		return true;
	}
	async saveGroup(group: AccountGroup) {
		this.groups.push(group);
	}
	async addLedger(ledger: Ledger) {
		this.ledgers = [...this.ledgers, ledger];
	}
	async changeLedger(ledger: Ledger) {
		this.ledgers = this.ledgers.map((one) => (one.id === ledger.id ? ledger : one));
	}
	async addLedgers(ledgers: readonly Ledger[]) {
		this.ledgers = [...this.ledgers, ...ledgers];
	}
	async findVoucherByKey(key: string) {
		return this.vouchers.find((v) => v.idempotencyKey === key) ?? null;
	}
	async insertVoucher(voucher: JournalVoucher) {
		this.vouchers.push(voucher);
	}
	async markReversed(id: string, by: string) {
		const v = this.vouchers.find((x) => x.id === id);
		if (!v || v.reversedById) throw new Error('already_reversed');
		v.reversedById = by;
	}
	async getVoucher(id: string) {
		return this.vouchers.find((v) => v.id === id) ?? null;
	}
	async versionsOf(id: string) {
		return this.vouchers.filter((v) => v.id === id || v.firstVersionId === id);
	}
	async listVouchers() {
		return { items: this.vouchers, total: this.vouchers.length };
	}
	private rows(ledgerId: string): StatementLine[] {
		return this.vouchers.flatMap((v) =>
			v.lines
				.filter((l) => l.ledgerId === ledgerId)
				.map((l) => ({
					voucherId: v.id,
					number: v.number,
					kind: v.kind,
					date: v.date,
					narration: v.narration,
					locationId: l.locationId,
					debitPaise: l.debitPaise,
					creditPaise: l.creditPaise,
				})),
		);
	}
	async balanceBefore(ledgerId: string, day: string) {
		return this.rows(ledgerId)
			.filter((r) => r.date < day)
			.reduce((sum, r) => sum + r.debitPaise - r.creditPaise, 0);
	}
	async statementLines(ledgerId: string, from: string, to: string) {
		return this.rows(ledgerId).filter((r) => r.date >= from && r.date <= to);
	}
	async dueReversals(day: string) {
		return this.vouchers.filter((v) => v.reverseOn && v.reverseOn <= day && !v.reversedById);
	}
	async balancesAt(day: string) {
		const out: Record<string, number> = {};
		for (const v of this.vouchers.filter((x) => x.date <= day))
			for (const l of v.lines) out[l.ledgerId] = (out[l.ledgerId] ?? 0) + l.debitPaise - l.creditPaise;
		return out;
	}
	async ledgerInUse() {
		return false;
	}
	drafts = new Map<string, VoucherDraft>();
	async listDrafts() {
		return [...this.drafts.values()];
	}
	async getDraft(id: string) {
		return this.drafts.get(id) ?? null;
	}
	async saveDraft(draft: VoucherDraft) {
		this.drafts.set(draft.id, draft);
	}
	async deleteDraft(id: string) {
		this.drafts.delete(id);
	}
	/** Taken once: a draft already posted answers with the voucher it became. */
	async claimDraft(id: string, posted: { voucherId: string; number: string; at: string }) {
		const draft = this.drafts.get(id);
		if (!draft) return null;
		const now = draft.postedVoucherId
			? draft
			: { ...draft, postedVoucherId: posted.voucherId, postedNumber: posted.number, updatedAt: posted.at };
		this.drafts.set(id, now);
		return now;
	}
}

const newGst = () => {
	const filings: unknown[] = [];
	return {
		filings,
		list: async () => filings,
		insert: async (f: { gstRegistrationId: string; returnType: string; month: string }) => {
			if (
				filings.some(
					(x) =>
						JSON.stringify([
							(x as typeof f).gstRegistrationId,
							(x as typeof f).returnType,
							(x as typeof f).month,
						]) === JSON.stringify([f.gstRegistrationId, f.returnType, f.month]),
				)
			)
				throw new Error('duplicate_gst_filing');
			filings.push(f);
		},
	};
};
const setup = (
	options: {
		locks?: PeriodLock[];
		kind?: 'proprietorship' | 'private_limited';
		noProfile?: boolean;
		admins?: { findById: (id: string) => Promise<unknown> };
		counts?: Record<string, number>;
		cash?: { unfinishedIn: (month: string) => Promise<unknown[]>; boxes: () => Promise<unknown[]> };
		transfers?: { inTransitFrom: (month: string) => Promise<unknown[]> };
	} = {},
) => {
	const books = new MemoryBooks();
	const gst = newGst();
	let locks: PeriodLock[] = options.locks ?? [];
	const documentLocks = new Map<string, DocumentLock>();
	let counter = 0;
	const audit: { action: string; retentionTier?: string }[] = [];
	const company = {
		getProfile: async () => (options.noProfile ? null : { kind: options.kind ?? 'proprietorship' }),
		getRegistration: async (id: string) => (id === 'reg_wb' ? { id, gstin: '19DBYPS6736R1ZZ', terms: [] } : null),
		listRegistrations: async () => [{ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', terms: [], active: true }],
	};
	const templates = templatesFor(company);
	const service = new LedgerService(
		books as never,
		{
			list: async () => locks,
			save: async (next: PeriodLock[]) =>
				void (locks = [
					...locks.filter((l) => !next.some((n) => n.month === l.month && n.part === l.part)),
					...next,
				]),
		} as never,
		{
			get: async (t: string, id: string) => documentLocks.get(`${t}:${id}`) ?? null,
			acquire: async (lock: DocumentLock, staleBefore: string) => {
				const key = `${lock.documentType}:${lock.documentId}`;
				const held = documentLocks.get(key);
				if (held && held.holderId !== lock.holderId && held.lastActiveAt >= staleBefore) return held;
				documentLocks.set(key, lock);
				return lock;
			},
			takeOver: async (lock: DocumentLock) => (
				documentLocks.set(`${lock.documentType}:${lock.documentId}`, lock),
				lock
			),
			touch: async () => true,
			release: async () => undefined,
		} as never,
		company as never,
		{
			list: async () => [
				{ id: 'loc_bar', active: true, gstRegistrationId: 'reg_wb' },
				{ id: 'loc_aga', active: true, gstRegistrationId: 'reg_tr' },
			],
		} as never,
		{ withTransaction: (work: (c: object) => Promise<unknown>) => work({}) } as never,
		{ append: async (entry: { action: string; retentionTier?: string }) => void audit.push(entry) } as never,
		{ findByKey: async () => ({ id: 'role_admin' }) } as never,
		{ findActive: async (userId: string) => (userId === 'adm_owner' ? { userId } : null) } as never,
		(options.admins ?? {
			findById: async (id: string) => ({ id, displayName: id === 'adm_owner' ? 'Owner' : 'Manager' }),
		}) as never,
		{ findManyByIds: async () => [{ id: 'ast_1', originalStorageKey: 'media/bill.pdf' }] } as never,
		{ getUrl: (key: string) => `https://cdn.example/${key}` } as never,
		{ list: async () => ({ items: [], total: 0, counts: options.counts ?? { counting: 1, review: 0 } }) } as never,
		{ pendingCount: async () => 2 } as never,
		gst as never,
		{ issue: async () => `JV/26-27/${String(++counter).padStart(6, '0')}` } as never,
		{
			scope: async (principal?: { userId: string }) =>
				principal?.userId === 'adm_owner'
					? { all: true, ids: ['loc_bar', 'loc_aga'], current: null }
					: { all: false, ids: ['loc_bar'], current: 'loc_bar' },
		} as never,
		templates.service,
		(options.cash ?? null) as never,
		(options.transfers ?? null) as never,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		null,
		// The GSTIN's returns approved here: September's GSTR-1, and GSTR-3B of September and October.
		{
			find: async (registrationId: string, returnType: string, month: string) =>
				approvedReturns.find(
					(d) => d.gstRegistrationId === registrationId && d.returnType === returnType && d.month === month,
				) ?? null,
			listForRegistration: async () => approvedReturns,
		} as never,
		undefined,
		undefined,
		dayChecks(),
	);
	return { service, books, audit, gst, templates, getLocks: () => locks };
};

const approvedReturns = [
	{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-09', status: 'approved' },
	{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-09', status: 'approved' },
	{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-10', status: 'approved' },
];
const owner = {
	userId: 'adm_owner',
	sessionId: 's',
	audience: 'admin',
	role: 'admin',
	administrator: true,
	permissions: ['accounts.post', 'accounts.lock'],
} as never;
const manager = {
	userId: 'adm_manager',
	sessionId: 's',
	audience: 'admin',
	role: 'admin',
	administrator: false,
	permissions: ['accounts.post'],
} as never;
const rentPaid = (patch: Record<string, unknown> = {}) => ({
	kind: 'payment' as const,
	date: '2026-11-05',
	narration: 'November rent',
	lines: [
		{ ledgerId: 'led_rent', locationId: 'loc_bar', debitPaise: 1_500_000, creditPaise: 0, narration: '' },
		{ ledgerId: 'led_cash', locationId: 'loc_bar', debitPaise: 0, creditPaise: 1_500_000, narration: '' },
	],
	reverseOn: null,
	attachments: [],
	draftId: null,
	idempotencyKey: 'rent-nov-0001',
	...patch,
});

describe('general ledger (accounts brief Q, T, D10)', () => {
	it('seeds the chart from the kind’s templates on first read, and sets the books up only when asked (T2, T3)', async () => {
		const { service, templates } = setup({ kind: 'private_limited' });
		const shipped = starterTemplates('2026-12-24T00:00:00.000Z');
		const chart = await service.chart();
		expect(chart.ledgers.find((l) => l.systemKey === 'share_capital')).toMatchObject({
			groupId: 'grp_capital_account',
			roles: ['share_capital'],
		});
		expect(chart.groups.find((g) => g.id === 'grp_cash_in_hand')).toMatchObject({
			parentId: 'grp_current_assets',
			roles: ['cash_in_hand'],
		});
		// Someone who pays without seeing the books reads the cash and bank ledgers alone.
		const paying = await service.payingChart();
		expect(paying.groups.map((g) => g.id).sort()).toEqual(['grp_bank_accounts', 'grp_bank_od', 'grp_cash_in_hand']);
		expect(paying.ledgers.map((l) => l.id)).toEqual(
			chart.ledgers.filter((l) => paying.groups.some((g) => g.id === l.groupId)).map((l) => l.id),
		);
		// A read never sets the books up: the kind stays the company's to choose (AT1).
		expect(templates.installs.rows).toEqual([]);
		expect(await templates.service.booksSetUp()).toBe(false);
		const library = await service.setUpBooks('adm_owner');
		// Every template of a private limited company, each at the newest version the app ships.
		const newest = (code: string) =>
			Math.max(...(shipped.find((t) => t.code === code)?.versions ?? []).map((v) => v.version));
		expect(templates.installs.rows.map(({ code, version }) => [code, version])).toEqual(
			[
				'CH-COMMON',
				'RS-CASH-EXCEPTIONS',
				'RS-DOC-FIELDS',
				'RS-DUE',
				'RS-GST',
				'RS-GST-RETURNS',
				'RS-GSTR1-DOCS',
				'RS-HSN-RATES',
				'RS-ITC-BLOCKED',
				'RS-LABOUR',
				'RS-LIMITS',
				'RS-MSME',
				'RS-RCM',
				'RS-STOCK',
				'RS-TDS',
				'RS-TDS-CHALLANS',
				'RS-TDS-DUE',
				'RS-TDS-FORMS',
				'RS-YEARS',
				'CH-PVT',
				'RP-SCH3-BS',
				'RP-SCH3-PL',
				'RS-CARO',
			].map((code) => [code, newest(code)]),
		);
		expect(library.find((row) => row.code === 'RS-RCM')).toMatchObject({
			installedVersion: newest('RS-RCM'),
			locked: false,
		});
		expect(await templates.service.booksSetUp()).toBe(true);
		expect((await service.chart()).ledgers.some((l) => l.systemKey === 'directors_remuneration')).toBe(true);
		// Books already set up: setting them up again is refused, for this kind or another.
		await expect(service.setUpBooks('adm_owner')).rejects.toThrow('books_already_set_up');
		// Read as a proprietorship, then set up as a company: what the company's chart has is added, nothing removed.
		const options: { kind: 'proprietorship' | 'private_limited' } = { kind: 'proprietorship' };
		const late = setup(options);
		expect((await late.service.chart()).ledgers.some((l) => l.systemKey === 'share_capital')).toBe(false);
		options.kind = 'private_limited';
		await late.service.setUpBooks('adm_owner');
		const books = await late.service.chart();
		expect(books.ledgers.find((l) => l.systemKey === 'share_capital')).toMatchObject({
			groupId: 'grp_capital_account',
		});
		expect(books.ledgers.some((l) => l.systemKey === 'drawings')).toBe(true);
		// Set up before anything read the chart: the kind's own chart is there whole, and nothing of another kind's.
		const unread = setup({ kind: 'private_limited' });
		await unread.service.setUpBooks('adm_owner');
		const named = ({ groups, ledgers }: ChartOfAccounts) => [
			groups.map((one) => [one.id, one.parentId, one.order]),
			ledgers.map((one) => [one.id, one.groupId, one.roles]),
		];
		expect(named(await unread.books.chart())).toEqual(named(chart));
		// The ledger module brings the templates library with it.
		expect(new LedgerModule()).toBeInstanceOf(LedgerModule);
	});

	it('posts a payment typed by hand, stamps the GSTIN, and returns the same voucher for a repeated key', async () => {
		const { service, books, audit } = setup();
		const voucher = await service.postByHand(rentPaid(), owner);
		expect(voucher).toMatchObject({ number: 'JV/26-27/000001', totalPaise: 1_500_000, createdBy: 'adm_owner' });
		expect(voucher.lines.every((l) => l.gstRegistrationId === 'reg_wb')).toBe(true);
		expect((await service.postByHand(rentPaid(), owner)).id).toBe(voucher.id);
		expect(books.vouchers).toHaveLength(1);
		expect(audit.map((a) => a.action)).toContain('accounts.voucher.post');
		// The books' edit log is kept 8 years (owner, 2026-11-23).
		expect(audit.every((a) => a.retentionTier === 'books')).toBe(true);
		const statement = await service.statement(
			'led_cash',
			{ from: '2026-11-01', to: '2026-11-30', locationIds: [] },
			owner,
		);
		expect(statement).toMatchObject({ openingPaise: 0, creditPaise: 1_500_000, closingPaise: -1_500_000 });
		expect(await service.balances('2026-11-30', owner)).toEqual({ led_rent: 1_500_000, led_cash: -1_500_000 });
	});

	it('refuses control ledgers by hand, other people’s locations, and locked months', async () => {
		const { service } = setup({
			locks: [
				{
					month: '2026-10',
					part: 'cash',
					state: 'locked',
					reason: 'Filed',
					by: null,
					at: null,
					reopenedOn: null,
				},
			],
		});
		const intoGst = rentPaid({
			kind: 'journal',
			idempotencyKey: 'gst-by-hand-1',
			lines: [
				{ ledgerId: 'led_output_cgst', locationId: 'loc_bar', debitPaise: 100, creditPaise: 0, narration: '' },
				{ ledgerId: 'led_cash', locationId: 'loc_bar', debitPaise: 0, creditPaise: 100, narration: '' },
			],
		});
		await expect(service.postByHand(intoGst, owner)).rejects.toThrow('voucher_problem:ledger_not_by_hand');
		const atAgartala = rentPaid({
			idempotencyKey: 'aga-rent-01',
			lines: rentPaid().lines.map((l) => ({ ...l, locationId: 'loc_aga' })),
		});
		await expect(service.postByHand(atAgartala, manager)).rejects.toBeInstanceOf(ForbiddenException);
		await expect(
			service.postByHand(rentPaid({ date: '2026-10-31', idempotencyKey: 'oct-rent-01' }), owner),
		).rejects.toThrow('voucher_problem:period_locked');
	});

	it('lets only the accounts manager post into a month closed for staff', async () => {
		const { service } = setup({
			locks: [
				{
					month: '2026-10',
					part: 'cash',
					state: 'closed_for_staff',
					reason: 'October',
					by: null,
					at: null,
					reopenedOn: null,
				},
			],
		});
		await expect(
			service.postByHand(rentPaid({ date: '2026-10-30', idempotencyKey: 'oct-mgr-01' }), manager),
		).rejects.toThrow('voucher_problem:period_closed_for_staff');
		expect(
			(await service.postByHand(rentPaid({ date: '2026-10-30', idempotencyKey: 'oct-own-01' }), owner)).date,
		).toBe('2026-10-30');
	});

	it('reverses only for a super admin, once, by swapping sides', async () => {
		const { service, books } = setup();
		const voucher = await service.postByHand(rentPaid(), owner);
		const undo = { date: '2026-11-06', reason: 'Paid twice', idempotencyKey: 'undo-rent-01' };
		await expect(service.reverse(voucher.id, undo, manager)).rejects.toBeInstanceOf(ForbiddenException);
		const reversal = await service.reverse(voucher.id, undo, owner);
		expect(reversal.reversalOfId).toBe(voucher.id);
		expect(reversal.lines[0]).toMatchObject({ debitPaise: 0, creditPaise: 1_500_000 });
		expect(books.vouchers.find((v) => v.id === voucher.id)?.reversedById).toBe(reversal.id);
		await expect(
			service.reverse(voucher.id, { ...undo, idempotencyKey: 'undo-rent-02' }, owner),
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it('undoes vouchers on their reversal date', async () => {
		const { service, books } = setup();
		await service.postByHand(
			rentPaid({ kind: 'journal', reverseOn: '2026-12-01', idempotencyKey: 'accrual-01' }),
			owner,
		);
		expect(await service.runDueReversals('2026-11-30')).toEqual({ done: 0, refused: [] });
		expect(await service.runDueReversals('2026-12-01')).toEqual({ done: 1, refused: [] });
		expect(await service.runDueReversals('2026-12-01')).toEqual({ done: 0, refused: [] });
		expect(books.vouchers).toHaveLength(2);
		expect(books.vouchers[1]).toMatchObject({
			date: '2026-12-01',
			narration: `Automatic reversal of ${books.vouchers[0]?.number}`,
		});
		expect(books.vouchers[1]?.ownDate).toBeUndefined();
	});

	it('reverses a voucher whose planned month is locked on the first open day, and keeps on past one it can’t', async () => {
		const december: PeriodLock = {
			month: '2026-12',
			part: 'journal',
			state: 'locked',
			reason: 'Closed',
			by: 'adm_owner',
			at: '2026-12-02T00:00:00.000Z',
			reopenedOn: null,
		};
		const { service, books } = setup({ locks: [december] });
		const accrual = await service.postByHand(
			rentPaid({ kind: 'journal', reverseOn: '2026-12-01', idempotencyKey: 'accrual-02' }),
			owner,
		);
		const broken = await service.postByHand(
			rentPaid({ kind: 'journal', reverseOn: '2026-12-01', idempotencyKey: 'accrual-03' }),
			owner,
		);
		books.vouchers = [broken, accrual];
		(broken.lines[0] as { locationId: string }).locationId = 'loc_gone';
		// No later month yet: both stay due, and once the day has gone by the person at the location is told.
		expect(await service.runDueReversals('2026-12-01')).toEqual({
			done: 0,
			refused: [
				{ number: broken.number, why: 'voucher_problem:location_unknown' },
				{ number: accrual.number, why: 'voucher_problem:period_locked' },
			],
		});
		expect(await service.reversalsWaiting(manager, '2026-12-01')).toEqual([]);
		expect(await service.reversalsWaiting(manager, '2026-12-02')).toEqual([
			{ id: accrual.id, number: accrual.number, day: '2026-12-01', why: 'no_open_month' },
		]);
		// January is open: the one that can be is reversed on its first day, its own day kept, whoever comes first in line.
		const { done, refused } = await service.runDueReversals('2027-01-04');
		expect([done, refused.map((r) => r.number)]).toEqual([1, [broken.number]]);
		const reversal = books.vouchers.find((v) => v.reversalOfId === accrual.id);
		expect(reversal).toMatchObject({
			date: '2027-01-01',
			ownDate: '2026-12-01',
			narration: `Automatic reversal of ${accrual.number} · dated 2026-12-01, booked on the first open day`,
		});
		expect(await service.reversalsWaiting(owner, '2027-01-04')).toEqual([
			{ id: broken.id, number: broken.number, day: '2026-12-01', why: 'refused' },
		]);
	});

	it('takes a reversal another copy or a person made at the same moment as done, and stops when told to', async () => {
		const { service, books } = setup();
		await service.postByHand(
			rentPaid({ kind: 'journal', reverseOn: '2026-12-01', idempotencyKey: 'accrual-04' }),
			owner,
		);
		const stop = new AbortController();
		stop.abort();
		expect(await service.runDueReversals('2026-12-01', stop.signal)).toEqual({ done: 0, refused: [] });
		for (const met of ['duplicate_voucher_key', 'already_reversed']) {
			const spy = vi.spyOn(books, 'markReversed').mockRejectedValueOnce(new Error(met));
			expect(await service.runDueReversals('2026-12-01')).toEqual({ done: 0, refused: [] });
			spy.mockRestore();
			books.vouchers.splice(1);
		}
	});

	it('locks months part by part; reopening needs a super admin', async () => {
		const { service, getLocks } = setup();
		await service.lockPeriods(
			{ months: ['2026-10'], parts: ['sales', 'cash'], state: 'locked', reason: 'October filed' },
			manager,
		);
		expect(getLocks()).toHaveLength(2);
		await expect(
			service.lockPeriods(
				{ months: ['2026-10'], parts: ['sales'], state: 'open', reason: 'Wrong month' },
				manager,
			),
		).rejects.toBeInstanceOf(ForbiddenException);
		const grid = await service.periodGrid('2026-11-23');
		expect(grid.months[0]).toBe('2025-04');
		expect(grid.months).toHaveLength(24);
	});

	it('a month is locked by hand once it is over, and one shut before that is opened again', async () => {
		const { service, getLocks } = setup();
		const now = new Date('2026-11-30T18:29:00.000Z');
		const write = (month: string, state: 'locked' | 'closed_for_staff' | 'open') =>
			service.lockByHand({ months: [month], parts: ['stock'], state, reason: 'November counted' }, owner, now);
		for (const state of ['locked', 'closed_for_staff'] as const)
			await expect(write('2026-11', state)).rejects.toMatchObject(dayRefusal('date_not_ended'));
		expect(getLocks()).toEqual([]);
		await write('2026-10', 'locked');
		// Shut while it still ran, before the rule: it can be opened.
		await service.lockPeriods(
			{ months: ['2026-11'], parts: ['stock'], state: 'locked', reason: 'Too early' },
			owner,
		);
		await write('2026-11', 'open');
		expect(getLocks().map((lock) => [lock.month, lock.state])).toEqual([
			['2026-10', 'locked'],
			['2026-11', 'open'],
		]);
	});

	it('holds a document for one person and names them to others', async () => {
		const { service } = setup();
		expect((await service.lockDocument('voucher', 'jv_1', owner)).holderName).toBe('Owner');
		expect((await service.lockDocument('voucher', 'jv_1', manager)).holderName).toBe('Owner');
		await expect(service.takeOverDocument('voucher', 'jv_1', manager)).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('names who made a draft as they are called now, and by the name kept when the account is gone', async () => {
		const admins = { findById: async (id: string) => (id === 'adm_gone' ? null : { displayName: 'Asha Roy' }) };
		const { service, books } = setup({ admins });
		const write = {
			kind: 'journal' as const,
			date: '2026-11-05',
			narration: 'x',
			lines: [],
			reverseOn: null,
			attachments: [],
			expectedUpdatedAt: null,
		};
		const made = await service.saveDraft(null, write, owner);
		for (const [id, createdBy] of [
			['vd_mine', 'adm_owner'],
			['vd_gone', 'adm_gone'],
			['vd_none', null],
		] as const)
			books.drafts.set(id, { ...made, id, createdBy, createdByName: 'Asha Sen' });
		books.drafts.delete(made.id);
		const names = (await service.drafts()).map((draft) => draft.createdByName);
		expect(names).toEqual(['Asha Roy', 'Asha Sen', 'Asha Sen']);
		expect((await service.draft('vd_mine')).createdByName).toBe('Asha Roy');
	});

	it('saves a half-filled draft, then posts it with its attachment and uses the draft up', async () => {
		const { service, books } = setup();
		const draft = await service.saveDraft(
			null,
			{
				kind: 'payment',
				date: '2026-11-05',
				narration: 'November rent',
				lines: [{ ledgerId: 'led_rent', locationId: '', debitPaise: 1_500_000, creditPaise: 0, narration: '' }],
				reverseOn: null,
				attachments: [{ assetId: 'ast_1', name: 'rent-receipt.pdf' }],
				expectedUpdatedAt: null,
			},
			owner,
		);
		expect(draft).toMatchObject({ createdByName: 'Owner' });
		const posted = await service.postByHand(
			rentPaid({ draftId: draft.id, attachments: draft.attachments, idempotencyKey: 'from-draft-01' }),
			owner,
		);
		expect(books.drafts.get(draft.id)).toMatchObject({ postedVoucherId: posted.id, postedNumber: posted.number });
		const detail = await service.voucher(posted.id);
		expect(detail.attachmentLinks).toEqual([
			{ assetId: 'ast_1', name: 'rent-receipt.pdf', url: 'https://cdn.example/media/bill.pdf' },
		]);
	});

	it('lists the checks before locking a month, with features not built yet marked', async () => {
		const { service } = setup();
		await service.saveDraft(
			null,
			{
				kind: 'journal',
				date: '2026-11-30',
				narration: '',
				lines: [],
				reverseOn: null,
				attachments: [],
				expectedUpdatedAt: null,
			},
			owner,
		);
		const checks = await service.periodChecks('2026-11');
		expect(Object.fromEntries(checks.map((c) => [c.key, [c.state, c.count]]))).toEqual({
			cash_sheets: ['not_in_use', 0],
			transfers: ['not_in_use', 0],
			depreciation: ['not_in_use', 0],
			payroll: ['not_in_use', 0],
			drafts: ['attention', 1],
			reversals: ['ok', 0],
			stock_counts: ['attention', 1],
			stock_approvals: ['attention', 2],
		});
	});

	it('counts the month’s cash sheets still open or waiting for a manager, and tells listeners of every voucher', async () => {
		const { service } = setup({
			cash: {
				unfinishedIn: async (month: string) => (month === '2026-11' ? [{}, {}] : []),
				boxes: async () => [],
			},
		});
		const check = async (month: string) => (await service.periodChecks(month)).find((c) => c.key === 'cash_sheets');
		expect(await check('2026-11')).toEqual({ key: 'cash_sheets', state: 'attention', count: 2 });
		expect(await check('2026-10')).toEqual({ key: 'cash_sheets', state: 'ok', count: 0 });
		const moving = setup({
			transfers: { inTransitFrom: async (month: string) => (month === '2026-11' ? [{}] : []) },
		});
		const transfers = async (month: string) =>
			(await moving.service.periodChecks(month)).find((c) => c.key === 'transfers');
		expect(await transfers('2026-11')).toEqual({ key: 'transfers', state: 'attention', count: 1 });
		expect(await transfers('2026-12')).toEqual({ key: 'transfers', state: 'ok', count: 0 });
		const heard: unknown[][] = [];
		service.onPosted(async (voucher, context) => void heard.push([voucher.idempotencyKey, context]));
		await service.postByHand(rentPaid({ idempotencyKey: 'rent-heard-0001' }), owner);
		expect(heard).toEqual([['rent-heard-0001', {}]]);
	});

	it('marks GSTR-3B filed with its ARN, once, and then refuses cash and purchase entries of that month for that GSTIN', async () => {
		const { service } = setup();
		// As the route hands it on: an ARN typed in small letters is kept in capitals.
		const filed = await service.markFiled(
			GstReturnFilingWrite.parse({
				gstRegistrationId: 'reg_wb',
				returnType: 'GSTR-3B',
				month: '2026-10',
				arn: 'aa1911261234567',
				filedOn: '2026-11-20',
				acknowledgement: null,
			}),
			owner,
		);
		expect(filed).toMatchObject({ gstin: '19DBYPS6736R1ZZ', arn: 'AA1911261234567' });
		await expect(
			service.markFiled(
				{
					gstRegistrationId: 'reg_wb',
					returnType: 'GSTR-3B',
					month: '2026-10',
					arn: 'AA1911261234567',
					filedOn: '2026-11-20',
					acknowledgement: null,
				},
				owner,
			),
		).rejects.toThrow('gst_already_filed');
		// A cash payment is not sales or purchases: still allowed; the grid shows the filing.
		expect(
			(await service.postByHand(rentPaid({ date: '2026-10-15', idempotencyKey: 'oct-cash-01' }), owner)).date,
		).toBe('2026-10-15');
		const grid = await service.periodGrid('2026-11-23');
		expect(grid.filings).toHaveLength(1);
		// October is the GSTIN's latest filing, and November still runs: one to take back, none of it to mark.
		expect(grid.gstr3bToTakeBack).toEqual([{ gstRegistrationId: 'reg_wb', month: '2026-10' }]);
		expect(grid.gstr3bToFile.some(({ month }) => month >= '2026-10')).toBe(false);
	});

	it('adds groups and ledgers, renames and switches off a ledger, and refuses what can’t be', async () => {
		const { service, books, audit } = setup();
		const chart = await service.chart();
		const parent = chart.groups.find((g) => g.systemKey === 'indirect_expenses')!;
		await expect(service.addGroup({ name: 'Shop costs', parentId: 'grp_x' }, 'adm_owner')).rejects.toThrow(
			'group_parent_unknown',
		);
		const group = await service.addGroup({ name: 'Shop costs', parentId: parent.id }, 'adm_owner');
		expect(group).toMatchObject({ parentId: parent.id, nature: parent.nature });
		await expect(
			service.addLedger({ name: 'Power', groupId: 'grp_x', active: true } as never, null),
		).rejects.toThrow('group_unknown');
		const ledger = await service.addLedger({ name: 'Electricity', groupId: group.id, active: true } as never, null);
		expect(ledger.roles).toEqual([]);
		// The second answer to a group or a ledger that was added, and none for one that isn't there.
		expect([await service.group(group.id), await service.one(ledger.id)]).toEqual([group, ledger]);
		await expect(service.group('grp_x')).rejects.toMatchObject({ status: 404 });
		await expect(service.one('led_x')).rejects.toMatchObject({ status: 404 });
		// The system adds a ledger with the roles it plays (payroll's expense heads, owner 29 Nov 2026).
		const bonus = { name: 'Bonus', groupId: group.id, active: true } as never;
		expect((await service.addLedger(bonus, null, ['bonus_expense'])).roles).toEqual(['bonus_expense']);
		const write = { name: 'Power', groupId: group.id, active: false } as never;
		expect(await service.saveLedger(ledger.id, write, 'adm_owner')).toMatchObject({ name: 'Power', active: false });
		// Changed with the record that owns it (a bank account, a cash box): in that record's own step.
		const change = vi.spyOn(books, 'changeLedger');
		await service.saveLedger(
			ledger.id,
			{ name: 'Light', groupId: group.id, active: false } as never,
			'adm_owner',
			STEP,
		);
		expect(change).toHaveBeenCalledWith(expect.objectContaining({ name: 'Light' }), expect.any(String), STEP);
		await expect(service.saveLedger('led_x', write, null)).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			service.saveLedger(ledger.id, { name: 'P', groupId: 'grp_x', active: true } as never, null),
		).rejects.toThrow('group_unknown');
		await expect(service.saveLedger('led_sales', write, null)).rejects.toThrow('system_ledger_group');
		books.changeLedger = async () => {
			throw new StaleRevisionError('ledger', ledger.id);
		};
		await expect(service.saveLedger(ledger.id, write, null)).rejects.toBeInstanceOf(ConflictException);
		books.changeLedger = async () => {
			throw new Error('disk_full');
		};
		await expect(service.saveLedger(ledger.id, write, null)).rejects.toThrow('disk_full');
		expect(audit.map((a) => a.action)).toEqual(
			expect.arrayContaining(['accounts.group.create', 'accounts.ledger.create', 'accounts.ledger.update']),
		);
	});

	it('posts a document to the ledgers playing its roles, or by id, and refuses an unmapped role or unknown ledger', async () => {
		const { service } = setup();
		const posted = await service.post(
			{
				date: '2026-11-20',
				narration: 'Refund voucher RF/26-27/000001',
				lines: [
					{
						ledger: { role: 'customer_advances' },
						locationId: 'loc_bar',
						debitPaise: 2_600,
						narration: 'Advance',
					},
					{ ledger: { id: 'led_gateway_clearing' }, locationId: 'loc_bar', creditPaise: 2_600 },
				],
				source: { type: 'refundVoucher', id: 'rf_1' },
				idempotencyKey: 'refundVoucher:rf_1',
			},
			{} as never,
		);
		expect(posted.kind).toBe('document');
		expect(await service.voucherByKey('refundVoucher:rf_1', {} as never)).toEqual(posted);
		expect(await service.voucherByKey('refundVoucher:rf_none')).toBeNull();
		expect(posted.lines.map((l) => [l.ledgerId, l.gstRegistrationId, l.narration])).toEqual([
			['led_customer_advances', 'reg_wb', 'Advance'],
			['led_gateway_clearing', 'reg_wb', ''],
		]);
		const lines = (ledger: object, locationId = 'loc_bar') => [
			{ ledger, locationId, debitPaise: 100 },
			{ ledger: { role: 'gateway_clearing' }, locationId, creditPaise: 100 },
		];
		const request = (l: object[]) => ({
			kind: 'journal' as const,
			date: '2026-11-20',
			narration: 'x',
			lines: l as never,
			source: { type: 'refundVoucher' as const, id: 'x' },
			idempotencyKey: `k:${Math.random()}`,
		});
		await expect(service.post(request(lines({ role: 'nothing' })), {} as never)).rejects.toThrow(
			'voucher_problem:role_not_mapped:nothing',
		);
		await expect(service.post(request(lines({ id: 'led_x' })), {} as never)).rejects.toThrow(
			'voucher_problem:ledger_unknown',
		);
		await expect(
			service.post(request(lines({ role: 'customer_advances' }, 'loc_gone')), {} as never),
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it('books a late bill and its credit each in its own first open month, once the day offered is taken', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-04-22T06:30:00.000Z') });
		try {
			// Goods of 27 February, ₹40,000 and 5% GST. February is locked; March is open, but its GSTR-3B is filed.
			const { service, books, gst } = setup({
				locks: [
					{
						month: '2027-02',
						part: 'purchases',
						state: 'locked',
						reason: 'Closed',
						by: 'adm_owner',
						at: '2027-03-10T00:00:00.000Z',
						reopenedOn: null,
					},
				],
			});
			gst.filings.push({ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2027-03', months: [] });
			const bill = (late?: { bookOn: string }) =>
				service.post(
					{
						date: '2027-02-27',
						narration: 'Bill RT/214 · Rang Tarang',
						lines: [
							{ ledger: { role: 'stock_in_hand' }, locationId: 'loc_bar', debitPaise: 40_000_00 },
							{ ledger: { role: 'input_cgst' }, locationId: 'loc_bar', debitPaise: 1_000_00 },
							{ ledger: { role: 'input_sgst' }, locationId: 'loc_bar', debitPaise: 1_000_00 },
							{ ledger: { role: 'creditors_control' }, locationId: 'loc_bar', creditPaise: 42_000_00 },
						],
						source: { type: 'purchaseEntry', id: 'pe_1' },
						idempotencyKey: 'purchaseEntry:pe_1',
						...(late ? { late } : {}),
					},
					{} as never,
				);
			await expect(bill()).rejects.toMatchObject({
				response: {
					message: 'voucher_problem:period_locked',
					issues: [expect.objectContaining({ params: { bookOn: '2027-03-01' } })],
				},
			});
			await bill({ bookOn: '2027-03-01' });
			const { ledgers } = await service.chart();
			const rows = (voucher: JournalVoucher) =>
				voucher.lines.map((line) => [
					ledgers.find((one) => one.id === line.ledgerId)?.name,
					(line.debitPaise - line.creditPaise) / 100,
				]);
			expect(books.vouchers.map(({ date, ownDate, narration }) => ({ date, ownDate, narration }))).toEqual([
				{
					date: '2027-03-01',
					ownDate: '2027-02-27',
					narration: 'Bill RT/214 · Rang Tarang · dated 2027-02-27, booked on the first open day',
				},
				{
					date: '2027-04-01',
					ownDate: undefined,
					narration:
						'Input tax claimed in the return for 2027-04 · Bill RT/214 · Rang Tarang (dated 2027-02-27)',
				},
			]);
			// The year to 31 March has the goods and what is owed for them; the credit is April's.
			expect(books.vouchers.map(rows)).toEqual([
				[
					['Stock in hand', 40_000],
					['GST input awaiting claim', 1_000],
					['GST input awaiting claim', 1_000],
					['Suppliers', -42_000],
				],
				[
					['Input CGST', 1_000],
					['GST input awaiting claim', -1_000],
					['Input SGST', 1_000],
					['GST input awaiting claim', -1_000],
				],
			]);
			// Pressed twice: the first answer, and nothing more in the books.
			await bill({ bookOn: '2027-03-01' });
			expect(books.vouchers).toHaveLength(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('lists and opens vouchers with their attachment links, and reads balances and statements within the person’s locations', async () => {
		const { service, books } = setup();
		const posted = await service.post(
			{
				date: '2026-11-20',
				narration: 'Rent',
				lines: [
					{ ledger: { id: 'led_rent' }, locationId: 'loc_bar', debitPaise: 500 },
					{ ledger: { id: 'led_cash' }, locationId: 'loc_bar', creditPaise: 500 },
				],
				source: { type: 'pettyExpense', id: 'rent' },
				idempotencyKey: 'rent:test-0001',
			},
			{} as never,
		);
		const range = { from: '2026-11-01', to: '2026-11-30', kinds: [], search: '', page: 2, pageSize: 10 };
		expect(await service.vouchers(range)).toMatchObject({ total: 1, page: 2, pageSize: 10 });
		books.vouchers.push({
			...posted,
			id: 'jv_files',
			attachments: [
				{ assetId: 'ast_1', name: 'bill.pdf' },
				{ assetId: 'ast_gone', name: 'lost.pdf' },
			],
		});
		expect((await service.voucher('jv_files')).attachmentLinks.map((a) => a.url)).toEqual([
			'https://cdn.example/media/bill.pdf',
			null,
		]);
		await expect(service.voucher('jv_x')).rejects.toBeInstanceOf(NotFoundException);
		expect((await service.voucher(posted.id)).attachmentLinks).toEqual([]);
		expect(await service.balances('2026-11-30', owner)).toMatchObject({ led_rent: 1000 });
		expect(await service.balances('2026-11-30', manager)).toMatchObject({ led_cash: -1000 });
		const query = { from: '2026-11-01', to: '2026-11-30', locationIds: [] as string[] };
		await expect(service.statement('led_x', query, owner)).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			service.statement('led_rent', { ...query, locationIds: ['loc_aga'] }, manager),
		).rejects.toBeInstanceOf(ForbiddenException);
		expect((await service.statement('led_rent', query, manager)).openingPaise).toBe(0);
		expect((await service.statement('led_rent', { ...query, locationIds: ['loc_bar'] }, owner)).from).toBe(
			'2026-11-01',
		);
	});

	it('handles nobody signed in, missing records, refused writes, take-overs and filings', async () => {
		const { service, books, audit } = setup({ noProfile: true, counts: {} });
		expect(await service.isSuperAdmin(undefined)).toBe(false);
		expect((await service.chart()).groups.some((g) => g.systemKey === 'capital_account')).toBe(true);
		await expect(
			service.reverse(
				'jv_x',
				{ date: '2026-11-30', reason: 'x', idempotencyKey: 'rev-x-0001' } as never,
				undefined,
			),
		).rejects.toBeInstanceOf(ForbiddenException);
		await expect(
			service.reverse('jv_x', { date: '2026-11-30', reason: 'x', idempotencyKey: 'rev-x-0001' } as never, owner),
		).rejects.toBeInstanceOf(NotFoundException);
		const rent = await service.postByHand(rentPaid({ idempotencyKey: 'rent-anon-0001' }), undefined);
		await expect(
			service.reverse(rent.id, { date: '2026-11-01', reason: 'x', idempotencyKey: 'rev-x-0002' } as never, owner),
		).rejects.toThrow('reverse_on_before_date');
		books.vouchers.push({ ...rent, id: 'jv_due', idempotencyKey: 'due-key-0001', reverseOn: null });
		books.dueReversals = async () => books.vouchers.filter((v) => v.id === 'jv_due');
		expect(await service.runDueReversals('2026-11-30')).toEqual({ done: 1, refused: [] });
		expect(await service.periodChecks('2026-11')).toEqual(
			expect.arrayContaining([expect.objectContaining({ key: 'stock_counts' })]),
		);
		expect(await service.drafts()).toEqual([]);
		await expect(service.draft('vd_x')).rejects.toBeInstanceOf(NotFoundException);
		const write = {
			kind: 'journal' as const,
			date: '2026-11-05',
			narration: 'x',
			lines: [],
			reverseOn: null,
			attachments: [],
			expectedUpdatedAt: null,
		};
		await expect(service.saveDraft('vd_x', write, owner)).rejects.toBeInstanceOf(NotFoundException);
		const draft = await service.saveDraft(null, write, undefined);
		expect(draft).toMatchObject({ createdBy: null, createdByName: '', updatedBy: null, key: null });
		// A keyed draft (a recurring entry's day) keeps its key through later edits, and joins the caller's transaction.
		const context = { session: 'tx' };
		const saving = vi.spyOn(books, 'saveDraft');
		const keyed = await service.saveDraft(null, write, undefined, { key: 'recurring:rec_1:2026-11-05', context });
		expect(saving).toHaveBeenLastCalledWith(keyed, null, context);
		// A change says which save it was made on; without it the save is refused.
		const onSave = (saved: { updatedAt: string }) => ({ ...write, expectedUpdatedAt: saved.updatedAt });
		await expect(service.saveDraft(keyed.id, write, owner)).rejects.toThrow('draft_changed');
		expect((await service.saveDraft(keyed.id, onSave(keyed), owner, { key: 'recurring:other' })).key).toBe(
			'recurring:rec_1:2026-11-05',
		);
		saving.mockRestore();
		const second = await service.saveDraft(draft.id, onSave(draft), owner);
		const third = await service.saveDraft(draft.id, onSave(second), owner);
		// Each save that changed something has its line: who, which draft, and what changed.
		const lines = () => audit.filter(({ action }) => action.startsWith('accounts.draft.'));
		expect(lines()).toMatchObject([
			{ action: 'accounts.draft.add', actorUserId: null, entityType: 'voucherDraft', entityId: draft.id },
			{ action: 'accounts.draft.add', entityId: keyed.id, metadata: { kind: 'journal', narration: 'x' } },
		]);
		const fourth = await service.saveDraft(draft.id, { ...onSave(third), narration: 'Rent' }, owner);
		expect(lines().slice(2)).toMatchObject([
			{
				action: 'accounts.draft.change',
				actorUserId: 'adm_owner',
				entityId: draft.id,
				diffs: [{ field: 'narration', before: 'x', after: 'Rent' }],
			},
		]);
		books.saveDraft = async () => {
			throw new StaleRevisionError('voucherDraft', draft.id);
		};
		await expect(service.saveDraft(draft.id, onSave(fourth), owner)).rejects.toBeInstanceOf(ConflictException);
		books.saveDraft = async () => {
			throw new Error('disk_full');
		};
		await expect(service.saveDraft(draft.id, onSave(fourth), owner)).rejects.toThrow('disk_full');
		await service.deleteDraft(draft.id, undefined);
		await service.lockPeriods(
			{ months: ['2026-09'], parts: ['sales'], state: 'closed_for_staff', reason: 'September done' },
			undefined,
		);
		await service.lockPeriods(
			{ months: ['2026-09'], parts: ['sales'], state: 'locked', reason: 'September filed' },
			owner,
		);
		const filing = {
			gstRegistrationId: 'reg_wb',
			returnType: 'GSTR-1' as const,
			month: '2026-09',
			arn: 'aa1911261234568',
			filedOn: '2026-10-11',
			acknowledgement: null,
		};
		await expect(service.markFiled({ ...filing, gstRegistrationId: 'reg_x' } as never, owner)).rejects.toThrow(
			'gst_registration_unknown',
		);
		await service.markFiled(filing as never, undefined);
		await expect(service.markFiled(filing as never, owner)).rejects.toBeInstanceOf(ConflictException);
		const failing = setup();
		failing.gst.insert = async () => {
			throw new Error('disk_full');
		};
		await expect(failing.service.markFiled(filing as never, owner)).rejects.toThrow('disk_full');
		await expect(service.lockDocument('voucher', 'jv_9', undefined)).rejects.toBeInstanceOf(ForbiddenException);
		expect(await service.touchDocument('voucher', 'jv_9', undefined)).toEqual({ held: false });
		expect(await service.touchDocument('voucher', 'jv_9', owner)).toEqual({ held: true });
		await service.releaseDocument('voucher', 'jv_9', undefined);
		await service.releaseDocument('voucher', 'jv_9', owner);
		await expect(service.takeOverDocument('voucher', 'jv_9', undefined)).rejects.toBeInstanceOf(ForbiddenException);
		expect((await service.takeOverDocument('voucher', 'jv_9', owner)).holderId).toBe('adm_owner');
	});

	it('names people by display name, else e-mail, else username, else their id, even when the lookup fails', async () => {
		const names = [
			{ findById: async () => ({ displayName: '', email: 'e@x.test', username: 'u' }) },
			{ findById: async () => ({ displayName: '', email: '', username: 'gopa' }) },
			{ findById: async () => ({ displayName: '', email: '', username: '' }) },
			{
				findById: async () => {
					throw new Error('down');
				},
			},
		];
		const seen: string[] = [];
		for (const admins of names)
			seen.push((await setup({ admins }).service.lockDocument('voucher', 'jv_1', owner)).holderName);
		expect(seen).toEqual(['e@x.test', 'gopa', 'adm_owner', 'adm_owner']);
		const broken = setup();
		const seed = broken.books.seedChart.bind(broken.books);
		let first = true;
		broken.books.seedChart = async (chart) => {
			if (first) {
				first = false;
				throw new Error('db_down');
			}
			return seed(chart);
		};
		await expect(broken.service.chart()).rejects.toThrow('db_down');
		expect((await broken.service.chart()).ledgers.length).toBeGreaterThan(10);
	});
});
