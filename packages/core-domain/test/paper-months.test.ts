import type { TaxInvoice } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { dueFromRules } from '../src/gst/gst-calendar';
import { annualFiledOn, correctionEndsOn } from '../src/gst/gst-law';
import { documentsIssued, gstr1, type IssuedPaper } from '../src/gst/gstr1-rules';
import { gstr3b, type Gstr3bInput } from '../src/gst/gstr3b-rules';
import {
	closedReturns,
	gstReturnTurn,
	latePapersIn3b,
	paperReturnMonths,
	takenByReturn,
	type PaperReturnFacts,
	type ReturnSpan,
} from '../src/gst/paper-months';
import { monthsBetween } from '../src/ledger/ledger-rules';
import { GST_LAW_V2, GST_LAW_V3, GSTR1_DOCUMENT_ROWS, LAW_YEARS } from '../src/templates/law-packs';
import { DUE_DATES_V2 } from '../src/templates/starter-packs';

/**
 * A sale's paper entered after the return of its own month was closed: which returns take it, and what each of them
 * counts. The leaf worked by hand all the way: 0041 of 28 November 2026, 5,000.00 with 125.00 CGST and 125.00 SGST.
 */

const LAW = [...GST_LAW_V3.entries, ...LAW_YEARS.entries];
const SELLER = '19DBYPS6736R1ZZ';
const SHOP = '19AAGCB5678K1Z1';

type Terms = NonNullable<ReturnType<PaperReturnFacts['termsOn']>>;
const MONTHLY: Terms = { kind: 'regular', scheme: 'monthly' };
const QUARTERLY: Terms = { kind: 'regular', scheme: 'qrmp' };
const filed = (returnType: string, month: string, months: string[] = []) => ({ returnType, month, months });
/** Both returns of every month from one to another. */
const bothFiled = (from: string, to: string) =>
	monthsBetween(from, to).flatMap((month) => [filed('GSTR-1', month), filed('GSTR-3B', month)]);
const facts = (day: string, today: string, over: Partial<PaperReturnFacts> = {}): PaperReturnFacts => ({
	day,
	today,
	termsOn: () => MONTHLY,
	closed: [],
	law: LAW,
	annual: new Map(),
	...over,
});

