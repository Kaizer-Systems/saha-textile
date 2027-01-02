import {
	CASH_NOT_DEDUCTIBLE,
	type CashBox,
	type CashMoveRequest,
	type CashSettingsWrite,
	type CashSheet,
	type JournalVoucher,
	type PayrollAdvance,
	type TaxRuleEntry,
} from '@saha-textile/contracts';
import { CASH_EXCEPTIONS, GST_LAW, LAW_YEARS, entriesInForce, starterTemplates } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cashGroup, groupPlays, isBank, personName, stateOf } from '../src/cash/cash-books';
import { CashMovesService } from '../src/cash/cash-moves.service';
import { CashPayments, overLimitFacts } from '../src/cash/cash-payments';
import { CashReceiptLimit } from '../src/cash/cash-receipt-limit';
import { CASH_SWEEP_MS, CashService } from '../src/cash/cash.service';
import type { JobDefinition } from '../src/infra/cluster/scheduled-jobs';
import { ClaimsService } from '../src/cash/claims.service';
import { PettyService } from '../src/cash/petty.service';
import { StaffOwed } from '../src/cash/staff-owed';
import { AT, MemoryCash, MemoryLedger, cashChart } from './cash-memory';
import { dateRulesOver, refusedDay } from './date-rules-memory';
import { HEAD, countedBooks, memoryStores, payrollDesk, person, sheetOf, step } from './payroll-desk';

/** Cash (accounts brief O1–O14) through its services, with the books and storage in memory. */

const DAY = new Date('2026-11-23T05:00:00.000Z');
const NEXT = new Date('2026-11-24T05:00:00.000Z');
const LATER = new Date('2026-12-30T05:00:00.000Z');

const cashier = {
	userId: 'adm_priya',
	sessionId: 's',
	audience: 'admin',
	role: null,
	permissions: ['cash.index', 'cash.count'],
} as never;
const other = {
	userId: 'adm_rahul',
	sessionId: 's',
	audience: 'admin',
	role: null,
	permissions: ['cash.count'],
} as never;
const manager = {
	userId: 'adm_meera',
	sessionId: 's',
	audience: 'admin',
	role: null,
	permissions: ['cash.index', 'cash.count', 'cash.manage'],
} as never;
const owner = { userId: 'adm_owner', sessionId: 's', audience: 'admin', role: null, permissions: [] } as never;
const far = { userId: 'adm_far', sessionId: 's', audience: 'admin', role: null, permissions: ['cash.count'] } as never;

const PEOPLE: Record<string, { id: string; displayName?: string; email?: string }> = {
	adm_priya: { id: 'adm_priya', displayName: 'Priya Sen' },
	adm_rahul: { id: 'adm_rahul', displayName: 'Rahul Das' },
	adm_meera: { id: 'adm_meera', displayName: 'Meera Sharma' },
	adm_owner: { id: 'adm_owner', email: 'owner@saha-textile.test' },
	adm_far: { id: 'adm_far', displayName: 'Far Away' },
};
const PLACES = [
	{ id: 'loc_gar', name: 'Gariahat store', active: true, gstRegistrationId: 'reg_wb' },
	{ id: 'loc_bar', name: 'Barasat warehouse', active: true, gstRegistrationId: null, stateCode: '19' },
	{ id: 'loc_old', name: 'Old shop', active: false, gstRegistrationId: null },
];

/** Notes only: ₹500 × n, ₹100 × m. */
const notes = (five: number, hundred = 0) => ({
	rows: [
		{ valuePaise: 50_000, kind: 'note' as const, count: five },
		{ valuePaise: 10_000, kind: 'note' as const, count: hundred },
	],
});

/** Brief 26 B6: HDFC and the overdraft are used at Gariahat; the SBI account is switched off; Barasat has none. */
const BANKS = [
	{ id: 'bank_hdfc', ledgerId: 'led_hdfc', shortName: 'HDFC', active: true, locationIds: ['loc_gar'] },
	{ id: 'bank_od', ledgerId: 'led_od', shortName: 'HDFC overdraft', active: true, locationIds: ['loc_gar'] },
	{ id: 'bank_sbi', ledgerId: 'led_sbi', shortName: 'SBI', active: false, locationIds: ['loc_gar', 'loc_bar'] },
];

/** Brief 26 B5: deposits and moves waiting for a second person, in memory. */
class MemoryMoves {
	items = new Map<string, CashMoveRequest>();
	async insert(r: CashMoveRequest) {
		this.items.set(r.id, r);
	}
	async get(id: string) {
		return this.items.get(id) ?? null;
	}
	async save(r: CashMoveRequest, expected: number) {
		if (this.items.get(r.id)?.version !== expected) throw new Error('cash_move_changed');
		const next = { ...r, version: expected + 1 };
		this.items.set(r.id, next);
		return next;
	}
	async list(query: { statuses: readonly string[]; boxIds?: readonly string[] | null }) {
		return [...this.items.values()].filter(
			(r) =>
				query.statuses.includes(r.status) &&
				(!query.boxIds || query.boxIds.includes(r.boxId) || query.boxIds.includes(r.toId)),
		);
	}
}

function setup(
	options: {
		limit?: number | null;
		banks?: boolean;
		moves?: boolean;
		law?: readonly TaxRuleEntry[];
		reverseCharge?: readonly TaxRuleEntry[];
		staff?: ReturnType<typeof memoryStores>;
		dates?: ReturnType<typeof dateRulesOver>;
		/** How often the database runs a step: again after somebody else saved what it writes, and nothing of a first try stays. */
		runs?: number;
	} = {},
) {
	const repo = new MemoryCash();
	const moveStore = new MemoryMoves();
	const ledger = new MemoryLedger();
	repo.posted = () => ledger.vouchers;
	const logged: unknown[][] = [];
	const log = { append: async (...args: unknown[]) => void logged.push(args) };
	const admins = {
		findById: async (id: string) => {
			if (id === 'adm_broken') throw new Error('down');
			return PEOPLE[id] ?? null;
		},
		list: async () => ({ items: [...Object.values(PEOPLE), { id: 'adm_blank' }], meta: { total: 6 } }),
	};
	const places = { list: async () => PLACES };
	const locations = {
		scope: async (principal?: { userId: string }) =>
			principal?.userId === 'adm_far' ? { all: false, ids: ['loc_bar'] } : { all: true, ids: [] },
	};
	const tx = {
		withTransaction: async <T>(work: (context: never) => Promise<T>) => {
			for (let run = 1; run < (options.runs ?? 1); run += 1) {
				const [boxes, ledgers, settings] = [new Map(repo.boxMap), [...ledger.chartNow.ledgers], repo.stored];
				await work({} as never);
				[repo.boxMap, ledger.chartNow.ledgers, repo.stored] = [boxes, ledgers, settings];
			}
			return work({} as never);
		},
	};
	const books = {
		balanceBefore: async (id: string) => ledger.balance(id),
		ledgersIn: (groupIds: readonly string[]) => ledger.ledgersIn(groupIds),
		ledgerInUse: async (id: string) => ledger.balance(id) !== 0,
		ledgersOf: async (ids: readonly string[]) => ledger.chartNow.ledgers.filter(({ id }) => ids.includes(id)),
	};
	// On the payroll: Rahul, already repaying ₹300 a month of ₹1,000; Priya, owing nothing; Meera, who has left.
	const staff =
		options.staff ??
		memoryStores(
			[
				person('emp_rahul', { userId: 'adm_rahul', advanceDueINR: 1_000, advancePerMonthINR: 300 }),
				person('emp_priya', { userId: 'adm_priya' }),
				person('emp_meera', { userId: 'adm_meera', leftOn: '2026-11-20' }),
			],
			[],
		);
	const advances: PayrollAdvance[] = [];
	const staffOwed = new StaffOwed(staff.employees, { insert: async (advance) => void advances.push(advance) });
	const cash = new CashService(
		repo,
		tx as never,
		admins as never,
		places as never,
		books,
		ledger as never,
		locations as never,
		log as never,
		options.banks === false ? undefined : { list: async () => BANKS as never },
		options.moves === false ? undefined : (moveStore as never),
		null,
		new CashReceiptLimit(repo, { limitOn: async () => 200_000 }),
		staffOwed,
	);
	cash.onModuleInit();
	const moves = new CashMovesService(
		moveStore as never,
		repo as never,
		places as never,
		tx as never,
		cash,
		ledger as never,
		log as never,
	);
	let n = 0;
	const numbers = {
		issue: async (type: string) => `${type === 'pettyExpense' ? 'PC' : 'EC'}/26-27/${String(++n).padStart(6, '0')}`,
	};
	const templates = {
		limitOn: async () => (options.limit === undefined ? 10_000 : options.limit),
		// RS-GST and RS-YEARS: a bill's GST rate must be one in force on its date (owner lock).
		ruleSetEntries: async () => options.law ?? [...GST_LAW.entries, ...LAW_YEARS.entries],
		rulesOn: async (setCode: string, day: string) =>
			entriesInForce(setCode === 'RS-RCM' ? (options.reverseCharge ?? []) : CASH_EXCEPTIONS.entries, day).map(
				(entry) => ({ entry, ref: { setCode, version: 1 } }),
			),
	};
	const payments = new CashPayments(
		repo,
		{ findById: async () => null } as never,
		templates as never,
		ledger as never,
		cash,
	);
	const company = {
		getRegistration: async (id: string) =>
			id === 'reg_wb'
				? { gstin: '19ABCDE1234F1Z5', terms: [{ from: '2026-04-01', kind: 'regular', scheme: 'monthly' }] }
				: null,
	};
	const media = {
		findManyByIds: async (ids: string[]) =>
			ids.includes('med_bill') ? [{ id: 'med_bill', slug: 'auto-receipt' }] : [],
	};
	/** The register of supplier papers, holding a photo by its id; its own rules are tested with it. */
	const register = {
		photoKeys: async (id: string | null) => (id && id !== 'med_gone' ? [`photo:${id}`] : []),
		paperKeys: async () => [],
		refuseIfSeen: async () => undefined,
		hold: async () => undefined,
		release: async () => undefined,
		rethrow: () => (error: unknown) => {
			throw error;
		},
	};
	const petty = new PettyService(
		repo,
		tx as never,
		places as never,
		company as never,
		cash,
		ledger as never,
		templates as never,
		numbers as never,
		log as never,
		register as never,
		payments,
	);
	const claims = new ClaimsService(
		repo,
		tx as never,
		places as never,
		media as never,
		cash,
		ledger as never,
		numbers as never,
		log as never,
		register as never,
		staffOwed,
		payments,
		options.dates,
	);
	return { repo, ledger, logged, cash, petty, claims, moves, moveStore, staff, advances, payments };
}

const rules = { billPhotoOverPaise: 50_000, suspenseDays: 30, autoAcceptUpToPaise: 0 };
const DENOMS = [
	{ valuePaise: 50_000, kind: 'note' as const, on: true },
	{ valuePaise: 10_000, kind: 'note' as const, on: true },
	{ valuePaise: 200_000, kind: 'note' as const, on: false },
];
const boxWrite = (patch: Partial<CashSettingsWrite['boxes'][number]> = {}) => ({
	name: 'Counter till',
	locationId: 'loc_gar',
	kind: 'day_sheet' as const,
	floatPaise: 200_000,
	countedBy: 'cashier' as const,
	reviewedBy: 'location_manager' as const,
	active: true,
	...patch,
});

/** Settings saved with a till and a petty box at Gariahat, and a till at Barasat reviewed by the owner. */
async function withBoxes(s: ReturnType<typeof setup>, autoAcceptUpToPaise = 0) {
	await s.cash.saveSettings(
		{
			boxes: [
				boxWrite(),
				boxWrite({
					name: 'Petty cash',
					kind: 'fixed_float',
					floatPaise: 500_000,
					countedBy: 'location_manager',
				}),
				boxWrite({ name: 'Barasat till', locationId: 'loc_bar', reviewedBy: 'owner' }),
			],
			denominations: DENOMS,
			rules: { ...rules, autoAcceptUpToPaise },
			expectedUpdatedAt: null,
		},
		'adm_owner',
		DAY,
	);
	const boxes = await s.repo.boxes();
	const named = (name: string) => boxes.find((b) => b.name === name) as CashBox;
	return { till: named('Counter till'), petty: named('Petty cash'), barasat: named('Barasat till') };
}

/** Money into a box as the books would post it (a counter sale stands in). */
const sale = (s: ReturnType<typeof setup>, box: CashBox, paise: number, sourceType = 'counterSale') =>
	s.ledger.post(
		{
			kind: 'receipt',
			date: '2026-11-23',
			narration: 'Counter sale',
			lines: [
				{ ledger: { id: box.ledgerId }, locationId: box.locationId, debitPaise: paise },
				{ ledger: { id: 'led_debtors' }, locationId: box.locationId, creditPaise: paise },
			],
			source: { type: sourceType, id: `s_${paise}`, number: 'TI/26-27/000151' },
			idempotencyKey: `sale:${paise}`,
		},
		{} as never,
		'adm_priya',
	);

