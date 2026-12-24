#!/usr/bin/env node
/**
 * The data migrations' list, checked before a release reads it. A release refuses to start when the list is wrong
 * (`assertMigrationOrder` in packages/core-domain/src/release/release-steps.ts), which nobody sees until a server or
 * `pnpm local:refresh` runs one. This reads the same list from its source and fails on:
 *
 *   form      an entry that is not an object with its `id` written out, or an id not like `0001-short-name`
 *   order     an id listed after a higher one: every database applies them in the order of the list
 *   repeated  an id listed twice, or one number given to two steps
 *   page      an id the release steps page does not name, or one it names that the list does not hold
 *
 * A new step needs its row on that page, and its line in packages/adapters-db-mongo/test/data-migrations-list.unit.test.ts,
 * which runs the list with stand-ins and says each step hands over to its own migration.
 *
 *   pnpm check:release-steps
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(join(ROOT, 'package.json'))('typescript');

export const LIST = 'packages/adapters-db-mongo/src/release/data-migrations.ts';
export const PAGE = 'docs/deployment/release-steps.md';

const ID = /^\d{4}-[a-z0-9-]+$/;
const NAMED = /`(\d{4}-[a-z0-9-]+)`/g;

/** Every step of `DATA_MIGRATIONS` in the order listed: its id (null when it is not written out) and its line. */
export function stepsIn(source) {
	const file = ts.createSourceFile('data-migrations.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
	const list = file.statements
		.filter((statement) => ts.isVariableStatement(statement))
		.flatMap((statement) => [...statement.declarationList.declarations])
		.find((declaration) => declaration.name.getText() === 'DATA_MIGRATIONS')?.initializer;
	if (!list || !ts.isArrayLiteralExpression(list)) return null;
	return list.elements.map((element) => {
		const property = ts.isObjectLiteralExpression(element)
			? element.properties.find((one) => ts.isPropertyAssignment(one) && one.name.getText() === 'id')
			: undefined;
		const written = property && ts.isStringLiteralLike(property.initializer) ? property.initializer.text : null;
		return { id: written, line: file.getLineAndCharacterOfPosition(element.getStart()).line + 1 };
	});
}

/** What is wrong with the list and its page, in words; empty when both are right. */
export function problemsOf(source, page) {
	const steps = stepsIn(source);
	if (!steps?.length) return [`${LIST}: no DATA_MIGRATIONS list with steps in it was found`];
	const problems = [];
	const at = (step) => `${LIST}:${step.line}`;
	const numbers = new Map();
	let highest = null;
	for (const step of steps) {
		if (step.id === null) {
			problems.push(`${at(step)}: a step without its id written out as text`);
			continue;
		}
		if (!ID.test(step.id)) problems.push(`${at(step)}: "${step.id}" must look like 0001-short-name`);
		const number = step.id.slice(0, 4);
		const earlier = numbers.get(number);
		if (earlier === step.id) problems.push(`${at(step)}: ${step.id} is listed twice`);
		else if (earlier) problems.push(`${at(step)}: ${step.id} has the number of ${earlier}; give it a free one`);
		else numbers.set(number, step.id);
		if (highest !== null && step.id < highest)
			problems.push(`${at(step)}: ${step.id} is listed after ${highest}; the list goes in id order`);
		else highest = step.id;
	}
	const listed = new Set(steps.map((step) => step.id));
	const named = new Set([...page.matchAll(NAMED)].map((match) => match[1]));
	for (const step of steps)
		if (step.id !== null && !named.has(step.id))
			problems.push(`${PAGE}: does not name ${step.id}; add its row, in id order, with what the step does`);
	for (const id of named) if (!listed.has(id)) problems.push(`${PAGE}: names ${id}, which the list does not hold`);
	return problems;
}

export function main(root = ROOT, out = console) {
	const read = (path) => readFileSync(join(root, path), 'utf8');
	const source = read(LIST);
	const problems = problemsOf(source, read(PAGE));
	for (const problem of problems) out.error(`check-release-steps: ${problem}`);
	if (problems.length) {
		out.error(`check-release-steps: ${problems.length} problem(s)`);
		return 1;
	}
	out.log(`check-release-steps: OK (${stepsIn(source).length} data migrations in id order, each on ${PAGE})`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
