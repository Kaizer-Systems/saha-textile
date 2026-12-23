#!/usr/bin/env node
/**
 * Writes every template's registrable HTML as `saha_textile_email_<key>.html`, plus `index.json` (name, subject, variables, file and
 * size of each, in the brief's order), after checking each template and subject against MSG91's Handlebars subset and
 * our email rules. When one fails, every problem is listed and nothing is written.
 *
 *   pnpm --filter @saha-textile/email-templates build
 *       dist/: the per-environment [[tokens]] kept
 *   pnpm --filter @saha-textile/email-templates build --env production [--out <folder>]
 *       dist/production/ (or <folder>, read from where the command was run): the tokens filled from
 *       values/production.json, ready to paste into MSG91
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { registrable } from './register.mjs';

const { values: args } = parseArgs({ options: { env: { type: 'string' }, out: { type: 'string' } } });
const root = join(import.meta.dirname, '..');
if (args.env !== undefined && !/^[a-z][a-z0-9-]*$/.test(args.env)) throw new Error(`Unknown environment “${args.env}”`);
const values = args.env ? JSON.parse(await readFile(join(root, 'values', `${args.env}.json`), 'utf8')) : undefined;
// pnpm runs the script in the package folder; INIT_CWD is where the command was typed.
const out = args.out ? resolve(process.env.INIT_CWD ?? '', args.out) : join(root, 'dist', args.env ?? '');
const { files, index, problems } = registrable(values);
if (problems.length) {
	console.error(problems.join('\n'));
	process.exitCode = 1;
} else {
	await mkdir(out, { recursive: true });
	for (const [file, content] of files) await writeFile(join(out, file), content);
	console.log(`${index.length} templates written to ${relative(root, out)}`);
}
