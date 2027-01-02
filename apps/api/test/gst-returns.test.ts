import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { GstReturnDraft, TaxInvoice, TaxRuleEntry } from '@saha-textile/contracts';
import { DUE_DATES, GST_LAW, GST_RETURN_RULES, HSN_RATES, LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesModule } from '../src/accounts-templates/accounts-templates.module';
import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { DateRulesModule } from '../src/date-rules/date-rules.module';
import { AssetSales } from '../src/gst/asset-sales';
import { GstByMonthController } from '../src/gst/gst-by-month.controller';
import { GstByMonthService } from '../src/gst/gst-by-month.service';
import { GstLocations } from '../src/gst/gst-locations';
import { GstHsnRatesController, GstRatesController } from '../src/gst/gst-rates.controller';
import { GstReturnsController } from '../src/gst/gst-returns.controller';
import { GstReturnTurns } from '../src/gst/gst-return-turns';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { GstSchemesService } from '../src/gst/gst-schemes.service';
import { GstModule } from '../src/gst/gst.module';
import { Gstr2bController } from '../src/gst/gstr2b.controller';
import { CreditReturns } from '../src/gst/credit-returns';
import { GstBillCreditController } from '../src/gst/gst-bill-credit.controller';
import { Gstr2bService } from '../src/gst/gstr2b.service';
import { type Gstr3bBooks, Gstr3bInputs } from '../src/gst/gstr3b-inputs';
import { IssuedPapers } from '../src/gst/issued-papers';
import { PaperMonths } from '../src/gst/paper-months';
import { LateInputClaims } from '../src/gst/late-input-claims';
import { OpeningGstCredit } from '../src/gst/opening-gst-credit';
import { InputTaxDocuments } from '../src/gst/input-tax-documents';

/** GST returns from the books (accounts brief G3, G4): prepare GSTR-1, check, approve, and the returns calendar. */

const at = '2026-11-28T06:00:00.000Z';
const now = new Date(at);
/** Once November is over: when its returns can be approved. */
const afterMonth = new Date('2026-12-05T10:00:00.000Z');
const GSTIN = '19DBYPS6736R1ZZ';
const accountant = { userId: 'adm_acc', permissions: ['accounts.post'] } as never;
const ca = { userId: 'adm_ca', permissions: ['accounts.post', 'gst_return.approve'] } as never;
const refusal = (code: string) => ({ response: { message: code } });

const terms = (from: string, over: Record<string, unknown> = {}) => ({
	from,
	kind: 'regular',
	scheme: 'monthly',
	compositionRatePercent: null,
	lastYearTurnoverINR: 0,
	eInvoice: false,
	eInvoiceThirtyDays: false,
	annualReturn: true,
	reconciliationStatement: false,
	hsnDigits: 6,
	...over,
});
const REGISTRATIONS: Record<string, unknown> = {
	reg_wb: { id: 'reg_wb', gstin: GSTIN, stateCode: '19', legalName: 'K.R. Marketing', terms: [terms('2026-04-01')] },
	// Registered in the middle of November: that month's first day has no terms of its own.
	reg_late: { id: 'reg_late', gstin: '19AABCG1234A1Z5', stateCode: '19', terms: [terms('2026-11-15')] },
	// Monthly from January, then QRMP from July with no annual return.
	reg_qrmp: {
		id: 'reg_qrmp',
		gstin: GSTIN,
		stateCode: '19',
		terms: [terms('2026-07-01', { scheme: 'qrmp', annualReturn: false }), terms('2026-01-01')],
	},
	reg_comp: { id: 'reg_comp', gstin: GSTIN, stateCode: '19', terms: [terms('2026-04-01', { kind: 'composition' })] },
};