describe('the returns a paper goes into', () => {
	const november = (today: string, ...closed: PaperReturnFacts['closed']) =>
		paperReturnMonths(facts('2026-11-28', today, { closed }));

	it('is its own month’s while they are open, and the next open one once each is closed, each by itself', () => {
		expect(november('2026-12-05')).toEqual({});
		// A paper of a day still to come stays its own month's; the date rules refuse such a day before this is asked.
		expect(paperReturnMonths(facts('2026-12-01', '2026-11-30'))).toEqual({});
		// GSTR-1 went on 11 December, GSTR-3B is still to come: the tax is paid on time.
		expect(november('2026-12-14', filed('GSTR-1', '2026-11'))).toEqual({ reportedIn: '2026-12' });
		expect(november('2026-12-26', ...bothFiled('2026-11', '2026-11'))).toEqual({
			reportedIn: '2026-12',
			taxIn: '2026-12',
		});
		// Entered on 14 January, after December's GSTR-1 too.
		expect(november('2027-01-14', ...bothFiled('2026-11', '2026-11'), filed('GSTR-1', '2026-12'))).toEqual({
			reportedIn: '2027-01',
			taxIn: '2026-12',
		});
	});

	it('is a quarter’s for a quarterly filer, named by its last month', () => {
		const quarterly = (today: string, ...closed: PaperReturnFacts['closed']) =>
			paperReturnMonths(facts('2026-08-20', today, { termsOn: () => QUARTERLY, closed }));
		// An IFF closes nothing: the quarter's GSTR-1 lists what it left out.
		expect(quarterly('2026-10-05', filed('IFF', '2026-08'))).toEqual({});
		expect(
			quarterly(
				'2026-10-26',
				filed('GSTR-1', '2026-09', ['2026-07', '2026-08', '2026-09']),
				filed('GSTR-3B', '2026-09'),
			),
		).toEqual({ reportedIn: '2026-12', taxIn: '2026-12' });
	});

	it('follows the scheme of the month that takes it', () => {
		const termsOn = (month: string) => (month < '2027-01' ? MONTHLY : QUARTERLY);
		const closed = bothFiled('2026-12', '2026-12');
		expect(paperReturnMonths(facts('2026-12-28', '2027-01-22', { termsOn, closed }))).toEqual({
			reportedIn: '2027-03',
			taxIn: '2027-03',
		});
	});

	it('is the CMP-08 alone for a composition GSTIN, whose sales no return lists one by one', () => {
		const termsOn = (): Terms => ({ kind: 'composition', scheme: 'monthly' });
		expect(paperReturnMonths(facts('2026-09-28', '2026-10-10', { termsOn }))).toEqual({});
		expect(
			paperReturnMonths(facts('2026-09-28', '2026-10-25', { termsOn, closed: [filed('CMP-08', '2026-09')] })),
		).toEqual({ taxIn: '2026-12' });
	});

	it('is none after the law’s last day, 30 November after the year, or when its return can’t be filed by then', () => {
		const lastYear = (today: string, closedTo: string) =>
			paperReturnMonths(facts('2025-11-10', today, { closed: bothFiled('2025-11', closedTo) }));
		// October 2026's returns are filed in November: the last that can be.
		expect(lastYear('2026-11-05', '2026-09')).toEqual({ reportedIn: '2026-10', taxIn: '2026-10' });
		// November's are filed in December, too late.
		expect(lastYear('2026-11-25', '2026-10')).toEqual({ reportedIn: 'none', taxIn: 'none' });
		expect(lastYear('2026-12-02', '2026-09')).toEqual({ reportedIn: 'none', taxIn: 'none' });
	});

	it('is none once the annual return of the sale’s year is filed', () => {
		const closed = bothFiled('2025-11', '2025-11');
		const annual = annualFiledOn(
			[{ gstRegistrationId: 'reg', returnType: 'GSTR-9', month: '2026-03', filedOn: '2026-04-20' }],
			'reg',
			LAW,
		);
		const entered = (over: Partial<PaperReturnFacts>) =>
			paperReturnMonths(facts('2025-11-10', '2026-05-05', { closed, ...over }));
		expect(entered({ annual })).toEqual({ reportedIn: 'none', taxIn: 'none' });
		// Another year's annual return says nothing of this one.
		expect(entered({ annual: new Map([['2024-25', '2025-12-20']]) })).toEqual({
			reportedIn: '2025-12',
			taxIn: '2025-12',
		});
	});

	it('is none when the GSTIN files no such return any more, and has no limit where the rules give none', () => {
		const closed = bothFiled('2026-12', '2026-12');
		const termsOn = (month: string): Terms | null =>
			month < '2027-01' ? MONTHLY : month < '2027-02' ? { kind: 'composition', scheme: 'monthly' } : null;
		expect(paperReturnMonths(facts('2026-12-28', '2027-02-22', { termsOn, closed }))).toEqual({
			reportedIn: 'none',
			taxIn: 'none',
		});
		expect(paperReturnMonths(facts('2026-12-28', '2027-02-22', { closed, law: [] }))).toEqual({
			reportedIn: '2027-01',
			taxIn: '2027-01',
		});
	});

	it('says nothing for a day without a return for a sale: not registered yet, or a distributor of credit', () => {
		expect(paperReturnMonths(facts('2026-11-28', '2026-12-26', { termsOn: () => null }))).toEqual({});
		const termsOn = (): Terms => ({ kind: 'isd', scheme: 'monthly' });
		expect(paperReturnMonths(facts('2026-11-28', '2026-12-26', { termsOn }))).toEqual({});
	});

	it('reads the last days from the rules of the sale’s own year', () => {
		for (const key of ['sales_correction_deadline', 'return_correction_deadline'] as const) {
			// The September return's due day until 2020-21, 30 November since.
			expect(correctionEndsOn(key, '2020-11-10', LAW, new Map())).toBe('2021-10-20');
			expect(correctionEndsOn(key, '2025-11-10', LAW, new Map())).toBe('2026-11-30');
			expect(correctionEndsOn(key, '2025-11-10', LAW, new Map([['2025-26', '2026-10-15']]))).toBe('2026-10-15');
			expect(correctionEndsOn(key, '2025-11-10', LAW, new Map([['2025-26', '2026-12-15']]))).toBe('2026-11-30');
			const before = [...GST_LAW_V2.entries, ...LAW_YEARS.entries];
			expect(correctionEndsOn(key, '2025-11-10', before, new Map())).toBeNull();
			expect(correctionEndsOn(key, '2025-11-10', [], new Map())).toBeNull();
		}
	});

	it('is decided in the turn of its GSTIN, which closing a return takes too', () => {
		expect(gstReturnTurn('reg_wb')).toBe('gst-returns:reg_wb');
	});

	it('counts a return approved here as closed, one only prepared as open, and another GSTIN’s not at all', () => {
		const filing = {
			gstRegistrationId: 'reg',
			gstin: SELLER,
			returnType: 'GSTR-1' as const,
			month: '2026-11',
			months: ['2026-11'],
			arn: 'AA1912261234567',
			filedOn: '2026-12-11',
			acknowledgement: null,
			by: null,
			at: '2026-12-11T06:00:00.000Z',
		};
		expect(
			closedReturns(
				'reg',
				[filing, { ...filing, gstRegistrationId: 'other' }],
				[
					{ returnType: 'GSTR-3B', month: '2026-11', status: 'approved' },
					{ returnType: 'GSTR-1', month: '2026-12', status: 'prepared' },
				],
			),
		).toEqual([filing, { returnType: 'GSTR-3B', month: '2026-11', months: [] }]);
	});
});