describe('Settings › Cash boxes (O1)', () => {
	it('starts from the default notes and rules, and gives each new box its own ledger under Cash in hand', async () => {
		const s = setup();
		expect((await s.cash.settingsView()).settings.rules.suspenseDays).toBe(30);
		const { till, petty } = await withBoxes(s);
		expect(till.ledgerId).not.toBe(petty.ledgerId);
		expect(s.ledger.chartNow.ledgers.find((l) => l.id === till.ledgerId)?.groupId).toBe('g_cash');
		expect((await s.cash.settingsView()).settings.denominations).toHaveLength(3);
		expect(s.logged.at(-1)?.[1]).toBe('cash.settings.save');
	});

	it('renames a box’s ledger with the box, leaves it when nothing changed, and refuses what can’t be saved', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const expectedUpdatedAt = DAY.toISOString();
		const save = (boxes: CashSettingsWrite['boxes'], denominations = DENOMS) =>
			s.cash.saveSettings({ boxes, denominations, rules, expectedUpdatedAt }, 'adm_owner', DAY);
		await save([{ ...boxWrite({ name: 'Front till' }), id: till.id }]);
		expect(s.ledger.saved).toEqual([[till.ledgerId, 'Front till · Gariahat store', true]]);
		await save([{ ...boxWrite({ name: 'Front till' }), id: till.id }]);
		expect(s.ledger.saved).toHaveLength(1);
		await save([{ ...boxWrite({ name: 'Front till', active: false }), id: till.id }]);
		expect(s.ledger.saved).toHaveLength(2);
		// A box whose ledger is gone from the chart still saves.
		s.ledger.chartNow.ledgers = s.ledger.chartNow.ledgers.filter((l) => l.id !== till.ledgerId);
		await save([{ ...boxWrite({ name: 'Till again' }), id: till.id }]);
		await expect(save([], [{ ...DENOMS[0]!, on: false }])).rejects.toMatchObject({
			response: { message: 'cash_no_denomination_on' },
		});
		await expect(save([boxWrite({ locationId: 'loc_nowhere' })])).rejects.toMatchObject({
			response: { message: 'location_unknown' },
		});
		await expect(save([{ ...boxWrite(), id: 'box_gone' }])).rejects.toMatchObject({
			response: { message: 'cash_box_not_found' },
		});
		await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		await expect(save([{ ...boxWrite({ locationId: 'loc_bar' }), id: till.id }])).rejects.toMatchObject({
			response: { message: 'cash_box_has_open_sheet' },
		});
		// Refused, so its ledger keeps its name.
		expect(s.ledger.saved).toHaveLength(2);
		s.ledger.chartNow.groups = s.ledger.chartNow.groups.filter((g) => g.id !== 'g_cash');
		await expect(save([boxWrite({ name: 'New till' })])).rejects.toMatchObject({
			response: { message: 'voucher_problem:role_not_mapped:cash_in_hand' },
		});
	});

	it('makes a new box’s ledger once, or uses one of its name that a refused Save left empty', async () => {
		const s = setup({ runs: 2 });
		const ledgers = () => s.ledger.chartNow.ledgers.filter(({ name }) => name.startsWith('Counter till'));
		const name = 'Counter till · Gariahat store';
		const left = await s.ledger.addLedgerIn({}, { name, group: { id: 'g_cash' } });
		// Two new boxes of one name: the first takes the ledger left there, the second gets its own.
		await s.cash.saveSettings(
			{ boxes: [boxWrite(), boxWrite()], denominations: DENOMS, rules, expectedUpdatedAt: null },
			null,
			DAY,
		);
		expect(ledgers()).toHaveLength(2);
		const own = (await s.repo.boxes()).map(({ ledgerId }) => ledgerId);
		expect([own[0], new Set(own).size]).toEqual([left.id, 2]);
	});

	it('moves a box with no open sheet to another location', async () => {
		const s = setup();
		const { petty } = await withBoxes(s);
		await s.cash.saveSettings(
			{
				boxes: [
					{ ...boxWrite({ name: 'Petty cash', kind: 'fixed_float', locationId: 'loc_bar' }), id: petty.id },
				],
				denominations: DENOMS,
				rules,
				expectedUpdatedAt: DAY.toISOString(),
			},
			null,
			DAY,
		);
		expect((await s.repo.box(petty.id))?.locationId).toBe('loc_bar');
	});

	it('refuses a page read before somebody else’s Save, with no box and no ledger made', async () => {
		const s = setup();
		await withBoxes(s);
		const ledgers = s.ledger.chartNow.ledgers.length;
		const write = { boxes: [boxWrite({ name: 'Weekend till' })], denominations: DENOMS, rules };
		for (const expectedUpdatedAt of [null, '2026-01-01T00:00:00.000Z'])
			await expect(s.cash.saveSettings({ ...write, expectedUpdatedAt }, null, DAY)).rejects.toMatchObject({
				response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] },
			});
		expect([(await s.repo.boxes()).length, s.ledger.chartNow.ledgers.length]).toEqual([3, ledgers]);
	});
});

describe('today’s sheet: open, lines, close (O2–O7, O14)', () => {
	it('says when a person has no box, or asks for one they can’t reach', async () => {
		const s = setup();
		await expect(s.cash.today(null, cashier, DAY)).rejects.toMatchObject({
			response: { message: 'cash_box_none_here' },
		});
		const { till } = await withBoxes(s);
		await expect(s.cash.today(till.id, far, DAY)).rejects.toMatchObject({
			response: { message: 'location_out_of_scope' },
		});
		await expect(s.cash.today('box_gone', cashier, DAY)).rejects.toMatchObject({
			response: { message: 'cash_box_not_found' },
		});
		// Someone with only a fixed float gets that box.
		const pettyOnly = setup();
		await pettyOnly.cash.saveSettings(
			{
				boxes: [boxWrite({ name: 'Petty cash', kind: 'fixed_float' })],
				denominations: DENOMS,
				rules,
				expectedUpdatedAt: null,
			},
			null,
			DAY,
		);
		expect((await pettyOnly.cash.today(null, cashier, DAY)).box.name).toBe('Petty cash');
	});

	it('opens by counting the float, writes the books’ lines on the sheet, and hides amounts from the cashier', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const before = await s.cash.today(till.id, cashier, DAY);
		expect(before).toMatchObject({
			box: { id: till.id },
			sheet: null,
			stillOpen: null,
			unsettled: [],
			today: '2026-11-23',
		});
		expect(before.denominations.map((d) => d.valuePaise)).toEqual([50_000, 10_000]);
		const opened = await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		expect(opened.sheet.opening.totalPaise).toBe(200_000);
		expect(opened.sheet.openingExpectedPaise).toBe(0);
		await sale(s, till, 468_000);
		const seen = await s.cash.view(opened.sheet.id, cashier);
		expect(seen.amounts).toBe(false);
		expect(seen.expectedPaise).toBeNull();
		expect(seen.rows.map((r) => [r.kind, r.by, r.inPaise])).toEqual([
			['opening', 'Priya Sen', null],
			['counter_sale', 'Priya Sen', null],
		]);
		const managed = await s.cash.view(opened.sheet.id, manager);
		expect(managed.expectedPaise).toBe(468_000);
		expect(managed.rows.at(-1)?.expectedPaise).toBe(468_000);
		expect(managed.locationName).toBe('Gariahat store');
		expect((await s.cash.today(till.id, cashier, DAY)).sheet?.sheet.id).toBe(opened.sheet.id);
	});

	it('refuses a switched-off box, a second sheet, an unknown note, and a sheet of another location', async () => {
		const s = setup();
		const { till, barasat } = await withBoxes(s);
		await s.repo.saveBox({ ...till, active: false });
		await expect(
			s.cash.open({ boxId: till.id, count: notes(1), carryDifference: false }, cashier, DAY),
		).rejects.toMatchObject({
			response: { message: 'cash_box_switched_off' },
		});
		await s.repo.saveBox(till);
		await expect(
			s.cash.open(
				{
					boxId: till.id,
					count: { rows: [{ valuePaise: 200_000, kind: 'note', count: 1 }] },
					carryDifference: false,
				},
				cashier,
				DAY,
			),
		).rejects.toMatchObject({ response: { message: 'count_unknown_denomination' } });
		await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await expect(
			s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY),
		).rejects.toMatchObject({
			response: { message: 'cash_sheet_exists' },
		});
		await expect(
			s.cash.open({ boxId: barasat.id, count: notes(0), carryDifference: false }, cashier, DAY),
		).resolves.toBeTruthy();
		const today = (await s.repo.openSheet(till.id)) as CashSheet;
		await s.cash.count(today.id, notes(0), cashier, DAY);
		await expect(
			s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY),
		).rejects.toMatchObject({ response: { message: 'cash_sheet_exists' } });
		await expect(s.cash.view('sh_gone', cashier)).rejects.toMatchObject({
			response: { message: 'cash_sheet_not_found' },
		});
	});

	it('closes a count that matches, asks once more, then takes a difference for a manager', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(s, till, 300_000);
		const id = opened.sheet.id;
		await expect(s.cash.submitDifference(id, cashier, DAY)).rejects.toMatchObject({
			response: { message: 'cash_count_twice_first' },
		});
		expect(await s.cash.count(id, notes(5), cashier, DAY)).toEqual({ result: 'count_again', attempt: 1 });
		expect(await s.cash.count(id, notes(5), cashier, DAY)).toEqual({ result: 'still_off', attempt: 2 });
		// Sent again, each count is answered as the first time.
		for (const [count, result] of [
			['1', 'count_again'],
			['2', 'still_off'],
		] as const)
			expect(await s.cash.countAnswer(id, count, cashier)).toEqual({ result, attempt: Number(count) });
		await expect(s.cash.count(id, notes(5), other, DAY)).rejects.toMatchObject({
			response: { message: 'cash_close_another' },
		});
		await expect(s.cash.submitDifference(id, other, DAY)).rejects.toMatchObject({
			response: { message: 'cash_close_another' },
		});
		const closed = await s.cash.submitDifference(id, cashier, NEXT);
		expect(closed.sheet).toMatchObject({
			status: 'difference',
			differencePaise: -50_000,
			closedLate: true,
			expectedAtClosePaise: 300_000,
		});
		// Closed: the cashier now sees the amounts.
		expect((await s.cash.view(id, cashier)).amounts).toBe(true);
		await expect(s.cash.count(id, notes(6), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'cash_sheet_not_open' },
		});
		await expect(s.cash.submitDifference(id, cashier, DAY)).rejects.toMatchObject({
			response: { message: 'cash_sheet_not_open' },
		});
		const second = setup();
		const boxes = await withBoxes(second);
		const sheet = await second.cash.open(
			{ boxId: boxes.till.id, count: notes(2), carryDifference: false },
			cashier,
			DAY,
		);
		await sale(second, boxes.till, 100_000);
		expect(await second.cash.count(sheet.sheet.id, notes(2), manager, DAY)).toEqual({
			result: 'closed',
			attempt: 1,
		});
		expect((await second.repo.sheet(sheet.sheet.id))?.status).toBe('closed');
		expect(await second.cash.countAnswer(sheet.sheet.id, '1', manager)).toEqual({ result: 'closed', attempt: 1 });
	});

	it('refuses a difference once the expected has come round to the count', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		await s.cash.count(opened.sheet.id, notes(1), cashier, DAY);
		await s.cash.count(opened.sheet.id, notes(1), cashier, DAY);
		await s.ledger.post(
			{
				kind: 'journal',
				date: '2026-11-23',
				narration: 'Taken out',
				lines: [
					{ ledger: { id: 'led_debtors' }, locationId: till.locationId, debitPaise: 50_000 },
					{ ledger: { id: till.ledgerId }, locationId: till.locationId, creditPaise: 50_000 },
				],
				source: { type: 'journal', id: 'j1', number: null },
				idempotencyKey: 'j1',
			},
			{} as never,
		);
		await expect(s.cash.submitDifference(opened.sheet.id, cashier, DAY)).rejects.toMatchObject({
			response: { message: 'cash_count_matches' },
		});
	});

	it('writes off a difference within the auto-accept limit by itself, either way', async () => {
		const s = setup();
		const { till } = await withBoxes(s, 1_000);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_500);
		expect((await s.cash.count(opened.sheet.id, notes(2), cashier, DAY)).result).toBe('closed');
		const sheet = (await s.repo.sheet(opened.sheet.id)) as CashSheet;
		expect(sheet).toMatchObject({ status: 'settled', differencePaise: -500, settlement: { how: 'auto_accepted' } });
		expect(s.ledger.balance(till.ledgerId)).toBe(100_000);
		expect(s.ledger.balance('led_short')).toBe(500);
		const over = setup();
		const b = await withBoxes(over, 1_000);
		const o = await over.cash.open({ boxId: b.till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(over, b.till, 99_500);
		await over.cash.count(o.sheet.id, notes(2), cashier, DAY);
		expect(over.ledger.balance('led_short')).toBe(-500);
	});

	it('won’t open while yesterday is open (O14) or a difference waits (O9) unless it is carried', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const first = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		expect((await s.cash.today(till.id, cashier, NEXT)).stillOpen).toEqual({
			sheetId: first.sheet.id,
			date: '2026-11-23',
		});
		await expect(
			s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, NEXT),
		).rejects.toMatchObject({
			response: { message: 'cash_sheet_still_open' },
		});
		await sale(s, till, 300_000);
		await s.cash.count(first.sheet.id, notes(5), cashier, NEXT);
		await s.cash.count(first.sheet.id, notes(5), cashier, NEXT);
		await s.cash.submitDifference(first.sheet.id, cashier, NEXT);
		expect((await s.cash.today(till.id, cashier, NEXT)).unsettled).toEqual([
			{ sheetId: first.sheet.id, date: '2026-11-23', differencePaise: -50_000 },
		]);
		await expect(
			s.cash.open({ boxId: till.id, count: notes(5), carryDifference: false }, cashier, NEXT),
		).rejects.toMatchObject({
			response: { message: 'cash_difference_unsettled' },
		});
		const carried = await s.cash.open({ boxId: till.id, count: notes(5), carryDifference: true }, cashier, NEXT);
		expect(carried.sheet.carried).toHaveLength(1);
		expect(carried.sheet.openingExpectedPaise).toBe(250_000);
		const rows = (await s.cash.view(carried.sheet.id, manager)).rows;
		expect(rows.map((r) => [r.kind, r.expectedPaise])).toEqual([
			['opening', 300_000],
			['carried', -50_000],
		]);
	});
});

