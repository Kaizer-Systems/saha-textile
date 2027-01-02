import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

import { codedRefusal } from '../common/coded-refusal';

/**
 * A Page Builder step refused because what it is about isn't there (any more), or isn't this person's to do. The code
 * reaches the screen, which says it in the person's language (`pb_refused_<code>`); the English is for the log.
 */
export const gone = (code: PageGone): NotFoundException =>
	new NotFoundException(codedRefusal(code, GONE[code], 'page'));

export const notYours = (code: PageRight): ForbiddenException =>
	new ForbiddenException(codedRefusal(code, NOT_YOURS[code], 'page'));

/** What the page shows has changed since the person was offered this layout to put back. */
export const putBackChanged = (): ConflictException =>
	new ConflictException(codedRefusal('put_back_changed', 'Something else showed before by now', 'revisionId'));

/** The layout was saved again since the person opened or checked it. */
export const movedOn = (last: { savedBy: string | null; savedAt: string }): ConflictException =>
	new ConflictException(
		codedRefusal(
			'layout_moved_on',
			'This layout was saved by someone else since you opened it',
			'expectedDraftId',
			{ savedBy: last.savedBy ?? '', savedAt: last.savedAt },
		),
	);

const GONE = {
	page_unknown: 'No such page',
	layout_not_found: 'No such layout',
	layout_template_not_found: 'No such template on this page',
	layout_draft_missing: 'No such draft',
	layout_revision_not_found: 'No such revision',
	saved_block_not_found: 'No such block',
	preview_bundle_not_found: 'No such bundle',
	go_live_not_waiting: 'Nothing waiting',
	switch_not_found: 'No such switch still to come',
	nothing_to_put_back: 'Nothing to put back',
} as const;
type PageGone = keyof typeof GONE;

const NOT_YOURS = {
	page_draft_not_allowed: 'You may not build this page',
	page_go_live_not_allowed: 'You may not change what shoppers see on this page',
	safe_mode_super_admin_only: 'Only super admins use safe mode',
	page_review_not_yours: 'Only reviewers close a review',
} as const;
type PageRight = keyof typeof NOT_YOURS;
