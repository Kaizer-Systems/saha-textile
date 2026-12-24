import { booksRefusalKey } from '@core/accounts/books-refusal';
import { apiIssueParams, apiIssues, shortDate } from '@core/purchasing/purchasing-format';
import { askConfirm } from '@features/purchasing/shared/popups';

import type { TranslocoService } from '@jsverse/transloco';
import type { NgbModal } from '@ng-bootstrap/ng-bootstrap';

/** Why a document's own month can't take its entry: the refusals that come with a first open day to offer. */
const OFFERED = ['period_locked', 'period_closed_for_staff', 'gst_filed'] as const;
export type BookOnWhy = (typeof OFFERED)[number];

/**
 * The late-document rule's offer (audit A-21, A-22): a posting refused because its month is shut for its part of the
 * books carries the first open day as `bookOn`. The why and the day, or null when the refusal offers none (another
 * refusal, or no open day to go to).
 */
export function bookOnOffer(error: unknown): { why: BookOnWhy; day: string } | null {
	const code = apiIssues(error)[0]?.code ?? '';
	const why = OFFERED.find((reason) => code === `voucher_problem:${reason}`);
	const day = apiIssueParams(error)['bookOn'];
	return why && typeof day === 'string' && day ? { why, day } : null;
}

/**
 * "Book it on <day>?": asked when a posting was refused with a day to offer. The document keeps its own dates; only
 * its entry in the books is dated that day. The day accepted, or null when the person said no or nothing was offered.
 */
export async function askBookOn(modals: NgbModal, error: unknown): Promise<string | null> {
	const offer = bookOnOffer(error);
	if (!offer) return null;
	const yes = await askConfirm(modals, {
		icon: 'ri-calendar-event-line',
		title: 'book_on_title',
		body: `book_on_body_${offer.why}`,
		params: { day: shortDate(offer.day) },
		yes: 'book_on_yes',
	});
	return yes ? offer.day : null;
}

/** A posting the person chose not to book on the first open day: why its own month could not take it. */
export class BookOnDeclined extends Error {
	constructor(readonly why: BookOnWhy) {
		super(`book_on_declined_${why}`);
	}
}

/**
 * Sends a posting, and when it is refused because its own month is shut, asks "Book it on <day>?" (saying why: the
 * month is locked, closed for staff, or its GST return is filed, and which day) and sends it again with that day.
 * The answer of whichever send went through. A refusal that offers no day is thrown as it came; a day offered and
 * declined is thrown as `BookOnDeclined`, whose message is the word key of the sentence to show.
 */
export async function sendOrBookOn<T>(modals: NgbModal, send: (bookOn: string | null) => Promise<T>): Promise<T> {
	try {
		return await send(null);
	} catch (error) {
		const offer = bookOnOffer(error);
		if (!offer) throw error;
		const day = await askBookOn(modals, error);
		if (!day) throw new BookOnDeclined(offer.why);
		return send(day);
	}
}

/**
 * The same from a pop-up that shows a refusal's own first message (the reason pop-up, `askReason`): a day declined
 * reaches it as a refusal in the reader's words, as does a step the books or the limit on cash refused.
 */
export async function sendOrBookOnInWords<T>(
	modals: NgbModal,
	transloco: Pick<TranslocoService, 'translate'>,
	send: (bookOn: string | null) => Promise<T>,
): Promise<T> {
	try {
		return await sendOrBookOn(modals, send);
	} catch (error) {
		const code = error instanceof BookOnDeclined ? error.message : (apiIssues(error)[0]?.message ?? '');
		const words =
			error instanceof BookOnDeclined ? { key: code, params: {} } : booksRefusalKey(code, apiIssueParams(error));
		if (!words) throw error;
		const message = transloco.translate(words.key, words.params);
		throw Object.assign(new Error(message), { error: { issues: [{ code, message }] } });
	}
}
