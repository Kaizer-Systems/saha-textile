import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Gstr2bImport } from '@saha-textile/contracts';
import {
	GST_LAW,
	GST_RETURN_RULES,
	LAW_YEARS,
	locationsUnder,
	normalizeBillNumber,
	type CreditByReturn,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { Gstr2bController } from '../src/gst/gstr2b.controller';
import { Gstr2bService } from '../src/gst/gstr2b.service';
import { dayChecks, dayRefusal } from './day-checks';
import { inputTaxDocuments } from './input-tax-documents';

/** GSTR-2B against our purchases (accounts brief G5): import, match to our bills, record what was done on IMS. */

const at = '2026-12-14T06:00:00.000Z';
const now = new Date(at);
const GSTIN = '19DBYPS6736R1ZZ';
const RANG = '27AAKFR1234M1Z2';
const BOSE = '24AAACB1111C1Z5';
const NADIA = '19AAACN2222D1Z9';
const refusal = (code: string) => ({ response: { message: code } });

const MONTHLY = [{ from: '2017-07-01', kind: 'regular', scheme: 'monthly' }];
const REGISTRATIONS: Record<string, unknown> = {
	reg_wb: { id: 'reg_wb', gstin: GSTIN, stateCode: '19', legalName: 'K.R. Marketing', terms: MONTHLY },
	reg_tr: { id: 'reg_tr', gstin: '16ABCDE1234F1Z5', stateCode: '16', legalName: 'K.R. Marketing', terms: MONTHLY },
};
/** Audit V-02: the GSTIN's locations, by core `locationsUnder`. */
const placesOf = (all: unknown[]) => ({
	under: async (id: string) => ({ all, home: null, here: locationsUnder(id, all as never, null) }),
});
const LOCATIONS = [
	{
		id: 'loc_bar',
		active: true,
		warehouse: true,
		shipsOnline: true,
		createdAt: '2026-01-01',
		gstRegistrationId: 'reg_wb',
	},
	{
		id: 'loc_shop',
		active: true,
		warehouse: false,
		shipsOnline: false,
		createdAt: '2026-01-02',
		gstRegistrationId: 'reg_tr',
	},
];

/** A posted purchase bill, rupees as the books keep them. */
const entry = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	supplierId: 'sup_1',
	number: `PE/26-27/${id}`,
	itcClaimable: true,
	supplierGstin: RANG.toLowerCase(),
	supplierName: 'Rang Mahal',
	billNumber: 'RM/101',
	billDate: '2026-11-05',
	goodsReceivedOn: over['billDate'] ?? '2026-11-05',
	totals: { taxableINR: 100, igstINR: 5, cgstINR: 0, sgstINR: 0, totalINR: 105 },
	...over,
});
const ENTRIES = [
	// In 2B with the same amounts.
	entry('pe_match'),
	// In 2B for less tax than our bill.
	entry('pe_diff', {
		supplierGstin: BOSE,
		supplierName: 'Bose Weavers',
		billNumber: 'BW-77',
		totals: { taxableINR: 200, igstINR: 10, cgstINR: 0, sgstINR: 0, totalINR: 210 },
	}),
	// Not in 2B yet, and unnumbered.
	entry('pe_books', {
		number: null,
		supplierGstin: NADIA,
		supplierName: 'Nadia Weavers',
		billNumber: 'NW/5',
		totals: { taxableINR: 100, igstINR: 0, cgstINR: 2.5, sgstINR: 2.5, totalINR: 105 },
	}),
	// None of these is looked for in 2B.
	entry('pe_no_credit', { itcClaimable: false, billNumber: 'X1' }),
	entry('pe_no_gstin', { supplierGstin: null, billNumber: 'X2' }),
	entry('pe_too_old', { billDate: '2024-03-10', billNumber: 'X3' }),
	entry('pe_no_tax', {
		billNumber: 'X4',
		totals: { taxableINR: 100, igstINR: 0, cgstINR: 0, sgstINR: 0, totalINR: 100 },
	}),
	// Found in October's 2B already.
	entry('pe_seen', {
		supplierGstin: NADIA,
		supplierName: 'Nadia Weavers',
		billNumber: 'NW/4',
		billDate: '2026-10-05',
	}),
];

/** The 2B file as the portal gives it, rupees, `dd-mm-yyyy` days. */
const twoBFile = (over: Record<string, unknown> = {}, docdata: Record<string, unknown> = {}) => ({
	data: {
		gstin: GSTIN,
		rtnprd: '112026',
		gendt: '14-12-2026',
		docdata: {
			b2b: [
				{
					ctin: RANG,
					trdnm: 'Rang Mahal',
					supprd: '112026',
					supfildt: '11-12-2026',
					inv: [{ inum: 'RM/101', dt: '05-11-2026', txval: 100, igst: 5, cgst: 0, sgst: 0, itcavl: 'Y' }],
				},
				{
					ctin: BOSE,
					trdnm: 'Bose Weavers',
					inv: [
						{ inum: 'BW-77', dt: '07-11-2026', txval: 200, igst: 8, cgst: 0, sgst: 0 },
						// Entered by the supplier, not yet by us.
						{ inum: 'BW-80', dt: '20-11-2026', txval: 50, igst: 2.5, cgst: 0, sgst: 0 },
					],
				},
			],
			cdnr: [
				{
					ctin: RANG,
					trdnm: 'Rang Mahal',
					nt: [{ ntnum: 'CN-9', typ: 'C', dt: '25-11-2026', txval: 20, igst: 1 }],
				},
			],
			...docdata,
		},
		...over,
	},
});
const KEY = {
	rang: `${RANG}|invoice|${normalizeBillNumber('RM/101')}`,
	bose: `${BOSE}|invoice|${normalizeBillNumber('BW-77')}`,
	bose80: `${BOSE}|invoice|${normalizeBillNumber('BW-80')}`,
	note: `${RANG}|credit|${normalizeBillNumber('CN-9')}`,
};

