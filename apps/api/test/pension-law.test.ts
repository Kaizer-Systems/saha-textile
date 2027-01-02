import type { PayrollRun, TaxRuleEntry } from '@saha-textile/contracts';
import { NO_PENSION_LAW, starterTemplates } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { RuleUseRegistry } from '../src/accounts-templates/rule-use-registry';
import { labourRuleUseSource, pensionLawOn } from '../src/payroll/pension-law';
import { PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { inSteps } from './steps';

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
		expect(pensionLawOn(NEW, '2025-11-30')).toEqual({ age: 58, putOffAge: null, month: 'by_days' });
		expect(pensionLawOn(NEW, '2026-06-30')).toEqual({ age: 58, putOffAge: 60, month: 'by_days' });
		expect(pensionLawOn(NEW, '2025-11-20')).toEqual(NO_PENSION_LAW);
		expect(pensionLawOn(OLD, '2026-12-31')).toEqual(NO_PENSION_LAW);
	});

	it('comes with a month’s payroll rules, and tells the rule set where to find the payrolls', async () => {
		const registry = new RuleUseRegistry();
		const ruleSetEntries = vi.fn(async () => NEW);
		const rules = new PayrollRulesService(
			{ list: async () => [] } as never,
			{ list: async () => RUNS } as never,
			{ append: async () => undefined } as never,
			inSteps,
			null,
			null,
			null,
			null,
			{ ruleSetEntries, installedRuleSet: async () => ({ code: SET, version: 2, entries: NEW }) } as never,
			null,
			null,
			registry,
		);
		expect((await rules.forMonth('2026-10')).pension).toEqual({ age: 58, putOffAge: 60, month: 'by_days' });
		expect(ruleSetEntries).toHaveBeenCalledWith(SET);
		expect(registry.covers(SET)).toBe(true);
		expect(await registry.usesOf(SET, { from: '2025-11-21', to: null })).toHaveLength(6);
	});
});

describe('the payrolls a newer labour law version would meet', () => {
	it('answers for the labour law values alone', async () => {
		const { source, list } = setup({ version: 2, entries: NEW });
		expect(source.sets).toEqual([SET]);
		expect(await source.usesOf('RS-TDS', { from: '2025-11-21', to: null })).toEqual([]);
		expect(list).not.toHaveBeenCalled();
	});

	it('are those that left draft in the days it changes, each kept as issued, with each value it was worked out by', async () => {
		const { source } = setup({ version: 2, entries: NEW });
		const uses = await source.usesOf(SET, { from: '2025-11-21', to: null });
		expect(uses.map(({ documentId, ref }) => [documentId, ref.key, ref.code, ref.from])).toEqual(
			['pay_2026-09', 'pay_2026-10'].flatMap((id) => [
				[id, 'pension_scheme_age_upto', '', '2025-11-21'],
				[id, 'pension_put_off_age_upto', '', '2026-06-29'],
				[id, 'pension_age_month', 'by_days', '2025-11-21'],
			]),
		);
		expect(uses[0]).toEqual({
			documentType: 'payrollRun',
			documentId: 'pay_2026-09',
			number: '2026-09',
			date: '2026-09-30',
			ref: {
				setCode: SET,
				version: 2,
				entry: NEW.findIndex(({ key }) => key === 'pension_scheme_age_upto'),
				key: 'pension_scheme_age_upto',
				code: '',
				from: '2025-11-21',
			},
			locked: true,
		});
		expect(await source.usesOf(SET, { from: '2025-11-21', to: '2026-10-30' })).toHaveLength(3);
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
