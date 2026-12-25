import type {
	CommissionEntry,
	CommissionSettings,
	CreditNote,
	Employee,
	Order,
	TaxInvoice,
} from '@saha-textile/contracts';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { CommissionEntriesService } from '../src/commission/commission-entries.service';
import { commissionLedgers } from '../src/commission/commission-ledgers';
import { commissionSaleOf, earnedEntries, piecesGone } from '../src/commission/commission-sale';
import { CommissionMemory, ONE_PERCENT, entry, person, ruleSet, takeBack, version } from './selling-commission-memory';

/**
 * What each counter bill earns its salesman, at its edges (Salesman and commission brief, S6, S7, S9, S13): bills with
 * no rule set in force, entries older than their facts, a note cancelled after payroll paid, and a changed salesman on
 * bills made with commission on and off. `commission-money.test.ts` holds the usual paths' truth table.
 */

const context = {} as never;
const NOW = new Date('2026-11-20T06:00:00.000Z');
const LINES = [
	{ lineId: 'a', title: 'Cotton saree', quantity: 4, unit: 'PCS', unitPriceINR: 2_500, taxableINR: 10_000 },
	// Fabric is kept in tenths of a metre: 2.5 m at ₹200 a metre.
	{ lineId: 'f', title: 'Khadi fabric', quantity: 25, unit: 'MTR', unitPriceINR: 20, taxableINR: 500, totalINR: 500 },
];
const INVOICE = {
	id: 'ti_1',
	number: 'TI/26-27/000381',
	date: '2026-11-02',
	locationId: 'loc_mad',
	orderId: 'ord_1',
	status: 'issued',
	lines: LINES,
} as unknown as TaxInvoice;
const ORDER = {
	id: 'ord_1',
	orderNumber: 'ST-2611-000001',
	channel: 'counter',
	shipsFromLocationId: 'loc_mad',
	buyer: { gstin: null },
	revision: 3,
	history: [],
	createdAt: '2026-11-02T06:30:00.000Z',
	salesman: { employeeId: 'emp_sohini', name: 'Sohini Pal', code: 'E015', commissionOn: true },
	lines: [
		{
			lineId: 'a',
			productId: 'p_a',
			categoryIds: ['cat_1'],
			mainCategoryId: 'cat_1',
			quantity: 4,
			pricing: { mrpUnitINR: 3_000 },
		},
		{ lineId: 'f', productId: 'p_f', categoryIds: [], quantity: 25 },
	],
} as unknown as Order;
const SETTINGS: CommissionSettings = {
	enabled: true,
	switchedAt: null,
	switchedBy: null,
	shops: [
		{ locationId: 'loc_kol', enabled: false, ruleSetId: 'crs_1', since: null, updatedBy: null },
		{ locationId: 'loc_mad', enabled: true, ruleSetId: 'crs_1', since: null, updatedBy: null },
	],
	revision: 1,
	updatedBy: null,
};
const FACTS: NonNullable<CommissionEntry['saleFacts']> = {
	paidBy: ['upi'],
	buyerHasGstin: true,
	salesmanSalesThisMonthINR: 0,
	designation: 'Sales',
	department: 'Shop floor',
	joinedOn: '2025-04-01',
	returnWindowDays: 7,
};
const creditNote = (over: Partial<CreditNote> = {}) =>
	({
		id: 'cn_1',
		number: 'CN/26-27/00001',
		status: 'issued',
		debitNoteId: null,
		kind: 'goods_returned',
		date: '2026-11-10',
		invoiceId: 'ti_1',
		orderId: 'ord_1',
		locationId: 'loc_mad',
		lines: [{ lineId: 'a', quantity: 1, delivery: false }],
		...over,
	}) as unknown as CreditNote;

