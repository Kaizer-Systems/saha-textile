import {
	CommissionRuleSetBody,
	type Attendance,
	type CommissionEntry,
	type CommissionException,
	type CommissionNode,
	type CommissionRuleSetBodyInput,
	type CommissionRuleSetVersion,
	type CommissionSettings,
	type CreditNote,
	type Employee,
	type Order,
	type PayrollRun,
	type TaxInvoice,
} from '@saha-textile/contracts';
import { monthEnd } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { CommissionEntriesService } from '../src/commission/commission-entries.service';
import { CommissionPayrollService } from '../src/commission/commission-payroll.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';

/**
 * A counter bill whose salesman was changed, and a credit note on it that is undone (cancelled, or by a debit note).
 * The commission that comes back is the present salesman's: they earn what the bill earns now, and the salesman before
 * them gets nothing back. Each case is worked by hand first: every entry, what the next payroll pays and takes, and the
 * books (the expense, and "Commission payable — on hold").
 *
 * The bill: two cotton sarees of ₹1,000 taxable each, sold on 2 Nov 2026 by Asha Roy. Her shop's rule set gives 5%:
 * ₹50 a saree, due on 9 Nov when the return window of 7 days has ended. Bijoy Das takes the bill over.
 */

const SHOP = 'loc_mad';
const SALE = '2026-11-02';
const ASHA = 'emp_asha';
const BIJOY = 'emp_bijoy';

const percent = (id: string, value: number): CommissionNode => ({
	kind: 'result',
	id,
	result: { kind: 'percent', percent: value, pay: { after: 'saleMonth' } },
});
const flat = (value: number, over: Partial<CommissionRuleSetBodyInput> = {}) =>
	CommissionRuleSetBody.parse({ steps: [{ id: 'each', node: percent('rate', value) }], ...over });
/** 1% while the bill is under ₹2,000, 2% from there: a piece that comes back changes the rate of the others. */
const BY_BILL = CommissionRuleSetBody.parse({
	steps: [
		{
			id: 'each',
			node: {
				kind: 'bands',
				id: 'by-bill',
				field: 'bill.value',
				bands: [
					{ id: 'small', from: 0, to: 2_000, then: percent('one', 1) },
					{ id: 'large', from: 2_000, to: null, then: percent('two', 2) },
				],
				otherwise: null,
			},
		},
	],
});
const version = (ruleSetId: string, body: CommissionRuleSetBody, over: Partial<CommissionRuleSetVersion> = {}) => ({
	ruleSetId,
	version: 1,
	body,
	activatedAt: '2026-04-01T00:00:00.000Z',
	activatedBy: null,
	acceptedChanges: [],
	...over,
});

