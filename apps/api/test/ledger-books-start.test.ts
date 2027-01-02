import type { ChartOfAccounts, JournalLine } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';

/**
 * The general ledger and the books' start (FY 2025-26 audit V-14; audit 2 B-01, DT-03): nothing is posted before the
 * books start, but the opening balances on their eve; and V-18: balances read with a voucher's lines left out.
 */

const at = '2026-11-23T00:00:00.000Z';
const CHART: ChartOfAccounts = {
	groups: [
		{
			id: 'g_exp',
			systemKey: 'indirect_expenses',
			roles: [],
			name: 'Expenses',
			parentId: null,
			nature: 'expense',
			tradingAccount: false,
			order: 0,
			createdAt: at,
			updatedAt: at,
		},
	],
	ledgers: ['led_rent', 'led_fees'].map((id) => ({
		id,
		systemKey: null,
		roles: [],
		name: id,
		groupId: 'g_exp',
		nature: 'expense' as const,
		handPosting: true,
		active: true,
		createdAt: at,
		updatedAt: at,
		updatedBy: null,
	})),
};

function build(
	profile: unknown,
	scope = { all: true, ids: [] as string[] },
	options: {
		locks?: unknown[];
		filings?: unknown[];
		companies?: unknown;
		vouchers?: Record<string, unknown>[];
		closes?: unknown[];
	} = {},
) {
	const inserted: unknown[] = [];
	const store = new Map((options.vouchers ?? []).map((voucher) => [String(voucher['id']), voucher]));
	const books = {
		findVoucherByKey: async (key: string) =>
			[...store.values()].find((voucher) => voucher['idempotencyKey'] === key) ?? null,
		getVoucher: async (id: string) => store.get(id) ?? null,
		versionsOf: async () => [],
		markReversed: vi.fn(
			async (id: string, reversedById: string) => void store.set(id, { ...store.get(id), reversedById }),
		),
		listVouchers: vi.fn(async (_query: unknown) => ({ items: [...store.values()], total: store.size })),
		insertVoucher: vi.fn(async (voucher: Record<string, unknown>) => {
			inserted.push(voucher);
			store.set(String(voucher['id']), voucher);
		}),
		balancesAt: vi.fn(async () => ({ led_capital: -100_000, led_pl: 5_000, led_cash: 95_000 })),
	};
	const unused = {} as never;
	const numbers = { issue: vi.fn(async () => 'JV/25-26/000001') };
	const service = new LedgerService(
		books as never,
		{ list: async () => options.locks ?? [] } as never,
		unused,
		{ getProfile: async () => profile } as never,
		{ list: async () => [{ id: 'loc_bar', active: true, gstRegistrationId: null }] } as never,
		{ withTransaction: (work: (c: object) => Promise<unknown>) => work({}) } as never,
		{ append: async () => undefined } as never,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		{ list: async () => options.filings ?? [] } as never,
		numbers as never,
		{ scope: async () => scope } as never,
		unused,
		undefined,
		undefined,
		undefined,
		undefined,
		options.companies as never,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		{ list: async () => options.closes ?? [] } as never,
	);
	vi.spyOn(service, 'chart').mockResolvedValue(CHART);
	return { service, books, inserted, numbers };
}

const request = (date: string, over: Record<string, unknown> = {}) => ({
	kind: 'journal' as const,
	date,
	narration: 'Depreciation',
	source: { type: 'depreciation' as const, id: date.slice(0, 7) },
	idempotencyKey: `dep:${date}`,
	lines: [
		{ ledger: { id: 'led_rent' }, locationId: 'loc_bar', debitPaise: 100 },
		{ ledger: { id: 'led_fees' }, locationId: 'loc_bar', creditPaise: 100 },
	],
	...over,
});

describe('posting and the books’ start (V-14, DT-03)', () => {
	it('refuses a voucher dated before the books start', async () => {
		const { service, inserted } = build({ booksStartOn: '2025-04-01' });
		await expect(service.post(request('2021-10-31'), {} as never)).rejects.toMatchObject({
			response: { message: 'voucher_problem:before_books_start' },
		});
		expect(inserted).toHaveLength(0);
	});

	it('posts the opening on the books’ eve, any voucher from their first day, and any day with no start set', async () => {
		const { service, inserted } = build({ booksStartOn: '2025-04-01' });
		await service.post(request('2025-03-31', { kind: 'opening', idempotencyKey: 'opening:books' }), {} as never);
		await service.post(request('2025-04-30'), {} as never);
		await build({ booksStartOn: null }).service.post(request('2021-10-31'), {} as never);
		await build(null).service.post(request('2021-10-31'), {} as never);
		expect(inserted).toHaveLength(2);
	});
});

