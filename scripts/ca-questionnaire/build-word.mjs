#!/usr/bin/env node
/**
 * Writes the CA questionnaire as a Word form.
 *
 *   node scripts/ca-questionnaire/build-word.mjs [questionnaire.mdx] [out.docx] [title]
 *
 * Defaults: the round-2 page in docs/engineering-live-context, written to
 * ".claude/Saha Textile - CA questions round 2.docx", beside the other documents for outside people (not committed).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { problemsOf, readQuestionnaire } from './questionnaire.mjs';
import { buildWord, controlCount } from './word.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_SOURCE = resolve(ROOT, 'docs/engineering-live-context/tax-compliance-questionnaire-round-2.mdx');
export const DEFAULT_OUT = resolve(ROOT, '.claude/Saha Textile - CA questions round 2.docx');
export const TITLE = 'Saha Textile: questions for the CA, round 2';

export function main(args, io = { read: readFileSync, write: writeFileSync, log: console.log }) {
	const source = args[0] ? resolve(args[0]) : DEFAULT_SOURCE;
	const out = args[1] ? resolve(args[1]) : DEFAULT_OUT;
	const questionnaire = readQuestionnaire(io.read(source, 'utf8'));
	const problems = problemsOf(questionnaire);
	if (problems.length) {
		io.log(`Not written: ${problems.join('; ')}`);
		return 1;
	}
	io.write(out, buildWord(questionnaire, { title: args[2] ?? TITLE }));
	const count = controlCount(questionnaire);
	io.log(`Wrote ${out}: ${count.questions} questions, ${count.options} options.`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exitCode = main(process.argv.slice(2));
