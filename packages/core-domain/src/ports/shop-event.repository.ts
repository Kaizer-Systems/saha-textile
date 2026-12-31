import type { LaunchReport, ShopEvent, ShopEventStatus, ShopEventType } from '@saha-textile/contracts';

import type { Paginated } from './pagination';

export interface ShopEventFilter {
	/** Only these items (Settings › Languages: a list filtered to what is missing in a language). */
	ids?: readonly string[];
	type?: ShopEventType;
	status?: ShopEventStatus;
	/** Every word must appear in the name or the English title. Letter case is ignored. */
	search?: string;
	sort?: 'name' | 'startsAt' | 'endsAt';
	direction?: 'asc' | 'desc';
	page: number;
	pageSize: number;
}

/** Launch and sale events (`shopEvents`). Lists come soonest start first, drafts last. */
export interface ShopEventRepository {
	findById(id: string): Promise<ShopEvent | null>;
	list(filter: ShopEventFilter): Promise<Paginated<ShopEvent>>;
	/** Scheduled and live events: what the shop, the sale prices and the clock read. */
	listPublished(): Promise<ShopEvent[]>;
	/** Adds a new event. */
	create(event: ShopEvent): Promise<ShopEvent>;
	/**
	 * Changes these fields and no other, only while the event is still in one of `from`, so two servers acting on the
	 * same moment can't both do it. With `revision`, only while nobody has changed the event since the copy of that
	 * revision was read. Every change adds one to the revision. Returns the event after it, or null when another change
	 * got there first. An event is never written whole again after it is made: a whole copy would bring back what it
	 * read, such as a sale cancelled since.
	 */
	transition(
		id: string,
		from: ShopEventStatus | readonly ShopEventStatus[],
		patch: Partial<ShopEvent>,
		revision?: number,
	): Promise<ShopEvent | null>;
	/** Notes once that the customer message has gone to everyone; that field alone, whatever happened to the event. */
	markMessageSent(id: string, at: string): Promise<void>;
	/**
	 * Notes a product of the launch's list as put live, in the step that puts it live. False when the launch is over
	 * (cancelled, or its report noted) or has put it live already: the step is then given up. A cancel at the same
	 * moment meets this write, so whichever comes later sees the other.
	 */
	noteLaunched(id: string, productId: string): Promise<boolean>;
	/**
	 * Notes once what a launch did; that field alone, whatever happened to the event. False when it is noted already:
	 * another server has gone through the same list.
	 */
	noteLaunch(id: string, report: LaunchReport): Promise<boolean>;
	/** Deletes a draft; false when it is no longer one. */
	remove(id: string): Promise<boolean>;
	/** Keeps the hash of the event's popup preview link until it expires; a new link replaces it. */
	setPreview(id: string, tokenHash: string, expiresAt: string): Promise<void>;
	/** The event whose preview link has this hash, if the link has not expired at `now`. */
	findByPreview(tokenHash: string, now: string): Promise<ShopEvent | null>;
}