describe('moving cash on the sheet', () => {
	it('takes cash from the bank at once, and leaves a deposit or a move waiting for a second person (brief 26 B5)', async () => {
		const s = setup();
		const { till, petty } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(s, till, 500_000);
		const deposit = await s.cash.move(
			opened.sheet.id,
			{ kind: 'bank_deposit', amountPaise: 300_000, toId: 'led_hdfc', slip: '4471', note: '' },
			cashier,
			DAY,
		);
		await s.cash.move(
			opened.sheet.id,
			{ kind: 'bank_withdrawal', amountPaise: 40_000, toId: 'led_od', slip: '12', note: '' },
			cashier,
			DAY,
		);
		await s.cash.move(
			opened.sheet.id,
			{ kind: 'bank_withdrawal', amountPaise: 10_000, toId: 'led_od', slip: '', note: 'change' },
			cashier,
			DAY,
		);
		expect(s.ledger.vouchers.at(-2)?.narration).toBe('Cash from the bank · slip 12');
		const moved = await s.cash.move(
			opened.sheet.id,
			{ kind: 'box_move', amountPaise: 20_000, toId: petty.id, slip: '', note: '' },
			cashier,
			DAY,
		);
		// Only the withdrawal posted; the deposit and the move wait.
		expect(s.ledger.balance(till.ledgerId)).toBe(550_000);
		expect(s.ledger.balance('led_hdfc')).toBe(0);
		expect(s.ledger.vouchers.at(-1)?.narration).toBe('Cash from the bank · change');
		expect(deposit.waiting.map((r) => [r.kind, r.status, r.toName, r.madeByName, r.makerRank])).toEqual([
			['bank_deposit', 'waiting', 'HDFC', 'Priya Sen', 0],
		]);
		expect(moved.waiting.map((r) => [r.kind, r.toName, r.toLocationId])).toEqual([
			['bank_deposit', 'HDFC', null],
			['box_move', 'Petty cash · Gariahat store', 'loc_gar'],
		]);
		// Someone with no name on record is named by their id.
		const nameless = { ...(cashier as object), userId: 'adm_new' } as never;
		const named = await s.cash.move(
			opened.sheet.id,
			{ kind: 'bank_deposit', amountPaise: 1_000, toId: 'led_hdfc', slip: '', note: '' },
			nameless,
			DAY,
		);
		expect(named.waiting.at(-1)?.madeByName).toBe('adm_new');
		expect(s.logged.filter((l) => l[1] === 'cash.move.request')).toHaveLength(3);
		// Without the store for them, a deposit can't be made at all.
		const bare = setup({ moves: false });
		const { till: t2 } = await withBoxes(bare);
		const o2 = await bare.cash.open({ boxId: t2.id, count: notes(0), carryDifference: false }, cashier, DAY);
		expect(o2.waiting).toEqual([]);
		await expect(
			bare.cash.move(
				o2.sheet.id,
				{ kind: 'bank_deposit', amountPaise: 100, toId: 'led_hdfc', slip: '', note: '' },
				cashier,
				DAY,
			),
		).rejects.toMatchObject({ response: { message: 'cash_move_needs_approval' } });
	});

	it('posts a deposit when a second person at least as senior approves it, never the maker (brief 26 B5)', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, manager, DAY);
		await sale(s, till, 500_000);
		await s.cash.move(
			opened.sheet.id,
			{ kind: 'bank_deposit', amountPaise: 300_000, toId: 'led_hdfc', slip: '4471', note: 'Monday' },
			manager,
			DAY,
		);
		const [request] = [...s.moveStore.items.values()] as [CashMoveRequest];
		expect(request.makerRank).toBe(1);
		// The maker can't approve their own; staff never approve; the request isn't on their worklist.
		await expect(s.moves.decide(request.id, true, '', manager, DAY)).rejects.toMatchObject({
			response: { message: 'cash_move_self_approval' },
		});
		await expect(s.moves.decide(request.id, true, '', other, DAY)).rejects.toMatchObject({
			response: { message: 'cash_move_needs_manager' },
		});
		expect(await s.moves.rows(manager, DAY)).toEqual([]);
		expect((await s.moves.mine(manager)).map((r) => [r.kind, r.needs])).toEqual([['cash_deposit', 'waiting']]);
		// The owner (super admin) sees it and approves: it posts, and leaves the waiting list.
		const rows = await s.moves.rows(owner, DAY);
		expect(rows.map((r) => [r.kind, r.answerable, r.params['amount']])).toEqual([['cash_deposit', true, 3000]]);
		const approved = await s.moves.decide(request.id, true, '', owner, DAY);
		expect([approved.status, approved.voucherId]).toEqual(['approved', s.ledger.vouchers.at(-1)?.id]);
		expect(s.ledger.balance('led_hdfc')).toBe(300_000);
		expect(s.ledger.vouchers.at(-1)?.narration).toBe('Bank deposit · slip 4471 · Monday');
		expect((await s.cash.view(opened.sheet.id, manager)).waiting).toEqual([]);
		await expect(s.moves.decide(request.id, true, '', owner, DAY)).rejects.toMatchObject({
			response: { message: 'cash_move_not_waiting' },
		});
		await expect(s.moves.decide('cmv_none', true, '', owner, DAY)).rejects.toMatchObject({
			response: { message: 'cash_move_not_found' },
		});
		// One with no slip posts with none.
		await s.cash.move(
			opened.sheet.id,
			{ kind: 'bank_deposit', amountPaise: 5_000, toId: 'led_hdfc', slip: '', note: '' },
			manager,
			DAY,
		);
		const plain = [...s.moveStore.items.values()].find((r) => r.status === 'waiting') as CashMoveRequest;
		await s.moves.decide(plain.id, true, '', owner, DAY);
		expect([s.ledger.vouchers.at(-1)?.narration, s.ledger.vouchers.at(-1)?.source?.number]).toEqual([
			'Bank deposit',
			null,
		]);
	});

	it('turns one down with a reason, refuses a junior approver, and a bank no longer linked (brief 26 B5)', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, owner, DAY);
		await sale(s, till, 1_000);
		const deposit = (amountPaise: number) =>
			s.cash.move(
				opened.sheet.id,
				{ kind: 'bank_deposit', amountPaise, toId: 'led_hdfc', slip: '', note: '' },
				owner,
				DAY,
			);
		await deposit(100);
		const [first] = [...s.moveStore.items.values()] as [CashMoveRequest];
		expect(first.makerRank).toBe(3);
		await expect(s.moves.decide(first.id, true, '', manager, DAY)).rejects.toMatchObject({
			response: { message: 'cash_move_approver_junior' },
		});
		await expect(s.moves.decide(first.id, false, '  ', manager, DAY)).rejects.toMatchObject({
			response: { message: 'cash_move_approver_junior' },
		});
		// A manager's own deposit, turned down by another manager with a reason.
		await s.moveStore.save({ ...first, makerRank: 1 }, first.version);
		await expect(s.moves.decide(first.id, false, '  ', manager, DAY)).rejects.toMatchObject({
			response: { message: 'cash_move_reason_needed' },
		});
		const rejected = await s.moves.decide(first.id, false, ' Wrong slip ', manager, DAY);
		expect([rejected.status, rejected.reason, rejected.decidedBy]).toEqual(['rejected', 'Wrong slip', 'adm_meera']);
		// A bank unlinked from the location since: refused on approval.
		await deposit(200);
		const second = [...s.moveStore.items.values()].find((r) => r.status === 'waiting') as CashMoveRequest;
		await s.moveStore.save({ ...second, makerRank: 1, toId: 'led_sbi' }, second.version);
		await expect(s.moves.decide(second.id, true, '', manager, DAY)).rejects.toMatchObject({
			response: { message: 'cash_bank_not_linked_here' },
		});
	});

	it('lets no cash leave a box beyond what it should hold, asked-for cash included, and tells only a manager how much (A-67)', async () => {
		const s = setup();
		const { till, barasat } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		const ask = (kind: 'bank_deposit' | 'box_move', amountPaise: number, by: typeof cashier) =>
			s.cash.move(
				opened.sheet.id,
				{ kind, amountPaise, toId: kind === 'box_move' ? barasat.id : 'led_hdfc', slip: '', note: '' },
				by,
				DAY,
			);
		await expect(ask('bank_deposit', 100_100, cashier)).rejects.toMatchObject({
			response: { message: 'cash_box_short', issues: [{ code: 'cash_box_short' }] },
		});
		await ask('bank_deposit', 60_000, cashier);
		// ₹1,000 in the box, ₹600 of it asked for: a move of ₹500 is refused, one of ₹400 is taken.
		await expect(ask('box_move', 50_000, manager)).rejects.toMatchObject({
			response: { message: 'cash_box_short_by', issues: [{ params: { holdsINR: 1000, askedINR: 600 } }] },
		});
		await ask('box_move', 40_000, cashier);
		const [deposit, move] = [...s.moveStore.items.values()] as [CashMoveRequest, CashMoveRequest];
		// The approved move is still in the books and no longer in the box: petty cash cannot spend it.
		await s.moves.decide(move.id, true, '', manager, DAY);
		await expect(
			s.petty.pay(
				{
					boxId: till.id,
					headLedgerId: 'led_conv',
					amountPaise: 60_100,
					paidTo: 'Rider',
					whatFor: 'Delivery',
					billMediaId: 'med_bill',
					gst: null,
				} as never,
				cashier,
				DAY,
			),
		).rejects.toMatchObject({ response: { message: 'cash_box_short' } });
		// Someone paid out of the till meanwhile: what fitted when it was asked for no longer does when it is approved.
		await s.ledger.post(
			{
				kind: 'payment',
				date: '2026-11-23',
				narration: 'Refund',
				lines: [
					{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', debitPaise: 10_000 },
					{ ledger: { id: till.ledgerId }, locationId: 'loc_gar', creditPaise: 10_000 },
				],
				source: { type: 'creditNoteRefund', id: 'cn1' },
				idempotencyKey: 'refund:cn1',
			},
			{} as never,
			'adm_priya',
		);
		await expect(s.moves.decide(deposit.id, true, '', manager, DAY)).rejects.toMatchObject({
			response: { message: 'cash_box_short_by', issues: [{ params: { holdsINR: 900, askedINR: 400 } }] },
		});
		expect(s.moveStore.items.get(deposit.id)?.status).toBe('waiting');
	});

	it.each([
		['fixedAsset', 'cash', 200_000, false],
		['fixedAsset', 'cash', 199_999, true],
		['fixedAsset', 'led_hdfc', 900_000, true],
		['courierClaim', 'cash', 200_000, false],
		['payrollOverpaymentSettle', 'cash', 200_000, false],
		// Our own money moved between our own hands is no receipt from anyone.
		['bankWithdrawal', 'cash', 900_000, true],
	] as const)('a %s receipt into %s of ₹%d: taken is %s (A-65)', async (type, into, rupees, isTaken) => {
		const s = setup();
		const { till } = await withBoxes(s);
		const received = s.ledger.post(
			{
				kind: 'receipt',
				date: '2026-11-23',
				narration: 'Received',
				lines: [
					{
						ledger: { id: into === 'cash' ? till.ledgerId : into },
						locationId: 'loc_gar',
						debitPaise: rupees * 100,
					},
					{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', creditPaise: rupees * 100 },
				],
				source: { type, id: 'rec_1' },
				idempotencyKey: 'rec_1',
			},
			{} as never,
			'adm_owner',
		);
		if (isTaken) await expect(received).resolves.toBeTruthy();
		else
			await expect(received).rejects.toMatchObject({
				response: { message: 'cash_receipt_over_limit', issues: [{ params: { limitINR: 200_000 } }] },
			});
	});

	it('refuses any voucher that would leave a box below nothing on its day or a later one (A-67)', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const pay = (date: string, creditPaise: number, over: object = {}) =>
			s.ledger.post(
				{
					kind: 'payment',
					date,
					narration: 'Paid from the till',
					lines: [
						{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', debitPaise: creditPaise },
						{ ledger: { id: till.ledgerId }, locationId: 'loc_gar', creditPaise },
					],
					source: { type: 'creditNoteRefund', id: 'cn1' },
					idempotencyKey: `pay:${date}:${creditPaise}`,
					...over,
				},
				{} as never,
				'adm_priya',
			);
		const below = (day: string, shortINR: number) => ({
			response: { message: 'cash_box_below_zero', issues: [{ params: { box: 'Counter till', day, shortINR } }] },
		});
		// ₹500 came in on 23 November.
		await sale(s, till, 50_000);
		await pay('2026-11-23', 50_000);
		s.ledger.vouchers.pop();
		await expect(pay('2026-11-23', 50_100)).rejects.toMatchObject(below('2026-11-23', 1));
		s.ledger.vouchers.pop();
		// Dated the day before, the cash was not there yet.
		await expect(pay('2026-11-22', 100)).rejects.toMatchObject(below('2026-11-22', 1));
		s.ledger.vouchers.pop();
		// ₹400 left on the 25th: ₹200 dated back to the 23rd fits that day, and not the 25th.
		await pay('2026-11-25', 40_000);
		await expect(pay('2026-11-23', 20_000)).rejects.toMatchObject(below('2026-11-25', 100));
		s.ledger.vouchers.pop();
		// Imported books are taken as they were kept.
		await expect(pay('2026-11-26', 90_000, { source: { type: 'import', id: 'imp1' } })).resolves.toBeTruthy();
	});

	/** A voucher as the books hold it: money into the till (or, below nothing, out of it) on a day. */
	const entry = (till: Pick<CashBox, 'ledgerId'>, date: string, paise: number, over: object = {}) =>
		({
			id: `jv_${date}_${paise}`,
			number: `PV/${date}`,
			kind: 'payment',
			date,
			narration: 'Paid from the till',
			lines: [
				{ ledgerId: till.ledgerId, debitPaise: Math.max(paise, 0), creditPaise: Math.max(-paise, 0) },
				{ ledgerId: 'led_debtors', debitPaise: Math.max(-paise, 0), creditPaise: Math.max(paise, 0) },
			],
			source: { type: 'supplierPayment', id: 'sp_1', number: null },
			createdBy: 'adm_priya',
			createdAt: AT,
			...over,
		}) as unknown as JournalVoucher;

	it('judges an edited voucher by what the edit itself changes, with the reversal of its earlier version (A-67)', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		await sale(s, till, 50_000);
		const now = {} as never;
		const undoing = { replaced: true, reversalOfId: 'jv_old' };
		/** The earlier version undone and the new one posted, as the books' edit does it. */
		const edited = async (reversal: JournalVoucher, version: JournalVoucher) => {
			s.ledger.vouchers.push(reversal);
			await s.cash.voucherPosted(reversal, now);
			s.ledger.vouchers.push(version);
			return s.cash.voucherPosted(version, now, reversal).finally(() => {
				s.ledger.vouchers.pop();
				s.ledger.vouchers.pop();
			});
		};
		const refused = (day: string, shortINR: number) => ({
			response: { message: 'cash_box_below_zero', issues: [{ params: { box: 'Counter till', day, shortINR } }] },
		});
		// ₹400 of the ₹500 was paid on the 23rd.
		s.ledger.vouchers.push(entry(till, '2026-11-23', -40_000));
		const back = entry(till, '2026-11-23', 40_000, undoing);
		await edited(back, entry(till, '2026-11-24', -45_000));
		// ₹550 is ₹50 more than there is; dated the 22nd, before the money came in, all of it is.
		await expect(edited(back, entry(till, '2026-11-24', -55_000))).rejects.toMatchObject(refused('2026-11-24', 50));
		await expect(edited(back, entry(till, '2026-11-22', -45_000))).rejects.toMatchObject(
			refused('2026-11-22', 450),
		);
		// The sale corrected to ₹450: its reversal alone would leave ₹400 short, and only the new version counts.
		await edited(
			entry(till, '2026-11-23', -50_000, { ...undoing, source: { type: 'counterSale', id: 's', number: null } }),
			entry(till, '2026-11-23', 45_000),
		);
	});

	it('judges a late entry by the day the books take it and by its own day, whichever falls short (A-67)', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		await sale(s, till, 50_000);
		const now = {} as never;
		const judged = async (reversal: JournalVoucher, version: JournalVoucher) => {
			s.ledger.vouchers.push(reversal, version);
			return s.cash.voucherPosted(version, now, reversal).finally(() => {
				s.ledger.vouchers.pop();
				s.ledger.vouchers.pop();
			});
		};
		s.ledger.vouchers.push(entry(till, '2026-11-25', -40_000));
		const undoing = { replaced: true, reversalOfId: 'jv_old' };
		// Moved to its own earlier day, while the books take both on the 25th: enough was there on either.
		await judged(
			entry(till, '2026-11-25', 40_000, undoing),
			entry(till, '2026-11-25', -40_000, { ownDate: '2026-11-24' }),
		);
		// Moved to a day before the money came in: short on its own day, although the books show nothing wrong.
		await expect(
			judged(
				entry(till, '2026-11-25', 40_000, undoing),
				entry(till, '2026-11-25', -40_000, { ownDate: '2026-11-22' }),
			),
		).rejects.toMatchObject({
			response: { issues: [{ params: { box: 'Counter till', day: '2026-11-22', shortINR: 400 } }] },
		});
		// The same day on paper, booked before its reversal is: the books alone leave the days between short.
		await expect(
			judged(
				entry(till, '2026-11-26', 40_000, { ...undoing, ownDate: '2026-11-25' }),
				entry(till, '2026-11-25', -40_000),
			),
		).rejects.toMatchObject({
			response: { issues: [{ params: { box: 'Counter till', day: '2026-11-25', shortINR: 300 } }] },
		});
	});

	it('leaves the amount out while the till is still to be counted, blind (A-67)', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		const out = entry(till, '2026-11-23', -10_000);
		s.ledger.vouchers.push(out);
		const refused = await s.cash.voucherPosted(out, {} as never).catch((error) => error.getResponse());
		expect(refused).toMatchObject({
			message: 'cash_box_below_zero',
			issues: [{ params: { box: 'Counter till', day: '2026-11-23' } }],
		});
		expect(refused.issues[0].params).not.toHaveProperty('shortINR');
	});

	it('names cash in hand that is no box by its ledger, with the amount short', async () => {
		const s = setup();
		await withBoxes(s);
		s.ledger.chartNow.ledgers.push({
			...(s.ledger.chartNow.ledgers[0] as object),
			id: 'led_safe',
			name: 'Office safe',
			groupId: 'g_cash',
		} as never);
		await expect(
			s.ledger.post(
				{
					kind: 'payment',
					date: '2026-11-23',
					narration: 'Paid from the safe',
					lines: [
						{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', debitPaise: 7_500 },
						{ ledger: { id: 'led_safe' }, locationId: 'loc_gar', creditPaise: 7_500 },
					],
					source: { type: 'manual', id: 'm1' },
					idempotencyKey: 'safe:1',
				},
				{} as never,
			),
		).rejects.toMatchObject({
			response: {
				message: 'cash_box_below_zero',
				issues: [{ params: { box: 'Office safe', day: '2026-11-23', shortINR: 75 } }],
			},
		});
	});

	it('lists each bank account the books show below what it may hold, and no other (V-10)', async () => {
		const s = setup();
		const account = (id: string, over: object = {}) => ({
			id,
			ledgerId: `led_${id}`,
			shortName: id,
			active: true,
			kind: 'current',
			limitINR: null,
			...over,
		});
		const paidOut = (ledgerId: string, date: string, creditPaise: number) =>
			s.ledger.post(
				{
					kind: 'payment',
					date,
					narration: 'Paid by bank',
					lines: [
						{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', debitPaise: creditPaise },
						{ ledger: { id: ledgerId }, locationId: 'loc_gar', creditPaise },
					],
					source: { type: 'manual', id: `m_${ledgerId}` },
					idempotencyKey: `bank:${ledgerId}:${date}`,
				},
				{} as never,
			);
		for (const id of ['current', 'closed', 'od', 'cc', 'card']) {
			await paidOut(`led_${id}`, '2026-11-20', 100_000);
			await paidOut(`led_${id}`, '2026-11-22', 50_050);
		}
		Object.assign(s.cash, {
			banks: {
				list: async () => [
					account('current'),
					account('unused'),
					account('closed', { active: false }),
					account('od', { kind: 'overdraft', limitINR: 1_200 }),
					account('cc', { kind: 'cash_credit', limitINR: 5_000 }),
					// A company card with no limit kept is not judged.
					account('card', { kind: 'credit_card' }),
				],
			},
		});
		const rows = await s.moves.bankRows();
		expect(rows.map((row) => [row.id, row.since, row.params])).toEqual([
			['bank_below_zero:current', '2026-11-20', { bank: 'current', day: '2026-11-20', short: 1_500.5, limit: 0 }],
			['bank_below_zero:od', '2026-11-22', { bank: 'od', day: '2026-11-22', short: 300.5, limit: 1_200 }],
		]);
		expect(rows[0]).toMatchObject({ needs: 'check', open: { path: ['/accounts/banks', 'current'] } });
		// With no bank accounts at hand there is nothing to list.
		expect(await setup({ banks: false }).cash.bankRows()).toEqual([]);
	});

	it('says so when a request was answered meanwhile, passes other failures on, and lists one whose box is gone', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(s, till, 50_000);
		const asked = await s.cash.move(
			opened.sheet.id,
			{ kind: 'bank_deposit', amountPaise: 30_000, toId: 'led_hdfc', slip: '7', note: '' },
			cashier,
			DAY,
		);
		const id = asked.waiting[0]?.id as string;
		const no = () => s.moves.decide(id, false, 'Keep the change', manager, DAY);
		vi.spyOn(s.moveStore, 'save').mockRejectedValueOnce(new Error('cash_move_changed'));
		await expect(no()).rejects.toMatchObject({ status: 409, response: { message: 'cash_move_changed' } });
		vi.spyOn(s.moveStore, 'save').mockRejectedValueOnce(new Error('disk full'));
		await expect(no()).rejects.toThrow('disk full');
		const holds = async () => (await s.moves.rows(manager, DAY)).map((row) => row.params['holds']);
		expect(await holds()).toEqual([500]);
		s.repo.boxMap.delete(till.id);
		expect(await holds()).toEqual([0]);
	});

	it('moves cash to another location: approved, then counted where it arrives, a shortfall to cash short and over (brief 26 B5)', async () => {
		const s = setup();
		const { till, barasat } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(s, till, 500_000);
		await s.cash.move(
			opened.sheet.id,
			{ kind: 'box_move', amountPaise: 100_000, toId: barasat.id, slip: '', note: 'for change' },
			cashier,
			DAY,
		);
		const [request] = [...s.moveStore.items.values()] as [CashMoveRequest];
		expect([request.toName, request.toLocationId]).toEqual(['Barasat till · Barasat warehouse', 'loc_bar']);
		await expect(
			s.moves.receive(request.id, { receivedPaise: 100_000, version: request.version }, owner, DAY),
		).rejects.toMatchObject({ response: { message: 'cash_move_not_on_its_way' } });
		expect((await s.moves.rows(manager, DAY)).map((r) => r.kind)).toEqual(['cash_move']);
		const approved = await s.moves.decide(request.id, true, '', manager, DAY);
		expect([approved.status, s.ledger.balance(till.ledgerId)]).toEqual(['approved', 500_000]);
		// Still the maker's, on its way; the receiving end sees it to count.
		expect((await s.moves.mine(cashier)).map((r) => r.kind)).toEqual(['cash_move']);
		expect((await s.moves.rows(far, DAY)).map((r) => [r.kind, r.needs])).toEqual([['cash_receive', 'check']]);
		const there = await s.cash.open({ boxId: barasat.id, count: notes(0), carryDifference: false }, far, DAY);
		expect(there.arriving.map((r) => r.id)).toEqual([request.id]);
		await expect(
			s.moves.receive(request.id, { receivedPaise: 100_000, version: 0 }, far, DAY),
		).rejects.toMatchObject({ response: { message: 'cash_move_changed' } });
		await expect(
			s.moves.receive(request.id, { receivedPaise: 100_100, version: approved.version }, far, DAY),
		).rejects.toMatchObject({ response: { message: 'cash_move_more_than_sent' } });
		const received = await s.moves.receive(
			request.id,
			{ receivedPaise: 95_000, version: approved.version },
			far,
			DAY,
		);
		expect([received.status, received.receivedPaise, received.receivedBy]).toEqual(['received', 95_000, 'adm_far']);
		expect([s.ledger.balance(till.ledgerId), s.ledger.balance(barasat.ledgerId)]).toEqual([400_000, 95_000]);
		const voucher = s.ledger.vouchers.at(-1) as JournalVoucher;
		expect(
			voucher.lines.map((l) => [l.ledgerId === barasat.ledgerId, l.locationId, l.debitPaise, l.creditPaise]),
		).toEqual([
			[true, 'loc_bar', 95_000, 0],
			[false, 'loc_gar', 5_000, 0],
			[false, 'loc_gar', 0, 100_000],
		]);
		expect(await s.moves.rows(far, DAY)).toEqual([]);
		// The sending box gone since: refused.
		await s.moveStore.save({ ...received, status: 'approved', boxId: 'box_gone' }, received.version);
		await expect(
			s.moves.receive(request.id, { receivedPaise: 1, version: received.version + 1 }, far, DAY),
		).rejects.toMatchObject({ response: { message: 'cash_box_not_found' } });
	});

	it('puts "Deposit to bank" on the worklist when a location holds more than its limit (brief 26 B4)', async () => {
		const s = setup();
		const { till, barasat } = await withBoxes(s);
		PLACES[0]!['cashLimitINR' as never] = 1_000 as never;
		PLACES[1]!['cashLimitINR' as never] = 1_000 as never;
		PLACES[1]!['cashLimitTell' as never] = 'business' as never;
		try {
			await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
			await sale(s, till, 150_000);
			// A manager of every location sees Gariahat over its limit; staff never.
			expect(
				(await s.moves.rows(manager, DAY)).map((r) => [r.kind, r.params['held'], r.params['limit']]),
			).toEqual([['cash_over_limit', 1500, 1000]]);
			expect(await s.moves.rows(cashier, DAY)).toEqual([]);
			expect(await s.moves.mine(undefined)).toEqual([]);
			// A manager of Barasat only: its limit is for the whole business's accountants, so not theirs.
			const farManager = { ...(far as object), permissions: ['cash.count', 'cash.manage'] } as never;
			expect(await s.moves.rows(farManager, DAY)).toEqual([]);
			// Told to its own accountants first: Barasat is under its limit; with no active box, nothing to say.
			delete PLACES[1]!['cashLimitTell' as never];
			expect(await s.moves.rows(farManager, DAY)).toEqual([]);
			await s.repo.saveBox({ ...barasat, active: false });
			expect(await s.moves.rows(farManager, DAY)).toEqual([]);
		} finally {
			delete PLACES[0]!['cashLimitINR' as never];
			delete PLACES[1]!['cashLimitINR' as never];
			delete PLACES[1]!['cashLimitTell' as never];
		}
	});

	it('refuses a move to the same box, a switched-off box, a ledger that isn’t a bank, or on a closed sheet', async () => {
		const s = setup();
		const { till, petty } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		const move = (patch: Record<string, unknown>) =>
			s.cash.move(
				opened.sheet.id,
				{ kind: 'box_move', amountPaise: 100, toId: till.id, slip: '', note: '', ...patch } as never,
				cashier,
				DAY,
			);
		await expect(move({})).rejects.toMatchObject({ response: { message: 'cash_move_same_box' } });
		await expect(move({ toId: 'box_none' })).rejects.toMatchObject({ response: { message: 'cash_box_not_found' } });
		await s.repo.saveBox({ ...petty, active: false });
		await expect(move({ toId: petty.id })).rejects.toMatchObject({ response: { message: 'cash_move_same_box' } });
		await expect(move({ kind: 'bank_deposit', toId: 'led_ref' })).rejects.toMatchObject({
			response: { message: 'cash_bank_not_linked_here' },
		});
		// Brief 26 B6: a switched-off account isn't offered, even where it is linked.
		await expect(move({ kind: 'bank_deposit', toId: 'led_sbi' })).rejects.toMatchObject({
			response: { message: 'cash_bank_not_linked_here' },
		});
		await s.cash.count(opened.sheet.id, notes(0), cashier, DAY);
		await expect(move({ kind: 'bank_deposit', toId: 'led_hdfc' })).rejects.toMatchObject({
			response: { message: 'cash_sheet_not_open' },
		});
	});

	it('keeps deposits and moves off at a location with no bank account linked, and says which banks a sheet may use (brief 26 B7)', async () => {
		const s = setup();
		const { till, barasat } = await withBoxes(s);
		const here = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		expect(here.banksHere).toEqual([
			{ id: 'led_hdfc', name: 'HDFC' },
			{ id: 'led_od', name: 'HDFC overdraft' },
		]);
		const there = await s.cash.open({ boxId: barasat.id, count: notes(0), carryDifference: false }, far, DAY);
		expect(there.banksHere).toEqual([]);
		for (const write of [
			{ kind: 'bank_deposit', toId: 'led_hdfc' },
			{ kind: 'box_move', toId: till.id },
		] as const)
			await expect(
				s.cash.move(there.sheet.id, { amountPaise: 100, slip: '', note: '', ...write }, far, DAY),
			).rejects.toMatchObject({ response: { message: 'cash_no_bank_linked' } });
		// Without the bank accounts at all, no location has one.
		const bare = setup({ banks: false });
		const { till: bareTill } = await withBoxes(bare);
		const opened = await bare.cash.open(
			{ boxId: bareTill.id, count: notes(0), carryDifference: false },
			cashier,
			DAY,
		);
		expect(opened.banksHere).toEqual([]);
	});

	it('writes no line for a voucher that touches no box, and names a line by its voucher when there is no source', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		await s.cash.voucherPosted(
			{
				id: 'jv_x',
				lines: [{ ledgerId: 'led_hdfc', debitPaise: 1, creditPaise: 0 }],
			} as unknown as JournalVoucher,
			{} as never,
		);
		expect(s.repo.lines).toEqual([]);
		await s.cash.voucherPosted(
			{
				id: 'jv_y',
				number: 'JV/26-27/000009',
				kind: 'journal',
				date: '2026-11-23',
				narration: 'By hand',
				source: null,
				createdBy: null,
				createdAt: AT,
				lines: [
					{ ledgerId: till.ledgerId, debitPaise: 100, creditPaise: 0 },
					{ ledgerId: till.ledgerId, debitPaise: 0, creditPaise: 40 },
				],
			} as unknown as JournalVoucher,
			{} as never,
		);
		expect(s.repo.lines[0]).toMatchObject({
			kind: 'journal',
			ref: 'JV/26-27/000009',
			inPaise: 100,
			outPaise: 40,
			sheetId: null,
		});
	});
});

