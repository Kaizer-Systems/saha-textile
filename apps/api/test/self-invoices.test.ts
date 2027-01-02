import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PaymentVoucher, RcmChoice, SelfInvoice, TaxRuleEntry } from '@saha-textile/contracts';
import { GST_LAW } from '@saha-textile/core-domain';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { paymentVoucherData, selfInvoiceData } from '../src/documents/self-invoice-print';
import {
	PaymentVouchersController,
	PurchasePaymentVouchersController,
	SelfInvoicesController,
} from '../src/self-invoices/self-invoices.controller';
import { SelfInvoicesModule } from '../src/self-invoices/self-invoices.module';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { dayChecks, dayRefusal } from './day-checks';
import { payingCash } from './cash-memory';
import { NO_OPENINGS, paidAheadOf } from './no-openings';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('si_problem_', 'pur_problem_', 'eb_problem_', 'location_problem_');

/** What isn't there (any more), as the admin words it. */
const gone = (code: string) => ({ status: 404, response: { issues: [{ code }] } });

/** Reverse charge: self-invoices and payment vouchers (accounts brief D2–D4, decision D5). */

const NOW = new Date('2026-11-21T06:30:00.000Z');
const owner = { userId: 'adm_owner', permissions: ['accounts.lock'] } as never;
const manager = { userId: 'adm_manager', permissions: [] } as never;
const choice = (key: string, patch: Partial<RcmChoice> = {}): RcmChoice => ({
	templateCode: 'RS-RCM',
	templateVersion: 1,
	key,
	name: key === 'shop_rent' ? 'Rent of the shop (commercial property)' : 'Goods transport agency',
	code: key === 'shop_rent' ? '997212' : '996511',
	ratePercent: key === 'shop_rent' ? 18 : 5,
	expenseRole: key === 'shop_rent' ? 'rent' : 'freight_inward',
	source: '13/2017',
	...patch,
});
const supplier = (id: string, patch: Record<string, unknown> = {}) => ({
	id,
	legalName: id === 'sup_bose' ? 'Bose Properties' : 'Haripada Basak',
	gstin: null,
	stateCode: '19',
	active: true,
	address: { line: 'KB Basu Road', city: 'Barasat', pin: '700124' },
	...patch,
});
const write = (patch: Record<string, unknown> = {}) => ({
	supplierId: 'sup_bose',
	ruleKey: 'shop_rent',
	forMonth: '2026-11',
	receivedOn: '2026-11-01',
	taxableINR: 60_000,
	locationId: 'loc_bar',
	version: null,
	...patch,
});

