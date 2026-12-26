import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { z } from 'zod';

import { type QuestionsFile, boxSchema, readQuestionsFile } from './questions.js';
import { messageOf } from './settings.js';
import { AnswersStore } from './store.js';

/**
 * `pnpm portal:answers boxes <boxes.json>` on the Mac: puts the follow-up boxes of a file kept outside the repository
 * (its words describe the owner's answers, and the repository is public) in place of the ones in the answers file. The
 * program may be running: it reads the boxes again for every request, so an open page shows them after a reload.
 */

/** The repo's box maker, beside this workspace (the same path from src/ and from dist/). */
export const LIVE_BOXES = resolve(
	dirname(fileURLToPath(import.meta.url)),
	'../../../scripts/ca-questionnaire/live-boxes.mjs',
);

interface LiveBoxesCode {
	boxQuestions(list: unknown, live: QuestionsFile): unknown;
}

function isLiveBoxesCode(value: unknown): value is LiveBoxesCode {
	return (
		typeof value === 'object' &&
		value !== null &&
		'boxQuestions' in value &&
		typeof value.boxQuestions === 'function'
	);
}

const envSchema = z.object({
	PORTAL_ANSWERS_DATA_DIR: z.string().min(1),
	PORTAL_ANSWERS_QUESTIONS: z.string().min(1),
});

async function setBoxes(
	env: Record<string, string | undefined>,
	file: string,
	log: (line: string) => void,
	path: string,
): Promise<number> {
	const settings = envSchema.parse(env);
	const code: unknown = await import(pathToFileURL(path).href);
	if (!isLiveBoxesCode(code)) throw new Error('The box maker has no boxQuestions.');
	const questions = readQuestionsFile(settings.PORTAL_ANSWERS_QUESTIONS);
	const boxes = z.array(boxSchema).parse(code.boxQuestions(JSON.parse(readFileSync(file, 'utf8')), questions));
	const store = AnswersStore.open(settings.PORTAL_ANSWERS_DATA_DIR);
	try {
		const result = store.setBoxes(boxes, new Date().toISOString());
		if (result.kind === 'in_use')
			throw new Error(
				`people have already answered or commented on ${result.qkeys.join(', ')}; keep it in the file.`,
			);
	} finally {
		store.close();
	}
	log(
		`${boxes.length} follow-up boxes are on the page: ${boxes.map((box) => box.key).join(', ')}. Reload it to see them.`,
	);
	return 0;
}

/** Puts the file's boxes in the answers file; answers the exit code, and says why when nothing was changed. */
export async function runBoxes(
	env: Record<string, string | undefined>,
	file: string,
	log: (line: string) => void,
	path: string = LIVE_BOXES,
): Promise<number> {
	try {
		return await setBoxes(env, file, log, path);
	} catch (error) {
		log(`The boxes were not changed: ${messageOf(error)}`);
		return 1;
	}
}
