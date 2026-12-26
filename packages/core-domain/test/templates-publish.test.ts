import { describe, expect, it } from 'vitest';

import {
	chartChanges,
	publishDraft,
	publishProblems,
	published,
	ruleSetChanges,
	ruleSetProblems,
	whatOpens,
} from '../src/templates/rules';
import { starterTemplates } from '../src/templates/starter';

import type {
	AccountsTemplate,
	ChartTemplateContent,
	TaxRuleEntry,
	TaxRuleSetContent,
	TemplateVersion,
} from '@saha-textile/contracts';

/** The template builder (accounts templates plan AT2, AT3): drafts, the publishing checks and Publish. */

const now = '2026-11-24T08:00:00.000Z';
const library = starterTemplates(now);
const byCode = (code: string) => library.find((t) => t.code === code) as AccountsTemplate;
const latestChart = (code: string) => {
	const t = byCode(code);
	return t.versions[t.versions.length - 1]?.content as ChartTemplateContent;
};
const dayAfter = (day: string) => new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
/** A draft that starts, when no day is given, the day after the newest version does. */
const draftOf = (
	template: AccountsTemplate,
	content: unknown,
	validFrom = dayAfter(template.versions[template.versions.length - 1]?.validFrom.slice(0, 10) ?? '2026-12-01'),
): AccountsTemplate => ({
	...template,
	draft: {
		content: content as ChartTemplateContent,
		validFrom,
		source: 'Deed clause 7',
		notes: '',
		savedAt: now,
		savedBy: null,
	},
});
const ledger = (key: string, groupKey: string, roles: string[] = []) => ({
	key,
	name: key,
	groupKey,
	handPosting: true,
	roles,
	ruleSetCode: null,
	source: '',
});

describe('templates only drafted', () => {
	it('are used by nothing until published', () => {
		const fresh: AccountsTemplate = { ...byCode('CH-FIRM'), code: 'CH-FIRM-X', versions: [] };
		expect(published([...library, fresh]).map((t) => t.code)).not.toContain('CH-FIRM-X');
		expect(whatOpens([...library, fresh], 'partnership', '2026-11-24').charts.map((c) => c.code)).toEqual([
			'CH-COMMON',
			'CH-FIRM',
		]);
	});
});

describe('the publishing checks (AT3)', () => {
	it('passes a whole chart that starts after the newest version', () => {
		const firm = byCode('CH-FIRM');
		const content = latestChart('CH-FIRM');
		const more = { ...content, ledgers: [...content.ledgers, ledger('partner_b_loan', 'capital_account')] };
		expect(publishProblems(draftOf(firm, more), library)).toEqual([]);
	});

	it('wants a draft, of the template’s type, after the newest version', () => {
		expect(publishProblems(byCode('CH-FIRM'), library)).toEqual(['template_no_draft']);
		const rcm = byCode('RS-RCM');
		expect(
			publishProblems(draftOf(rcm, { kind: 'chart', groups: [], ledgers: [] }, '2017-07-01'), library),
		).toEqual(['template_wrong_kind', 'template_dates_overlap']);
		expect(
			publishProblems(
				draftOf(rcm, { kind: 'taxRules', list: 'reverseCharge', entries: [] }, '2027-01-01'),
				library,
			),
		).toEqual([]);
	});

	it('names a broken chart, a role no ledger plays, and a role played twice, for each kind', () => {
		const prop = byCode('CH-PROP');
		const content = latestChart('CH-PROP');
		const lost = { ...content, ledgers: [...content.ledgers, ledger('stray', 'nowhere')] };
		expect(publishProblems(draftOf(prop, lost), library)).toEqual(['template_unknown_group:stray']);
		const twice = { ...content, ledgers: [...content.ledgers, ledger('till_cash', 'cash_in_hand', ['cash'])] };
		expect(publishProblems(draftOf(prop, twice), library)).toEqual(['template_role_ambiguous:cash']);
		const common = byCode('CH-COMMON');
		const shared = latestChart('CH-COMMON');
		const noCash = { ...shared, ledgers: shared.ledgers.filter((l) => l.key !== 'cash') };
		const problems = publishProblems(draftOf(common, noCash), library);
		expect(problems).toContain('template_role_missing:cash:proprietorship');
		expect(problems).toContain('template_role_missing:cash:private_limited');
	});

	it('checks a brand-new chart against what each of its kinds opens', () => {
		const fresh: AccountsTemplate = {
			...byCode('CH-FIRM'),
			code: 'CH-FIRM-NEW',
			versions: [],
			appliesTo: { all: false, kinds: ['partnership'] },
		};
		const content = { kind: 'chart', groups: [], ledgers: [ledger('partner_b', 'capital_account')] };
		expect(publishProblems(draftOf(fresh, content), [...library, fresh])).toEqual([]);
	});
});