describe('the cash sheets list (O11) and choices', () => {
	it('lists every box and day with amounts for a manager, by location and by box, location or person', async () => {
		const s = setup();
		const { till, barasat } = await withBoxes(s);
		await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		await s.cash.open({ boxId: barasat.id, count: notes(1), carryDifference: false }, far, DAY);
		const query = {
			from: '2026-11-01',
			to: '2026-11-30',
			chip: 'all' as const,
			locationId: null,
			search: '',
			page: 1,
			pageSize: 25,
		};
		const seen = await s.cash.list(query, manager);
		expect(seen.amounts).toBe(true);
		expect(
			seen.items.map((r) => [r.boxName, r.locationName, r.openingPaise, r.inPaise, r.countedPaise, r.openedBy]),
		).toEqual([
			['Counter till', 'Gariahat store', 200_000, 100_000, null, 'Priya Sen'],
			['Barasat till', 'Barasat warehouse', 50_000, 0, null, 'Far Away'],
		]);
		const hidden = await s.cash.list(query, far);
		expect(hidden.items.map((r) => [r.boxName, r.openingPaise])).toEqual([['Barasat till', null]]);
		expect((await s.cash.list({ ...query, locationId: 'loc_gar' }, far)).items).toEqual([]);
		expect((await s.cash.list({ ...query, locationId: 'loc_gar' }, manager)).items).toHaveLength(1);
		expect((await s.cash.list({ ...query, search: 'barasat' }, manager)).items.map((r) => r.boxName)).toEqual([
			'Barasat till',
		]);
		expect((await s.cash.list({ ...query, search: 'priya' }, manager)).items.map((r) => r.boxName)).toEqual([
			'Counter till',
		]);
		// A box or a sheet at a location the admin no longer has shows no location name.
		const orphan = {
			...((await s.repo.openSheet(barasat.id)) as CashSheet),
			id: 'sh_orphan',
			locationId: 'loc_gone',
			date: '2026-11-22',
			status: 'closed' as const,
			expectedAtClosePaise: 0,
		};
		await s.repo.insertSheet(orphan);
		s.repo.boxMap.set(barasat.id, { ...barasat, locationId: 'loc_gone' });
		expect((await s.cash.view('sh_orphan', manager)).locationName).toBe('');
		expect(
			(await s.cash.list({ ...query, search: 'barasat' }, manager)).items.map((r) => r.locationName),
		).toContain('');
		// A sheet whose box has gone shows no box name.
		s.repo.boxMap.delete(barasat.id);
		expect((await s.cash.list(query, manager)).items.at(-1)?.boxName).toBe('');
	});

	it('offers the boxes, banks, heads, ledgers, staff and locations a person may use', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const choices = await s.cash.choices(far);
		expect(choices.boxes.map((b) => [b.name, b.locationName])).toEqual([['Barasat till', 'Barasat warehouse']]);
		expect(choices.banks.map((b) => b.id)).toEqual(['led_hdfc', 'led_od']);
		expect(choices.heads.map((b) => b.id)).toEqual(['led_ref', 'led_conv']);
		expect(choices.ledgers.some((l) => l.id === till.ledgerId)).toBe(false);
		expect(choices.staff.map((p) => p.name)).toEqual([
			'Priya Sen',
			'Rahul Das',
			'Meera Sharma',
			'owner@saha-textile.test',
			'Far Away',
		]);
		expect(choices.locations.map((l) => l.id)).toEqual(['loc_bar']);
		expect(choices).toMatchObject({ manager: false, superAdmin: false, userId: 'adm_far' });
		expect((await s.cash.choices(owner)).manager).toBe(true);
		// A box whose location is unknown shows no location name; a principal-less caller is nobody.
		await s.repo.saveBox({ ...till, locationId: 'loc_gone' });
		expect((await s.cash.choices(undefined)).boxes.find((b) => b.id === till.id)?.locationName).toBe('');
		expect(await s.cash.names(['adm_broken', null])).toBeTypeOf('function');
		expect((await s.cash.names(['adm_broken']))('adm_broken')).toBeNull();
	});
});

