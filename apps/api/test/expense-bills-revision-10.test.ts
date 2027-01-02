import { BadRequestException } from '@nestjs/common';
import 'reflect-metadata';

import { ExpenseBill as ExpenseBillSchema, type ExpenseBill, type ExpenseBillWrite } from '@saha-textile/contracts';
import { expenseBillTotals } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { ExpenseBillsService, prepaidLedgers } from '../src/expense-bills/expense-bills';
import { dayChecks, dayRefusal } from './day-checks';
import { OPEN_REGISTER, STILL_TAX_DAY } from './bill-register-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('eb_problem_', 'pur_problem_', 'undo_problem_');

/**
 * Brief 26 revision 10 on expense bills: a recharge billed at once to Prepaid expenses (H3), the supplier's credit and
 * debit notes (H4), equipment that is a fixed asset (H5), and the bill's files (H6).
 */

const NOW = new Date('2026-11-30T06:30:00.000Z');
const ca = { userId: 'adm_ca', permissions: ['accounts.post'] } as never;
const SUPPLIER = {
	id: 'sup_msg',
	shortName: 'MSG91',
	legalName: 'Walkover Web Solutions',
	gstin: '23AAACW1234A1Z5',
	paymentTermsDays: 0,
	address: { line: '', city: '', pin: '' },
};
const LOCATIONS = [{ id: 'loc_bar', name: 'Barasat', active: true, stateCode: '19', gstRegistrationId: 'reg_wb' }];
const REGISTRATIONS = [
	{ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', terms: [{ from: '2020-01-01', kind: 'regular', scheme: 'monthly' }] },
];
const CHART = {
	groups: [],
	ledgers: [
		{ id: 'led_sms', name: 'SMS and email charges', nature: 'expense', active: true, handPosting: true },
		{ id: 'led_prepaid', name: 'Prepaid expenses', nature: 'asset', active: true, roles: ['prepaid_expenses'] },
		{ id: 'led_prepaid_old', name: 'Old', nature: 'asset', active: false, roles: ['prepaid_expenses'] },
	],
};
const line = (over: Partial<ExpenseBillWrite['lines'][number]> = {}) => ({
	expenseLedgerId: 'led_sms',
	what: 'SMS credits',
	sac: '',
	taxableINR: 10_000,
	gstRatePct: 18,
	credit: 'claim' as const,
	blockedClause: '',
	...over,
});
const write = (over: Partial<ExpenseBillWrite> = {}): ExpenseBillWrite => ({
	supplierId: 'sup_msg',
	billNumber: 'MSG/1',
	billDate: '2026-11-03',
	locationId: 'loc_bar',
	lines: [line()],
	note: '',
	...over,
});
const bill = (over: Partial<ExpenseBill> = {}): ExpenseBill =>
	ExpenseBillSchema.parse({
		...write({ lines: [line(), line({ what: 'Sender ID', taxableINR: 500 })] }),
		...expenseBillTotals([line(), line({ what: 'Sender ID', taxableINR: 500 })], true),
		id: 'eb_1',
		number: 'EB/26-27/000041',
		status: 'posted',
		interState: true,
		voucherId: 'jv_bill',
		postedAt: null,
		postedBy: null,
		createdAt: '2026-11-03T06:00:00.000Z',
		updatedAt: '2026-11-03T06:00:00.000Z',
		version: 2,
		...over,
	});

function build(
	options: {
		stored?: ExpenseBill | null;
		assets?: boolean;
		others?: ExpenseBill[];
		posted?: ExpenseBill[];
		supplier?: Record<string, unknown>;
	} = {},
) {
	const bills = {
		list: vi.fn(async () => options.posted ?? []),
		get: vi.fn(async (id: string) =>
			id === 'eb_1'
				? options.stored === undefined
					? bill()
					: options.stored
				: ((options.others ?? []).find((b) => b.id === id) ?? null),
		),
		save: vi.fn(async (next: ExpenseBill, _expected: number | null, _context?: unknown) => next),
	};
	const ledger = {
		post: vi.fn(async (_request: { lines: unknown[] }) => ({ id: 'jv_9' })),
		// A cancel has the ledger turn the bill's own vouchers round, by their keys.
		reverseByKey: vi.fn(async () => ({ id: 'jv_10' })),
		voucherByKey: async () => null,
		chart: async () => CHART,
		ledgerName: async (id: string | null) => (id ? `${id} by name` : null),
		attachmentLinks: vi.fn(async (files: { assetId: string; name: string }[]) =>
			files.map((f) => ({ ...f, url: `https://cdn/${f.assetId}` })),
		),
	};
	const log = { append: vi.fn(async () => undefined) };
	let tags = 6;
	const assets = {
		assetLedgerFor: vi.fn(async (kind: string) => `led_fa_${kind}`),
		forBill: vi.fn(async (input: { name: string; categoryKey: string }) => {
			if (input.categoryKey === 'spaceships') throw new BadRequestException('asset_category_unknown');
			return input;
		}),
		// The register counts in the step: each asset's tag is the next.
		addForBill: vi.fn(async (asset: { name: string }, _reference: string, _now: Date, _context: unknown) => {
			tags += 1;
			return { id: `fa_${asset.name}`, tag: `FA-000${tags}` };
		}),
		// The register's own answer for an asset with a month's depreciation on it.
		cancelWithBill: vi.fn(async (_ids: readonly string[]) => {
			throw new BadRequestException('expense_bill_asset_depreciated');
		}),
	};
	const service = new ExpenseBillsService(
		bills as never,
		{
			findById: async (id: string) => (id === 'sup_msg' ? (options.supplier ?? SUPPLIER) : null),
			claimPrepayments: async () => undefined,
		} as never,
		{ list: async () => LOCATIONS } as never,
		{ listRegistrations: async () => REGISTRATIONS } as never,
		ledger as never,
		{ issue: async () => 'EB/26-27/000042' } as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		{ insert: vi.fn(), forDocument: vi.fn() } as never,
		log as never,
		null,
		null,
		null,
		(options.assets === false ? null : assets) as never,
		null,
		null,
		OPEN_REGISTER,
		null,
		STILL_TAX_DAY,
		dayChecks(),
	);
	return { service, bills, ledger, log, assets };
}

describe('H3: a recharge billed at once goes to Prepaid expenses', () => {
	it('offers the active Prepaid expenses ledger on every line', async () => {
		expect(prepaidLedgers(CHART as never).map((l) => l.id)).toEqual(['led_prepaid']);
		const { service } = build();
		expect((await service.form()).prepaidLedgerId).toBe('led_prepaid');
		const saved = await service.create(write({ lines: [line({ expenseLedgerId: 'led_prepaid' })] }), NOW);
		expect(saved.lines[0]?.expenseLedgerId).toBe('led_prepaid');
		await expect(service.create(write({ lines: [line({ expenseLedgerId: 'led_prepaid_old' })] }))).rejects.toThrow(
			'expense_bill_not_an_expense',
		);
	});
});

describe('H3: cancelling a recharge that was used', () => {
	const recharge = (id: string, taxableINR: number, over: Partial<ExpenseBill> = {}) =>
		bill({ id, lines: [line({ expenseLedgerId: 'led_prepaid', taxableINR, gstRatePct: 0 })], ...over });
	const used = (amountINR: number) => ({
		...SUPPLIER,
		prepaidUses: [{ id: 'u1', date: '2026-11-30', amountINR, note: '', journalVoucherId: 'jv_u' }],
	});

	it('refuses while its uses would be more than the other recharges hold, and cancels once they are covered', async () => {
		const first = recharge('eb_1', 5_000);
		const refused = build({ stored: first, posted: [first], supplier: used(3_250) });
		await expect(refused.service.cancel('eb_1', 'Typed twice', ca)).rejects.toThrow('expense_bill_prepaid_used');
		expect(refused.bills.list).toHaveBeenCalledWith({ supplierId: 'sup_msg', status: 'posted' });
		const covered = build({ stored: first, posted: [first, recharge('eb_2', 4_000)], supplier: used(3_250) });
		await expect(covered.service.cancel('eb_1', 'Typed twice', ca)).resolves.toMatchObject({ status: 'cancelled' });
		// A supplier with no uses at all, and one no longer found, cancel freely.
		await expect(
			build({ stored: first, posted: [first] }).service.cancel('eb_1', 'Typed twice', ca),
		).resolves.toMatchObject({ status: 'cancelled' });
		const gone = recharge('eb_1', 5_000, { supplierId: 'sup_gone' });
		await expect(build({ stored: gone, posted: [gone] }).service.cancel('eb_1', 'x', ca)).resolves.toMatchObject({
			status: 'cancelled',
		});
	});

	it('refuses their credit note on a recharge line that would take back what was used, but not on another line', async () => {
		const first = bill({
			lines: [
				line({ expenseLedgerId: 'led_prepaid', taxableINR: 5_000, gstRatePct: 0 }),
				line({ what: 'Sender ID', taxableINR: 600, gstRatePct: 0 }),
			],
		});
		const note = (lines: { line: number; taxableINR: number }[]) => ({
			number: 'CN-7',
			date: '2026-11-30',
			lines,
			version: 2,
		});
		const refused = build({ stored: first, posted: [first], supplier: used(3_250) });
		await expect(
			refused.service.creditNote('eb_1', note([{ line: 0, taxableINR: 2_000 }]), ca, NOW),
		).rejects.toThrow('expense_bill_prepaid_used');
		const fine = build({ stored: first, posted: [first], supplier: used(3_250) });
		await expect(
			fine.service.creditNote('eb_1', note([{ line: 0, taxableINR: 1_750 }]), ca, NOW),
		).resolves.toMatchObject({ creditedINR: 1_750 });
		const other = build({ stored: first, posted: [first], supplier: used(5_000) });
		await expect(
			other.service.creditNote('eb_1', note([{ line: 1, taxableINR: 100 }]), ca, NOW),
		).resolves.toMatchObject({ creditedINR: 100 });
		expect(other.bills.list).not.toHaveBeenCalled();
	});

	it('checks nothing for a bill with no recharge on it, a draft, or books without Prepaid expenses', async () => {
		const plain = build({ supplier: used(3_250) });
		await expect(plain.service.cancel('eb_1', 'Wrong', ca)).resolves.toMatchObject({ status: 'cancelled' });
		expect(plain.bills.list).not.toHaveBeenCalled();
		const draft = build({ stored: recharge('eb_1', 5_000, { status: 'draft' }), supplier: used(3_250) });
		await expect(draft.service.cancel('eb_1', 'Wrong', ca)).resolves.toMatchObject({ status: 'cancelled' });
		const noPrepaid = build({ stored: recharge('eb_1', 5_000), supplier: used(3_250) });
		noPrepaid.ledger.chart = async () => ({
			...CHART,
			ledgers: CHART.ledgers.filter((l) => l.id !== 'led_prepaid'),
		});
		await expect(noPrepaid.service.cancel('eb_1', 'Wrong', ca)).resolves.toMatchObject({ status: 'cancelled' });
	});
});

describe('H4: the supplier’s credit and debit notes', () => {
	const note = { number: 'CN/2026/0912', date: '2026-11-12', lines: [{ line: 0, taxableINR: 1_000 }], version: 2 };

	it('reverses that much of the expense and its credit, and lowers what we owe', async () => {
		const { service, ledger, log } = build();
		const saved = await service.creditNote('eb_1', note, ca, NOW);
		expect((ledger.post.mock.calls[0]?.[0] as { lines: unknown[] }).lines).toEqual([
			{ ledger: { id: 'led_sms' }, locationId: 'loc_bar', creditPaise: 100_000 },
			{ ledger: { role: 'input_igst' }, locationId: 'loc_bar', creditPaise: 18_000 },
			{ ledger: { role: 'creditors_control' }, locationId: 'loc_bar', debitPaise: 118_000 },
		]);
		expect(saved).toMatchObject({
			creditedINR: 1_180,
			creditNotes: [
				{ number: 'CN/2026/0912', taxableINR: 1_000, igstINR: 180, totalINR: 1_180, journalVoucherId: 'jv_9' },
			],
		});
		expect(log.append).toHaveBeenCalledWith(
			'adm_ca',
			'expenseBill.creditNote',
			'expenseBill',
			'eb_1',
			[],
			{
				number: 'CN/2026/0912',
				totalINR: 1_180,
			},
			{ session: 'tx' },
		);
		// Dated the 12th and keyed on the 30th: the books' own line of the log says so, with whose note it is.
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			stamp: { date: '2026-11-12', keyedLate: 18, kind: 'supplierBills' },
			about: { party: bill().supplierName },
		});
		// A second note on a bill credited before adds to it; an unnumbered bill's own number is used.
		const again = build({
			stored: bill({ number: null, creditedINR: 1_180, creditNotes: saved.creditNotes }),
		});
		const twice = await again.service.creditNote('eb_1', { ...note, number: 'CN/2' }, undefined, NOW);
		expect([twice.creditedINR, twice.creditNotes?.length]).toEqual([2_360, 2]);
	});

	it('refuses a draft, a stale bill, a bill from abroad, a date out of range, and more than is left of a line', async () => {
		const attempt = (stored: ExpenseBill | null, over = {}) =>
			build({ stored }).service.creditNote('eb_1', { ...note, ...over }, ca, NOW);
		await expect(attempt(bill({ status: 'draft' }))).rejects.toThrow('expense_bill_not_posted');
		await expect(attempt(bill(), { version: 1 })).rejects.toThrow('expense_bill_changed');
		await expect(attempt(bill({ reverseCharge: true }))).rejects.toThrow('expense_bill_note_reverse_charge');
		await expect(attempt(bill(), { date: '2026-12-01' })).rejects.toMatchObject(dayRefusal('paid_in_future'));
		await expect(attempt(bill(), { date: '2026-11-02' })).rejects.toMatchObject(
			dayRefusal('expense_bill_note_before_bill'),
		);
		await expect(attempt(bill(), { lines: [{ line: 7, taxableINR: 1 }] })).rejects.toThrow(
			'expense_bill_note_line_unknown',
		);
		await expect(attempt(bill(), { lines: [{ line: 1, taxableINR: 501 }] })).rejects.toThrow(
			'expense_bill_note_over_line',
		);
	});

	it('takes their debit note as a further bill linked to a posted bill of the same supplier', async () => {
		const { service } = build({ others: [bill({ id: 'eb_first' }), bill({ id: 'eb_draft', status: 'draft' })] });
		expect((await service.create(write({ againstBillId: 'eb_first' }), NOW)).againstBillId).toBe('eb_first');
		for (const first of ['eb_draft', 'eb_gone']) {
			await expect(service.create(write({ againstBillId: first }), NOW)).rejects.toThrow(
				'expense_bill_against_unknown',
			);
		}
		const other = build({ others: [bill({ id: 'eb_other', supplierId: 'sup_x' })] });
		await expect(other.service.create(write({ againstBillId: 'eb_other' }), NOW)).rejects.toThrow(
			'expense_bill_against_unknown',
		);
	});

	it('won’t cancel a bill a credit note was recorded on, or one whose equipment the register can’t let go', async () => {
		const noted = bill({
			creditNotes: [
				{
					id: 'n',
					number: 'CN',
					date: '2026-11-12',
					lines: [],
					taxableINR: 0,
					cgstINR: 0,
					sgstINR: 0,
					igstINR: 0,
					blockedTaxINR: 0,
					totalINR: 0,
					journalVoucherId: 'jv',
				},
			],
		});
		await expect(build({ stored: noted }).service.cancel('eb_1', 'Wrong', ca)).rejects.toThrow(
			'expense_bill_has_credit_notes',
		);
		await expect(
			build({ stored: bill({ assets: [{ id: 'fa_1', tag: 'FA-1', line: 0 }] }) }).service.cancel(
				'eb_1',
				'Wrong',
				ca,
			),
		).rejects.toThrow('expense_bill_asset_depreciated');
	});
});

