import type { TaxRuleEntry, WorkingAge } from '@saha-textile/contracts';
import {
	ageOnDay,
	entryInForce,
	monthEnd,
	ruleRef,
	type PayrollRunRepository,
	type PensionLaw,
	type RuleUse,
	type RuleUseSource,
} from '@saha-textile/core-domain';

import type { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';

/** The labour law rule set: the ages for work, and the pension scheme's. */
export const LABOUR_SET = 'RS-LABOUR';
/** The age somebody stops being a member of the pension scheme at. */
export const PENSION_AGE = 'pension_scheme_age_upto';

/** The age up to which somebody who puts the pension off may go on paying into the scheme. */
export const PENSION_PUT_OFF_AGE = 'pension_put_off_age_upto';

/** How the month somebody reaches either age is worked: by the days, all of it or none of it. */
export const PENSION_AGE_MONTH = 'pension_age_month';

/** Every value a payroll's pension shares read. */
const PENSION_VALUES = [PENSION_AGE, PENSION_PUT_OFF_AGE, PENSION_AGE_MONTH] as const;

/** An age of the labour law rule set with the days each of its values is in force. */
export const agesIn = (entries: readonly TaxRuleEntry[], key: string): WorkingAge[] =>
	entries.flatMap((entry) =>
		entry.key === key && entry.count ? [{ from: entry.from, to: entry.to, years: entry.count.value }] : [],
	);

/** What the labour law says of the pension scheme on a day. */
export const pensionLawOn = (entries: readonly TaxRuleEntry[], day: string): PensionLaw => ({
	age: ageOnDay(agesIn(entries, PENSION_AGE), day),
	putOffAge: ageOnDay(agesIn(entries, PENSION_PUT_OFF_AGE), day),
	month: entryInForce(entries, PENSION_AGE_MONTH, day)?.code ?? null,
});

/**
 * Where a newer version of the labour law rule set (RS-LABOUR) finds the documents that read it: every payroll that left
 * draft, by its month's last day, with each value of the pension scheme in the installed version. Its shares were worked
 * out by them and are kept as issued, so each is `locked`; a draft is worked out again before it is approved, so it isn't
 * listed. The other ages limit the day a person may join and leave no figure on a document.
 */
export function labourRuleUseSource(
	runs: Pick<PayrollRunRepository, 'list'>,
	templates: Pick<AccountsTemplatesService, 'installedRuleSet'>,
): RuleUseSource {
	return {
		sets: [LABOUR_SET],
		usesOf: async (setCode, { from, to }): Promise<RuleUse[]> => {
			if (setCode !== LABOUR_SET) return [];
			const kept = (await runs.list())
				.filter(({ status }) => status !== 'draft')
				.map(({ id, month }) => ({ id, month, day: monthEnd(month) }))
				.filter(({ day }) => day >= from && (to === null || day <= to));
			if (!kept.length) return [];
			const set = await templates.installedRuleSet(LABOUR_SET);
			const entries = set?.entries ?? [];
			const version = set?.version ?? 1;
			return kept.flatMap(({ id, month, day }) =>
				PENSION_VALUES.map((key) => {
					const used = entryInForce(entries, key, day);
					return {
						documentType: 'payrollRun',
						documentId: id,
						number: month,
						date: day,
						// A month approved before the value was in the data names none of the version's entries.
						ref: used
							? ruleRef(LABOUR_SET, version, entries, used)
							: { setCode, version, entry: entries.length, key, code: '', from: day },
						locked: true,
					};
				}),
			);
		},
	};
}