function setup(
	options: {
		scope?: { current: string | null; ids: readonly string[] };
		banks?: number;
		filed?: boolean;
		locked?: boolean;
		/** Revision 10, H3: a supplier's vouchers come from the store, and its posted bills' set-offs. */
		supplierVouchers?: boolean;
		bills?: unknown[];
		/** RS-GST's entries (rule 47A's days); the shipped ones when left out. */
		law?: readonly TaxRuleEntry[];
		/** What the store lists. */
		listed?: unknown[];
		/** Suppliers beside the usual three, by name. */
		more?: number;
		/** A supplier's self-invoices come from the store. */
		supplierInvoices?: boolean;
	} = {},
) {
	const invoices = new Map<string, SelfInvoice>();
	const raced = new Set<string>();
	const vouchers = new Map<string, PaymentVoucher>();
	let n = 0;
	const log = vi.fn(async () => undefined);
	const post = vi.fn(async () => ({ id: `jv_${++n}` }));
	const suppliers = {
		claimPrepayments: async () => undefined,
		findById: async (id: string) =>
			({
				sup_bose: supplier('sup_bose'),
				sup_far: supplier('sup_far', { stateCode: '10' }),
				sup_gst: supplier('sup_gst', { gstin: '19AAAAA0000A1Z5' }),
			})[id] ?? null,
		list: async ({ page, pageSize }: { page: number; pageSize: number }) => {
			const all = [
				...Array.from({ length: options.more ?? 0 }, (_, at) => supplier(`sup_more${at}`)),
				supplier('sup_bose'),
				supplier('sup_gst', { gstin: '19AAAAA0000A1Z5' }),
				supplier('sup_old', { active: false }),
			];
			return { items: all.slice((page - 1) * pageSize, page * pageSize), total: all.length };
		},
	};
	const banks = Array.from({ length: options.banks ?? 1 }, (_, i) => ({
		id: `led_bank${i}`,
		groupId: 'grp_bank_accounts',
		active: true,
		systemKey: null,
		roles: [],
	}));
	/** As the ledger turns round the voucher posted under a key. */
	const reverseByKey = vi.fn(async (_key: string, _write: object, _context: object, _by: string | null) => ({
		id: `jv_${++n}`,
	}));
	const places = [
		{ id: 'loc_bar', active: true, gstRegistrationId: 'reg_wb' },
		{ id: 'loc_office', active: true, gstRegistrationId: null },
		{ id: 'loc_lost', active: true, gstRegistrationId: 'reg_gone' },
	];
	const ledger = {
		post,
		reverseByKey,
		ledgerName: async (id: string | null) => (id ? `${id} by name` : null),
		chart: async () => ({
			groups: [{ id: 'grp_bank_accounts', systemKey: 'bank_accounts', roles: [], parentId: null }],
			ledgers: [...banks, { id: 'led_rent', groupId: 'grp_x', active: true, systemKey: 'rent', roles: [] }],
		}),
		isSuperAdmin: async (p?: { userId: string }) => p?.userId === 'adm_owner',
		attachmentLinks: vi.fn(async (files: { assetId: string; name: string }[]) =>
			files.map((f) => ({ ...f, url: `https://cdn/${f.assetId}` })),
		),
	};
	const paymentsMade: { id: string; amountINR: number; paidOn: string; mode: string; reference: string | null }[] =
		[];
	const purchases = {
		paymentsFor: async () => [...paymentsMade],
		recordPayment: vi.fn(
			// As the purchases page records a payment: its paper is issued in the same step.
			async (
				id: string,
				w: { amountINR: number; paidOn: string; mode: string; reference: string | null },
				_by: string | null,
				paper: (payment: object, entry: object, context: object) => Promise<void>,
			) => {
				const entry = {
					id,
					number: 'PE/26-27/00031',
					supplierId: id === 'pe_unknown' ? 'sup_none' : 'sup_bose',
					supplierName: 'Nadia Weavers Co-op',
				};
				if (id === 'pe_lost') return entry;
				const payment = { id: `pay_${paymentsMade.length + 1}`, tdsINR: 0, ...w };
				paymentsMade.push(payment);
				await paper(payment, entry, {});
				return entry;
			},
		),
		// As the purchases page reverses a payment: its voucher is cancelled with it, and what the caller saves with it.
		reversePayment: vi.fn(
			async (
				_entry: string,
				paymentId: string,
				reason: string,
				by: string | null,
				alongside: (context: object) => Promise<void>,
			) => {
				const paper = [...vouchers.values()].find((v) => v.supplierPaymentId === paymentId) as PaymentVoucher;
				vouchers.set(paper.id, {
					...paper,
					status: 'cancelled',
					cancelledBy: by,
					cancelReason: reason,
					reversalVoucherId: 'jv_back',
				});
				await alongside({ session: 'reversal' });
			},
		),
	};
	const service = payingCash(
		new SelfInvoicesService(
			{
				get: async (id: string) => invoices.get(id) ?? null,
				insert: async (i: SelfInvoice) => void invoices.set(i.id, i),
				save: async (i: SelfInvoice, expected: number) => {
					if (raced.has(i.id) || invoices.get(i.id)?.version !== expected)
						throw new Error('self_invoice_changed');
					const next = { ...i, version: expected + 1 };
					invoices.set(i.id, next);
					return next;
				},
				removeDraft: async (id: string) => id !== 'si_gone' && invoices.delete(id),
				openPayables: async () => [],
				forSupplier: async () => (options.supplierInvoices ? [...invoices.values()] : []),
				issuedForGstin: async () => [],
				list: vi.fn(
					async (query: unknown) => ({ items: options.listed ?? [], total: 0, counts: {}, query }) as never,
				),
			},
			{
				get: async (id: string) => vouchers.get(id) ?? null,
				insert: async (v: PaymentVoucher) => void vouchers.set(v.id, v),
				list: vi.fn(async (query: unknown) => ({ items: [], total: 0, counts: {}, query }) as never),
				forSupplier: async () => (options.supplierVouchers ? [...vouchers.values()] : []),
				cancel: async (v: PaymentVoucher) => {
					if (vouchers.get(v.id)?.status === 'cancelled') throw new Error('payment_voucher_changed');
					vouchers.set(v.id, v);
				},
				forDocument: async (kind: string, id: string) =>
					[...vouchers.values()].filter((v) => v.against.kind === kind && v.against.id === id),
			},
			suppliers as never,
			{
				getRegistration: async (id: string) => (id === 'reg_wb' ? { id, gstin: '19DBYPS6736R1ZZ' } : null),
			} as never,
			{
				list: async () => places,
			} as never,
			{
				list: async () =>
					options.filed
						? [{ gstRegistrationId: 'reg_wb', month: '2026-11', months: [], returnType: 'gstr3b' }]
						: [],
			} as never,
			{ withTransaction: (work: (c: object) => Promise<unknown>) => work({}) } as never,
			{
				issue: async () => `SI/26-27/00000${++n}`,
				issueMoney: async ({ money }: { money: string }) =>
					money === 'supplierBill'
						? { number: `SP/26-27/00000${++n}`, paper: 'supplierPayment', gstRegistrationId: null }
						: { number: `PV/26-27/00000${++n}`, paper: 'paymentVoucher', gstRegistrationId: 'reg_wb' },
				registrationAt: async (id: string) => places.find((l) => l.id === id)?.gstRegistrationId ?? null,
			} as never,
			ledger as never,
			{
				scope: async () => ({ all: false, ...(options.scope ?? { current: 'loc_bar', ids: ['loc_bar'] }) }),
			} as never,
			{
				rcmChoices: async (day: string) =>
					day >= '2024-10-10'
						? [choice('shop_rent'), choice('goods_transport')]
						: [choice('goods_transport')],
				ruleSetEntries: async () => options.law ?? GST_LAW.entries,
			} as never,
			{ append: log } as never,
			purchases as never,
			{
				list: async () =>
					options.locked
						? [{ month: '2026-11', part: 'bank', state: 'locked', reason: 'Filed', by: null, at: null }]
						: [],
			} as never,
			{
				get: async () => null,
				save: async () => undefined,
				list: async () => options.bills ?? [],
			} as never,
			paidAheadOf(
				{ forSupplier: async () => (options.supplierVouchers ? [...vouchers.values()] : []) },
				{ list: async () => options.bills ?? [] },
			),
			NO_OPENINGS,
			NO_OPENINGS,
			undefined,
			undefined,
			dayChecks(),
		),
	);
	return { service, invoices, vouchers, log, post, reverseByKey, purchases, raced, ledger, suppliers };
}

const issueOne = async (s: ReturnType<typeof setup>, patch: Record<string, unknown> = {}, now = NOW) => {
	const draft = await s.service.create(write(patch) as never, owner, now);
	return s.service.issue(draft.id, draft.version, owner, now);
};