describe('changes from the newest version', () => {
	it('lists what the draft adds, removes and renames', () => {
		const before = latestChart('CH-PROP');
		const after = {
			...before,
			ledgers: [
				...before.ledgers
					.filter((l) => l.key !== 'drawings')
					.map((l) => (l.key === 'capital' ? { ...l, name: 'Owner capital' } : l)),
				ledger('owner_bonus', 'capital_account'),
			],
		};
		expect(chartChanges(before, after)).toEqual({
			added: ['owner_bonus'],
			removed: ['Drawings'],
			renamed: ['Owner capital'],
			changed: [],
		});
		expect(chartChanges(null, { kind: 'chart', groups: [], ledgers: [ledger('x', 'g')] }).added).toEqual(['x']);
	});
});

describe('Publish', () => {
	it('turns the draft into the next version, ending the one before the day before', () => {
		const firm = { ...byCode('CH-FIRM'), versions: [byCode('CH-FIRM').versions[0] as TemplateVersion] };
		const published1 = publishDraft(draftOf(firm, latestChart('CH-FIRM'), '2027-04-01'), 'adm_owner', now);
		expect(published1.draft).toBeNull();
		expect(published1.versions.map((v) => [v.version, v.validFrom, v.validTo, v.publishedBy])).toEqual([
			[1, firm.versions[0]?.validFrom, '2027-03-31', null],
			[2, '2027-04-01', null, 'adm_owner'],
		]);
		const first = publishDraft(draftOf({ ...firm, versions: [] }, latestChart('CH-FIRM')), null, now);
		expect(first.versions.map((v) => v.version)).toEqual([1]);
		expect(publishDraft(firm, null, now)).toBe(firm);
		const ended = publishDraft(
			draftOf(
				{
					...firm,
					versions: [
						{ ...(firm.versions[0] as TemplateVersion), validTo: '2026-01-31' },
						{ ...(firm.versions[0] as TemplateVersion), version: 2, validFrom: '2028-01-01' },
					],
				},
				latestChart('CH-FIRM'),
				'2027-04-01',
			),
			null,
			now,
		);
		expect(ended.versions.map((v) => v.validTo)).toEqual(['2026-01-31', null, null]);
	});
});

const entry = (key: string, over: Partial<TaxRuleEntry> = {}): TaxRuleEntry => ({
	key,
	due: null,
	name: key,
	code: '998212',
	ratePercent: 18,
	expenseRole: 'legal_fees',
	kinds: null,
	from: '2017-07-01',
	to: null,
	source: '13/2017',
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	...over,
});
const rules = (...entries: TaxRuleEntry[]): TaxRuleSetContent => ({ kind: 'taxRules', list: 'reverseCharge', entries });