function setup(
	over: {
		order?: Order | null;
		invoice?: TaxInvoice | null;
		notes?: CreditNote[];
		staff?: Employee[];
		scope?: { all: boolean; ids: string[] };
		/** The saved `accounts.returns`; none: the built-in window. */
		returns?: unknown;
		update?: () => Promise<Order>;
		settings?: CommissionSettings | null;
	} = {},
) {
	const memory = new CommissionMemory();
	memory.settings = over.settings === undefined ? SETTINGS : over.settings;
	memory.ruleSets.set('crs_1', ruleSet());
	memory.versions.push(version());
	const staff = new Map(
		(
			over.staff ?? [person(), person({ id: 'emp_sourav', name: 'Sourav Ghosh', code: 'E002', designation: '' })]
		).map((one) => [one.id, one] as const),
	);
	const invoice = over.invoice === undefined ? INVOICE : over.invoice;
	const posted: Array<{ idempotencyKey: string; lines: Array<{ debitPaise?: number }>; narration: string }> = [];
	const audited: Array<{ action: string; metadata: Record<string, unknown> }> = [];
	const products: string[] = [];
	const ledger = {
		chart: async () => ({
			groups: [],
			ledgers: [
				{
					id: 'led_expense',
					name: 'Sales commission',
					groupId: 'g',
					active: true,
					roles: ['sales_commission'],
				},
				{ id: 'led_hold', name: 'On hold', groupId: 'g', active: true, roles: ['commission_on_hold'] },
			],
		}),
		addLedger: async () => {
			throw new Error('both ledgers are there');
		},
		post: async (request: (typeof posted)[number]) => (posted.push(request), { id: 'jv_1' }),
	};
	const service = new CommissionEntriesService(
		memory,
		{ get: async (id: string) => staff.get(id) ?? null },
		{
			findById: async () => (over.order === undefined ? ORDER : over.order),
			update: over.update ?? (async (next: Order) => next),
		} as never,
		{ get: async () => invoice, listForOrder: async () => (invoice ? [invoice] : []) } as never,
		{ listForInvoice: async () => over.notes ?? [] } as never,
		{ get: async () => over.returns ?? null } as never,
		ledger as never,
		{ withTransaction: async <T>(work: (c: object) => Promise<T>) => work({}) } as never,
		{ append: async (row: (typeof audited)[number]) => void audited.push(row) } as never,
		{ scope: async () => over.scope ?? { all: true, ids: [], current: null } } as never,
		{
			findById: async (id: string) => (
				products.push(id),
				id === 'p_a' ? { categoryIds: ['cat_1', 'cat_2'] } : null
			),
		} as never,
	);
	const booked = (key: string) =>
		posted
			.find((one) => one.idempotencyKey.startsWith(key))
			?.lines.reduce((sum, l) => sum + (l.debitPaise ?? 0), 0);
	return { memory, service, posted, audited, products, booked };
}
const refused = (code: string) => ({ response: { message: code } });
const earnInput = (ruleSetId: string | null) => ({
	order: ORDER,
	invoice: INVOICE,
	salesman: person(),
	decision: { on: true, ruleSetId },
	paidBy: ['cash' as const],
	at: NOW.toISOString(),
	by: 'adm_1',
	ledgers: null,
});