describe('whether a day is from before the books', () => {
	it.each([
		['2025-03-31', '2025-04-01', true],
		['2025-04-01', '2025-04-01', false],
		// No start set: every day is inside the books.
		['2021-10-31', null, false],
	])('%s, the books starting on %s: %s', async (day, booksStartOn, before) => {
		expect(await build({ booksStartOn }).service.beforeBooks(day)).toBe(before);
	});

	it('before Settings › Company is saved: no', async () => {
		expect(await build(null).service.beforeBooks('2021-10-31')).toBe(false);
	});
});

describe('an entry older than the books reversed on its own page (V-14)', () => {
	const START = { booksStartOn: '2025-04-01', financialYearStartMonth: 4 };
	const older = (over: Record<string, unknown> = {}) => ({
		id: 'jv_old',
		number: 'JV/21-22/000007',
		kind: 'journal',
		date: '2021-10-31',
		narration: 'Depreciation for 2021-10',
		source: { type: 'depreciation', id: '2021-10', number: null },
		idempotencyKey: 'depreciation:2021-10',
		reversedById: null,
		reversalOfId: null,
		replaced: false,
		attachments: [],
		lines: [
			{ ledgerId: 'led_rent', locationId: 'loc_bar', debitPaise: 95_000, creditPaise: 0, narration: '' },
			{ ledgerId: 'led_fees', locationId: 'loc_bar', debitPaise: 0, creditPaise: 95_000, narration: '' },
		],
		...over,
	});
	const administrator = { userId: 'adm_owner', administrator: true, permissions: ['accounts.post'] } as never;
	const write = (date: string, over: Record<string, unknown> = {}) => ({
		date,
		reason: 'Held in the opening balances already',
		idempotencyKey: 'rev-key-0001',
		...over,
	});
	const refusal = (message: string, params?: Record<string, string>) => ({
		response: { message, ...(params ? { issues: [expect.objectContaining({ params })] } : {}) },
	});

	it('goes onto the books’ eve, by the Administrator alone, and the same key gives the first reversal back', async () => {
		const { service, inserted } = build(START, undefined, { vouchers: [older()] });
		expect((await service.voucher('jv_old')).booksEve).toBe('2025-03-31');
		await expect(
			service.reverseEntry('jv_old', write('2025-03-31'), { userId: 'adm_acc', administrator: false } as never),
		).rejects.toMatchObject(refusal('reverse_super_admin_only'));
		const reversal = await service.reverseEntry('jv_old', write('2025-03-31'), administrator);
		expect(reversal).toMatchObject({ date: '2025-03-31', reversalOfId: 'jv_old', totalPaise: 95_000 });
		expect(await service.reverseEntry('jv_old', write('2025-03-31'), administrator)).toEqual(reversal);
		expect(inserted).toHaveLength(1);
		expect((await service.voucher('jv_old')).booksEve).toBeNull();
		await expect(
			service.reverseEntry('jv_old', write('2025-03-31', { idempotencyKey: 'rev-key-0002' }), administrator),
		).rejects.toMatchObject(refusal('voucher_problem:already_reversed'));
	});

	it('lets nothing dated inside the books past its document, and no other day before the books', async () => {
		const inside = older({ id: 'jv_in', date: '2025-04-30', idempotencyKey: 'depreciation:2025-04' });
		const { service } = build(START, undefined, { vouchers: [older(), inside] });
		expect((await service.voucher('jv_in')).booksEve).toBeNull();
		await expect(service.reverseEntry('jv_in', write('2025-04-30'), administrator)).rejects.toMatchObject(
			refusal('voucher_posted_by_document', { document: 'depreciation' }),
		);
		await expect(service.reverseEntry('jv_old', write('2025-03-30'), administrator)).rejects.toMatchObject(
			refusal('voucher_problem:before_books_start'),
		);
		// Without a books start no day is before it.
		await expect(
			build(null, undefined, { vouchers: [older()] }).service.reverseEntry(
				'jv_old',
				write('2025-03-31'),
				administrator,
			),
		).rejects.toMatchObject(refusal('voucher_posted_by_document'));
	});

	it('refuses a document that would be left saying posted, whatever its date', async () => {
		for (const [type, idempotencyKey] of [
			['purchaseEntry', 'purchaseEntry:pe_1'],
			['fixedAsset', 'fixedAssetDisposal:fa_1:1'],
		]) {
			const { service } = build(START, undefined, {
				vouchers: [older({ source: { type, id: 'doc_1', number: null }, idempotencyKey })],
			});
			expect((await service.voucher('jv_old')).booksEve).toBeNull();
			await expect(service.reverseEntry('jv_old', write('2025-03-31'), administrator)).rejects.toMatchObject(
				refusal('voucher_posted_by_document', { document: String(type) }),
			);
		}
	});

	it('names the first day that takes it once the first year is closed, or its month or the eve is shut', async () => {
		const lock = (month: string) => ({ month, part: 'journal', state: 'locked', by: null });
		const cases: [{ locks?: unknown[]; closes?: unknown[] }, string][] = [
			[{ locks: [lock('2025-03')] }, '2025-04-01'],
			[{ locks: [lock('2025-04'), lock('2025-05')] }, '2025-06-01'],
			[{ closes: [{ year: '2025-26', closedAt: at }] }, '2026-04-01'],
		];
		for (const [options, bookOn] of cases) {
			const { service, inserted } = build(START, undefined, { vouchers: [older()], ...options });
			await expect(service.reverseEntry('jv_old', write('2025-03-31'), administrator)).rejects.toMatchObject(
				refusal('books_eve_shut', { eve: '2025-03-31', bookOn }),
			);
			// That day takes it, as an entry of its own year.
			await service.reverseEntry('jv_old', write(bookOn), administrator);
			expect(inserted).toEqual([expect.objectContaining({ date: bookOn, reversalOfId: 'jv_old' })]);
		}
	});

	it('offers a day the whole reversal can go on: its input tax is never parked, so a filed return is passed over', async () => {
		const input = { ...CHART.ledgers[0]!, id: 'led_igst', roles: ['input_igst'], systemKey: 'input_igst' };
		const lines = [
			{ ledgerId: 'led_igst', debitPaise: 1_800, creditPaise: 0 },
			{ ledgerId: 'led_rent', debitPaise: 0, creditPaise: 1_800 },
		].map((line) => ({ ...line, locationId: 'loc_bar', narration: '', gstRegistrationId: 'reg_wb' }));
		const { service } = build(START, undefined, {
			vouchers: [older({ lines })],
			locks: [{ month: '2025-03', part: 'journal', state: 'locked', by: null }],
			filings: [{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2025-04', months: [] }],
		});
		vi.spyOn(service, 'chart').mockResolvedValue({ ...CHART, ledgers: [...CHART.ledgers, input] });
		await expect(service.reverseEntry('jv_old', write('2025-03-31'), administrator)).rejects.toMatchObject(
			refusal('books_eve_shut', { eve: '2025-03-31', bookOn: '2025-05-01' }),
		);
	});

	it('lists what still stands before the books, and nothing while no start is set', async () => {
		const { service, books } = build(START, undefined, { vouchers: [older()] });
		expect(await service.vouchersBeforeBooks({ page: 1, pageSize: 25 })).toMatchObject({
			total: 1,
			page: 1,
			pageSize: 25,
			booksStartOn: '2025-04-01',
		});
		expect(books.listVouchers.mock.calls[0]?.[0]).toMatchObject({ to: '2025-03-31', standingBefore: '2025-03-31' });
		expect(await build(null).service.vouchersBeforeBooks({ page: 1, pageSize: 25 })).toEqual({
			items: [],
			total: 0,
			page: 1,
			pageSize: 25,
			booksStartOn: null,
		});
	});
});

describe('balances with a voucher left out (V-18)', () => {
	const profit: JournalLine[] = [
		{
			ledgerId: 'led_pl',
			locationId: 'loc_bar',
			debitPaise: 0,
			creditPaise: 5_000,
			narration: '',
			gstRegistrationId: null,
		},
		{
			ledgerId: 'led_capital',
			locationId: 'loc_bar',
			debitPaise: 5_000,
			creditPaise: 0,
			narration: '',
			gstRegistrationId: null,
		},
	];

	it('takes the lines back out wherever the person reads, and reads as before without any', async () => {
		const owner = { userId: 'adm_owner' } as never;
		const everyone = build(null);
		expect(await everyone.service.balancesAtLocations('2026-03-31', owner, [], profit)).toEqual({
			led_capital: -105_000,
			led_pl: 10_000,
			led_cash: 95_000,
		});
		expect(await everyone.service.balancesAtLocations('2026-03-31', owner, ['loc_bar'], profit)).toMatchObject({
			led_capital: -105_000,
		});
		expect(await everyone.service.balances('2026-03-31', owner)).toEqual({
			led_capital: -100_000,
			led_pl: 5_000,
			led_cash: 95_000,
		});
		// A manager of another store reads none of the head office's lines.
		const shop = build(null, { all: false, ids: ['loc_shop'] });
		expect(await shop.service.balancesAtLocations('2026-03-31', owner, [], profit)).toMatchObject({
			led_capital: -100_000,
		});
	});
});

describe('a year-end adjustment into a locked month (A-27 second-pass review)', () => {
	const lock = (state: string, part = 'stock') => ({ month: '2027-03', part, state });

	it('posts a count’s closing-year differences into a month locked or closed for ordinary entries, nothing else', async () => {
		const stockAdjustment = (over: Record<string, unknown> = {}) =>
			request('2027-03-31', { kind: 'document', source: { type: 'stockAdjustment', id: 'sa_1' }, ...over });
		for (const state of ['locked', 'closed_for_staff']) {
			const { service, inserted } = build({ booksStartOn: '2025-04-01' }, undefined, { locks: [lock(state)] });
			await expect(service.post(stockAdjustment(), {} as never)).rejects.toMatchObject({
				response: { message: `voucher_problem:period_${state === 'locked' ? 'locked' : 'closed_for_staff'}` },
			});
			await service.post(
				stockAdjustment({ yearEndAdjustment: true, idempotencyKey: `sa:${state}` }),
				{} as never,
			);
			expect(inserted).toHaveLength(1);
		}
	});

	it('names the months an input tax reversal can’t go into: filed for the GSTIN or purchases not open', async () => {
		const filing = (gstRegistrationId: string, returnType: string, month: string, months: string[] = []) => ({
			gstRegistrationId,
			returnType,
			month,
			months,
		});
		const { service } = build({ booksStartOn: '2025-04-01' }, undefined, {
			locks: [
				lock('locked', 'purchases'),
				{ month: '2027-05', part: 'purchases', state: 'closed_for_staff' },
				{ month: '2027-06', part: 'sales', state: 'locked' },
			],
			filings: [
				filing('reg_wb', 'GSTR-3B', '2027-04'),
				filing('reg_wb', 'GSTR-1', '2027-07'),
				filing('reg_wb', 'CMP-08', '2027-09', ['2027-07', '2027-08', '2027-09']),
				filing('reg_od', 'GSTR-3B', '2027-10'),
			],
		});
		expect([...(await service.closedForInputTax('reg_wb'))].sort()).toEqual([
			'2027-03',
			'2027-04',
			'2027-05',
			'2027-07',
			'2027-08',
			'2027-09',
		]);
	});
});

describe('the books start a posting reads (DT-03, second pass)', () => {
	it('is never empty: the company’s proposed day, set at once, when none is saved; and a refused voucher takes no number', async () => {
		const companies = { booksStartFor: vi.fn(async (_day: string) => '2025-04-01') };
		const { service, inserted, numbers } = build({ booksStartOn: null }, undefined, { companies });
		await expect(service.post(request('2021-10-31'), {} as never)).rejects.toMatchObject({
			response: { message: 'voucher_problem:before_books_start' },
		});
		expect(companies.booksStartFor).toHaveBeenCalledWith('2021-10-31');
		// Refused before a journal number is taken.
		expect(numbers.issue).not.toHaveBeenCalled();
		await service.post(request('2025-04-30'), {} as never);
		expect(inserted).toHaveLength(1);
		expect(numbers.issue).toHaveBeenCalledTimes(1);
		// A day saved is read as it is.
		const saved = build({ booksStartOn: '2025-04-01' }, undefined, { companies });
		await saved.service.post(request('2025-05-31'), {} as never);
		expect(companies.booksStartFor).toHaveBeenCalledTimes(2);
	});
});
