import type { TdsTerms } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { starterTemplates, TDS_FORM_SET, TDS_FORMS, TDS_SECTIONS_V4, tdsFormOn } from '../src/index';

const { entries } = TDS_FORMS;
const STATEMENTS: TdsTerms['form'][] = ['24Q', '26Q', '26QB', '26QC', '26QD', '27EQ'];
const named = (day: string) => STATEMENTS.map((form) => [form, tdsFormOn(entries, form, day)?.code ?? null]);

/** The statements' names under both Acts, as the income-tax portal's Form Mapping Guide gives them (read 2 Jan 2027). */
describe('what a TDS statement is called (RS-TDS-FORMS)', () => {
	it('keeps the 1961 Act’s numbers for sums paid or credited up to 31 March 2026', () => {
		expect(named('2026-03-31')).toEqual(STATEMENTS.map((id) => [id, id]));
	});

	it('gives the 2025 Act’s from 1 April 2026, one form for the three paid by PAN', () => {
		expect(named('2026-04-01')).toEqual([
			['24Q', '138'],
			['26Q', '140'],
			['26QB', '141'],
			['26QC', '141'],
			['26QD', '141'],
			['27EQ', '143'],
		]);
		expect(tdsFormOn(entries, '26QC', '2026-12-21')?.name).toBe('Rent paid by an individual');
	});

	it('names none where the set has no entry', () => {
		expect(tdsFormOn([], '26Q', '2026-12-21')).toBeNull();
		expect(tdsFormOn(entries, '26Q', '2020-12-21')).toBeNull();
	});

	it('names every statement a section of RS-TDS goes on, by the day it ends or, open, began', () => {
		const on = TDS_SECTIONS_V4.entries.flatMap(({ key, tds, from, to }) =>
			tds ? [{ key, tds, day: to ?? from }] : [],
		);
		expect(on.length).toBeGreaterThan(20);
		for (const { key, tds, day } of on) expect(tdsFormOn(entries, tds.form, day), `${key} ${day}`).not.toBeNull();
	});

	it('ships installable, each entry with its source, waiting for the CA', () => {
		expect(entries).toHaveLength(12);
		for (const entry of entries) expect(entry.source).toMatch(/Form Mapping Guide.*to be confirmed by the CA\.$/);
		const shipped = starterTemplates('2027-01-02T00:00:00.000Z').find((t) => t.code === TDS_FORM_SET);
		expect(shipped?.versions.map((v) => [v.version, v.validFrom])).toEqual([[1, '2027-01-02']]);
	});
});
