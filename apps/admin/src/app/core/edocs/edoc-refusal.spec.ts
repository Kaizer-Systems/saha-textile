import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { edocRefusal } from './edoc-refusal';

const t = (key: string, params?: Record<string, unknown>) =>
	params ? `${key}(${Object.values(params).join('|')})` : key;
const words = (lang: string) =>
	JSON.parse(readFileSync(`public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string | undefined>;

describe('why an e-invoice or e-way bill was refused', () => {
	it('keeps the government system’s own code and sentence', () => {
		expect(edocRefusal('eInvoice', '2150: Duplicate IRN', t)).toBe('edoc_problem_refused(2150: Duplicate IRN)');
		expect(edocRefusal('eWayBill', '312: Bad PIN', t)).toBe('ewb_problem_refused(312: Bad PIN)');
		// A sentence that came without its code is still theirs.
		expect(edocRefusal('eInvoice', 'Invalid Token', t)).toBe('edoc_problem_refused(Invalid Token)');
	});

	it('says in words what our own check found, one sentence for each', () => {
		expect(edocRefusal('eInvoice', 'hsn_digits', t)).toBe('edoc_not_sent(edoc_check_hsn_digits)');
		expect(edocRefusal('eInvoice', 'einvoice_buyer_needs_gstin, doc_date_too_old', t)).toBe(
			'edoc_not_sent(edoc_check_einvoice_buyer_needs_gstin edoc_check_doc_date_too_old)',
		);
	});

	it('has words in both languages for every reason the check can give', () => {
		const rules = readFileSync('../../packages/core-domain/src/edocs/edoc-rules.ts', 'utf8');
		const check = rules.split('export function eInvoiceProblems')[1]?.split('\nexport ')[0] ?? '';
		const codes = [...check.matchAll(/problems\.push\('([a-z_]+)'\)/g)].map((match) => match[1]);
		expect(codes).toHaveLength(16);
		// The order's own check, before there is a document to check: the address of an older invoice isn't known.
		codes.push('billed_address_unknown');
		const [en, bn] = [words('en'), words('bn')];
		expect(codes.filter((code) => !en[`edoc_check_${code}`] || !bn[`edoc_check_${code}`])).toEqual([]);
	});
});