const NADIA_NOTE = `${NADIA}|credit|${normalizeBillNumber('NW/5')}`;
/** October's 2B: Nadia's NW/4 was in it; a note and a later month's file never hide a bill. */
const october: Gstr2bImport = {
	id: 'g2b_oct',
	gstRegistrationId: 'reg_wb',
	gstin: GSTIN,
	month: '2026-10',
	generatedOn: '2026-11-14',
	lines: [
		{
			key: `${NADIA}|invoice|${normalizeBillNumber('NW/4')}`,
			kind: 'invoice',
			supplierGstin: NADIA,
			supplierName: 'Nadia Weavers',
			number: 'NW/4',
			date: '2026-10-30',
			supplierPeriod: '2026-10',
			filedOn: '2026-11-11',
			taxable: 10_000,
			igst: 500,
			cgst: 0,
			sgst: 0,
			reverseCharge: false,
			itcAvailable: true,
			reason: null,
		},
		{
			key: `${NADIA}|credit|${normalizeBillNumber('NW/5')}`,
			kind: 'credit',
			supplierGstin: NADIA,
			supplierName: 'Nadia Weavers',
			number: 'NW/5',
			date: '2026-10-30',
			supplierPeriod: '2026-10',
			filedOn: '2026-11-11',
			taxable: 100,
			igst: 5,
			cgst: 0,
			sgst: 0,
			reverseCharge: false,
			itcAvailable: true,
			reason: null,
		},
	],
	notRead: [],
	// Its note was accepted and is on none of our bills: answered, so no later month asks about it.
	decisions: { [NADIA_NOTE]: 'accept' },
	noteBills: { [NADIA_NOTE]: null },
	importedBy: null,
	importedByName: '',
	importedAt: '2026-11-15T06:00:00.000Z',
	version: 0,
};

const ADMINS: Record<string, unknown> = {
	adm_acc: { displayName: 'Sudip Ghosh', email: 'sudip@saha-textile.test', username: 'sudip' },
	adm_ca: { displayName: '', email: 'ca@saha-textile.test', username: 'ca' },
	adm_rina: { displayName: null, email: null, username: 'rina' },
	adm_blank: { displayName: '', email: '', username: '' },
};
const person = (userId: string) => ({ userId, permissions: ['accounts.edit'] }) as never;

function build(
	options: {
		imports?: Gstr2bImport[];
		filings?: unknown[];
		locations?: unknown[];
		saveFails?: unknown;
		entries?: unknown[];
		branches?: unknown[];
		expenseBills?: unknown[];
		returns?: Record<string, unknown[]>;
		registrations?: Record<string, unknown>;
		/** What the GSTIN's approved GSTR-3Bs claimed. */
		credits?: CreditByReturn[];
		/** With the portal's own rules for a supplier's note (RS-GST-RETURNS). */
		portalRules?: boolean;
	} = {},
) {
	const store = new Map((options.imports ?? [october]).map((doc) => [`${doc.gstRegistrationId}|${doc.month}`, doc]));
	const imports = {
		find: async (registrationId: string, month: string) => store.get(`${registrationId}|${month}`) ?? null,
		listForRegistration: async (registrationId: string) =>
			[...store.values()].filter((doc) => doc.gstRegistrationId === registrationId),
		save: vi.fn(async (doc: Gstr2bImport, expectedVersion: number | null) => {
			if (options.saveFails !== undefined) throw options.saveFails;
			const saved = { ...doc, version: expectedVersion === null ? 0 : expectedVersion + 1 };
			store.set(`${doc.gstRegistrationId}|${doc.month}`, saved);
			return saved;
		}),
	};
	const entries = {
		postedBetween: vi.fn(async (_from: string, _to: string, _orReceived?: boolean) => options.entries ?? ENTRIES),
	};
	const transfers = {
		branchInvoicesTo: vi.fn(async (_gstin: string, _from: string, _to: string) => options.branches ?? []),
	};
	const service = new Gstr2bService(
		imports as never,
		{ getRegistration: async (id: string) => (options.registrations ?? REGISTRATIONS)[id] ?? null } as never,
		entries as never,
		inputTaxDocuments({
			places: placesOf(options.locations ?? LOCATIONS),
			registration: (id) => (options.registrations ?? REGISTRATIONS)[id] ?? null,
			entries,
			expenseBills: { list: async () => options.expenseBills ?? [] },
			transfers,
		}),
		{ list: async () => options.filings ?? [] } as never,
		{
			findById: async (id: string) => {
				if (id === 'adm_down') throw new Error('people lookup down');
				return ADMINS[id] ?? null;
			},
		} as never,
		{ list: async () => options.expenseBills ?? [] } as never,
		{
			// Every return in the store, each tied to the entry it was keyed by; the service keeps its own entries'.
			forSupplier: async (_supplierId: string) =>
				Object.entries(options.returns ?? {}).flatMap(([purchaseEntryId, list]) =>
					list.map((ret) => ({ ...(ret as object), purchaseEntryId })),
				),
		} as never,
		{
			ruleSetEntries: async (code: string) =>
				options.portalRules && code === 'RS-GST-RETURNS'
					? [...GST_RETURN_RULES.entries]
					: [...GST_LAW.entries, ...LAW_YEARS.entries],
		} as never,
		{ of: async () => options.credits ?? [] },
		dayChecks(),
	);
	return { service, imports, entries, store, transfers };
}