const spanOf = (month: string): ReturnSpan => ({ from: `${month}-01`, to: `${month}-31`, months: [month] });
const NOVEMBER = spanOf('2026-11');
const DECEMBER = spanOf('2026-12');

/** A sale of goods at 5%: `pos` another State's code for IGST, `to` a business's GSTIN. */
function sale(
	number: string,
	date: string,
	taxableINR: number,
	{ pos = '19', to = null, ...over }: Partial<TaxInvoice> & { pos?: string; to?: string | null } = {},
): TaxInvoice {
	const tax = (taxableINR * 5) / 100;
	const interState = pos !== '19';
	const heads = interState
		? { igstINR: tax, cgstINR: 0, sgstINR: 0 }
		: { igstINR: 0, cgstINR: tax / 2, sgstINR: tax / 2 };
	const amounts = { taxableINR, ...heads, totalINR: taxableINR + tax };
	return {
		id: number,
		number,
		date,
		gstRegistrationId: 'reg',
		gstin: SELLER,
		locationId: 'loc_hatibagan',
		orderId: `ord_${number}`,
		orderNumber: `ST-${number}`,
		shipmentId: null,
		seller: { name: 'Saha Textile', gstin: SELLER, address: '', stateCode: '19' },
		buyer: { name: 'Buyer', gstin: to, address: '', stateCode: pos },
		placeOfSupply: pos,
		interState,
		lines: [
			{
				lineId: 'l1',
				sku: 'JMD-02',
				title: 'Dhakai Jamdani saree',
				hsn: '52085290',
				quantity: 1,
				unit: 'PCS',
				unitPriceINR: taxableINR + tax,
				ratePercent: 5,
				...amounts,
			},
		],
		shippingINR: 0,
		extraDeliveryINR: 0,
		...amounts,
		roundOffINR: 0,
		ratesPendingCa: false,
		billOfSupply: false,
		status: 'issued',
		cancellation: null,
		voucherId: null,
		createdBy: null,
		createdAt: `${date}T06:00:00.000Z`,
		...over,
	};
}
const LEAF = sale('HB/0041', '2026-11-28', 5_000, { to: SHOP });
const portalOf = (month: string, ...invoices: TaxInvoice[]) =>
	gstr1({
		gstin: SELLER,
		month,
		invoices,
		creditNotes: [],
		debitNotes: [],
		originals: new Map(),
		hsnDigits: 6,
		law: LAW,
		issued: [],
		documentRows: [],
	}).portal;
const dueOf = (day: string) => dueFromRules(DUE_DATES_V2.entries, 'GSTR-3B', day.slice(0, 7), 'monthly', '19');
const lateIn = (span: ReturnSpan, ...papers: TaxInvoice[]) =>
	latePapersIn3b({ gstin: SELLER, month: span.from.slice(0, 7), law: LAW }, papers, span, dueOf);
const ZERO = { igst: 0, cgst: 0, sgst: 0 };
const threeB = (month: string, over: Partial<Gstr3bInput>) => {
	const result = gstr3b({
		gstin: SELLER,
		month,
		gstr1Portal: {},
		selfInvoices: [],
		twoBImported: true,
		itc2b: ZERO,
		acceptedNotInBooks: 0,
		reversedInBooks: ZERO,
		rule37: ZERO,
		reclaimed: ZERO,
		adjustments: [],
		interest: { returnDueOn: dueOf(`${month}-01`), law: LAW },
		...over,
	});
	const row = (table: string) => {
		const { records, taxable, tax } = result.summary.find((one) => one.table === table) ?? {};
		return { records, taxable, tax };
	};
	return { ...result, row };
};

