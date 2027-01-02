import type { TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	buildEInvoiceJson,
	buildEWayBillJson,
	decodeSignedQr,
	eInvoiceDuty,
	eInvoiceProblems,
	eWayBillLimitOn,
	eWayBillProblems,
	eWayBillValidUntil,
	eWayBillExtendOpen,
	fromGovDateTime,
	readSignedEInvoiceFile,
	withinGovTolerance,
	type EDocSale,
} from '../src/edocs/edoc-rules';
import { GST_LAW, GST_LAW_V2, LAW_YEARS, LIMITS_V3 } from '../src/templates/law-packs';

const sale = (): EDocSale => ({
	documentType: 'taxInvoice',
	number: 'TI/26-27/000125',
	date: '2026-11-22',
	seller: {
		gstin: '19DBYPS6736R1ZZ',
		legalName: 'K.R. Marketing',
		line1: 'No. 29, KB Basu Road',
		city: 'Barasat',
		pin: '700124',
		stateCode: '19',
	},
	buyer: {
		gstin: '27AAKFR1234M1Z2',
		legalName: 'Rang Mahal Boutique LLP',
		line1: 'Shop 14, Linking Road',
		city: 'Mumbai',
		pin: '400050',
		stateCode: '27',
	},
	placeOfSupply: '27',
	supplyType: 'B2B',
	reverseCharge: false,
	lines: [
		{
			description: 'Banarasi saree',
			hsn: '5007',
			isService: false,
			qty: 1,
			unit: 'pc',
			unitPriceINR: 14057.14,
			grossINR: 14057.14,
			discountINR: 0,
			taxableINR: 14057.14,
			gstRatePercent: 5,
			igstINR: 702.86,
			cgstINR: 0,
			sgstINR: 0,
			cessINR: 0,
			totalINR: 14760,
		},
		{
			description: 'Gift box',
			hsn: '4819',
			isService: false,
			qty: 1,
			unit: 'pc',
			unitPriceINR: 211.86,
			grossINR: 211.86,
			discountINR: 0,
			taxableINR: 211.86,
			gstRatePercent: 18,
			igstINR: 38.14,
			cgstINR: 0,
			sgstINR: 0,
			cessINR: 0,
			totalINR: 250,
		},
	],
	totals: {
		taxableINR: 14269,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 741,
		cessINR: 0,
		discountINR: 0,
		otherINR: 0,
		roundOffINR: 0,
		totalINR: 15010,
	},
});
const road = {
	mode: 'road' as const,
	vehicleNo: 'wb 02 ak 4410',
	vehicleType: 'regular' as const,
	transporterId: null,
	transporterName: null,
	transportDocNo: null,
	transportDocDate: null,
	distanceKm: 1967,
};
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('e-invoice JSON (INV-01 v1.1)', () => {
	it('maps our invoice to the IRP schema, with Part B as EwbDtls', () => {
		expect(buildEInvoiceJson(sale(), road)).toMatchObject({
			Version: '1.1',
			TranDtls: { TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N', IgstOnIntra: 'N' },
			DocDtls: { Typ: 'INV', No: 'TI/26-27/000125', Dt: '22/11/2026' },
			BuyerDtls: { Pos: '27' },
			ItemList: [
				{
					SlNo: '1',
					HsnCd: '5007',
					IsServc: 'N',
					Unit: 'PCS',
					AssAmt: 14057.14,
					IgstAmt: 702.86,
					TotItemVal: 14760,
				},
				{},
			],
			ValDtls: { TotInvVal: 15010 },
			EwbDtls: { Distance: 1967, TransMode: '1', VehNo: 'WB02AK4410', VehType: 'R' },
		});
	});
	it('sends a unit price that lands on half a paisa rounded up (owner money rule, 19 Dec 2026)', () => {
		const [first, second] = sale().lines as [EDocSale['lines'][number], EDocSale['lines'][number]];
		// Two pieces for ₹20,000.01 are ₹10,000.005 each: ₹10,000.01 (the old rounding gave ₹10,000.00).
		const json = buildEInvoiceJson({ ...sale(), lines: [{ ...first, qty: 2, unitPriceINR: 10_000.005 }, second] });
		expect(json).toMatchObject({ ItemList: [{ UnitPrice: 10_000.01 }, {}] });
	});
	it('sends an export to the IRP with URP, state 96 and PIN 999999', () => {
		const json = buildEInvoiceJson({
			...sale(),
			supplyType: 'EXPWOP',
			buyer: { ...sale().buyer, gstin: null },
		});
		expect(json).toMatchObject({ BuyerDtls: { Gstin: 'URP', Stcd: '96', Pin: 999999, Pos: '96' } });
	});
});

describe('Rule 138’s e-way bill limit on a day (RS-GST, State-keyed; owner lock)', () => {
	const general = GST_LAW.entries.find((e) => e.key === 'ewaybill_value_limit') as TaxRuleEntry;
	it('takes a State’s own limit for goods moving within it, else the general one, each by its dates', () => {
		// The shipped general limit, ₹50,000 from 1 April 2018.
		expect(eWayBillLimitOn(GST_LAW.entries, '2026-11-23', '19', '19')).toBe(50_000);
		expect(eWayBillLimitOn(GST_LAW.entries, '2018-03-31', '19', '27')).toBeNull();
		const westBengal = { ...general, key: 'ewaybill_value_limit_state', states: ['19'], limitINR: 1_00_000 };
		// A State entry naming no State applies nowhere.
		const noState = { ...general, key: 'ewaybill_value_limit_state', states: undefined, limitINR: 7 };
		const law = [...GST_LAW.entries, noState, { ...westBengal, to: '2026-12-31' }];
		// Within West Bengal its own ₹1,00,000; out of it, or after the State entry ends, the general ₹50,000.
		expect(eWayBillLimitOn(law, '2026-12-31', '19', '19')).toBe(1_00_000);
		expect(eWayBillLimitOn(law, '2026-12-31', '19', '27')).toBe(50_000);
		expect(eWayBillLimitOn(law, '2027-01-01', '19', '19')).toBe(50_000);
		expect(eWayBillLimitOn(law, '2026-12-31', '16', '16')).toBe(50_000);
		expect(eWayBillLimitOn(law, '2026-12-31', null, null)).toBe(50_000);
	});
});

describe('what the law asks of e-invoices on a day (owner lock: PAN turnover against the dated limits)', () => {
	const law = [...GST_LAW.entries, ...LAW_YEARS.entries];
	const duty = (day: string, turnovers: { financialYear: string; turnoverINR: number }[]) =>
		eInvoiceDuty({ day, turnovers, limits: LIMITS_V3.entries, law });
	const crore = 10_000_000;

	it('applies when any earlier year’s turnover is above the limit in force on the day', () => {
		// ₹8 crore in 2023-24: above the ₹5 crore limit from 1 August 2023.
		expect(duty('2024-06-01', [{ financialYear: '2023-24', turnoverINR: 8 * crore }])).toEqual({
			applies: true,
			reportWithinDays: null,
			turnoverConfirmed: true,
			limitINR: 5 * crore,
			since: '2017-18',
			missingYears: [],
		});
		// The same ₹8 crore was below the ₹10 crore limit in force on 15 July 2023.
		expect(duty('2023-07-15', [{ financialYear: '2022-23', turnoverINR: 8 * crore }]).applies).toBe(false);
		// Only years before the day's year count; none confirmed: the law can't be read as applying.
		expect(duty('2024-06-01', [{ financialYear: '2024-25', turnoverINR: 80 * crore }]).applies).toBe(false);
		expect(duty('2024-06-01', [])).toMatchObject({
			applies: false,
			reportWithinDays: null,
			turnoverConfirmed: false,
		});
	});

	it('is known not to apply only once every year since GST began is confirmed (SA-02)', () => {
		const years = ['2017-18', '2018-19', '2019-20', '2020-21', '2021-22', '2022-23'];
		const under = (labels: string[]) => labels.map((financialYear) => ({ financialYear, turnoverINR: crore }));
		const asked = (labels: string[], day = '2023-09-01') => duty(day, under(labels));
		// None, one or some: the years nobody confirmed are named, oldest first, and nothing is asked for.
		expect(asked([])).toMatchObject({ applies: false, turnoverConfirmed: false, missingYears: years });
		expect(asked(['2022-23'])).toMatchObject({ applies: false, missingYears: years.slice(0, -1) });
		expect(asked(['2022-23', '2018-19']).missingYears).toEqual(['2017-18', '2019-20', '2020-21', '2021-22']);
		expect(asked(years)).toMatchObject({ applies: false, limitINR: 5 * crore, since: '2017-18', missingYears: [] });
		// One above the limit settles it, whatever the others are.
		const above = { financialYear: '2019-20', turnoverINR: 6 * crore };
		expect(duty('2023-09-01', [above])).toMatchObject({ applies: true, missingYears: [] });
		// Before the first limit nothing was asked of anybody, and in GST's first year none of its years is over.
		expect(asked([], '2020-09-30')).toMatchObject({ applies: false, limitINR: null, missingYears: [] });
		expect(asked([], '2018-03-31')).toMatchObject({ applies: false, since: null, missingYears: [] });
	});

	it('asks for reporting within the days in force when the turnover meets the 30-day limit of the day', () => {
		// ₹12 crore: not ₹100 crore before 1 April 2025, ₹10 crore and more from then.
		const twelve = [{ financialYear: '2023-24', turnoverINR: 12 * crore }];
		expect(duty('2025-03-31', twelve)).toMatchObject({ applies: true, reportWithinDays: null });
		expect(duty('2025-04-01', twelve)).toMatchObject({ applies: true, reportWithinDays: 30 });
		// Before GST's years (no RS-YEARS entry), nothing applies.
		expect(duty('2017-06-30', twelve).applies).toBe(false);
	});

	it('refuses a document older than the reporting days, and none without them', () => {
		const at = { lawApplies: true, enabledFrom: null, todayIst: '2026-11-23' };
		const old = sale();
		expect(eInvoiceProblems({ ...old, date: '2026-10-24' }, { ...at, reportWithinDays: 30 })).toEqual([]);
		expect(eInvoiceProblems({ ...old, date: '2026-10-23' }, { ...at, reportWithinDays: 30 })).toContain(
			'doc_date_too_old',
		);
		expect(eInvoiceProblems({ ...old, date: '2026-01-01' }, { ...at, reportWithinDays: null })).toEqual([]);
	});

	it.each([
		// Counted by hand on a calendar: over February, a leap February, a 31-day month and a year's end.
		['2027-02-28', '2027-03-30', '2027-03-31'],
		['2028-02-28', '2028-03-29', '2028-03-30'],
		['2027-01-31', '2027-03-02', '2027-03-03'],
		['2026-12-26', '2027-01-25', '2027-01-26'],
		['2027-03-31', '2027-04-30', '2027-05-01'],
	])('counts thirty true days from %s: still good on %s, too old on %s', (date, last, after) => {
		const check = (todayIst: string) =>
			eInvoiceProblems(
				{ ...sale(), date },
				{ lawApplies: true, enabledFrom: null, reportWithinDays: 30, todayIst },
			);
		expect(check(last)).toEqual([]);
		expect(check(after)).toEqual(['doc_date_too_old']);
	});
});

describe('checks before sending', () => {
	it('refuses where the law does not ask for e-invoices or before the portal enabled the GSTIN, and a shopper without a GSTIN', () => {
		const at = { lawApplies: true, enabledFrom: null, reportWithinDays: null, todayIst: '2026-11-23' };
		expect(eInvoiceProblems(sale(), { ...at, lawApplies: false })).toContain('einvoice_not_enabled');
		expect(eInvoiceProblems(sale(), { ...at, lawApplies: false, turnoverConfirmed: true })).toEqual([
			'einvoice_not_enabled',
		]);
		// NB-40: with no year's turnover confirmed nobody can say the law doesn't apply.
		expect(eInvoiceProblems(sale(), { ...at, lawApplies: false, turnoverConfirmed: false })).toEqual([
			'einvoice_turnover_unconfirmed',
		]);
		// Nor while some years are not confirmed and the others are all under the limit.
		const some = { ...at, lawApplies: false, turnoverConfirmed: true };
		expect(eInvoiceProblems(sale(), { ...some, missingYears: ['2017-18'] })).toEqual([
			'einvoice_turnover_incomplete',
		]);
		expect(eInvoiceProblems(sale(), { ...some, missingYears: [] })).toEqual(['einvoice_not_enabled']);
		// The portal enabled the GSTIN later than the document: the later governs.
		expect(eInvoiceProblems(sale(), { ...at, enabledFrom: '2026-12-01' })).toContain('einvoice_not_enabled');
		const b2c = { ...sale(), buyer: { ...sale().buyer, gstin: null } };
		expect(eInvoiceProblems(b2c, at)).toContain('einvoice_buyer_needs_gstin');
		expect(eInvoiceProblems(sale(), at)).toEqual([]);
		expect(eInvoiceProblems(sale(), { ...at, enabledFrom: '2026-04-01' })).toEqual([]);
	});
	it('uses the government tolerance (one rupee either side of the rounded value)', () => {
		expect(withinGovTolerance(2344, 2345.04)).toBe(true);
		expect(withinGovTolerance(2347, 2345.04)).toBe(true);
		expect(withinGovTolerance(2343.99, 2345.04)).toBe(false);
		const bad = sale();
		bad.lines[0]!.igstINR = 650;
		expect(
			eInvoiceProblems(bad, {
				lawApplies: true,
				enabledFrom: '2026-04-01',
				reportWithinDays: null,
				todayIst: '2026-11-23',
			}),
		).toContain('item_value_mismatch');
	});
	it('sends an enabled GSTIN’s business invoice through the IRN path for its e-way bill', () => {
		const ctx = {
			thresholdINR: 50_000,
			todayIst: '2026-11-23',
			eInvoiceEnabled: true,
			viaIrn: false,
			law: GST_LAW_V2.entries,
		};
		expect(eWayBillProblems(sale(), road, ctx)).toEqual(
			expect.arrayContaining(['ewb_below_threshold', 'ewb_use_einvoice_path']),
		);
		expect(eWayBillProblems(sale(), road, { ...ctx, thresholdINR: 10_000, eInvoiceEnabled: false })).toEqual([]);
		expect(
			eWayBillProblems(
				sale(),
				{ ...road, vehicleNo: null },
				{ ...ctx, thresholdINR: 10_000, eInvoiceEnabled: false },
			),
		).toEqual(['ewb_part_b_needed']);
	});
});

describe('e-way bill JSON and windows', () => {
	it('builds GENEWAYBILL for a shop parcel: URP buyer, IGST rates, string distance', () => {
		const json = buildEWayBillJson({ ...sale(), buyer: { ...sale().buyer, gstin: null } }, road);
		expect(json).toMatchObject({
			supplyType: 'O',
			subSupplyType: '1',
			docType: 'INV',
			docDate: '22/11/2026',
			toGstin: 'URP',
			fromStateCode: 19,
			toStateCode: 27,
			transactionType: 1,
			transMode: '1',
			transDistance: '1967',
			vehicleNo: 'WB02AK4410',
			totInvValue: 15010,
		});
		expect(json).toMatchObject({ itemList: [{}, { hsnCode: 4819, igstRate: 18, cgstRate: 0, qtyUnit: 'PCS' }] });
	});
	it('counts validity in days of 200 km ending at Indian midnight', () => {
		// Generated 22 Nov, 4:33 pm IST; 1,967 km = 10 days → 2 Dec, 11:59:59 pm IST.
		expect(eWayBillValidUntil('2026-11-22T11:03:00.000Z', 1967)).toBe('2026-12-02T18:29:59.000Z');
		expect(eWayBillValidUntil('2026-11-22T11:03:00.000Z', 150)).toBe('2026-11-23T18:29:59.000Z');
		expect(eWayBillExtendOpen('2026-12-02T18:29:59.000Z', '2026-12-02T12:00:00.000Z')).toBe(true);
		expect(eWayBillExtendOpen('2026-12-02T18:29:59.000Z', '2026-12-02T08:00:00.000Z')).toBe(false);
	});
	it('reads the government date-times as Indian time', () => {
		expect(fromGovDateTime('2026-11-22 16:31:04')).toBe('2026-11-22T11:01:04.000Z');
		expect(fromGovDateTime('22/11/2026 04:33:00 PM')).toBe('2026-11-22T11:03:00.000Z');
	});
});

describe('the portal’s signed file (by hand)', () => {
	const qr = (data: object) =>
		`${b64url({ alg: 'RS256' })}.${b64url({ data: JSON.stringify(data), iss: 'NIC' })}.sig`;
	const irn = 'a'.repeat(64);
	it('reads the IRN, acknowledgement and signed QR, and checks they are this invoice', () => {
		const signedQr = qr({
			SellerGstin: '19DBYPS6736R1ZZ',
			BuyerGstin: '27AAKFR1234M1Z2',
			DocNo: 'TI/26-27/000125',
			DocTyp: 'INV',
			DocDt: '22/11/2026',
			TotInvVal: 15010,
			Irn: irn,
		});
		expect(decodeSignedQr(signedQr)?.DocNo).toBe('TI/26-27/000125');
		const file = JSON.stringify([
			{
				AckNo: 112410123456789,
				AckDt: '2026-11-22 16:31:04',
				Irn: irn.toUpperCase(),
				SignedQRCode: signedQr,
				SignedInvoice: 'x.y.z',
			},
		]);
		const read = readSignedEInvoiceFile(file, sale());
		expect(read).toEqual({
			ok: true,
			value: expect.objectContaining({
				irn,
				ackNo: '112410123456789',
				ackDate: '2026-11-22T11:01:04.000Z',
				signedQr,
			}),
		});
	});
	it('refuses another invoice’s file', () => {
		const signedQr = qr({ DocNo: 'TI/26-27/000124', DocTyp: 'INV', DocDt: '22/11/2026' });
		expect(
			readSignedEInvoiceFile(JSON.stringify({ Irn: irn, AckNo: '1', SignedQRCode: signedQr }), sale()),
		).toEqual({ ok: false, problem: 'other_document' });
		expect(readSignedEInvoiceFile('not json', sale())).toEqual({ ok: false, problem: 'not_json' });
	});
});
