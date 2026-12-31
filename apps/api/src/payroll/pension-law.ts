import type { TaxRuleEntry, WorkingAge } from '@saha-textile/contracts';
import {
	ageOnDay,
	entriesInForce,
	monthEnd,
	ruleRef,
	type PayrollRunRepository,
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

/** An age of the labour law rule set with the days each of its values is in force. */
export const agesIn = (entries: readonly TaxRuleEntry[], key: string): WorkingAge[] =>
	entries.flatMap((entry) =>
		entry.key === key && entry.count ? [{ from: entry.from, to: entry.to, years: entry.count.value }] : [],
	);

/** What the labour law says of the pension scheme on a day; null where no rule in force names it. */
export interface PensionLaw {
	/** The age somebody stops being a member of the scheme at. */
	age: number | null;
}

export const NO_PENSION_LAW: PensionLaw = { age: null };

export const pensionLawOn = (entries: readonly TaxRuleEntry[], day: string): PensionLaw => ({
	age: ageOnDay(agesIn(entries, PENSION_AGE), day),
});

/**
 * Where a newer version of the labour law rule set (RS-LABOUR) finds the documents that read it: every payroll that left
 * draft, by its month's last day and the pension scheme's age of the installed version. Its shares were worked out by it
 * and are kept as issued, so each is `locked`; a draft is worked out again before it is approved, so it isn't listed. The
 * other ages limit the day a person may join and leave no figure on a document.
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
			return kept.map(({ id, month, day }) => {
				const used = entriesInForce(entries, day).find(({ key }) => key === PENSION_AGE);
				return {
					documentType: 'payrollRun',
					documentId: id,
					number: month,
					date: day,
					// A month approved before the age was in the data names none of the version's entries.
					ref: used
						? ruleRef(LABOUR_SET, version, entries, used)
						: { setCode, version, entry: entries.length, key: PENSION_AGE, code: '', from: day },
					locked: true,
				};
			});
		},
	};
}
