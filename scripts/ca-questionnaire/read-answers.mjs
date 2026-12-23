#!/usr/bin/env node
/**
 * Reads the answers from a CA questionnaire Word file that came back, and prints them with what still needs a look.
 *
 *   node scripts/ca-questionnaire/read-answers.mjs <returned.docx> [--json answers.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAnswers, report } from './answers.mjs';

export function main(args, io = { read: readFileSync, write: writeFileSync, log: console.log }) {
	const file = args.find((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--json');
	if (!file) {
		io.log('Usage: read-answers.mjs <returned.docx> [--json answers.json]');
		return 1;
	}
	const answers = readAnswers(io.read(resolve(file)));
	io.log(report(answers));
	const json = args.indexOf('--json');
	if (json >= 0 && args[json + 1]) io.write(resolve(args[json + 1]), `${JSON.stringify(answers, null, '\t')}\n`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exitCode = main(process.argv.slice(2));