describe('H5: equipment on a bill', () => {
	const laptop = line({
		what: 'Laptop for the accounts desk',
		taxableINR: 62_000,
		asset: { categoryKey: 'computers', putToUseOn: '2026-11-04', locationId: null },
	});

	it('books an asset line to its kind’s ledger and, once posted, adds it to the register at its cost', async () => {
		const { service, bills, assets } = build();
		const draft = await service.create(write({ lines: [laptop, line()] }), NOW);
		expect(draft.lines.map((l) => l.expenseLedgerId)).toEqual(['led_fa_computers', 'led_sms']);
		const blocked = {
			...laptop,
			credit: 'blocked' as const,
			blockedClause: 'd',
			asset: { categoryKey: 'computers', putToUseOn: '2026-11-04', locationId: 'loc_g' },
		};
		bills.get.mockResolvedValueOnce(
			bill({
				status: 'draft',
				number: null,
				supplierName: 'MSG91',
				lines: [{ ...laptop, expenseLedgerId: 'led_fa_computers' }, blocked, line()],
			}),
		);
		const posted = await service.post('eb_1', ca, NOW);
		expect(assets.forBill.mock.calls.map((c) => c[0])).toEqual([
			{
				name: 'Laptop for the accounts desk',
				categoryKey: 'computers',
				locationId: 'loc_bar',
				costINR: 62_000,
				putToUseOn: '2026-11-04',
				inputGst: 'claimed',
			},
			expect.objectContaining({ locationId: 'loc_g', costINR: 73_160, inputGst: 'blocked' }),
		]);
		// In the step that posts the bill, under its number, one after the other; the bill is saved once, with both.
		expect(assets.addForBill.mock.calls.map(([, ...rest]) => rest)).toEqual([
			['EB/26-27/000042 · MSG91', NOW, { session: 'tx' }],
			['EB/26-27/000042 · MSG91', NOW, { session: 'tx' }],
		]);
		expect(posted.assets).toEqual([
			{ id: 'fa_Laptop for the accounts desk', tag: 'FA-0007', line: 0 },
			{ id: 'fa_Laptop for the accounts desk', tag: 'FA-0008', line: 1 },
		]);
		expect(bills.save).toHaveBeenCalledTimes(2);
		expect(bills.save).toHaveBeenLastCalledWith(posted, 2, { session: 'tx' });
		// A bill with no asset line posts as before, the register untouched.
		const plain = build();
		plain.bills.get.mockResolvedValueOnce(bill({ status: 'draft', number: null }));
		expect((await plain.service.post('eb_1', ca, NOW)).assets).toBeUndefined();
		expect(plain.assets.forBill).not.toHaveBeenCalled();
	});

	it('leaves the bill a draft when the register refuses a line, before anything is posted', async () => {
		const refused = async (over: Partial<typeof laptop>, code: string) => {
			const { service, bills, ledger } = build();
			bills.get.mockResolvedValueOnce(
				bill({ status: 'draft', number: null, lines: [{ ...laptop, expenseLedgerId: 'led_x', ...over }] }),
			);
			await expect(service.post('eb_1', ca, NOW)).rejects.toThrow(code);
			expect(ledger.post).not.toHaveBeenCalled();
			expect(bills.save).not.toHaveBeenCalled();
		};
		await refused({ taxableINR: 0 }, 'expense_bill_asset_no_cost');
		await refused(
			{ asset: { categoryKey: 'spaceships', putToUseOn: '2026-11-04', locationId: null } },
			'asset_category_unknown',
		);
	});

	it('refuses an asset line where Fixed assets aren’t part of the build, and adds none after posting there', async () => {
		const { service } = build({ assets: false });
		await expect(service.create(write({ lines: [laptop] }), NOW)).rejects.toThrow(
			'expense_bill_assets_unavailable',
		);
		const noAssets = build({ assets: false });
		noAssets.bills.get.mockResolvedValueOnce(
			bill({ status: 'draft', number: null, lines: [{ ...laptop, expenseLedgerId: 'led_fa_computers' }] }),
		);
		expect((await noAssets.service.post('eb_1', ca, NOW)).assets).toEqual([]);
	});
});

