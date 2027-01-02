import type { AccountsTemplate, CompanyProfile, RcmChoice, TaxRuleSetContent } from '@saha-textile/contracts';
import { LIMITS_V2, LIMITS_V3, type RuleUse } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { AccountsTemplatesController } from '../src/accounts-templates/accounts-templates.controller';
import { AccountsTemplatesModule } from '../src/accounts-templates/accounts-templates.module';
import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { RuleUseRegistry } from '../src/accounts-templates/rule-use-registry';

import { memoryTemplateStores } from './accounts-templates-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('at_problem_');

/**
 * F-01 (owner, 12 Dec 2026): look-ups use the installed rule set and take each entry by its own law dates against the
 * document's date; a newer version lists the open-period documents it would change; MC-01's TDS duty per section.
 */

const at = '2026-12-12T06:00:00.000Z';
const profile = (over: Partial<CompanyProfile> = {}) =>
	({ kind: 'proprietorship', financialYearStartMonth: 4, yearTurnovers: [], ...over }) as unknown as CompanyProfile;
const serviceFor = (
	options: {
		profile?: CompanyProfile | null;
		installs?: { code: string; version: number }[];
		rows?: AccountsTemplate[];
		locks?: { month: string; state: 'open' | 'closed_for_staff' | 'locked' }[];
		uses?: RuleUse[];
		registry?: boolean;
	} = {},
) => {
	const stores = memoryTemplateStores(
		options.rows ?? [],
		(options.installs ?? []).map((i) => ({ ...i, installedAt: at, installedBy: null })),
	);
	const registry = new RuleUseRegistry();
	registry.register({ usesOf: async () => options.uses ?? [] });
	const service = new AccountsTemplatesService(
		stores.templates,
		stores.installs,
		{ getProfile: async () => (options.profile === undefined ? profile() : options.profile) } as never,
		{ list: async () => (options.locks ?? []) as never },
		options.registry === false ? null : registry,
	);
	return { stores, service };
};

