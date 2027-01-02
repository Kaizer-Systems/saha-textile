import type { AccountsTemplate, TaxRuleEntry, TaxRuleSetContent, TdsTerms } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	type RuleUse,
	changedSpan,
	datesOverlap,
	entriesInForce,
	entryInForce,
	entryInScope,
	entryTestedOn,
	entryOfRef,
	inForceOn,
	overlappingKeys,
	ruleImpact,
	ruleRef,
	sameFigures,
	sameThing,
	tdsTestDay,
} from '../src/templates/rule-lookup';
import { publishDraft, publishProblems, ruleSetChanges, ruleSetProblems } from '../src/templates/rules';
import { starterTemplates } from '../src/templates/starter';

/**
 * F-01 (owner, 12 Dec 2026): rules for the same thing co-exist with different boundary dates and apply by the
 * document's own date, never the version's publish day or today.
 */

const entry = (key: string, over: Partial<TaxRuleEntry> = {}): TaxRuleEntry => ({
	key,
	name: key,
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	from: '2017-07-01',
	to: null,
	source: 'test',
	caReview: 'pending',
	limitINR: 10_000,
	limitPer: 'payment',
	due: null,
	...over,
});
const tds = (over: Partial<TdsTerms> = {}): TdsTerms => ({
	effect: 'deduct',
	deductors: null,
	test: { test: 'always' },
	onExcess: false,
	noPanRatePercent: null,
	form: '26Q',
	tanNeeded: true,
	deductAt: 'payment_or_credit',
	...over,
});

/** s.40A(3)'s cash limit: ₹20,000 until 31 March 2017, ₹10,000 from 1 April 2017 (two entries of one key). */
const old = entry('cash_payment_one_person', { limitINR: 20_000, to: '2017-03-31', from: '2008-04-01' });
const now = entry('cash_payment_one_person', { limitINR: 10_000, from: '2017-04-01' });

describe('rules apply by the document’s own date (F-01)', () => {
	it('takes the entry in force on each side of the boundary', () => {
		const entries = [old, now];
		expect(entryInForce(entries, 'cash_payment_one_person', '2017-03-31')?.limitINR).toBe(20_000);
		expect(entryInForce(entries, 'cash_payment_one_person', '2017-04-01')?.limitINR).toBe(10_000);
		expect(entryInForce(entries, 'cash_payment_one_person', '2008-03-31')).toBeNull();
		expect(entryInForce(entries, 'nothing', '2020-01-01')).toBeNull();
		expect(inForceOn(old, '2017-03-31')).toBe(true);
		expect(inForceOn(old, '2017-04-01')).toBe(false);
		expect(entriesInForce(entries, '2020-01-01')).toEqual([now]);
	});

	it('picks by code, kinds, deductor class and State', () => {
		const firm = entry('rent', { code: '194-I', kinds: ['partnership'], tds: tds({ deductors: ['firm'] }) });
		const person = entry('rent', { code: '194-IB', tds: tds({ deductors: ['individual_huf'] }) });
		const due = entry('pt', { due: dueOf({ states: ['19'] }) });
		expect(entryInForce([firm, person], 'rent', '2020-01-01', { kind: 'partnership', deductor: 'firm' })).toBe(
			firm,
		);
		expect(entryInForce([firm, person], 'rent', '2020-01-01', { kind: 'proprietorship' })).toBe(person);
		expect(entryInForce([firm, person], 'rent', '2020-01-01', undefined, '194-IB')).toBe(person);
		expect(entryInScope(person, { kind: 'llp', deductor: 'firm' })).toBe(false);
		expect(entryInScope(person, { kind: 'llp', deductor: null })).toBe(true);
		expect(entryInScope(due, { kind: 'llp', state: '19' })).toBe(true);
		expect(entryInScope(due, { kind: 'llp', state: '16' })).toBe(false);
		expect(entryInScope(due, { kind: 'llp' })).toBe(true);
		expect(entryInScope(entry('x'), { kind: 'llp', state: '16' })).toBe(true);
	});
});

const dueOf = (over: Partial<NonNullable<TaxRuleEntry['due']>> = {}): NonNullable<TaxRuleEntry['due']> => ({
	returnType: 'GSTR-1',
	scheme: null,
	day: 11,
	monthsAfter: 1,
	states: [],
	period: null,
	...over,
});