describe('settling a difference (O8)', () => {
	/** A till sheet closed short by ₹500 (expected ₹3,000, counted ₹2,500). */
	async function short(s: ReturnType<typeof setup>, box: 'till' | 'barasat' = 'till') {
		const boxes = await withBoxes(s);
		const target = boxes[box];
		const who = box === 'barasat' ? far : cashier;
		const opened = await s.cash.open({ boxId: target.id, count: notes(0), carryDifference: false }, who, DAY);
		await sale(s, target, 300_000);
		await s.cash.count(opened.sheet.id, notes(5), who, DAY);
		await s.cash.count(opened.sheet.id, notes(5), who, DAY);
		await s.cash.submitDifference(opened.sheet.id, who, DAY);
		return { ...boxes, sheet: (await s.repo.sheet(opened.sheet.id)) as CashSheet };
	}
	const write = (patch: Record<string, unknown> = {}) =>
		({
			how: 'write_off',
			note: '',
			recount: null,
			ledgerId: null,
			bankLedgerId: null,
			depositSlip: null,
			depositDate: null,
			staffUserId: null,
			repayBy: null,
			consent: false,
			policeReport: null,
			insured: false,
			noteDetails: null,
			version: 3,
			...patch,
		}) as never;

	it('adds a missed payment to the original day’s sheet, marked as added on review, and the books agree again', async () => {
		const s = setup();
		const { till, sheet } = await short(s);
		const settled = await s.cash.settle(
			sheet.id,
			write({ how: 'missed_payment_out', ledgerId: 'led_debtors', note: 'Refund ₹600 typed as ₹300' }),
			manager,
			NEXT,
		);
		expect(settled.sheet).toMatchObject({
			status: 'settled',
			settlement: { how: 'missed_payment_out', ledgerId: 'led_debtors' },
		});
		expect(s.ledger.vouchers.at(-1)).toMatchObject({
			date: '2026-11-23',
			source: { type: 'cashSettlement', id: sheet.id },
		});
		expect(s.ledger.balance(till.ledgerId)).toBe(250_000);
		expect(settled.rows.find((r) => r.kind === 'settlement')).toMatchObject({
			addedOnReview: true,
			outPaise: 50_000,
		});
		await expect(s.cash.settle(sheet.id, write(), manager, NEXT)).rejects.toMatchObject({
			response: { message: 'cash_nothing_to_settle' },
		});
	});

	it('takes the counting mistake from a recount that matches, and posts nothing', async () => {
		const s = setup();
		const { sheet } = await short(s);
		await expect(
			s.cash.settle(sheet.id, write({ how: 'counting_mistake', recount: notes(5) }), manager, NEXT),
		).rejects.toMatchObject({
			response: { message: 'recount_doesnt_match' },
		});
		const before = s.ledger.vouchers.length;
		const settled = await s.cash.settle(
			sheet.id,
			write({ how: 'counting_mistake', recount: notes(6) }),
			manager,
			NEXT,
		);
		expect(settled.sheet.settlement).toMatchObject({
			how: 'counting_mistake',
			voucherId: null,
			recount: { totalPaise: 300_000 },
		});
		expect(s.ledger.vouchers).toHaveLength(before);
	});

	it('recovers from a staff member by name, and refuses an unknown one', async () => {
		const s = setup();
		const { sheet } = await short(s);
		await expect(
			s.cash.settle(
				sheet.id,
				write({ how: 'recover_from_staff', staffUserId: 'adm_nobody', repayBy: 'cash' }),
				manager,
				NEXT,
			),
		).rejects.toMatchObject({ response: { message: 'staff_unknown' } });
		const settled = await s.cash.settle(
			sheet.id,
			write({ how: 'recover_from_staff', staffUserId: 'adm_rahul', repayBy: 'cash' }),
			manager,
			NEXT,
		);
		expect(settled.sheet.settlement).toMatchObject({ staffName: 'Rahul Das', repayBy: 'cash' });
		expect(s.ledger.balance('led_staff')).toBe(50_000);
	});

	it('settles nothing when the employee is gone or the shortage can’t be kept with their advances', async () => {
		const s = setup();
		const { sheet } = await short(s);
		const recovered = () =>
			s.cash.settle(
				sheet.id,
				write({ how: 'recover_from_staff', staffUserId: 'adm_rahul', repayBy: 'cash' }),
				manager,
				NEXT,
			);
		vi.spyOn(s.staff.employees, 'get').mockResolvedValueOnce(null);
		await expect(recovered()).rejects.toMatchObject({ status: 409, response: { message: 'employee_changed' } });
		vi.spyOn(s.staff.employees, 'get').mockRejectedValueOnce(new Error('disk full'));
		await expect(recovered()).rejects.toThrow('disk full');
		expect((await s.repo.sheet(sheet.id))?.status).toBe('difference');
		expect(s.advances).toEqual([]);
	});

	it('lets out of a box only what was counted in it while a shortage is not settled (A-67)', async () => {
		for (const moves of [true, false]) {
			const s = setup({ moves });
			// The books say ₹3,000; ₹2,500 was counted.
			const { till } = await short(s);
			const out = async (paise: number, who: never) =>
				s.cash.takeFromBox(till, paise, await s.cash.access(who), {} as never);
			await out(250_000, cashier);
			await expect(out(250_100, cashier)).rejects.toMatchObject({ response: { message: 'cash_box_short' } });
			await expect(out(250_100, manager)).rejects.toMatchObject({
				response: { message: 'cash_box_short_by', issues: [{ params: { holdsINR: 2_500, askedINR: 0 } }] },
			});
		}
	});

	it.each([
		// The ₹500 short: who, how they repay it, then what they owe, the part repaid in cash and the monthly amount.
		['adm_rahul', 'payroll', { advanceDueINR: 1_500, repayInCashINR: 0, advancePerMonthINR: 300 }],
		['adm_rahul', 'cash', { advanceDueINR: 1_500, repayInCashINR: 500, advancePerMonthINR: 300 }],
		['adm_priya', 'payroll', { advanceDueINR: 500, repayInCashINR: 0, advancePerMonthINR: 500 }],
		['adm_priya', 'cash', { advanceDueINR: 500, repayInCashINR: 500, advancePerMonthINR: 0 }],
		['adm_meera', 'cash', { advanceDueINR: 500, repayInCashINR: 500, advancePerMonthINR: 0 }],
	] as const)('puts a shortage %s repays by %s with their advances, once', async (staffUserId, repayBy, owed) => {
		const s = setup();
		const { till, sheet } = await short(s);
		const asked = write({ how: 'recover_from_staff', staffUserId, repayBy, consent: repayBy === 'payroll' });
		await s.cash.settle(sheet.id, asked, manager, NEXT);
		// Pressed twice: the sheet is settled already, and nothing is owed a second time.
		await expect(s.cash.settle(sheet.id, asked, manager, NEXT)).rejects.toMatchObject({
			response: { message: 'cash_nothing_to_settle' },
		});
		const id = staffUserId.replace('adm_', 'emp_');
		expect(await s.staff.employees.get(id)).toMatchObject(owed);
		expect(s.ledger.balance('led_staff')).toBe(50_000);
		expect(s.advances).toEqual([
			expect.objectContaining({
				id: `adv_short_${sheet.id}`,
				employeeId: id,
				amountPaise: 50_000,
				givenOn: '2026-11-24',
				ledgerId: till.ledgerId,
				voucherId: s.ledger.vouchers.at(-1)?.id,
			}),
		]);
	});

	it('refuses to recover from a login that is no employee’s, or from the pay of someone who has left', async () => {
		const s = setup();
		const { sheet } = await short(s);
		const from = (staffUserId: string, repayBy: 'cash' | 'payroll') =>
			s.cash.settle(
				sheet.id,
				write({ how: 'recover_from_staff', staffUserId, repayBy, consent: true }),
				manager,
				NEXT,
			);
		for (const repayBy of ['cash', 'payroll'] as const)
			await expect(from('adm_far', repayBy)).rejects.toMatchObject({
				response: { message: 'staff_has_no_employee' },
			});
		await expect(from('adm_meera', 'payroll')).rejects.toMatchObject({ response: { message: 'staff_has_left' } });
		expect(s.advances).toEqual([]);
		expect(s.ledger.balance('led_staff')).toBe(0);
	});

	it('needs a bank for a deposit nobody recorded, and the owner for a box the owner reviews', async () => {
		const s = setup();
		const { sheet } = await short(s);
		await expect(
			s.cash.settle(
				sheet.id,
				write({ how: 'banked_not_recorded', bankLedgerId: 'led_ref', depositDate: '2026-11-23' }),
				manager,
				NEXT,
			),
		).rejects.toMatchObject({ response: { message: 'cash_bank_not_linked_here' } });
		await expect(s.cash.settle(sheet.id, write({ how: 'theft' }), manager, NEXT)).rejects.toMatchObject({
			response: { message: 'police_report_required' },
		});
		const banked = await s.cash.settle(
			sheet.id,
			write({
				how: 'banked_not_recorded',
				bankLedgerId: 'led_hdfc',
				depositDate: '2026-11-23',
				depositSlip: '88',
			}),
			manager,
			NEXT,
		);
		expect(banked.sheet.settlement).toMatchObject({ depositSlip: '88', bankLedgerId: 'led_hdfc' });
		const owned = setup();
		const o = await short(owned, 'barasat');
		await expect(owned.cash.settle(o.sheet.id, write(), manager, NEXT)).rejects.toMatchObject({
			response: { message: 'cash_owner_settles' },
		});
		expect((await owned.cash.settle(o.sheet.id, write(), owner, NEXT)).sheet.status).toBe('settled');
	});

	it('books a deposit of a shut month on the first open day accepted, and keeps the day it was banked', async () => {
		const s = setup();
		const { sheet } = await short(s);
		const post = vi.spyOn(s.ledger, 'post');
		const banked = {
			how: 'banked_not_recorded',
			bankLedgerId: 'led_hdfc',
			depositDate: '2026-11-23',
			depositSlip: '88',
		};
		const settled = await s.cash.settle(sheet.id, write({ ...banked, bookOn: '2026-12-01' }), manager, NEXT);
		expect(post.mock.calls[0]?.[0]).toMatchObject({ date: '2026-11-23', late: { bookOn: '2026-12-01' } });
		expect(settled.sheet.settlement).toMatchObject({ depositDate: '2026-11-23' });
	});

	it('says so when someone settled it first, and passes other failures on', async () => {
		const s = setup();
		const { sheet } = await short(s);
		await expect(s.cash.settle(sheet.id, write({ version: 1 }), manager, NEXT)).rejects.toMatchObject({
			response: { message: 'cash_sheet_changed' },
		});
		const broken = setup();
		const b = await short(broken);
		vi.spyOn(broken.repo, 'saveSheet').mockRejectedValueOnce(new Error('disk full'));
		await expect(broken.cash.settle(b.sheet.id, write(), manager, NEXT)).rejects.toThrow('disk full');
	});

	it('holds an unexplained excess in suspense, then lets it go to other income once its days are up', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(s, till, 250_000);
		await s.cash.count(opened.sheet.id, notes(6), cashier, DAY);
		await s.cash.count(opened.sheet.id, notes(6), cashier, DAY);
		await s.cash.submitDifference(opened.sheet.id, cashier, DAY);
		await expect(s.cash.settle(opened.sheet.id, write({ how: 'write_off' }), manager, NEXT)).rejects.toMatchObject({
			response: { message: 'settlement_wrong_direction' },
		});
		const held = await s.cash.settle(opened.sheet.id, write({ how: 'excess_suspense' }), manager, NEXT);
		expect(held.sheet.settlement?.suspenseUntil).toBe('2026-12-24');
		expect(s.ledger.balance('led_susp')).toBe(-50_000);
		expect(await s.cash.releaseSuspense(NEXT)).toEqual({ released: 0, failed: [] });
		expect(await s.cash.releaseSuspense(LATER)).toEqual({ released: 1, failed: [] });
		expect(s.ledger.balance('led_susp')).toBe(0);
		expect(s.ledger.balance('led_other')).toBe(-50_000);
		expect((await s.repo.sheet(opened.sheet.id))?.settlement?.releaseVoucherId).toBeTruthy();
		expect(await s.cash.releaseSuspense(LATER)).toEqual({ released: 0, failed: [] });
		// A box that has gone is skipped.
		const sheet = (await s.repo.sheet(opened.sheet.id)) as CashSheet;
		await s.repo.insertSheet({
			...sheet,
			id: 'sh_orphan',
			boxId: 'box_gone',
			settlement: { ...(sheet.settlement as NonNullable<CashSheet['settlement']>), releaseVoucherId: null },
		});
		expect(await s.cash.releaseSuspense(LATER)).toEqual({ released: 0, failed: [] });
	});

	it('lets the other sheets go when one of them can’t, names that one, and takes it the next time', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		const opened = await s.cash.open({ boxId: till.id, count: notes(0), carryDifference: false }, cashier, DAY);
		await sale(s, till, 250_000);
		for (let count = 0; count < 2; count += 1) await s.cash.count(opened.sheet.id, notes(6), cashier, DAY);
		await s.cash.submitDifference(opened.sheet.id, cashier, DAY);
		await s.cash.settle(opened.sheet.id, write({ how: 'excess_suspense' }), manager, NEXT);
		const first = (await s.repo.sheet(opened.sheet.id)) as CashSheet;
		await s.repo.insertSheet({ ...first, id: 'sh_second', date: '2026-11-22' });
		const due = vi.spyOn(s.repo, 'suspenseDue');
		const sheets = [first, (await s.repo.sheet('sh_second')) as CashSheet];
		due.mockResolvedValueOnce(sheets);
		vi.spyOn(s.ledger, 'post').mockRejectedValueOnce(new Error('accounts_month_locked'));
		expect(await s.cash.releaseSuspense(LATER)).toEqual({
			released: 1,
			failed: [`${till.name}, ${first.date}: accounts_month_locked`],
		});
		const gone = async (id: string) => !!(await s.repo.sheet(id))?.settlement?.releaseVoucherId;
		expect([await gone(first.id), await gone('sh_second')]).toEqual([false, true]);
		expect(await s.cash.releaseSuspense(LATER)).toEqual({ released: 1, failed: [] });
		expect(await gone(first.id)).toBe(true);
		// Another run let it go after this one had listed it, or the sheet isn't there: nothing is entered, and nothing failed.
		const entries = vi.spyOn(s.ledger, 'post').mockClear();
		due.mockResolvedValueOnce([first, { ...first, id: 'sh_gone' }]);
		expect(await s.cash.releaseSuspense(LATER)).toEqual({ released: 0, failed: [] });
		expect(entries).not.toHaveBeenCalled();
	});
});

