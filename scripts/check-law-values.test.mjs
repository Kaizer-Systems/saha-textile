import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import { ALLOWLIST, compare, findingsIn, inScope, main, readSource } from './check-law-values.mjs';

/** The law-values guard (owner lock 2026-12-12): what it reads as a law value, and what it leaves alone. */

const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** A throwaway git repository holding `files` (all tracked). */
function repoWith(files) {
	const folder = mkdtempSync(join(tmpdir(), 'law-values-'));
	folders.push(folder);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, path)), { recursive: true });
		writeFileSync(join(folder, path), content);
	}
	spawnSync('git', ['init', '-q'], { cwd: folder });
	spawnSync('git', ['add', '-A'], { cwd: folder });
	return folder;
}

const kinds = (source) => findingsIn('apps/api/src/a.ts', source).map((f) => `${f.line}:${f.kind}`);
const quiet = () => {
	const lines = { log: [], error: [] };
	return { lines, out: { log: (text) => lines.log.push(text), error: (text) => lines.error.push(text) } };
};

test('comments are blanked with every line break kept; quotes in regexes and templates never open a string', () => {
	const source = "/* '19' */ const a = 1; // '2026-01-01'\nconst re = /'/g; const t = `it's ${a} it's`;\n";
	const { code, strings } = readSource(source);
	assert.equal(code.length, source.length);
	assert.equal(code.split('\n').length, source.split('\n').length);
	assert.ok(!code.includes("'19'") && !code.includes('2026'));
	assert.deepEqual(strings, []);
	assert.deepEqual(readSource("const x = a / 2; const s = 'b';").strings, [{ line: 1, value: 'b' }]);
	// A `}` closing a block inside a template's expression is not the template's end.
	assert.deepEqual(readSource('const t = `${(() => { return 1; })()} and ${b}`;\nconst c = "d";').strings, [
		{ line: 2, value: 'd' },
	]);
});

test('a State code on a line about a State, never a two-digit string elsewhere', () => {
	assert.deepEqual(kinds("const a = { stateCode: shop.stateCode ?? '19' };"), ['1:state']);
	assert.deepEqual(kinds("if (placeOfSupply === '27') go();"), ['1:state']);
	assert.deepEqual(kinds("const hour = '19';\nconst abroad = { stateCode: '96' };"), []);
});

test('ISO dates in strings, never in comments', () => {
	assert.deepEqual(kinds("const from = '2026-11-30';\nconst at = `2026-04-01T00:00:00.000Z`;"), ['1:date', '2:date']);
	assert.deepEqual(kinds("// '2026-11-30'\nconst id = 'ST-2026-11';\nconst far = '9999-12-31';"), []);
});

test('rates: a *_RATE constant, arithmetic on money, and a 28% cap on a rate', () => {
	assert.deepEqual(kinds('export const GST_RATES: readonly number[] = [5, 12, 18];'), ['1:rate']);
	assert.deepEqual(kinds('const tax = priceINR * 0.18;\nconst t = amount * 18 / 100;'), ['1:rate', '2:rate']);
	assert.deepEqual(kinds('ratePercent: z.number().max(28),'), ['1:rate']);
	// Drawing and layout arithmetic, a comparison and a day-of-month cap are not rates.
	assert.deepEqual(kinds('const r = cell * 0.12;\nif (X_RATE === 1) go();\nday: z.number().max(28),'), []);
});

test('money limits named like one, never a small count', () => {
	assert.deepEqual(kinds('export const ADDRESS_NEEDED_FROM_INR = 50_000;'), ['1:limit']);
	assert.deepEqual(kinds('const TDS_ABOVE: number = 30000;'), ['1:limit']);
	assert.deepEqual(kinds('const PAGE_LIMIT = 50;'), []);
});

test('a percentage constant and a scale written into a function (a firm’s limits for its partners stood so)', () => {
	assert.deepEqual(kinds('export const PARTNER_INTEREST_CAP_PERCENT = 12;'), ['1:rate']);
	assert.deepEqual(kinds('const ESTIMATE_GST_PCT: number = 5;'), ['1:rate']);
	assert.deepEqual(
		kinds(
			[
				'export function limitINR(bookProfitINR: number): number {',
				'	if (bookProfitINR <= 0) return 300_000;',
				'	const first = Math.min(bookProfitINR, 600_000);',
				'	const rest = Math.max(0, bookProfitINR - 600_000);',
				'	return Math.round(bookProfitINR * 0.6);',
				'}',
			].join('\n'),
		),
		['2:limit', '3:limit', '4:limit', '5:rate'],
	);
	assert.deepEqual(kinds('const over = turnoverINR > 50_00_000;\nif (wagesPaise >= 21_000) stop();'), [
		'1:limit',
		'2:limit',
	]);
	assert.deepEqual(kinds('export const PT_YEAR_CAP_PAISE = 250_000;'), ['1:limit']);
	// A percentage read from data, rounding to four places, a bound of a typed box and a drawing's share are not law.
	assert.deepEqual(
		kinds(
			[
				'const capPercent = rules.interestCapPercent;',
				'return Math.round((rupeesDebitedINR / amount) * 10_000) / 10_000;',
				'monthINR: z.number().max(10_000_000),',
				'const top = box.height * 0.6;',
				'if (rows > 50_000) stop();',
			].join('\n'),
		),
		[],
	);
});

