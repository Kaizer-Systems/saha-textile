import { describe, expect, it } from 'vitest';

import { publishProblems, ruleSetProblems } from '../src/templates/rules';
import { starterTemplates } from '../src/templates/starter';
import { DUE_DATES, DUE_DATES_V2, DUE_DATES_V3 } from '../src/templates/starter-packs';

import type { AccountsTemplate, TaxRuleEntry, TaxRuleList, TaxRuleSetContent } from '@saha-textile/contracts';

/** The due-date rule set RS-DUE (accounts brief G3) in the template library, and its publishing checks (AT5). */

const now = '2026-11-24T08:00:00.000Z';
const library = starterTemplates(now);
const byCode = (code: string) => library.find((t) => t.code === code) as AccountsTemplate;
const due = byCode('RS-DUE');

const entry = (key: string, over: Partial<TaxRuleEntry> = {}): TaxRuleEntry => ({
	key,
	name: key,
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	from: '2017-07-01',
	to: null,
	source: 'CBIC notification',
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	due: null,
	...over,
});
const dueOn = {
	returnType: 'GSTR-3B' as const,
	scheme: null,
	day: 27,
	monthsAfter: 1,
	states: ['19'],
	period: '2026-12',
};
const set = (list: TaxRuleList, ...entries: TaxRuleEntry[]): TaxRuleSetContent => ({ kind: 'taxRules', list, entries });

describe('the due-date rule set in the library', () => {
	it('opens with the GST return due dates for every kind of company, from July 2017, to be confirmed by the CA', () => {
		expect(due).toMatchObject({
			kind: 'taxRules',
			name: 'GST return due dates',
			appliesTo: { all: true, kinds: [] },
			draft: null,
		});
		// v2 (25 Nov 2026) adds IFF, PMT-06, CMP-08, GSTR-4 and GSTR-6.
		expect(due.versions).toHaveLength(3);
		expect(due.versions[1]).toMatchObject({ version: 2, validFrom: '2026-11-25', content: DUE_DATES_V2 });
		expect(DUE_DATES_V2.entries.map((e) => e.due?.returnType)).toEqual([
			'GSTR-1',
			'GSTR-1',
			'GSTR-3B',
			'GSTR-3B',
			'GSTR-3B',
			'GSTR-9',
			'IFF',
			'PMT-06',
			'CMP-08',
			'GSTR-4',
			'GSTR-6',
		]);
		expect(due.versions[0]).toMatchObject({
			version: 1,
			validFrom: '2017-07-01',
			validTo: null,
			caReview: 'pending',
			content: DUE_DATES,
		});
		expect(due.versions[0]?.source).toContain('to be confirmed by the CA');
	});

	it('gives GSTR-4 two entries in version 3, each for its own years, and changes nothing else', () => {
		expect(due.versions[2]).toMatchObject({ version: 3, validFrom: '2026-12-26', content: DUE_DATES_V3 });
		const changed = DUE_DATES_V3.entries.filter((e) => !DUE_DATES_V2.entries.includes(e));
		expect(changed.map((e) => [e.key, e.from, e.to, e.due?.day, e.due?.monthsAfter])).toEqual([
			['gstr4_annual', '2022-04-01', '2024-03-31', 30, 1],
			['gstr4_annual', '2024-04-01', null, 30, 3],
		]);
		expect(DUE_DATES_V3.entries).toHaveLength(DUE_DATES_V2.entries.length + 1);
	});

	it('publishes as it stands, and with a month’s extension added', () => {
		for (const content of [DUE_DATES, DUE_DATES_V2, DUE_DATES_V3])
			expect(ruleSetProblems(due, content, library)).toEqual([]);
		const extended = { ...DUE_DATES, entries: [...DUE_DATES.entries, entry('ext_2026_12_wb', { due: dueOn })] };
		expect(ruleSetProblems(due, extended, library)).toEqual([]);
	});
});

describe('the publishing checks for due dates', () => {
	it('refuses a due-date entry without its due date', () => {
		expect(ruleSetProblems(due, set('dueDates', entry('ext_2026_12_wb')), library)).toEqual([
			'template_entry_due:ext_2026_12_wb',
		]);
	});

	it('refuses a due date in any other list', () => {
		for (const list of ['reverseCharge', 'tds', 'limits'] as const)
			expect(
				ruleSetProblems(
					due,
					set(list, entry('stray', { due: dueOn, limitINR: 1_000, limitPer: 'year' })),
					library,
				),
			).toEqual(['template_entry_due:stray']);
	});

	it('asks an amount only of TDS sections and limits, never of due dates or the reverse-charge list', () => {
		expect(ruleSetProblems(due, set('dueDates', entry('a', { due: dueOn })), library)).toEqual([]);
		expect(ruleSetProblems(due, set('reverseCharge', entry('b')), library)).toEqual([]);
		expect(ruleSetProblems(due, set('tds', entry('c')), library)).toEqual(['template_entry_limit:c']);
		expect(ruleSetProblems(due, set('limits', entry('d')), library)).toEqual(['template_entry_limit:d']);
	});

	it('stops a draft of the due dates that lost an entry’s due date from publishing', () => {
		const broken = {
			...DUE_DATES,
			entries: DUE_DATES.entries.map((e) => (e.key === 'gstr9_annual' ? { ...e, due: null } : e)),
		};
		const draft: AccountsTemplate = {
			...due,
			draft: { content: broken, validFrom: '2027-04-01', source: 'CA', notes: '', savedAt: now, savedBy: null },
		};
		expect(publishProblems(draft, library)).toContain('template_entry_due:gstr9_annual');
	});
});
