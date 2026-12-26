import { refusalCode, refusalWords } from '@core/accounts/books-refusal';

import type { TranslocoService } from '@jsverse/transloco';

/**
 * Why a set-off, its undo or its setting was refused, in the screen's language: its own words (`biz_setoff_…`), the
 * shared words of an undo (`undo_problem_…`), or the books' (a locked month, a missing ledger, a TDS rule).
 */
export function setOffProblem(transloco: TranslocoService, error: unknown): string {
	const { key, params } = refusalWords(
		error,
		refusalCode(error).startsWith('undo_') ? 'undo_problem_' : 'biz_',
		(word, values) => transloco.translate(word, values),
		{ failed: 'ord_action_failed' },
	);
	return transloco.translate(key, params);
}