test('one finding per kind and line, and a line marked as not law passes', () => {
	assert.deepEqual(kinds("const a = { stateCode: '19', from: '2026-04-01' };"), ['1:state', '1:date']);
	assert.deepEqual(kinds("const sample = '2026-03-14'; // law-values:allow a sample row of a template"), []);
	assert.deepEqual(findingsIn('apps/api/src/a.ts', "const from = '2026-11-30';\n")[0], {
		path: 'apps/api/src/a.ts',
		line: 1,
		kind: 'date',
		text: "const from = '2026-11-30';",
	});
});

test('reads shipping source only: not tests, rule data, sample data or the tools without law', () => {
	assert.ok(inScope('apps/api/src/purchasing/a.ts'));
	assert.ok(inScope('packages/core-domain/src/gst/b.ts'));
	for (const path of [
		'apps/api/test/a.test.ts',
		'apps/admin/src/app/a.spec.ts',
		'apps/admin/src/test-setup.ts',
		'packages/core-domain/src/templates/law-packs.ts',
		'apps/api/src/sandbox/demo.ts',
		'apps/api/src/seed-local-auth-accounts.ts',
		'apps/release-console-api/src/github.ts',
		'apps/developer-portal-storybook/src/admin/a.stories.ts',
		'apps/api/README.md',
		'packages/contracts/src/index.d.ts',
	]) {
		assert.equal(inScope(path), false, path);
	}
});

test('the allowlist holds each case once, by path, kind and text; what it no longer matches is stale', () => {
	const finding = { path: 'a.ts', line: 3, kind: 'date', text: "from: '2026-04-01'," };
	const moved = { ...finding, line: 9 };
	const other = { ...finding, text: "from: '2026-05-01'," };
	assert.deepEqual(compare([finding], [moved]), { fresh: [], stale: [] });
	assert.deepEqual(compare([finding, finding], [moved]), { fresh: [finding], stale: [] });
	assert.deepEqual(compare([other], [moved]), { fresh: [other], stale: [moved] });
});

test('runs on a repository: passes what is listed, fails on a new law value, lists and prunes', () => {
	const allow = (entries) => `${JSON.stringify({ entries })}\n`;
	const listed = { path: 'apps/api/src/a.ts', line: 1, kind: 'date', text: "export const FROM = '2026-04-01';" };
	const root = repoWith({
		'apps/api/src/a.ts': "export const FROM = '2026-04-01';\n",
		'apps/api/test/a.test.ts': "const x = { stateCode: '19' };\n",
		[ALLOWLIST]: allow([listed, { ...listed, text: 'gone' }]),
	});
	const ok = quiet();
	assert.equal(main([], root, ok.out), 0);
	assert.match(ok.lines.log[0], /OK \(1 known cases.*1 allowlist entries no longer match/);
	const prune = quiet();
	assert.equal(main(['--prune'], root, prune.out), 0);
	assert.deepEqual(prune.lines.log, ['no longer in the code: apps/api/src/a.ts:1 [date] gone']);
	const list = quiet();
	assert.equal(main(['--list'], root, list.out), 0);
	assert.deepEqual(JSON.parse(list.lines.log[0]), [listed]);

	writeFileSync(join(root, 'apps/api/src/b.ts'), "export const home = { stateCode: '19' };\n");
	spawnSync('git', ['add', '-A'], { cwd: root });
	const failing = quiet();
	assert.equal(main([], root, failing.out), 1);
	assert.match(failing.lines.error[0], /Law values in code/);
	assert.deepEqual(failing.lines.error.slice(1), [
		"  apps/api/src/b.ts:1 [state] export const home = { stateCode: '19' };",
	]);
	writeFileSync(join(root, ALLOWLIST), allow([listed]));
	const clean = quiet();
	rmSync(join(root, 'apps/api/src/b.ts'));
	assert.equal(main([], root, clean.out), 0);
	assert.equal(clean.lines.log[0], `check-law-values: OK (1 known cases, each in ${ALLOWLIST})`);
	assert.throws(() => main([], join(root, 'no-such-folder'), clean.out));
});
