import { DateRulesSettings } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { BooksReportsService } from '../src/reports/books-reports.service';

/** Outstanding with ageing (accounts brief U5) and the audit report of the books (U8). */

const now = new Date('2026-11-28T06:00:00.000Z');

const business = (id: string, tradeName: string, legalName: string) => ({ id, tradeName, legalName });
/** One row of a business's own account (receivable side): owed when positive, taken off when negative. */
const row = (amountINR: number, at: string, dueOn: string | null = null) => ({ amountINR, at, dueOn });
const ACCOUNTS: Record<string, ReturnType<typeof row>[]> = {
	// Due in two days, and one with no due day placed 39 days ago.
	biz_a: [row(1000, '2026-11-01T10:00:00.000Z', '2026-11-30'), row(500, '2026-10-20T10:00:00.000Z')],
	// 119 days late.
	biz_b: [row(2000, '2026-07-02T10:00:00.000Z', '2026-08-01')],
	// Paid in full: nothing owed, so no row.
	biz_c: [row(300, '2026-10-01T10:00:00.000Z', '2026-10-31'), row(-300, '2026-10-05T10:00:00.000Z')],
};
const bill = (
	id: string,
	supplierId: string,
	supplierName: string,
	billDate: string,
	dueOn: string,
	totalINR: number,
) => ({
	id,
	supplierId,
	supplierName,
	status: 'posted',
	billDate,
	goodsReceivedOn: billDate,
	dueOn,
	voidedAt: null,
	totals: { totalINR },
});
const BILLS = [
	bill('pe_1', 'sup_nadia', 'Nadia Weavers', '2026-11-01', '2026-11-10', 1180),
	bill('pe_2', 'sup_nadia', 'Nadia Weavers', '2026-09-01', '2026-09-15', 1000),
	bill('pe_3', 'sup_bose', 'Bose Weavers', '2026-10-20', '2026-11-01', 500),
];
const payment = (
	purchaseEntryId: string,
	paidOn: string,
	amountINR: number,
	tdsINR = 0,
	reversedAt: string | null = null,
) => ({
	purchaseEntryId,
	paidOn,
	amountINR,
	tdsINR,
	reversedAt,
});
const PAYMENTS: Record<string, unknown[]> = {
	sup_nadia: [
		// ₹450 paid and ₹50 TDS kept back on 12 Nov.
		payment('pe_1', '2026-11-12', 450, 50),
		// Paid on 5 Nov and reversed the next day.
		payment('pe_1', '2026-11-05', 200, 0, '2026-11-06T06:00:00.000Z'),
	],
	sup_bose: [payment('pe_3', '2026-11-01', 500)],
};
const debitNote = (over: Record<string, unknown>) => ({
	purchaseEntryId: 'pe_1',
	status: 'settled',
	sentAt: '2026-11-15T06:00:00.000Z',
	totalINR: 100,
	settlements: [],
	...over,
});
const RETURNS: Record<string, unknown[]> = {
	sup_nadia: [
		// ₹100 sent on 15 Nov, ₹20 of it refunded on 20 Nov: ₹80 credited; a later bill's take-off keeps it credited.
		debitNote({
			settlements: [
				{ how: 'refund', date: '2026-11-20', amountINR: 20 },
				{ how: 'credit_note', date: '2026-11-21', amountINR: 80 },
			],
		}),
		debitNote({ status: 'draft', sentAt: null, totalINR: 400 }),
		debitNote({ status: 'sent', sentAt: null, totalINR: 999 }),
		debitNote({ purchaseEntryId: 'pe_9' }),
	],
	sup_bose: [],
};

