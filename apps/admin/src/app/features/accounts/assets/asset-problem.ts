import { booksRefusalKey } from '@core/accounts/books-refusal';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { apiIssueParams, apiProblem, shortDate } from '@core/purchasing/purchasing-format';

import type { TranslocoService } from '@jsverse/transloco';

/**
 * A refusal of the asset register in words: a day that may not be used, its own (`assets_problem_<code>`), or the books'
 * (a locked month).
 */
export function assetProblem(transloco: Pick<TranslocoService, 'translate'>, error: unknown): string {
	const day = dateRefusal(error, (key, params) => transloco.translate(key, params));
	if (day) return day;
	const code = apiProblem(error, 'failed');
	const params = apiIssueParams(error);
	const books = booksRefusalKey(code, params);
	if (books) return transloco.translate(books.key, books.params);
	const key = `assets_problem_${code}`;
	const { date } = params;
	const words = transloco.translate<string>(key, date ? { ...params, date: shortDate(String(date)) } : params);
	return words === key ? transloco.translate('assets_problem_failed') : words;
}