describe('the law’s own test date (F-01, second pass)', () => {
	it('reads an entry on the kind of day the law tests it on, and refuses another kind', () => {
		const cash = [{ ...now, testedOn: 'cash_moved' as const }];
		expect(
			entryTestedOn(cash, 'cash_payment_one_person', { date: 'cash_moved', day: '2020-01-01' })?.limitINR,
		).toBe(10_000);
		expect(() =>
			entryTestedOn(cash, 'cash_payment_one_person', { date: 'document_date', day: '2020-01-01' }),
		).toThrow('rule_test_date:cash_payment_one_person:cash_moved');
		// An entry that names no test date, or none in force, is read as asked.
		expect(entryTestedOn([now], 'cash_payment_one_person', { date: 'document_date', day: '2020-01-01' })).toBe(now);
		expect(entryTestedOn(cash, 'cash_payment_one_person', { date: 'document_date', day: '2001-01-01' })).toBeNull();
	});

	it('tests TDS on the earlier of credit in the books and payment', () => {
		expect(tdsTestDay('2025-03-31', '2025-04-05')).toBe('2025-03-31');
		expect(tdsTestDay('2025-04-05', '2025-03-31')).toBe('2025-03-31');
		expect(tdsTestDay(null, '2025-04-05')).toBe('2025-04-05');
		expect(tdsTestDay('2025-04-05', null)).toBe('2025-04-05');
		expect(tdsTestDay(null, null)).toBeNull();
	});
});

describe('the same thing never overlaps (publish check)', () => {
	it('finds overlapping dated entries of one thing, and lets disjoint dates and scopes co-exist', () => {
		expect(overlappingKeys([old, now])).toEqual([]);
		expect(overlappingKeys([old, { ...now, from: '2017-03-31' }])).toEqual(['cash_payment_one_person']);
		expect(datesOverlap(now, { ...now, from: '2030-01-01' })).toBe(true);
		expect(datesOverlap(old, { ...old, from: '2017-04-01', to: '2018-01-01' })).toBe(false);
		// Different codes, kinds, deductors, effects, States, schemes, periods, months, returns, fields, bands: other things.
		const base = entry('k');
		expect(sameThing(base, { ...base, key: 'other' })).toBe(false);
		expect(sameThing(base, { ...base, code: '1' })).toBe(false);
		expect(sameThing({ ...base, kinds: ['llp'] }, { ...base, kinds: ['partnership'] })).toBe(false);
		expect(sameThing({ ...base, kinds: ['llp'] }, base)).toBe(true);
		const ind = { ...base, tds: tds({ deductors: ['individual_huf'] }) };
		expect(sameThing(ind, { ...base, tds: tds({ deductors: ['firm', 'company'] }) })).toBe(false);
		expect(sameThing(ind, { ...base, tds: tds({ effect: 'higher_rate' }) })).toBe(false);
		const due = { ...base, due: dueOf({ states: ['19'], scheme: 'qrmp', months: [3] }) };
		expect(sameThing(due, { ...base, due: dueOf({ states: ['16'] }) })).toBe(false);
		expect(sameThing(due, { ...base, due: dueOf({ states: ['19'], scheme: 'monthly' }) })).toBe(false);
		expect(sameThing(due, { ...base, due: dueOf({ states: ['19'], scheme: null, months: [3] }) })).toBe(true);
		expect(sameThing(due, { ...base, due: dueOf({ states: ['19'], period: '2026-03' }) })).toBe(false);
		expect(sameThing(due, { ...base, due: dueOf({ states: ['19'], months: [6] }) })).toBe(false);
		expect(sameThing(due, { ...base, due: dueOf({ states: ['19'], returnType: 'GSTR-3B' }) })).toBe(false);
		const field = { ...base, field: { documents: 'gst' as const, line: 'pan' as const, print: 'ticked' as const } };
		expect(sameThing(field, { ...field, field: { ...field.field, line: 'gstin' } })).toBe(false);
		const low = {
			...base,
			hsnRate: { aboveINR: null, upToINR: 1_000, priceBasis: 'tax_included_unit_price' as const },
		};
		const high = {
			...base,
			hsnRate: { aboveINR: 1_000, upToINR: null, priceBasis: 'tax_included_unit_price' as const },
		};
		expect(sameThing(low, high)).toBe(false);
		expect(sameThing(low, { ...low, hsnRate: { ...low.hsnRate, upToINR: 2_500 } })).toBe(true);
		expect(sameThing(low, base)).toBe(true);
	});

	it('refuses an overlap when publishing, and every starter rule set passes its own checks', () => {
		const library = starterTemplates('2026-12-12T00:00:00.000Z');
		const set = { code: 'RS-X', appliesTo: { all: true, kinds: [] } };
		const content = (entries: TaxRuleEntry[]): TaxRuleSetContent => ({ kind: 'taxRules', list: 'limits', entries });
		expect(ruleSetProblems(set, content([old, now]), library)).toEqual([]);
		expect(ruleSetProblems(set, content([old, { ...now, from: '2017-01-01' }]), library)).toEqual([
			'template_entry_overlap:cash_payment_one_person',
		]);
		for (const template of library.filter((t) => t.kind === 'taxRules'))
			for (const version of template.versions)
				expect([
					template.code,
					version.version,
					ruleSetProblems(template, version.content as never, library),
				]).toEqual([template.code, version.version, []]);
	});
});