describe('the installed rule set, entries by their own law dates (F-01)', () => {
	it('reads s.269ST and s.40A(3) for a back-dated FY 2025-26 document once v3 is installed', async () => {
		const { service } = serviceFor({ installs: [{ code: 'RS-LIMITS', version: 3 }] });
		expect(await service.limitOn('cash_receipt_one_person', '2025-06-01')).toBe(200_000);
		expect(await service.limitOn('cash_payment_one_person', '2025-06-01')).toBe(10_000);
		expect((await service.ruleOn('RS-LIMITS', 'cash_payment_one_person', '2026-04-01'))?.entry.source).toContain(
			'2025',
		);
		const set = await service.installedRuleSet('RS-LIMITS');
		expect(set?.entries).toEqual(LIMITS_V3.entries);
		expect(await service.ruleSetEntries('RS-LIMITS')).toEqual(LIMITS_V3.entries);
		expect((await service.ruleSetEntries('RS-LIMITS', '2017-03-31')).map((e) => e.key)).not.toContain(
			'cash_receipt_one_person',
		);
	});

	it('an older installed version keeps its own entries whatever the date (no version picked by publish day)', async () => {
		const { service } = serviceFor({ installs: [{ code: 'RS-LIMITS', version: 2 }] });
		expect(await service.ruleSetEntries('RS-LIMITS')).toEqual(LIMITS_V2.entries);
		// v2 has the s.269ST row only from 1 April 2026: nothing earlier until v3 is installed.
		expect(await service.limitOn('cash_receipt_one_person', '2025-06-01')).toBeNull();
		expect(await service.limitOn('cash_receipt_one_person', '2026-11-24')).toBe(200_000);
	});

	it('records the newest version on first use, and gives nothing for a missing set or one that is not tax rules', async () => {
		const { service, stores } = serviceFor();
		expect((await service.installedRuleSet('RS-STOCK'))?.version).toBe(1);
		expect(stores.installs.rows.map((r) => [r.code, r.version])).toEqual([['RS-STOCK', 1]]);
		expect(await service.installedRuleSet('RS-NONE')).toBeNull();
		expect(await service.installedRuleSet('CH-COMMON')).toBeNull();
		expect(await service.ruleSetEntries('RS-NONE')).toEqual([]);
		expect(await service.rulesOn('RS-NONE', '2026-01-01')).toEqual([]);
		expect(await service.ruleOn('RS-NONE', 'x', '2026-01-01')).toBeNull();
		// A proprietor's list on that day, by service code: sponsorship and director's fees are for other kinds.
		const asked = (choices: RcmChoice[]) => choices.map((choice) => [choice.code, choice.key]).sort();
		const proprietors = [
			['996511', 'goods_transport'],
			['997211', 'house_rent'],
			['997212', 'shop_rent'],
			['998212', 'advocate_fees'],
			['998525', 'security_services'],
		];
		expect(asked(await service.rcmChoices('2026-01-01'))).toEqual(proprietors);
		const zero = serviceFor({ installs: [{ code: 'RS-TDS', version: 0 }] }).service;
		expect(await zero.installedRuleSet('RS-TDS')).toBeNull();
		expect(await zero.tdsSectionsOn('2026-01-01')).toEqual([]);
		expect(asked(await zero.rcmChoices('2026-01-01'))).toEqual(proprietors);
		const noRcm = serviceFor({ installs: [{ code: 'RS-RCM', version: 0 }] }).service;
		expect(await noRcm.rcmChoices('2026-01-01')).toEqual([]);
	});

	it('gives each entry with the reference a document keeps, by State, and refuses another kind of test day', async () => {
		const { service } = serviceFor();
		const hits = await service.rulesOn('RS-GST', '2025-06-01');
		const rate = hits.find((hit) => hit.entry.key === 'gst_rate' && hit.entry.code === '18');
		expect(rate?.ref).toMatchObject({ setCode: 'RS-GST', version: 3, key: 'gst_rate', code: '18' });
		const special = await service.ruleOn('RS-LIMITS', 'composition_turnover_lower', '2025-06-01', { state: '16' });
		expect(special?.entry.limitINR).toBe(7_500_000);
		expect(
			await service.ruleOn('RS-LIMITS', 'composition_turnover_lower', '2025-06-01', { state: '19' }),
		).toBeNull();
		expect(
			(await service.ruleOn('RS-GST', 'itc_claim_deadline', '2025-06-01', { testedOn: 'invoice_date' }))?.ref
				.from,
		).toBe('2021-04-01');
		await expect(
			service.ruleOn('RS-GST', 'itc_claim_deadline', '2025-06-01', { testedOn: 'time_of_supply' }),
		).rejects.toThrow('rule_test_date:itc_claim_deadline:invoice_date');
		expect((await service.ruleOn('RS-GST', 'gst_rate', '2025-06-01', { code: '5' }))?.entry.ratePercent).toBe(5);
		expect((await service.rulesOn('RS-DUE', '2025-06-01', { state: '19' })).length).toBeGreaterThan(0);
	});
});