describe('a bill’s lines and what they earn', () => {
	it('files each line under its product’s categories, reading a product sold twice once', async () => {
		const { service, products } = setup();
		const lines = await service.withCategories([
			{ lineId: '1', productId: 'p_a' },
			{ lineId: '2', productId: 'p_a' },
			{ lineId: '3', productId: 'p_gone' },
		] as never);
		expect(lines.map((line) => line.categoryIds)).toEqual([['cat_1', 'cat_2'], ['cat_1', 'cat_2'], []]);
		expect(products).toEqual(['p_a', 'p_gone']);
	});

	it('reads fabric in metres with its price per metre, and a piece with its MRP', () => {
		const sale = commissionSaleOf({ invoice: INVOICE, order: ORDER, employeeId: 'emp_sohini', facts: FACTS });
		expect(sale.lines).toMatchObject([
			{
				lineId: 'a',
				soldBy: 'piece',
				quantity: 4,
				sellingPriceINR: 2_500,
				mrpINR: 3_000,
				mainCategoryId: 'cat_1',
			},
			{ lineId: 'f', soldBy: 'metre', quantity: 2.5, sellingPriceINR: 200, mrpINR: null, mainCategoryId: null },
		]);
		// An order line without its own id is no line of the bill.
		const plain = { lines: [{ productId: 'p_a', categoryIds: [] }, ORDER.lines[1]] } as unknown as Order;
		expect(
			commissionSaleOf({ invoice: INVOICE, order: plain, employeeId: 'emp_sohini', facts: FACTS }).lines,
		).toHaveLength(1);
	});

	it('counts pieces gone from the notes in force only, never a note’s delivery charge as a piece', () => {
		const [piece] = creditNote().lines as [CreditNote['lines'][number]];
		const gone = piecesGone([
			creditNote({ lines: [piece, { ...piece, lineId: 'delivery', delivery: true }] }),
			creditNote({ id: 'cn_2', status: 'cancelled' }),
			creditNote({ id: 'cn_3', debitNoteId: 'dn_1' }),
		]);
		expect([...gone]).toEqual([['a', 1]]);
	});

	it('earns nothing, yet keeps the lines, when an exception says no commission or no version covers the day', async () => {
		const none = setup();
		await none.service.earn(earnInput(null), context);
		expect([...none.memory.entries.values()]).toMatchObject([
			{
				lineId: 'a',
				stepId: '',
				amountINR: 0,
				trace: null,
				payDate: '2026-11-02',
				ruleSetId: null,
				ruleSetName: '',
				ruleSetVersion: null,
				taxableINR: 10_000,
			},
			{ lineId: 'f', amountINR: 0, taxableINR: 500 },
		]);
		expect(none.posted).toEqual([]);

		const early = setup();
		early.memory.versions = [version({ body: { ...ONE_PERCENT, inForce: { from: '2026-12-01', to: null } } })];
		await early.service.earn(earnInput('crs_1'), context);
		expect([...early.memory.entries.values()].map((one) => [one.amountINR, one.ruleSetId])).toEqual([
			[0, null],
			[0, null],
		]);
	});

	it('keeps an entry whose rule set was deleted since, with no name for it, and uses the built-in return window', async () => {
		const { service, memory, booked } = setup();
		memory.ruleSets.clear();
		await service.earn(earnInput('crs_1'), context);
		expect([...memory.entries.values()]).toMatchObject([
			{ amountINR: 100, ruleSetId: 'crs_1', ruleSetName: '', ruleSetVersion: 1, payDate: '2026-11-09' },
			{ amountINR: 5 },
		]);
		// No ledgers were made before the sale (the switch was turned on in between): they are found now.
		expect(booked('commissionEarn:ord_1')).toBe(10_500);
	});

	it('gives a line its step’s nothing when the rules say nothing, paid on the sale day', () => {
		const sale = commissionSaleOf({ invoice: INVOICE, order: ORDER, employeeId: 'emp_sohini', facts: FACTS });
		const base = {
			employee: person(),
			locationId: 'loc_mad',
			order: ORDER,
			invoice: INVOICE,
			saleDate: '2026-11-02',
			ruleSet: { id: 'crs_1', name: 'Staff', version: 1 },
			facts: FACTS,
			at: NOW.toISOString(),
			by: null,
		};
		const part = {
			stepId: 's1',
			amountINR: 0,
			payDate: null,
			trace: {
				stepId: 's1',
				path: ['s1'],
				band: null,
				otherwise: false,
				result: 'nothing' as const,
				percent: null,
				unitAmountINR: null,
				delayDays: null,
			},
		};
		const outcome = {
			lines: [{ lineId: 'a', taxableINR: 10_000, leftOut: null, amountINR: 0, parts: [part] }],
		};
		const rows = earnedEntries(sale, outcome, base, (lineId, stepId) => `k:${lineId}:${stepId}`);
		expect(rows).toMatchObject([
			{ key: 'k:a:s1', amountINR: 0, payDate: '2026-11-02', trace: { result: 'nothing' } },
			// The outcome says nothing of this line: kept all the same, with no step.
			{ key: 'k:f:', amountINR: 0, payDate: '2026-11-02', trace: null },
		]);
	});

	it('passes on a failure of the store that is not a second write', async () => {
		const { service, memory } = setup();
		memory.insertEntries = async () => {
			throw new Error('connection lost');
		};
		await expect(service.earn(earnInput('crs_1'), context)).rejects.toThrow('connection lost');
	});
});