describe('each list’s own values stay in it', () => {
	const library = starterTemplates('2026-12-12T00:00:00.000Z');
	const set = { code: 'RS-X', appliesTo: { all: true, kinds: [] } };
	const check = (list: TaxRuleSetContent['list'], e: TaxRuleEntry) =>
		ruleSetProblems(set, { kind: 'taxRules', list, entries: [e] }, library);

	it('names a value out of place', () => {
		expect(check('limits', entry('a', { due: dueOf() }))).toEqual(['template_entry_due:a']);
		expect(check('lawValues', entry('a', { due: dueOf() }))).toEqual([]);
		expect(check('dueDates', entry('a', { limitINR: null }))).toEqual(['template_entry_due:a']);
		expect(check('limits', entry('a', { tds: tds() }))).toEqual(['template_entry_tds:a']);
		expect(check('tds', entry('a', { tds: null }))).toEqual([]);
		expect(check('documentFields', entry('a'))).toEqual(['template_entry_field:a']);
		const field = { documents: 'gst' as const, line: 'pan' as const, print: 'ticked' as const };
		expect(check('documentFields', entry('a', { field }))).toEqual([]);
		expect(check('lawValues', entry('a', { field }))).toEqual(['template_entry_field:a']);
		// A former name needs its papers and its years; a value counted so stands nowhere else among the document lines.
		const count = { value: 2, unit: 'years' as const };
		const former = {
			documents: 'named' as const,
			papers: ['payslip' as const],
			line: 'formerName' as const,
			print: 'locked' as const,
		};
		expect(check('documentFields', entry('a', { field: former, count }))).toEqual([]);
		expect(check('documentFields', entry('a', { field: former }))).toEqual(['template_entry_field:a']);
		expect(check('documentFields', entry('a', { field: { ...former, papers: undefined }, count }))).toEqual([
			'template_entry_field:a',
		]);
		expect(check('documentFields', entry('a', { field, count }))).toEqual(['template_entry_value:a']);
		expect(check('hsnRates', entry('a', { code: '6x' }))).toEqual(['template_entry_hsn:a']);
		expect(check('hsnRates', entry('a', { code: '61' }))).toEqual([]);
		const band = { aboveINR: null, upToINR: 1, priceBasis: 'tax_included_unit_price' as const };
		expect(check('lawValues', entry('a', { hsnRate: band }))).toEqual(['template_entry_hsn:a']);
		// A band holds for some price: one that ends where it starts, or below, holds for none.
		const priced = (aboveINR: number | null, upToINR: number | null) =>
			check('hsnRates', entry('a', { code: '61', hsnRate: { ...band, aboveINR, upToINR } }));
		expect([priced(1, 2), priced(0, null), priced(null, 0)]).toEqual([[], [], []]);
		expect([priced(2, 2), priced(3, 2)]).toEqual([['template_entry_band:a'], ['template_entry_band:a']]);
		expect(check('limits', entry('a', { days: 180 }))).toEqual(['template_entry_value:a']);
		expect(check('limits', entry('a', { window: { fromDayOfLastMonth: 1, daysAfterYearEnd: 15 } }))).toEqual([
			'template_entry_value:a',
		]);
		expect(check('lawValues', entry('a', { days: 180 }))).toEqual([]);
		expect(check('limits', entry('a', { count: { value: 72, unit: 'months' } }))).toEqual([
			'template_entry_value:a',
		]);
		expect(check('limits', entry('a', { month: 4 }))).toEqual(['template_entry_value:a']);
	});

	it('names a deductor test whose limit or section does not exist', () => {
		const turnover = (limits: string[]) => tds({ test: { test: 'prev_year_turnover_above', limits } });
		expect(check('tds', entry('a', { tds: turnover(['tds_deductor_turnover_business']) }))).toEqual([]);
		expect(check('tds', entry('a', { tds: turnover(['nowhere']) }))).toEqual(['template_entry_test:a']);
		const notLiable = (keys: string[]) => tds({ test: { test: 'not_liable_under', keys } });
		expect(check('tds', entry('a', { tds: notLiable(['a']) }))).toEqual(['template_entry_test:a']);
		expect(check('tds', entry('a', { tds: notLiable(['b']) }))).toEqual(['template_entry_test:a']);
		expect(
			ruleSetProblems(
				set,
				{ kind: 'taxRules', list: 'tds', entries: [entry('a', { tds: notLiable(['b']) }), entry('b')] },
				library,
			),
		).toEqual([]);
		// An unpublished limits set adds no keys.
		const drafted = { ...(library.find((t) => t.code === 'RS-LIMITS') as AccountsTemplate), versions: [] };
		expect(
			ruleSetProblems(
				set,
				{ kind: 'taxRules', list: 'tds', entries: [entry('a', { tds: turnover(['tax_audit_turnover']) })] },
				[drafted],
			),
		).toEqual(['template_entry_test:a']);
	});
});

