import type { TdsChallan, TdsChallanWrite, TdsDeduction } from '@saha-textile/contracts';
import {
	LAW_YEARS,
	TDS_DUE_DATES,
	TDS_DUE_RULE_SET,
	TDS_SECTIONS_V3,
	challanCinKey,
	entriesInForce,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { TdsService } from '../src/ledger/tds.service';

/**
 * A TDS challan, exactly once and never for more than is owed (24 Dec 2026):
 *  - the same challan sent again (a second click, a retry) answers with the one recorded and posts nothing;
 *  - two sent at the same moment end with one: the second's insert is refused by the once-only key, its entry leaves
 *    with its transaction, and it answers with the one that stands;
 *  - the same month, section and CIN with another amount is refused, never recorded over;
 *  - the amount is never more than the month and section still owe, to the paisa, salary TDS included.
 * The key itself on a real database: `adapters-db-mongo/test/tds-challan-once.persistence.test.ts`.
 */

const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
const owner = { userId: 'adm_owner', permissions: ['accounts.edit'] } as never;
const NOW = new Date('2026-12-08T06:00:00.000Z');

const deduction = (id: string, amountINR: number, over: Partial<TdsDeduction> = {}): TdsDeduction => ({
	id,
	date: '2026-11-05',
	supplierId: 'sup_1',
	partyName: 'A contractor',
	partyPan: 'ABCPK1234F',
	key: 'contractor_other_payment',
	code: '393',
	name: 'Contractor, other than an individual or HUF',
	baseINR: 100_000,
	ratePercent: 2,
	amountINR,
	noPan: false,
	source: { type: 'expenseBillPayment', id: `pay_${id}`, number: 'PV/26-27/000001' },
	challanId: null,
	reversed: false,
	createdAt: '2026-11-05T06:00:00.000Z',
	createdBy: 'adm_owner',
	...over,
});

const write = (over: Partial<TdsChallanWrite> = {}): TdsChallanWrite => ({
	month: '2026-11',
	code: '393',
	amountINR: 1_995.75,
	paidOn: '2026-12-07',
	cin: '0510308-07122026-00042',
	paidFromLedgerId: 'led_hdfc',
	...over,
});

function build(options: { deductions?: TdsDeduction[]; salaryTdsPaise?: number } = {}) {
	/** What the database holds: challans kept, and entries posted by transactions that committed. */
	const kept: TdsChallan[] = [];
	const posted: { key: string }[] = [];
	const store = {
		deductions: vi.fn(async () => options.deductions ?? [deduction('tds_1', 1_695.5), deduction('tds_2', 300.25)]),
		challans: vi.fn(async () => [...kept]),
		// The once-only key, as the database keeps it: one standing challan per month, section and CIN as compared.
		insertChallan: vi.fn(async (challan: TdsChallan) => {
			const taken = kept.some(
				(c) => !c.undone && c.month === challan.month && c.code === challan.code && c.cinKey === challan.cinKey,
			);
			if (taken) throw new Error('tds_challan_already_recorded');
			kept.push(challan);
		}),
		tieChallan: vi.fn(async () => undefined),
		claimMonth: vi.fn(
			async (month: string, code: string): Promise<{ deductions: TdsDeduction[]; challans: TdsChallan[] }> => ({
				deductions: (await store.deductions()).filter((d) => d.date.startsWith(month) && d.code === code),
				challans: kept.filter((c) => c.month === month && c.code === code),
			}),
		),
	};
	const sections = TDS_SECTIONS_V3.entries;
	const templates = {
		ruleSetEntries: async (set: string) =>
			set === TDS_DUE_RULE_SET ? TDS_DUE_DATES.entries : set === 'RS-YEARS' ? LAW_YEARS.entries : sections,
		tdsSectionsOn: async (day: string) =>
			entriesInForce(sections, day, { kind: 'private_limited', deductor: 'company' })
				.filter((entry) => (entry.tds?.effect ?? 'deduct') === 'deduct')
				.map((entry) => ({ entry, duty: { liable: true, basis: 'always' }, ref: null })),
		kind: async () => 'private_limited',
		installedRuleSet: async () => null,
	};
	const ledger = {
		chart: async () => ({
			groups: [{ id: 'g_bank', parentId: null, systemKey: 'bank_accounts' }],
			ledgers: [{ id: 'led_hdfc', groupId: 'g_bank', active: true }],
		}),
		post: vi.fn(async (request: { idempotencyKey: string }, context: { staged: { key: string }[] }) => {
			context.staged.push({ key: request.idempotencyKey });
			return { id: `jv_${request.idempotencyKey}` };
		}),
		ensureRoleLedger: vi.fn(async (role: string) => `led_role_${role}`),
	};
	// A transaction as the database runs it: what was posted inside stands only when the work ends without an error.
	const tx = {
		withTransaction: async <T>(work: (context: { staged: { key: string }[] }) => Promise<T>) => {
			const context = { staged: [] as { key: string }[] };
			const done = await work(context);
			posted.push(...context.staged);
			return done;
		},
	};
	const runs = options.salaryTdsPaise
		? [{ month: '2026-11', status: 'posted', rows: [{ tdsPaise: options.salaryTdsPaise }] }]
		: [];
	const service = new TdsService(
		store as never,
		{ findById: async () => null } as never,
		{ forSupplier: async () => [] } as never,
		templates as never,
		ledger as never,
		tx as never,
		{
			list: async () => [
				{ id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
			],
		} as never,
		{ append: vi.fn(async () => undefined) } as never,
		{ list: async () => runs } as never,
		{ getProfile: async () => ({ pan: 'DBYPS6736R', tan: 'CALK12345E' }) } as never,
	);
	return { service, store, ledger, kept, posted };
}

describe('a TDS challan is recorded once (double run)', () => {
	it('answers a second click with the challan recorded and posts nothing more', async () => {
		const { service, kept, posted, ledger } = build();
		const first = await service.challan(write(), owner, NOW);
		// The same challan typed with other spacing is the same challan.
		const again = await service.challan(write({ cin: '0510308 07122026 00042' }), owner, NOW);
		expect(again).toEqual(first);
		expect(first.cinKey).toBe(challanCinKey('0510308-07122026-00042'));
		expect(kept).toHaveLength(1);
		expect(posted).toEqual([{ key: `tdsChallan:${first.id}` }]);
		expect(ledger.post).toHaveBeenCalledTimes(1);
	});

	it('ends two sent at the same moment with one challan and one entry: the second answers with the first', async () => {
		const { service, store, kept, posted } = build();
		// Both read "no challan stands" before either has recorded: only the once-only key can tell them apart.
		store.challans.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
		store.challans.mockResolvedValueOnce([]);
		const [a, b] = await Promise.all([service.challan(write(), owner, NOW), service.challan(write(), owner, NOW)]);
		expect(kept).toHaveLength(1);
		expect(a).toEqual(b);
		expect(a.id).toBe((kept[0] as TdsChallan).id);
		// The loser's entry left with its transaction: one payment entry stands, the winner's.
		expect(posted).toEqual([{ key: `tdsChallan:${a.id}` }]);
	});

	it('refuses the same month, section and CIN with another amount, day or bank: that one is undone first', async () => {
		const { service, kept, posted } = build();
		await service.challan(write({ amountINR: 1_000 }), owner, NOW);
		for (const other of [write({ amountINR: 995.75 }), write({ amountINR: 1_000, paidOn: '2026-12-06' })])
			expect(await service.challan(other, owner, NOW).catch((e: unknown) => code(e))).toBe(
				'tds_challan_already_recorded',
			);
		expect(kept).toHaveLength(1);
		expect(posted).toHaveLength(1);
		// Another CIN, or the same CIN for another section, is another challan.
		await service.challan(write({ amountINR: 995.75, cin: '0510308-07122026-00043' }), owner, NOW);
		expect(kept).toHaveLength(2);
	});

	it('takes the same challan again once the first was undone', async () => {
		const { service, kept } = build();
		const first = await service.challan(write(), owner, NOW);
		(kept[0] as TdsChallan).undone = {
			on: '2026-12-08',
			reason: 'recorded wrongly',
			at: NOW.toISOString(),
			by: 'adm_owner',
			voucherId: null,
		};
		const second = await service.challan(write(), owner, NOW);
		expect(second.id).not.toBe(first.id);
		expect(kept.filter((c) => !c.undone)).toHaveLength(1);
	});
});

describe('a challan is never for more than the month and section still owe (money arithmetic)', () => {
	const refusal = (error: unknown) => {
		const body = (error as { response?: { message?: string; issues?: { params?: unknown }[] } }).response;
		return [body?.message, body?.issues?.[0]?.params];
	};

	it('takes what is owed to the paisa and refuses one paisa more, saying what is owed', async () => {
		// Owed: ₹1,695.50 + ₹300.25 = ₹1,995.75.
		const rows: [number, 'taken' | number][] = [
			[1_995.75, 'taken'],
			[1_000, 'taken'],
			[0.01, 'taken'],
			[1_995.76, 1_995.75],
			[2_000, 1_995.75],
		];
		for (const [amountINR, expected] of rows) {
			const { service, kept } = build();
			const result = await service.challan(write({ amountINR }), owner, NOW).catch(refusal);
			if (expected === 'taken') expect(kept.map((c) => c.amountINR)).toEqual([amountINR]);
			else expect(result).toEqual(['tds_challan_over_due', { owedINR: expected }]);
		}
	});

	it('counts the challans that stand, and leaves out a reversed deduction', async () => {
		const { service, kept } = build({
			deductions: [
				deduction('tds_1', 1_695.5),
				deduction('tds_2', 300.25),
				deduction('tds_3', 999, { reversed: true }),
			],
		});
		await service.challan(write({ amountINR: 1_000 }), owner, NOW);
		// ₹995.75 is left: a second challan (another CIN) for more is refused, for exactly that is taken.
		const second = write({ cin: '0510308-07122026-00043' });
		expect(await service.challan({ ...second, amountINR: 995.76 }, owner, NOW).catch(refusal)).toEqual([
			'tds_challan_over_due',
			{ owedINR: 995.75 },
		]);
		await service.challan({ ...second, amountINR: 995.75 }, owner, NOW);
		expect(kept.map((c) => c.amountINR)).toEqual([1_000, 995.75]);
		// Nothing is owed any more.
		expect(
			await service.challan(write({ amountINR: 1, cin: '0510308-07122026-00044' }), owner, NOW).catch(refusal),
		).toEqual(['tds_challan_over_due', { owedINR: 0 }]);
	});

	it('counts the month’s salary TDS under the section the rule set names for the month', async () => {
		// November 2026's salary TDS goes under the 2025 Act's section, read from RS-TDS (never named in code).
		const { service, kept } = build({ deductions: [], salaryTdsPaise: 7_345_00 });
		const salary = write({ code: '392', amountINR: 7_345 });
		expect(await service.challan({ ...salary, amountINR: 7_345.01 }, owner, NOW).catch(refusal)).toEqual([
			'tds_challan_over_due',
			{ owedINR: 7_345 },
		]);
		await service.challan(salary, owner, NOW);
		expect(kept).toHaveLength(1);
		expect(await service.salaryTdsPaid('2026-11')).toBe(true);
		expect(await service.salaryTdsPaid('2026-10')).toBe(false);
	});
});
