import { ConflictException } from '@nestjs/common';
import { movedSince } from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';

/**
 * A step asked from a page left open after the order moved on (owner, 23 Dec 2026): the pop-up sends `from`, the status
 * it was opened on, and the server refuses the step by name, with the status reached, when the order or the parcel is no
 * longer there. The admin then reads the order again and shows its steps as they are now.
 *
 * The one check, made twice with the same words: when the step arrives (so the stale tab hears "moved on" before any
 * other refusal), and again on the record read inside the step's own transaction. The second is the one that holds two
 * API copies and a double click to one change: the copy that loses the write is run again by the database, reads the
 * status the winner left, and is refused here.
 */
export function orderMoved(status: string): ConflictException {
	return new ConflictException(
		codedRefusal('order_status_changed', `This order moved to ${status} in the meantime`, 'from', { status }),
	);
}

export function parcelMoved(status: string): ConflictException {
	return new ConflictException(
		codedRefusal('parcel_status_changed', `This parcel moved to ${status} in the meantime`, 'from', { status }),
	);
}

/** Refused when the order (or parcel) is no longer at the status the step was asked from. */
export function refuseIfMoved(now: string, openedOn: string | undefined, moved: (status: string) => Error): void {
	if (movedSince(now, openedOn)) throw moved(now);
}
