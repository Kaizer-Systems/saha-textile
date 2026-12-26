import { refusalCode } from '@core/accounts/books-refusal';
import { LOCATIONS_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { apiIssueParams } from '@core/purchasing/purchasing-format';

import type { TranslocoService } from '@jsverse/transloco';

/**
 * A location's refusal in words, for the form (K2) and the location's page (K3): what is wrong with it, who still works
 * a removed shift, or (B8) everything still open or held there, which comes as its reasons, each with its count.
 * Anything else gets the screen's own fallback.
 */
export function locationProblemText(transloco: TranslocoService, error: unknown, fallback: string): string {
	if (refusalCode(error) !== 'in_use') return pageProblem(error, transloco, LOCATIONS_PAGES, fallback);
	const items = Object.entries(apiIssueParams(error)).map(([reason, count]) =>
		transloco.translate(`location_in_use_${reason}`, { count }),
	);
	return transloco.translate('location_problem_in_use', { list: items.join(', ') });
}
