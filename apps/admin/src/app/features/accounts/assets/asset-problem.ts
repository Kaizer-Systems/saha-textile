import { lostCodeOf } from '@saha-textile/http-transport';

import { booksRefusalKey } from '@core/accounts/books-refusal';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { apiIssueParams, apiProblem, shortDate } from '@core/purchasing/purchasing-format';
import { placeRefusalKey } from '@shared/util/place-refusal';

import type { TranslocoService } from '@jsverse/transloco';

/**
 * A failed call to the asset register in words: that no answer came, a day that may not be used, a location or a cash
 * box out of the person's reach, its own (`assets_problem_<code>`), or the books' (a locked month).
 */
export function assetProblem(transloco: Pick<TranslocoService, 'translate'>, error: unknown): string {
	const lost = lostCodeOf(error);
	if (lost) return transloco.translate(lost);
	const day = dateRefusal(error, (key, params) => transloco.translate(key, params));
	if (day) return day;
	const place = placeRefusalKey(error);
	if (place) return transloco.translate(place);
	const code = apiProblem(error, 'failed');
	const params = apiIssueParams(error);
	const books = booksRefusalKey(code, params);
	if (books) return transloco.translate(books.key, books.params);
	const key = `assets_problem_${code}`;
	const { date } = params;
	const words = transloco.translate<string>(key, date ? { ...params, date: shortDate(String(date)) } : params);
	return words === key ? transloco.translate('assets_problem_failed') : words;
}
