import type { BellLine } from '@saha-textile/contracts';

/** What each person read in the admin's bell, kept on their own account (`adminUsers.bellRead`). */
export interface BellReadRepository {
	/** The lines the person read, each with the number it said then. */
	find(adminUserId: string): Promise<BellLine[]>;
	/**
	 * Keeps these lines as read, in one write that leaves the person's other lines as they are, and answers them all.
	 * A line read before takes its new number; past `BELL_LINES_KEPT` the ones read longest ago go.
	 */
	keep(adminUserId: string, lines: readonly BellLine[]): Promise<BellLine[]>;
}
