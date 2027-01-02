import type { BankLine, JournalVoucher } from '@saha-textile/contracts';
import { ForbiddenException } from '@nestjs/common';
import { GST_LAW, HSN_RATES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { ReconcileService } from '../src/banks/reconcile.service';

/**
 * Draft entries on Reconcile (refunds brief section 3, D1–D4, L1–L2) and copy-check fix 7: a bank line whose entry is
 * reversed goes back to Not matched.
 */

const at = '2026-12-18T06:00:00.000Z';

const line = (id: string, over: Partial<BankLine> = {}): BankLine => ({
	id,
	bankAccountId: 'bank_1',
	date: '2026-12-18',
	description: 'IMPS CHG 18-12-2026',
	reference: '',
	outPaise: 500,
	inPaise: 0,
	balancePaise: null,
	key: `k_${id}`,
	importId: 'imp_1',
	status: 'unmatched',
	match: null,
	rejectedKeys: [],
	note: null,
	createdAt: at,
	...over,
});

interface Voucher {
	id: string;
	number: string;
	date: string;
	narration: string;
	source: { type: string; id: string; number: string | null } | null;
	lines: { ledgerId: string; locationId?: string; debitPaise: number; creditPaise: number }[];
}

const voucher = (id: string, over: Partial<Voucher> = {}): Voucher => ({
	id,
	number: `RF/26-27/${id}`,
	date: '2026-12-18',
	narration: 'Refund to Shreya Ghosh for ST-2612-000044',
	source: null,
	lines: [
		{ ledgerId: 'led_adv', debitPaise: 10_000, creditPaise: 0 },
		{ ledgerId: 'led_bank', debitPaise: 0, creditPaise: 10_000 },
	],
	...over,
});

const accepted = (voucherIds: string[]): NonNullable<BankLine['match']> => ({
	voucherIds,
	why: 'linked',
	sure: true,
	by: 'adm_1',
	at,
	entry: null,
	gstPercent: null,
	gateway: null,
	ruleId: null,
});

const CHART = {
	groups: [],
	ledgers: [
		{ id: 'led_bank', name: 'HDFC current', systemKey: null, active: true, handPosting: true },
		{ id: 'led_charges', name: 'Bank charges', systemKey: 'bank_charges', active: true, handPosting: true },
		{ id: 'led_cgst', name: 'Input CGST', systemKey: 'input_cgst', active: true, handPosting: false },
		{ id: 'led_sgst', name: 'Input SGST', systemKey: 'input_sgst', active: true, handPosting: false },
		{ id: 'led_rent', name: 'Rent', systemKey: null, active: true, handPosting: true },
		{ id: 'led_debtors', name: 'Customers', systemKey: 'debtors_control', active: true, handPosting: false },
		{ id: 'led_adv', name: 'Customer advances', systemKey: null, active: true, handPosting: false },
	],
};
const KOLKATA = {
	id: 'loc_kol',
	name: 'Kolkata warehouse',
	active: true,
	warehouse: true,
	shipsOnline: true,
	createdAt: at,
};
const SALT_LAKE = {
	id: 'loc_salt',
	name: 'Salt Lake store',
	active: true,
	warehouse: false,
	shipsOnline: false,
	createdAt: at,
};

interface Options {
	locations?: unknown[];
	accountLocation?: string | null;
	chart?: typeof CHART;
	/** The locations the person may post at (left out: no scope service). */
	scope?: { all: boolean; ids: string[] };
	/** Vouchers already posted under an idempotency key. */
	byKey?: Record<string, { number: string; reversedById: string | null }>;
}

function build(lines: BankLine[], vouchers: Voucher[] = [], options: Options = {}) {
	const store = new Map(lines.map((l) => [l.id, l]));
	const audit = vi.fn(async (_entry: Record<string, unknown>, _context?: unknown) => undefined);
	const listeners: ((voucher: JournalVoucher, context: unknown) => Promise<void>)[] = [];
	const posted: { idempotencyKey: string; narration: string; lines: unknown[] }[] = [];
	const repo = {
		rules: async () => [],
		line: async (id: string) => store.get(id) ?? null,
		saveLine: vi.fn(async (next: BankLine, _context?: unknown) => void store.set(next.id, next)),
		inPeriod: async (accountId: string, from: string, to: string, open = false) =>
			[...store.values()].filter(
				(l) =>
					l.bankAccountId === accountId &&
					l.date >= from &&
					l.date <= to &&
					(!open || l.status !== 'accepted'),
			),
		statementTo: async (accountId: string, day: string) => {
			const upTo = [...store.values()].filter((l) => l.bankAccountId === accountId && l.date <= day);
			return {
				netPaise: upTo.reduce((sum, l) => sum + l.inPaise - l.outPaise, 0),
				clearedIds: new Set(
					upTo.filter((l) => l.status === 'accepted').flatMap((l) => l.match?.voucherIds ?? []),
				),
			};
		},
		heldVoucherIds: async (accountId: string, statuses: string[]) =>
			new Set(
				[...store.values()]
					.filter((l) => l.bankAccountId === accountId && statuses.includes(l.status))
					.flatMap((l) => l.match?.voucherIds ?? []),
			),
		heldByAnother: async (line: { id: string; bankAccountId: string }, ids: string[]) =>
			[...store.values()].some(
				(l) =>
					l.id !== line.id &&
					l.bankAccountId === line.bankAccountId &&
					l.status === 'accepted' &&
					!!l.match?.voucherIds.some((id) => ids.includes(id)),
			),
		linesHolding: vi.fn(async (voucherId: string) =>
			[...store.values()].filter((l) => l.status === 'accepted' && l.match?.voucherIds.includes(voucherId)),
		),
		earliestLine: async () => [...store.values()].sort((a, b) => a.date.localeCompare(b.date))[0] ?? null,
		importById: async (id: string) => ({ id, openingPaise: 0 }),
	};
	const books = {
		statementLines: async (ledgerId: string, from: string, to: string) =>
			vouchers
				.filter((v) => v.date >= from && v.date <= to)
				.flatMap((v) =>
					v.lines
						.filter((l) => l.ledgerId === ledgerId)
						.map((l) => ({
							voucherId: v.id,
							number: v.number,
							date: v.date,
							narration: v.narration,
							...l,
						})),
				),
		getVoucher: async (id: string) => vouchers.find((v) => v.id === id) ?? null,
		claimForBankLine: async () => true,
		balanceBefore: async () => 0,
	};
	const ledger = {
		post: vi.fn(async (request: { idempotencyKey: string; narration: string; lines: unknown[] }) => {
			posted.push(request);
			return { id: `jv_new${posted.length}`, number: `JV/26-27/00004${posted.length}` };
		}),
		chart: async () => options.chart ?? CHART,
		voucherByKey: async (key: string) => options.byKey?.[key] ?? null,
		onPosted: (listener: (voucher: JournalVoucher, context: unknown) => Promise<void>) =>
			void listeners.push(listener),
	};
	const service = new ReconcileService(
		repo as never,
		{
			get: async (id: string) =>
				id === 'bank_1'
					? {
							id: 'bank_1',
							ledgerId: 'led_bank',
							locationId: options.accountLocation === undefined ? 'loc_kol' : options.accountLocation,
							openingVoucherId: null,
						}
					: null,
		} as never,
		books as never,
		{ findById: async () => null } as never,
		{ list: async () => options.locations ?? [KOLKATA] } as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		{ append: audit } as never,
		ledger as never,
		undefined,
		undefined,
		{
			ruleSetEntries: async (code: string) => (code === 'RS-HSN-RATES' ? HSN_RATES.entries : GST_LAW.entries),
		} as never,
		(options.scope ? { scope: async () => options.scope } : undefined) as never,
	);
	return { service, store, audit, listeners, repo, posted, ledger };
}

const reversal = (over: Partial<JournalVoucher> = {}) =>
	({
		id: 'jv_rev',
		number: 'JV/26-27/000051',
		kind: 'payment',
		date: '2026-12-19',
		narration: 'Reversal of RF/26-27/r14: wrong buyer',
		lines: [],
		source: null,
		reversalOfId: 'r14',
		reversedById: null,
		reverseOn: null,
		idempotencyKey: 'rev-0000001',
		attachments: [],
		totalPaise: 10_000,
		createdBy: 'adm_1',
		createdAt: '2026-12-19T05:00:00.000Z',
		...over,
	}) as JournalVoucher;

describe('a reversed entry frees its bank line (copy-check fix 7)', () => {
	it('puts every accepted line holding the reversed entry back to Not matched, with a note, in the reversal’s transaction', async () => {
		const { service, store, audit, listeners, repo } = build(
			[
				line('l_split', { outPaise: 10_500, status: 'accepted', match: accepted(['jv_charge', 'r14']) }),
				line('l_other', { status: 'accepted', match: accepted(['jv_else']) }),
			],
			[voucher('r14')],
		);
		service.onModuleInit();
		expect(listeners).toHaveLength(1);
		await listeners[0]?.(reversal(), { session: 'tx' });
		expect(store.get('l_split')).toMatchObject({
			status: 'unmatched',
			match: null,
			note: { kind: 'entry_reversed', voucherId: 'r14', number: 'RF/26-27/r14', at: '2026-12-19T05:00:00.000Z' },
		});
		expect(store.get('l_other')?.status).toBe('accepted');
		expect(repo.saveLine).toHaveBeenCalledWith(expect.objectContaining({ id: 'l_split' }), { session: 'tx' });
		expect(audit).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'bank.line.released',
				entityType: 'bankLine',
				entityId: 'l_split',
				metadata: { voucherIds: ['jv_charge', 'r14'], reversedId: 'r14', reversalId: 'jv_rev' },
			}),
			{ session: 'tx' },
		);
	});

	it('leaves every line alone for a voucher that undoes nothing, and names an entry no longer found by its id', async () => {
		const { service, store, listeners, repo } = build([
			line('l_held', { status: 'accepted', match: accepted(['jv_gone']) }),
		]);
		service.onModuleInit();
		await listeners[0]?.(reversal({ reversalOfId: null }), { session: 'tx' });
		expect(repo.linesHolding).not.toHaveBeenCalled();
		// An entry no line holds frees nothing.
		await listeners[0]?.(reversal({ reversalOfId: 'jv_free' }), { session: 'tx' });
		expect(repo.saveLine).not.toHaveBeenCalled();
		await listeners[0]?.(reversal({ reversalOfId: 'jv_gone' }), { session: 'tx' });
		expect(store.get('l_held')?.note).toMatchObject({ voucherId: 'jv_gone', number: 'jv_gone' });
	});
});