describe('a GSTR-3B beside papers entered late', () => {
	it('reads a paper by the month it carries, and by its own day without one', () => {
		expect(takenByReturn('2026-11-28', undefined, NOVEMBER)).toBe(true);
		expect(takenByReturn('2026-12-01', undefined, NOVEMBER)).toBe(false);
		expect(takenByReturn('2026-10-31', undefined, NOVEMBER)).toBe(false);
		expect(takenByReturn('2026-11-28', '2026-12', NOVEMBER)).toBe(false);
		expect(takenByReturn('2026-11-28', '2026-12', DECEMBER)).toBe(true);
		expect(takenByReturn('2026-11-28', 'none', DECEMBER)).toBe(false);
	});

	it('pays the tax of a paper another GSTR-1 lists, on time, and leaves it out of that GSTR-1’s own month', () => {
		// Entered on 14 December: November's GSTR-1 is filed, its GSTR-3B is not.
		const leaf: TaxInvoice = { ...LEAF, reportedIn: '2026-12' };
		const november = threeB('2026-11', {
			gstr1Portal: portalOf('2026-11', sale('TI/1', '2026-11-10', 1_000, { to: SHOP })),
			...lateIn(NOVEMBER, leaf),
		});
		expect(november.row('3.1a')).toEqual({ records: 2, taxable: 6_000, tax: 300 });
		expect(november.row('5.1')).toEqual({ records: 0, taxable: 0, tax: 0 });

		const december = threeB('2026-12', {
			gstr1Portal: portalOf('2026-12', leaf, sale('TI/2', '2026-12-10', 2_000, { to: SHOP })),
			...lateIn(DECEMBER, leaf),
		});
		expect(december.row('3.1a')).toEqual({ records: 1, taxable: 2_000, tax: 100 });
		expect(december.row('5.1')).toEqual({ records: 0, taxable: 0, tax: 0 });
	});

	it('suggests interest on tax paid with a later return: 31 days at 18% on 250.00 is 3.82', () => {
		// Entered on 26 December: both of November's returns are filed. Due 20 December, paid with December's, 20 January.
		const leaf: TaxInvoice = { ...LEAF, reportedIn: '2026-12', taxIn: '2026-12' };
		const late = lateIn(DECEMBER, leaf);
		expect(late).toEqual({ lateTax: [{ dueOn: '2026-12-20', tax: { igst: 0, cgst: 12_500, sgst: 12_500 } }] });
		const december = threeB('2026-12', { gstr1Portal: portalOf('2026-12', leaf), ...late });
		expect(december.row('3.1a')).toEqual({ records: 1, taxable: 5_000, tax: 250 });
		// 125.00 × 18% × 31 / 365 = 1.9109: 1.91 on each head.
		expect(december.row('5.1')).toEqual({ records: 1, taxable: 0, tax: 3.82 });
		expect(december.setOff.interest).toEqual({ igst: 0, cgst: 191, sgst: 191 });
		// November's own return holds nothing of it any more.
		expect(lateIn(NOVEMBER, leaf)).toEqual({ lateTax: [] });
	});

	it('adds rule 37’s interest and the late papers’ in one row, and names what it can’t work out', () => {
		const leaf: TaxInvoice = { ...LEAF, reportedIn: '2026-12', taxIn: '2026-12' };
		const lateTax = lateIn(DECEMBER, leaf).lateTax ?? [];
		const reversal = { entryId: 'pe_1', dueOn: '2026-12-20', tax: { igst: 10_000, cgst: 0, sgst: 0 } };
		const both = threeB('2026-12', { lateTax, rule37: reversal.tax, rule37Reversals: [reversal] });
		// 100.00 × 18% × 31 / 365 = 1.53, beside the paper's 3.82.
		expect(both.row('5.1')).toEqual({ records: 2, taxable: 0, tax: 5.35 });

		const noDay = { table: '5.1', problem: 'interest_due_date_missing', document: '2026-12' };
		const unknown = lateTax.map((late) => ({ ...late, dueOn: null }));
		expect(threeB('2026-12', { lateTax: unknown }).problems).toEqual([noDay]);
		expect(threeB('2026-12', { lateTax, interest: { returnDueOn: null, law: LAW } }).problems).toEqual([noDay]);
		expect(threeB('2026-12', { lateTax, interest: { returnDueOn: '2027-01-20', law: [] } }).problems).toEqual([
			{ table: '5.1', problem: 'interest_rate_missing', document: '1' },
		]);
	});

	it('moves sales to people by State, and exports, and keeps the State rows they share', () => {
		const reportedIn = '2026-12';
		const delhi = sale('HB/1', '2026-11-05', 1_000, { pos: '07', reportedIn });
		const pune = sale('HB/2', '2026-11-06', 2_000, { pos: '27', reportedIn });
		const abroad = sale('HB/3', '2026-11-07', 3_000, {
			pos: '96',
			export: { basis: 'igst', lut: null, currency: 'USD', rateINR: 85 },
			reportedIn,
		});
		const november = threeB('2026-11', {
			gstr1Portal: portalOf(
				'2026-11',
				sale('TI/1', '2026-11-10', 4_000, { pos: '27' }),
				sale('TI/2', '2026-11-11', 600, { pos: '06' }),
			),
			...lateIn(NOVEMBER, delhi, pune, abroad),
		});
		expect(november.row('3.1a')).toMatchObject({ taxable: 7_600, tax: 380 });
		expect(november.row('3.1b')).toEqual({ records: 1, taxable: 3_000, tax: 150 });
		expect(november.portal['inter_sup']).toMatchObject({
			unreg_details: [
				{ pos: '06', txval: 600, iamt: 30 },
				{ pos: '07', txval: 1_000, iamt: 50 },
				{ pos: '27', txval: 6_000, iamt: 300 },
			],
		});

		const december = threeB('2026-12', {
			gstr1Portal: portalOf('2026-12', delhi, pune, abroad, sale('TI/3', '2026-12-10', 500, { pos: '27' })),
			...lateIn(DECEMBER, delhi, pune, abroad),
		});
		expect(december.row('3.1a')).toMatchObject({ taxable: 500, tax: 25 });
		expect(december.row('3.1b')).toEqual({ records: 0, taxable: 0, tax: 0 });
		// Delhi's row is gone; Pune's keeps December's own sale.
		expect(december.portal['inter_sup']).toMatchObject({ unreg_details: [{ pos: '27', txval: 500, iamt: 25 }] });
	});

	it('leaves out a paper cancelled since and one no return takes, and asks no interest on a sale without tax', () => {
		const both = { reportedIn: '2026-12', taxIn: '2026-12' };
		const cancelled: TaxInvoice = { ...LEAF, ...both, status: 'cancelled' };
		const none: TaxInvoice = { ...LEAF, reportedIn: 'none', taxIn: 'none' };
		const untaxed = sale('HB/0042', '2026-11-28', 0, both);
		expect(lateIn(DECEMBER, cancelled, none, untaxed)).toEqual({ lateTax: [] });
		expect(lateIn(NOVEMBER, cancelled, none, untaxed)).toEqual({ lateTax: [] });
	});
});