describe('a reverse-charge supply (D2)', () => {
	it('offers suppliers without a GSTIN and the list for the day received, with our State', async () => {
		const { service } = setup();
		const form = await service.form('2026-11-01', owner);
		expect(form).toEqual({
			suppliers: [{ id: 'sup_bose', name: 'Bose Properties', stateCode: '19' }],
			choices: [choice('shop_rent'), choice('goods_transport')],
			placeOfSupply: '19',
			// Rule 47A's 30 days (RS-GST, from 1 Nov 2024) from the day received.
			dueBy: '2026-12-01',
		});
		// Received before rule 47A was in force: no last day.
		expect((await service.form('2024-10-20', owner)).dueBy).toBeNull();
	});

	it('offers every such supplier, however many the business has', async () => {
		const { suppliers } = await setup({ more: 640 }).service.form('2026-11-01', owner);
		expect([suppliers.length, suppliers.some((s) => s.id === 'sup_bose')]).toEqual([641, true]);
	});

	it('takes rule 47A’s days from the entry in force on the day received, each dated entry for its own days (owner lock)', async () => {
		const shipped = GST_LAW.entries.find((e) => e.key === 'self_invoice_days') as TaxRuleEntry;
		const law = [
			{ ...shipped, days: 30, to: '2026-10-31' },
			{ ...shipped, days: 45, from: '2026-11-01' },
		];
		const { service } = setup({ law });
		expect((await service.form('2026-10-31', owner)).dueBy).toBe('2026-11-30');
		expect((await service.form('2026-11-01', owner)).dueBy).toBe('2026-12-16');
		// With no limit in force nothing is late, and nothing is "due soon".
		const none = setup({ law: [] });
		expect((await issueOne(none, { forMonth: '2026-01', receivedOn: '2026-01-01' })).late).toBe(false);
		const listQuery = { from: '2026-04-01', to: '2026-11-30', search: '', page: 1, pageSize: 25 };
		expect(await none.service.list({ ...listQuery, filter: 'due_soon' }, NOW)).toMatchObject({
			query: { dueSoonFrom: '2026-11-22' },
		});
		// A list carries each one's last day; "due soon" never reaches before the limit began.
		const draft = { receivedOn: '2026-11-10' } as SelfInvoice;
		const old = { receivedOn: '2024-10-01' } as SelfInvoice;
		const listed = setup({ listed: [draft, old] });
		expect((await listed.service.list({ ...listQuery, filter: 'all' }, NOW)).items.map((i) => i.dueBy)).toEqual([
			'2026-12-10',
			null,
		]);
		const early = await listed.service.list({ ...listQuery, filter: 'due_soon' }, new Date('2024-11-10T06:00:00Z'));
		expect(early).toMatchObject({ query: { dueSoonFrom: '2024-11-01' } });
	});

	it('needs a location with a GSTIN to make one', async () => {
		const firstWithGstin = setup({ scope: { current: null, ids: ['loc_office', 'loc_bar'] } });
		expect((await firstWithGstin.service.form('2026-11-01', owner)).placeOfSupply).toBe('19');
		const codeOf = (error: { response: { message: string; issues?: { code: string }[] } }) =>
			error.response.issues?.[0]?.code ?? error.response.message;
		for (const [ids, locationId, refusal] of [
			[[], null, 'location_needed'],
			[['loc_office', 'loc_lost'], 'loc_none', 'self_invoice_needs_a_location'],
			[['loc_bar'], 'loc_office', 'location_out_of_scope'],
			[['loc_office', 'loc_bar'], 'loc_office', 'self_invoice_needs_a_gstin'],
			[['loc_lost'], 'loc_lost', 'self_invoice_needs_a_gstin'],
		] as const) {
			const { service } = setup({ scope: { current: null, ids } });
			expect(await service.form('2026-11-01', owner, locationId).catch(codeOf)).toBe(refusal);
		}
	});

	it('saves a draft with the rule copied and the tax worked out, and refuses what isn’t reverse charge', async () => {
		const s = setup();
		const draft = await s.service.create(write() as never, owner, NOW);
		expect(draft).toMatchObject({
			status: 'draft',
			number: null,
			supplierName: 'Bose Properties',
			supplierAddress: 'KB Basu Road, Barasat 700124',
			rule: { key: 'shop_rent', templateCode: 'RS-RCM', expenseRole: 'rent' },
			placeOfSupply: '19',
			interState: false,
			cgstINR: 5_400,
			sgstINR: 5_400,
			taxINR: 10_800,
			totalINR: 70_800,
			createdBy: 'adm_owner',
		});
		const far = await s.service.create(
			write({ supplierId: 'sup_far', ruleKey: 'goods_transport' }) as never,
			undefined,
			NOW,
		);
		expect([far.interState, far.igstINR, far.createdBy]).toEqual([true, 3_000, null]);
		await expect(s.service.create(write({ supplierId: 'sup_none' }) as never, owner, NOW)).rejects.toMatchObject(
			gone('supplier_not_found'),
		);
		await expect(s.service.create(write({ supplierId: 'sup_gst' }) as never, owner, NOW)).rejects.toThrow(
			'supplier_has_gstin',
		);
		// Shop rent only came under reverse charge from 10 Oct 2024.
		await expect(s.service.create(write({ receivedOn: '2024-10-01' }) as never, owner, NOW)).rejects.toThrow(
			'not_on_reverse_charge_list',
		);
		const said = { supplier: 'Bose Properties', what: 'Rent of the shop (commercial property)' };
		expect(s.log).toHaveBeenCalledWith('adm_owner', 'selfInvoice.create', 'selfInvoice', draft.id, [], said, {});
	});

	it('saves changes to a draft with what changed, and refuses a stale page or an issued one', async () => {
		const s = setup();
		const draft = await s.service.create(write() as never, owner, NOW);
		const saved = await s.service.save(
			draft.id,
			write({ taxableINR: 50_000, ruleKey: 'goods_transport', version: 0 }) as never,
			owner,
			NOW,
		);
		expect([saved.version, saved.taxINR, saved.createdAt]).toEqual([1, 2_500, NOW.toISOString()]);
		const changes = [
			{ field: 'what', before: 'Rent of the shop (commercial property)', after: 'Goods transport agency' },
			{ field: 'taxable', before: 60_000, after: 50_000 },
		];
		const line = ['adm_owner', 'selfInvoice.save', 'selfInvoice', draft.id, changes, {}, {}];
		expect(s.log).toHaveBeenLastCalledWith(...line);
		await expect(s.service.save(draft.id, write({ version: 0 }) as never, owner, NOW)).rejects.toThrow(
			'self_invoice_changed',
		);
		await s.service.save(draft.id, write() as never, owner, NOW);
		// Someone saved it between reading and writing.
		s.raced.add(draft.id);
		await expect(s.service.save(draft.id, write() as never, owner, NOW)).rejects.toBeInstanceOf(ConflictException);
		s.raced.clear();
		const issued = await s.service.issue(draft.id, 2, owner, NOW);
		await expect(s.service.save(issued.id, write() as never, owner, NOW)).rejects.toThrow('self_invoice_not_draft');
		await expect(s.service.get('si_none')).rejects.toMatchObject(gone('self_invoice_not_found'));
	});

	it('makes and issues a new one in one step, with its two lines', async () => {
		const s = setup();
		const issued = await s.service.createIssued(write() as never, owner, NOW);
		expect(issued).toMatchObject({
			number: 'SI/26-27/000001',
			status: 'issued',
			date: '2026-11-21',
			version: 1,
			createdBy: 'adm_owner',
			issuedBy: 'adm_owner',
		});
		expect([...s.invoices.values()]).toEqual([issued]);
		const said = { supplier: 'Bose Properties', what: 'Rent of the shop (commercial property)' };
		expect(s.log.mock.calls).toEqual([
			['adm_owner', 'selfInvoice.create', 'selfInvoice', issued.id, [], said, {}],
			[
				'adm_owner',
				'selfInvoice.issue',
				'selfInvoice',
				issued.id,
				[],
				{ number: 'SI/26-27/000001', late: false },
				{},
			],
		]);
	});

	it('deletes a draft only', async () => {
		const s = setup();
		const draft = await s.service.create(write() as never, owner, NOW);
		await s.service.remove(draft.id, owner);
		expect(s.invoices.has(draft.id)).toBe(false);
		s.invoices.set('si_gone', { ...draft, id: 'si_gone' });
		await expect(s.service.remove('si_gone', owner)).rejects.toBeInstanceOf(ConflictException);
	});

	it('takes the supplier’s details of the moment it is issued, whatever the draft was saved with', async () => {
		const s = setup();
		const draft = await s.service.create(write() as never, owner, NOW);
		s.invoices.set(draft.id, { ...draft, supplierGstin: '19AAAPB1234C1Z5' });
		const now = vi.spyOn(s.suppliers, 'findById');
		const issue = () => s.service.issue(draft.id, draft.version, owner, NOW);
		// Registered since: this service from them takes their own bill, as the form would say.
		now.mockResolvedValueOnce(supplier('sup_bose', { gstin: '19AAAPB1234C1Z5' }));
		await expect(issue()).rejects.toThrow('supplier_has_gstin');
		now.mockResolvedValueOnce(null);
		await expect(issue()).rejects.toMatchObject(gone('supplier_not_found'));
		expect(s.post).not.toHaveBeenCalled();
		const address = { line: '4 Example Road', city: 'Patna', pin: '800001' };
		now.mockResolvedValueOnce(supplier('sup_bose', { legalName: 'Bose Estates', stateCode: '10', address }));
		const issued = await issue();
		expect(issued).toMatchObject({
			...{ supplierName: 'Bose Estates', supplierAddress: '4 Example Road, Patna 800001' },
			...{ supplierStateCode: '10', interState: true, cgstINR: 0, sgstINR: 0, igstINR: 10_800, totalINR: 70_800 },
		});
		expect(issued).not.toHaveProperty('supplierGstin');
		expect(s.post).toHaveBeenCalledOnce();
		expect((s.post.mock.calls as unknown[][])[0]?.[0]).toMatchObject({ about: { party: 'Bose Estates' } });
	});

	it('issues it with an SI number, posts through roles, and flags one made after the 30 days', async () => {
		const s = setup();
		const issued = await issueOne(s);
		expect(issued).toMatchObject({
			number: 'SI/26-27/000001',
			status: 'issued',
			date: '2026-11-21',
			late: false,
			journalVoucherId: 'jv_2',
			issuedBy: 'adm_owner',
		});
		expect(s.post).toHaveBeenCalledWith(
			expect.objectContaining({
				date: '2026-11-21',
				source: { type: 'selfInvoice', id: issued.id, number: 'SI/26-27/000001' },
				lines: [
					{ ledger: { role: 'rent' }, locationId: 'loc_bar', debitPaise: 6_000_000, creditPaise: undefined },
					{
						ledger: { role: 'input_gst_rcm' },
						locationId: 'loc_bar',
						debitPaise: 1_080_000,
						creditPaise: undefined,
					},
					{
						ledger: { role: 'rcm_payable' },
						locationId: 'loc_bar',
						debitPaise: undefined,
						creditPaise: 1_080_000,
					},
					{
						ledger: { role: 'creditors_control' },
						locationId: 'loc_bar',
						debitPaise: undefined,
						creditPaise: 6_000_000,
					},
				],
			}),
			{},
			'adm_owner',
		);
		const late = await issueOne(setup(), { forMonth: '2026-10', receivedOn: '2026-10-01' });
		expect(late.late).toBe(true);
		await expect(s.service.issue(issued.id, issued.version, owner, NOW)).rejects.toThrow('self_invoice_not_draft');
	});
});