describe('the two ledgers commission posts to', () => {
	const chart = (over: object) => ({
		chart: async () => ({ groups: [{ id: 'g_ind', systemKey: 'indirect_expenses' }], ledgers: [], ...over }),
		addLedger: async () => ({ id: 'led_new' }),
	});
	it('refuses while the books have no group for them', async () => {
		await expect(commissionLedgers(chart({ groups: [] }) as never, null)).rejects.toMatchObject(
			refused('books_not_set_up'),
		);
	});
	it('takes a ledger of that name in its group before making a new one', async () => {
		const books = chart({
			groups: [
				{ id: 'g_ind', systemKey: 'indirect_expenses' },
				{ id: 'g_prov', systemKey: 'provisions' },
			],
			ledgers: [
				{ id: 'led_else', groupId: 'g_ind', name: 'Rent', active: true, roles: [] },
				{ id: 'led_own', groupId: 'g_ind', name: 'Sales commission', active: true, roles: [] },
				// The same name in another group is another ledger.
				{ id: 'led_far', groupId: 'g_ind', name: 'Commission payable — on hold', active: true, roles: [] },
			],
		});
		await expect(commissionLedgers(books as never, null)).resolves.toEqual({
			expense: 'led_own',
			onHold: 'led_new',
		});
	});
});

describe('a credit note takes commission back', () => {
	it('does nothing for a bill that is gone, names no salesman, earned nothing or has no invoice', async () => {
		const quiet = async (made: ReturnType<typeof setup>, ...rows: CommissionEntry[]) => {
			made.memory.add(...rows);
			await made.service.takeBack(creditNote(), 'adm_1', NOW, context);
			expect(made.posted).toEqual([]);
			expect([...made.memory.entries.values()]).toEqual(rows);
		};
		await quiet(setup({ order: null }), entry());
		await quiet(setup({ order: { ...ORDER, salesman: null } }), entry());
		await quiet(setup());
		await quiet(setup({ invoice: null }), entry());
	});

	it.each([
		['facts of the sale', { saleFacts: null }],
		['version, deleted since,', { saleFacts: FACTS, ruleSetVersion: 9 }],
	])('shares by the pieces left when an entry has no %s to work the bill out again', async (_what, over) => {
		const { service, memory, booked } = setup({ notes: [creditNote()] });
		memory.add(
			entry({ ...over, lineId: 'a' }),
			entry({ ...over, id: 'ce_f', lineId: 'f', amountINR: 5, earnedINR: 5 }),
		);
		await service.takeBack(creditNote(), 'adm_1', NOW, context);
		// One of four pieces came back: ₹25 of ₹100; the fabric keeps all of its ₹5.
		expect(memory.entry('ce_1')).toMatchObject({ amountINR: 75, cuts: [{ amountINR: 25, reason: 'return' }] });
		expect(memory.entry('ce_f')).toMatchObject({ amountINR: 5, cuts: [] });
		expect(booked('commissionTakeBack:cn_1')).toBe(2_500);
	});

	it('refuses when payroll or another return changed the entry at that moment', async () => {
		const { service, memory, posted } = setup({ notes: [creditNote()] });
		memory.add(entry());
		memory.beaten = () => undefined;
		await expect(service.takeBack(creditNote(), 'adm_1', NOW, context)).rejects.toMatchObject(
			refused('commission_entry_changed'),
		);
		expect(posted).toEqual([]);
	});
});

