import { lostCodeOf } from '@saha-textile/http-transport';

import { wordsOfDay } from '@core/i18n/date-language';
import { apiIssueParams, apiProblem } from '@core/purchasing/purchasing-format';

import type { TranslocoService } from '@jsverse/transloco';

/**
 * The words of each refusal a change of the month locks can meet (core `lockChangeRefusal`, and a lock changed
 * meanwhile), on Accounts › Periods and locks and beside "Books closed up to" on Settings › Purchases and stock.
 */
export const LOCK_REFUSALS: Readonly<Record<string, string>> = {
	reopen_super_admin_only: 'accounts_reopen_super_admin',
	reopen_gst_filed: 'accounts_reopen_gst_filed',
	year_closed_reopen_year_first: 'accounts_reopen_year_closed',
	year_finalised: 'accounts_reopen_year_finalised',
	period_lock_changed: 'accounts_period_lock_changed',
	location_out_of_scope: 'accounts_period_out_of_scope',
};

/**
 * Why a lock was not changed, with the month, the part and the year it names, or that no answer came; null when the answer
 * is none of these.
 */
export function lockRefusal(error: unknown, transloco: Pick<TranslocoService, 'translate'>): string | null {
	const lost = lostCodeOf(error);
	if (lost) return transloco.translate(lost);
	const key = LOCK_REFUSALS[apiProblem(error, '')];
	if (!key) return null;
	const { month, part, ...params } = apiIssueParams(error);
	return transloco.translate(key, {
		...params,
		month: month ? wordsOfDay(`${month}-01`, { month: 'long', year: 'numeric' }) : '',
		part: part ? transloco.translate(`accounts_part_${part}`) : '',
	});
}