describe('TDS duty per section for the company (MC-01)', () => {
	const year = (financialYear: string, businessINR: number) => ({
		financialYear,
		businessINR,
		professionINR: 0,
		confirmedAt: at,
		confirmedBy: null,
		note: '',
	});
	const duty = async (p: CompanyProfile | null, day: string) =>
		new Map((await serviceFor({ profile: p }).service.tdsSectionsOn(day)).map((s) => [s.entry.key, s.duty]));

	it('a proprietor under ₹1 crore last year: no 194C duty, 194M instead; above it, 194C', async () => {
		const under = await duty(profile({ yearTurnovers: [year('2024-25', 9_000_000)] }), '2025-06-10');
		expect(under.get('contractor_other_year')).toEqual({ liable: false, basis: 'turnover_not_above' });
		expect(under.get('contract_fees_commission_by_individual')).toEqual({
			liable: true,
			basis: 'not_liable_under_other',
		});
		const over = await duty(profile({ yearTurnovers: [year('2024-25', 12_000_000)] }), '2025-06-10');
		expect(over.get('contractor_other_year')).toEqual({ liable: true, basis: 'turnover_above' });
		// The year read is the one before the payment's: 2025-26 for an April 2026 payment.
		const next = await duty(profile({ yearTurnovers: [year('2024-25', 12_000_000)] }), '2026-04-10');
		expect(next.get('contractor_other_year')).toEqual({ liable: true, basis: 'turnover_unconfirmed' });
	});

	it('with no profile the kind is a proprietorship and the turnover unconfirmed; a firm always deducts', async () => {
		expect((await duty(null, '2025-06-10')).get('commission')).toEqual({
			liable: true,
			basis: 'turnover_unconfirmed',
		});
		const firm = await duty(profile({ kind: 'partnership' }), '2025-06-10');
		expect(firm.get('commission')).toEqual({ liable: true, basis: 'always' });
		expect(firm.has('partner_payments')).toBe(true);
		const sections = await serviceFor({ profile: profile({ kind: 'llp' }) }).service.tdsSectionsOn('2025-06-10');
		expect(sections[0]?.ref).toMatchObject({ setCode: 'RS-TDS', version: 5 });
		// What only an e-commerce operator deducts, from the company, is no section of a payment it makes.
		expect(sections.map(({ entry }) => entry.key)).not.toContain('ecommerce_operator_sales');
	});
});