describe('a rule set’s version is dated the day it is published (F-01)', () => {
	const library = starterTemplates('2026-12-12T00:00:00.000Z');
	const limits = library.find((t) => t.code === 'RS-LIMITS') as AccountsTemplate;
	const latest = limits.versions.at(-1)?.content as TaxRuleSetContent;

	it('publishes with a typed date before the newest version, dates it on publish and closes no version', () => {
		const draft: AccountsTemplate = {
			...limits,
			draft: {
				content: { ...latest, entries: [...latest.entries, entry('new_limit', { from: '2017-04-01' })] },
				validFrom: '2001-01-01',
				source: '',
				notes: '',
				savedAt: '2026-12-12T00:00:00.000Z',
				savedBy: null,
			},
		};
		expect(publishProblems(draft, library)).toEqual([]);
		const done = publishDraft(draft, 'usr_ca', '2026-12-20T20:00:00.000Z');
		// 20:00 UTC is the next day in India.
		expect(done.versions.at(-1)?.validFrom).toBe('2026-12-21');
		expect(done.versions.slice(0, -1).map((v) => v.validTo)).toEqual(limits.versions.map((v) => v.validTo));
	});
});

describe('compare with the newest version, entry by entry (AT5 with F-01)', () => {
	const set = (...entries: TaxRuleEntry[]): TaxRuleSetContent => ({ kind: 'taxRules', list: 'limits', entries });

	it('pairs one thing’s dated entries by their first day, and a lone one on each side with each other', () => {
		const before = set(old, now, entry('lone', { limitINR: 1 }));
		const after = set(
			old,
			{ ...now, limitINR: 12_000, name: 'Cash paid' },
			entry('lone', { limitINR: 2, from: '2018-01-01' }),
			entry('fresh'),
		);
		expect(ruleSetChanges(before, after)).toEqual({
			added: ['fresh'],
			removed: [],
			renamed: ['Cash paid'],
			changed: ['Cash paid', 'lone'],
		});
		// Two new periods for a thing with one old one: the matching first day pairs, the other is added.
		expect(ruleSetChanges(set(old), set(old, now))).toEqual({
			added: ['cash_payment_one_person'],
			removed: [],
			renamed: [],
			changed: [],
		});
		// Two periods each side, none on the same day: added and removed.
		const shifted = set({ ...old, from: '2009-01-01' }, { ...now, from: '2017-05-01' });
		expect(ruleSetChanges(set(old, now), shifted)).toEqual({
			added: ['cash_payment_one_person', 'cash_payment_one_person'],
			removed: ['cash_payment_one_person', 'cash_payment_one_person'],
			renamed: [],
			changed: [],
		});
	});
});

