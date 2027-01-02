import { lostCodeOf } from '@saha-textile/http-transport';

import { booksRefusalKey, refusalCode } from '@core/accounts/books-refusal';
import { apiIssueParams, refusalValues } from '@core/purchasing/purchasing-format';
import { monthLabel } from '@features/payroll/payroll-format';
import { askReason } from '@features/purchasing/shared/popups';

import type { TranslocoService } from '@jsverse/transloco';
import type { NgbModal } from '@ng-bootstrap/ng-bootstrap';

/** What an undo asks: its question's words (translation keys) and the call that runs it with the reason typed. */
export interface UndoAsk {
	title: string;
	body: string;
	params?: Record<string, unknown>;
	/** The line under the reason; left out, it says the entry is turned round on today's date. */
	help?: string;
	act: (reason: string) => Promise<unknown>;
}

/** The word key of an undo's refusal: its code with the colons of a voucher problem turned to underscores. */
export function undoProblemKey(code: string): string {
	return `undo_problem_${code.replace(/:/g, '_')}`;
}

/** The figures a refusal names, as the screens write theirs: rupees and days (`refusalValues`), and a month by name. */
function figures(transloco: TranslocoService, values: Record<string, string | number>): Record<string, unknown> {
	const month = String(values['month'] ?? '');
	return {
		...values,
		...refusalValues(values, (key, params) => transloco.translate(key, params)),
		...(/^\d{4}-\d{2}$/.test(month) ? { month: monthLabel(month, transloco.getActiveLang()) } : {}),
	};
}

/** A failed undo in words: that no answer came, its own, else the books' (a ledger no longer there), else the general ones. */
function undoRefusal(transloco: TranslocoService, error: unknown): string {
	const lost = lostCodeOf(error);
	if (lost) return transloco.translate(lost);
	const code = refusalCode(error);
	const values = apiIssueParams(error);
	const key = undoProblemKey(code);
	const words = transloco.translate(key, figures(transloco, values));
	if (words !== key) return words;
	const books = booksRefusalKey(code, values);
	return transloco.translate(books?.key ?? 'undo_problem_failed', books?.params);
}

/**
 * NB-01 (owner, 23 Dec 2026): a document's own undo, asked the same way on every document page. The reason pop-up
 * asks why; the entry is turned round on today's date; a refusal stays in the pop-up in its own words (a bank line
 * matched, a GST return filed, a later document standing on it), found by its code. True when it went through.
 */
export async function askUndo(modals: NgbModal, transloco: TranslocoService, ask: UndoAsk): Promise<boolean> {
	const done = await askReason(modals, {
		title: ask.title,
		body: ask.body,
		params: ask.params,
		label: 'undo_reason',
		help: ask.help ?? 'undo_reason_help',
		confirm: 'undo_confirm',
		confirmClass: 'btn-danger',
		act: async (reason) => {
			try {
				return await ask.act(reason);
			} catch (error) {
				// The pop-up shows a refusal's message: hand it the sentence, never the code.
				throw { error: { message: undoRefusal(transloco, error) } };
			}
		},
	});
	return !!done;
}