const query = (over: Record<string, unknown> = {}) =>
	({ gstRegistrationId: 'reg_wb', month: '2026-11', chip: 'all', ...over }) as never;

describe('our bills that may show in a month’s 2B (G5)', () => {
	it('takes posted bills with credit and tax, from a supplier with a GSTIN, within the time limit, not seen before', async () => {
		const { service, entries } = build();
		const bills = await service.booksBills('reg_wb', '2026-11');
		// As far back as credit may still be claimed in November 2026: 2025-26's bills, to 30 November 2026 (RS-GST).
		expect(entries.postedBetween).toHaveBeenCalledWith('2025-04-01', '2026-11-30', true);
		expect(bills).toEqual([
			{
				entryId: 'pe_match',
				entryNumber: 'PE/26-27/pe_match',
				supplierGstin: RANG,
				supplierName: 'Rang Mahal',
				billNumber: 'RM/101',
				billDate: '2026-11-05',
				creditFrom: '2026-11-05',
				taxable: 10_000,
				igst: 500,
				cgst: 0,
				sgst: 0,
			},
			expect.objectContaining({ entryId: 'pe_diff', taxable: 20_000, igst: 1_000 }),
			expect.objectContaining({ entryId: 'pe_books', entryNumber: '', cgst: 250, sgst: 250 }),
		]);
	});

	it('looks for a last-year bill until the last return that can claim it: October monthly, July–September quarterly, or before the GSTR-9 (audit 2 C-07)', async () => {
		// A bill of 10 December 2025: s.16(4) (RS-GST) ends its credit on 30 November 2026.
		const entries = [entry('pe_old', { billDate: '2025-12-10', billNumber: 'OLD/1' })];
		const found = async (month: string, over: Parameters<typeof build>[0] = {}) =>
			(await build({ entries, imports: [], ...over }).service.booksBills('reg_wb', month)).map((b) => b.entryId);
		expect(await found('2026-10')).toEqual(['pe_old']);
		expect(await found('2026-11')).toEqual([]);
		const quarterly = {
			...REGISTRATIONS,
			reg_wb: { ...(REGISTRATIONS['reg_wb'] as object), terms: [{ from: '2017-07-01', scheme: 'qrmp' }] },
		};
		expect(await found('2026-09', { registrations: quarterly })).toEqual(['pe_old']);
		expect(await found('2026-10', { registrations: quarterly })).toEqual([]);
		// The 2025-26 GSTR-9 filed on 15 October 2026 ends it then: September's return is the last.
		const gstr9 = { gstRegistrationId: 'reg_wb', returnType: 'GSTR-9', month: '2026-03', filedOn: '2026-10-15' };
		expect(await found('2026-09', { filings: [gstr9] })).toEqual(['pe_old']);
		expect(await found('2026-10', { filings: [gstr9] })).toEqual([]);
	});

	it('has none for a GSTIN that isn’t the stock location’s, or when there is no stock location', async () => {
		expect(await build().service.booksBills('reg_tr', '2026-11')).toEqual([]);
		expect(await build({ locations: [] }).service.booksBills('reg_wb', '2026-11')).toEqual([]);
	});

	it('looks only at earlier months’ 2B for bills already found', async () => {
		const { service } = build({ imports: [{ ...october, month: '2026-12' }] });
		expect((await service.booksBills('reg_wb', '2026-11')).map((b) => b.entryId)).toContain('pe_seen');
	});

	it('keeps a bill open whose line an earlier 2B recorded as kept pending or rejected on the portal (audit 2 C-15)', async () => {
		const pending = { ...october, decisions: { [october.lines[0]!.key]: 'pending' as const } };
		expect(
			(await build({ imports: [pending] }).service.booksBills('reg_wb', '2026-11')).map((b) => b.entryId),
		).toContain('pe_seen');
		// Rejected: the supplier amends it, and the amended record in a later 2B finds the same bill.
		const rejected = { ...october, decisions: { [october.lines[0]!.key]: 'reject' as const } };
		expect(
			(await build({ imports: [rejected] }).service.booksBills('reg_wb', '2026-11')).map((b) => b.entryId),
		).toContain('pe_seen');
		const accepted = { ...october, decisions: { [october.lines[0]!.key]: 'accept' as const } };
		expect(
			(await build({ imports: [accepted] }).service.booksBills('reg_wb', '2026-11')).map((b) => b.entryId),
		).not.toContain('pe_seen');
	});

	it('takes a purchase at the GSTIN of the location it was received at (audit 2 A-04)', async () => {
		const entries = [
			entry('pe_agartala', { locationId: 'loc_shop' }),
			entry('pe_barasat', { locationId: 'loc_bar' }),
		];
		expect((await build({ entries }).service.booksBills('reg_tr', '2026-11')).map((b) => b.entryId)).toEqual([
			'pe_agartala',
		]);
		expect((await build({ entries }).service.booksBills('reg_wb', '2026-11')).map((b) => b.entryId)).toEqual([
			'pe_barasat',
		]);
		// With no location that holds stock, an entry from before "Received at" counts nowhere.
		const shops = [{ ...LOCATIONS[1], gstRegistrationId: 'reg_wb' }];
		expect(await build({ locations: shops }).service.booksBills('reg_wb', '2026-11')).toEqual([]);
	});

	it('takes a branch invoice to the GSTIN once its goods arrived, with the tax on what arrived (audit V-16)', async () => {
		const branch = (id: string, over: Record<string, unknown> = {}) => ({
			id,
			number: `TR/25-26/${id}`,
			valueINR: 7_376,
			shortValueINR: 0,
			timeline: [
				{ status: 'in_transit', at: '2026-11-02T05:00:00.000Z' },
				{ status: 'received', at: '2026-11-05T05:00:00.000Z' },
			],
			branchInvoice: {
				number: 'TI/26-27/000001',
				date: '2026-11-02',
				fromGstin: GSTIN.toLowerCase(),
				toGstin: '16ABCDE1234F1Z5',
				taxableINR: 7_376,
				igstINR: 368.8,
				cgstINR: 0,
				sgstINR: 0,
			},
			...over,
		});
		const branches = [
			branch('t1'),
			// A quarter short on arrival: three quarters of the tax, as the receipt booked it.
			branch('t2', {
				shortValueINR: 1_844,
				timeline: [{ status: 'received_short', at: '2026-11-20T05:00:00.000Z' }],
				branchInvoice: { ...branch('t').branchInvoice, number: 'TI/26-27/000002' },
			}),
			// Still on the way, or come in after the month ended (31 Dec, IST): not yet.
			branch('t3', { timeline: [{ status: 'in_transit', at: '2026-11-25T05:00:00.000Z' }] }),
			branch('t4', { timeline: [{ status: 'received', at: '2026-11-30T19:00:00.000Z' }] }),
			// A transfer with nothing sent: no tax.
			branch('t5', { valueINR: 0, branchInvoice: { ...branch('t').branchInvoice, number: 'TI/26-27/000005' } }),
		];
		const { service, transfers } = build({ entries: [], branches });
		const bills = await service.booksBills('reg_tr', '2026-11');
		expect(transfers.branchInvoicesTo).toHaveBeenCalledWith('16ABCDE1234F1Z5', '2025-04-01', '2026-11-30');
		expect(bills).toEqual([
			{
				entryId: 't1',
				entryNumber: 'TR/25-26/t1',
				supplierGstin: GSTIN,
				supplierName: 'K.R. Marketing',
				billNumber: 'TI/26-27/000001',
				billDate: '2026-11-02',
				creditFrom: '2026-11-05',
				taxable: 737_600,
				igst: 36_880,
				cgst: 0,
				sgst: 0,
			},
			expect.objectContaining({ entryId: 't2', igst: 27_660 }),
			expect.objectContaining({ entryId: 't5', igst: 0 }),
		]);
		// Matched to the sender's GSTR-1 line in Tripura's 2B and accepted, it is 4(A)(5)'s credit.
		const file = twoBFile(
			{ gstin: '16ABCDE1234F1Z5' },
			{
				b2b: [
					{
						ctin: GSTIN,
						trdnm: 'K.R. Marketing',
						inv: [
							{ inum: 'TI/26-27/000001', dt: '02-11-2026', txval: 7_376, igst: 368.8, cgst: 0, sgst: 0 },
						],
					},
				],
				cdnr: [],
			},
		);
		const view = await service.import({ gstRegistrationId: 'reg_tr', file }, person('adm_acc'), now);
		expect(view.counts).toMatchObject({ matched: 1 });
		expect(view.claim).toEqual({ igst: 36_880, cgst: 0, sgst: 0 });
		// A registration no longer found has no branch invoices.
		expect(
			await build({
				entries: [],
				branches,
				locations: [{ ...LOCATIONS[1], gstRegistrationId: 'reg_gone' }],
			}).service.booksBills('reg_gone', '2026-11'),
		).toEqual([]);
	});
});

