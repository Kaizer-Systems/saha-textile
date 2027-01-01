import { z } from 'zod';

import { Id, IsoDate, IsoDateTime } from './common';

/**
 * Names, addresses and registrations by the day they hold from ("When a detail changes", approved 31 Dec 2026). A paper
 * keeps the details of its own day, so the record they are typed on keeps every earlier one as a row.
 *
 * A row holds from a day on, and it says when it was recorded. A paper reads the rows recorded before it was issued, for
 * its own day, so nothing written here later ever changes an issued paper.
 */
export const DetailRow = z.object({
	id: Id,
	/** The India day it holds from; null for the details that were there before the first change. */
	from: IsoDate.nullable(),
	recordedAt: IsoDateTime,
	recordedBy: Id.nullable(),
	/** `first`: there before any change. `day`: changed on that day. `slip`: the row before it was typed wrong. */
	kind: z.enum(['first', 'day', 'slip']),
	/** Asked where issued papers already carry the old detail; the edit log has it too. */
	reason: z.string().trim().max(500).nullable(),
	/**
	 * Papers issued before it was recorded that take it all the same, because nobody had received them yet and a person
	 * ticked them: each as `<paper>:<record>`. Every other issued paper stays as issued.
	 */
	papers: z.array(z.string()).optional(),
});
export type DetailRow = z.infer<typeof DetailRow>;

/** What the person answers when a detail that papers carry has changed: a day, or a typing mistake, and what takes it. */
export const DetailChange = z
	.object({
		kind: z.enum(['day', 'slip']),
		/** The day it changed on; none for a typing mistake, which was wrong from the start. */
		on: IsoDate.nullable().default(null),
		reason: z.string().trim().max(500).default(''),
		/** The open orders and drafts that were ticked: they take the new details in the same step. */
		take: z.array(Id).max(5000).default([]),
		/** The drafts that were shown and not ticked: they go out with the details from before. An order keeps its own. */
		leave: z.array(Id).max(5000).default([]),
		/** Issued papers nobody has received yet that were ticked, by the list's keys: they take the right text. A typing mistake only. */
		putRight: z.array(Id).max(5000).default([]),
		/** Orders the supplier already has that were ticked: the next sending carries the new details. */
		sendAgain: z.array(Id).max(500).default([]),
	})
	.refine((change) => (change.kind === 'day') === (change.on !== null), {
		message: 'detail_day_needed',
		path: ['on'],
	})
	.refine((change) => change.kind === 'slip' || !change.putRight.length, {
		message: 'detail_put_right_slip_only',
		path: ['putRight'],
	});
export type DetailChange = z.infer<typeof DetailChange>;