describe('petty expenses and refills (O4, O13)', () => {
	const pay = (boxId: string, patch: Record<string, unknown> = {}) =>
		({
			boxId,
			headLedgerId: 'led_conv',
			amountPaise: 12_000,
			paidTo: 'Bike courier rider',
			whatFor: 'Urgent saree to Jadavpur',
			billMediaId: null,
			gst: null,
			...patch,
		}) as never;

	it('checks the day’s cash to the payee, the open sheet and the bill before paying', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		expect(await s.petty.check(till.id, '', 12_000, cashier, DAY)).toEqual({
			paidTodayPaise: 0,
			limitPaise: 1_000_000,
			withinLimit: true,
			sheetOpen: false,
			openedAt: null,
			billNeeded: false,
			billOverPaise: 50_000,
			gstRates: [0, 0.1, 0.25, 1.5, 3, 5, 6, 18, 28, 40],
			creditBlocked: null,
		});
		await expect(s.petty.pay(pay(till.id), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'cash_sheet_not_open' },
		});
		await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		await expect(s.petty.pay(pay(till.id, { amountPaise: 60_000 }), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'bill_photo_required' },
		});
		// A photo that isn't in the media library is no bill.
		await expect(
			s.petty.pay(pay(till.id, { amountPaise: 60_000, billMediaId: 'med_gone' }), cashier, DAY),
		).rejects.toMatchObject({
			response: { message: 'bill_not_found' },
		});
		// Enough in the till for it: what stops the payment is the limit for one person in a day.
		await sale(s, till, 2_000_000);
		await expect(
			s.petty.pay(pay(till.id, { amountPaise: 1_000_100, billMediaId: 'med_bill' }), cashier, DAY),
		).rejects.toMatchObject({
			response: {
				message: 'cash_payment_over_limit',
				issues: [{ params: { limitINR: 10_000, totalINR: 10_001 } }],
			},
		});
		await expect(s.petty.pay(pay(till.id, { headLedgerId: 'led_old_head' }), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'not_a_petty_head' },
		});
		// The till closed between the checks and the payment.
		const real = s.repo.openSheet.bind(s.repo);
		vi.spyOn(s.repo, 'openSheet').mockImplementationOnce(real).mockResolvedValueOnce(null);
		await expect(s.petty.pay(pay(till.id), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'cash_sheet_not_open' },
		});
		const paid = await s.petty.pay(pay(till.id), cashier, DAY);
		expect(paid).toMatchObject({ headName: 'led_conv', gst: null });
		expect((await s.petty.check(till.id, 'bike courier rider', 1, cashier, DAY)).paidTodayPaise).toBe(12_000);
		const unlimited = setup({ limit: null });
		const u = await withBoxes(unlimited);
		expect((await unlimited.petty.check(u.till.id, 'x', 99_999_999, cashier, DAY)).withinLimit).toBe(true);
	});

	it('sends a bill with no GST on it, for a service we pay the GST on from anyone, to Expense bills (NB-09)', async () => {
		const list = starterTemplates('2026-12-24T00:00:00.000Z')
			.find((t) => t.code === 'RS-RCM')
			?.versions.at(-1);
		if (list?.content.kind !== 'taxRules') throw new Error('no reverse-charge list');
		const transport = list.content.entries.find((entry) => entry.key === 'goods_transport') as TaxRuleEntry;
		// The till's Conveyance head, given the role the transporter's entry posts to.
		const s = setup({ reverseCharge: [transport] });
		const head = s.ledger.chartNow.ledgers.find((ledger) => ledger.id === 'led_conv') as { roles?: string[] };
		const { till } = await withBoxes(s);
		await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		const paid = (ratePercent: number) =>
			s.petty.pay(
				pay(till.id, {
					amountPaise: 10_500,
					gst: {
						supplierGstin: '19AAAAA0000A1Z5',
						supplierName: 'Kolkata Carriers',
						billNumber: `KC/${ratePercent}`,
						billDate: '2026-11-23',
						ratePercent,
						showsOurGstin: true,
						credit: 'claim',
						creditReason: '',
					},
				}),
				cashier,
				DAY,
			);
		// The head holds no service on the list: an exempt bill goes on.
		expect((await paid(0)).gst).toMatchObject({ ratePercent: 0, cgstPaise: 0 });
		// Freight inward, or Courier charges, where a person as easily puts a transporter (R5-12).
		for (const role of ['freight_inward', 'courier_charges']) {
			head.roles = [role];
			await expect(paid(0)).rejects.toMatchObject({ response: { message: 'petty_reverse_charge_needs_bill' } });
		}
		// The transporter charged the GST: theirs to pay.
		expect((await paid(5)).gst).toMatchObject({ taxablePaise: 10_000, cgstPaise: 250, sgstPaise: 250 });
	});

	it('splits the tax on a GST bill by the State of the place where we have no registration', async () => {
		const s = setup();
		const { barasat } = await withBoxes(s);
		await s.cash.open({ boxId: barasat.id, count: notes(1), carryDifference: false }, manager, DAY);
		await sale(s, barasat, 100_000);
		const gstOf = async (supplierGstin: string) => {
			const paid = await s.petty.pay(
				pay(barasat.id, {
					amountPaise: 11_800,
					gst: {
						supplierGstin,
						supplierName: 'Paper House',
						billNumber: `PH/${supplierGstin}`,
						billDate: '2026-11-23',
						ratePercent: 18,
						showsOurGstin: false,
						credit: 'blocked',
						creditReason: '',
					},
					sameAgainReason: 'Two bills',
				}),
				manager,
				DAY,
			);
			return [paid.gst?.cgstPaise, paid.gst?.sgstPaise, paid.gst?.igstPaise];
		};
		expect(await gstOf('19AAAAA0000A1Z5')).toEqual([900, 900, 0]);
		expect(await gstOf('27AAAAA0000A1Z5')).toEqual([0, 0, 1_800]);
	});

	it('takes an exempt bill dated before we were registered: no GST on it fell on us then (NB-09)', async () => {
		const transport = starterTemplates('2026-12-24T00:00:00.000Z')
			.filter((t) => t.code === 'RS-RCM')
			.flatMap((t) => (t.versions.at(-1)?.content as { entries: TaxRuleEntry[] }).entries)
			.find((entry) => entry.key === 'goods_transport') as TaxRuleEntry;
		const s = setup({ reverseCharge: [transport] });
		const head = s.ledger.chartNow.ledgers.find((ledger) => ledger.id === 'led_conv') as { roles?: string[] };
		head.roles = ['freight_inward'];
		const { till } = await withBoxes(s);
		await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		const bill = (billDate: string) => ({
			supplierGstin: '19AAAAA0000A1Z5',
			supplierName: 'Kolkata Carriers',
			billNumber: `KC/${billDate}`,
			billDate,
			ratePercent: 0,
			showsOurGstin: true,
			credit: 'claim',
			creditReason: '',
		});
		await expect(s.petty.pay(pay(till.id, { gst: bill('2026-04-01') }), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'petty_reverse_charge_needs_bill' },
		});
		const before = await s.petty.pay(pay(till.id, { gst: bill('2026-03-31') }), cashier, DAY);
		expect(before.gst).toMatchObject({ ratePercent: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 });
	});

	it('says whether the head’s input tax is usually blocked, and pays nothing without its checks', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		const check = (of?: { headLedgerId?: string }) => s.petty.check(till.id, 'Rider', 1_000, cashier, DAY, of);
		expect((await check()).creditBlocked).toBeNull();
		expect((await check({ headLedgerId: 'led_conv' })).creditBlocked).toBeNull();
		Object.assign(s.petty, { billRegister: null });
		await expect(s.petty.pay(pay(till.id), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'bill_register_unavailable' },
		});
		Object.assign(s.petty, { cashPayments: null });
		await expect(check()).rejects.toMatchObject({ response: { message: 'cash_limit_unavailable' } });
		expect(s.repo.pettyRows).toEqual([]);
	});

	it('names the cash a payment leaves, what it may be answered with, and nothing where no limit is in force', async () => {
		const s = setup();
		const { till, barasat } = await withBoxes(s);
		expect(await s.payments.leaves(null, cashier)).toEqual({ role: 'cash' });
		expect(await s.payments.leaves(till.ledgerId, cashier)).toEqual({ id: till.ledgerId });
		await expect(s.payments.leaves('led_hdfc', cashier)).rejects.toMatchObject({
			response: { message: 'payment_needs_a_cash_ledger' },
		});
		// Marked as the box's, so the screen says to choose another box, not that the record is out of reach.
		await expect(s.payments.leaves(till.ledgerId, far)).rejects.toMatchObject({
			status: 403,
			response: { message: 'location_out_of_scope', issues: [{ params: { cashBox: 1 } }] },
		});
		expect(await s.payments.leaves(barasat.ledgerId, far)).toEqual({ id: barasat.ledgerId });
		// Cash in hand that is no box belongs to no location.
		s.ledger.chartNow.ledgers.push({
			...(s.ledger.chartNow.ledgers[0] as object),
			id: 'led_safe',
			groupId: 'g_cash',
		} as never);
		expect(await s.payments.leaves('led_safe', far)).toEqual({ id: 'led_safe' });

		const offered = await s.payments.choices({ day: '2026-11-23', totalINR: 12_000 });
		expect(offered.limitINR).toBe(10_000);
		expect(offered.exceptions.length).toBeGreaterThan(0);
		for (const exception of offered.exceptions)
			expect(CASH_EXCEPTIONS.entries).toContainEqual(expect.objectContaining(exception));

		const paid = (services: ReturnType<typeof setup>) =>
			services.payments.answerFor(
				{
					day: '2026-11-23',
					to: { supplierId: null, name: 'Rider' },
					cashINR: 12_000,
					pick: CASH_NOT_DEDUCTIBLE,
					by: 'adm_priya',
					at: AT,
				},
				{} as never,
			);
		const answer = await paid(s);
		expect(answer).toMatchObject({ exception: null, limitINR: 10_000, paidBeforeINR: 0 });
		// The edit log keeps the answer in words, and nothing for a payment within the limit.
		expect(overLimitFacts(answer)).toEqual({ cashLimitINR: 10_000, cashOverLimit: CASH_NOT_DEDUCTIBLE });
		expect(overLimitFacts(null)).toEqual({});
		expect(await paid(setup({ limit: null }))).toBeNull();
	});

	it('takes input GST from a GST bill with our GSTIN, within the State or across', async () => {
		const s = setup();
		const { till, barasat } = await withBoxes(s);
		await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		const bill = (gstin: string) => ({
			supplierGstin: gstin,
			supplierName: 'Paper House',
			billNumber: 'PH/88',
			billDate: '2026-11-23',
			ratePercent: 18,
			showsOurGstin: true,
			credit: 'claim',
			creditReason: '',
		});
		const within = await s.petty.pay(
			pay(till.id, { amountPaise: 11_800, gst: bill('19AAAAA0000A1Z5') }),
			cashier,
			DAY,
		);
		expect(within.gst).toMatchObject({ taxablePaise: 10_000, cgstPaise: 900, sgstPaise: 900, igstPaise: 0 });
		expect(s.ledger.balance('led_icgst')).toBe(900);
		const across = await s.petty.pay(
			pay(till.id, { amountPaise: 11_800, gst: bill('27AAAAA0000A1Z5') }),
			cashier,
			DAY,
		);
		expect(across.gst?.igstPaise).toBe(1_800);
		// Audit A-71: without our GSTIN on the bill nothing is claimed, and tax not claimed stays in the expense.
		await expect(
			s.petty.pay(
				pay(till.id, { amountPaise: 11_800, gst: { ...bill('19AAAAA0000A1Z5'), showsOurGstin: false } }),
				cashier,
				DAY,
			),
		).rejects.toMatchObject({ response: { message: 'petty_claim_needs_our_gstin_on_bill' } });
		const head = s.ledger.balance('led_conv');
		const blocked = await s.petty.pay(
			pay(till.id, {
				amountPaise: 11_800,
				gst: { ...bill('19AAAAA0000A1Z5'), showsOurGstin: false, credit: 'blocked' },
			}),
			cashier,
			DAY,
		);
		expect(blocked.gst).toMatchObject({ credit: 'blocked', cgstPaise: 900, sgstPaise: 900 });
		expect(s.ledger.balance('led_conv') - head).toBe(11_800);
		expect(s.ledger.balance('led_icgst')).toBe(900);
		await s.cash.open({ boxId: barasat.id, count: notes(1), carryDifference: false }, manager, DAY);
		await expect(
			s.petty.pay(pay(barasat.id, { gst: bill('19AAAAA0000A1Z5') }), manager, DAY),
		).rejects.toMatchObject({
			response: { message: 'petty_gst_needs_our_gstin' },
		});
		s.repo.boxMap.set(barasat.id, { ...barasat, locationId: 'loc_nowhere' });
		await expect(
			s.petty.pay(pay(barasat.id, { gst: bill('19AAAAA0000A1Z5') }), manager, DAY),
		).rejects.toMatchObject({
			response: { message: 'petty_gst_needs_our_gstin' },
		});
		// Owner lock: the bill's rate must be one RS-GST puts in force on its date (12% ended on 21 Sep 2025).
		await expect(
			s.petty.pay(
				pay(till.id, { amountPaise: 11_200, gst: { ...bill('19AAAAA0000A1Z5'), ratePercent: 12 } }),
				cashier,
				DAY,
			),
		).rejects.toMatchObject({
			response: {
				issues: [
					{
						code: 'gst_rate_not_in_force',
						path: 'gst.ratePercent',
						message: expect.stringContaining("12% isn't a GST rate on 2026-11-23"),
					},
				],
			},
		});
	});

	it('pays one person the same amount twice in a day only with a reason, when no supplier bill is named', async () => {
		const s = setup();
		const { till } = await withBoxes(s);
		await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		const first = await s.petty.pay(pay(till.id), cashier, DAY);
		// The same press again pays nothing, and names the payment already made.
		await expect(s.petty.pay(pay(till.id), cashier, DAY)).rejects.toMatchObject({
			response: { issues: [{ code: 'petty_same_payment', params: { number: first.number } }] },
		});
		expect(s.repo.pettyRows).toHaveLength(1);
		await s.petty.pay(pay(till.id, { sameAgainReason: 'A second cab, for the return trip' }), cashier, DAY);
		expect(s.repo.pettyRows).toHaveLength(2);
	});

	it('lists petty expenses with box and payer names, at the person’s boxes', async () => {
		const s = setup();
		const { till, barasat } = await withBoxes(s);
		await s.cash.open({ boxId: till.id, count: notes(4), carryDifference: false }, cashier, DAY);
		await sale(s, till, 100_000);
		await sale(s, barasat, 100_000);
		await s.cash.open({ boxId: barasat.id, count: notes(1), carryDifference: false }, far, DAY);
		await s.petty.pay(pay(till.id), cashier, DAY);
		// The same payee and amount again that day, from another box: paid with the reason.
		await s.petty.pay(pay(barasat.id, { sameAgainReason: 'Two shops, two tea orders' }), far, DAY);
		const query = { from: '2026-11-01', to: '2026-11-30', boxId: null, search: '', page: 1, pageSize: 25 };
		const all = await s.petty.list(query, manager);
		expect(all.items.map((p) => [p.boxName, p.byName])).toEqual([
			['Counter till', 'Priya Sen'],
			['Barasat till', 'Far Away'],
		]);
		expect((await s.petty.list(query, far)).items.map((p) => p.boxName)).toEqual(['Barasat till']);
		expect((await s.petty.list({ ...query, boxId: till.id }, manager)).items).toHaveLength(1);
		s.repo.boxMap.delete(till.id);
		expect((await s.petty.list(query, manager)).items[0]?.boxName).toBe('');
	});

	it('refills a fixed float from a bank, back to its amount, with what was spent by head', async () => {
		const s = setup();
		const { till, petty } = await withBoxes(s);
		await expect(s.petty.refillPreview(till.id, manager)).rejects.toMatchObject({
			response: { message: 'not_a_fixed_float' },
		});
		await expect(
			s.petty.refill(till.id, { fromLedgerId: 'led_hdfc', amountPaise: 1 }, manager, DAY),
		).rejects.toMatchObject({
			response: { message: 'not_a_fixed_float' },
		});
		await s.cash.open({ boxId: petty.id, count: notes(0), carryDifference: false }, manager, DAY);
		await s.petty.refill(petty.id, { fromLedgerId: 'led_hdfc', amountPaise: 500_000 }, manager, DAY);
		await s.petty.pay(pay(petty.id, { headLedgerId: 'led_ref', amountPaise: 14_200 }), manager, DAY);
		await s.petty.pay(pay(petty.id, { amountPaise: 10_400 }), manager, DAY);
		const preview = await s.petty.refillPreview(petty.id, manager);
		expect(preview).toMatchObject({ spentPaise: 24_600, refillPaise: 24_600 });
		expect(preview.heads.map((h) => h.headLedgerId)).toEqual(['led_ref', 'led_conv']);
		await expect(
			s.petty.refill(petty.id, { fromLedgerId: 'led_ref', amountPaise: 24_600 }, manager, DAY),
		).rejects.toMatchObject({
			response: { message: 'cash_move_needs_bank' },
		});
		const after = await s.petty.refill(petty.id, { fromLedgerId: 'led_hdfc', amountPaise: 24_600 }, manager, DAY);
		expect(after).toMatchObject({ spentPaise: 0, refillPaise: 0 });
		expect(s.ledger.balance(petty.ledgerId)).toBe(500_000);
	});
});

