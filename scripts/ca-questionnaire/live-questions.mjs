#!/usr/bin/env node
/**
 * The questions for the live questionnaire page in the developer portal (developer, 23 Dec 2026): rounds 2 and 3 (one
 * page; round 3 is its section T) and round 4, read from their pages in docs/engineering-live-context by the same
 * reader as the Word form. The portal page and the portal service both read this, so a question's key, its options,
 * its fill-in cells and its text hash always agree.
 *
 *   node scripts/ca-questionnaire/live-questions.mjs <out.json>
 *
 * Copies: the questions are read again from the round pages at every portal build and every start of the answers
 * program; nothing keeps its own copy of a question's words. An answer stores the hash of the words it was given for,
 * so a question reworded later is shown as such until someone answers again.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { problemsOf, readQuestionnaire } from './questionnaire.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const ROUNDS = [
	{
		key: 'r2',
		title: 'Rounds 2 and 3',
		file: 'docs/engineering-live-context/tax-compliance-questionnaire-round-2.mdx',
	},
	{ key: 'r4', title: 'Round 4', file: 'docs/engineering-live-context/tax-compliance-questionnaire-round-4.mdx' },
];
/** Which round 2 answers round 4 moves or changes (its section W), as data. */
export const LINKS_FILE = 'scripts/ca-questionnaire/live-links.json';

/** A question's key across rounds: `r2:A1.1`. */
export function questionKey(round, id) {
	return `${round}:${id}`;
}

/** A short hash of what a question says (its words, options, tables and lists). */
export function questionHash(question) {
	return createHash('sha256')
		.update(JSON.stringify({ text: question.text, blocks: question.blocks }))
		.digest('hex')
		.slice(0, 16);
}

/** The empty cells of a question's tables that are filled in, as `t<table>r<row>c<column>` (the first column names the row). */
export function fillCells(question) {
	const cells = [];
	let table = 0;
	for (const block of question.blocks) {
		if (block.kind !== 'table') continue;
		block.rows.forEach((row, r) =>
			row.forEach((cell, c) => {
				if (c > 0 && !cell) cells.push(`t${table}r${r}c${c}`);
			}),
		);
		table += 1;
	}
	return cells;
}

/**
 * Whether an option means nothing without words of one's own: Custom, and any option that asks for them ("Please write
 * the rate"). What it says after For and Against is only its reasons. "Please confirm" asks for the tick alone.
 */
export function needsWords(text) {
	const says = text.replace(/\*\*/g, '').replace(/^\(\w+\)\s*/, '');
	const [asks] = says.split(/\s(?:For|Against):\s/);
	return (
		/^Custom\b/.test(says) ||
		/\bplease (?:also )?(?:write|name|list|give|say|state|describe|explain|show|mark|tell|fill)\b/i.test(asks)
	);
}

/** The options of a question as `{ key, part, words }`, key being the part and the letter (`b`, `ia`). */
export function optionKeys(question) {
	return question.blocks
		.filter((block) => block.kind === 'list')
		.flatMap((block) => block.items.filter((item) => item.option))
		.map((item) => ({
			key: `${item.part ?? ''}${item.option}`,
			part: item.part ?? null,
			words: needsWords(item.text),
		}));
}

/** A section's anchor: its letter when it has one (`A. Points…` → `caq-r2-a`), else its place. */
function sectionId(round, title, index) {
	const letter = /^([A-Z])\.\s/.exec(title);
	return `caq-${round}-${letter ? letter[1].toLowerCase() : `s${index + 1}`}`;
}

/** One round: its opening blocks, its sections (sub-sections, blocks and question keys in page order), its questions. */
export function readRound(round, source) {
	const questionnaire = readQuestionnaire(source);
	const problems = problemsOf(questionnaire);
	if (problems.length) throw new Error(`${round.file}: ${problems.join('; ')}`);
	const questions = {};
	const sections = questionnaire.sections.map((section, index) => ({
		id: sectionId(round.key, section.title, index),
		title: section.title,
		items: section.items.map((item) => {
			if (item.kind === 'subsection') return { kind: 'subsection', title: item.title };
			if (item.kind !== 'question') return { kind: 'block', block: item };
			const key = questionKey(round.key, item.id);
			questions[key] = {
				key,
				round: round.key,
				id: item.id,
				text: item.text,
				blocks: item.blocks,
				options: optionKeys(item),
				cells: fillCells(item),
				hash: questionHash(item),
			};
			return { kind: 'question', key };
		}),
	}));
	return { round: { key: round.key, title: round.title, intro: questionnaire.intro, sections }, questions };
}

/** The links between rounds, checked against the questions: `moved` and `changes` (round 2 → round 4), and `replaces`. */
export function readLinks(raw, questions) {
	const links = { moved: raw.moved ?? {}, changes: raw.changes ?? {} };
	for (const [from, to] of [...Object.entries(links.moved), ...Object.entries(links.changes)]) {
		if (!questions[from]) throw new Error(`${LINKS_FILE}: no question ${from}`);
		if (!questions[to]) throw new Error(`${LINKS_FILE}: no question ${to}`);
	}
	const replaces = {};
	for (const [from, to] of [...Object.entries(links.moved), ...Object.entries(links.changes)])
		replaces[to] = [...(replaces[to] ?? []), from];
	return { ...links, replaces };
}

/** Everything the page and the portal service need, from the repo's files. */
export function liveQuestions(read = (file) => readFileSync(join(ROOT, file), 'utf8')) {
	const rounds = [];
	const questions = {};
	for (const round of ROUNDS) {
		const read1 = readRound(round, read(round.file));
		rounds.push(read1.round);
		Object.assign(questions, read1.questions);
	}
	return { rounds, questions, links: readLinks(JSON.parse(read(LINKS_FILE)), questions) };
}

export function main(args, io = { write: writeFileSync, log: console.log, read: undefined }) {
	const out = args[0];
	if (!out) {
		io.log('Usage: live-questions.mjs <out.json>');
		return 1;
	}
	const live = liveQuestions(io.read);
	io.write(resolve(out), `${JSON.stringify(live)}\n`);
	io.log(`${Object.keys(live.questions).length} questions in ${live.rounds.length} rounds → ${out}`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exitCode = main(process.argv.slice(2));