const person = (id: string, name: string, over: Partial<Employee> = {}): Employee => ({
	id,
	name,
	code: id.slice(4).toUpperCase(),
	designation: 'Sales',
	department: 'Shop floor',
	userId: null,
	locationId: SHOP,
	joinedOn: '2025-04-01',
	leftOn: null,
	pan: '',
	aadhaar: '',
	uan: '',
	esiNumber: '',
	ptState: '19',
	taxRegime: 'new',
	dateOfBirth: null,
	taxDeclarations: [],
	bankAccount: '',
	ifsc: '',
	pfOn: true,
	esiOn: true,
	structure: { basic: 9_000, da: 0, hra: 0, special: 9_000, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: '2026-04-01T00:00:00.000Z',
	updatedAt: '2026-04-01T00:00:00.000Z',
	version: 0,
	...over,
});

/** A line of the bill: its id, how many pieces, and the taxable value of one. */
type Goods = Array<[lineId: string, pieces: number, eachINR: number]>;
const COTTON: Goods = [['cotton', 2, 1_000]];

interface Options {
	goods?: Goods;
	/** Whether commission was on when the bill was made. */
	on?: boolean;
	asha?: Partial<Employee>;
	bijoy?: Partial<Employee>;
	/** The shop's rule set at the sale; 5% when not said. */
	rules?: CommissionRuleSetBody;
	/** Bijoy's own rule set, or none at all ("no commission"). */
	bijoyRules?: CommissionRuleSetBody | 'none';
}

const ca = { userId: 'adm_ca', permissions: ['payroll.approve', 'payroll.post'] } as never;
const cashier = { userId: 'adm_1', permissions: ['order.edit'] } as never;
const on = (day: string) => new Date(`${day}T08:00:00.000Z`);

function shop(options: Options = {}) {
	const goods = options.goods ?? COTTON;
	const staff = new Map(
		[person(ASHA, 'Asha Roy', options.asha), person(BIJOY, 'Bijoy Das', options.bijoy)].map((e) => [e.id, e]),
	);
	const versions: CommissionRuleSetVersion[] = [version('crs_shop', options.rules ?? flat(5))];
	const exceptions: CommissionException[] = [];
	if (options.bijoyRules) {
		const own = options.bijoyRules !== 'none';
		if (options.bijoyRules !== 'none') versions.push(version('crs_bijoy', options.bijoyRules));
		exceptions.push({
			id: 'cex_1',
			target: { kind: 'employee', employeeId: BIJOY },
			locationId: null,
			choice: own ? { kind: 'ruleSet', ruleSetId: 'crs_bijoy' } : { kind: 'none' },
		} as unknown as CommissionException);
	}
	const settings: CommissionSettings = {
		enabled: true,
		switchedAt: null,
		switchedBy: null,
		shops: [{ locationId: SHOP, enabled: true, ruleSetId: 'crs_shop', since: null, updatedBy: null }],
		revision: 1,
		updatedBy: null,
	};

	/* the commission store, with the two rules the real one keeps: one entry per key, a save over the version read */
	const entries = new Map<string, CommissionEntry>();
	const repo = {
		getSettings: async () => settings,
		listExceptions: async () => exceptions,
		versionsOf: async (ids: readonly string[]) => versions.filter((v) => ids.includes(v.ruleSetId)),
		findRuleSet: async (id: string) => ({ id, name: `Rules ${id}` }),
		salesBetween: async () => 0,
		insertEntries: async (rows: readonly CommissionEntry[]) => {
			const keys = new Set([...entries.values()].map((e) => e.key));
			if (rows.some((row) => keys.has(row.key))) throw new Error('commission_entry_exists');
			for (const row of rows) entries.set(row.id, row);
		},
		saveEntry: async (entry: CommissionEntry, expectedVersion: number) => {
			if (entries.get(entry.id)?.version !== expectedVersion) return false;
			entries.set(entry.id, { ...entry, version: expectedVersion + 1 });
			return true;
		},
		entriesForOrder: async (orderId: string) => [...entries.values()].filter((e) => e.orderId === orderId),
		entriesFor: async (ids: readonly string[] | null) =>
			[...entries.values()].filter((e) => !ids || ids.includes(e.employeeId)),
	};

	/* the books: a key posts once, and each ledger's balance is debit less credit, in paise */
	const ledgers = [
		{ id: 'led_tds', groupId: 'g_cl', name: 'TDS payable', roles: ['tds_payable'], active: true },
		{ id: 'led_advance', groupId: 'g_cl', name: 'Staff advances', roles: ['staff_advance'], active: true },
	];
	type Voucher = {
		idempotencyKey: string;
		lines: Array<{ ledger: { id: string }; debitPaise?: number; creditPaise?: number }>;
	};
	const posted: Voucher[] = [];
	const net = (lines: Voucher['lines']) => lines.reduce((s, l) => s + (l.debitPaise ?? 0) - (l.creditPaise ?? 0), 0);
	const ledger = {
		chart: async () => ({
			groups: ['indirect_expenses', 'provisions', 'duties_and_taxes', 'current_liabilities'].map((systemKey) => ({
				id: `g_${systemKey}`,
				systemKey,
			})),
			ledgers,
		}),
		addLedger: async (
			write: { name: string; groupId: string },
			_by: string | null,
			roles: readonly string[] = [],
		) => {
			const made = { id: `led_${ledgers.length}`, ...write, roles: [...roles], active: true };
			ledgers.push(made);
			return made;
		},
		saveLedger: async () => undefined,
		voucherByKey: async () => null,
		post: async (request: Voucher) => {
			expect(net(request.lines), request.idempotencyKey).toBe(0);
			if (!posted.some((p) => p.idempotencyKey === request.idempotencyKey)) posted.push(request);
			return { id: `jv_${request.idempotencyKey}` };
		},
	};
	const balance = (name: string) => {
		const id = ledgers.find((l) => l.name === name)?.id;
		return net(posted.flatMap((p) => p.lines).filter((l) => l.ledger.id === id)) / 100;
	};

	/* the bill */
	let order = {
		id: 'ord_1',
		orderNumber: 'ST-2611-000001',
		channel: 'counter',
		shipsFromLocationId: SHOP,
		buyer: { gstin: null },
		revision: 0,
		history: [],
		createdAt: `${SALE}T06:30:00.000Z`,
		salesman: { employeeId: ASHA, name: 'Asha Roy', code: 'ASHA', commissionOn: options.on ?? true },
		lines: goods.map(([lineId, quantity]) => ({ lineId, productId: `p_${lineId}`, categoryIds: [], quantity })),
	} as unknown as Order;
	const invoice = {
		id: 'ti_1',
		number: 'TI/26-27/000381',
		date: SALE,
		locationId: SHOP,
		orderId: 'ord_1',
		status: 'issued',
		lines: goods.map(([lineId, quantity, each]) => ({
			lineId,
			title: `${lineId} saree`,
			quantity,
			unit: 'PCS',
			unitPriceINR: each * 1.05,
			taxableINR: each * quantity,
			totalINR: each * quantity * 1.05,
		})),
	} as unknown as TaxInvoice;
	let invoiceGone = false;
	const notes = new Map<string, CreditNote>();
	const tx = { withTransaction: async <T>(work: (context: object) => Promise<T>) => work({}) };
	const service = new CommissionEntriesService(
		repo as never,
		{ get: async (id: string) => staff.get(id) ?? null } as never,
		{
			findById: async () => order,
			update: async (next: Order, expected: number) => {
				expect(expected).toBe(order.revision);
				return (order = { ...next, revision: expected + 1 });
			},
		} as never,
		{ get: async () => (invoiceGone ? null : invoice), listForOrder: async () => [invoice] } as never,
		{ listForInvoice: async () => [...notes.values()] } as never,
		{ get: async () => ({ windowDays: 7 }) } as never,
		ledger as never,
		tx as never,
		{ append: async () => undefined } as never,
		{ scope: async () => ({ all: true, ids: [], current: null }) } as never,
		{ findById: async () => ({ categoryIds: [] }) } as never,
	);

	/* payroll over the same entries and books, as the payroll page runs it */
	const runs = new Map<string, PayrollRun>();
	/** Days paid in a month, for someone with no salary that month to take a deduction from. */
	const daysOff = new Set<string>();
	const sheet = (month: string): Attendance => ({
		month,
		daysInMonth: 30,
		rows: [...staff.keys()].map((employeeId) => ({
			employeeId,
			paidDays: daysOff.has(`${month}:${employeeId}`) ? 0 : 30,
			leaveTaken: 0,
			note: '',
		})),
		lockedAt: `${month}-28T00:00:00.000Z`,
		lockedBy: 'adm_1',
		version: 1,
	});
	const payrollEntries = new CommissionPayrollService(repo as never);
	const payroll = new PayrollService(
		{
			list: async () => [...staff.values()],
			get: async (id: string) => staff.get(id) ?? null,
			save: async (e: Employee) => e,
		} as never,
		{ get: async (month: string) => sheet(month), save: async (saved: Attendance) => saved } as never,
		{
			list: async () => [...runs.values()],
			get: async (month: string) => runs.get(month) ?? null,
			save: async (run: PayrollRun, expectedVersion: number | null) => {
				const saved = { ...run, version: expectedVersion === null ? 0 : expectedVersion + 1 };
				runs.set(run.month, saved);
				return saved;
			},
		} as never,
		ledger as never,
		tx as never,
		{ append: async () => undefined } as never,
		{
			forMonth: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
			usedBy: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
		} as never,
		{ list: async () => [{ id: SHOP, stateCode: '19' }] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
		null,
		null,
		payrollEntries,
	);
	const step = (to: 'approved' | 'posted', month: string, at: number, now: Date) =>
		payroll.step(month, { to, version: at, bankLedgerId: null, paidOn: null } as never, ca, now);

	const undo = async (id: string, day: string, how: 'cancel' | 'debitNote') => {
		const note = notes.get(id) as CreditNote;
		// As the returns service does it: the note is saved first (cancelled, or naming its debit note), then the
		// commission follows in the same transaction. A cancel hands over the cancelled note, a debit note the note it read.
		const saved = {
			...note,
			...(how === 'cancel' ? { status: 'cancelled' } : { debitNoteId: 'dn_1' }),
		} as CreditNote;
		notes.set(id, saved);
		await service.restore(how === 'cancel' ? saved : note, 'adm_1', on(day), {});
	};
	const of = (employeeId: string) => [...entries.values()].filter((e) => e.employeeId === employeeId);
	const line = (e: CommissionEntry) =>
		[
			e.lineId,
			e.amountINR,
			e.status === 'open' ? (e.paidMonth ?? 'open') : e.status,
			...(e.recovered.length ? [`recovered ${e.recovered.reduce((s, r) => s + r.amountINR, 0)}`] : []),
		].join(' ');
	return {
		service,
		entries,
		notes,
		posted,
		versions,
		settings,
		staff,
		daysOff,
		bill: () => order,
		withoutInvoice: () => (invoiceGone = true),
		of,
		/** Every entry of one salesman in a few words: line, rupees, where it stands. */
		rows: (employeeId: string) => of(employeeId).map(line),
		/** The expense, and what the books owe salesmen on hold (below zero: to be recovered from them). */
		books: () => ({ expense: balance('Sales commission'), onHold: 0 - balance('Commission payable — on hold') }),
		sell: async () => {
			const salesman = staff.get(ASHA) as Employee;
			const at = `${SALE}T06:30:00.000Z`;
			const decision =
				options.on === false ? { on: false, ruleSetId: null } : await service.decide(salesman, SHOP, {});
			const ledgersOfSale = decision.on ? await service.ready('adm_1') : null;
			await service.earn(
				{ order, invoice, salesman, decision, paidBy: ['cash'], at, by: 'adm_1', ledgers: ledgersOfSale },
				{},
			);
		},
		returned: async (id: string, day: string, lines: Array<[string, number]>, over: Partial<CreditNote> = {}) => {
			const note = {
				id,
				number: `CN/26-27/0000${id.slice(-1)}`,
				status: 'issued',
				debitNoteId: null,
				kind: 'goods_returned',
				date: day,
				invoiceId: 'ti_1',
				orderId: 'ord_1',
				locationId: SHOP,
				lines: lines.map(([lineId, quantity]) => ({ lineId, quantity, delivery: false })),
				...over,
			} as unknown as CreditNote;
			notes.set(id, note);
			await service.takeBack(note, 'adm_1', on(day), {});
		},
		changeTo: (employeeId: string, day: string) =>
			service.changeSalesman('ord_1', { employeeId, reason: 'Wrong name' }, cashier, on(day)),
		cancelled: (id: string, day: string) => undo(id, day, 'cancel'),
		debitNote: (id: string, day: string) => undo(id, day, 'debitNote'),
		/** A month's payroll prepared, approved and posted at its own time: on the month's last day. */
		pay: async (month: string) => {
			const now = on(monthEnd(month));
			const run = await payroll.prepare(month, now);
			const approved = await step('approved', month, run.version, now);
			await step('posted', month, approved.version, now);
			return run;
		},
		/** What a month's payroll pays one person in commission and takes back from them, in rupees. */
		payslip: async (month: string, employeeId: string) => {
			const row = (await payroll.prepare(month)).rows.find((r) => r.employeeId === employeeId);
			const c = row?.commission;
			return { pays: (c?.earnedPaise ?? 0) / 100, deducts: (c?.deductionPaise ?? 0) / 100 };
		},
	};
}
const NOTHING = { pays: 0, deducts: 0 };

describe('a return undone after the bill’s salesman changed: the present salesman earns what the bill earns now', () => {
	it('gives the restored piece to the new salesman and nothing to the one before', async () => {
		const made = shop();
		await made.sell();
		expect(made.rows(ASHA)).toEqual(['cotton 100 open']);
		await made.returned('cn_1', '2026-11-04', [['cotton', 1]]);
		expect(made.rows(ASHA)).toEqual(['cotton 50 open']);
		await made.changeTo(BIJOY, '2026-11-05');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 50 open']]);
		expect(made.books()).toEqual({ expense: 50, onHold: 50 });

		await made.cancelled('cn_1', '2026-11-06');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 100 open']]);
		// The entry is what a change made today would have written: the whole line, nothing cut.
		expect(made.of(BIJOY)).toMatchObject([
			{ taxableINR: 2_000, earnedINR: 100, cuts: [], payDate: '2026-11-09', trace: { percent: 5 } },
		]);
		expect(made.books()).toEqual({ expense: 100, onHold: 100 });
		expect(await made.payslip('2026-11', ASHA)).toEqual(NOTHING);
		expect(await made.payslip('2026-11', BIJOY)).toEqual({ pays: 100, deducts: 0 });
		await made.pay('2026-11');
		expect(made.books()).toEqual({ expense: 100, onHold: 0 });
	});

	it('does the same when a debit note undoes the credit note', async () => {
		const made = shop();
		await made.sell();
		await made.returned('cn_1', '2026-11-04', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-05');
		await made.debitNote('cn_1', '2026-11-06');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 100 open']]);
		expect(made.books()).toEqual({ expense: 100, onHold: 100 });
	});

	it('takes back and gives back on the new salesman’s own entry when the return came after the change', async () => {
		const made = shop();
		await made.sell();
		await made.changeTo(BIJOY, '2026-11-03');
		await made.returned('cn_1', '2026-11-04', [['cotton', 1]]);
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 50 open']]);
		await made.cancelled('cn_1', '2026-11-06');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 100 open']]);
		expect(made.of(BIJOY)).toMatchObject([{ earnedINR: 100, cuts: [] }]);
		expect(made.books()).toEqual({ expense: 100, onHold: 100 });
	});

	it('changes nothing when the same cancel runs a second time', async () => {
		const made = shop();
		await made.sell();
		await made.returned('cn_1', '2026-11-04', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-05');
		await made.pay('2026-11');
		await made.cancelled('cn_1', '2026-12-02');
		const [entries, posted] = [[...made.entries.values()], made.posted.length];
		await made.cancelled('cn_1', '2026-12-02');
		expect([...made.entries.values()]).toEqual(entries);
		expect(made.posted).toHaveLength(posted);
	});
});

describe('the salesman before was already paid', () => {
	it('keeps both of their minus lines, and pays the new salesman the whole bill', async () => {
		const made = shop();
		await made.sell();
		await made.pay('2026-11');
		await made.returned('cn_1', '2026-12-02', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-12-03');
		const asha = ['cotton 100 2026-11', 'cotton -50 open', 'cotton -50 open'];
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([asha, ['cotton 50 open']]);
		// ₹100 paid, ₹100 to come back from Asha, ₹50 owed to Bijoy.
		expect(made.books()).toEqual({ expense: 50, onHold: -50 });

		await made.cancelled('cn_1', '2026-12-04');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([asha, ['cotton 100 open']]);
		expect(made.books()).toEqual({ expense: 100, onHold: 0 });
		expect(await made.payslip('2026-12', ASHA)).toEqual({ pays: 0, deducts: 100 });
		expect(await made.payslip('2026-12', BIJOY)).toEqual({ pays: 100, deducts: 0 });
		await made.pay('2026-12');
		// The ₹100 that left Asha’s salary is the ₹100 Bijoy got: one bill, ₹100 of expense, nothing left on hold.
		expect(made.books()).toEqual({ expense: 100, onHold: 0 });
	});

	it('leaves a minus line payroll has partly recovered as it is: the rest is still theirs to give back', async () => {
		const made = shop();
		await made.sell();
		await made.pay('2026-11');
		await made.returned('cn_1', '2026-12-02', [['cotton', 1]]);
		// December: no paid days, and ₹20 of commission from another bill: ₹20 of the ₹50 is recovered from it.
		const other = { ...(made.of(ASHA)[0] as CommissionEntry), id: 'ce_other', key: 'other', orderId: 'ord_2' };
		made.entries.set('ce_other', {
			...other,
			amountINR: 20,
			earnedINR: 20,
			payDate: '2026-12-09',
			paidMonth: null,
			paidRunId: null,
		});
		made.daysOff.add(`2026-12:${ASHA}`);
		await made.pay('2026-12');
		await made.changeTo(BIJOY, '2027-01-03');
		await made.cancelled('cn_1', '2027-01-04');
		expect(made.rows(ASHA)).toEqual([
			'cotton 100 2026-11',
			'cotton -50 open recovered 20',
			'cotton 20 2026-12',
			'cotton -50 open',
		]);
		expect(made.rows(BIJOY)).toEqual(['cotton 100 open']);
		expect(await made.payslip('2027-01', ASHA)).toEqual({ pays: 0, deducts: 80 });
		expect(await made.payslip('2027-01', BIJOY)).toEqual({ pays: 100, deducts: 0 });
	});

	it('leaves what was written off when they left: the shop bore it, and the new salesman earns in full', async () => {
		const made = shop({ asha: { leftOn: '2026-11-30' } });
		await made.sell();
		await made.pay('2026-11');
		await made.returned('cn_1', '2026-12-02', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-12-03');
		const asha = ['cotton 100 2026-11', 'cotton -50 writtenOff', 'cotton -50 writtenOff'];
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([asha, ['cotton 50 open']]);
		await made.cancelled('cn_1', '2026-12-04');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([asha, ['cotton 100 open']]);
		// Asha keeps the ₹100 already paid and Bijoy earns ₹100: the shop has paid for this bill twice, as S8 says.
		expect(made.books()).toEqual({ expense: 200, onHold: 100 });
	});
});

describe('the new salesman was already paid', () => {
	it('pays the restored piece as an entry of its own, due by the rule’s own date', async () => {
		const made = shop();
		await made.sell();
		await made.returned('cn_1', '2026-11-04', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-05');
		await made.pay('2026-11');
		await made.cancelled('cn_1', '2026-12-02');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([
			['cotton 0 cancelled'],
			['cotton 50 2026-11', 'cotton 50 open'],
		]);
		expect(made.of(BIJOY)[1]).toMatchObject({
			key: 'earn:restore:cn_1:cotton:each',
			taxableINR: 1_000,
			earnedINR: 50,
			payDate: '2026-11-09',
			createdBy: 'adm_1',
		});
		expect(made.books()).toEqual({ expense: 100, onHold: 50 });
		expect(await made.payslip('2026-12', BIJOY)).toEqual({ pays: 50, deducts: 0 });
		expect(await made.payslip('2026-12', ASHA)).toEqual(NOTHING);
	});

	it('drops their minus line when the return came after they were paid', async () => {
		const made = shop();
		await made.sell();
		await made.changeTo(BIJOY, '2026-11-03');
		await made.pay('2026-11');
		await made.returned('cn_1', '2026-12-02', [['cotton', 1]]);
		expect(made.rows(BIJOY)).toEqual(['cotton 100 2026-11', 'cotton -50 open']);
		await made.cancelled('cn_1', '2026-12-04');
		expect(made.rows(BIJOY)).toEqual(['cotton 100 2026-11', 'cotton -50 cancelled']);
		expect(made.books()).toEqual({ expense: 100, onHold: 0 });
		expect(await made.payslip('2026-12', BIJOY)).toEqual(NOTHING);
	});

	it('pays again what payroll had recovered of it, and drops the rest', async () => {
		const made = shop();
		await made.sell();
		await made.changeTo(BIJOY, '2026-11-03');
		await made.pay('2026-11');
		await made.returned('cn_1', '2026-12-02', [['cotton', 1]]);
		const other = { ...(made.of(BIJOY)[0] as CommissionEntry), id: 'ce_other', key: 'other', orderId: 'ord_2' };
		made.entries.set('ce_other', {
			...other,
			amountINR: 20,
			earnedINR: 20,
			payDate: '2026-12-09',
			paidMonth: null,
			paidRunId: null,
		});
		made.daysOff.add(`2026-12:${BIJOY}`);
		await made.pay('2026-12');
		// 100 paid, 50 taken back of which 20 recovered; the other bill’s 20 earned beside the books.
		await made.cancelled('cn_1', '2027-01-04');
		expect(made.rows(BIJOY)).toEqual([
			'cotton 100 2026-11',
			'cotton -20 open recovered 20',
			'cotton 20 2026-12',
			'cotton 20 open',
		]);
		expect(await made.payslip('2027-01', BIJOY)).toEqual({ pays: 20, deducts: 0 });
		expect(made.books().expense).toBe(100);
	});

	it('gives nothing again for a minus line written off when they left: they kept that money', async () => {
		const made = shop({ bijoy: { leftOn: '2026-11-30' } });
		await made.sell();
		await made.changeTo(BIJOY, '2026-11-03');
		await made.pay('2026-11');
		await made.returned('cn_1', '2026-12-02', [['cotton', 1]]);
		expect(made.rows(BIJOY)).toEqual(['cotton 100 2026-11', 'cotton -50 writtenOff']);
		expect(made.books()).toEqual({ expense: 100, onHold: 0 });
		await made.cancelled('cn_1', '2026-12-04');
		expect(made.rows(BIJOY)).toEqual(['cotton 100 2026-11', 'cotton -50 cancelled']);
		expect(made.books()).toEqual({ expense: 100, onHold: 0 });
	});
});

describe('more than one credit note', () => {
	const THREE: Goods = [['cotton', 3, 1_000]];

	it('gives back the piece of the note that was undone, not of the one still in force', async () => {
		const made = shop({ goods: THREE });
		await made.sell();
		await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
		await made.returned('cn_2', '2026-11-04', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-05');
		expect(made.rows(BIJOY)).toEqual(['cotton 50 open']);
		await made.cancelled('cn_1', '2026-11-06');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 100 open']]);
		expect(made.books()).toEqual({ expense: 100, onHold: 100 });
		await made.cancelled('cn_2', '2026-11-07');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 150 open']]);
		expect(made.books()).toEqual({ expense: 150, onHold: 150 });
	});

	it('works for one note from before the change and one from after it, in either order', async () => {
		for (const [first, second] of [
			['cn_1', 'cn_2'],
			['cn_2', 'cn_1'],
		] as const) {
			const made = shop({ goods: THREE });
			await made.sell();
			await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
			await made.changeTo(BIJOY, '2026-11-04');
			await made.returned('cn_2', '2026-11-05', [['cotton', 1]]);
			expect(made.rows(BIJOY)).toEqual(['cotton 50 open']);
			await made.cancelled(first, '2026-11-06');
			expect(made.rows(BIJOY), first).toEqual(['cotton 100 open']);
			await made.cancelled(second, '2026-11-07');
			expect(made.rows(BIJOY), second).toEqual(['cotton 150 open']);
			expect(made.rows(ASHA)).toEqual(['cotton 0 cancelled']);
			expect(made.books()).toEqual({ expense: 150, onHold: 150 });
		}
	});

	it('earns the new salesman a bill that had come back whole when it became theirs', async () => {
		const made = shop();
		await made.sell();
		await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
		await made.returned('cn_2', '2026-11-04', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-05');
		expect(made.rows(BIJOY)).toEqual([]);
		await made.cancelled('cn_2', '2026-11-06');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 50 open']]);
		expect(made.of(BIJOY)[0]).toMatchObject({
			key: 'earn:restore:cn_2:cotton:each',
			employeeName: 'Bijoy Das',
			taxableINR: 1_000,
			ruleSetId: 'crs_shop',
			ruleSetVersion: 1,
			saleFacts: { paidBy: ['cash'], returnWindowDays: 7 },
		});
		await made.cancelled('cn_1', '2026-11-07');
		expect(made.rows(BIJOY)).toEqual(['cotton 100 open']);
		expect(made.books()).toEqual({ expense: 100, onHold: 100 });
	});
});

describe('the salesman changed and changed back', () => {
	it('works on what they earn since they are on the bill again, never on their first entry', async () => {
		const made = shop();
		await made.sell();
		await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-04');
		await made.changeTo(ASHA, '2026-11-05');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([
			['cotton 0 cancelled', 'cotton 50 open'],
			['cotton 0 cancelled'],
		]);
		await made.cancelled('cn_1', '2026-11-06');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([
			['cotton 0 cancelled', 'cotton 100 open'],
			['cotton 0 cancelled'],
		]);
		expect(made.books()).toEqual({ expense: 100, onHold: 100 });
	});

	it('takes a later return back by the rules they came back on', async () => {
		const made = shop();
		await made.sell();
		await made.changeTo(BIJOY, '2026-11-03');
		// The shop’s new rule set gives 10%: Asha comes back on it, ₹200 for the two pieces.
		made.versions.push(version('crs_new', flat(10)));
		(made.settings.shops[0] as { ruleSetId: string }).ruleSetId = 'crs_new';
		await made.changeTo(ASHA, '2026-11-04');
		expect(made.rows(ASHA)).toEqual(['cotton 0 cancelled', 'cotton 200 open']);
		await made.returned('cn_1', '2026-11-05', [['cotton', 1]]);
		expect(made.rows(ASHA)).toEqual(['cotton 0 cancelled', 'cotton 100 open']);
		await made.cancelled('cn_1', '2026-11-06');
		expect(made.rows(ASHA)).toEqual(['cotton 0 cancelled', 'cotton 200 open']);
		expect(made.books()).toEqual({ expense: 200, onHold: 200 });
	});
});

describe('the rules the new salesman earns by', () => {
	it('are their own, not the ones of the salesman before', async () => {
		const made = shop({ bijoyRules: flat(8) });
		await made.sell();
		await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-04');
		expect(made.rows(BIJOY)).toEqual(['cotton 80 open']);
		await made.cancelled('cn_1', '2026-11-05');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 160 open']]);
		expect(made.books()).toEqual({ expense: 160, onHold: 160 });
	});

	it('are the ones they took the bill over on, even when the shop has moved to others since', async () => {
		const made = shop();
		await made.sell();
		await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-04');
		made.versions.push(version('crs_new', flat(10)));
		(made.settings.shops[0] as { ruleSetId: string }).ruleSetId = 'crs_new';
		await made.cancelled('cn_1', '2026-11-05');
		expect(made.rows(BIJOY)).toEqual(['cotton 100 open']);
	});

	it('give nothing when they earn no commission; the piece still counts in their sales of the month', async () => {
		const made = shop({ bijoyRules: 'none' });
		await made.sell();
		await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-04');
		expect(made.of(BIJOY)).toMatchObject([{ amountINR: 0, taxableINR: 1_000 }]);
		await made.cancelled('cn_1', '2026-11-05');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 0 open']]);
		expect(made.of(BIJOY)).toMatchObject([{ amountINR: 0, taxableINR: 2_000, ruleSetId: null }]);
		expect(made.books()).toEqual({ expense: 0, onHold: 0 });
	});

	it('earn nobody anything on a bill made while commission was off', async () => {
		const made = shop({ on: false });
		await made.sell();
		await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
		await made.changeTo(BIJOY, '2026-11-04');
		await made.cancelled('cn_1', '2026-11-05');
		expect(made.entries.size).toBe(0);
		expect(made.posted).toEqual([]);
	});

	it('follow a rate the restored piece changes, on every line of the bill', async () => {
		// ₹1,000 each: together 2%, ₹20 a line; one alone 1%, ₹10.
		const goods: Goods = [
			['silk', 1, 1_000],
			['cotton', 1, 1_000],
		];
		const made = shop({ goods, rules: BY_BILL });
		await made.sell();
		expect(made.rows(ASHA)).toEqual(['silk 20 open', 'cotton 20 open']);
		await made.returned('cn_1', '2026-11-03', [['silk', 1]]);
		await made.changeTo(BIJOY, '2026-11-04');
		expect(made.rows(BIJOY)).toEqual(['cotton 10 open']);
		await made.cancelled('cn_1', '2026-11-05');
		expect(made.rows(ASHA)).toEqual(['silk 0 cancelled', 'cotton 0 cancelled']);
		expect(made.rows(BIJOY).sort()).toEqual(['cotton 20 open', 'silk 20 open']);
		expect(made.of(BIJOY).map((e) => e.trace?.percent)).toEqual([2, 2]);
		expect(made.books()).toEqual({ expense: 40, onHold: 40 });

		// Paid in between: the 1% stays paid and the other 1% comes as an entry of its own.
		const paid = shop({ goods, rules: BY_BILL });
		await paid.sell();
		await paid.returned('cn_1', '2026-11-03', [['silk', 1]]);
		await paid.changeTo(BIJOY, '2026-11-04');
		await paid.pay('2026-11');
		await paid.cancelled('cn_1', '2026-12-02');
		expect(paid.rows(BIJOY).sort()).toEqual(['cotton 10 2026-11', 'cotton 10 open', 'silk 20 open']);
		expect(await paid.payslip('2026-12', BIJOY)).toEqual({ pays: 30, deducts: 0 });
		expect(paid.books()).toEqual({ expense: 40, onHold: 30 });
	});

	it('take a line down when the restored piece takes its place, so the bill never earns more than it does now', async () => {
		// Only the highest line earns: silk ₹100, else cotton ₹50.
		const goods: Goods = [
			['silk', 1, 2_000],
			['cotton', 1, 1_000],
		];
		const rules = flat(5, { combine: 'highest' });
		const made = shop({ goods, rules });
		await made.sell();
		expect(made.rows(ASHA)).toEqual(['silk 100 open', 'cotton 0 open']);
		await made.returned('cn_1', '2026-11-03', [['silk', 1]]);
		await made.changeTo(BIJOY, '2026-11-04');
		expect(made.rows(BIJOY)).toEqual(['cotton 50 open']);
		await made.cancelled('cn_1', '2026-11-05');
		expect(made.rows(BIJOY).sort()).toEqual(['cotton 0 open', 'silk 100 open']);
		expect(made.books()).toEqual({ expense: 100, onHold: 100 });

		// Paid in between: the ₹50 comes back as a minus line, and one payslip carries both.
		const paid = shop({ goods, rules });
		await paid.sell();
		await paid.returned('cn_1', '2026-11-03', [['silk', 1]]);
		await paid.changeTo(BIJOY, '2026-11-04');
		await paid.pay('2026-11');
		await paid.cancelled('cn_1', '2026-12-02');
		expect(paid.rows(BIJOY).sort()).toEqual(['cotton -50 open', 'cotton 50 2026-11', 'silk 100 open']);
		expect(paid.books()).toEqual({ expense: 100, onHold: 50 });
		expect(await paid.payslip('2026-12', BIJOY)).toEqual({ pays: 50, deducts: 0 });
		const [entries, posted] = [[...paid.entries.values()], paid.posted.length];
		await paid.cancelled('cn_1', '2026-12-02');
		expect([...paid.entries.values()]).toEqual(entries);
		expect(paid.posted).toHaveLength(posted);
	});

	it('book the difference back when the bill earns less with the piece than without it', async () => {
		// 5% on a bill under ₹2,000, 1% from there: one saree earns ₹50, both together ₹10 each.
		const falling = CommissionRuleSetBody.parse({
			steps: [
				{
					id: 'each',
					node: {
						kind: 'bands',
						id: 'by-bill',
						field: 'bill.value',
						bands: [
							{ id: 'small', from: 0, to: 2_000, then: percent('five', 5) },
							{ id: 'large', from: 2_000, to: null, then: percent('one', 1) },
						],
						otherwise: null,
					},
				},
			],
		});
		const goods: Goods = [
			['silk', 1, 1_000],
			['cotton', 1, 1_000],
		];
		const made = shop({ goods, rules: falling });
		await made.sell();
		await made.returned('cn_1', '2026-11-03', [['silk', 1]]);
		await made.changeTo(BIJOY, '2026-11-04');
		expect(made.rows(BIJOY)).toEqual(['cotton 50 open']);
		await made.cancelled('cn_1', '2026-11-05');
		expect(made.rows(BIJOY).sort()).toEqual(['cotton 10 open', 'silk 10 open']);
		expect(made.books()).toEqual({ expense: 20, onHold: 20 });
	});

	it.each([
		['took no pieces back', { kind: 'price_adjustment' }],
		['was never issued', { number: null }],
	] as Array<[string, Partial<CreditNote>]>)('leave everything as it is when the note %s', async (_why, over) => {
		const made = shop();
		await made.sell();
		await made.changeTo(BIJOY, '2026-11-03');
		await made.returned('cn_1', '2026-11-04', [['cotton', 1]], over);
		const [entries, posted] = [[...made.entries.values()], made.posted.length];
		await made.cancelled('cn_1', '2026-11-05');
		expect([...made.entries.values()]).toEqual(entries);
		expect(made.posted).toHaveLength(posted);
	});

	it.each([
		['the version it was earned on is no longer kept', { ruleSetVersion: 9 }],
		['the entry kept no facts of the sale', { saleFacts: null }],
	] as Array<[string, Partial<CommissionEntry>]>)(
		'are worked as on taking the bill over when %s',
		async (_why, over) => {
			const made = shop();
			await made.sell();
			await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
			await made.changeTo(BIJOY, '2026-11-04');
			const [own] = made.of(BIJOY) as [CommissionEntry];
			made.entries.set(own.id, { ...own, ...over });
			await made.cancelled('cn_1', '2026-11-05');
			expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 100 open']]);
		},
	);

	it('read the bill and today’s return window when no entry of the bill kept the facts of its sale', async () => {
		const made = shop();
		const forget = () => {
			for (const entry of made.entries.values()) made.entries.set(entry.id, { ...entry, saleFacts: null });
		};
		await made.sell();
		await made.returned('cn_1', '2026-11-03', [['cotton', 1]]);
		forget();
		await made.changeTo(BIJOY, '2026-11-04');
		const facts = { paidBy: [], buyerHasGstin: false, returnWindowDays: 7 };
		expect(made.of(BIJOY)).toMatchObject([{ amountINR: 50, saleFacts: facts }]);
		forget();
		await made.cancelled('cn_1', '2026-11-05');
		expect([made.rows(ASHA), made.rows(BIJOY)]).toEqual([['cotton 0 cancelled'], ['cotton 100 open']]);
		expect(made.books()).toEqual({ expense: 100, onHold: 100 });
	});

	it('earn nothing for someone with no employee record or a bill with no invoice, and move nothing', async () => {
		for (const gone of ['employee', 'invoice'] as const) {
			const made = shop();
			await made.sell();
			await made.returned('cn_1', '2026-11-03', [['cotton', 2]]);
			await made.changeTo(BIJOY, '2026-11-04');
			if (gone === 'employee') made.staff.delete(BIJOY);
			else made.withoutInvoice();
			await made.cancelled('cn_1', '2026-11-05');
			expect([made.rows(ASHA), made.rows(BIJOY)], gone).toEqual([['cotton 0 cancelled'], []]);
			expect(made.books()).toEqual({ expense: 0, onHold: 0 });
		}
	});
});