const entry = (id: string, over: Record<string, unknown>) => ({
	id,
	createdAt: '2026-11-20T10:00:00.000Z',
	actorUserId: 'adm_a',
	action: 'accounts.voucher.update',
	entityType: 'journalVoucher',
	entityId: `ent_${id}`,
	diffs: [],
	metadata: {},
	...over,
});
const ENTRIES = [
	entry('a1', {
		entityId: 'jv_1',
		diffs: [{ field: 'narration', before: 'Rent', after: 'Rent for November' }],
		metadata: { reason: 'Typo' },
	}),
	entry('a2', {
		createdAt: '2026-11-21T10:00:00.000Z',
		actorUserId: 'adm_super',
		action: 'accounts.period.unlock',
		entityId: null,
		diffs: [{ field: 'state', before: 'locked' }],
	}),
	entry('a3', {
		createdAt: '2026-11-22T10:00:00.000Z',
		actorUserId: null,
		action: 'stock.adjustment.cancel',
		metadata: { date: '2026-11-01', reason: 42 },
	}),
	// Not a change to the books.
	entry('a4', { action: 'catalog.product.update' }),
	entry('a5', {
		createdAt: '2026-11-23T10:00:00.000Z',
		actorUserId: 'adm_down',
		action: 'document.lock.take_over',
		diffs: [{ field: 'holder', after: 'adm_x' }],
	}),
	entry('a6', { createdAt: '2026-11-24T10:00:00.000Z', actorUserId: 'adm_u', action: 'cash.sheet.save' }),
	entry('a7', { createdAt: '2026-11-25T10:00:00.000Z', actorUserId: 'adm_gone', action: 'gst.return.filed' }),
	entry('a8', { createdAt: '2026-11-26T10:00:00.000Z', actorUserId: 'adm_a', action: 'bank.rule.save' }),
];
const ADMINS: Record<string, unknown> = {
	adm_a: { displayName: 'Rina Das', email: 'rina@saha-textile.test', username: 'rina' },
	adm_super: { displayName: '', email: 'owner@saha-textile.test', username: 'owner' },
	adm_u: { displayName: null, email: null, username: 'sudip' },
};

function build(
	options: {
		openings?: unknown[];
		pages?: { items: unknown[]; total: number }[];
		noSuperRole?: boolean;
		businessPages?: unknown[];
		accounts?: Record<string, ReturnType<typeof row>[]>;
		payable?: Record<string, ReturnType<typeof row>[]>;
		voided?: unknown[];
		expenseBills?: { billDate: string }[];
		selfInvoices?: unknown[];
		vouchers?: Record<string, unknown[]>;
	} = {},
) {
	const businessPages = (options.businessPages ?? [
		{
			items: [
				business('biz_a', 'Boutique Nila', 'Nila Fashions LLP'),
				business('biz_b', '', 'Rang Mahal Pvt Ltd'),
			],
			total: 150,
		},
		{ items: [business('biz_c', 'Quiet Traders', 'Quiet Traders')], total: 150 },
	]) as { items: unknown[]; total: number }[];
	const businesses = {
		list: vi.fn(async (query: { page: number }) => businessPages[query.page - 1] ?? { items: [], total: 0 }),
	};
	const pages = options.pages ?? [
		{ items: ENTRIES.slice(0, 4), total: 205 },
		{ items: ENTRIES.slice(4), total: 205 },
	];
	const audit = { list: vi.fn(async (query: { page: number }) => pages[query.page - 1] ?? { items: [], total: 0 }) };
	const admins = {
		findById: vi.fn(async (id: string) => {
			if (id === 'adm_down') throw new Error('people lookup down');
			return ADMINS[id] ?? null;
		}),
	};
	const roles = {
		findByKey: vi.fn(async (key: string) => (options.noSuperRole ? null : { id: 'role_admin', key })),
	};
	const accounts = {
		list: vi.fn(async (id: string, side: string, range: { to: string; page: number; pageSize: number }) => {
			const rows = (side === 'payable' ? (options.payable ?? {}) : (options.accounts ?? ACCOUNTS))[id] ?? [];
			const upTo = rows.filter(
				(r) => new Date(Date.parse(r.at) + 19_800_000).toISOString().slice(0, 10) <= range.to,
			);
			const start = (range.page - 1) * range.pageSize;
			return { rows: upTo.slice(start, start + range.pageSize), total: upTo.length, openingINR: 0, side };
		}),
	};
	const voided = options.voided ?? [];
	const entries = {
		postedBetween: vi.fn(async (_from: string, to: string) => BILLS.filter((b) => b.billDate <= to)),
		list: vi.fn(async (filter: { filter: string; page: number; pageSize: number }) => ({
			items: voided.slice((filter.page - 1) * filter.pageSize, filter.page * filter.pageSize),
			total: voided.length,
			counts: {},
		})),
	};
	const selfInvoiceRows = options.selfInvoices ?? [];
	const selfInvoices = {
		list: vi.fn(async (query: { page: number; pageSize: number; to: string }) => ({
			items: selfInvoiceRows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
			total: selfInvoiceRows.length,
			counts: {},
		})),
	};
	const expenseBills = {
		list: vi.fn(async (query: { to: string }) =>
			(options.expenseBills ?? []).filter((b) => b.billDate <= query.to),
		),
	};
	const service = new BooksReportsService(
		businesses as never,
		accounts as never,
		entries as never,
		{ forSupplier: async (id: string) => PAYMENTS[id] ?? [] } as never,
		{ forSupplier: async (id: string) => RETURNS[id] ?? [] } as never,
		audit as never,
		roles as never,
		{
			listActiveForRole: async (roleId: string) => (roleId === 'role_admin' ? [{ userId: 'adm_super' }] : []),
		} as never,
		admins as never,
		expenseBills as never,
		selfInvoices as never,
		{ forSupplier: async (id: string) => options.vouchers?.[id] ?? [] } as never,
		{ standingPayables: async () => options.openings ?? [] } as never,
		{ get: async () => DateRulesSettings.parse({}) },
	);
	return { service, businesses, accounts, audit, admins, roles, entries, selfInvoices, expenseBills };
}

