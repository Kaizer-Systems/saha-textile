import { Inject, Injectable } from '@nestjs/common';
import type { AccountsTemplate, DateFieldId, TemplateDraft } from '@saha-textile/contracts';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';

/** A day a template carries, the rule that judges it and where it stands in the request. */
interface RuleDay {
	id: DateFieldId;
	on: string | null | undefined;
	path: string;
	/** The first day of what this one ends. */
	start?: string;
}

/**
 * A version's or a draft's first day, and the days of each entry of a tax rule set (a chart or a report has none). What
 * was published ends on or after its first day; a draft is judged when it is published (`publishProblems`).
 */
function daysOf(
	{ validFrom, content }: Pick<TemplateDraft, 'validFrom' | 'content'>,
	at: string,
	published: boolean,
): RuleDay[] {
	const entries = content.kind === 'taxRules' ? content.entries : [];
	return [
		{ id: 'ruleData.validFrom', on: validFrom, path: `${at}validFrom` },
		...entries.flatMap((entry, index): RuleDay[] => {
			const path = `${at}content.entries.${index}`;
			return [
				{ id: 'ruleData.from', on: entry.from, path: `${path}.from` },
				{ id: 'ruleData.to', on: entry.to, path: `${path}.to`, ...(published ? { start: entry.from } : {}) },
				{ id: 'ruleData.duePeriod', on: entry.due?.period, path: `${path}.due.period` },
			];
		}),
	];
}

/**
 * The days inside an accounts template, by the rules its builder's calendars go by (Part 9: one rule, two ends). A law's
 * day may lie in any year, before the books and ahead, so they refuse only what is no day and, in the versions a file
 * brings, an end before its own first day: such a version would never be in force.
 */
@Injectable()
export class RuleDataDays {
	constructor(@Inject(DateRulesService) private readonly dates: DayChecks | null) {}

	/** Save draft. */
	ofDraft(draft: Pick<TemplateDraft, 'validFrom' | 'content'>, principal?: AuthenticatedPrincipal): Promise<void> {
		return this.judge(daysOf(draft, '', false), principal);
	}

	/** Import: every version the file brings and its draft. */
	ofTemplate(template: AccountsTemplate, principal?: AuthenticatedPrincipal): Promise<void> {
		const versions = template.versions.flatMap((version, index): RuleDay[] => [
			...daysOf(version, `versions.${index}.`, true),
			{ id: 'ruleData.to', on: version.validTo, path: `versions.${index}.validTo`, start: version.validFrom },
		]);
		return this.judge([...versions, ...(template.draft ? daysOf(template.draft, 'draft.', false) : [])], principal);
	}

	/** A rule set repeats a few days over hundreds of entries: each is asked about once. */
	private async judge(days: readonly RuleDay[], principal: AuthenticatedPrincipal | undefined): Promise<void> {
		const asked = new Set<string>();
		for (const { id, on, path, start } of days) {
			const question = [id, on, start].join(' ');
			if (!on || asked.has(question)) continue;
			asked.add(question);
			await checkDay(this.dates, id, on, principal, { path, ...(start ? { record: { start } } : {}) });
		}
	}
}
