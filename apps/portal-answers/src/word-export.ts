import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { QuestionsFile, Round } from './questions.js';
import type { Answer } from './store.js';

/** One question's answer as the Word form takes it (scripts/ca-questionnaire/word.mjs). */
export interface WordAnswer {
	ticked: string[];
	note: string;
	status: string | null;
	/** The form's "Date if provisional, or who should answer" field: the answer's status note. */
	when: string;
	/** By `<table>|<row>|<column>`, counted from 1 as in the form's cell tags. */
	cells: Record<string, string>;
}

/** The questionnaire as the Word form reads it (questionnaire.mjs's shape). */
export interface WordQuestionnaire {
	intro: unknown[];
	sections: { title: string; items: unknown[] }[];
}

/** What this program uses of word.mjs. */
export interface WordCode {
	buildWord(
		questionnaire: WordQuestionnaire,
		options: { title: string; answers: Record<string, WordAnswer> },
	): Uint8Array;
}

/** The repo's Word form builder, beside this workspace (the same path from src/ and from dist/). */
export const WORD_CODE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../scripts/ca-questionnaire/word.mjs');

export function isWordCode(value: unknown): value is WordCode {
	return typeof value === 'object' && value !== null && 'buildWord' in value && typeof value.buildWord === 'function';
}

/** Loads word.mjs, checking it has what this program calls. */
export async function loadWordCode(path: string = WORD_CODE): Promise<WordCode> {
	const loaded: unknown = await import(pathToFileURL(path).href);
	if (!isWordCode(loaded)) throw new Error('The Word form builder has no buildWord.');
	return loaded;
}

/** A live cell key (`t0r3c1`, from 0) as the form's cell tag ends (`1|4|2`, from 1); null when it is not one. */
export function cellTag(key: string): string | null {
	const match = /^t(\d+)r(\d+)c(\d+)$/.exec(key);
	return match === null
		? null
		: match
				.slice(1)
				.map((part) => Number(part) + 1)
				.join('|');
}

/** A round as the Word form reads it: its own opening, sections, sub-sections, blocks and questions, in page order. */
export function questionnaireOf(round: Round, questions: QuestionsFile['questions']): WordQuestionnaire {
	return {
		intro: round.intro,
		sections: round.sections.map((section) => ({
			title: section.title,
			items: section.items.map((item) => {
				if (item.kind === 'subsection') return { kind: 'subsection', title: item.title };
				if (item.kind === 'block') return item.block;
				const question = questions[item.key];
				if (question === undefined)
					throw new Error(`Round ${round.key} lists a question the file does not hold.`);
				return { kind: 'question', id: question.id, text: question.text, blocks: question.blocks };
			}),
		})),
	};
}

/** The round's saved answers, by the question's id within the round, as the Word form takes them. */
export function wordAnswers(
	round: Round,
	questions: QuestionsFile['questions'],
	answers: Record<string, Answer>,
): Record<string, WordAnswer> {
	const out: Record<string, WordAnswer> = {};
	for (const answer of Object.values(answers)) {
		const question = questions[answer.qkey];
		if (question === undefined || question.round !== round.key) continue;
		const cells: Record<string, string> = {};
		for (const [key, text] of Object.entries(answer.cells)) {
			const tag = cellTag(key);
			if (tag !== null) cells[tag] = text;
		}
		out[question.id] = {
			ticked: answer.ticked,
			note: answer.note,
			status: answer.status,
			when: answer.statusNote,
			cells,
		};
	}
	return out;
}
