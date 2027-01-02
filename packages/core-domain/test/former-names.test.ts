import type { CompanyNames, DocumentKind, TaxRuleSetContent } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { formerNameMonths, formerNamesOn } from '../src/details/former-names';
import { DOCUMENT_FIELDS_RULE_SET } from '../src/documents/index';
import { starterTemplates } from '../src/templates/index';

/**
 * "When a detail changes" (approved 31 Dec 2026): a company that changed its name prints the former one beside it, for as
 * long and on the papers the dated rules say (Companies Act 2013 s.12(3)).
 */
const entries = (
	starterTemplates('2027-01-02T00:00:00.000Z')
		.find((template) => template.code === DOCUMENT_FIELDS_RULE_SET)
		?.versions.at(-1)?.content as TaxRuleSetContent
).entries;
const row = (legalName: string, from: string | null, over: Partial<CompanyNames> = {}): CompanyNames => ({
	id: `${legalName} ${from}`,
	from,
	recordedAt: `${from ?? '2026-04-01'}T05:00:00.000Z`,
	recordedBy: null,
	kind: from ? 'day' : 'first',
	reason: null,
	legalName,
	tradeName: 'Saha Textile',
	pan: null,
	...over,
});
const on = (day: string) => ({ day, known: `${day}T12:00:00.000Z` });

describe('for how long a paper names the former name', () => {
	const months = (
		doc: DocumentKind,
		day = '2027-01-10',
		kind: 'private_limited' | 'proprietorship' = 'private_limited',
	) => formerNameMonths(entries, { doc, day, kind });

	it('takes the papers, the years, the kind of company and the day from the rules', () => {
		expect(months('revisionLetter')).toBe(24);
		expect(months('purchaseOrder')).toBe(24);
		// Whether it stands on tax invoices is the CA's to say: no entry names them yet.
		for (const doc of ['taxInvoice', 'creditNote', 'receipt', 'form16', 'stockCount'] as const)
			expect(months(doc), doc).toBeNull();
		expect(months('revisionLetter', '2014-03-31')).toBeNull();
		expect(months('revisionLetter', '2027-01-10', 'proprietorship')).toBeNull();
	});

	it('takes an entry for tax invoices as soon as there is one, and one counted in months', () => {
		const entry = entries.find(({ key }) => key === 'former_name')!;
		const yes = { ...entry, field: { ...entry.field!, papers: ['taxInvoice' as const] } };
		const asked = { doc: 'taxInvoice' as const, day: '2027-01-10', kind: 'private_limited' as const };
		expect(formerNameMonths([yes], asked)).toBe(24);
		expect(formerNameMonths([{ ...yes, count: { value: 18, unit: 'months' } }], asked)).toBe(18);
		expect(formerNameMonths([{ ...yes, count: undefined }], asked)).toBeNull();
		expect(formerNameMonths([{ ...yes, field: { ...yes.field, papers: undefined } }], asked)).toBeNull();
	});
});

describe('the names a company had before', () => {
	const changed = [row('Old Looms Pvt Ltd', null), row('New Looms Pvt Ltd', '2027-01-05')];

	it('names the former one from the day of the change, until the time is over', () => {
		expect(formerNamesOn(changed, on('2027-01-04'), 24)).toEqual([]);
		expect(formerNamesOn(changed, on('2027-01-05'), 24)).toEqual(['Old Looms Pvt Ltd']);
		expect(formerNamesOn(changed, on('2029-01-04'), 24)).toEqual(['Old Looms Pvt Ltd']);
		expect(formerNamesOn(changed, on('2029-01-05'), 24)).toEqual([]);
		expect(formerNamesOn([], on('2027-01-05'), 24)).toEqual([]);
	});

	it('names every one of the time, the newest first, and each once', () => {
		const twice = [...changed, row('Third Looms Pvt Ltd', '2027-06-01')];
		expect(formerNamesOn(twice, on('2027-06-02'), 24)).toEqual(['New Looms Pvt Ltd', 'Old Looms Pvt Ltd']);
		expect(formerNamesOn(twice, on('2029-02-01'), 24)).toEqual(['New Looms Pvt Ltd']);
		const back = [...twice, row('New Looms Pvt Ltd', '2027-07-01')];
		expect(formerNamesOn(back, on('2027-07-02'), 24)).toEqual(['Third Looms Pvt Ltd', 'Old Looms Pvt Ltd']);
	});

	it('leaves out a corrected spelling, another trade name and a change written down later', () => {
		const slip = [
			...changed,
			row('New Looms Private Limited', '2027-01-05', { kind: 'slip', recordedAt: '2027-01-08T05:00:00.000Z' }),
			row('NEW LOOMS PRIVATE LIMITED ', '2027-02-01', { tradeName: 'Looms' }),
		];
		expect(formerNamesOn(slip, on('2027-03-01'), 24)).toEqual(['Old Looms Pvt Ltd']);
		// A paper of 20 January typed in before February knows nothing of February's row.
		expect(formerNamesOn(slip, { day: '2027-01-20', known: '2027-01-06T00:00:00.000Z' }, 24)).toEqual([
			'Old Looms Pvt Ltd',
		]);
		expect(formerNamesOn(changed, { day: '2027-01-20', known: '2027-01-01T00:00:00.000Z' }, 24)).toEqual([]);
		// Rows written down in another order read the same.
		expect(formerNamesOn([...slip].reverse(), on('2027-03-01'), 24)).toEqual(['Old Looms Pvt Ltd']);
	});
});