describe('paying it: a payment voucher (D3)', () => {
	const pay = (patch: Record<string, unknown> = {}) => ({
		amountINR: 60_000,
		paidOn: '2026-11-21',
		mode: 'bank_transfer',
		reference: 'NEFT 7712',
		paidFromLedgerId: null,
		version: 1,
		tds: null,
		...patch,
	});

	it('issues a PV with the payment, posts it from the only bank, and keeps the reverse-charge tax on it', async () => {
		const s = setup();
		const issued = await issueOne(s);
		const { invoice, voucher } = await s.service.pay(issued.id, pay() as never, owner, NOW);
		expect(invoice.paidINR).toBe(60_000);
		expect(invoice.paymentVouchers).toEqual([{ id: voucher.id, number: 'PV/26-27/000003' }]);
		expect(voucher).toMatchObject({
			number: 'PV/26-27/000003',
			against: {
				kind: 'selfInvoice',
				id: issued.id,
				number: 'SI/26-27/000001',
				detail: 'Rent of the shop (commercial property)',
			},
			paidFromLedgerId: 'led_bank0',
			reverseChargeTaxINR: 10_800,
			journalVoucherId: 'jv_4',
			payeeName: 'Bose Properties',
		});
		expect(s.post).toHaveBeenLastCalledWith(
			expect.objectContaining({
				lines: [
					{ ledger: { role: 'creditors_control' }, debitPaise: 6_000_000, locationId: 'loc_bar' },
					{ ledger: { id: 'led_bank0' }, creditPaise: 6_000_000, locationId: 'loc_bar' },
				],
			}),
			{},
			'adm_owner',
		);
		expect(await s.service.paymentVoucher(voucher.id)).toBe(voucher);
		expect(await s.service.paymentVouchersFor('selfInvoice', issued.id)).toEqual([voucher]);
		await expect(s.service.paymentVoucher('pv_none')).rejects.toMatchObject(gone('payment_voucher_not_found'));
	});

	it('pays cash from the cash ledger, and a chosen bank only if it is a bank', async () => {
		const s = setup({ banks: 2 });
		const issued = await issueOne(s);
		const cash = await s.service.pay(issued.id, pay({ amountINR: 10_000, mode: 'cash' }) as never, manager, NOW);
		expect(cash.voucher.paidFromLedgerId).toBeNull();
		expect(s.post).toHaveBeenLastCalledWith(
			expect.objectContaining({
				lines: expect.arrayContaining([
					{ ledger: { role: 'cash' }, creditPaise: 1_000_000, locationId: 'loc_bar' },
				]),
			}),
			{},
			'adm_manager',
		);
		await expect(s.service.pay(issued.id, pay({ amountINR: 1, version: 2 }) as never, owner, NOW)).rejects.toThrow(
			'payment_choose_bank_ledger',
		);
		await expect(
			s.service.pay(
				issued.id,
				pay({ amountINR: 1, version: 2, paidFromLedgerId: 'led_rent' }) as never,
				owner,
				NOW,
			),
		).rejects.toThrow('payment_needs_a_bank_ledger');
		const chosen = await s.service.pay(
			issued.id,
			pay({ amountINR: 1, version: 2, paidFromLedgerId: 'led_bank1' }) as never,
			owner,
			NOW,
		);
		expect(chosen.voucher.paidFromLedgerId).toBe('led_bank1');
		const none = setup({ banks: 0 });
		const other = await issueOne(none);
		await expect(none.service.pay(other.id, pay() as never, owner, NOW)).rejects.toThrow(
			'payment_needs_a_bank_ledger',
		);
	});

	it('issues a second one of the same supplier, rule and month only with the reason, which the edit log keeps', async () => {
		const s = setup({ supplierInvoices: true });
		const first = await issueOne(s);
		const draft = await s.service.create(write() as never, owner, NOW);
		await expect(s.service.issue(draft.id, 0, owner, NOW)).rejects.toMatchObject({
			response: {
				issues: [{ code: 'self_invoice_same_month', params: { number: first.number, month: '2026-11' } }],
			},
		});
		const second = await s.service.issue(draft.id, 0, owner, NOW, 'Another van on the 18th');
		expect(second.status).toBe('issued');
		expect(s.log).toHaveBeenLastCalledWith(
			'adm_owner',
			'selfInvoice.issue',
			'selfInvoice',
			draft.id,
			[],
			{
				number: second.number,
				late: false,
				besides: first.number,
				reason: 'Another van on the 18th',
			},
			{},
		);
		// Received on 1 November, issued on the 21st: the books' own line of the log says so.
		expect((s.post.mock.calls as unknown[][]).at(-1)?.[0]).toMatchObject({
			stamp: { date: second.receivedOn, keyedLate: 20, kind: 'supplierBills' },
			about: { party: second.supplierName },
		});
	});

	it('refuses paying a draft, a stale page, more than is owed, a future date or before the supply was received', async () => {
		const s = setup();
		const draft = await s.service.create(write() as never, owner, NOW);
		await expect(s.service.pay(draft.id, pay({ version: 0 }) as never, owner, NOW)).rejects.toThrow(
			'self_invoice_not_issued',
		);
		const issued = await s.service.issue(draft.id, 0, owner, NOW);
		for (const [patch, refusal] of [[{ version: 0 }, 'self_invoice_changed']] as const) {
			await expect(s.service.pay(issued.id, pay(patch) as never, owner, NOW)).rejects.toThrow(refusal);
		}
		for (const [paidOn, refusal] of [
			['2026-11-22', 'paid_in_future'],
			['2026-10-31', 'paid_before_received'],
		] as const) {
			await expect(s.service.pay(issued.id, pay({ paidOn }) as never, owner, NOW)).rejects.toMatchObject(
				dayRefusal(refusal),
			);
		}
		await expect(s.service.pay(issued.id, pay({ amountINR: 60_001 }) as never, owner, NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'overpayment', params: { leftINR: 60_000 } }] },
		});
		await expect(
			s.service.pay(issued.id, pay({ amountINR: 0.004 + 60_000 }) as never, owner, NOW),
		).resolves.toBeDefined();
	});

	it('refuses paying or cancelling one a bill from abroad made: that goes through the bill (revision 10, H2)', async () => {
		const s = setup();
		const issued = await issueOne(s);
		const fromBill = { ...issued, expenseBillId: 'eb_do', importOfServices: true };
		s.invoices.set(issued.id, fromBill);
		await expect(s.service.pay(issued.id, pay() as never, owner, NOW)).rejects.toThrow('self_invoice_from_bill');
		expect((await s.service.cancelProblems(fromBill, owner))[0]).toBe('self_invoice_from_bill');
	});
});

