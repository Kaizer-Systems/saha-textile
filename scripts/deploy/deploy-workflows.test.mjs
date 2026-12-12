import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflow = (name) => readFileSync(join(ROOT, '.github/workflows', name), 'utf8');

/** The steps of a workflow, in order: each step's name and its text (its lines, whitespace squeezed). */
function steps(text) {
	const out = [];
	let current = null;
	for (const line of text.split('\n')) {
		const named = /^ {6}- name: (.+)$/.exec(line);
		if (named) {
			current = { name: String(named[1]), lines: [] };
			out.push(current);
		} else if (current && line.trim() && !/^ {0,5}\S/.test(line)) current.lines.push(line.trim());
		else if (current && /^ {0,5}\S/.test(line)) current = null;
	}
	return out.map((s) => ({ name: s.name, text: s.lines.join(' ').replace(/\s+/g, ' ') }));
}
const ifOf = (step) =>
	/if: (?:>-\s*)?(.+?)(?: (?:env|run|id|uses|with|timeout-minutes|continue-on-error):|$)/.exec(step.text)?.[1];

test('publish-images: a merge into dev has a concurrency group of its own, never staging’s (review #3)', () => {
	const text = workflow('publish-images.yml');
	assert.match(
		text,
		/\nconcurrency:\n {2}group: \$\{\{ github\.event_name == 'push' && github\.ref_name == 'dev' && 'publish-portal-dev' \|\| 'publish-images' \}\}\n {2}cancel-in-progress: false\n/,
	);
	assert.match(text, /\n {4}branches: \[staging, dev\]\n/);
});

test('deploy-tools: the portal is stopped unless its release check recorded a pass (review #4)', () => {
	const all = steps(workflow('deploy-tools.yml'));
	const names = all.map((s) => s.name);
	const ship = all.find((s) => s.name.startsWith('Ship the files and start'));
	const gate = all.find((s) => s.name === 'Release check (pnpm portal:gate)');
	const stop = all.find((s) => s.name === 'Stop the portal unless its release check passed');
	assert.ok(ship && gate && stop, names.join(' | '));
	assert.match(ship.text, /id: ship/);
	// Only a full pass of the gate records `passed`.
	assert.match(
		gate.text,
		/run: node scripts\/portal\/portal-release\.mjs gate && echo 'passed=true' >> "\$GITHUB_OUTPUT"/,
	);
	// On a failure or a cancel, once the ship step began, whatever happened to the gate.
	assert.equal(
		ifOf(stop),
		"(failure() || cancelled()) && env.ACTION == 'start' && env.PART == 'portal' && steps.ship.outcome != '' && steps.ship.outcome != 'skipped' && steps.gate.outputs.passed != 'true'",
	);
	assert.match(stop.text, /run: printf 'portal stop\\n' \| ssh -F "\$SSH_DIR\/config" server/);
	assert.ok(names.indexOf(stop.name) > names.indexOf(gate.name));
	assert.ok(names.indexOf(stop.name) < names.indexOf('Remove the files and keys from the runner'));
});

test('deploy.yml: the waves are steps, and a failed, hung or cancelled one puts back what changed (review #5)', () => {
	const all = steps(workflow('deploy.yml'));
	const names = all.map((s) => s.name);
	const order = [
		'Ship the release and deploy it on the server',
		'Wave 1 · data servers',
		'Wave 2 · release steps',
		'Wave 3 · apps',
		'Wave 4 · edges',
		'Every server goes live',
		'Put back the servers this release changed',
		'Remove the release folder and keys from the runner',
	];
	const at = order.map((name) => names.indexOf(name));
	assert.ok(
		at.every((i) => i >= 0),
		`missing: ${order.filter((_, n) => at[n] < 0).join(', ')}`,
	);
	assert.deepEqual(
		[...at].sort((a, b) => a - b),
		at,
		'in this order',
	);
	const putBack = all[names.indexOf('Put back the servers this release changed')];
	assert.equal(
		ifOf(putBack),
		"(failure() || cancelled()) && env.ACTION == 'deploy' && env.PLAN_ONLY != 'true' && steps.ship.outputs.waves != ''",
	);
	assert.match(putBack.text, /deploy-layout\.sh put-back "\$TIER" "\$RELEASE_ID"/);
	for (const [n, kind] of ['data', 'steps', 'apps', 'edges'].entries()) {
		const wave = all[at[n + 1]];
		assert.match(ifOf(wave), new RegExp(`contains\\(steps\\.ship\\.outputs\\.waves, '${kind}'\\)`));
		assert.match(wave.text, new RegExp(`deploy-layout\\.sh wave "\\$TIER" "\\$RELEASE_ID" ${kind}`));
	}
});

test('deploy.yml: a move is one step per stage, and a failed or cancelled one is put back (round-7 brief C)', () => {
	const all = steps(workflow('deploy.yml'));
	const names = all.map((s) => s.name);
	// The Release Console reads these names (LAYOUT_MOVE_STEPS' words) from the job's steps while the move runs.
	const order = ['Check', 'Back up', 'Copy', 'Verify', 'Switch', 'Watch', 'Keep', 'Put back'].map(
		(w) => `Move · ${w}`,
	);
	const at = order.map((name) => names.indexOf(name));
	assert.ok(
		at.every((i) => i >= 0),
		`missing: ${order.filter((_, n) => at[n] < 0).join(', ')}`,
	);
	assert.deepEqual(
		[...at].sort((a, b) => a - b),
		at,
		'in this order',
	);
	const stages = ['check', 'backup', 'copy', 'verify', 'switch', 'watch', 'keep'];
	for (const [n, stage] of stages.entries()) {
		const step = all[at[n]];
		assert.equal(ifOf(step), "env.ACTION == 'move' && env.PLAN_ONLY != 'true'");
		assert.match(
			step.text,
			new RegExp(`move-part\\.sh "\\$TIER" "\\$PART" "\\$RELEASE_DIR" "\\$(MOVE_ID|id)" --step ${stage}`),
		);
	}
	// The check names the release id every later stage uses.
	assert.match(all[at[0]].text, /echo "MOVE_ID=\$id" >> "\$GITHUB_ENV"/);
	const putBack = all[at[7]];
	assert.equal(ifOf(putBack), "(failure() || cancelled()) && env.ACTION == 'move' && env.PLAN_ONLY != 'true'");
	assert.match(putBack.text, /--step put-back/);
	assert.ok(at[7] < names.indexOf('Remove the release folder and keys from the runner'));
	const other = all[names.indexOf('Undo a move, or remove an old copy')];
	assert.equal(
		ifOf(other),
		"(env.ACTION == 'undo-move' || env.ACTION == 'remove-old-copy') && env.PLAN_ONLY != 'true'",
	);
	assert.ok(!names.includes('Move the part'));
});
