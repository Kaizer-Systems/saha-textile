import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

import { type QuestionsFile, readQuestionsFile, tickProblem } from './questions.js';
import { messageOf } from './settings.js';
import { type AnswerContent, AnswersStore, type Person, type SeedLine } from './store.js';

/**
 * Loads the owner's answers from the filled PDF of 18 Dec 2026 (`node dist/seed.js <answers.json>`), once. The file is
 * the owner's and never committed (the repo is public): `.claude/ca-live-answers/answers-from-pdf-2026-12-18.json`,
 * holding `answers[]` and `cleared[]`, each `{ id, ticked, note, why? }`, ids of round 2.
 *
 * - `answers` become saved answers by the owner, at the PDF's own time (history `import`, "from the filled PDF");
 * - `cleared` go into history only: an `import-cleared` line with the owner's tick and note, and for a question
 *   rewritten on 23 Dec a `rewritten` line by the developer with the reason. A question round 4 moved (B6.4) keeps its
 *   reason on the import-cleared line.
 *
 * Each answer keeps the hash of the question's words at load time, as issued on purpose (store.ts).
 */
export const SEED_KEY = 'seed:pdf-2026-12-18';
/** When the owner saved the filled PDF. */
export const IMPORTED_AT = new Date('2026-12-18T22:13:31+05:30').toISOString();
/** When the developer rewrote the cleared questions in fuller words. */
export const REWRITTEN_AT = new Date('2026-12-23T12:20:00+05:30').toISOString();
export const FROM_PDF = 'from the filled PDF';
/** Nobody's email or login is known for what the PDF and the rewrite say; only the role. */
const OWNER: Person = { email: '', role: 'owner', login: '' };
const DEVELOPER: Person = { email: '', role: 'developer', login: '' };

const entrySchema = z.object({ id: z.string().min(1), ticked: z.array(z.string()), note: z.string() });
const seedFileSchema = z.object({
	answers: z.array(entrySchema),
	cleared: z.array(entrySchema.extend({ why: z.string().optional() })),
});

/** The lines the seed writes, or an error naming every entry it cannot load. */
export function seedLines(raw: unknown, questions: QuestionsFile): SeedLine[] {
	const file = seedFileSchema.parse(raw);
	const problems: string[] = [];
	const seen = new Set<string>();
	const lines: SeedLine[] = [];
	const contentOf = (entry: z.infer<typeof entrySchema>, qhash: string): AnswerContent => ({
		ticked: entry.ticked,
		note: entry.note,
		status: null,
		statusNote: '',
		cells: {},
		qhash,
	});
	const questionOf = (id: string) => {
		const qkey = `r2:${id}`;
		const question = questions.questions[qkey];
		if (question === undefined) problems.push(`${qkey} is not a question`);
		else if (seen.has(qkey)) problems.push(`${qkey} is listed twice`);
		seen.add(qkey);
		return question;
	};
	for (const entry of file.answers) {
		const question = questionOf(entry.id);
		if (question === undefined) continue;
		const problem = tickProblem(question, entry.ticked);
		if (problem !== null) problems.push(`${question.key}: ${problem}`);
		lines.push({
			qkey: question.key,
			action: 'import',
			content: contentOf(entry, question.hash),
			person: OWNER,
			at: IMPORTED_AT,
			reason: FROM_PDF,
		});
	}
	for (const entry of file.cleared) {
		const question = questionOf(entry.id);
		if (question === undefined) continue;
		const moved = question.key in questions.links.moved;
		const content = contentOf(entry, question.hash);
		lines.push({
			qkey: question.key,
			action: 'import-cleared',
			content,
			person: OWNER,
			at: IMPORTED_AT,
			reason: moved ? (entry.why ?? FROM_PDF) : FROM_PDF,
		});
		if (!moved)
			lines.push({
				qkey: question.key,
				action: 'rewritten',
				content,
				person: DEVELOPER,
				at: REWRITTEN_AT,
				reason: entry.why ?? null,
			});
	}
	if (problems.length > 0) throw new Error(`Not loaded: ${problems.join('; ')}.`);
	return lines;
}

const seedEnvSchema = z.object({
	PORTAL_ANSWERS_DATA_DIR: z.string().min(1),
	PORTAL_ANSWERS_QUESTIONS: z.string().min(1),
});

/** Loads `file` into the data folder's answers.db, once; answers the exit code. */
export function runSeed(
	env: Record<string, string | undefined>,
	file: string,
	log: (line: string) => void,
	now: () => Date = () => new Date(),
): number {
	const settings = seedEnvSchema.safeParse(env);
	if (!settings.success) {
		log('Not loaded: set PORTAL_ANSWERS_DATA_DIR and PORTAL_ANSWERS_QUESTIONS.');
		return 1;
	}
	const { PORTAL_ANSWERS_DATA_DIR: dataDir, PORTAL_ANSWERS_QUESTIONS: questionsFile } = settings.data;
	let lines: SeedLine[];
	try {
		lines = seedLines(JSON.parse(readFileSync(file, 'utf8')), readQuestionsFile(questionsFile));
	} catch (error) {
		log(messageOf(error));
		return 1;
	}
	const store = AnswersStore.open(dataDir);
	try {
		const result = store.seedOnce(SEED_KEY, lines, now().toISOString());
		if (result.kind === 'already') {
			log(`Already loaded (${result.at}); nothing changed.`);
			return 0;
		}
		if (result.kind === 'busy') {
			log(
				`Not loaded: ${result.qkeys.length} of its questions already have answers or history (${result.qkeys.join(', ')}).`,
			);
			return 1;
		}
		const count = (action: SeedLine['action']) => lines.filter((line) => line.action === action).length;
		log(
			`Loaded ${count('import')} answers by the owner and ${count('import-cleared')} cleared questions (${count('rewritten')} rewritten) into ${join(dataDir, 'answers.db')}.`,
		);
		return 0;
	} finally {
		store.close();
	}
}

export interface SeedIo {
	exit: (code: number) => void;
	log: (line: string) => void;
}

/** The real process: its exit code and its log. */
export const seedIo: SeedIo = {
	exit: (code) => {
		process.exitCode = code;
	},
	log: (line) => console.log(line),
};

/** Runs the seed when this file is the one run (`node dist/seed.js <answers.json>`); imported it does nothing. */
export function seedIfMain(
	entry: string | undefined,
	url: string,
	env: Record<string, string | undefined>,
	args: string[],
	io: SeedIo = seedIo,
): boolean {
	if (!entry || pathToFileURL(entry).href !== url) return false;
	const file = args[0];
	if (file === undefined) {
		io.log('Usage: node dist/seed.js <answers.json>');
		io.exit(1);
	} else io.exit(runSeed(env, file, io.log));
	return true;
}

seedIfMain(process.argv[1], import.meta.url, process.env, process.argv.slice(2));
