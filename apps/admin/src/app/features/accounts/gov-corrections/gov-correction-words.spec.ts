import { describe, expect, it } from 'vitest';

import {
	dayWords,
	figure,
	foundByWords,
	inr,
	periodWords,
	statusTone,
	statusWords,
	subtitleWords,
} from './gov-correction-words';

/** The register's words (pictures g1, g2): periods, who found it, the line under the number, where it stands. */
const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe('government corrections words', () => {
	it('writes figures without ₹ in tables and with it in sentences, a dash for nothing', () => {
		expect([figure(12_000_000), figure(0), inr(17_856_000), dayWords('2026-11-12')]).toEqual([
			'1,20,000.00',
			'—',
			'₹1,78,560.00',
			'12 Nov 2026',
		]);
	});

	it('names a year, a quarter and a month, with the return unless asked not to', () => {
		expect(periodWords({ period: { kind: 'year', year: '2023-24' }, returnType: null }, t)).toBe(
			'govc_period_year {"year":"2023-24"}',
		);
		expect(
			periodWords({ period: { kind: 'quarter', year: '2026-27', quarter: 2 }, returnType: 'TDS return' }, t),
		).toBe('govc_period_quarter {"quarter":2,"year":"2026-27"} · TDS return');
		expect(periodWords({ period: { kind: 'month', month: '2025-10' }, returnType: 'GSTR-1' }, t, false)).toBe(
			'Oct 2025',
		);
	});

	it('says who found it, the line under its number and where it stands', () => {
		expect([
			foundByWords({ foundBy: 'us', tax: 'gst' }, t),
			foundByWords({ foundBy: 'department', tax: 'income_tax' }, t),
		]).toEqual(['govc_found_us', 'govc_found_income_tax']);
		expect(subtitleWords({ form: 'assessment_order', tax: 'income_tax', whatWasWrong: 'x' }, t)).toBe(
			'govc_subtitle_order {"form":"govc_form_assessment_order","tax":"govc_tax_word_income_tax"}',
		);
		expect(subtitleWords({ form: 'drc03', tax: 'gst', whatWasWrong: 'Output tax missed on 3 invoices' }, t)).toBe(
			'Output tax missed on 3 invoices',
		);
		expect(statusWords({ status: 'paid', form: 'drc03' }, t)).toBe(
			'govc_status_paid {"form":"govc_form_short_drc03"}',
		);
		expect(statusWords({ status: 'under_appeal', form: 'drc03' }, t)).toBe('govc_status_under_appeal');
		expect([statusTone('paid'), statusTone('closed'), statusTone('open'), statusTone('under_appeal')]).toEqual([
			'success',
			'success',
			'pending',
			'pending',
		]);
	});
});