describe('expense claims (O12)', () => {
	const claim = (patch: Record<string, unknown> = {}) =>
		({
			staffUserId: null,
			locationId: 'loc_gar',
			headLedgerId: 'led_conv',
			amountPaise: 45_000,
			whatFor: 'Auto to Barasat',
			billMediaId: null,
			spentOn: '2026-11-21',
			...patch,
		}) as never;
	const decide = (patch: Record<string, unknown>) =>
		({ decision: 'approve', payBoxId: null, bankLedgerId: null, version: 0, ...patch }) as never;

	it('takes a claim for oneself, or from a manager for someone else, and refuses what can’t be claimed', async () => {
		const s = setup();
		await withBoxes(s);
		const mine = await s.claims.create(claim(), cashier, DAY);
		expect(mine).toMatchObject({
			number: 'EC/26-27/000001',
			staffName: 'Priya Sen',
			status: 'waiting',
			billName: null,
		});
		const forRahul = await s.claims.create(
			claim({ staffUserId: 'adm_rahul', amountPaise: 60_000, billMediaId: 'med_bill' }),
			manager,
			DAY,
		);
		expect(forRahul).toMatchObject({ staffName: 'Rahul Das', billName: 'auto-receipt', createdBy: 'adm_meera' });
		await expect(s.claims.create(claim(), far, DAY)).rejects.toMatchObject({
			response: { message: 'location_out_of_scope' },
		});
		await expect(s.claims.create(claim(), undefined, DAY)).rejects.toMatchObject({
			response: { message: 'staff_unknown' },
		});
		await expect(s.claims.create(claim({ staffUserId: 'adm_rahul' }), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'claim_for_another' },
		});
		await expect(s.claims.create(claim({ staffUserId: 'adm_nobody' }), manager, DAY)).rejects.toMatchObject({
			response: { message: 'staff_unknown' },
		});
		await expect(s.claims.create(claim({ headLedgerId: 'led_hdfc' }), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'not_a_petty_head' },
		});
		await expect(s.claims.create(claim({ amountPaise: 60_000 }), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'bill_photo_required' },
		});
		await expect(s.claims.create(claim({ billMediaId: 'med_gone' }), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'bill_not_found' },
		});
		expect((await s.claims.get(mine.id, manager)).locationName).toBe('Gariahat store');
		await expect(s.claims.get('ec_gone', manager)).rejects.toMatchObject({
			response: { message: 'expense_claim_not_found' },
		});
		await expect(s.claims.get(mine.id, far)).rejects.toMatchObject({
			response: { message: 'location_out_of_scope' },
		});
		s.repo.claimMap.set('ec_odd', { ...mine, id: 'ec_odd', locationId: 'loc_gone' });
		expect((await s.claims.get('ec_odd', manager)).locationName).toBe('');
	});

	it('takes a spend older than the claim limit from a manager only, for somebody else, with why it is late', async () => {
		// 90 days before 23 November 2026.
		const [limit, older] = ['2026-08-25', '2026-08-24'];
		const s = setup({ dates: dateRulesOver() });
		await withBoxes(s);
		const lateReason = 'On leave after the accident';
		const tooOld = {
			code: 'date_past_claim_limit',
			path: 'spentOn',
			field: 'expenseClaim.spentOn',
			sent: older,
			first: limit,
			last: '2026-11-23',
		};
		// Nobody claims an older day for themself, a manager neither, whatever is written beside it.
		for (const [person, patch] of [
			[cashier, {}],
			[cashier, { lateReason }],
			[manager, { lateReason }],
			[manager, { staffUserId: 'adm_meera', lateReason }],
		] as const)
			expect(await refusedDay(s.claims.create(claim({ spentOn: older, ...patch }), person, DAY))).toEqual(tooOld);
		const forRahul = (patch: Record<string, unknown>) =>
			s.claims.create(claim({ staffUserId: 'adm_rahul', ...patch }), manager, DAY);
		await expect(forRahul({ spentOn: older, lateReason: null })).rejects.toMatchObject({
			response: { message: 'claim_late_reason_required' },
		});
		expect(await refusedDay(forRahul({ spentOn: '2026-11-24', lateReason }))).toMatchObject({
			code: 'date_after_today',
		});
		expect(s.repo.claimMap.size).toBe(0);

		const late = await forRahul({ spentOn: older, lateReason });
		expect(s.repo.claimMap.get(late.id)).toMatchObject({ staffName: 'Rahul Das', spentOn: older, lateReason });
		expect(s.logged.at(-1)).toContainEqual(expect.objectContaining({ number: late.number, lateReason }));
		// A reason nobody asked for isn't kept: the limit's own day is in time.
		expect(await forRahul({ spentOn: limit, lateReason })).not.toHaveProperty('lateReason');
		expect(await s.claims.create(claim({ spentOn: limit }), cashier, DAY)).not.toHaveProperty('lateReason');
	});

	it('leaves a claim entered for somebody else to another person than the one who entered it', async () => {
		const s = setup();
		await withBoxes(s);
		const one = await s.claims.create(claim({ staffUserId: 'adm_rahul' }), manager, DAY);
		const saved = s.repo.claimMap.get(one.id);
		for (const write of [decide({ payBack: 'salary' }), { decision: 'reject', reason: 'No bill', version: 0 }])
			await expect(s.claims.decide(one.id, write as never, manager, DAY)).rejects.toMatchObject({
				status: 403,
				response: { message: 'claim_filed_approval' },
			});
		expect(s.repo.claimMap.get(one.id)).toEqual(saved);
		const banked = await s.claims.decide(
			one.id,
			decide({ payBack: 'bank', bankLedgerId: 'led_hdfc' }),
			{ ...(manager as object), userId: 'adm_rahima' } as never,
			DAY,
		);
		expect(banked).toMatchObject({ status: 'paid', decidedBy: 'adm_rahima', createdBy: 'adm_meera' });
		// An Administrator has nobody above them to ask.
		const two = await s.claims.create(claim({ staffUserId: 'adm_rahul' }), owner, DAY);
		const reject = { decision: 'reject', reason: 'No bill', version: 0 } as const;
		expect(await s.claims.decide(two.id, reject, owner, DAY)).toMatchObject({ status: 'rejected' });
	});

	it('approves with the salary, from petty cash or by bank, and rejects with a reason', async () => {
		const s = setup();
		const { petty } = await withBoxes(s);
		const one = await s.claims.create(claim(), cashier, DAY);
		await expect(s.claims.decide(one.id, decide({ payBack: 'salary' }), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'claim_own_approval' },
		});
		const salary = await s.claims.decide(one.id, decide({ payBack: 'salary' }), manager, DAY);
		expect(salary).toMatchObject({ status: 'approved', payrollMonth: '2026-11', payBack: 'salary' });
		expect(s.ledger.balance('led_emp')).toBe(-45_000);
		await expect(
			s.claims.decide(one.id, decide({ payBack: 'salary', version: 1 }), manager, DAY),
		).rejects.toMatchObject({
			response: { message: 'expense_claim_decided' },
		});
		const two = await s.claims.create(claim(), cashier, DAY);
		await expect(s.claims.decide(two.id, decide({ payBack: 'petty' }), manager, DAY)).rejects.toMatchObject({
			response: { message: 'claim_needs_a_box' },
		});
		await expect(
			s.claims.decide(two.id, decide({ payBack: 'petty', payBoxId: petty.id }), manager, DAY),
		).rejects.toMatchObject({
			response: { message: 'cash_sheet_not_open' },
		});
		await s.cash.open({ boxId: petty.id, count: notes(0), carryDifference: false }, manager, DAY);
		await sale(s, petty, 45_000, 'pettyRefill');
		const paid = await s.claims.decide(two.id, decide({ payBack: 'petty', payBoxId: petty.id }), manager, DAY);
		expect(paid).toMatchObject({ status: 'paid', payBoxId: petty.id, bankLedgerId: null });
		expect(s.repo.lines.at(-1)).toMatchObject({ kind: 'claim_paid', outPaise: 45_000 });
		const three = await s.claims.create(claim(), cashier, DAY);
		await expect(
			s.claims.decide(three.id, decide({ payBack: 'bank', bankLedgerId: 'led_ref' }), manager, DAY),
		).rejects.toMatchObject({
			response: { message: 'cash_move_needs_bank' },
		});
		await expect(s.claims.decide(three.id, decide({ payBack: 'bank' }), manager, DAY)).rejects.toMatchObject({
			response: { message: 'cash_move_needs_bank' },
		});
		const banked = await s.claims.decide(
			three.id,
			decide({ payBack: 'bank', bankLedgerId: 'led_hdfc' }),
			owner,
			DAY,
		);
		expect(banked).toMatchObject({ status: 'paid', bankLedgerId: 'led_hdfc' });
		const four = await s.claims.create(claim(), cashier, DAY);
		const rejected = await s.claims.decide(
			four.id,
			{ decision: 'reject', reason: 'No bill', version: 0 },
			manager,
			DAY,
		);
		expect(rejected).toMatchObject({ status: 'rejected', rejectReason: 'No bill' });
		expect(s.logged.at(-1)?.[1]).toBe('cash.claim.reject');
	});

	describe('paid back with a salary', () => {
		const NOVEMBER = '2026-11';
		const DECEMBER = '2026-12';
		const priya = person('emp_priya', { userId: 'adm_priya' });
		const withPayroll = async () => {
			const staff = memoryStores([priya], [sheetOf(NOVEMBER, [priya]), sheetOf(DECEMBER, [priya])]);
			const s = setup({ staff });
			await withBoxes(s);
			const books = countedBooks([
				{ id: 'led_emp', groupId: 'g_prov', name: 'Staff reimbursements', roles: ['employee_payable'] },
			]);
			const more = [null, null, null, null, null, null, s.claims];
			const payroll = payrollDesk({ stores: staff, books, more });
			const row = async (month: string) => (await staff.runs.get(month))?.rows[0];
			const approved = async () => {
				const made = await s.claims.create(claim(), cashier, DAY);
				return s.claims.decide(made.id, decide({ payBack: 'salary' }), manager, DAY);
			};
			return { s, staff, books, payroll, row, approved };
		};

		it('is on one payslip beside the wages, cleared by its posting and paid back with it', async () => {
			const { s, books, payroll, row, approved } = await withPayroll();
			await payroll.prepare(NOVEMBER, LATER);
			const plain = await row(NOVEMBER);
			const one = await approved();
			expect(one).toMatchObject({ employeeId: 'emp_priya', payrollMonth: NOVEMBER, status: 'approved' });
			await payroll.prepare(NOVEMBER, LATER);
			const held = await row(NOVEMBER);
			expect(held?.claims).toEqual([
				{ claimId: one.id, number: one.number, headName: one.headName, locationId: 'loc_gar', paise: 45_000 },
			]);
			// Not wages: the gross, the tax and every deduction are as they were; only the net carries it.
			expect({ ...held, claims: undefined, netPaise: (held?.netPaise ?? 0) - 45_000 }).toEqual({
				...plain,
				claims: undefined,
			});
			// The next month's draft leaves out what this one holds.
			await payroll.prepare(DECEMBER, LATER);
			expect((await row(DECEMBER))?.claims).toBeUndefined();

			await step(payroll, NOVEMBER, 'approved');
			expect(await s.repo.claim(one.id)).toMatchObject({ status: 'approved', payrollMonth: NOVEMBER });
			// Taken by the run: no other way of paying it back is left.
			await expect(
				s.claims.decide(
					one.id,
					decide({ payBack: 'bank', bankLedgerId: 'led_hdfc', version: 2 }),
					manager,
					DAY,
				),
			).rejects.toMatchObject({ response: { message: 'expense_claim_decided' } });
			await step(payroll, NOVEMBER, 'posted');
			expect(books.balance('led_emp')).toBe(45_000);
			const posted = books.entries.get(`payroll:${NOVEMBER}`);
			const total = (side: 'debitPaise' | 'creditPaise') =>
				(posted?.lines ?? []).reduce((sum, line) => sum + (line[side] ?? 0), 0);
			expect(total('debitPaise')).toBe(total('creditPaise'));

			// Undone and posted again it is still the same run's, and still cleared once.
			const version = (await payroll.getRun(NOVEMBER))?.version ?? 0;
			await payroll.undoPosting(NOVEMBER, { reason: 'wrong day', version }, HEAD, LATER);
			expect(books.balance('led_emp')).toBe(0);
			await step(payroll, NOVEMBER, 'posted');
			expect(books.balance('led_emp')).toBe(45_000);
			const paid = await step(payroll, NOVEMBER, 'paid');
			expect(await s.repo.claim(one.id)).toMatchObject({ status: 'paid', paymentVoucherId: paid.payVoucherId });
			expect(books.balance('led_salary_payable')).toBe(0);
		});

		it('goes with the next month once this month is approved, and never with a draft made before it', async () => {
			const { payroll, row, approved } = await withPayroll();
			await payroll.prepare(NOVEMBER, LATER);
			await step(payroll, NOVEMBER, 'approved');
			await payroll.prepare(DECEMBER, LATER);
			const one = await approved();
			await expect(step(payroll, DECEMBER, 'approved')).rejects.toMatchObject({
				response: { message: 'payroll_prepare_again' },
			});
			await payroll.prepare(DECEMBER, LATER);
			expect((await row(DECEMBER))?.claims?.map((c) => c.claimId)).toEqual([one.id]);
			await step(payroll, DECEMBER, 'approved');
		});

		it('paid back another way while a draft holds it: paid once, and the draft is prepared again', async () => {
			const { s, payroll, row, approved } = await withPayroll();
			const one = await approved();
			await payroll.prepare(NOVEMBER, LATER);
			const bank = decide({ payBack: 'bank', bankLedgerId: 'led_hdfc', version: one.version });
			const paid = await s.claims.decide(one.id, bank, manager, DAY);
			expect(paid).toMatchObject({ status: 'paid', payBack: 'bank', payrollMonth: null, employeeId: null });
			await expect(s.claims.decide(one.id, bank, manager, DAY)).rejects.toMatchObject({
				response: { message: 'expense_claim_decided' },
			});
			await expect(step(payroll, NOVEMBER, 'approved')).rejects.toMatchObject({
				response: { message: 'payroll_prepare_again' },
			});
			await payroll.prepare(NOVEMBER, LATER);
			expect((await row(NOVEMBER))?.claims).toBeUndefined();
		});

		it('is refused for a login that is no employee’s, and for someone who has left', async () => {
			const s = setup();
			await withBoxes(s);
			const refused = async (staffUserId: string) => {
				const made = await s.claims.create(claim({ staffUserId }), manager, DAY);
				return s.claims.decide(made.id, decide({ payBack: 'salary' }), owner, DAY).catch((e) => e.message);
			};
			expect(await refused('adm_far')).toBe('claim_staff_has_no_employee');
			expect(await refused('adm_meera')).toBe('claim_staff_has_left');
		});
	});

	it('counts the cash of someone who is no employee by their name, and pays nothing without that check (A-70)', async () => {
		const s = setup({ limit: 400 });
		const { petty } = await withBoxes(s);
		await s.cash.open({ boxId: petty.id, count: notes(0), carryDifference: false }, manager, DAY);
		await sale(s, petty, 90_000, 'pettyRefill');
		const one = await s.claims.create(claim({ staffUserId: 'adm_far' }), manager, DAY);
		const pay = (over: object = {}) =>
			s.claims.decide(one.id, decide({ payBack: 'petty', payBoxId: petty.id, ...over }), owner, DAY);
		await expect(pay()).rejects.toMatchObject({
			response: {
				message: 'cash_payment_over_limit',
				issues: [{ params: { payee: 'Far Away', limitINR: 400, totalINR: 450 } }],
			},
		});
		const payments = s.payments;
		Object.assign(s.claims, { payments: null });
		await expect(pay()).rejects.toMatchObject({ response: { message: 'cash_payments_unavailable' } });
		Object.assign(s.claims, { payments });
		const paid = await pay({ cashOverLimit: CASH_NOT_DEDUCTIBLE });
		expect(paid).toMatchObject({ status: 'paid', cashOverLimit: { exception: null, limitINR: 400 } });
		// A photo can't be checked against the papers already taken: no claim is made.
		Object.assign(s.claims, { billRegister: null });
		await expect(s.claims.create(claim(), cashier, DAY)).rejects.toMatchObject({
			response: { message: 'bill_register_unavailable' },
		});
		expect(s.repo.claimMap.size).toBe(1);
	});

	it('goes with one payroll run only: another amount, employee or run is refused, and nothing changes', async () => {
		const s = setup();
		await withBoxes(s);
		const made = await s.claims.create(claim(), cashier, DAY);
		const one = await s.claims.decide(made.id, decide({ payBack: 'salary' }), manager, DAY);
		const run = (over: { employeeId?: string; paise?: number; id?: string } = {}) =>
			({
				id: over.id ?? 'run_nov',
				month: '2026-11',
				rows: [
					{ employeeId: 'emp_none' },
					{
						employeeId: over.employeeId ?? 'emp_priya',
						claims: [{ claimId: one.id, paise: over.paise ?? 45_000 }],
					},
				],
			}) as never;
		const now = {} as never;
		await expect(s.claims.takenByRun(run({ paise: 44_900 }), now)).rejects.toThrow('expense_claim_changed');
		await expect(s.claims.takenByRun(run({ employeeId: 'emp_rahul' }), now)).rejects.toThrow(
			'expense_claim_changed',
		);
		await expect(s.claims.paidByRun(run(), 'jv_9', AT, now)).rejects.toThrow('expense_claim_changed');
		expect(await s.repo.claim(one.id)).toEqual(one);
		await s.claims.takenByRun(run(), now);
		await expect(s.claims.takenByRun(run({ id: 'run_dec' }), now)).rejects.toThrow('expense_claim_changed');
		await expect(s.claims.paidByRun(run({ id: 'run_dec' }), 'jv_9', AT, now)).rejects.toThrow(
			'expense_claim_changed',
		);
		await s.claims.paidByRun(run(), 'jv_9', AT, now);
		expect(await s.repo.claim(one.id)).toMatchObject({
			status: 'paid',
			payrollRunId: 'run_nov',
			paymentVoucherId: 'jv_9',
			paidAt: AT,
		});
	});

	it('says so when someone decided first, passes other failures on, and lists claims where the person works', async () => {
		const s = setup();
		await withBoxes(s);
		const one = await s.claims.create(claim(), cashier, DAY);
		await expect(
			s.claims.decide(one.id, { decision: 'reject', reason: 'x', version: 5 }, manager, DAY),
		).rejects.toMatchObject({
			response: { message: 'expense_claim_changed' },
		});
		vi.spyOn(s.repo, 'saveClaim').mockRejectedValueOnce(new Error('disk full'));
		await expect(
			s.claims.decide(one.id, { decision: 'reject', reason: 'x', version: 0 }, manager, DAY),
		).rejects.toThrow('disk full');
		await s.repo.insertClaim({ ...one, id: 'ec_bar', locationId: 'loc_bar' });
		await s.repo.insertClaim({ ...one, id: 'ec_gone', locationId: 'loc_gone' });
		const query = { from: '2026-11-01', to: '2026-11-30', chip: 'all' as const, search: '', page: 1, pageSize: 25 };
		expect((await s.claims.list(query, manager)).items.map((c) => c.locationName)).toEqual([
			'Gariahat store',
			'Barasat warehouse',
			'',
		]);
		expect((await s.claims.list(query, far)).items.map((c) => c.id)).toEqual(['ec_bar']);
	});
});

