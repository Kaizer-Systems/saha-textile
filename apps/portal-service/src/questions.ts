import { readFileSync } from 'node:fs';

import { z } from 'zod';

/**
 * The questions file (`node scripts/ca-questionnaire/live-questions.mjs <out.json>`), written from the round pages at
 * every start, so the page and this program always agree on a question's key, options, fill-in cells and text hash.
 * This program keeps no copy of a question's words: it reads them again at every start.
 */
const optionSchema = z.object({ key: z.string().min(1), part: z.string().nullable(), words: z.boolean() });

const questionSchema = z.object({
	key: z.string().min(1),
	round: z.string().min(1),
	id: z.string().min(1),
	text: z.string(),
	/** The page's blocks (paragraphs, tables, lists), passed as they are to the Word form. */
	blocks: z.array(z.unknown()),
	options: z.array(optionSchema),
	cells: z.array(z.string().min(1)),
	hash: z.string().min(1),
});
export type Question = z.infer<typeof questionSchema>;

/**
 * A follow-up box (developer, 26 Dec 2026): a question of its own, drawn around the questions `of`, in red where their
 * answers don't agree (`conflict`) and in yellow where an answer needs more details (`more`). Made by the repo's
 * live-boxes.mjs and kept in the answers file, because its words describe the owner's answers and the repository is
 * public. Its key starts with a plus after its round, so a box never takes the place of a question.
 */
export const boxSchema = questionSchema.extend({
	key: z
		.string()
		.max(100)
		.regex(/^[^:]+:\+/),
	/** In page order. */
	of: z.array(z.string().min(1)).min(1),
	tone: z.enum(['conflict', 'more']),
	why: z.string().min(1),
	need: z.string(),
});
export type Box = z.infer<typeof boxSchema>;

const itemSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('subsection'), title: z.string() }),
	z.object({ kind: z.literal('block'), block: z.unknown() }),
	z.object({ kind: z.literal('question'), key: z.string().min(1) }),
]);

const roundSchema = z.object({
	key: z.string().min(1),
	title: z.string().min(1),
	intro: z.array(z.unknown()),
	sections: z.array(z.object({ id: z.string(), title: z.string(), items: z.array(itemSchema) })),
});
export type Round = z.infer<typeof roundSchema>;

const questionsFileSchema = z.object({
	rounds: z.array(roundSchema).min(1),
	questions: z.record(z.string(), questionSchema),
	links: z.object({
		moved: z.record(z.string(), z.string()),
		changes: z.record(z.string(), z.string()),
		replaces: z.record(z.string(), z.array(z.string())),
	}),
});
export type QuestionsFile = z.infer<typeof questionsFileSchema>;

/** The questions file's content, checked; throws when it is not what live-questions.mjs writes. */
export function parseQuestions(raw: unknown): QuestionsFile {
	return questionsFileSchema.parse(raw);
}

export function readQuestionsFile(path: string): QuestionsFile {
	return parseQuestions(JSON.parse(readFileSync(path, 'utf8')));
}

/** Why `ticked` is not a choice the question allows (an option it does not have, two in one part), or null. */
export function tickProblem(question: Question, ticked: readonly string[]): string | null {
	const partOf = new Map(question.options.map((option) => [option.key, option.part ?? '']));
	const seen = new Set<string>();
	for (const key of ticked) {
		const part = partOf.get(key);
		if (part === undefined) return 'a ticked option is not one of this question’s';
		if (seen.has(part))
			return part ? `only one option may be ticked in part (${part})` : 'only one option may be ticked';
		seen.add(part);
	}
	return null;
}

/** Why `cells` holds a cell the question does not have, or null. */
export function cellProblem(question: Question, cells: Readonly<Record<string, string>>): string | null {
	const known = new Set(question.cells);
	return Object.keys(cells).every((key) => known.has(key)) ? null : 'a cell is not one of this question’s';
}

/** The questions with the boxes among them: each box follows the last of its own questions, as the Word form prints it. */
export function withBoxes(file: QuestionsFile, boxes: readonly Box[]): QuestionsFile {
	return {
		...file,
		questions: { ...file.questions, ...Object.fromEntries(boxes.map((box) => [box.key, box])) },
		rounds: file.rounds.map((round) => ({
			...round,
			sections: round.sections.map((section) => ({
				...section,
				items: section.items.flatMap((item) => [
					item,
					...boxes
						.filter((box) => item.kind === 'question' && box.of.at(-1) === item.key)
						.map((box) => ({ kind: 'question' as const, key: box.key })),
				]),
			})),
		})),
	};
}