describe('H6: the bill’s files', () => {
	const files = [{ assetId: 'ma_1', name: 'INV-2026-11-88214.pdf' }];

	it('keeps a new list over the version read, logs it, and gives each file a link', async () => {
		const { service, bills, log } = build({ stored: bill({ attachments: files }) });
		const saved = await service.attach('eb_1', { attachments: files, version: 2 }, ca);
		expect(saved.attachments).toEqual(files);
		// The bill and its line in the edit log are one step.
		expect(bills.save).toHaveBeenCalledExactlyOnceWith(expect.anything(), 2, { session: 'tx' });
		expect(log.append).toHaveBeenCalledExactlyOnceWith(
			'adm_ca',
			'expenseBill.attachments',
			'expenseBill',
			'eb_1',
			[],
			{ files: ['INV-2026-11-88214.pdf'] },
			{ session: 'tx' },
		);
		expect(await service.attachmentLinks('eb_1')).toEqual([{ ...files[0], url: 'https://cdn/ma_1' }]);
		expect(await build().service.attachmentLinks('eb_1')).toEqual([]);
		await build().service.attach('eb_1', { attachments: [], version: 2 }, undefined);
	});

	it('refuses a cancelled bill and a stale one', async () => {
		await expect(
			build({ stored: bill({ status: 'cancelled' }) }).service.attach(
				'eb_1',
				{ attachments: files, version: 2 },
				ca,
			),
		).rejects.toThrow('expense_bill_cancelled');
		await expect(build().service.attach('eb_1', { attachments: files, version: 1 }, ca)).rejects.toThrow(
			'expense_bill_changed',
		);
	});
});