const period = { from: '2026-12-01', to: '2026-12-31' };
const asDrafted = { ...period, lines: null, narration: null };
const owner = { userId: 'adm_1', permissions: ['accounts.post'] } as never;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
/** RF/26-27/000014: ₹100 refunded to Shreya Ghosh from the HDFC current account on 18 Dec. */
const REFUND = voucher('r14', { number: 'RF/26-27/000014' });
const c1Line = () => line('l_105', { description: 'IMPS/RFND/SHREYA GHOSH/CHG INCL', outPaise: 10_500 });
const c2Lines = () => [line('l_100', { description: 'IMPS/RFND/SHREYA GHOSH', outPaise: 10_000 }), line('l_5')];
const events = (audit: ReturnType<typeof build>['audit']) =>
	audit.mock.calls
		.map(([entry]) => entry as { action: string; createdAt: string; [key: string]: unknown })
		.filter((entry) => entry.action.startsWith('voucher.'));

describe('draft entries on Reconcile (refunds brief D1, D2, L2)', () => {
	it('shows a rule’s bank charges as a draft with its lines, GST in it at the line’s day’s rate (picture c2)', async () => {
		const { service, store } = build(c2Lines(), [REFUND]);
		const view = await service.view('bank_1', { ...period, tab: 'suggested' });
		expect([view.showLocation, view.sure]).toEqual([false, 1]);
		expect(view.items.map((i) => [i.id, i.match?.why, i.match?.sure, i.draft?.amountPaise ?? null])).toEqual([
			['l_100', 'amount_party', true, null],
			['l_5', 'rule:CHG', false, 500],
		]);
		const at = (locationName = 'Kolkata warehouse') => ({ locationId: 'loc_kol', locationName });
		expect(view.items[1]?.draft).toEqual({
			kind: 'payment',
			date: '2026-12-18',
			narration: 'IMPS CHG 18-12-2026 (bank statement)',
			amountPaise: 500,
			lines: [
				{ ledgerId: 'led_charges', ledgerName: 'Bank charges', ...at(), debitPaise: 424, creditPaise: 0 },
				{ ledgerId: 'led_cgst', ledgerName: 'Input CGST', ...at(), debitPaise: 38, creditPaise: 0 },
				{ ledgerId: 'led_sgst', ledgerName: 'Input SGST', ...at(), debitPaise: 38, creditPaise: 0 },
				{ ledgerId: 'led_bank', ledgerName: 'HDFC current', ...at(), debitPaise: 0, creditPaise: 500 },
			],
		});
		// D2: Accept all sure matches takes the ₹100 line only; the draft waits for a person.
		expect(await service.acceptSure('bank_1', period, owner)).toEqual({ accepted: 1 });
		expect([store.get('l_100')?.status, store.get('l_5')?.status]).toEqual(['accepted', 'unmatched']);
	});

	it('takes each line’s location from the account, else where stock is kept, and shows it with several (L2)', async () => {
		const { service } = build([line('l_5')], [], { accountLocation: null, locations: [SALT_LAKE, KOLKATA] });
		const view = await service.view('bank_1', { ...period, tab: 'suggested' });
		expect(view.showLocation).toBe(true);
		expect(new Set(view.items[0]?.draft?.lines.map((l) => l.locationId))).toEqual(new Set(['loc_kol']));
		// A role the chart maps to no ledger, or to two, leaves the line's ledger to be picked.
		const twice = { ...CHART, ledgers: [...CHART.ledgers, { ...CHART.ledgers[1], id: 'led_charges2' }] };
		const unmapped = { ...CHART, ledgers: CHART.ledgers.filter((l) => l.id !== 'led_cgst') };
		for (const chart of [twice, unmapped]) {
			const odd = build([line('l_5')], [], { chart: chart as typeof CHART });
			const draft = (await odd.service.view('bank_1', { ...period, tab: 'suggested' })).items[0]?.draft;
			expect(draft?.lines.filter((l) => !l.ledgerId).map((l) => l.ledgerName)).toEqual(['']);
		}
	});

	it('splits a ₹105 line into the ₹100 refund it pays and a ₹5 bank-charges draft when its words say a charge (c1, D4)', async () => {
		const { service } = build([c1Line()], [REFUND]);
		const row = (await service.view('bank_1', { ...period, tab: 'suggested' })).items[0];
		expect(row?.match).toMatchObject({
			entry: 'bank_charge',
			voucherIds: ['r14'],
			why: 'split:amount_party:CHG',
			sure: false,
			ruleId: 'rule_bank_charges',
			gstPercent: 18,
		});
		expect(row?.entries.map((e) => [e.number, e.outPaise])).toEqual([['RF/26-27/000014', 10_000]]);
		expect(row?.draft?.lines.map((l) => [l.ledgerName, l.debitPaise, l.creditPaise])).toEqual([
			['Bank charges', 424, 0],
			['Input CGST', 38, 0],
			['Input SGST', 38, 0],
			['HDFC current', 0, 500],
		]);
		// In the reconciliation statement a split line is money out, not a bank charge.
		const brs = await service.brs('bank_1', '2026-12-31');
		expect(brs.rows.filter((r) => r.paise).map((r) => [r.kind, r.paise])).toEqual([
			['unpresented', 10_000],
			['bank_out', -10_500],
		]);
	});

	it('leaves a larger line for a person to split when its words say no charge (D4)', async () => {
		const { service } = build(
			[line('l_105', { description: 'IMPS/RFND/SHREYA GHOSH', outPaise: 10_500 })],
			[REFUND],
		);
		const view = await service.view('bank_1', { ...period, tab: 'unmatched' });
		expect(view.items.map((i) => [i.id, i.match, i.draft])).toEqual([['l_105', null, null]]);
	});

	it('confirms a draft as drafted: posts it, matches the line to it and the refund, and writes its history (D1, D3)', async () => {
		const { service, posted, audit } = build(
			[c1Line(), line('l_done', { status: 'accepted', match: accepted(['x']) })],
			[REFUND],
		);
		const done = await service.confirm('bank_1', 'l_105', asDrafted, owner);
		expect(done).toMatchObject({
			status: 'accepted',
			note: null,
			match: { voucherIds: ['jv_new1', 'r14'], entry: 'bank_charge', by: 'adm_1', why: 'split:amount_party:CHG' },
		});
		expect(posted[0]).toEqual({
			kind: 'payment',
			date: '2026-12-18',
			narration: 'IMPS/RFND/SHREYA GHOSH/CHG INCL (bank statement)',
			source: { type: 'bankLine', id: 'l_105', number: null },
			idempotencyKey: 'bankLine:l_105',
			mayPostWhenClosed: false,
			lines: [
				{ ledger: { role: 'bank_charges' }, locationId: 'loc_kol', debitPaise: 424, creditPaise: 0 },
				{ ledger: { role: 'input_cgst' }, locationId: 'loc_kol', debitPaise: 38, creditPaise: 0 },
				{ ledger: { role: 'input_sgst' }, locationId: 'loc_kol', debitPaise: 38, creditPaise: 0 },
				{ ledger: { id: 'led_bank' }, locationId: 'loc_kol', debitPaise: 0, creditPaise: 500 },
			],
		});
		const history = events(audit);
		expect(history.map((e) => [e.action, e.entityType, e.entityId, e.actorUserId, e.retentionTier])).toEqual([
			['voucher.drafted', 'journalVoucher', 'jv_new1', null, 'books'],
			['voucher.confirmed', 'journalVoucher', 'jv_new1', 'adm_1', 'books'],
		]);
		expect(history[0]?.['metadata']).toMatchObject({
			bankAccountId: 'bank_1',
			bankLineId: 'l_105',
			bankLine: 'IMPS/RFND/SHREYA GHOSH/CHG INCL',
			ruleId: 'rule_bank_charges',
			why: 'split:amount_party:CHG',
			entry: 'bank_charge',
			gstPercent: 18,
			amountPaise: 500,
			alsoPays: [{ voucherId: 'r14', number: 'RF/26-27/000014', paise: 10_000 }],
		});
		expect(history[1]?.['metadata']).toEqual({
			number: 'JV/26-27/000041',
			bankAccountId: 'bank_1',
			bankLineId: 'l_105',
			bankLine: 'IMPS/RFND/SHREYA GHOSH/CHG INCL',
			matchedTo: [
				{ voucherId: 'jv_new1', number: 'JV/26-27/000041', paise: 500 },
				{ voucherId: 'r14', number: 'RF/26-27/000014', paise: 10_000 },
			],
		});
		expect(Date.parse(history[1]?.createdAt as string) - Date.parse(history[0]?.createdAt as string)).toBe(2);
		expect(await service.confirm('bank_1', 'l_105', asDrafted, owner).catch(code)).toBe(
			'bank_line_already_matched',
		);
		expect(await service.confirm('bank_1', 'l_done', asDrafted, owner).catch(code)).toBe(
			'bank_line_already_matched',
		);
	});

	it('refuses Confirm on a line with no draft, and Accept on a line with one', async () => {
		const { service } = build(c2Lines(), [REFUND]);
		expect(await service.confirm('bank_1', 'l_100', asDrafted, owner).catch(code)).toBe('bank_line_no_draft');
		expect(await service.accept('bank_1', 'l_5', period, owner).catch(code)).toBe('bank_line_draft_needs_confirm');
	});

	it('confirms the lines as edited, with what changed in the history, and checks what an edit may change', async () => {
		const scope = { all: false, ids: ['loc_kol', 'loc_salt'] };
		const { service, posted, audit } = build([line('l_5')], [], { locations: [KOLKATA, SALT_LAKE], scope });
		const row = (ledgerId: string, locationId: string, debitPaise: number, creditPaise = 0) => ({
			ledgerId,
			locationId,
			debitPaise,
			creditPaise,
		});
		const edit = (lines: ReturnType<typeof row>[], narration: string | null = null) => ({
			...period,
			lines,
			narration,
		});
		const bank = row('led_bank', 'loc_kol', 0, 500);
		// The bank's ledger must still give out the line's ₹5.
		expect(
			await service
				.confirm(
					'bank_1',
					'l_5',
					edit([row('led_rent', 'loc_kol', 400), row('led_bank', 'loc_kol', 0, 400)]),
					owner,
				)
				.catch(code),
		).toBe('bank_draft_bank_amount_differs');
		// A ledger closed to hand entries only where the draft had it.
		expect(
			await service.confirm('bank_1', 'l_5', edit([row('led_debtors', 'loc_kol', 500), bank]), owner).catch(code),
		).toBe('voucher_problem:ledger_not_by_hand');
		// Only at locations the person may post at.
		const narrow = build([line('l_5')], [], { scope: { all: false, ids: ['loc_kol'] } });
		await expect(
			narrow.service.confirm('bank_1', 'l_5', edit([row('led_rent', 'loc_salt', 500), bank]), owner),
		).rejects.toBeInstanceOf(ForbiddenException);
		const lines = [
			row('led_rent', 'loc_salt', 424),
			row('led_cgst', 'loc_kol', 38),
			row('led_sgst', 'loc_kol', 38),
			bank,
		];
		await service.confirm('bank_1', 'l_5', edit(lines, 'Locker rent'), owner);
		expect(posted[0]).toMatchObject({
			narration: 'Locker rent',
			lines: [
				{ ledger: { id: 'led_rent' }, locationId: 'loc_salt', debitPaise: 424, creditPaise: 0 },
				{ ledger: { id: 'led_cgst' }, locationId: 'loc_kol', debitPaise: 38, creditPaise: 0 },
				{ ledger: { id: 'led_sgst' }, locationId: 'loc_kol', debitPaise: 38, creditPaise: 0 },
				{ ledger: { id: 'led_bank' }, locationId: 'loc_kol', debitPaise: 0, creditPaise: 500 },
			],
		});
		const history = events(audit);
		expect(history.map((e) => [e.action, e.actorUserId])).toEqual([
			['voucher.drafted', null],
			['voucher.draft_edited', 'adm_1'],
			['voucher.confirmed', 'adm_1'],
		]);
		expect(history[1]?.['diffs']).toEqual([
			{ field: 'lines[1].ledger', before: 'Bank charges', after: 'Rent' },
			{ field: 'lines[1].location', before: 'Kolkata warehouse', after: 'Salt Lake store' },
			{ field: 'narration', before: 'IMPS CHG 18-12-2026 (bank statement)', after: 'Locker rent' },
		]);
		expect(history[1]?.['metadata']).toEqual({ bankLineId: 'l_5' });
		expect(history.map((e) => Date.parse(e.createdAt) - Date.parse(history[0]?.createdAt as string))).toEqual([
			0, 1, 2,
		]);
	});

	it('names an edited line’s ledger and location as it can, when no scope service is there', async () => {
		const { service, audit } = build([line('l_5')]);
		const lines = [
			{ ledgerId: 'led_gone', locationId: 'loc_gone', debitPaise: 500, creditPaise: 0 },
			{ ledgerId: 'led_bank', locationId: 'loc_kol', debitPaise: 0, creditPaise: 500 },
		];
		await service.confirm('bank_1', 'l_5', { ...period, lines, narration: null }, owner);
		const diffs = events(audit)[1]?.['diffs'] as { field: string; after: unknown }[];
		expect(diffs.find((d) => d.field === 'lines[1].ledger')?.after).toBe('');
		expect(diffs.find((d) => d.field === 'lines[1].location')?.after).toBe('');
	});

	it('makes a fresh entry once the one made for the line was reversed, and refuses while it stands', async () => {
		const reversed = build([line('l_5')], [], {
			byKey: { 'bankLine:l_5': { number: 'JV/26-27/000007', reversedById: 'jv_rev' } },
		});
		await reversed.service.confirm('bank_1', 'l_5', asDrafted, owner);
		expect(reversed.posted[0]?.idempotencyKey).toBe('bankLine:l_5:1');
		const standing = build([line('l_5')], [], {
			byKey: { 'bankLine:l_5': { number: 'JV/26-27/000007', reversedById: null } },
		});
		expect(await standing.service.confirm('bank_1', 'l_5', asDrafted, owner).catch(code)).toBe(
			'bank_draft_already_posted:JV/26-27/000007',
		);
		expect(standing.posted).toEqual([]);
	});

	it('confirms drafts ticked in a list together, each as drafted, skipping a line with none (D2)', async () => {
		const interest = line('l_int', { description: 'INT CR FD 0042', inPaise: 41_200, outPaise: 0 });
		const done = line('l_done', { status: 'accepted', match: accepted(['x']) });
		const { service, posted, store } = build([...c2Lines(), interest, done], [REFUND]);
		const ticked = ['l_5', 'l_int', 'l_100', 'l_done', 'l_nope', 'l_5'];
		expect(await service.confirmMany('bank_1', { ...period, lineIds: ticked }, undefined)).toEqual({
			confirmed: 2,
		});
		expect(posted.map((p) => p.idempotencyKey)).toEqual(['bankLine:l_5', 'bankLine:l_int']);
		expect(store.get('l_100')?.status).toBe('unmatched');
		expect(store.get('l_int')?.match).toMatchObject({ entry: 'interest', voucherIds: ['jv_new2'], by: null });
	});

	it('takes an edit of money coming in, with the bank’s ledger still taking the whole line', async () => {
		const interest = line('l_int', { description: 'INT CR FD 0042', inPaise: 41_200, outPaise: 0 });
		const { service, posted } = build([interest]);
		const lines = [
			{ ledgerId: 'led_rent', locationId: 'loc_kol', debitPaise: 0, creditPaise: 41_200 },
			{ ledgerId: 'led_bank', locationId: 'loc_kol', debitPaise: 41_200, creditPaise: 0 },
		];
		await service.confirm('bank_1', 'l_int', { ...period, lines, narration: null }, owner);
		expect(posted[0]).toMatchObject({
			kind: 'receipt',
			lines: [{ ledger: { id: 'led_rent' } }, { ledger: { id: 'led_bank' } }],
		});
	});
});
