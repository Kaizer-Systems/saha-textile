import { apiIssueParams, apiIssues, shortDate } from '@core/purchasing/purchasing-format';
import { askConfirm } from '@features/purchasing/shared/popups';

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