describe('cancelling a self-invoice', () => {
	it('lets a super admin cancel an unpaid one, reversing its posting; others are refused and logged', async () => {
		const s = setup();
		const issued = await issueOne(s);
		await expect(s.service.cancel(issued.id, { reason: 'Wrong month', version: 1 }, manager, NOW)).rejects.toThrow(
			'only_super_admin',
		);
		expect(s.log).toHaveBeenLastCalledWith(
			'adm_manager',
			'selfInvoice.cancel_refused',
			'selfInvoice',
			issued.id,
			[],
			{
				why: 'only_super_admin',
			},
		);
		await expect(s.service.cancel(issued.id, { reason: 'Wrong month', version: 0 }, owner, NOW)).rejects.toThrow(
			'self_invoice_changed',
		);
		const cancelled = await s.service.cancel(issued.id, { reason: 'Wrong month', version: 1 }, owner, NOW);
		expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Wrong month', cancelledBy: 'adm_owner' });
		expect(s.post).toHaveBeenLastCalledWith(
			expect.objectContaining({
				idempotencyKey: `selfInvoice:${issued.id}:cancel`,
				lines: expect.arrayContaining([
					{ ledger: { role: 'rent' }, locationId: 'loc_bar', creditPaise: 6_000_000, debitPaise: undefined },
				]),
			}),
			{},
			'adm_owner',
		);
		const filed = setup({ filed: true });
		const inFiledMonth = await issueOne(filed);
		expect(await filed.service.cancelProblems(inFiledMonth, owner)).toEqual(['month_filed']);
		const draft = await filed.service.create(write() as never, owner, NOW);
		expect(await filed.service.cancelProblems(draft, undefined)).toEqual([
			'self_invoice_not_issued',
			'only_super_admin',
			'month_filed',
		]);
	});
});

describe('paying an ordinary supplier bill (D4, decision D5)', () => {
	it('records the payment with the purchases step unchanged, then gives it its own voucher', async () => {
		const s = setup();
		const paid = await s.service.payPurchaseEntry(
			'pe_31',
			{
				amountINR: 48_400,
				paidOn: '2026-11-20',
				mode: 'upi',
				reference: '8821 1092',
				proofAssetId: null,
				tds: null,
			},
			owner,
			NOW,
		);
		expect(s.purchases.recordPayment).toHaveBeenCalledWith(
			'pe_31',
			expect.objectContaining({ amountINR: 48_400 }),
			'adm_owner',
			expect.any(Function),
			{ principal: owner, mayPostWhenClosed: true },
		);
		expect(paid.voucher).toMatchObject({
			number: 'SP/26-27/000001',
			paper: 'supplierPayment',
			gstRegistrationId: null,
			against: { kind: 'purchaseEntry', id: 'pe_31', number: 'PE/26-27/00031' },
			supplierPaymentId: 'pay_1',
			reverseChargeTaxINR: null,
			journalVoucherId: null,
			// As the supplier's record says now; the entry was made under another name.
			payeeName: 'Bose Properties',
			payeeAddress: 'KB Basu Road, Barasat 700124',
		});
		const unknown = await s.service.payPurchaseEntry(
			'pe_unknown',
			{ amountINR: 1, paidOn: '2026-11-20', mode: 'cash', reference: null, proofAssetId: null, tds: null },
			undefined,
			NOW,
		);
		expect(unknown.voucher).toMatchObject({ payeeName: 'Nadia Weavers Co-op', payeeAddress: '', createdBy: null });
		await expect(
			s.service.payPurchaseEntry(
				'pe_lost',
				{ amountINR: 1, paidOn: '2026-11-20', mode: 'cash', reference: null, proofAssetId: null, tds: null },
				owner,
				NOW,
			),
		).rejects.toThrow('payment_not_recorded');
	});
});