describe('a bill whose goods came in a later month (s.16(2)(b))', () => {
	/** Bill of 5 November, its goods in on 3 December; its supplier reports it in November's 2B. */
	const books = () =>
		build({ imports: [], entries: [entry('pe_wait', { goodsReceivedOn: '2026-12-03' })], returns: {} });
	const rangOnly = () => twoBFile({}, { b2b: [twoBFile().data.docdata.b2b[0]], cdnr: [] });
	const file = { gstRegistrationId: 'reg_wb', file: rangOnly() };
	const write = (action: 'accept' | 'pending' | 'reject', version: number) =>
		({ gstRegistrationId: 'reg_wb', month: '2026-11', key: KEY.rang, action, version }) as never;

	it('waits in November with the day it opens, and is December’s credit', async () => {
		const { service } = books();
		const november = await service.import(file, person('adm_acc'), now);
		expect(november.rows).toMatchObject([
			{ result: 'matched', entryId: 'pe_wait', action: 'pending', creditFrom: '2026-12-03' },
		]);
		expect(november.claim).toEqual({ igst: 0, cgst: 0, sgst: 0 });
		expect(await service.booksBills('reg_wb', '2026-11')).toEqual([]);
		expect((await service.booksBills('reg_wb', '2026-12')).map(({ entryId }) => entryId)).toEqual(['pe_wait']);
		const december = await service.view(query({ month: '2026-12' }));
		expect(december.rows).toMatchObject([
			{ entryId: 'pe_wait', action: 'accept', creditFrom: null, fromMonth: '2026-11' },
		]);
		expect(december.claim).toEqual({ igst: 500, cgst: 0, sgst: 0 });
	});

	it('can’t be accepted in November; it may be rejected or kept pending', async () => {
		const { service, imports } = books();
		const { version } = await service.import(file, person('adm_acc'), now);
		imports.save.mockClear();
		await expect(service.decide(write('accept', version))).rejects.toMatchObject(refusal('gstr2b_goods_later'));
		expect(imports.save).not.toHaveBeenCalled();
		const rejected = await service.decide(write('reject', version));
		expect(rejected.rows).toMatchObject([{ action: 'reject' }]);
		const pending = await service.decide(write('pending', rejected.version));
		expect(pending.rows).toMatchObject([{ action: 'pending' }]);
	});
});