describe('tax rule sets (AT5)', () => {
	it('publishes the reverse-charge list when every kind’s chart has the ledgers its entries post to', () => {
		const rcm = byCode('RS-RCM');
		const latest = rcm.versions[rcm.versions.length - 1]?.content;
		expect(publishProblems(draftOf(rcm, latest, '2027-01-01'), library)).toEqual([]);
		// An entry with nothing to post (a TDS section, a limit) needs no ledger.
		expect(ruleSetProblems(rcm, rules(entry('tds_rent', { expenseRole: null })), library)).toEqual([]);
	});

	it('refuses a thing whose dated entries overlap, an entry ending before it starts, and kinds the set is not for', () => {
		const firmOnly = { code: 'RS-FIRM', appliesTo: { all: false, kinds: ['partnership' as const] } };
		expect(
			ruleSetProblems(
				firmOnly,
				rules(
					entry('a'),
					entry('a'),
					entry('b', { to: '2017-06-30' }),
					entry('c', { kinds: ['llp'] }),
					entry('d', { kinds: ['partnership'] }),
				),
				library,
			),
		).toEqual(['template_entry_overlap:a', 'template_entry_dates:b', 'template_entry_kind:c']);
		expect(ruleSetProblems(firmOnly, rules(entry('e', { to: '2030-01-01' })), library)).toEqual([]);
		// F-01: the same key twice with dates that never overlap is two periods of one rule, not a clash.
		expect(
			ruleSetProblems(
				firmOnly,
				rules(entry('a', { to: '2025-03-31' }), entry('a', { from: '2025-04-01', ratePercent: 12 })),
				library,
			),
		).toEqual([]);
	});

	it('names an expense role no ledger plays, only for the kinds the entry applies to', () => {
		const rcm = byCode('RS-RCM');
		expect(
			ruleSetProblems(rcm, rules(entry('yacht', { expenseRole: 'yacht_hire', kinds: ['llp'] })), library),
		).toEqual(['template_role_missing:yacht_hire:llp']);
		expect(ruleSetProblems(rcm, rules(entry('yacht', { expenseRole: 'yacht_hire' })), library)).toHaveLength(5);
	});

	it('says when the charts a kind opens don’t fit together', () => {
		const clash: AccountsTemplate = {
			...byCode('CH-PROP'),
			code: 'CH-CLASH',
			appliesTo: { all: false, kinds: ['proprietorship'] },
		};
		expect(ruleSetProblems(byCode('RS-RCM'), rules(entry('a')), [...library, clash])).toContain(
			'template_duplicate_key:capital_account',
		);
	});

	it('leaves report layouts to the report builder', () => {
		const report: AccountsTemplate = { ...byCode('RS-RCM'), code: 'RP-TEST', kind: 'report', versions: [] };
		expect(
			publishProblems(
				draftOf(report, { kind: 'report', columns: 'thisAndLast', notes: false, level: null, lines: [] }),
				library,
			),
		).toEqual([]);
	});

	it('compares a draft with the newest version: added, removed, renamed and changed entries', () => {
		const before = rules(entry('a'), entry('b'), entry('c'), entry('d'));
		const after = rules(
			entry('a', { name: 'Advocate' }),
			entry('b', { ratePercent: 5 }),
			entry('d', { caReview: 'reviewed' }),
			entry('e'),
		);
		expect(ruleSetChanges(before, after)).toEqual({
			added: ['e'],
			removed: ['c'],
			renamed: ['Advocate'],
			changed: ['b', 'd'],
		});
		expect(ruleSetChanges(null, rules(entry('x'))).added).toEqual(['x']);
	});
});

describe('TDS sections and limits (AT5b, AT5c)', () => {
	const tds = (...entries: TaxRuleEntry[]): TaxRuleSetContent => ({ kind: 'taxRules', list: 'tds', entries });
	const limits = (...entries: TaxRuleEntry[]): TaxRuleSetContent => ({ kind: 'taxRules', list: 'limits', entries });

	it('wants each entry’s limit, and no rate on a limit', () => {
		const set = { code: 'RS-TDS', appliesTo: { all: true, kinds: [] } };
		const section = (key: string, over: Partial<TaxRuleEntry> = {}) =>
			entry(key, {
				code: '393',
				ratePercent: 1,
				expenseRole: null,
				limitINR: 30_000,
				limitPer: 'payment',
				...over,
			});
		expect(ruleSetProblems(set, tds(section('contractor'), section('rent', { limitINR: null })), library)).toEqual([
			'template_entry_limit:rent',
		]);
		expect(
			ruleSetProblems(
				set,
				limits(
					section('tax_audit', { ratePercent: 0, limitINR: 10_000_000, limitPer: 'year' }),
					section('llp_audit', { ratePercent: 0, limitINR: null }),
					section('odd', { ratePercent: 2, limitINR: 1 }),
				),
				library,
			),
		).toEqual(['template_entry_limit:llp_audit', 'template_entry_rate:odd']);
	});

	it('keeps a set’s list once published, and compares limits', () => {
		const rcm = byCode('RS-RCM');
		expect(publishProblems(draftOf(rcm, tds(), '2027-01-01'), library)).toEqual(['template_list_changed']);
		const fresh: AccountsTemplate = { ...rcm, code: 'RS-TDS', versions: [] };
		expect(publishProblems(draftOf(fresh, tds()), library)).toEqual([]);
		const changes = ruleSetChanges(
			tds(entry('rent', { limitINR: 240_000, limitPer: 'year' })),
			tds(entry('rent', { limitINR: 50_000, limitPer: 'month' })),
		);
		expect(changes.changed).toEqual(['rent']);
	});
});