describe('documents keep the entry they used, and a newer version lists what it would change (F-01)', () => {
	// v1: 194H at 5% with no end; v2 (published 12 Dec 2026, but law from 1 Oct 2024): 5% to 30 Sep 2024, 2% after.
	const v1 = [entry('commission', { code: '194H', ratePercent: 5, from: '2024-04-01' })];
	const v2 = [
		entry('commission', { code: '194H', ratePercent: 5, from: '2024-04-01', to: '2024-09-30' }),
		entry('commission', { code: '194H', ratePercent: 2, from: '2024-10-01' }),
	];
	const use = (
		id: string,
		date: string,
		locked = false,
		ref = ruleRef('RS-TDS', 1, v1, v1[0] as TaxRuleEntry),
	): RuleUse => ({
		documentType: 'payment',
		documentId: id,
		number: `PV/${id}`,
		date,
		ref,
		locked,
	});

	it('keeps a readable reference that finds its entry again', () => {
		const ref = ruleRef('RS-TDS', 2, v2, v2[1] as TaxRuleEntry);
		expect(ref).toEqual({
			setCode: 'RS-TDS',
			version: 2,
			entry: 1,
			key: 'commission',
			code: '194H',
			from: '2024-10-01',
		});
		expect(entryOfRef(v2, ref)).toBe(v2[1]);
		expect(entryOfRef(v2, { ...ref, entry: 0 })).toBeNull();
		expect(entryOfRef(v2, { ...ref, entry: 5 })).toBeNull();
		expect(entryOfRef(v2, { ...ref, code: '194C' })).toBeNull();
		expect(entryOfRef(v2, { ...ref, key: 'other' })).toBeNull();
		expect(sameFigures(v1[0] as TaxRuleEntry, v2[0] as TaxRuleEntry)).toBe(true);
		expect(sameFigures(v1[0] as TaxRuleEntry, v2[1] as TaxRuleEntry)).toBe(false);
	});

	it('takes another way of splitting a TDS challan for another figure', () => {
		const line = entry('rent_building', { code: '1009', challan: { companyPan: 'C' } });
		expect(sameFigures(line, { ...line })).toBe(true);
		expect(sameFigures(line, { ...line, challan: { companyPan: null } })).toBe(false);
		expect(sameFigures(line, entry('rent_building', { code: '1009' }))).toBe(false);
	});

	it('lists documents on the changed side in open periods, counts locked ones, and leaves the rest', () => {
		const impact = ruleImpact({
			setCode: 'RS-TDS',
			version: 2,
			candidate: v2,
			versions: new Map([[1, v1]]),
			uses: [
				use('before', '2024-09-30'),
				use('after', '2024-10-01'),
				use('later', '2025-01-15'),
				use('filed', '2024-11-05', true),
				use('lockedmonth', '2024-12-10'),
				// A document that read two entries of the set is kept once.
				use('lockedmonth', '2024-12-10'),
				{ ...use('other-set', '2024-12-01'), ref: { ...use('x', '2024-12-01').ref, setCode: 'RS-LIMITS' } },
			],
			scope: { kind: 'proprietorship' },
			lockedMonths: new Set(['2024-12']),
		});
		expect(impact.documents.map((d) => [d.documentId, d.wouldUse?.from, d.wouldUse?.version])).toEqual([
			['after', '2024-10-01', 2],
			['later', '2024-10-01', 2],
		]);
		expect(impact.keptLocked).toBe(2);
		expect(impact.documents[0]?.used).toEqual(use('after', '2024-10-01').ref);
	});

	it('lists a document whose entry the newer version drops, or whose own entry can no longer be found', () => {
		const impact = ruleImpact({
			setCode: 'RS-TDS',
			version: 2,
			candidate: [],
			versions: new Map(),
			uses: [use('gone', '2024-06-01'), use('also', '2024-06-02')],
			scope: { kind: 'proprietorship' },
			lockedMonths: new Set(),
		});
		expect(impact.documents.map((d) => [d.documentId, d.wouldUse])).toEqual([
			['gone', null],
			['also', null],
		]);
		const same = ruleImpact({
			setCode: 'RS-TDS',
			version: 2,
			candidate: v2,
			versions: new Map([[1, v1]]),
			uses: [use('b', '2024-06-01'), use('a', '2024-06-01')],
			scope: { kind: 'proprietorship' },
			lockedMonths: new Set(),
		});
		expect(same.documents).toEqual([]);
		const sorted = ruleImpact({
			setCode: 'RS-TDS',
			version: 2,
			candidate: [],
			versions: new Map(),
			uses: [use('b', '2024-06-01'), use('a', '2024-06-01')],
			scope: { kind: 'proprietorship' },
			lockedMonths: new Set(),
		});
		expect(sorted.documents.map((d) => d.documentId)).toEqual(['a', 'b']);
	});

	it('finds the span of days a newer version changes', () => {
		expect(changedSpan(v1, v1)).toBeNull();
		expect(changedSpan(v1, v2)).toEqual({ from: '2024-04-01', to: null });
		const closed = [entry('k', { from: '2020-01-01', to: '2020-12-31' })];
		expect(changedSpan([], closed)).toEqual({ from: '2020-01-01', to: '2020-12-31' });
		expect(changedSpan(closed, [...closed, entry('k', { from: '2021-01-01', to: '2021-06-30' })])).toEqual({
			from: '2021-01-01',
			to: '2021-06-30',
		});
	});
});