describe('the month’s 2B against our bills (G5)', () => {
	it('shows only our bills before 2B is imported', async () => {
		const view = await build().service.view(query());
		expect(view).toMatchObject({
			gstin: GSTIN,
			month: '2026-11',
			importId: null,
			importedAt: null,
			importedByName: '',
			generatedOn: null,
			notRead: [],
			claim: { igst: 0, cgst: 0, sgst: 0 },
			locked: false,
			version: 0,
		});
		expect(view.rows.map((r) => [r.result, r.entryId])).toEqual([
			['only_books', 'pe_match'],
			['only_books', 'pe_diff'],
			['only_books', 'pe_books'],
		]);
		await expect(build().service.view(query({ gstRegistrationId: 'reg_gone' }))).rejects.toBeInstanceOf(
			NotFoundException,
		);
	});

	it('imports the file, matches every line, counts each result and works out the credit 3B may claim', async () => {
		const { service, imports } = build();
		const view = await service.import({ gstRegistrationId: 'reg_wb', file: twoBFile() }, person('adm_acc'), now);
		expect(imports.save).toHaveBeenCalledWith(expect.objectContaining({ importedBy: 'adm_acc' }), null);
		expect(view).toMatchObject({
			importedAt: at,
			importedByName: 'Sudip Ghosh',
			generatedOn: '2026-12-14',
			counts: { all: 5, matched: 1, different: 1, only_2b: 1, only_books: 1, note: 1 },
			version: 0,
			locked: false,
		});
		expect(view.importId).toMatch(/^g2b_/);
		expect(view.rows.map((r) => [r.key, r.result, r.action])).toEqual([
			[KEY.rang, 'matched', 'accept'],
			[KEY.bose, 'different', 'pending'],
			[KEY.bose80, 'only_2b', 'pending'],
			[KEY.note, 'note', 'pending'],
			['books|pe_books', 'only_books', 'held'],
		]);
		// The matched bill's credit; the supplier's note is on no bill our books name, so it waits for an answer.
		expect(view.claim).toEqual({ igst: 500, cgst: 0, sgst: 0 });
		const different = await service.view(query({ chip: 'different' }));
		expect(different.rows.map((r) => r.key)).toEqual([KEY.bose]);
		expect(different.counts.all).toBe(5);
	});

	it('locks the month once its GSTR-3B is filed, and only then', async () => {
		const filings = [
			{ gstRegistrationId: 'reg_tr', returnType: 'GSTR-3B', month: '2026-11' },
			{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-1', month: '2026-11' },
			{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-10' },
		];
		expect((await build({ filings }).service.view(query())).locked).toBe(false);
		const filed = [...filings, { gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-11' }];
		expect((await build({ filings: filed }).service.view(query())).locked).toBe(true);
	});
});

describe('importing the 2B file (G5)', () => {
	const importAs = (service: Gstr2bService, file: unknown, principal: unknown = person('adm_acc')) =>
		service.import({ gstRegistrationId: 'reg_wb', file } as never, principal as never, now);

	it('refuses a file it can’t read, a document without a number, another GSTIN’s file and a filed month', async () => {
		const { service } = build({
			filings: [{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-11' }],
		});
		const unreadable = importAs(service, { data: { gstin: GSTIN } });
		await expect(unreadable).rejects.toBeInstanceOf(BadRequestException);
		await expect(unreadable).rejects.toMatchObject(refusal('gstr2b_file_unreadable'));
		await expect(
			importAs(service, twoBFile({}, { b2b: [{ ctin: RANG, inv: [{ dt: '05-11-2026', txval: 1 }] }] })),
		).rejects.toMatchObject(refusal('gstr2b_line_unreadable'));
		// An amount that says no number is never taken for nil: the document is named, and nothing is kept.
		const noNumber = { b2b: [{ ctin: RANG, inv: [{ inum: 'RS/118', dt: '05-11-2026', txval: 100, igst: '5%' }] }] };
		await expect(importAs(service, twoBFile({}, noNumber))).rejects.toMatchObject({
			response: {
				issues: [
					{ code: 'gst_paper_amount_unreadable', params: { number: 'RS/118', supplier: expect.any(String) } },
				],
			},
		});
		await expect(importAs(service, twoBFile({ gstin: '16ABCDE1234F1Z5' }))).rejects.toMatchObject(
			refusal('gstr2b_other_gstin'),
		);
		await expect(importAs(service, twoBFile())).rejects.toMatchObject(refusal('gstr2b_month_filed'));
		await expect(
			service.import({ gstRegistrationId: 'reg_gone', file: twoBFile() }, undefined, now),
		).rejects.toBeInstanceOf(NotFoundException);
	});

	it('reads the file of a month that is over, one of before the books too: a bill in it may have goods that came since', async () => {
		const { service, store } = build({ imports: [] });
		// `now` is in December: its own 2B isn't made yet.
		for (const [rtnprd, month] of [
			['122026', '2026-12'],
			['112027', '2027-11'],
		] as const) {
			await expect(importAs(service, twoBFile({ rtnprd }))).rejects.toMatchObject(dayRefusal('date_not_ended'));
			expect(store.has(`reg_wb|${month}`)).toBe(false);
		}
		await importAs(service, twoBFile({ rtnprd: '032020' }));
		expect(store.has('reg_wb|2020-03')).toBe(true);
	});

	it('imports again over the same month, keeping what was recorded for lines still in the file', async () => {
		const november: Gstr2bImport = {
			...october,
			id: 'g2b_nov',
			month: '2026-11',
			lines: [],
			decisions: { [KEY.bose]: 'accept', 'GONE|invoice|1': 'reject' },
			version: 2,
		};
		const { service, imports } = build({ imports: [october, november] });
		// No one signed in: imported by nobody.
		const view = await service.import({ gstRegistrationId: 'reg_wb', file: twoBFile() }, undefined, now);
		expect(imports.save).toHaveBeenCalledWith(
			expect.objectContaining({
				id: 'g2b_nov',
				decisions: { [KEY.bose]: 'accept' },
				importedBy: null,
				importedByName: '',
			}),
			2,
		);
		expect(view.version).toBe(3);
		expect(view.rows.find((r) => r.key === KEY.bose)?.action).toBe('accept');
	});

	it('names who imported it: display name, email, username, else the user id', async () => {
		const names: [string, string][] = [
			['adm_ca', 'ca@saha-textile.test'],
			['adm_rina', 'rina'],
			['adm_blank', 'adm_blank'],
			['adm_gone', 'adm_gone'],
			['adm_down', 'adm_down'],
		];
		for (const [userId, name] of names)
			expect((await importAs(build().service, twoBFile(), person(userId))).importedByName).toBe(name);
	});

	it('says someone saved first when the save lost a race, and passes on any other failure', async () => {
		for (const message of ['gstr2b_changed', 'gstr2b_exists']) {
			const raced = importAs(build({ saveFails: new Error(message) }).service, twoBFile());
			await expect(raced).rejects.toBeInstanceOf(ConflictException);
			await expect(raced).rejects.toMatchObject(refusal('gstr2b_changed'));
		}
		const diskFull = new Error('disk full');
		await expect(importAs(build({ saveFails: diskFull }).service, twoBFile())).rejects.toBe(diskFull);
		const odd = { code: 'not an error' };
		await expect(importAs(build({ saveFails: odd }).service, twoBFile())).rejects.toBe(odd);
	});
});

describe('recording what was done on the portal for a line (G5)', () => {
	const decide = (service: Gstr2bService, over: Record<string, unknown> = {}) =>
		service.decide({
			gstRegistrationId: 'reg_wb',
			month: '2026-11',
			key: KEY.bose,
			action: 'reject',
			version: 0,
			...over,
		} as never);

	it('records it over the version read and shows the month again', async () => {
		const { service, imports } = build();
		await service.import({ gstRegistrationId: 'reg_wb', file: twoBFile() }, person('adm_acc'), now);
		const view = await decide(service);
		expect(imports.save).toHaveBeenLastCalledWith(
			expect.objectContaining({ decisions: { [KEY.bose]: 'reject' } }),
			0,
		);
		expect(view.rows.find((r) => r.key === KEY.bose)?.action).toBe('reject');
		expect(view.version).toBe(1);
	});

	it('refuses before 2B is imported, once the month is filed, and for a line 2B doesn’t have', async () => {
		await expect(decide(build().service)).rejects.toMatchObject(refusal('gstr2b_not_imported'));
		const { service } = build();
		await service.import({ gstRegistrationId: 'reg_wb', file: twoBFile() }, person('adm_acc'), now);
		await expect(decide(service, { key: 'NOPE|invoice|1' })).rejects.toMatchObject(refusal('gstr2b_line_unknown'));
		const filed = build({
			imports: [{ ...october, month: '2026-11' }],
			filings: [{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-11' }],
		});
		await expect(decide(filed.service)).rejects.toMatchObject(refusal('gstr2b_month_filed'));
		await expect(decide(build().service, { gstRegistrationId: 'reg_gone' })).rejects.toBeInstanceOf(
			NotFoundException,
		);
	});
});

describe('the 2B routes', () => {
	it('hand each call to the service; viewing needs accounts.index, importing and deciding accounts.edit', () => {
		const gstr2b = new Proxy(
			{},
			{
				get:
					(_t, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new Gstr2bController(gstr2b as never);
		const q = query();
		const body = { gstRegistrationId: 'reg_wb', file: twoBFile() };
		const decision = { gstRegistrationId: 'reg_wb', month: '2026-11', key: KEY.bose, action: 'accept', version: 0 };
		const p = person('adm_acc');
		expect([c.view(q), c.import(body, p), c.import(body), c.decide(decision as never)]).toEqual([
			['view', q],
			['import', body, p],
			['import', body, undefined],
			['decide', decision],
		]);
		const perm = (m: keyof Gstr2bController) => new Reflector().get(PERMISSIONS_KEY, Gstr2bController.prototype[m]);
		expect([perm('view'), perm('import'), perm('decide')]).toEqual([
			['accounts.index'],
			['accounts.edit'],
			['accounts.edit'],
		]);
	});
});

describe('a supplier’s credit note on a bill whose credit was never claimed (audit 2 C-15)', () => {
	const NADIA_BILL = `${NADIA}|invoice|${normalizeBillNumber('NW/4')}`;
	/** November's 2B: Rang's CN-9 (on an expense bill) and two of Nadia's notes. */
	const file = () =>
		twoBFile(
			{},
			{
				b2b: [],
				cdnr: [
					{
						ctin: RANG,
						trdnm: 'Rang Mahal',
						nt: [{ ntnum: 'CN-9', typ: 'C', dt: '25-11-2026', txval: 20, igst: 1 }],
					},
					{
						ctin: NADIA,
						trdnm: 'Nadia Weavers',
						nt: [
							{ ntnum: 'NCN-1', typ: 'C', dt: '20-11-2026', txval: 40, igst: 2 },
							{ ntnum: 'NCN-2', typ: 'C', dt: '21-11-2026', txval: 60, igst: 3 },
						],
					},
				],
			},
		);
	/** Nadia's NW/4 was rejected in October's 2B; Rang's RM/7 came with credit 2B marks not available. */
	const rejectedOctober = {
		...october,
		lines: [
			...october.lines,
			{
				...october.lines[0]!,
				key: `${RANG}|invoice|${normalizeBillNumber('RM/7')}`,
				supplierGstin: RANG,
				number: 'RM/7',
				itcAvailable: false,
			},
		],
		decisions: { ...october.decisions, [NADIA_BILL]: 'reject' as const },
	};
	const returns = {
		// A debit note on a bill outside the months read: never looked at.
		pe_elsewhere: [{ settlements: [{ how: 'credit_note', reference: 'NCN-2' }] }],
		pe_seen: [
			{
				settlements: [
					{ how: 'credit_note', reference: 'ncn 1' },
					{ how: 'refund', reference: 'NCN-2' },
					{ how: 'credit_note', reference: null },
				],
			},
		],
	};
	const expenseBills = [
		{
			id: 'eb_7',
			supplierGstin: RANG.toLowerCase(),
			billNumber: 'RM/7',
			billDate: '2026-10-05',
			creditNotes: [{ number: 'CN-9' }],
		},
		{ id: 'eb_8', supplierGstin: RANG, billNumber: 'RM/8', billDate: '2026-10-06' },
		{ id: 'eb_x', supplierGstin: null, billNumber: 'X', billDate: '2026-10-07', creditNotes: [{ number: 'CN-9' }] },
	];

	it('starts it as rejected, so it never takes back credit that was not claimed', async () => {
		const { service } = build({ imports: [rejectedOctober], returns, expenseBills });
		const view = await service.import({ gstRegistrationId: 'reg_wb', file: file() }, person('adm_acc'), now);
		const action = (number: string) => view.rows.find((r) => r.number === number)?.action;
		// NCN-1 settled our debit note on the rejected NW/4; CN-9 is on RM/7, whose credit 2B never made available.
		expect([action('NCN-1'), action('CN-9')]).toEqual(['reject', 'reject']);
		// NCN-2 is tied to no bill: it waits until someone says which one it is on.
		expect(action('NCN-2')).toBe('pending');
		expect(view.claim).toEqual({ igst: 0, cgst: 0, sgst: 0 });
		// What someone recorded for a note stays.
		const decided = await service.decide({
			gstRegistrationId: 'reg_wb',
			month: '2026-11',
			key: `${NADIA}|credit|${normalizeBillNumber('NCN-1')}`,
			action: 'accept',
			version: view.version,
		} as never);
		expect(decided.rows.find((r) => r.number === 'NCN-1')?.action).toBe('accept');
	});

	it('leaves a note on a claimed bill as it is, and starts one on a bill never in 2B as rejected', async () => {
		const { service } = build({ returns, expenseBills });
		const view = await service.import({ gstRegistrationId: 'reg_wb', file: file() }, person('adm_acc'), now);
		// CN-9 is on RM/7, which no 2B ever held; NCN-1's NW/4 was claimed in October; NCN-2 is tied to no bill.
		expect(view.rows.filter((r) => r.result === 'note').map((r) => [r.number, r.action])).toEqual([
			['CN-9', 'reject'],
			['NCN-1', 'accept'],
			['NCN-2', 'pending'],
		]);
	});

	it('accepts a note on no bill our books name only with its bill, and keeps the answer when the file comes again', async () => {
		const { service, imports } = build();
		const month = { gstRegistrationId: 'reg_wb', month: '2026-11' };
		const first = await service.import({ gstRegistrationId: 'reg_wb', file: file() }, person('adm_acc'), now);
		const key = `${NADIA}|credit|${normalizeBillNumber('NCN-2')}`;
		const answer = (over: Record<string, unknown>, version: number) =>
			service.decide({ ...month, key, action: 'accept', version, ...over } as never);
		const row = (view: { rows: { number: string }[] }, number = 'NCN-2') =>
			view.rows.find((one) => one.number === number);
		// Nadia's NW/4 of ₹5 of tax was claimed in October; NW/5 bears CGST and SGST, not this note's IGST.
		expect(row(first)).toMatchObject({
			tie: { billId: null, how: null, asks: true, choices: [{ billId: 'pe_seen', number: 'NW/4', gone: false }] },
		});
		await expect(answer({}, first.version)).rejects.toMatchObject(refusal('gstr2b_note_which_bill'));
		await expect(answer({ onBill: 'pe_match' }, first.version)).rejects.toMatchObject(
			refusal('gstr2b_note_bill_unknown'),
		);
		const matched = { ...month, key: KEY.rang, action: 'accept', version: first.version, onBill: null };
		await expect(service.decide(matched as never)).rejects.toMatchObject(refusal('gstr2b_line_unknown'));
		const said = await answer({ onBill: 'pe_seen' }, first.version);
		expect(row(said)).toMatchObject({ action: 'accept', tie: { billId: 'pe_seen', how: 'said', asks: false } });
		expect(said.claim).toEqual({ igst: -300, cgst: 0, sgst: 0 });
		expect(imports.save).toHaveBeenLastCalledWith(
			expect.objectContaining({ noteBills: { [key]: 'pe_seen' } }),
			first.version,
		);
		const again = await service.import({ gstRegistrationId: 'reg_wb', file: file() }, person('adm_acc'), now);
		expect(row(again)).toMatchObject({ action: 'accept', tie: { billId: 'pe_seen', how: 'said' } });
		const none = await answer({ onBill: null }, again.version);
		expect(row(none)).toMatchObject({ action: 'accept', tie: { billId: null, how: 'said', asks: false } });
	});

	it('may say how much credit the note takes back, never more than it does nor on any other line', async () => {
		const { service, imports } = build({ returns, expenseBills, portalRules: true });
		const first = await service.import({ gstRegistrationId: 'reg_wb', file: file() }, person('adm_acc'), now);
		const key = `${NADIA}|credit|${normalizeBillNumber('NCN-1')}`;
		const tax = (igst: number) => ({ igst, cgst: 0, sgst: 0 });
		const say = (over: Record<string, unknown>, version = first.version) =>
			service.decide({
				gstRegistrationId: 'reg_wb',
				month: '2026-11',
				key,
				action: 'accept',
				version,
				...over,
			} as never);
		// NCN-1 takes ₹2 back of what NW/4 claimed in October.
		expect(first.rows.find((r) => r.key === key)?.mostBack).toEqual(tax(200));
		await expect(say({ giveBack: tax(201) })).rejects.toMatchObject(refusal('gstr2b_give_back_over'));
		await expect(say({ giveBack: tax(100), action: 'reject' })).rejects.toMatchObject(
			refusal('gstr2b_give_back_not_here'),
		);
		const said = await say({ giveBack: tax(150) });
		expect(said.rows.find((r) => r.key === key)).toMatchObject({ giveBack: tax(150), effect: tax(-150) });
		expect(said.claim).toEqual(tax(-150));
		expect(imports.save).toHaveBeenLastCalledWith(
			expect.objectContaining({ giveBacks: { [key]: tax(150) } }),
			first.version,
		);
		// A bill gives credit: there is nothing to say it takes back.
		const bills = build({ portalRules: true });
		const { version } = await bills.service.import(
			{ gstRegistrationId: 'reg_wb', file: twoBFile() },
			person('adm_acc'),
			now,
		);
		const onBill = { gstRegistrationId: 'reg_wb', month: '2026-11', key: KEY.rang, action: 'accept', version };
		await expect(bills.service.decide({ ...onBill, giveBack: tax(1) } as never)).rejects.toMatchObject(
			refusal('gstr2b_give_back_not_here'),
		);
	});

	it('stays pending only for as many of the GSTIN’s own return periods as the portal keeps it', async () => {
		const key = `${NADIA}|credit|${normalizeBillNumber('NCN-1')}`;
		// Kept pending, the portal gives the note again in each later month's 2B.
		const later = (id: string, month: string): Gstr2bImport => ({
			...october,
			id,
			month,
			lines: [{ ...october.lines[1]!, key, number: 'NCN-1', date: '2026-11-20', igst: 200 }],
			decisions: {},
			noteBills: {},
		});
		const pendingIn = async (month: string, scheme: string) => {
			const terms = [{ from: '2017-07-01', kind: 'regular', scheme }];
			const { service } = build({
				returns,
				expenseBills,
				portalRules: true,
				imports: [october, later('g2b_dec', '2026-12'), later('g2b_jan', '2027-01')],
				registrations: { reg_wb: { ...(REGISTRATIONS['reg_wb'] as object), terms } },
			});
			const pend = (inMonth: string, version: number) =>
				service.decide({
					gstRegistrationId: 'reg_wb',
					month: inMonth,
					key,
					action: 'pending',
					version,
				} as never);
			const { version } = await service.import(
				{ gstRegistrationId: 'reg_wb', file: file() },
				person('adm_acc'),
				now,
			);
			// Its own month can always leave it.
			await pend('2026-11', version);
			return pend(month, 0);
		};
		await expect(pendingIn('2026-12', 'monthly')).rejects.toMatchObject(refusal('gstr2b_note_pending_over'));
		// Quarterly, December's 2B is of November's own quarter; January's is of the next.
		const same = await pendingIn('2026-12', 'qrmp');
		expect(same.rows.find((r) => r.number === 'NCN-1')).toMatchObject({ action: 'pending' });
		await expect(pendingIn('2027-01', 'qrmp')).rejects.toMatchObject(refusal('gstr2b_note_pending_over'));
	});

	it('gives what the month’s own approved return claimed', async () => {
		const own: CreditByReturn = {
			months: ['2026-11'],
			credit: [
				{
					why: 'claimed',
					supplierGstin: RANG,
					supplierName: 'Rang Mahal',
					number: 'RM/101',
					date: '2026-11-05',
					billId: 'pe_match',
					tax: { igst: 500, cgst: 0, sgst: 0 },
				},
			],
		};
		const { service } = build({ credits: [own] });
		const { claim } = await service.import(
			{ gstRegistrationId: 'reg_wb', file: twoBFile() },
			person('adm_acc'),
			now,
		);
		expect(claim).toEqual({ igst: 500, cgst: 0, sgst: 0 });
	});
});
