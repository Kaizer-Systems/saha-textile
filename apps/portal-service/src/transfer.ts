import { z } from 'zod';

import { type QuestionsFile, boxSchema, withBoxes } from './questions.js';
import { ROLES } from './logins.js';
import { type AnswersStore, type ImportData, STATUSES } from './store.js';

/**
 * The developer's JSON download (`GET /live/download.json`) and its way back in (`POST /live/import`): every round's
 * answers, history and comments, by role and login ID, never by the email kept beside them. It moves the Mac's answers to the server
 * (`pnpm portal:answers send <origin>`) and is the safety copy. What it restores is kept as issued on purpose: the
 * same revisions, times, roles, login IDs and comment ids.
 */
const roleSchema = z.enum(ROLES);
/** The login ID a line was written with; a download from before people had logins has none. */
const whoSchema = z.string().max(200).default('');
const contentShape = {
	ticked: z.array(z.string()),
	note: z.string(),
	status: z.enum(STATUSES).nullable(),
	statusNote: z.string(),
	cells: z.record(z.string(), z.string()),
	qhash: z.string().min(1),
};
const answerSchema = z.object({
	...contentShape,
	qkey: z.string().min(1),
	rev: z.number().int().min(1),
	by: roleSchema,
	who: whoSchema,
	at: z.string().min(1),
	from: z.literal('pdf').nullable(),
});
const historyLineSchema = z.object({
	...contentShape,
	rev: z.number().int().min(0),
	action: z.enum(['save', 'undo', 'import', 'import-cleared', 'rewritten']),
	by: roleSchema,
	who: whoSchema,
	at: z.string().min(1),
	reason: z.string().nullable(),
});
const commentSchema = z.object({
	id: z.number().int().min(1),
	replyTo: z.number().int().min(1).nullable(),
	text: z.string(),
	by: roleSchema,
	who: whoSchema,
	at: z.string().min(1),
	resolved: z.object({ by: roleSchema, who: whoSchema, at: z.string().min(1) }).nullable(),
});
export const transferSchema = z.object({
	exportedAt: z.string(),
	seq: z.number().int().min(0),
	/** The follow-up boxes; a download from before there were any has none. */
	boxes: z.array(boxSchema).default([]),
	rounds: z.array(
		z.object({
			key: z.string(),
			title: z.string(),
			answers: z.record(z.string(), answerSchema),
			history: z.record(z.string(), z.array(historyLineSchema)),
			comments: z.record(z.string(), z.array(commentSchema)),
		}),
	),
});
export type Transfer = z.infer<typeof transferSchema>;

/** Everything in the answers file, grouped by the questions file's rounds (a question's key starts with its round). */
export function exportAll(store: AnswersStore, questions: QuestionsFile, now: Date): Transfer {
	const state = store.state();
	const history = store.allHistory();
	const comments = store.allComments();
	const inRound = <T>(record: Record<string, T>, round: string): Record<string, T> =>
		Object.fromEntries(Object.entries(record).filter(([qkey]) => qkey.startsWith(`${round}:`)));
	return {
		exportedAt: now.toISOString(),
		seq: state.seq,
		boxes: state.boxes,
		rounds: questions.rounds.map((round) => ({
			key: round.key,
			title: round.title,
			answers: inRound(state.answers, round.key),
			history: inRound(history, round.key),
			comments: inRound(comments, round.key),
		})),
	};
}

/** A download as the store restores it: history oldest first within each question, comments by id. */
export function flatten(transfer: Transfer): ImportData & { filedUnder: string[] } {
	const rounds = transfer.rounds;
	return {
		seq: transfer.seq,
		exportedAt: transfer.exportedAt,
		boxes: transfer.boxes,
		answers: rounds.flatMap((round) => Object.values(round.answers)),
		filedUnder: rounds.flatMap((round) => Object.keys(round.answers)),
		history: rounds.flatMap((round) =>
			Object.entries(round.history).flatMap(([qkey, lines]) =>
				[...lines].reverse().map((line) => ({ qkey, line })),
			),
		),
		comments: rounds
			.flatMap((round) =>
				Object.entries(round.comments).flatMap(([qkey, list]) => list.map((comment) => ({ qkey, comment }))),
			)
			.sort((a, b) => a.comment.id - b.comment.id),
	};
}

/** The questions a download names that neither the questions file nor its own boxes hold. */
export function unknownQuestions(data: ImportData & { filedUnder: string[] }, questions: QuestionsFile): string[] {
	const named = [
		...data.filedUnder,
		...data.answers.map((answer) => answer.qkey),
		...data.history.map((entry) => entry.qkey),
		...data.comments.map((entry) => entry.qkey),
		...data.boxes.flatMap((box) => box.of),
	];
	const known = withBoxes(questions, data.boxes).questions;
	return [...new Set(named)].filter((qkey) => known[qkey] === undefined).sort();
}

/** Why a download cannot be restored as it is (an answer filed twice or elsewhere, a revision twice, a stray reply). */
export function importProblems(data: ImportData & { filedUnder: string[] }): string[] {
	const problems: string[] = [];
	if (data.answers.some((answer, index) => answer.qkey !== data.filedUnder[index]))
		problems.push('an answer is filed under another question');
	if (new Set(data.answers.map((answer) => answer.qkey)).size !== data.answers.length)
		problems.push('a question has two answers');
	const revisions = data.history
		.filter((entry) => entry.line.rev > 0)
		.map((entry) => `${entry.qkey} ${entry.line.rev}`);
	if (new Set(revisions).size !== revisions.length) problems.push('a question has the same revision twice');
	const seen = new Map<number, string>();
	for (const { qkey, comment } of data.comments) {
		if (seen.has(comment.id)) {
			problems.push(`comment ${comment.id} is there twice`);
			continue;
		}
		if (comment.replyTo !== null && seen.get(comment.replyTo) !== qkey)
			problems.push(`comment ${comment.id} replies to a comment that is not before it on its question`);
		seen.set(comment.id, qkey);
	}
	return problems;
}
