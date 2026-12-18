import { booksRefusalKey } from '@core/accounts/books-refusal';

import { statementProblem } from './statement-import';

/**
 * A refusal on Reconcile in words: a draft's entry already in the books (with its number), the books' own refusals (a
 * locked month, a ledger closed to hand entries…), else the bank screens' words.
 */
export function reconcileProblem(code: string): { key: string; params: Record<string, string> } {
	const posted = /^bank_draft_already_posted:(.+)$/.exec(code);
	if (posted) return { key: 'bank_problem_bank_draft_already_posted', params: { number: String(posted[1]) } };
	return booksRefusalKey(code) ?? statementProblem(code);
}
