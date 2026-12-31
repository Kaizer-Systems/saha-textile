import type { PayrollRun, TaxRuleEntry } from '@saha-textile/contracts';
import { starterTemplates } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { RuleUseRegistry } from '../src/accounts-templates/rule-use-registry';
import { labourRuleUseSource, pensionLawOn } from '../src/payroll/pension-law';
import { PayrollRulesService } from '../src/payroll/payroll-rules.service';

/**
 * The pension scheme's age, read from the labour law rule set (RS-LABOUR) by the month's last day, and the payrolls a
 * newer version of that set finds before anybody installs it.
 */

const SET = 'RS-LABOUR';
const template = starterTemplates('2026-12-26T00:00:00.000Z').find((each) => each.code === SET);
const entriesOf = (version: number): TaxRuleEntry[] => {
	const content = template?.versions.find((each) => each.version === version)?.content;
	return content?.kind === 'taxRules' ? content.entries : [];
};
const [OLD, NEW] = [entriesOf(1), entriesOf(2)];
const run = (month: string, status: PayrollRun['status']) => ({ id: `pay_${month}`, month, status }) as PayrollRun;
const RUNS = [run('2025-10', 'paid'), run('2026-09', 'approved'), run('2026-10', 'posted'), run('2026-11', 'draft')];

function setup(installed: { version: number; entries: TaxRuleEntry[] } | null, runs = RUNS) {
	const installedRuleSet = vi.fn(async () => installed);
	const list = vi.fn(async () => runs);
	return { source: labourRuleUseSource({ list }, { installedRuleSet } as never), installedRuleSet, list };
}

describe('the pension scheme’s age', () => {
	it('is the law’s of the day asked about, and none before it or where no rule names one', () => {
		expect(pensionLawOn(NEW, '2025-11-30')).toMatchObject({ age: 58 });
		expect(pensionLawOn(NEW, '2025-11-20')).toMatchObject({ age: null });
		expect(pensionLawOn(OLD, '2026-12-31')).toMatchObject({ age: null });
	});

	it('comes with a month’s payroll rules, and tells the rule set where to find the payrolls', async () => {
		const registry = new RuleUseRegistry();
		const ruleSetEntries = vi.fn(async () => NEW);
		const rules = new PayrollRulesService(
			{ list: async () => [] } as never,
			{ list: async () => RUNS } as never,
			{ append: async () => undefined } as never,
			null,
			null,
			null,
			null,
			{ ruleSetEntries, installedRuleSet: async () => ({ code: SET, version: 2, entries: NEW }) } as never,
			null,
			null,
			registry,
		);
		expect((await rules.forMonth('2026-10')).pension).toMatchObject({ age: 58 });
		expect(ruleSetEntries).toHaveBeenCalledWith(SET);
		expect(registry.covers(SET)).toBe(true);
		expect(await registry.usesOf(SET, { from: '2025-11-21', to: null })).toHaveLength(2);
	});
});

describe('the payrolls a newer labour law version would meet', () => {
	it('answers for the labour law values alone', async () => {
		const { source, list } = setup({ version: 2, entries: NEW });
		expect(source.sets).toEqual([SET]);
		expect(await source.usesOf('RS-TDS', { from: '2025-11-21', to: null })).toEqual([]);
		expect(list).not.toHaveBeenCalled();
	});

	it('are those that left draft in the days it changes, each kept as issued, with the age it was worked out by', async () => {
		const { source } = setup({ version: 2, entries: NEW });
		const entry = NEW.findIndex(({ key }) => key === 'pension_scheme_age_upto');
		const ref = { setCode: SET, version: 2, entry, key: 'pension_scheme_age_upto', code: '', from: '2025-11-21' };
		expect(await source.usesOf(SET, { from: '2025-11-21', to: null })).toEqual([
			{
				documentType: 'payrollRun',
				documentId: 'pay_2026-09',
				number: '2026-09',
				date: '2026-09-30',
				ref,
				locked: true,
			},
			{
				documentType: 'payrollRun',
				documentId: 'pay_2026-10',
				number: '2026-10',
				date: '2026-10-31',
				ref,
				locked: true,
			},
		]);
		expect(await source.usesOf(SET, { from: '2025-11-21', to: '2026-10-30' })).toHaveLength(1);
	});

	it('name no entry while the installed version has no age, or none is installed', async () => {
		const [use] = await setup({ version: 1, entries: OLD }).source.usesOf(SET, { from: '2025-11-21', to: null });
		expect(use?.ref).toMatchObject({ version: 1, entry: OLD.length, from: '2026-09-30' });
		const [bare] = await setup(null).source.usesOf(SET, { from: '2025-11-21', to: null });
		expect(bare?.ref).toMatchObject({ version: 1, entry: 0 });
	});

	it('need no rule set read when there are none', async () => {
		const { source, installedRuleSet } = setup({ version: 2, entries: NEW }, [run('2026-11', 'draft')]);
		expect(await source.usesOf(SET, { from: '2025-11-21', to: null })).toEqual([]);
		expect(installedRuleSet).not.toHaveBeenCalled();
	});
});
