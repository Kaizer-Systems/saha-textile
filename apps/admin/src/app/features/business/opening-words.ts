import { refusalWords } from '@core/accounts/books-refusal';

import type { TranslocoService } from '@jsverse/transloco';

/**
 * Why an opening balance, its payment, or money paid ahead was refused, in the screen's language: its own words
 * (`po_problem_…`), or the books' (a locked month, a missing ledger, cash over the day's limit).
 */
export function openingProblem(transloco: TranslocoService, error: unknown): string {
	const { key, params } = refusalWords(error, 'po_problem_', (word, values) => transloco.translate(word, values), {
		failed: 'purchasing_action_failed',
	});
	return transloco.translate(key, params);
}

/** A refusal handed to the reason pop-up, which shows a refusal's message: the sentence, never the code. */
export async function inWords<T>(transloco: TranslocoService, work: Promise<T>): Promise<T> {
	try {
		return await work;
	} catch (error) {
		throw { error: { message: openingProblem(transloco, error) } };
	}
}