describe('what a newer rule set version would change (F-01)', () => {
	const ref = (entry: number, from: string) => ({
		setCode: 'RS-STOCK',
		version: 1,
		entry,
		key: 'count_roll_days',
		code: '',
		from,
	});
	const use = (id: string, date: string, locked = false): RuleUse => ({
		documentType: 'year_close',
		documentId: id,
		number: null,
		date,
		ref: ref(1, '2000-04-01'),
		locked,
	});

	/** A draft of RS-STOCK whose roll distance becomes 45 days from 1 April 2025 (published later, law earlier). */
	const withDraft = async (service: AccountsTemplatesService) => {
		const stock = await service.get('RS-STOCK');
		const content = stock.versions[0]?.content as TaxRuleSetContent;
		const entries = content.entries.flatMap((e) =>
			e.key === 'count_roll_days'
				? [
						{ ...e, to: '2025-03-31' },
						{ ...e, from: '2025-04-01', days: 45 },
					]
				: [e],
		);
		return service.saveDraft(
			'RS-STOCK',
			{
				content: { ...content, entries },
				validFrom: '2026-12-20',
				source: 'Company practice',
				notes: '',
				expectedUpdatedAt: stock.updatedAt,
			},
			'usr_ca',
		);
	};

	it('lists open-period documents on the changed side, counts locked ones, and never recomputes', async () => {
		const { service } = serviceFor({
			installs: [{ code: 'RS-STOCK', version: 1 }],
			uses: [
				use('fy24', '2025-03-31'),
				use('fy25', '2026-03-31'),
				use('filed', '2025-09-30', true),
				use('locked', '2025-12-31'),
			],
			locks: [
				{ month: '2025-12', state: 'locked' },
				{ month: '2026-03', state: 'closed_for_staff' },
			],
		});
		await withDraft(service);
		const preview = await service.ruleImpact('RS-STOCK');
		expect(preview.version).toBe(2);
		expect(preview.documents.map((d) => [d.documentId, d.wouldUse?.from])).toEqual([['fy25', '2025-04-01']]);
		expect(preview.keptLocked).toBe(2);
		// SA-04: each entry under the name its version gives it, and the registered source reports every set.
		const name = (await service.ruleSetEntries('RS-STOCK')).find((e) => e.key === 'count_roll_days')?.name;
		expect(name).toBeTruthy();
		expect(preview.documents.map((d) => [d.usedName, d.wouldUseName])).toEqual([[name, name]]);
		expect(preview.listed).toBe(true);
		const draft = await service.get('RS-STOCK');
		const published = await service.publish(
			'RS-STOCK',
			{ expectedUpdatedAt: draft.updatedAt },
			'usr_ca',
			new Date(at),
		);
		expect(published.versions.at(-1)?.validFrom).toBe('2026-12-12');
		expect(published.impact).toMatchObject({
			documents: [{ documentId: 'fy25', usedName: name, wouldUseName: name }],
			listed: true,
		});
		expect((await service.ruleImpact('RS-STOCK', 2)).documents).toHaveLength(1);
		expect((await service.ruleImpact('RS-STOCK', 1)).documents).toEqual([]);
	});

	it('names nothing for an entry neither version has', async () => {
		const gone = { ...use('gone', '2026-03-31'), ref: { ...ref(99, '2000-04-01'), key: 'gone' } };
		const unknown = { ...use('unknown', '2026-03-31'), ref: { ...ref(1, '2000-04-01'), version: 7, key: 'gone' } };
		const { service } = serviceFor({ installs: [{ code: 'RS-STOCK', version: 1 }], uses: [gone, unknown] });
		await withDraft(service);
		expect((await service.ruleImpact('RS-STOCK')).documents).toEqual([
			expect.objectContaining({ documentId: 'gone', usedName: null, wouldUse: null, wouldUseName: null }),
			expect.objectContaining({ documentId: 'unknown', usedName: null, wouldUse: null, wouldUseName: null }),
		]);
	});

	it('finds no documents without a registry or an install, and refuses a missing version or a non-rule-set', async () => {
		const bare = serviceFor({ registry: false }).service;
		await withDraft(bare);
		// Nobody reports its documents: an empty list, said to say nothing.
		expect(await bare.ruleImpact('RS-STOCK')).toMatchObject({ documents: [], listed: false });
		const noLocks = new AccountsTemplatesService(
			memoryTemplateStores().templates,
			memoryTemplateStores().installs,
			{ getProfile: async () => null } as never,
		);
		expect((await noLocks.ruleImpact('RS-STOCK', 1)).keptLocked).toBe(0);
		await expect(bare.ruleImpact('RS-STOCK', 9)).rejects.toMatchObject({
			response: { message: 'template_version_not_found' },
		});
		await expect(bare.ruleImpact('CH-COMMON', 1)).rejects.toMatchObject({
			response: { message: 'template_not_rule_set' },
		});
		await expect(bare.ruleImpact('RS-GST')).rejects.toMatchObject({
			response: { message: 'template_not_rule_set' },
		});
	});

	it('answers a chart’s publish with no impact, a new rule set’s first draft as version 1, and the route reads it', async () => {
		const { service } = serviceFor();
		const created = await service.create(
			{
				code: 'RS-OWN',
				kind: 'taxRules',
				name: 'Own',
				description: '',
				appliesTo: { all: true, kinds: [] },
				startFrom: null,
				list: 'lawValues',
			},
			'usr_ca',
		);
		expect((await service.ruleImpact('RS-OWN')).version).toBe(1);
		const routes = new AccountsTemplatesController(service, {} as never);
		expect((await routes.impact('RS-OWN', {})).setCode).toBe('RS-OWN');
		const chart = await service.get('CH-COMMON');
		const latest = chart.versions.at(-1);
		await service.saveDraft(
			'CH-COMMON',
			{
				content: latest?.content as never,
				validFrom: '2027-01-01',
				source: '',
				notes: '',
				expectedUpdatedAt: chart.updatedAt,
			},
			'usr_ca',
		);
		const draft = await service.get('CH-COMMON');
		expect(
			(await service.publish('CH-COMMON', { expectedUpdatedAt: draft.updatedAt }, 'usr_ca')).impact,
		).toBeNull();
		expect(created.code).toBe('RS-OWN');
		expect(AccountsTemplatesModule).toBeDefined();
	});
});
