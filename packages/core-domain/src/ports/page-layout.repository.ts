import type {
	BuilderPage,
	LayoutRevision,
	PageLayout,
	PageSection,
	PageSettings,
	PageTypeKey,
	PendingGoLive,
	SavedBlock,
	ScheduleEntry,
} from '@saha-textile/contracts';

/**
 * Page Builder storage (brief PG-4, FX-11): one store for every page type. Layouts belong to a page and target;
 * their content is append-only revisions (never changed once written), and "draft", "live" and "scheduled" are
 * pointers. The page holds its schedule. Nothing here knows which page type it serves.
 */
export interface PageLayoutRepository {
	page(pageType: PageTypeKey, target: string): Promise<BuilderPage | null>;
	layouts(pageType: PageTypeKey, target: string): Promise<PageLayout[]>;
	layout(id: string): Promise<PageLayout | null>;
	revision(id: string): Promise<LayoutRevision | null>;
	/** A layout's revisions, newest first. */
	revisions(layoutId: string, limit: number): Promise<LayoutRevision[]>;

	createLayout(layout: PageLayout): Promise<void>;
	/** Name and template only; revisions and pointers change through their own calls. */
	renameLayout(id: string, name: string, template: string | null, by: string | null, at: string): Promise<void>;
	/**
	 * Writes the next revision of a layout and points its draft at it. `expectedDraftId` guards against a save over
	 * a newer revision (another admin, another tab): null when the layout has no draft yet. Answers null when the
	 * draft moved on, so the caller can refuse with who saved and when.
	 */
	saveDraft(input: {
		layoutId: string;
		sections: PageSection[];
		expectedDraftId: string | null;
		by: string | null;
		at: string;
	}): Promise<LayoutRevision | null>;
	/**
	 * Go Live: the schedule gains the entry and the revision is marked as gone live, in one transaction with
	 * whatever else must change with it (Media use counts), so a Go Live never half-happens.
	 */
	goLive(input: {
		pageType: PageTypeKey;
		target: string;
		entry: ScheduleEntry;
		/** More entries written with it, such as the hand-back at its end (E2). */
		also?: ScheduleEntry[];
		at: string;
	}): Promise<void>;
	/** The page's own settings (P3): search title, description, main heading and share picture, and when they were saved. */
	saveSettings(pageType: PageTypeKey, target: string, settings: PageSettings, at: string): Promise<void>;
	/** Replaces a page's schedule (cancelling or moving a switch). */
	setSchedule(pageType: PageTypeKey, target: string, schedule: ScheduleEntry[], at: string): Promise<void>;
	/** SG-15: puts the page on the shop's fixed code (a value) or back on its layouts (null). */
	setSafeMode(pageType: PageTypeKey, target: string, safeMode: BuilderPage['safeMode'], at: string): Promise<void>;
	/** E5: the Go Lives waiting for pictures, replaced as a whole. */
	setPending(pageType: PageTypeKey, target: string, pending: PendingGoLive[], at: string): Promise<void>;
	/** SG-18: who asked for a review of a layout, or null once reviewed or gone live. */
	setReviewRequest(layoutId: string, request: PageLayout['reviewRequest']): Promise<void>;
	/** Every layout someone asked to review, newest first. */
	reviewRequests(): Promise<PageLayout[]>;
	/**
	 * The editing lock (FX-11, E4): taken when free, when its last heartbeat is older than `staleBefore`, or kept
	 * when it is already `by`'s (the heartbeat moves on). Answers who holds it after the call; null for no layout.
	 */
	lock(input: { layoutId: string; by: string; at: string; staleBefore: string }): Promise<HeldLock | null>;
	/** Frees the lock if `by` holds it. */
	unlock(layoutId: string, by: string): Promise<void>;
	/** Who holds the lock now (a heartbeat after `staleBefore`), or null. */
	currentLock(layoutId: string, staleBefore: string): Promise<HeldLock | null>;
	/** Keeps the last `keepGoLive` revisions that went live per layout, and drafts newer than `draftsAfter` (Q12). */
	prune(input: { keepGoLive: number; draftsAfter: string }): Promise<number>;
}

/** Who holds a layout's editing lock, since when, and their last heartbeat (ISO times). */
export interface HeldLock {
	holder: string;
	since: string;
	heartbeatAt: string;
}

/** Saved blocks (SG-5): a section kept on its own, copied into layouts or linked. */
export interface SavedBlockRepository {
	list(): Promise<SavedBlock[]>;
	find(id: string): Promise<SavedBlock | null>;
	save(block: SavedBlock): Promise<void>;
	remove(id: string): Promise<void>;
}

/**
 * Preview codes and sessions (Page Builder step 6, FX-5). Only hashes are stored. A code is used once within its
 * minute and becomes a session the shop keeps in a cookie limited to /__preview; a session lasts an hour.
 */
export interface PreviewTokenRepository {
	createCode(input: {
		codeHash: string;
		layoutId: string;
		/** A saved revision to show instead of the draft (E3 "Look"); null for the draft. */
		revisionId?: string | null;
		by: string | null;
		expiresAt: string;
	}): Promise<void>;
	/** Uses a code: answers its layout when it exists, is unused and has not expired at `now`, and marks it used. */
	useCode(codeHash: string, now: string): Promise<{ layoutId: string; revisionId: string | null } | null>;
	createSession(input: {
		tokenHash: string;
		layoutId: string;
		revisionId?: string | null;
		expiresAt: string;
	}): Promise<void>;
	/** The layout a live session previews, or null. */
	findSession(tokenHash: string, now: string): Promise<{ layoutId: string; revisionId: string | null } | null>;
	/**
	 * A one-minute code for a preview that has no layout record: the bundle builder's, target `bundle:<productId>`.
	 * Stored in the database, so any API copy can swap it, and removed by the database once it has expired.
	 */
	createTargetCode(input: { codeHash: string; target: string; by: string | null; expiresAt: string }): Promise<void>;
	/** Uses such a code once (one conditional write): its target when it exists, is unused and has not expired at `now`. */
	useTargetCode(codeHash: string, now: string): Promise<{ target: string } | null>;
}