describe('a cancelled credit note gives commission back', () => {
	const cut = (creditNoteId: string, amountINR: number) => ({
		at: NOW.toISOString(),
		by: null,
		amountINR,
		creditNoteId,
		creditNoteNumber: null,
		reason: 'return' as const,
	});

	it('pays a cut again as a new entry when the entry was paid since, due the day the note was undone', async () => {
		const { service, memory, booked } = setup();
		memory.add(
			entry({ amountINR: 75, cuts: [cut('cn_1', 25)], paidMonth: '2026-11', paidRunId: 'pay_1' }),
			entry({ id: 'ce_2', cuts: [cut('cn_2', 10)] }),
		);
		await service.restore(creditNote(), 'adm_1', NOW, context);
		expect(memory.entry('ce_1')).toMatchObject({ amountINR: 75, paidMonth: '2026-11', version: 0 });
		// Another note's cut stays.
		expect(memory.entry('ce_2')).toMatchObject({ amountINR: 100, version: 0 });
		expect([...memory.entries.values()].at(-1)).toMatchObject({
			key: 'earn:restore:cn_1:ce_1',
			kind: 'earned',
			amountINR: 25,
			taxableINR: 0,
			payDate: '2026-11-20',
			paidMonth: null,
			cuts: [],
			status: 'open',
		});
		expect(booked('commissionRestore:cn_1')).toBe(2_500);
	});

	it('drops a minus line nothing was recovered of, and leaves other notes’ and dropped ones alone', async () => {
		const other = { ...(takeBack().takesBack as NonNullable<CommissionEntry['takesBack']>), creditNoteId: 'cn_2' };
		const { service, memory, booked } = setup();
		memory.add(
			takeBack(),
			takeBack({ id: 'ce_other', takesBack: other }),
			takeBack({ id: 'ce_gone', status: 'cancelled' }),
		);
		await service.restore(creditNote(), 'adm_1', NOW, context);
		expect(memory.entry('ce_back')).toMatchObject({ status: 'cancelled', amountINR: -40 });
		expect(memory.entry('ce_other')).toMatchObject({ status: 'open', version: 0 });
		expect(memory.entry('ce_gone').version).toBe(0);
		expect(memory.entries.size).toBe(3);
		expect(booked('commissionRestore:cn_1')).toBe(4_000);
	});

	it('books back only what payroll had recovered of a minus line written off', async () => {
		const { service, memory, booked } = setup();
		memory.add(
			takeBack({ status: 'writtenOff', recovered: [{ month: '2026-12', amountINR: 15, runId: 'pay_1' }] }),
		);
		await service.restore(creditNote(), 'adm_1', NOW, context);
		expect(memory.entry('ce_back')).toMatchObject({ status: 'writtenOff', amountINR: -15 });
		expect([...memory.entries.values()].at(-1)).toMatchObject({ amountINR: 15, status: 'open' });
		expect(booked('commissionRestore:cn_1')).toBe(1_500);
	});

	it('changes nothing for a note that never took anything', async () => {
		const { service, memory, posted } = setup();
		memory.add(entry());
		await service.restore(creditNote({ number: null }), 'adm_1', NOW, context);
		expect(memory.entry('ce_1').version).toBe(0);
		expect(posted).toEqual([]);
	});
});