describe('prints and routes', () => {
	it('prints the self-invoice and the payment voucher as drawn', async () => {
		const s = setup();
		const issued = await issueOne(s);
		const seller = { name: 'K.R. Marketing', lines: [] };
		const data = selfInvoiceData(issued, seller);
		expect(data.values).toMatchObject({
			selfInvoiceNo: 'SI/26-27/000001',
			date: '21 Nov 2026',
			placeOfSupply: 'West Bengal (19)',
			rcmNote: 'Tax payable on reverse charge: Yes. Bought from an unregistered supplier.',
		});
		expect(data.rows?.[0]?.cells).toMatchObject({
			item: 'Rent of the shop (commercial property)',
			hsn: '997212',
			tax: '₹10,800.00',
		});
		expect(data.totals?.['totals']?.map((t) => t.label)).toEqual([
			'Taxable value',
			'CGST + SGST (reverse charge)',
			'Total',
		]);
		expect(selfInvoiceData({ ...issued, placeOfSupply: '00' }, seller).values['placeOfSupply']).toBe('00 (00)');
		const draft = selfInvoiceData(
			{ ...issued, number: null, date: null, interState: true, supplierAddress: '' },
			seller,
		);
		expect([draft.number, draft.taxHeading, draft.parties?.['supplier']?.lines]).toEqual([
			'Draft',
			'IGST',
			['Bose Properties'],
		]);
		const { voucher } = await s.service.pay(
			issued.id,
			{
				amountINR: 60_000,
				paidOn: '2026-11-21',
				mode: 'bank_transfer',
				reference: 'NEFT 7712',
				paidFromLedgerId: null,
				version: 1,
				tds: null,
			},
			owner,
			NOW,
		);
		expect(paymentVoucherData(voucher, seller).values).toMatchObject({
			against: 'SI/26-27/000001',
			method: 'Bank transfer, from led_bank0 by name',
			rcmTax: '₹10,800.00 paid by us under reverse charge',
		});
		const plain = paymentVoucherData(
			{ ...voucher, reverseChargeTaxINR: null, reference: null, mode: 'cheque', paidFromName: null },
			seller,
		);
		expect([plain.values['rcmTax'], plain.values['reference'], plain.values['method']]).toEqual(['', '', 'Cheque']);
		// The bank it left from prints beside the way it was paid.
		const from = (paidFromName: string | undefined, today: string) =>
			paymentVoucherData({ ...voucher, paidFromName }, seller, null, today).values['method'];
		expect(from(undefined, 'SBI current')).toBe('Bank transfer, from SBI current');
		// By the name it was issued with, whatever the ledger is called since.
		expect(from('HDFC current', 'HDFC main account')).toBe('Bank transfer, from HDFC current');
		expect([plain.values['billAmount'], plain.values['tdsDeducted']]).toEqual(['', '']);
		// Revision 6, C4: with TDS, the bill it settles and the TDS with its section, rate and base.
		const tds = paymentVoucherData({ ...voucher, amountINR: 41_200, tdsINR: 800 }, seller, {
			code: '393',
			name: 'Contractor, others',
			ratePercent: 2,
			baseINR: 40_000,
			amountINR: 800,
		} as never);
		expect([tds.values['billAmount'], tds.values['tdsDeducted'], tds.values['amount']]).toEqual([
			'₹42,000.00',
			'₹800.00 · s.393 Contractor, others (2%) on ₹40,000.00',
			'₹41,200.00',
		]);
		// A year's rent deducted on once (194-IB): the rate was applied to the year's rent, not to this month's.
		const once = paymentVoucherData({ ...voucher, amountINR: 56_400, tdsINR: 3_600 }, seller, {
			code: '393',
			name: 'Rent',
			ratePercent: 2,
			baseINR: 60_000,
			taxedINR: 180_000,
			amountINR: 3_600,
		} as never);
		expect(once.values['tdsDeducted']).toBe('₹3,600.00 · s.393 Rent (2%) on ₹1,80,000.00');
	});

	it('passes each route to the service, prints and logs the print', async () => {
		// The routes take no clock: today is 24 Nov 2026 in India, so the second self-invoice is dated that day.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-24T06:30:00.000Z'));
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const s = setup();
		const issued = await issueOne(s);
		const draft = await s.service.create(write() as never, owner, NOW);
		const { voucher } = await s.service.pay(
			issued.id,
			{
				amountINR: 1,
				paidOn: '2026-11-21',
				mode: 'cash',
				reference: null,
				paidFromLedgerId: null,
				version: 1,
				tds: null,
			},
			owner,
			NOW,
		);
		const formats = {
			sellerOf: vi.fn(async (_ref: unknown) => ({ name: 'K', lines: [] })),
			renderActive: async () => new Uint8Array([37]),
		};
		const editLog = { entries: async (type: string, id: string) => [type, id] };
		const routes = new SelfInvoicesController(s.service, formats as never, editLog as never);
		const ofVoucher = vi.fn(async () => null);
		const ledgerName = vi.fn(async () => null);
		const pvs = new PaymentVouchersController(
			s.service,
			formats as never,
			editLog as never,
			{ ofVoucher },
			{ ledgerName },
		);
		const bills = new PurchasePaymentVouchersController(s.service);
		expect((await routes.form({ receivedOn: '2026-11-01' }, owner)).placeOfSupply).toBe('19');
		const made = await routes.create(write() as never, owner);
		expect((await routes.save(made.id, write({ taxableINR: 1 }) as never, owner)).taxableINR).toBe(1);
		await routes.remove(made.id, owner);
		expect((await routes.get(issued.id)).id).toBe(issued.id);
		const second = await routes.issue(draft.id, { version: 0 }, owner);
		expect((await routes.createIssued(write({ forMonth: '2026-10' }) as never, owner)).status).toBe('issued');
		expect(
			(
				await routes.pay(
					second.id,
					{
						amountINR: 1,
						paidOn: '2026-11-24',
						mode: 'cash',
						reference: null,
						paidFromLedgerId: null,
						version: 1,
						tds: null,
					},
					owner,
				)
			).voucher.amountINR,
		).toBe(1);
		const third = await issueOne(s);
		expect((await routes.cancel(third.id, { reason: 'Typed twice', version: 1 }, owner)).status).toBe('cancelled');
		expect(await routes.paymentVouchers(issued.id)).toEqual([voucher]);
		const listQuery = { from: '2026-04-01', to: '2026-11-30', search: '', page: 1, pageSize: 25 };
		expect(await routes.list({ ...listQuery, filter: 'all' })).toMatchObject({
			query: { filter: 'all', dueSoonFrom: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
		});
		expect(await pvs.list({ ...listQuery, filter: 'reverse_charge' })).toMatchObject({
			query: { filter: 'reverse_charge' },
		});
		expect(await s.service.list({ ...listQuery, filter: 'due_soon' }, NOW)).toMatchObject({
			query: { dueSoonFrom: '2026-10-22' },
		});
		expect(await routes.log(issued.id)).toEqual(['selfInvoice', issued.id]);
		// Revision 10, H6: its files.
		const latest = await routes.get(issued.id);
		const files = [{ assetId: 'ma_9', name: 'lease.pdf' }];
		expect(
			(await routes.attach(issued.id, { attachments: files, version: latest.version }, owner)).attachments,
		).toEqual(files);
		expect(await routes.attachments(issued.id)).toEqual([{ ...files[0], url: 'https://cdn/ma_9' }]);
		expect(await pvs.get(voucher.id)).toBe(voucher);
		expect(await pvs.log(voucher.id)).toEqual(['paymentVoucher', voucher.id]);
		const headers: Record<string, string> = {};
		const reply = {
			header(name: string, value: string) {
				headers[name] = value;
				return reply;
			},
			send: vi.fn(),
		};
		await routes.pdf(issued.id, reply as never, owner);
		expect(headers['Content-Disposition']).toBe('inline; filename="SI-26-27-000001.pdf"');
		const fresh = await s.service.create(write() as never, owner, NOW);
		await routes.pdf(fresh.id, reply as never);
		expect(headers['Content-Disposition']).toBe('inline; filename="self-invoice-draft.pdf"');
		await pvs.pdf(voucher.id, reply as never);
		expect(headers['Content-Disposition']).toContain('PV-26-27-');
		expect(ofVoucher).toHaveBeenCalledWith(expect.objectContaining({ id: voucher.id }));
		expect(s.log).toHaveBeenCalledWith(null, 'paymentVoucher.print', 'paymentVoucher', voucher.id, [], {
			format: 'pdf',
		});
		// Locations brief §9b: a self-invoice prints where it is booked and its registration, a voucher its location.
		expect(formats.sellerOf.mock.calls[0]?.[0]).toEqual({
			doc: 'selfInvoice',
			id: issued.id,
			locationId: latest.locationId,
			registrationId: latest.gstRegistrationId,
			issuedAt: latest.issuedAt,
			day: latest.date,
		});
		// A draft's print is no issued paper: its details are today's, and none are kept.
		expect(formats.sellerOf.mock.calls[1]?.[0]).toMatchObject({ id: fresh.id, issuedAt: null });
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'paymentVoucher',
			id: voucher.id,
			locationId: voucher.locationId,
			issuedAt: voucher.createdAt,
			day: voucher.date,
		});
		// Records from before locations were kept: the default stock location's details.
		const bare = { printed: async () => undefined };
		await new SelfInvoicesController(
			{ ...bare, get: async () => ({ ...latest, locationId: undefined, gstRegistrationId: undefined }) } as never,
			formats as never,
			editLog as never,
		).pdf(issued.id, reply as never);
		expect(formats.sellerOf).toHaveBeenLastCalledWith(
			expect.objectContaining({ doc: 'selfInvoice', locationId: null, registrationId: null }),
		);
		await new PaymentVouchersController(
			{ ...bare, paymentVoucher: async () => ({ ...voucher, locationId: undefined }) } as never,
			formats as never,
			editLog as never,
			{ ofVoucher },
			{ ledgerName },
		).pdf(voucher.id, reply as never);
		expect(formats.sellerOf).toHaveBeenLastCalledWith(
			expect.objectContaining({ doc: 'paymentVoucher', locationId: null }),
		);
		const bill = await bills.pay(
			'pe_31',
			{ amountINR: 5, paidOn: '2026-11-20', mode: 'upi', reference: null, proofAssetId: null, tds: null },
			owner,
		);
		expect(await bills.paymentVouchers('pe_31')).toEqual([bill.voucher]);
		expect(new SelfInvoicesModule()).toBeInstanceOf(SelfInvoicesModule);
		expect(BadRequestException).toBeDefined();
	});
});

