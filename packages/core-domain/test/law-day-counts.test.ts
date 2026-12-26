import type { TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { chargeToDay } from '../src/assets/disposal-rules';
import { eWayBillValidUntil } from '../src/edocs/edoc-rules';
import { rule37Interest } from '../src/gst/gstr3b-rules';
import { selfInvoiceDeadline } from '../src/invoicing/self-invoice-rules';
import { leaveYearOn } from '../src/payroll/leave';
import { payByLaw } from '../src/purchasing/small-supplier';
import { ageingBuckets } from '../src/reports/books-reports';
import { GST_LAW } from '../src/templates/law-packs';
import { daysAfter } from '../src/templates/law-values';
import { entryInForce } from '../src/templates/rule-lookup';
import { SMALL_SUPPLIER_RULES } from '../src/templates/small-supplier-rules';

import { onEveryClock } from './every-zone';

/**
 * The days the law counts, each worked out by hand on a calendar and beside the law's own words, over a February with 28
 * days and one with 29. Where a law says "from" a day, that day is not counted and the last one is: General Clauses Act
 * 1897, section 9 (https://www.indiacode.nic.in/bitstream/123456789/2328/1/A1897-10.pdf).
 */
const gst = (key: string, day: string) => entryInForce(GST_LAW.entries, key, day) as TaxRuleEntry;

onEveryClock(() => {
	/**
	 * CGST Rules 2017, rule 37(1): "the period of one hundred and eighty days from the date of the issue of the invoice"
	 * (https://cbic-gst.gov.in/pdf/CGST-Rules-2017-Part-A-Rules.pdf). From 2 September: 28 days of that month, 31 of
	 * October, 30 of November, 31 of December and 31 of January are 151, so the 180th is the 29th day of February.
	 */
	it.each([
		['2027-09-01', '2028-02-28'],
		['2027-09-02', '2028-02-29'],
		['2027-09-03', '2028-03-01'],
		['2026-09-01', '2027-02-28'],
		['2026-09-02', '2027-03-01'],
	])('a bill of %s is to be paid by %s: 180 days', (bill, last) => {
		expect(daysAfter(gst('itc_unpaid_days', bill), bill)).toBe(last);
	});

	/** Rule 47A: thirty days "from the date of receipt". From 30 January: one day of that month and 29 of February. */
	it.each([
		['2028-01-30', '2028-02-29'],
		['2028-01-31', '2028-03-01'],
		['2027-01-30', '2027-03-01'],
		['2027-12-02', '2028-01-01'],
	])('a supply received on %s has its self-invoice by %s: 30 days', (received, last) => {
		expect(selfInvoiceDeadline(received, gst('self_invoice_days', received).days ?? null)).toBe(last);
	});

	/**
	 * MSMED Act 2006, section 15 with 2(b): paid before "the day following immediately after the expiry of the period of
	 * fifteen days from the day of acceptance", and never more than forty-five days from it by agreement
	 * (https://www.indiacode.nic.in/bitstream/123456789/7769/1/micro7.pdf). Goods taken on 14 February 2028: the
	 * fifteenth day is the 29th, the day to be paid before is 1 March.
	 */
	it.each([
		['2028-02-14', null, '2028-02-29'],
		['2027-02-14', null, '2027-03-01'],
		['2028-01-15', 60, '2028-02-29'],
		['2027-01-15', 60, '2027-03-01'],
	])('goods taken on %s, %s days agreed, are paid for by %s', (taken, agreedDays, last) => {
		const supplier = { udyam: 'UDYAM-WB-10-0012345', size: 'micro', activity: 'manufacturer', agreedDays } as const;
		expect(payByLaw(SMALL_SUPPLIER_RULES.entries, supplier, taken, taken)?.on).toBe(last);
	});

	/**
	 * CGST Rules 2017, rule 138(10), Explanation 1: "each day shall be counted as the period expiring at midnight of the
	 * day immediately following the date of generation". So the hour a bill is made in changes nothing: made at 00:04 or
	 * at 23:58 on 14 March, its first day ends with 15 March (https://docs.ewaybillgst.gov.in/html/faq.html).
	 */
	it.each([
		['2027-03-14T00:04:00+05:30', 150, '2027-03-15T23:59:59+05:30'],
		['2027-03-14T23:58:00+05:30', 150, '2027-03-15T23:59:59+05:30'],
		['2027-03-31T23:58:00+05:30', 150, '2027-04-01T23:59:59+05:30'],
		['2028-02-28T18:00:00+05:30', 150, '2028-02-29T23:59:59+05:30'],
		['2028-02-28T18:00:00+05:30', 400, '2028-03-01T23:59:59+05:30'],
		['2027-12-31T00:04:00+05:30', 150, '2028-01-01T23:59:59+05:30'],
	])('an e-way bill made at %s for %s km is good until %s', (made, km, until) => {
		expect(Date.parse(eWayBillValidUntil(made, km))).toBe(Date.parse(until));
	});

	/**
	 * The interest on ₹365 of credit at 18% a year is 18 paise a day. From the day after the unpaid limit, 31 January, to
	 * the return's due day, 20 March: 29 and 20 days in 2028, 28 and 20 in 2027.
	 */
	it.each([
		['2028', 49, 882],
		['2027', 48, 864],
	])('interest from 1 February to 20 March %s is for %s days', (year, _days, paise) => {
		const reversal = {
			entryId: 'pe_1',
			dueOn: `${year}-01-31`,
			tax: { igst: 36_500, cgst: 0, sgst: 0 },
		};
		expect(rule37Interest([reversal], `${year}-03-20`, GST_LAW.entries).interest.igst).toBe(paise);
	});

	it.each([
		['2029-02-28', '2028-02-29', '2029-02-28'],
		['2029-03-01', '2029-03-01', '2030-02-28'],
		['2032-02-28', '2031-03-01', '2032-02-28'],
		['2032-02-29', '2032-02-29', '2033-02-28'],
	])('who joined on 29 February 2028 is, on %s, in the leave year from %s to %s', (day, start, end) => {
		expect(leaveYearOn({ fromJoining: true }, day, '2028-02-29')).toEqual({ start, end });
	});

	it('an asset that goes on 10 February is charged ten days of the 28 or 29', () => {
		expect([chargeToDay(28_000, '2027-02-10'), chargeToDay(29_000, '2028-02-10')]).toEqual([10_000, 10_000]);
		expect([chargeToDay(28_000, '2027-02-28'), chargeToDay(29_000, '2028-02-29')]).toEqual([28_000, 29_000]);
	});

	it('an amount due on 30 January is thirty days late on 29 February, or on 1 March of a year without one', () => {
		const late = (dueOn: string, asAt: string) => {
			const { days1to30, days31to60 } = ageingBuckets([{ dueOn, duePaise: 100 }], asAt);
			return [days1to30, days31to60];
		};
		expect([late('2028-01-30', '2028-02-29'), late('2028-01-30', '2028-03-01')]).toEqual([
			[100, 0],
			[0, 100],
		]);
		expect([late('2027-01-30', '2027-03-01'), late('2027-01-30', '2027-03-02')]).toEqual([
			[100, 0],
			[0, 100],
		]);
	});
});

describe('the day a limit is read by', () => {
	it('is the paper’s own: the day before the rule began there is no last day', () => {
		expect(entryInForce(GST_LAW.entries, 'self_invoice_days', '2024-10-31')).toBeNull();
		expect(gst('self_invoice_days', '2024-11-01').days).toBe(30);
	});
});
