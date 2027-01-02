import type { AccountsTemplate, ChartTemplateContent } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { CREDIT_NOTE_GST_BORNE } from '../src/invoicing/credit-note-rules';
import { defaultChart } from '../src/ledger/chart';
import {
	entriesOn,
	whatOpens,
	latestVersion,
	lockState,
	mergeCharts,
	publishProblems,
	starterChanges,
	unlockedFor,
	versionOn,
} from '../src/templates/rules';
import { KIND_CHART_CODES, starterTemplates } from '../src/templates/starter';

const version = (v: number, validFrom: string, validTo: string | null = null) =>
	({ version: v, validFrom, validTo, content: { kind: 'chart', groups: [], ledgers: [] } }) as never;

describe('accounts templates (T2)', () => {
	it('opens shared templates and the company’s own kind; locks the rest with the reason', () => {
		expect(lockState({ appliesTo: { all: true, kinds: [] } }, 'llp')).toEqual({ locked: false, lockReason: null });
		expect(lockState({ appliesTo: { all: false, kinds: ['llp'] } }, 'llp').locked).toBe(false);
		expect(lockState({ appliesTo: { all: false, kinds: ['partnership'] } }, 'llp')).toEqual({
			locked: true,
			lockReason: 'not_this_kind',
		});
		const list = [
			{ code: 'CH-FIRM', appliesTo: { all: false, kinds: ['partnership' as const] } },
			{ code: 'CH-PROP', appliesTo: { all: false, kinds: ['proprietorship' as const] } },
			{ code: 'CH-COMMON', appliesTo: { all: true, kinds: [] } },
		];
		expect(unlockedFor(list, 'proprietorship').map((t) => t.code)).toEqual(['CH-COMMON', 'CH-PROP']);
	});

	it('finds the newest version, and the version in force on a day', () => {
		const template = {
			versions: [version(1, '2017-07-01', '2024-10-09'), version(3, '2026-04-01'), version(2, '2024-10-10')],
		};
		expect(latestVersion(template).version).toBe(3);
		expect(versionOn(template, '2020-01-01')?.version).toBe(1);
		expect(versionOn(template, '2025-01-01')?.version).toBe(2);
		expect(versionOn(template, '2026-11-24')?.version).toBe(3);
		expect(versionOn(template, '2016-01-01')).toBeNull();
		expect(
			versionOn({ versions: [version(2, '2024-10-10'), version(4, '2026-04-01')] }, '2026-11-24')?.version,
		).toBe(4);
	});

	it('merges shared and own charts, refusing a key defined twice or pointing nowhere', () => {
		const chart = (groups: object[], ledgers: object[]) =>
			({ kind: 'chart', groups, ledgers }) as ChartTemplateContent;
		const shared = chart(
			[{ key: 'current_assets', parentKey: null }],
			[{ key: 'cash', groupKey: 'current_assets' }],
		);
		const own = chart(
			[{ key: 'capital_account', parentKey: null }],
			[{ key: 'drawings', groupKey: 'capital_account' }],
		);
		expect(mergeCharts([shared, own]).ledgers.map((l) => l.key)).toEqual(['cash', 'drawings']);
		expect(() => mergeCharts([shared, shared])).toThrow('template_duplicate_key:current_assets');
		expect(() => mergeCharts([chart([{ key: 'a', parentKey: 'b' }], [])])).toThrow('template_unknown_parent:a');
		expect(() => mergeCharts([chart([], [{ key: 'x', groupKey: 'nowhere' }])])).toThrow('template_unknown_group:x');
	});

	it('starts from today’s chart: one shared template and one per kind that rebuild each kind’s chart exactly', () => {
		const templates = starterTemplates('2026-11-24T00:00:00.000Z');
		expect(templates.map((t) => t.code)).toEqual([
			'CH-COMMON',
			'CH-PROP',
			'CH-FIRM',
			'CH-LLP',
			'CH-OPC',
			'CH-PVT',
			'RS-RCM',
			'RS-TDS',
			'RS-LIMITS',
			'RS-TDS-DUE',
			'RS-DUE',
			'RS-GST',
			'RS-HSN-RATES',
			'RS-STOCK',
			'RS-CARO',
			'RS-PARTNERS',
			'RS-ITC-BLOCKED',
			'RS-CASH-EXCEPTIONS',
			'RS-MSME',
			'RS-YEARS',
			'RS-LABOUR',
			'RS-DOC-FIELDS',
			'RS-GSTR1-DOCS',
			'RS-GST-RETURNS',
			'RS-TDS-CHALLANS',
			'RS-TDS-FORMS',
			'RP-NCE-PL',
			'RP-NCE-BS-PROP',
			'RP-NCE-BS-FIRM',
			'RP-APPROP',
			'RP-LLP-BS',
			'RP-LLP-PL',
			'RP-SCH3-BS',
			'RP-SCH3-PL',
		]);
		expect(templates.every((t) => t.versions.every((v) => v.caReview === 'pending'))).toBe(true);
		const byCode = new Map(templates.map((t) => [t.code, t] as [string, AccountsTemplate]));
		const charts = templates.filter((t) => t.kind === 'chart');
		for (const [kind, code] of Object.entries(KIND_CHART_CODES)) {
			const merged = mergeCharts(
				unlockedFor(charts, kind as never).map((t) => t.versions[0]!.content as ChartTemplateContent),
			);
			const expected = defaultChart(kind as never);
			expect(merged.groups.map((g) => g.key).sort()).toEqual(expected.groups.map((g) => g.systemKey).sort());
			expect(merged.ledgers.map((l) => l.key).sort()).toEqual(expected.ledgers.map((l) => l.systemKey).sort());
			expect(byCode.get(code)?.appliesTo).toEqual({ all: false, kinds: [kind] });
		}
		const common = byCode.get('CH-COMMON')!.versions[0]!.content as ChartTemplateContent;
		expect(common.ledgers.find((l) => l.key === 'customer_advances')?.roles).toEqual(['customer_advances']);
		expect(common.groups.some((g) => g.key === 'capital_account')).toBe(false);
	});

	it('ships v2 charts with the expense ledgers every reverse-charge entry posts to, for each kind (D4)', () => {
		const templates = starterTemplates('2026-11-24T00:00:00.000Z');
		const rcm = templates.find((t) => t.code === 'RS-RCM')!;
		const entries = (rcm.versions[0]!.content as { entries: { expenseRole: string; kinds: string[] | null }[] })
			.entries;
		expect(byKey(templates, 'CH-PROP').versions.map((v) => v.version)).toEqual([1, 2, 3]);
		expect(byKey(templates, 'CH-PVT').versions.map((v) => v.version)).toEqual([1, 2, 3, 4]);
		for (const kind of Object.keys(KIND_CHART_CODES)) {
			const chart = mergeCharts(
				unlockedFor(
					templates.filter((t) => t.kind === 'chart'),
					kind as never,
				).map((t) => latestVersion(t).content as ChartTemplateContent),
			);
			const roles = new Set(chart.ledgers.flatMap((l) => l.roles));
			const needed = entries.filter((e) => e.kinds === null || e.kinds.includes(kind)).map((e) => e.expenseRole);
			expect(
				needed.filter((role) => !roles.has(role)),
				kind,
			).toEqual([]);
		}
	});

	it('gives every kind the common expense heads, and its own ledger for interest its owners’ people are paid (F-11)', () => {
		const templates = starterTemplates('2026-12-24T00:00:00.000Z');
		const common = latestVersion(byKey(templates, 'CH-COMMON')).content as ChartTemplateContent;
		const heads = ['electricity', 'telephone_internet', 'repairs_maintenance', 'audit_fees', 'interest_on_loans'];
		expect(common.ledgers.filter((l) => heads.includes(l.key)).map((l) => [l.key, l.groupKey])).toEqual(
			heads.map((key) => [key, 'indirect_expenses']),
		);
		const own = Object.values(KIND_CHART_CODES).map((code) => {
			const ledgers = (latestVersion(byKey(templates, code)).content as ChartTemplateContent).ledgers;
			return [code, ledgers.at(-1)?.key, ledgers.at(-1)?.ruleSetCode];
		});
		expect(own).toEqual([
			['CH-PROP', 'interest_on_family_loans', 'RS-TDS'],
			['CH-FIRM', 'interest_on_partners_loans', 'RS-TDS'],
			['CH-LLP', 'interest_on_partners_loans', 'RS-TDS'],
			['CH-OPC', 'interest_on_directors_loans', 'RS-TDS'],
			['CH-PVT', 'interest_on_directors_loans', 'RS-TDS'],
		]);
	});

	it('gives every kind a ledger for each role the documents post to, the GST borne on late credit notes too', () => {
		const templates = starterTemplates('2026-12-26T00:00:00.000Z');
		const common = latestVersion(byKey(templates, 'CH-COMMON')).content as ChartTemplateContent;
		expect(common.ledgers.find((l) => l.roles.includes(CREDIT_NOTE_GST_BORNE.role))).toMatchObject({
			name: CREDIT_NOTE_GST_BORNE.name,
			groupKey: CREDIT_NOTE_GST_BORNE.groupKey,
		});
		for (const template of templates.filter((t) => t.kind === 'chart')) {
			const { content } = latestVersion(template);
			const draft = { validFrom: '2027-01-01', source: '', notes: '', content, savedAt: '', savedBy: null };
			expect(publishProblems({ ...template, draft }, templates), template.code).toEqual([]);
		}
	});

	it('adds missing starter templates and newer starter versions, never over a person’s own versions', () => {
		const at = '2026-11-25T00:00:00.000Z';
		const starters = starterTemplates(at);
		const v1Only = (code: string) => ({
			...byKey(starters, code),
			versions: [byKey(starters, code).versions[0]!],
			updatedAt: 'old',
		});
		const own = {
			...v1Only('CH-PVT'),
			versions: [{ ...byKey(starters, 'CH-PVT').versions[0]!, publishedBy: 'usr_ca' }],
		};
		const { inserts, updates } = starterChanges([v1Only('CH-COMMON'), own, byKey(starters, 'CH-PROP')], starters);
		expect(inserts.map((t) => t.code)).toEqual([
			'CH-FIRM',
			'CH-LLP',
			'CH-OPC',
			'RS-RCM',
			'RS-TDS',
			'RS-LIMITS',
			'RS-TDS-DUE',
			'RS-DUE',
			'RS-GST',
			'RS-HSN-RATES',
			'RS-STOCK',
			'RS-CARO',
			'RS-PARTNERS',
			'RS-ITC-BLOCKED',
			'RS-CASH-EXCEPTIONS',
			'RS-MSME',
			'RS-YEARS',
			'RS-LABOUR',
			'RS-DOC-FIELDS',
			'RS-GSTR1-DOCS',
			'RS-GST-RETURNS',
			'RS-TDS-CHALLANS',
			'RS-TDS-FORMS',
			'RP-NCE-PL',
			'RP-NCE-BS-PROP',
			'RP-NCE-BS-FIRM',
			'RP-APPROP',
			'RP-LLP-BS',
			'RP-LLP-PL',
			'RP-SCH3-BS',
			'RP-SCH3-PL',
		]);
		expect(
			updates.map((u) => [u.template.code, u.template.versions.map((v) => v.version), u.expectedUpdatedAt]),
		).toEqual([['CH-COMMON', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 'old']]);
		expect(updates[0]?.template.updatedAt).toBe(at);
	});

	it('lists the entries of a rule set that apply to a kind on a day', () => {
		const entry = (key: string, kinds: string[] | null, from: string, to: string | null = null) =>
			({ key, kinds, from, to }) as never;
		const entries = [
			entry('rent', null, '2024-10-10'),
			entry('sponsorship', ['partnership', 'private_limited'], '2017-07-01'),
			entry('old', null, '2017-07-01', '2019-12-31'),
		];
		const keys = (kind: string, day: string) =>
			entriesOn(entries, kind as never, day).map((e) => (e as { key: string }).key);
		expect(keys('proprietorship', '2026-11-01')).toEqual(['rent']);
		expect(keys('private_limited', '2026-11-01')).toEqual(['rent', 'sponsorship']);
		expect(keys('proprietorship', '2019-06-01')).toEqual(['old']);
		expect(keys('proprietorship', '2024-10-09')).toEqual([]);
	});
});