describe('cancelling a payment voucher', () => {
	const pay = (patch: Record<string, unknown> = {}) => ({
		amountINR: 60_000,
		paidOn: '2026-11-21',
		mode: 'bank_transfer',
		reference: 'NEFT 7712',
		paidFromLedgerId: null,
		version: 1,
		tds: null,
		...patch,
	});

	it('reverses a self-invoice payment in the books, so the supplier is owed again', async () => {
		const s = setup();
		const issued = await issueOne(s);
		const { voucher } = await s.service.pay(issued.id, pay() as never, owner, NOW);
		const done = await s.service.cancelPaymentVoucher(voucher.id, { reason: 'Paid twice' }, owner, NOW);
		expect(done).toMatchObject({
			status: 'cancelled',
			cancelReason: 'Paid twice',
			cancelledBy: 'adm_owner',
			reversalVoucherId: 'jv_5',
		});
		// Its own voucher in the books turned round, on the day it is cancelled.
		expect(s.reverseByKey.mock.calls).toEqual([
			[
				`paymentVoucher:${voucher.id}`,
				{
					date: '2026-11-21',
					reason: `Cancelled payment voucher ${voucher.number} · Paid twice`,
					idempotencyKey: `paymentVoucher:${voucher.id}:cancel`,
				},
				{},
				'adm_owner',
			],
		]);
		expect(s.invoices.get(issued.id)).toMatchObject({ paidINR: 0, paymentVouchers: [] });
		await expect(s.service.cancelPaymentVoucher(voucher.id, { reason: 'Again' }, owner, NOW)).rejects.toThrow(
			'payment_voucher_cancelled',
		);
	});

	it('is refused in words to the second of two people cancelling it at once', async () => {
		const s = setup();
		const issued = await issueOne(s);
		const { voucher } = await s.service.pay(issued.id, pay() as never, owner, NOW);
		s.reverseByKey.mockImplementationOnce(async () => {
			// The other person's cancel lands between the reading and the writing.
			s.vouchers.set(voucher.id, { ...voucher, status: 'cancelled' });
			return { id: 'jv_theirs' } as never;
		});
		await expect(
			s.service.cancelPaymentVoucher(voucher.id, { reason: 'Paid twice' }, owner, NOW),
		).rejects.toMatchObject({ status: 409, response: { issues: [{ code: 'payment_voucher_changed' }] } });
	});

	it('cancels a purchase entry payment with the purchases reversal, and refuses others and locked months', async () => {
		const s = setup();
		const { voucher } = await s.service.payPurchaseEntry(
			'pe_31',
			{ amountINR: 100, paidOn: '2026-11-20', mode: 'upi', reference: null, proofAssetId: null, tds: null },
			owner,
			NOW,
		);
		await expect(
			s.service.cancelPaymentVoucher(voucher.id, { reason: 'Wrong bill' }, manager, NOW),
		).rejects.toThrow('only_super_admin');
		expect(s.log).toHaveBeenLastCalledWith(
			'adm_manager',
			'paymentVoucher.cancel_refused',
			'paymentVoucher',
			voucher.id,
			[],
			{
				why: 'only_super_admin',
			},
		);
		const done = await s.service.cancelPaymentVoucher(voucher.id, { reason: 'Wrong bill' }, owner, NOW);
		expect(s.purchases.reversePayment).toHaveBeenCalledWith(
			'pe_31',
			'pay_1',
			'Wrong bill',
			'adm_owner',
			expect.any(Function),
		);
		// The line is written in the reversal's own transaction, whose context it is given.
		expect(s.log).toHaveBeenLastCalledWith(
			'adm_owner',
			'paymentVoucher.cancel',
			'paymentVoucher',
			voucher.id,
			[{ field: 'status', before: 'paid', after: 'cancelled' }],
			{ reason: 'Wrong bill' },
			{ session: 'reversal' },
		);
		expect(done).toMatchObject({
			status: 'cancelled',
			cancelledBy: 'adm_owner',
			cancelReason: 'Wrong bill',
			reversalVoucherId: 'jv_back',
		});
		const locked = setup({ locked: true });
		const paid = await locked.service.payPurchaseEntry(
			'pe_31',
			{
				amountINR: 100,
				paidOn: '2026-11-20',
				mode: 'bank_transfer',
				reference: null,
				proofAssetId: null,
				tds: null,
			},
			owner,
			NOW,
		);
		await expect(locked.service.cancelPaymentVoucher(paid.voucher.id, { reason: 'x' }, owner, NOW)).rejects.toThrow(
			'month_locked',
		);
	});

	it('routes the cancel', async () => {
		const s = setup();
		const { voucher } = await s.service.payPurchaseEntry(
			'pe_31',
			{ amountINR: 1, paidOn: '2026-11-20', mode: 'cash', reference: null, proofAssetId: null, tds: null },
			owner,
			NOW,
		);
		const pvs = new PaymentVouchersController(s.service, {} as never, {} as never, {} as never, {} as never);
		expect((await pvs.cancel(voucher.id, { reason: 'Typed twice' }, owner)).status).toBe('cancelled');
	});
});