describe('changing a counter bill’s salesman (S13)', () => {
	const write = { employeeId: 'emp_sourav', reason: 'Billed under the wrong name' };
	const change = (made: ReturnType<typeof setup>) =>
		made.service.changeSalesman('ord_1', write, { userId: 'adm_1' } as never, NOW);

	it('refuses a bill not made at the counter, and one at a shop outside the person’s reach', async () => {
		await expect(change(setup({ order: null }))).rejects.toMatchObject(refused('counter_sale_not_found'));
		await expect(
			change(setup({ order: { ...ORDER, channel: 'online' } as unknown as Order })),
		).rejects.toMatchObject(refused('counter_sale_not_found'));
		await expect(change(setup({ scope: { all: false, ids: ['loc_kol'] } }))).rejects.toMatchObject(
			refused('location_out_of_scope'),
		);
		// A bill that names no shop is in nobody's reach but the whole company's.
		await expect(
			change(setup({ scope: { all: false, ids: ['loc_mad'] }, order: { ...ORDER, shipsFromLocationId: null } })),
		).rejects.toMatchObject(refused('location_out_of_scope'));
	});

	it('names a salesman on a bill that had none, with no commission: a change never turns it on', async () => {
		const made = setup({ order: { ...ORDER, salesman: null }, scope: { all: false, ids: ['loc_mad'] } });
		made.memory.add(entry());
		const saved = await made.service.changeSalesman('ord_1', write, undefined, NOW);
		expect(saved.salesman).toEqual({
			employeeId: 'emp_sourav',
			name: 'Sourav Ghosh',
			code: 'E002',
			commissionOn: false,
		});
		expect(saved.history.at(-1)).toMatchObject({ kind: 'salesman', from: null, to: 'Sourav Ghosh' });
		expect(made.memory.entries.size).toBe(1);
		expect(made.memory.entry('ce_1').version).toBe(0);
		expect(made.posted).toEqual([]);
		expect(made.audited).toMatchObject([
			{
				action: 'order.salesman.change',
				actorUserId: null,
				diffs: [{ field: 'salesman', before: null, after: 'Sourav Ghosh' }],
				metadata: { fromEmployeeId: null, toEmployeeId: 'emp_sourav' },
			},
		]);
	});

	it('takes back what payroll already paid as a minus line, and the new salesman earns on the sale’s own facts', async () => {
		const made = setup();
		made.memory.sold.set('emp_sourav', 40_000);
		made.memory.add(
			entry({ saleFacts: FACTS, paidMonth: '2026-11', paidRunId: 'pay_1' }),
			entry({ id: 'ce_f', lineId: 'f', amountINR: 5, earnedINR: 5, saleFacts: FACTS }),
		);
		await change(made);
		const rows = [...made.memory.entries.values()];
		expect(rows.find((one) => one.kind === 'takeBack')).toMatchObject({
			employeeId: 'emp_sohini',
			amountINR: -100,
			taxableINR: -10_000,
			payDate: '2026-11-20',
			takesBack: {
				entryId: 'ce_1',
				creditNoteId: null,
				creditNoteNumber: null,
				reason: 'salesmanChanged',
				paidMonth: '2026-11',
			},
		});
		expect(rows.find((one) => one.kind === 'takeBack')?.key).toMatch(/^back:change:sc_.+:ce_1$/);
		// Never paid: cut to nothing on the entry, for no credit note.
		expect(made.memory.entry('ce_f')).toMatchObject({
			status: 'cancelled',
			cuts: [{ amountINR: 5, creditNoteId: null, creditNoteNumber: null, reason: 'salesmanChanged' }],
		});
		expect(rows.filter((one) => one.employeeId === 'emp_sourav')).toMatchObject([
			{ amountINR: 100, saleFacts: { paidBy: ['upi'], buyerHasGstin: true, salesmanSalesThisMonthINR: 40_000 } },
			{ amountINR: 5 },
		]);
		expect(made.booked('commissionChangeBack:')).toBe(10_500);
		expect(made.booked('commissionChangeEarn:')).toBe(10_500);
	});

	it('works from the bill itself when the old entries kept no facts, by today’s rule set of the shop', async () => {
		const made = setup({
			order: { ...ORDER, buyer: { gstin: '19ABCDE1234F1Z5' } } as Order,
			returns: { windowDays: 10 },
			settings: { ...SETTINGS, enabled: false },
		});
		await change(made);
		// Sales commission is off now, but the bill was made with it on: the corrected salesman still earns.
		expect([...made.memory.entries.values()]).toMatchObject([
			{
				employeeId: 'emp_sourav',
				amountINR: 100,
				payDate: '2026-11-12',
				saleFacts: { paidBy: [], buyerHasGstin: true, returnWindowDays: 10 },
			},
			{ amountINR: 5 },
		]);
	});

	it.each([
		['Where commission rules apply was never saved', null],
		['the shop is not on it', { ...SETTINGS, shops: [] }],
	])('gives the new salesman nothing when %s', async (_why, settings) => {
		const made = setup({ settings });
		await change(made);
		expect([...made.memory.entries.values()].map((one) => [one.amountINR, one.ruleSetId])).toEqual([
			[0, null],
			[0, null],
		]);
	});

	it('changes only the name on a bill whose invoice was cancelled, on the day it was made', async () => {
		const made = setup({ invoice: { ...INVOICE, status: 'cancelled' } as TaxInvoice });
		made.memory.add(entry());
		await expect(change(made)).resolves.toMatchObject({ salesman: { name: 'Sourav Ghosh', commissionOn: true } });
		expect([...made.memory.entries.values()]).toMatchObject([{ id: 'ce_1', status: 'cancelled' }]);
		// Without the day it was made either, the person must be on the payroll today.
		const undated = setup({
			invoice: null,
			order: { ...ORDER, createdAt: undefined } as Order,
			staff: [person({ id: 'emp_sourav', leftOn: '2026-11-19' })],
		});
		await expect(change(undated)).rejects.toMatchObject(refused('counter_salesman_not_here'));
	});

	it('tells the second of two changes at once that the order changed, and passes on anything else', async () => {
		const stale = setup({ update: () => Promise.reject(new StaleRevisionError('order', 'ord_1')) });
		await expect(change(stale)).rejects.toMatchObject(refused('order_changed'));
		const broken = setup({ update: () => Promise.reject(new Error('connection lost')) });
		await expect(change(broken)).rejects.toThrow('connection lost');
	});
});