describe('the hourly sweep and the chart helpers', () => {
	afterEach(() => vi.unstubAllEnvs());

	it('registers the hourly suspense release under the cash-suspense lease, and says how much it let go', async () => {
		const s = setup();
		const release = vi.spyOn(s.cash, 'releaseSuspense').mockResolvedValue({ released: 2, failed: [] });
		const jobs = { register: vi.fn() };
		Object.assign(s.cash, { jobs });
		s.cash.onModuleInit();
		const job = jobs.register.mock.calls[0]?.[0] as JobDefinition;
		expect(job).toMatchObject({ name: 'cash-suspense', every: CASH_SWEEP_MS });
		await expect(job.run({} as never)).resolves.toBe('2 released to other income');
		release.mockRejectedValueOnce(new Error('down'));
		await expect(job.run({} as never)).rejects.toThrow('down');
		// A sheet that stays makes the round a failed one, and the run's line names it.
		release.mockResolvedValueOnce({ released: 1, failed: ['Till, 2026-11-23: accounts_month_locked'] });
		await expect(job.run({} as never)).rejects.toThrow(
			'1 released to other income; not released: Till, 2026-11-23: accounts_month_locked',
		);
	});

	it('finds cash, banks and heads by the roles their groups play, never looping on a bad chart', () => {
		const chart = cashChart();
		expect(cashGroup(chart)?.id).toBe('g_cash');
		expect(isBank(chart, 'led_od')).toBe(true);
		expect(isBank(chart, 'led_ref')).toBe(false);
		expect(groupPlays(chart.groups, 'g_missing', 'bank_accounts')).toBe(false);
		const loop = [
			{ id: 'a', parentId: 'b', systemKey: null, roles: [] },
			{ id: 'b', parentId: 'a', systemKey: null, roles: [] },
		] as never;
		expect(groupPlays(loop, 'a', 'cash_in_hand')).toBe(false);
		expect(cashGroup({ groups: [], ledgers: [] } as never)).toBeNull();
		expect(personName(null)).toBeNull();
		expect(personName({ username: 'meera' })).toBe('meera');
		expect(stateOf('19ABCDE1234F1Z5')).toBe('19');
	});
});