const line = (over: Record<string, unknown> = {}) => ({
	lineId: 'a',
	sku: 'S',
	title: 'Saree',
	hsn: '50071090',
	quantity: 1,
	unit: 'PCS',
	unitPriceINR: 1050,
	ratePercent: 5,
	taxableINR: 1000,
	cgstINR: 25,
	sgstINR: 25,
	igstINR: 0,
	totalINR: 1050,
	...over,
});
const invoice = (id: string, number: string, over: Record<string, unknown> = {}) =>
	({
		id,
		number,
		date: '2026-11-10',
		gstRegistrationId: 'reg_wb',
		gstin: GSTIN,
		locationId: 'loc_bar',
		orderId: `ord_${id}`,
		orderNumber: `ST-${id}`,
		shipmentId: null,
		seller: { name: 'K.R. Marketing', gstin: GSTIN, address: '', stateCode: '19' },
		buyer: { name: 'Ananya Das', gstin: null, address: '', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		lines: [line()],
		shippingINR: 0,
		taxableINR: 1000,
		cgstINR: 25,
		sgstINR: 25,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 1050,
		ratesPendingCa: true,
		status: 'issued',
		cancellation: null,
		voucherId: null,
		createdBy: null,
		createdAt: at,
		...over,
	}) as unknown as TaxInvoice;
const creditNote = (id: string, number: string, invoiceId: string) => ({
	...invoice(id, number, { date: '2026-11-20' }),
	invoiceId,
	invoiceNumber: 'TI/26-27/000001',
	invoiceDate: '2026-11-10',
	kind: 'goods_returned',
});

const draft = (id: string, over: Partial<GstReturnDraft> = {}): GstReturnDraft => ({
	id,
	gstRegistrationId: 'reg_wb',
	gstin: GSTIN,
	returnType: 'GSTR-1',
	month: '2026-11',
	status: 'prepared',
	summary: [],
	problems: [],
	portal: {},
	preparedBy: 'adm_acc',
	preparedAt: at,
	checkedBy: null,
	checkedAt: null,
	approvedBy: null,
	approvedAt: null,
	preparedByName: '',
	checkedByName: '',
	approvedByName: '',
	arn: null,
	filedOn: null,
	setOff: null,
	adjustments: [],
	setOffVoucherId: null,
	challanVoucherId: null,
	version: 0,
	...over,
});

function build(
	options: {
		drafts?: GstReturnDraft[];
		filings?: unknown[];
		invoices?: TaxInvoice[];
		creditNotes?: unknown[];
		debitNotes?: unknown[];
		originals?: TaxInvoice[];
		saveFails?: unknown;
		/** The installed due-date rule set's entries (RS-DUE); the starter rules unless given. */
		rules?: readonly TaxRuleEntry[];
		/** GSTR-3B's figures from the books and 2B; nothing happened unless given. */
		books?: Gstr3bBooks;
		/** Stock sent to the company's other GSTINs on a branch invoice (REQUEST-37). */
		branches?: unknown[];
		/** The company profile (its books start, for the period order of approvals, audit 2 C-18). */
		profile?: unknown;
		/** What the GSTIN's first 3B here starts from; recorded as none before unless given. */
		opening?: object;
		/** The fixed assets sold with GST in the period, by their documents. */
		assetPapers?: object[];
	} = {},
) {
	const store = new Map((options.drafts ?? []).map((d) => [d.id, d]));
	const drafts = {
		get: async (id: string) => store.get(id) ?? null,
		find: async (registrationId: string, returnType: string, month: string) =>
			[...store.values()].find(
				(d) => d.gstRegistrationId === registrationId && d.returnType === returnType && d.month === month,
			) ?? null,
		listForRegistration: async (registrationId: string) =>
			[...store.values()].filter((d) => d.gstRegistrationId === registrationId),
		save: vi.fn(async (next: GstReturnDraft, expectedVersion: number | null) => {
			if (options.saveFails !== undefined) throw options.saveFails;
			const before = store.get(next.id);
			if (expectedVersion !== null && before?.version !== expectedVersion) throw new Error('gst_draft_changed');
			const saved = { ...next, version: expectedVersion === null ? 0 : expectedVersion + 1 };
			store.set(next.id, saved);
			return saved;
		}),
	};
	const invoices = {
		listForGstin: vi.fn(async (_gstin: string, _from: string, _to: string) => options.invoices ?? []),
		get: vi.fn(async (id: string) => (options.originals ?? []).find((i) => i.id === id) ?? null),
	};
	const credit = { listForGstin: vi.fn(async () => options.creditNotes ?? []) };
	const debit = { listForGstin: vi.fn(async () => options.debitNotes ?? []) };
	const templates = {
		// RS-DUE's due dates; RS-YEARS gives the GST year, RS-GST the law values.
		ruleSetEntries: vi.fn(async (code: string, _day?: string) =>
			code === 'RS-YEARS'
				? [...LAW_YEARS.entries]
				: code === 'RS-GST'
					? [...GST_LAW.entries]
					: code === 'RS-HSN-RATES'
						? [...HSN_RATES.entries]
						: code === 'RS-GST-RETURNS'
							? [...GST_RETURN_RULES.entries]
							: [...(options.rules ?? DUE_DATES.entries)],
		),
	};
	const inputs = { collect: vi.fn(async (_registration: string, _month: string) => options.books ?? NO_BOOKS) };
	const heads = (cgst = 0) => ({ igst: 0, cgst, sgst: cgst });
	const schemes = {
		work: vi.fn(),
		quarterGstr1: vi.fn(async () => ({ summary: [], problems: [], portal: {} })),
		quarterGstr3b: vi.fn(async () => ({
			summary: [],
			problems: [],
			portal: {},
			setOff: {
				liability: heads(),
				credit: heads(),
				igstUsed: heads(),
				cgstUsed: { cgst: 0, igst: 0 },
				sgstUsed: { sgst: 0, igst: 0 },
				cash: heads(),
				carried: heads(),
			},
			reverseChargeCash: heads(),
			credit: [],
			waiting: [],
			deposited: heads(100),
		})),
		quarterMonths: vi.fn(async () => [options.books ?? NO_BOOKS]),
		quarterDeposits: vi.fn(async () => heads(100)),
		compositionRate: vi.fn(async () => 1),
	};
	const branches = { branchInvoicesFrom: vi.fn(async () => options.branches ?? []) };
	const service = new GstReturnsService(
		drafts as never,
		{ list: async () => options.filings ?? [] } as never,
		{
			getRegistration: async (id: string) => REGISTRATIONS[id] ?? null,
			getProfile: async () => options.profile ?? null,
		} as never,
		invoices as never,
		credit as never,
		debit as never,
		templates,
		{
			findById: async (id: string) => {
				if (id === 'adm_down') throw new Error('people lookup down');
				return ADMINS[id] ?? null;
			},
		} as never,
		inputs,
		schemes,
		branches as never,
		// The credit the GSTIN's first 3B starts from, recorded as none before.
		{
			forFirst: async () => ({ carriedIn: undefined, toReclaim: undefined, opening: null, ...options.opening }),
		} as never,
		null,
		null,
		options.assetPapers
			? ({
					between: async () => ({
						invoices: [],
						notes: [],
						extraTax: [],
						papers: [],
						problems: [],
						documents: options.assetPapers,
					}),
				} as never)
			: null,
	);
	return { service, drafts, store, invoices, credit, debit, templates, inputs, schemes, branches };
}

/** GSTR-3B's figures from the books when nothing happened in the month. */
const NO_BOOKS: Gstr3bBooks = {
	selfInvoices: [],
	twoBImported: false,
	itc2b: { igst: 0, cgst: 0, sgst: 0 },
	acceptedNotInBooks: 0,
	reversedInBooks: { igst: 0, cgst: 0, sgst: 0 },
	rule37: { igst: 0, cgst: 0, sgst: 0 },
	reclaimed: { igst: 0, cgst: 0, sgst: 0 },
	credit: [],
	waiting: [],
};

/** The people who take the steps: by display name, else email, else username. */
const ADMINS: Record<string, unknown> = {
	adm_acc: { displayName: 'Sudip Ghosh', email: 'sudip@saha-textile.test', username: 'sudip' },
	adm_ca: { displayName: '', email: 'ca@saha-textile.test', username: 'ca' },
	adm_rina: { displayName: null, email: null, username: 'rina' },
	adm_blank: { displayName: '', email: '', username: '' },
};
const person = (userId: string, permissions: string[] = ['accounts.post', 'gst_return.approve']) =>
	({ userId, permissions }) as never;

/** An entry of the due-date rule set, as the CA adds one. */
const dueEntry = (key: string, due: NonNullable<TaxRuleEntry['due']>): TaxRuleEntry => ({
	key,
	name: key,
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	from: '2017-07-01',
	to: null,
	source: '',
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	due,
});

const prepare = (over: Record<string, unknown> = {}) =>
	({ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-11', ...over }) as never;

describe('preparing GSTR-1 from the books (G4)', () => {
	it('refuses GSTR-3B before its GSTR-1 is filed, a registration it doesn’t know, and a month already filed', async () => {
		const { service } = build({
			filings: [{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-11', arn: 'AA1911261234567' }],
		});
		const notReady = service.prepare(prepare({ returnType: 'GSTR-3B', month: '2026-10' }), accountant, now);
		await expect(notReady).rejects.toBeInstanceOf(BadRequestException);
		await expect(notReady).rejects.toMatchObject(refusal('gst_gstr1_not_filed'));
		const unknown = service.prepare(prepare({ gstRegistrationId: 'reg_gone' }), accountant, now);
		await expect(unknown).rejects.toBeInstanceOf(NotFoundException);
		await expect(unknown).rejects.toMatchObject(refusal('gst_registration_unknown'));
		await expect(service.prepare(prepare(), accountant, now)).rejects.toMatchObject(refusal('gst_return_filed'));
	});

	it('refuses a month still to come, or before the GSTIN was registered; a running quarter can be looked at', async () => {
		const { service, drafts } = build();
		const months = [
			[{ month: '2026-12' }, 'gst_period_not_begun:2026-12'],
			[{ month: '2031-05', returnType: 'GSTR-3B' }, 'gst_period_not_begun:2031-05'],
			[{ month: '2026-03' }, 'gst_period_before_registration:2026-04'],
			// A quarterly return is named by its last month: January to March have not begun.
			[{ gstRegistrationId: 'reg_qrmp', month: '2027-03' }, 'gst_period_not_begun:2027-01'],
		] as const;
		for (const [over, code] of months)
			await expect(service.prepare(prepare(over), accountant, now)).rejects.toMatchObject(refusal(code));
		expect(drafts.save).not.toHaveBeenCalled();
		// November on the 28th, and the October to December quarter.
		await service.prepare(prepare(), accountant, now);
		await service.prepare(prepare({ gstRegistrationId: 'reg_qrmp', month: '2026-12' }), accountant, now);
		expect(drafts.save).toHaveBeenCalledTimes(2);
	});

	it('refuses again once the draft is approved or filed', async () => {
		for (const status of ['approved', 'filed'] as const) {
			const { service } = build({ drafts: [draft('gsr_1', { status })] });
			await expect(service.prepare(prepare(), accountant, now)).rejects.toMatchObject(
				refusal('gst_return_approved'),
			);
		}
	});

	it('works out a new draft from the month’s invoices and notes, each note’s invoice read once', async () => {
		const original = invoice('ti_1', 'TI/26-27/000001');
		const { service, drafts, invoices, credit, debit } = build({
			// Another registration's filing, another return and another month: none is this one.
			filings: [
				{ gstRegistrationId: 'reg_other', returnType: 'GSTR-1', month: '2026-11' },
				{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-11' },
				{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-10' },
			],
			invoices: [original, invoice('ti_2', 'TI/26-27/000002')],
			creditNotes: [
				creditNote('cn_1', 'CN/26-27/000001', 'ti_1'),
				creditNote('cn_2', 'CN/26-27/000002', 'ti_1'),
				creditNote('cn_3', 'CN/26-27/000003', 'ti_gone'),
			],
			originals: [original],
		});
		const prepared = await service.prepare(prepare(), accountant, now);
		expect(invoices.listForGstin).toHaveBeenCalledWith(GSTIN, '2026-11-01', '2026-11-30', {
			take: 'reportedIn',
			months: ['2026-11'],
		});
		expect(credit.listForGstin).toHaveBeenCalledWith(GSTIN, '2026-11-01', '2026-11-30');
		expect(debit.listForGstin).toHaveBeenCalledWith(GSTIN, '2026-11-01', '2026-11-30');
		expect(invoices.get.mock.calls.map(([id]) => id)).toEqual(['ti_1', 'ti_gone']);
		// A new draft, saved by itself.
		expect(drafts.save).toHaveBeenCalledWith(expect.objectContaining({ status: 'prepared' }), null, undefined);
		expect(prepared).toMatchObject({
			gstRegistrationId: 'reg_wb',
			gstin: GSTIN,
			returnType: 'GSTR-1',
			month: '2026-11',
			status: 'prepared',
			preparedBy: 'adm_acc',
			preparedAt: at,
			version: 0,
		});
		expect(prepared.id).toMatch(/^gsr_/);
		// The note whose invoice is gone can't be placed; HSN of 8 digits passes the 6 the registration needs.
		expect(prepared.problems).toEqual([
			{ table: '9B', problem: 'note_invoice_missing', document: 'CN/26-27/000003' },
		]);
		expect(prepared.summary.length).toBeGreaterThan(0);
		expect(prepared.portal).toMatchObject({ gstin: GSTIN });
	});

	it('reports stock sent to another GSTIN of the company as B2B: CGST and SGST within West Bengal, IGST to Odisha (REQUEST-37)', async () => {
		const transfer = (
			number: string,
			toGstin: string,
			tax: { igstINR: number; cgstINR: number; sgstINR: number },
		) => ({
			id: `tr_${number}`,
			number,
			fromLocationId: 'loc_kolkata',
			updatedAt: at,
			lines: [
				{ lineId: 'l1', sku: 'SAREE-1', title: 'Tant saree', hsn: '50072090', quantity: 2, valueINR: 6_000 },
			],
			branchInvoice: {
				number: `TI/26-27/${number}`,
				date: '2026-11-12',
				fromGstin: GSTIN,
				toGstin,
				taxableINR: 6_000,
				...tax,
				totalINR: 6_300,
			},
		});
		const { service, branches } = build({
			branches: [
				transfer('000101', '19DBYPS6736R2ZY', { igstINR: 0, cgstINR: 150, sgstINR: 150 }),
				transfer('000102', '21DBYPS6736R1ZX', { igstINR: 300, cgstINR: 0, sgstINR: 0 }),
			],
		});
		const prepared = await service.prepare(prepare(), accountant, now);
		expect(branches.branchInvoicesFrom).toHaveBeenCalledWith(GSTIN, '2026-11-01', '2026-11-30');
		const b2b = (
			prepared.portal as {
				b2b: {
					ctin: string;
					inv: { inum: string; pos: string; itms: { itm_det: Record<string, number> }[] }[];
				}[];
			}
		).b2b;
		expect(b2b.map((row) => [row.ctin, row.inv[0]?.inum, row.inv[0]?.pos])).toEqual([
			['19DBYPS6736R2ZY', 'TI/26-27/000101', '19'],
			['21DBYPS6736R1ZX', 'TI/26-27/000102', '21'],
		]);
		expect(b2b.map((row) => row.inv[0]?.itms[0]?.itm_det)).toEqual([
			expect.objectContaining({ txval: 6_000, rt: 5, camt: 150, samt: 150, iamt: 0 }),
			expect.objectContaining({ txval: 6_000, rt: 5, iamt: 300, camt: 0, samt: 0 }),
		]);
	});

	it('reports a branch invoice at the rates its paper kept, whatever the rate list says since', async () => {
		const line = { sku: 'SAREE-1', title: 'Tant saree', hsn: '50072090', quantity: 2, valueINR: 6_000 };
		const { service } = build({
			branches: [
				{
					id: 'tr_9',
					number: 'TR-9',
					fromLocationId: 'loc_kolkata',
					updatedAt: at,
					lines: [
						{ ...line, lineId: 'l1' },
						{ ...line, lineId: 'l2', valueINR: 1_000 },
					],
					branchInvoice: {
						number: 'TI/26-27/000109',
						date: '2026-11-12',
						fromGstin: GSTIN,
						toGstin: '21DBYPS6736R1ZX',
						taxableINR: 7_000,
						igstINR: 770,
						cgstINR: 0,
						sgstINR: 0,
						totalINR: 7_770,
						// The list these tests read says 5%.
						lines: [
							{ lineId: 'l2', ratePercent: 5, igstINR: 50, cgstINR: 0, sgstINR: 0 },
							{ lineId: 'l1', ratePercent: 12, igstINR: 720, cgstINR: 0, sgstINR: 0 },
						],
					},
				},
			],
		});
		const prepared = await service.prepare(prepare(), accountant, now);
		const [buyer] = (
			prepared.portal as {
				b2b: { inv: { val: number; itms: { itm_det: Record<string, number> }[] }[] }[];
			}
		).b2b;
		expect(buyer?.inv[0]?.val).toBe(7_770);
		expect(buyer?.inv[0]?.itms.map(({ itm_det: d }) => [d['rt'], d['txval'], d['iamt']])).toEqual(
			expect.arrayContaining([
				[5, 1_000, 50],
				[12, 6_000, 720],
			]),
		);
	});

	it('asks for 4-digit HSN when the registration has no terms for the month', async () => {
		const short = invoice('ti_1', 'TI/26-27/000001', { lines: [line({ hsn: '5007' })] });
		const late = await build({ invoices: [short] }).service.prepare(
			prepare({ gstRegistrationId: 'reg_late' }),
			accountant,
			now,
		);
		expect(late.problems).toEqual([]);
		// The same invoice under a registration that needs 6 digits.
		const wb = await build({ invoices: [short] }).service.prepare(prepare(), accountant, now);
		expect(wb.problems).toEqual([{ table: '12', problem: 'hsn_digits', document: '5007' }]);
	});

	it('prepares a checked draft again over its version, by nobody when no one is signed in', async () => {
		const { service, drafts } = build({
			drafts: [draft('gsr_1', { status: 'checked', checkedBy: 'adm_acc', checkedAt: at, version: 3 })],
		});
		const again = await service.prepare(prepare(), undefined);
		expect(drafts.save.mock.calls[0]?.slice(0, 2)).toEqual([
			expect.objectContaining({ id: 'gsr_1', version: 3 }),
			3,
		]);
		expect(again).toMatchObject({
			id: 'gsr_1',
			status: 'prepared',
			preparedBy: null,
			checkedBy: null,
			checkedAt: null,
			version: 4,
		});
		expect(again.preparedByName).toBe('');
		const prepared = build({ drafts: [draft('gsr_2')] });
		expect((await prepared.service.prepare(prepare(), accountant, now)).id).toBe('gsr_2');
	});
});

describe('preparing GSTR-3B from the filed GSTR-1, the books and 2B (G6)', () => {
	const filedGstr1 = (gstRegistrationId: string, month: string) => ({
		gstRegistrationId,
		returnType: 'GSTR-1',
		month,
		arn: 'AA1912261234567',
		filedOn: `${month}-11`,
	});
	const sample = {
		table: '4B' as const,
		igst: 0,
		cgst: 100,
		sgst: 100,
		reason: 'Saree given away as a sample',
		reversal: 's17_5',
	};

	it('hands a quarterly filer’s GSTR-1 and GSTR-3B to the quarter’s own working', async () => {
		const { service, schemes } = build({ filings: [filedGstr1('reg_qrmp', '2026-09')] });
		const three = await service.prepare(
			prepare({ gstRegistrationId: 'reg_qrmp', returnType: 'GSTR-3B', month: '2026-09', adjustments: [] }),
			accountant,
			now,
		);
		expect(schemes.quarterGstr1).toHaveBeenCalledTimes(1);
		expect(schemes.quarterGstr3b).toHaveBeenCalledTimes(1);
		// Audit V-04: the quarter's table 5.1 interest runs to its own return's due date, at RS-GST's rate.
		expect((schemes.quarterGstr3b.mock.calls[0] as unknown[] | undefined)?.[3]).toMatchObject({
			interest: {
				returnDueOn: expect.any(String),
				law: expect.arrayContaining([expect.objectContaining({ key: 'interest_wrong_itc' })]),
			},
		});
		expect(three.setOff?.deposited).toEqual({ igst: 0, cgst: 100, sgst: 100 });
	});

	it('takes outward supplies from the GSTR-1 draft, figures from the books, and keeps the set-off and changes', async () => {
		const filings: unknown[] = [];
		const { service, invoices, inputs } = build({
			filings,
			invoices: [invoice('ti_1', 'TI/26-27/000001')],
			books: { ...NO_BOOKS, twoBImported: true, itc2b: { igst: 0, cgst: 1_000, sgst: 1_000 } },
		});
		const gstr1 = await service.prepare(prepare(), accountant, now);
		// A GSTR-1 draft has no set-off and no changes.
		expect(gstr1).toMatchObject({ setOff: null, adjustments: [] });
		filings.push(filedGstr1('reg_wb', '2026-11'));
		const gstr3b = await service.prepare(
			prepare({ returnType: 'GSTR-3B', adjustments: [sample] }),
			accountant,
			now,
		);
		// GSTR-1's own read of the month, then only the papers another return took.
		expect(invoices.listForGstin.mock.calls.map((call) => (call as unknown[])[3])).toEqual([
			{ take: 'reportedIn', months: ['2026-11'] },
			{ take: 'moved', months: ['2026-11'] },
		]);
		expect(inputs.collect).toHaveBeenCalledWith('reg_wb', '2026-11');
		expect(gstr3b).toMatchObject({
			returnType: 'GSTR-3B',
			status: 'prepared',
			problems: [],
			adjustments: [sample],
			portal: { gstin: GSTIN, ret_period: '112026' },
		});
		expect(gstr3b.summary.find((row) => row.table === '3.1a')).toMatchObject({
			records: 1,
			taxable: 1000,
			tax: 50,
		});
		// Output CGST and SGST of ₹25 each, less credit of ₹10 each and ₹1 each taken back: ₹16 each in cash.
		expect(gstr3b.setOff).toMatchObject({
			cash: { igst: 0, cgst: 1_600, sgst: 1_600 },
			reverseChargeCash: { igst: 0, cgst: 0, sgst: 0 },
		});
	});

	it('suggests table 5.1’s interest on rule 37’s reversals, to the return’s due date from RS-DUE (audit V-04)', async () => {
		const { service } = build({
			filings: [filedGstr1('reg_wb', '2026-11')],
			books: {
				...NO_BOOKS,
				twoBImported: true,
				rule37: { igst: 18_000, cgst: 0, sgst: 0 },
				rule37Reversals: [{ entryId: 'pe_1', dueOn: '2026-10-17', tax: { igst: 18_000, cgst: 0, sgst: 0 } }],
			},
		});
		const gstr3b = await service.prepare(prepare({ returnType: 'GSTR-3B', adjustments: [] }), accountant, now);
		// 18 Oct to 20 Dec 2026 (GSTR-3B's due day): 64 days at 18% on ₹180: ₹5.68.
		expect(gstr3b.setOff?.interest).toEqual({ igst: 568, cgst: 0, sgst: 0 });
		expect(gstr3b.portal).toMatchObject({ intr_ltfee: { intr_details: { iamt: 5.68, camt: 0, samt: 0 } } });
		expect(gstr3b.summary.find((row) => row.table === '5.1')).toEqual({
			table: '5.1',
			records: 1,
			taxable: 0,
			tax: 5.68,
		});
	});

	it('works GSTR-1 out again from the books when it was filed without a draft here', async () => {
		const { service, invoices } = build({
			filings: [filedGstr1('reg_wb', '2026-11'), filedGstr1('reg_late', '2026-11')],
			invoices: [invoice('ti_1', 'TI/26-27/000001')],
		});
		const gstr3b = await service.prepare(prepare({ returnType: 'GSTR-3B', adjustments: [] }), accountant, now);
		expect(invoices.listForGstin).toHaveBeenCalledWith(GSTIN, '2026-11-01', '2026-11-30', {
			take: 'reportedIn',
			months: ['2026-11'],
		});
		expect(gstr3b.summary.find((row) => row.table === '3.1a')).toMatchObject({ records: 1, tax: 50 });
		// No 2B imported for the month yet.
		expect(gstr3b.problems).toEqual([{ table: '4A', problem: 'gstr2b_missing', document: '2026-11' }]);
		// A registration with no terms for the month is not a quarterly filer.
		const late = await service.prepare(
			prepare({ gstRegistrationId: 'reg_late', returnType: 'GSTR-3B', adjustments: [] }),
			accountant,
			now,
		);
		expect(late.returnType).toBe('GSTR-3B');
	});
});

describe('a return filed outside the app (R2-05)', () => {
	const NIL = { igst: 0, cgst: 0, sgst: 0 };
	const each = (rupees: number) => ({ igst: 0, cgst: rupees * 100, sgst: rupees * 100 });
	const setOffOf = (carried: typeof NIL) => ({
		liability: NIL,
		credit: carried,
		igstUsed: NIL,
		cgstUsed: { cgst: 0, igst: 0 },
		sgstUsed: { sgst: 0, igst: 0 },
		cash: NIL,
		carried,
		reverseChargeCash: NIL,
	});
	const filing = (returnType: string, month: string) => ({ gstRegistrationId: 'reg_wb', returnType, month });
	const three = (id: string, month: string, over: Partial<GstReturnDraft> = {}) =>
		draft(id, { returnType: 'GSTR-3B', month, status: 'approved', setOff: setOffOf(NIL) as never, ...over });
	const typed = (over: Record<string, unknown> = {}) => ({
		returnType: 'GSTR-3B' as const,
		taxable: 1_000_00,
		outputTax: each(25),
		reverseCharge: NIL,
		credit: each(32),
		reversedForGood: NIL,
		reversedMayReturn: NIL,
		reclaimed: NIL,
		cash: NIL,
		interest: NIL,
		carried: each(10),
		...over,
	});
	const october = (over: Record<string, unknown> = {}) =>
		({ gstRegistrationId: 'reg_wb', month: '2026-10', filed: typed(over) }) as never;
	const profile = { booksStartOn: '2026-09-01' };
	/** October's 2B gives a bill's credit of the rupees a head. */
	const bill = (rupees: number) => ({
		why: 'claimed' as const,
		supplierGstin: '27AAKFR1234M1Z2',
		supplierName: 'Rang Mahal',
		number: 'RM/101',
		date: '2026-10-05',
		billId: 'pe_1',
		tax: each(rupees),
	});
	const books = { ...NO_BOOKS, twoBImported: true, credit: [bill(32)] };

	it('is where the next return starts from, whatever its draft’s own step says', async () => {
		// The finding: September carried ₹3 a head, October ₹10 but only "checked" when it was marked filed.
		const { service } = build({
			drafts: [
				three('gsr_sep', '2026-09', { setOff: setOffOf(each(3)) as never }),
				three('gsr_oct', '2026-10', { status: 'checked', setOff: setOffOf(each(10)) as never }),
			],
			filings: [filing('GSTR-3B', '2026-09'), filing('GSTR-3B', '2026-10'), filing('GSTR-1', '2026-11')],
			invoices: [invoice('ti_1', 'TI/26-27/000001')],
			books: { ...NO_BOOKS, twoBImported: true },
		});
		const november = await service.prepare(prepare({ returnType: 'GSTR-3B', adjustments: [] }), accountant, now);
		// ₹25 a head less October's ₹10: ₹15 in cash, not ₹22.
		expect(november.setOff).toMatchObject({ credit: each(10), cash: each(15) });
		expect(november.problems).toEqual([]);
	});

	it('is a problem on the next return while nobody recorded its figures', async () => {
		const { service } = build({
			drafts: [three('gsr_sep', '2026-09', { setOff: setOffOf(each(3)) as never })],
			filings: [filing('GSTR-3B', '2026-09'), filing('GSTR-3B', '2026-10'), filing('GSTR-1', '2026-11')],
			books: { ...NO_BOOKS, twoBImported: true },
		});
		const november = await service.prepare(prepare({ returnType: 'GSTR-3B', adjustments: [] }), accountant, now);
		expect(november.problems).toEqual([{ table: '4A', problem: 'earlier_figures_missing', document: '2026-10' }]);
	});

	it('is recorded with the figures that were filed, over the draft worked out here, as the period’s approved return', async () => {
		const { service, store } = build({
			drafts: [
				three('gsr_sep', '2026-09', { setOff: setOffOf(each(3)) as never }),
				three('gsr_oct', '2026-10', { status: 'checked' }),
			],
			profile,
			books,
		});
		expect((await service.view('gsr_oct', now)).filing).toEqual({
			waits: 'gst_earlier_period_unfiled:2026-09',
			canTakeBack: false,
			canRecordOutside: true,
		});
		await expect(service.filedOutside(october(), accountant, now)).rejects.toMatchObject(
			refusal('gst_return_approver_only'),
		);
		expect(await service.filedOutside(october(), ca, now)).toMatchObject({
			id: 'gsr_oct',
			status: 'approved',
			filedOutside: typed(),
			approvedBy: 'adm_ca',
			setOff: { liability: each(25), credit: each(35), carried: each(10), cash: NIL },
			// Which bills it claimed, so the next return neither claims them again nor forgets them.
			credit: [bill(32)],
			waiting: [],
		});
		// A wrong figure is typed again while nothing stands on it.
		expect(
			await service.filedOutside(october({ carried: each(9), cash: NIL, credit: each(31) }), ca, now),
		).toMatchObject({
			id: 'gsr_oct',
			setOff: { carried: each(9) },
			// ₹1 a head less than the books and the 2B give: said on the return.
			waiting: [{ why: 'credit_not_as_filed', billId: null, tax: each(-1) }],
		});
		expect(store.size).toBe(2);
		// Once November is approved on it, or its set-off is in the books, it stays.
		store.set('gsr_nov', three('gsr_nov', '2026-11'));
		await expect(service.filedOutside(october(), ca, now)).rejects.toMatchObject(refusal('gst_return_approved'));
		store.delete('gsr_nov');
		store.set('gsr_oct', { ...(store.get('gsr_oct') as GstReturnDraft), setOffVoucherId: 'jv_1' });
		await expect(service.filedOutside(october(), ca, now)).rejects.toMatchObject(refusal('gst_return_approved'));
	});

	it('agrees with its bills when tax that is never credit was taken back for good, or left out (s.17(5))', async () => {
		// The 2B gives ₹32 a head to claim and ₹4 a head on the staff's dinner.
		const credit = [bill(32), { ...bill(4), why: 'blocked' as const }];
		const drafts = [three('gsr_sep', '2026-09', { setOff: setOffOf(each(3)) as never })];
		const waits = async (over: Record<string, unknown>) =>
			(await build({ drafts, profile, books: { ...books, credit } }).service.filedOutside(october(over), ca, now))
				.waiting;
		expect(await waits({ credit: each(36), reversedForGood: each(4) })).toEqual([]);
		expect(await waits({})).toEqual([]);
		// Claimed and never taken back: ₹4 a head too much.
		expect(await waits({ credit: each(36), carried: each(14) })).toMatchObject([
			{ why: 'credit_not_as_filed', tax: each(4) },
		]);
	});

	it('is refused for a running month, out of order, already filed, approved here, or with figures that don’t add up', async () => {
		const september = three('gsr_sep', '2026-09', { setOff: setOffOf(each(3)) as never });
		const ask = async (options: Parameters<typeof build>[0], body = october()) =>
			build({ profile, books, ...options })
				.service.filedOutside(body, ca, now)
				.then(
					() => null,
					(error: { response: { message: string } }) => error.response.message,
				);
		const november = { gstRegistrationId: 'reg_wb', month: '2026-11', filed: typed() } as never;
		expect(await ask({ drafts: [september] }, november)).toBe('gst_period_not_over:2026-11');
		expect(await ask({})).toBe('gst_earlier_period_unapproved:2026-09');
		expect(await ask({ drafts: [september], filings: [filing('GSTR-3B', '2026-10')] })).toBe('gst_return_filed');
		expect(await ask({ drafts: [september, three('gsr_oct', '2026-10')] })).toBe('gst_return_approved');
		expect(await ask({ drafts: [september] }, october({ credit: each(20) }))).toBe('gst_filed_tax_does_not_add_up');
		// Its credit came from bills, and no 2B says which.
		expect(await ask({ drafts: [september], books: { ...books, twoBImported: false } })).toBe('gst_filed_2b_first');
		const noCredit = october({ credit: NIL, cash: each(12), carried: NIL, outputTax: each(15) });
		expect(await ask({ drafts: [september], books: NO_BOOKS }, noCredit)).toBeNull();
		expect(await ask({ drafts: [september] })).toBeNull();
	});

	it('is saved once when two people press at the same moment', async () => {
		const { service, store } = build({
			drafts: [
				three('gsr_sep', '2026-09', { setOff: setOffOf(each(3)) as never }),
				three('gsr_oct', '2026-10', { status: 'checked' }),
			],
			profile,
			books,
		});
		const done = await Promise.allSettled([
			service.filedOutside(october(), ca, now),
			service.filedOutside(october({ carried: each(9), credit: each(31) }), ca, now),
		]);
		expect(done.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(store.get('gsr_oct')?.version).toBe(1);
	});

	it('takes a GSTR-1’s totals as filed, which the month’s GSTR-3B then starts from', async () => {
		const filings: unknown[] = [];
		const { service } = build({
			filings,
			invoices: [invoice('ti_1', 'TI/26-27/000001')],
			books: { ...NO_BOOKS, twoBImported: true },
			profile: { booksStartOn: '2026-11-01' },
		});
		const gstr1 = await service.filedOutside(
			{
				gstRegistrationId: 'reg_wb',
				month: '2026-11',
				filed: { returnType: 'GSTR-1', taxable: 1_200_00, tax: each(30) },
			},
			ca,
			afterMonth,
		);
		expect(gstr1.summary.at(-1)).toMatchObject({ table: 'filed_difference', taxable: 200, tax: 10 });
		filings.push(filing('GSTR-1', '2026-11'));
		const gstr3b = await service.prepare(prepare({ returnType: 'GSTR-3B', adjustments: [] }), accountant, now);
		expect(gstr3b.setOff).toMatchObject({ liability: each(30) });
	});

	it('takes a composition quarter’s CMP-08 as filed, all of it paid in cash', async () => {
		const { service } = build({ profile: { booksStartOn: '2026-07-01' } });
		const filed = {
			returnType: 'CMP-08' as const,
			turnover: 5_000_00,
			cgst: 25_00,
			sgst: 25_00,
			reverseCharge: { igst: 9_00, cgst: 0, sgst: 0 },
		};
		const quarter = await service.filedOutside(
			{ gstRegistrationId: 'reg_comp', month: '2026-09', filed } as never,
			ca,
			now,
		);
		expect(quarter).toMatchObject({ returnType: 'CMP-08', status: 'approved', filedOutside: filed });
		expect(quarter.setOff).toMatchObject({
			cash: { igst: 9_00, cgst: 25_00, sgst: 25_00 },
			reverseChargeCash: { igst: 9_00, cgst: 0, sgst: 0 },
			carried: NIL,
		});
		expect(quarter.credit).toBeUndefined();
	});

	it('takes a quarterly filer’s GSTR-3B with the quarter’s bills and what was deposited in its first months', async () => {
		const { service, schemes } = build({
			profile: { booksStartOn: '2026-07-01' },
			books,
			opening: { carriedIn: each(3) },
		});
		const quarter = await service.filedOutside(
			{ gstRegistrationId: 'reg_qrmp', month: '2026-09', filed: typed() } as never,
			ca,
			now,
		);
		expect(quarter.setOff).toMatchObject({ carried: each(10), deposited: { igst: 0, cgst: 100, sgst: 100 } });
		expect(quarter.credit).toEqual([bill(32)]);
		expect(schemes.quarterMonths).toHaveBeenCalledWith('reg_qrmp', '2026-09');
	});

	it('is refused for a GSTIN’s first GSTR-3B here until the credit it starts from is known', async () => {
		const first = (options: Parameters<typeof build>[0]) =>
			build({ profile: { booksStartOn: '2026-10-01' }, books, ...options }).service.filedOutside(
				october({ credit: each(35) }),
				ca,
				now,
			);
		await expect(first({ opening: { opening: 'unanswered' } })).rejects.toMatchObject(
			refusal('gst_opening_credit_first'),
		);
		await expect(first({ opening: { opening: 'filed_elsewhere' } })).rejects.toMatchObject(
			refusal('gst_opening_covers_month:2026-10'),
		);
		// No credit was brought in: the return's own is all there is.
		expect((await first({})).setOff).toMatchObject({ credit: each(35), carried: each(10) });
		// September's was marked filed with nobody having recorded its figures.
		const september = { ...filing('GSTR-3B', '2026-09'), months: ['2026-09'] };
		await expect(first({ profile, filings: [september] })).rejects.toMatchObject(
			refusal('gst_earlier_figures_missing:2026-09'),
		);
	});

	it('keeps what was undone of its postings when it is written again, so new ones take new numbers', async () => {
		const undone = [{ at, by: 'adm_ca', byName: 'ca', reason: 'Wrong bank' }];
		const { service } = build({
			drafts: [
				three('gsr_oct', '2026-10', { status: 'checked', postingRun: 2, postingsUndone: undone as never }),
			],
			profile: { booksStartOn: '2026-10-01' },
			books,
		});
		expect(await service.filedOutside(october({ credit: each(35) }), ca, now)).toMatchObject({
			postingRun: 2,
			postingsUndone: undone,
		});
	});
});

describe('who took each step, by name (G4)', () => {
	it('keeps the name of who prepared, checked and approved, and starts a new draft unfiled', async () => {
		const { service } = build();
		const prepared = await service.prepare(prepare(), accountant, now);
		expect(prepared).toMatchObject({
			preparedByName: 'Sudip Ghosh',
			checkedByName: '',
			approvedByName: '',
			arn: null,
			filedOn: null,
		});
		const checked = await service.step(prepared.id, { to: 'checked', version: 0 }, person('adm_rina'), now);
		expect(checked).toMatchObject({ checkedBy: 'adm_rina', checkedByName: 'rina', preparedByName: 'Sudip Ghosh' });
		const approved = await service.step(prepared.id, { to: 'approved', version: 1 }, ca, afterMonth);
		expect(approved).toMatchObject({ approvedBy: 'adm_ca', approvedByName: 'ca@saha-textile.test' });
	});

	it('names someone by their user id when the account has no name, is gone, or can’t be read', async () => {
		for (const userId of ['adm_blank', 'adm_gone', 'adm_down']) {
			const { service } = build();
			expect((await service.prepare(prepare(), person(userId), now)).preparedByName).toBe(userId);
		}
	});
});

describe('a filed return (G4)', () => {
	const filing = {
		gstRegistrationId: 'reg_wb',
		gstin: GSTIN,
		returnType: 'GSTR-1',
		month: '2026-11',
		arn: 'AA1912261234567',
		filedOn: '2026-12-10',
	};

	it('reads filed with the ARN and the day once its filing is entered, and takes no more steps', async () => {
		const { service } = build({
			drafts: [draft('gsr_1', { status: 'approved' }), draft('gsr_oct', { month: '2026-10' })],
			filings: [filing],
		});
		expect(await service.get('gsr_1')).toMatchObject({
			status: 'filed',
			arn: 'AA1912261234567',
			filedOn: '2026-12-10',
		});
		// October has no filing of its own.
		expect(await service.get('gsr_oct')).toMatchObject({ status: 'prepared', arn: null, filedOn: null });
		for (const to of ['checked', 'approved'] as const)
			await expect(service.step('gsr_1', { to, version: 0 }, ca, now)).rejects.toMatchObject(
				refusal('gst_return_wrong_step'),
			);
	});
});

describe('what a return’s page says of its filing', () => {
	const setOff = { carried: { igst: 0, cgst: 0, sgst: 0 } } as never;
	const filed = (month: string) => ({
		gstRegistrationId: 'reg_wb',
		returnType: 'GSTR-1',
		month,
		arn: `AA19${month.slice(5)}26000001Q`,
		filedOn: `${month}-28`,
	});

	it('lets the last one filed be taken back, and one with a later return standing on it not', async () => {
		const { service } = build({
			drafts: [draft('gsr_sep', { month: '2026-09' }), draft('gsr_oct', { month: '2026-10' })],
			filings: [filed('2026-09'), filed('2026-10'), { ...filed('2026-11'), gstRegistrationId: 'reg_late' }],
		});
		const page = async (id: string) => (await service.view(id, now)).filing;
		expect(await page('gsr_oct')).toEqual({ waits: null, canTakeBack: true, canRecordOutside: false });
		expect(await page('gsr_sep')).toEqual({ waits: null, canTakeBack: false, canRecordOutside: false });
	});

	it('waits for its approval; a return whose figures no other needs doesn’t', async () => {
		const page = async (over: Partial<GstReturnDraft>) => {
			const { service } = build({ drafts: [draft('gsr_1', { month: '2026-10', ...over })] });
			return (await service.view('gsr_1', now)).filing;
		};
		expect((await page({ status: 'checked' })).waits).toBe('gst_return_not_approved');
		expect((await page({ status: 'approved' })).waits).toBeNull();
		expect(await page({ returnType: 'PMT-06', gstRegistrationId: 'reg_qrmp', setOff })).toMatchObject({
			waits: null,
			canRecordOutside: false,
		});
	});

	it('names an asset’s invoice made or taken back since it was prepared', async () => {
		const { service } = build({
			drafts: [draft('gsr_1', { summary: [{ table: '4A', taxable: 1 }] as never })],
			assetPapers: [
				{ kind: 'invoice', number: 'AS/1', issuedAt: '2026-11-29T06:00:00.000Z', cancelledAt: null },
				{ kind: 'creditNote', number: 'AS/N1', issuedAt: '2026-11-01T06:00:00.000Z', cancelledAt: null },
			],
		});
		expect(await service.changes('gsr_1')).toMatchObject({
			changed: true,
			documents: [{ number: 'AS/1', kind: 'invoice', change: 'issued' }],
		});
	});

	it('offers the grounds credit can be taken back on in the return’s month, from the rules', async () => {
		const { service } = build();
		const { grounds } = await service.reversalGrounds({ month: '2026-11' });
		expect(grounds.length).toBeGreaterThan(0);
		expect(grounds).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'mistake' })]));
	});
});

describe('checking and approving a return (G4)', () => {
	it('opens a draft, and refuses one that doesn’t exist', async () => {
		const { service } = build({ drafts: [draft('gsr_1')] });
		expect((await service.get('gsr_1')).id).toBe('gsr_1');
		const missing = service.get('gsr_9');
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(missing).rejects.toMatchObject(refusal('gst_draft_not_found'));
	});

	it('the accountant checks a prepared draft, once', async () => {
		// Round 4 G4a: Accountant checked compares with the books too, so the draft holds what they give now.
		const fresh = await build().service.prepare(prepare(), accountant, now);
		const { service } = build({ drafts: [draft('gsr_1', { summary: fresh.summary, portal: fresh.portal })] });
		expect(await service.step('gsr_1', { to: 'checked', version: 0 }, accountant, now)).toMatchObject({
			status: 'checked',
			checkedBy: 'adm_acc',
			checkedAt: at,
			version: 1,
		});
		await expect(service.step('gsr_1', { to: 'checked', version: 1 }, accountant, now)).rejects.toMatchObject(
			refusal('gst_return_wrong_step'),
		);
	});

	it('approves only a checked draft, only by someone who may approve returns, and only with nothing to fix', async () => {
		const prepared = build({ drafts: [draft('gsr_1')] });
		await expect(prepared.service.step('gsr_1', { to: 'approved', version: 0 }, ca, now)).rejects.toMatchObject(
			refusal('gst_return_wrong_step'),
		);
		// Copy check 6: Approve compares with the books, so the checked draft holds what the books give now.
		const fresh = await build().service.prepare(prepare(), accountant, now);
		const checked = build({
			drafts: [draft('gsr_1', { status: 'checked', summary: fresh.summary, portal: fresh.portal })],
		});
		await expect(
			checked.service.step('gsr_1', { to: 'approved', version: 0 }, accountant, now),
		).rejects.toMatchObject(refusal('gst_return_approver_only'));
		await expect(
			checked.service.step('gsr_1', { to: 'approved', version: 0 }, undefined, now),
		).rejects.toMatchObject(refusal('gst_return_approver_only'));
		const withProblems = build({
			drafts: [
				draft('gsr_1', {
					status: 'checked',
					problems: [{ table: '12', problem: 'hsn_digits', document: '5007' }],
				}),
			],
		});
		await expect(withProblems.service.step('gsr_1', { to: 'approved', version: 0 }, ca)).rejects.toMatchObject(
			refusal('gst_return_has_problems'),
		);
		// A return approved while its month runs would miss the sales still to come, and can't be prepared again.
		await expect(checked.service.step('gsr_1', { to: 'approved', version: 0 }, ca, now)).rejects.toMatchObject(
			refusal('gst_period_not_over:2026-11'),
		);
		expect(await checked.service.step('gsr_1', { to: 'approved', version: 0 }, ca, afterMonth)).toMatchObject({
			status: 'approved',
			approvedBy: 'adm_ca',
			approvedAt: afterMonth.toISOString(),
			version: 1,
		});
	});

	it('says someone saved first, and passes on any other failure to save', async () => {
		const fresh = await build().service.prepare(prepare(), accountant, now);
		const figures = { summary: fresh.summary, portal: fresh.portal };
		const stale = build({ drafts: [draft('gsr_1', { version: 2, ...figures })] });
		const changed = stale.service.step('gsr_1', { to: 'checked', version: 1 }, accountant, now);
		await expect(changed).rejects.toBeInstanceOf(ConflictException);
		await expect(changed).rejects.toMatchObject(refusal('gst_draft_changed'));
		const diskFull = new Error('disk full');
		await expect(
			build({ drafts: [draft('gsr_1', figures)], saveFails: diskFull }).service.step(
				'gsr_1',
				{ to: 'checked', version: 0 },
				accountant,
				now,
			),
		).rejects.toBe(diskFull);
		const odd = { code: 'not an error' };
		await expect(build({ saveFails: odd }).service.prepare(prepare(), accountant, now)).rejects.toBe(odd);
	});
});

describe('the returns calendar (G3)', () => {
	const calendarOf = (
		chip: 'due' | 'filed' | 'all',
		options: Parameters<typeof build>[0] = {},
		registration = 'reg_qrmp',
	) => build(options).service.calendar({ gstRegistrationId: registration, chip }, new Date('2026-11-27T20:00:00Z'));

	const options = {
		drafts: [
			draft('gsr_sep', { gstRegistrationId: 'reg_qrmp', month: '2026-09', status: 'checked' }),
			draft('gsr_jun3b', { gstRegistrationId: 'reg_qrmp', returnType: 'GSTR-3B', month: '2026-06' }),
		],
		filings: [
			{ gstRegistrationId: 'reg_qrmp', returnType: 'GSTR-1', month: '2026-06', arn: 'AA1907261234567' },
			{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-05', arn: 'AA1906261234567' },
		],
	};

	it('names a return kept with an ARN the portal never gives, whichever returns are shown (SA-28)', async () => {
		const filings = [
			...options.filings,
			{ gstRegistrationId: 'reg_qrmp', returnType: 'GSTR-3B', month: '2026-06', arn: 'on paper' },
			{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-06', arn: '?' },
		];
		const wrong = [{ returnType: 'GSTR-3B', month: '2026-06', arn: 'on paper' }];
		expect((await calendarOf('due', { filings })).wrongArns).toEqual(wrong);
		const filed = await calendarOf('filed', { filings });
		expect(filed.wrongArns).toEqual(wrong);
		// It is still a filed return, with the ARN as kept.
		expect(filed.rows.map((r) => [r.returnType, r.arn])).toContainEqual(['GSTR-3B', 'on paper']);
		expect((await calendarOf('all', options)).wrongArns).toEqual([]);
	});

	it('shows a GSTR-9 marked filed with its ARN, by its year’s last month and its own GSTIN (audit 2 C-07)', async () => {
		const gstr9 = (gstRegistrationId: string, month: string, returnType = 'GSTR-9') => ({
			gstRegistrationId,
			returnType,
			month,
			arn: 'AA1912269999999',
		});
		const { rows } = await calendarOf('all', {
			filings: [gstr9('reg_tr', '2026-03'), gstr9('reg_qrmp', '2026-02'), gstr9('reg_qrmp', '2026-03', 'GSTR-4')],
		});
		expect(rows.find((r) => r.returnType === 'GSTR-9')).toMatchObject({ status: 'not_started', arn: null });
		const filed = await calendarOf('all', { filings: [gstr9('reg_qrmp', '2026-03')] });
		expect(filed.rows.find((r) => r.returnType === 'GSTR-9')).toMatchObject({
			period: '2025-26',
			status: 'filed',
			arn: 'AA1912269999999',
		});
	});

	it('lists the 12 months before this one in India, newest due first, with each return where it stands', async () => {
		// 01:30 on 28 Nov in India: November is this month, so November 2025 to October 2026 are looked at; terms start in January.
		const all = await calendarOf('all', options);
		expect(all.gstin).toBe(GSTIN);
		expect(all.rows.map((r) => [r.returnType, r.period, r.dueOn, r.status, r.arn, r.draftId])).toEqual([
			// March has an annual return under the January terms.
			['GSTR-9', '2025-26', '2026-12-31', 'not_started', null, null],
			// QRMP from July: only September, the quarter's end; West Bengal's GSTR-3B is due on the 24th.
			['GSTR-3B', '2026-09', '2026-10-24', 'not_started', null, null],
			['GSTR-1', '2026-09', '2026-10-13', 'checked', null, 'gsr_sep'],
			['GSTR-3B', '2026-06', '2026-07-20', 'prepared', null, 'gsr_jun3b'],
			['GSTR-1', '2026-06', '2026-07-11', 'filed', 'AA1907261234567', null],
			['GSTR-3B', '2026-05', '2026-06-20', 'not_started', null, null],
			['GSTR-1', '2026-05', '2026-06-11', 'not_started', null, null],
			['GSTR-3B', '2026-04', '2026-05-20', 'not_started', null, null],
			['GSTR-1', '2026-04', '2026-05-11', 'not_started', null, null],
			['GSTR-3B', '2026-03', '2026-04-20', 'not_started', null, null],
			['GSTR-1', '2026-03', '2026-04-11', 'not_started', null, null],
			['GSTR-3B', '2026-02', '2026-03-20', 'not_started', null, null],
			['GSTR-1', '2026-02', '2026-03-11', 'not_started', null, null],
			['GSTR-3B', '2026-01', '2026-02-20', 'not_started', null, null],
			['GSTR-1', '2026-01', '2026-02-11', 'not_started', null, null],
		]);
		expect(all.counts).toEqual({ due: 14, filed: 1, all: 15 });
	});

	it('shows the filed returns, or the ones still due', async () => {
		const filed = await calendarOf('filed', options);
		expect(filed.rows.map((r) => [r.returnType, r.period])).toEqual([['GSTR-1', '2026-06']]);
		const due = await calendarOf('due', options);
		expect(due.rows).toHaveLength(14);
		expect(due.rows.every((r) => r.status !== 'filed')).toBe(true);
	});

	it('reads the due-date rule set installed on the day in India, and refuses when none is installed', async () => {
		const { service, templates } = build();
		await service.calendar({ gstRegistrationId: 'reg_qrmp', chip: 'all' }, new Date('2026-11-27T20:00:00Z'));
		expect(templates.ruleSetEntries).toHaveBeenCalledWith('RS-DUE', '2026-11-28');
		const none = calendarOf('all', { rules: [] });
		await expect(none).rejects.toBeInstanceOf(BadRequestException);
		await expect(none).rejects.toMatchObject(refusal('gst_due_dates_not_installed'));
	});

	it('leaves out the annual return when no rule gives its date', async () => {
		const noAnnual = DUE_DATES.entries.filter((entry) => entry.due?.returnType !== 'GSTR-9');
		const all = await calendarOf('all', { rules: noAnnual });
		expect(all.rows.map((r) => r.returnType)).not.toContain('GSTR-9');
		expect(all.counts).toEqual({ due: 14, filed: 0, all: 14 });
	});

	it('takes an extension for one month, and puts GSTR-1 first when both fall due the same day', async () => {
		// The CA extends May's GSTR-1 to 20 June, the day its GSTR-3B is due.
		const extended = [
			...DUE_DATES.entries,
			dueEntry('gstr1_may_extended', {
				returnType: 'GSTR-1',
				scheme: 'monthly',
				day: 20,
				monthsAfter: 1,
				states: ['19'],
				period: '2026-05',
			}),
		];
		const all = await calendarOf('all', { rules: extended });
		const may = all.rows.filter((r) => r.period === '2026-05');
		expect(may.map((r) => [r.returnType, r.dueOn])).toEqual([
			['GSTR-1', '2026-06-20'],
			['GSTR-3B', '2026-06-20'],
		]);
	});

	it('refuses a registration it doesn’t know, and reads today when no day is given', async () => {
		await expect(calendarOf('all', {}, 'reg_gone')).rejects.toMatchObject(refusal('gst_registration_unknown'));
		const today = await build().service.calendar({ gstRegistrationId: 'reg_wb', chip: 'all' });
		expect(today.rows.length).toBeGreaterThan(0);
	});
});

describe('the GST return routes', () => {
	it('hand each call to the service; reading needs accounts.index, preparing accounts.edit, a step accounts.post', () => {
		const returns = new Proxy(
			{},
			{
				get:
					(_t, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new GstReturnsController(returns as never);
		const query = { gstRegistrationId: 'reg_wb', chip: 'due' } as const;
		const body = prepare();
		const stepTo = { to: 'checked', version: 0 } as const;
		const outside = { gstRegistrationId: 'reg_wb', month: '2026-10' } as never;
		expect([
			c.calendar(query),
			c.prepare(body, accountant),
			c.prepare(body),
			c.get('gsr_1'),
			c.step('gsr_1', stepTo, ca),
			c.step('gsr_1', stepTo),
			c.filedOutside(outside, ca),
			c.reversalGrounds({ month: '2026-11' }),
		]).toEqual([
			['calendar', query],
			['prepare', body, accountant],
			['prepare', body, undefined],
			['view', 'gsr_1'],
			['step', 'gsr_1', stepTo, ca],
			['step', 'gsr_1', stepTo, undefined],
			['filedOutside', outside, ca],
			['reversalGrounds', { month: '2026-11' }],
		]);
		const perm = (m: keyof GstReturnsController) =>
			new Reflector().get(PERMISSIONS_KEY, GstReturnsController.prototype[m]);
		expect([perm('calendar'), perm('prepare'), perm('get'), perm('step')]).toEqual([
			['accounts.index'],
			['accounts.edit'],
			['accounts.index'],
			['accounts.post'],
		]);
		expect(Reflect.getMetadata('providers', GstModule)).toEqual([
			GstReturnTurns,
			GstReturnsService,
			GstSchemesService,
			CreditReturns,
			InputTaxDocuments,
			Gstr2bService,
			Gstr3bInputs,
			LateInputClaims,
			GstByMonthService,
			OpeningGstCredit,
			GstLocations,
			IssuedPapers,
			AssetSales,
			PaperMonths,
		]);
		expect(Reflect.getMetadata('controllers', GstModule)).toEqual([
			GstReturnsController,
			Gstr2bController,
			GstBillCreditController,
			GstByMonthController,
			GstRatesController,
			GstHsnRatesController,
		]);
		// Due dates come from the rule sets the templates library keeps.
		expect(Reflect.getMetadata('imports', GstModule)).toEqual([AccountsTemplatesModule, DateRulesModule]);
	});
});