describe('a self-invoice’s files (brief 26 revision 10, H6)', () => {
	const files = [{ assetId: 'ma_1', name: 'rent-receipt.pdf' }];

	it('keeps a new list over the version read, logs it, and gives each file a link', async () => {
		const s = setup();
		const issued = await issueOne(s);
		const saved = await s.service.attach(issued.id, { attachments: files, version: issued.version }, owner);
		expect(saved).toMatchObject({ attachments: files, updatedBy: 'adm_owner' });
		const said = { files: ['rent-receipt.pdf'] };
		const line = ['adm_owner', 'selfInvoice.attachments', 'selfInvoice', issued.id, [], said, {}];
		expect(s.log).toHaveBeenCalledWith(...line);
		expect(await s.service.attachmentLinks(issued.id)).toEqual([{ ...files[0], url: 'https://cdn/ma_1' }]);
		const other = await s.service.create(write() as never, owner, NOW);
		expect(await s.service.attachmentLinks(other.id)).toEqual([]);
		await expect(s.service.attach(issued.id, { attachments: [], version: 0 }, undefined)).rejects.toThrow(
			'self_invoice_changed',
		);
		s.invoices.set(issued.id, { ...saved, status: 'cancelled' });
		await expect(
			s.service.attach(issued.id, { attachments: files, version: saved.version }, owner),
		).rejects.toThrow('self_invoice_cancelled');
	});
});

describe('cancelling an advance’s payment voucher (brief 26 revision 10, H3)', () => {
	const advance = (id: string, amountINR: number) =>
		({
			id,
			number: `PV/${id}`,
			date: '2026-11-02',
			supplierId: 'sup_ship',
			payeeName: 'Shiprocket',
			payeeAddress: '',
			against: { kind: 'supplierAdvance', id: 'sup_ship', number: `PV/${id}`, detail: 'advance' },
			amountINR,
			mode: 'upi',
			reference: null,
			paidFromLedgerId: 'led_bank0',
			reverseChargeTaxINR: null,
			supplierPaymentId: null,
			tdsINR: 0,
			journalVoucherId: 'jv_adv',
			locationId: 'loc_bar',
			createdAt: NOW.toISOString(),
			createdBy: null,
			status: 'paid',
			cancelledAt: null,
			cancelledBy: null,
			cancelReason: null,
			reversalVoucherId: null,
		}) as PaymentVoucher;

	it('reverses it back out of Advances to suppliers while nothing of it was set against a bill', async () => {
		const s = setup({ supplierVouchers: true, bills: [] });
		s.vouchers.set('pv_a', advance('pv_a', 20_000));
		const done = await s.service.cancelPaymentVoucher('pv_a', { reason: 'Paid to the wrong wallet' }, owner, NOW);
		expect(done).toMatchObject({ status: 'cancelled', reversalVoucherId: 'jv_1' });
		expect(s.reverseByKey).toHaveBeenLastCalledWith(
			'paymentVoucher:pv_a',
			expect.objectContaining({ idempotencyKey: 'paymentVoucher:pv_a:cancel' }),
			{},
			'adm_owner',
		);
		// Without the bills' set-offs to read (an older composition), the advance is whole.
		const older = setup({ supplierVouchers: true });
		older.vouchers.set('pv_a', advance('pv_a', 100));
		await expect(older.service.cancelPaymentVoucher('pv_a', { reason: 'x' }, owner, NOW)).resolves.toMatchObject({
			status: 'cancelled',
		});
	});

	it('refuses once a bill was set against it', async () => {
		const s = setup({
			supplierVouchers: true,
			bills: [{ setOffs: [{ amountINR: 16_520 }] }, {}],
		});
		s.vouchers.set('pv_a', advance('pv_a', 20_000));
		await expect(s.service.cancelPaymentVoucher('pv_a', { reason: 'x' }, owner, NOW)).rejects.toThrow(
			'payment_voucher_advance_used',
		);
	});
});