describe('table 13 and the paper invoice books', () => {
	it('gives each book a line of its own, beside the shop’s own series', () => {
		const paper = (number: string, day: string, over: Partial<IssuedPaper> = {}): IssuedPaper => ({
			series: 'taxInvoice',
			year: 'all',
			count: Number(number.split('/').at(-1)),
			number,
			day,
			cancelled: false,
			...over,
		});
		const hatibagan = { book: 'bk_hatibagan' };
		// Leaf 41 of 28 November entered on 14 December, 42 cancelled that day, 43 of 2 December, and another book's 7.
		const rows = documentsIssued(
			[
				paper('HB/0043', '2026-12-02', hatibagan),
				paper('GH/0007', '2026-12-05', { book: 'bk_gariahat' }),
				paper('HB/0041', '2026-11-28', hatibagan),
				paper('HB/0042', '2026-12-14', { ...hatibagan, cancelled: true }),
				paper('TI/26-27/12', '2026-12-02', { year: '2026-27' }),
			],
			GSTR1_DOCUMENT_ROWS.entries,
		);
		expect(rows).toEqual([
			{ kind: 1, from: 'TI/26-27/12', to: 'TI/26-27/12', total: 1, cancelled: 0, net: 1 },
			{ kind: 1, from: 'GH/0007', to: 'GH/0007', total: 1, cancelled: 0, net: 1 },
			{ kind: 1, from: 'HB/0041', to: 'HB/0043', total: 3, cancelled: 1, net: 2 },
		]);
	});
});
