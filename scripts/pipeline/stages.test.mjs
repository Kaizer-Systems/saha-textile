import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from '../secrets/inventory.mjs';
import { CHECKS, CI_ONLY, NIGHTLY, PROOF } from './stages.mjs';

/** Every command line in the `run:` steps of a workflow or an action, single-line or block, whitespace collapsed. */
function runLines(file, folder = '.github/workflows') {
	const lines = readFileSync(join(ROOT, folder, file), 'utf8').split('\n');
	const commands = [];
	for (let index = 0; index < lines.length; index += 1) {
		const match = /^(\s*)(?:- )?run: (.*)$/.exec(lines[index]);
		if (!match) continue;
		if (match[2].trim() !== '|') {
			commands.push(match[2].trim());
			continue;
		}
		const indent = match[1].length;
		while (
			index + 1 < lines.length &&
			(lines[index + 1].trim() === '' || /^\s*/.exec(lines[index + 1])[0].length > indent)
		) {
			index += 1;
			if (lines[index].trim()) commands.push(lines[index].trim());
		}
	}
	return commands.map((command) => command.replace(/\s+/g, ' '));
}

const ci = [...runLines('ci.yml'), ...runLines('action.yml', '.github/actions/test-area')];
const publish = runLines('publish-images.yml');
const nightly = runLines('two-copies-nightly.yml');

test('every check the local pipeline runs is a command CI runs', () => {
	for (const { run, ci: split } of CHECKS) assert.ok(ci.includes(split ?? run), `CI does not run: ${split ?? run}`);
	assert.ok(publish.includes(PROOF.run), `publish-images.yml does not run: ${PROOF.run}`);
});

test('every pnpm or bash command CI runs is a local check, or a step only a fresh runner needs', () => {
	const listed = new Set([...CHECKS.map(({ run, ci: split }) => split ?? run), PROOF.run, ...CI_ONLY]);
	for (const command of [...ci, ...publish]) {
		if (!/^(pnpm|bash) /.test(command)) continue;
		assert.ok(listed.has(command), `CI runs "${command}", which scripts/pipeline/stages.mjs does not list`);
	}
});

test('the nightly workflow runs every nightly run, and only listed pnpm or bash commands', () => {
	for (const { run, after } of NIGHTLY) {
		for (const command of [run, ...after]) {
			assert.ok(nightly.includes(command), `two-copies-nightly.yml does not run: ${command}`);
		}
	}
	const listed = new Set([
		...NIGHTLY.flatMap(({ run, after }) => [run, ...after]),
		...CHECKS.map(({ run }) => run),
		...CI_ONLY,
	]);
	for (const command of nightly) {
		if (!/^(pnpm|bash) /.test(command)) continue;
		assert.ok(
			listed.has(command),
			`the nightly runs "${command}", which scripts/pipeline/stages.mjs does not list`,
		);
	}
});