describe('what a kind opens (AT1)', () => {
	it('lists the charts, tax rules and reports a kind unlocks, and how many stay locked', () => {
		const templates = starterTemplates('2026-11-24T00:00:00.000Z');
		const report = {
			...templates[0]!,
			code: 'RP-NCE-BS',
			name: 'Balance sheet',
			kind: 'report' as const,
			versions: [
				{
					...templates[0]!.versions[0]!,
					content: {
						kind: 'report' as const,
						columns: 'thisAndLast' as const,
						notes: false,
						level: null,
						lines: [],
					},
				},
			],
		};
		const opens = whatOpens([...templates, report], 'proprietorship', '2026-11-24');
		expect(opens.charts).toEqual([
			{ code: 'CH-COMMON', name: 'Shared chart', version: 15 },
			{ code: 'CH-PROP', name: "Proprietor's capital and drawings", version: 3 },
		]);
		expect(opens.taxRules).toEqual([
			{ code: 'RS-RCM', name: 'Reverse-charge list', version: 4, entries: 6 },
			// A proprietor deducts as an individual: each section's individual entry, no 194T (MC-01).
			// The last is the one only an e-commerce operator deducts under, from the company.
			{ code: 'RS-TDS', name: 'TDS sections', version: 5, entries: 19 },
			{ code: 'RS-LIMITS', name: 'Limits', version: 3, entries: 18 },
			{ code: 'RS-TDS-DUE', name: 'TDS and TAN due dates', version: 2, entries: 6 },
			{ code: 'RS-DUE', name: 'GST return due dates', version: 3, entries: 11 },
			{ code: 'RS-GST', name: 'GST law values', version: 3, entries: 40 },
			{ code: 'RS-HSN-RATES', name: 'GST rates by HSN', version: 1, entries: 19 },
			{ code: 'RS-STOCK', name: 'Stock count defaults', version: 1, entries: 2 },
			// A proprietor's books year is its own: the company row is not for it.
			{ code: 'RS-ITC-BLOCKED', name: 'Input tax credit usually blocked', version: 1, entries: 2 },
			{
				code: 'RS-CASH-EXCEPTIONS',
				name: 'Cash payments above the limit that stay deductible',
				version: 1,
				entries: 7,
			},
			// The two days, two sizes, traders left out, and the 2025 Act's section: the 1961 Act's ended on 31 March.
			{ code: 'RS-MSME', name: 'Paying small suppliers in time', version: 1, entries: 6 },
			{ code: 'RS-YEARS', name: 'Law years and dates', version: 3, entries: 4 },
			// Every labour value, the pension scheme's three with them, is in force on 24 Nov 2026.
			{ code: 'RS-LABOUR', name: 'Labour law values', version: 2, entries: 8 },
			{ code: 'RS-DOC-FIELDS', name: 'Document lines', version: 2, entries: 5 },
			{
				code: 'RS-GSTR1-DOCS',
				name: 'GSTR-1 documents issued: the row of each paper',
				version: 1,
				entries: 9,
			},
			{ code: 'RS-GST-RETURNS', name: 'GST return rules', version: 1, entries: 10 },
			{ code: 'RS-TDS-CHALLANS', name: 'TDS challans: section codes and payees', version: 1, entries: 15 },
			{ code: 'RS-TDS-FORMS', name: 'TDS statements: the forms’ names', version: 1, entries: 6 },
		]);
		expect(opens.reports.map((r) => r.code)).toEqual(['RP-NCE-PL', 'RP-NCE-BS-PROP', 'RP-NCE-BS']);
		// RS-CARO is for companies only, RS-PARTNERS for firms and LLPs.
		expect(opens.locked).toBe(12);
		expect(whatOpens(templates, 'private_limited', '2026-11-24').taxRules[0]?.entries).toBe(8);
	});
});

const byKey = (templates: AccountsTemplate[], code: string): AccountsTemplate =>
	templates.find((t) => t.code === code)!;