describe('outstanding with ageing (U5)', () => {
	it('ages what each business customer owes on its own account, largest first', async () => {
		const { service, businesses, accounts } = build();
		const ageing = await service.ageing('customers', {}, now);
		expect(businesses.list).toHaveBeenCalledWith({ role: 'all', page: 1, pageSize: 100 });
		expect(accounts.list).toHaveBeenCalledWith('biz_a', 'receivable', {
			to: '2026-11-28',
			page: 1,
			pageSize: 1_000,
		});
		expect(businesses.list).toHaveBeenCalledTimes(2);
		expect(ageing).toEqual({
			side: 'customers',
			asAt: '2026-11-28',
			rows: [
				{
					partyId: 'biz_b',
					name: 'Rang Mahal Pvt Ltd',
					notDue: 0,
					days1to30: 0,
					days31to60: 0,
					days61to90: 0,
					over90: 200_000,
					total: 200_000,
				},
				{
					partyId: 'biz_a',
					name: 'Boutique Nila',
					notDue: 100_000,
					days1to30: 0,
					days31to60: 50_000,
					days61to90: 0,
					over90: 0,
					total: 150_000,
				},
			],
			totals: {
				notDue: 100_000,
				days1to30: 0,
				days31to60: 50_000,
				days61to90: 0,
				over90: 200_000,
				total: 350_000,
			},
		});
	});

	it('stops reading businesses at an empty page', async () => {
		const { service, businesses } = build({
			businessPages: [{ items: [business('biz_b', 'Rang Mahal', 'Rang Mahal Pvt Ltd')], total: 900 }],
		});
		expect((await service.ageing('customers', {}, now)).rows.map((r) => r.partyId)).toEqual(['biz_b']);
		expect(businesses.list).toHaveBeenCalledTimes(2);
	});

	it('ages what each supplier is owed on its posted bills, less what was paid and credited, leaving out a bill paid off', async () => {
		const ageing = await build().service.ageing('suppliers', {}, now);
		expect(ageing.rows).toEqual([
			{
				partyId: 'sup_nadia',
				name: 'Nadia Weavers',
				notDue: 0,
				days1to30: 60_000,
				days31to60: 0,
				days61to90: 100_000,
				over90: 0,
				total: 160_000,
			},
		]);
		expect(ageing.totals.total).toBe(160_000);
		expect((await build().service.ageing('suppliers')).asAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it('ages as at an earlier day: only bills by then, less only what was paid and credited by then (V-12)', async () => {
		const ageing = await build().service.ageing('suppliers', { asAt: '2026-11-11' }, now);
		expect(ageing.asAt).toBe('2026-11-11');
		// Bill 1 still whole (its payment came on 12 Nov, its debit note on 15 Nov); bill 2 57 days late.
		expect(ageing.rows).toEqual([
			expect.objectContaining({ partyId: 'sup_nadia', days1to30: 118_000, days31to60: 100_000, total: 218_000 }),
		]);
		// On 5 Nov the payment reversed the next day still counted, and bill 1 was not yet due.
		const fifth = await build().service.ageing('suppliers', { asAt: '2026-11-05' }, now);
		expect(fifth.rows.map((r) => [r.partyId, r.notDue, r.total])).toEqual([['sup_nadia', 98_000, 198_000]]);
		// On 31 Oct bill 1 was not yet posted and Bose's bill not yet paid.
		const october = await build().service.ageing('suppliers', { asAt: '2026-10-31' }, now);
		expect(october.rows.map((r) => [r.partyId, r.notDue, r.days31to60])).toEqual([
			['sup_nadia', 0, 100_000],
			['sup_bose', 50_000, 0],
		]);
	});

	it('holds every document the Suppliers ledger carried on 31 March: expense bills, self-invoices, a bill voided later, set-offs (P5)', async () => {
		const voidedLater = {
			...bill('pe_v', 'sup_bose', 'Bose Weavers', '2026-10-25', '2026-10-30', 250),
			status: 'void',
			voidedAt: '2026-11-03T06:00:00.000Z',
		};
		const ca = {
			id: 'eb_ca',
			number: 'EB/26-27/000004',
			status: 'posted',
			supplierId: 'sup_ca',
			supplierName: 'Mitra & Co (CA)',
			billDate: '2026-10-15',
			dueOn: '2026-10-30',
			totalINR: 11_800,
			cancelledAt: null,
			creditNotes: [],
			setOffs: [],
		};
		const later = { ...ca, id: 'eb_later', billDate: '2026-11-20' };
		const watchman = {
			id: 'si_w',
			number: 'SI/26-27/000002',
			status: 'issued',
			supplierId: 'sup_watch',
			supplierName: 'Ramesh (security)',
			date: '2026-10-20',
			taxableINR: 9_000,
			cancelledAt: null,
			expenseBillId: null,
		};
		const { service, entries, selfInvoices } = build({
			voided: [voidedLater],
			expenseBills: [ca, later],
			selfInvoices: [watchman],
			vouchers: {
				sup_ca: [
					{
						against: { kind: 'expenseBill', id: 'eb_ca', number: 'EB/26-27/000004', detail: '' },
						date: '2026-10-28',
						amountINR: 9_000,
						tdsINR: 1_000,
						cancelledAt: null,
					},
				],
			},
			// Bose's set-off on 1 Nov, after the as-at day of the second look.
			payable: { sup_bose: [row(-100, '2026-10-31T10:00:00.000Z')] },
		});
		const ageing = await service.ageing('suppliers', { asAt: '2026-11-01' }, now);
		expect(ageing.rows.map((r) => [r.partyId, r.total])).toEqual([
			['sup_watch', 900_000],
			['sup_nadia', 218_000],
			['sup_ca', 180_000],
			['sup_bose', 15_000],
		]);
		// The voided bill (₹250) still owed on 1 Nov, less the ₹100 set-off; Bose's paid bill is settled.
		expect(ageing.rows.find((r) => r.partyId === 'sup_bose')).toMatchObject({ days1to30: 15_000, total: 15_000 });
		expect(entries.postedBetween).toHaveBeenCalledWith('2000-01-01', '9999-12-31');
		expect(entries.list).toHaveBeenCalledWith({ filter: 'void', page: 1, pageSize: 100, today: '2026-11-01' });
		expect(selfInvoices.list).toHaveBeenCalledWith(
			expect.objectContaining({ from: '2000-01-01', to: '2026-11-01', filter: 'all', page: 1 }),
		);
		// Once voided, the bill is gone and the set-off is Bose's credit: nothing owed.
		const later5 = await service.ageing('suppliers', { asAt: '2026-11-05' }, now);
		expect(later5.rows.map((r) => r.partyId)).not.toContain('sup_bose');
	});

	it('reads voided entries and self-invoices page by page', async () => {
		const many = Array.from({ length: 101 }, (_, i) => ({
			...bill(`pe_x${i}`, 'sup_x', 'Many Bills', '2026-01-01', '2026-01-10', 1),
			status: 'void',
			voidedAt: '2026-01-02T06:00:00.000Z',
		}));
		const issued = Array.from({ length: 101 }, (_, i) => ({
			id: `si_${i}`,
			number: `SI/${i}`,
			status: 'issued',
			supplierId: 'sup_y',
			supplierName: 'Many Invoices',
			date: '2026-01-05',
			taxableINR: 1,
			cancelledAt: null,
			expenseBillId: null,
		}));
		const { service, entries, selfInvoices } = build({ voided: many, selfInvoices: issued });
		const ageing = await service.ageing('suppliers', { asAt: '2026-11-01' }, now);
		expect(entries.list).toHaveBeenCalledTimes(2);
		expect(selfInvoices.list).toHaveBeenCalledTimes(2);
		expect(ageing.rows.find((r) => r.partyId === 'sup_y')?.total).toBe(10_100);
		expect(ageing.rows.map((r) => r.partyId)).not.toContain('sup_x');
	});

	it('gives one balance per customer, as at any day: credits kept on the account settle the oldest dues (V-12)', async () => {
		// Pune Ethnic Wear's year: an invoice paid by two receipts and a credit note that was cancelled and made again,
		// then a March invoice, then April's receipt.
		const pune = [
			row(29_600, '2025-05-08T06:00:00.000Z', '2025-06-07'),
			row(-20_000, '2025-06-01T06:00:00.000Z'),
			row(-8_550, '2025-06-10T06:00:00.000Z'),
			row(-1_050, '2025-06-20T06:00:00.000Z'),
			row(1_050, '2025-12-20T06:00:00.000Z'),
			row(-1_050, '2025-12-22T06:00:00.000Z'),
			row(84_800, '2026-03-27T06:00:00.000Z', '2026-04-26'),
			row(-84_800, '2026-04-20T06:00:00.000Z'),
		];
		const { service } = build({
			businessPages: [{ items: [business('biz_pune', 'Pune Ethnic Wear', 'Pune Ethnic Wear LLP')], total: 1 }],
			accounts: { biz_pune: pune },
		});
		const march = await service.ageing('customers', { asAt: '2026-03-31' }, now);
		expect(march.rows).toEqual([expect.objectContaining({ partyId: 'biz_pune', notDue: 8_480_000, over90: 0 })]);
		expect(march.totals.total).toBe(8_480_000);
		// After April's receipt the account owes nothing, so it leaves the list.
		expect((await service.ageing('customers', {}, now)).rows).toEqual([]);
	});

	it('reads a long account page by page', async () => {
		const many = Array.from({ length: 1_001 }, (_, i) =>
			row(1, `2026-11-0${(i % 9) + 1}T06:00:00.000Z`, '2026-12-31'),
		);
		const { service, accounts } = build({
			businessPages: [{ items: [business('biz_many', 'Many', 'Many Rows')], total: 1 }],
			accounts: { biz_many: many },
		});
		expect((await service.ageing('customers', {}, now)).totals.notDue).toBe(100_100);
		expect(accounts.list).toHaveBeenCalledTimes(2);
	});

	it('refuses a day after today', async () => {
		await expect(build().service.ageing('customers', { asAt: '2026-11-29' }, now)).rejects.toThrow(
			'ageing_as_at_future',
		);
	});
});

describe('the audit report of the books (U8)', () => {
	const query = (over: Record<string, unknown> = {}) =>
		({ from: '2026-11-01', to: '2026-11-30', chip: 'all', page: 1, pageSize: 50, ...over }) as never;

	it('lists the books’ changes of the period in India, newest first, with who made each and what changed', async () => {
		const { service, audit, admins, roles } = build();
		const report = await service.auditReport(query());
		expect(audit.list).toHaveBeenCalledWith({
			from: '2026-10-31T18:30:00.000Z',
			to: '2026-11-30T18:30:00.000Z',
			page: 1,
			pageSize: 200,
		});
		expect(audit.list).toHaveBeenCalledTimes(2);
		expect(roles.findByKey).toHaveBeenCalledWith('administrator');
		expect(report.total).toBe(7);
		expect(report.rows.map((r) => [r.id, r.who, r.entityId, r.detail, r.categories])).toEqual([
			['a8', 'Rina Das', 'ent_a8', '', ['edits']],
			['a7', 'adm_gone', 'ent_a7', '', []],
			['a6', 'sudip', 'ent_a6', '', ['edits']],
			['a5', 'adm_down', 'ent_a5', 'holder: — → adm_x', ['takeovers']],
			// No one signed in, a reason that isn't words, dated before the day it was made.
			['a3', '', 'ent_a3', '', ['cancelled', 'backdated']],
			['a2', 'owner@saha-textile.test', null, 'state: locked → —', ['unlocks', 'superAdmin']],
			['a1', 'Rina Das', 'jv_1', 'narration: Rent → Rent for November · Typo', ['edits']],
		]);
		// Each person is looked up once.
		expect(admins.findById.mock.calls.filter(([id]) => id === 'adm_a')).toHaveLength(1);
		expect(report.counts).toEqual({
			all: 7,
			edits: 3,
			backdated: 1,
			cancelled: 1,
			unlocks: 1,
			takeovers: 1,
			superAdmin: 1,
		});
	});

	it('searches who, the action, the record and what changed, whatever the case, and counts what matches', async () => {
		const { service } = build();
		const ids = async (q: string) => (await service.auditReport(query({ q }))).rows.map((r) => r.id);
		expect(await ids('RINA')).toEqual(['a8', 'a1']);
		expect(await ids('jv_1')).toEqual(['a1']);
		expect(await ids('rent for')).toEqual(['a1']);
		expect(await ids('unlock')).toEqual(['a2']);
		expect((await service.auditReport(query({ q: 'rina' }))).counts).toMatchObject({
			all: 2,
			edits: 2,
			superAdmin: 0,
		});
	});

	it('shows one chip a page at a time', async () => {
		const { service } = build();
		const edits = await service.auditReport(query({ chip: 'edits', page: 2, pageSize: 2 }));
		expect([edits.rows.map((r) => r.id), edits.total]).toEqual([['a1'], 3]);
	});

	it('names no super admin when the role is gone', async () => {
		const report = await build({ noSuperRole: true }).service.auditReport(query());
		expect(report.counts.superAdmin).toBe(0);
	});

	it('gives an entry once when one written meanwhile moves it on to the next page', async () => {
		const [first, second] = [ENTRIES.slice(0, 2), ENTRIES.slice(1, 3)];
		const { service } = build({
			pages: [
				{ items: first, total: 201 },
				{ items: second, total: 202 },
			],
		});
		const report = await service.auditReport(query());
		expect(report.rows.map((r) => r.id).sort()).toEqual([...new Set(report.rows.map((r) => r.id))].sort());
		expect(report.total).toBe(3);
	});

	it('stops reading at an empty page, and at 10,000 entries', async () => {
		const short = build({ pages: [{ items: ENTRIES.slice(0, 2), total: 999 }] });
		expect((await short.service.auditReport(query())).total).toBe(2);
		expect(short.audit.list).toHaveBeenCalledTimes(2);
		const page = Array.from({ length: 200 }, (_, i) => entry(`x${i}`, { action: 'catalog.product.update' }));
		const endless = build({ pages: Array.from({ length: 60 }, () => ({ items: page, total: 99_999 })) });
		expect((await endless.service.auditReport(query())).total).toBe(0);
		expect(endless.audit.list).toHaveBeenCalledTimes(50);
	});
});
