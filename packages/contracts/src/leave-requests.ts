import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';

/**
 * The leave forms (Portal Animation Brief section 15, L A; owner, 5 Dec 2026): for yourself and for someone else.
 * A request picks days on a calendar, together or apart, each whole or its first or second half; the form reads the
 * person's leave types with their rules and balances, their requests still waiting, who answers, and whether a
 * request from the person signed in applies at once or waits.
 */

/** A day of leave: the whole day, or its first or second half (half a day is the smallest part). */
export const LeavePart = z.enum(['full', 'first', 'second']);
export type LeavePart = z.infer<typeof LeavePart>;

export const LeavePick = z.object({ day: IsoDate, part: LeavePart });
export type LeavePick = z.infer<typeof LeavePick>;

/** The longest request: a quarter's days. */
export const LEAVE_MAX_DAYS = 92;

/** One request: a type, its days (each once), and why. */
export const LeaveRequestWrite = z
	.object({
		leaveKey: z.string().trim().min(1).max(6),
		days: z.array(LeavePick).min(1).max(LEAVE_MAX_DAYS),
		reason: z.string().trim().max(300).default(''),
	})
	.refine((w) => new Set(w.days.map((d) => d.day)).size === w.days.length, { message: 'leave_days_repeated' });
export type LeaveRequestWrite = z.infer<typeof LeaveRequestWrite>;

/** A leave type as the form offers it: its rule for the person, and their balance. */
export const LeaveFormType = z.object({
	key: z.string(),
	name: z.string(),
	paid: z.enum(['full', 'half', 'unpaid']),
	/** How it is given: a balance kept, on request (its days), only earned on extra working days, or without pay. */
	given: z.enum(['kept', 'on_request', 'earned', 'unpaid']),
	onRequestDays: z.number().nullable(),
	halfDays: z.boolean(),
	noticeDays: z.number().int().nullable(),
	countOffsBetween: z.boolean(),
	canGoNegative: z.boolean(),
	/** This leave year: taken, asked for and waiting, and left before what waits (none for a type without a balance). */
	taken: z.number(),
	waiting: z.number(),
	left: z.number().nullable(),
});
export type LeaveFormType = z.infer<typeof LeaveFormType>;

/** A request still waiting: its days, and whether the person signed in asked for it (and may withdraw it). */
export const LeaveRequestView = z.object({
	/** The first day's record, which names the request. */
	id: z.string(),
	leaveKey: z.string(),
	askedAt: IsoDateTime,
	mine: z.boolean(),
	days: z.array(LeavePick),
});
export type LeaveRequestView = z.infer<typeof LeaveRequestView>;

export const LeaveFormView = z.object({
	employee: z.object({
		id: Id,
		name: z.string(),
		code: z.string(),
		locationId: Id,
		locationName: z.string(),
	}),
	today: IsoDate,
	/** The first and the last day leave may be asked for, for whoever fills in the form; null: no limit there. */
	open: z.object({ first: IsoDate.nullable(), last: IsoDate.nullable() }),
	/** What Save does: asks for yourself, applies at once (may change days), or waits on the worklist. */
	outcome: z.enum(['self', 'direct', 'worklist']),
	/** Who answers the request, by name, with the role that lets them. */
	approvers: z.array(z.object({ name: z.string(), role: z.string() })),
	types: z.array(LeaveFormType),
	requests: z.array(LeaveRequestView),
});
export type LeaveFormView = z.infer<typeof LeaveFormView>;
