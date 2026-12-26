import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import { ALLOWLIST, HELPERS, findingsIn, inScope, main, scan } from './check-days.mjs';

/** The days guard (the developer, 26 Dec 2026): the shapes that read a day by the wrong clock, and what it leaves alone. */

const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** A throwaway git repository holding `files` (all tracked). */
function repoWith(files) {
	const folder = mkdtempSync(join(tmpdir(), 'check-days-'));
	folders.push(folder);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, path)), { recursive: true });
		writeFileSync(join(folder, path), content);
	}
	spawnSync('git', ['init', '-q'], { cwd: folder });
	spawnSync('git', ['add', '-A'], { cwd: folder });
	return folder;
}

const kinds = (source, path = 'apps/api/src/a.ts') => findingsIn(path, source).map((f) => `${f.line}:${f.kind}`);
const said = () => {
	const lines = { log: [], error: [] };
	return { lines, out: { log: (text) => lines.log.push(text), error: (text) => lines.error.push(text) } };
};

test('a moment cut to its day, month, hour or minute is the day in UTC', () => {
	assert.deepEqual(
		kinds('const a = now.toISOString().slice(0, 10);\nconst b = at().toISOString().substring(0, 7);'),
		['1:cut', '2:cut'],
	);
	assert.deepEqual(kinds("const [day] = new Date(x).toISOString().split('T');"), ['1:cut']);
	assert.deepEqual(kinds('const h = at\n\t.toISOString()\n\t.slice(11, 16);'), ['3:cut']);
	// A day already kept as text, a moment written whole, and another part of a text.
	assert.deepEqual(kinds('const m = day.slice(0, 7);\nconst s = at.toISOString();\nconst t = s.slice(0, 40);'), []);
});

test('the computer’s own clock', () => {
	assert.deepEqual(kinds('at.getDate();\nat.setMonth(3);\nat.toDateString();\nnew Date(2026, 3, 1);'), [
		'1:clock',
		'2:clock',
		'3:clock',
		'4:clock',
	]);
	// UTC's own calls, a Map's get, a signal's set and a `getDate` with something to look up.
	assert.deepEqual(
		kinds('at.getUTCDate();\nnew Date(Date.UTC(2026, 3, 1));\nrow.getDate(id);\nthis.setDay(day);'),
		[],
	);
});

test('a date or a time written out names its zone, there or in the options it is given', () => {
	assert.deepEqual(kinds("at.toLocaleDateString('en-IN');\nat.toLocaleTimeString('en-IN', { hour: '2-digit' });"), [
		'1:zone',
		'2:zone',
	]);
	assert.deepEqual(kinds("at.toLocaleString('en-IN', { day: 'numeric' });\nnew Date(x).toLocaleString();"), [
		'1:zone',
		'2:zone',
	]);
	assert.deepEqual(kinds("new Intl.DateTimeFormat('en-IN', { month: 'long' });\nIntl.DateTimeFormat('en');"), [
		'1:zone',
		'2:zone',
	]);
	assert.deepEqual(
		kinds(
			[
				"const IST = { timeZone: 'Asia/Kolkata' };",
				"const WORDS = { ...IST, day: 'numeric' };",
				"at.toLocaleDateString('en-IN', WORDS);",
				"new Intl.DateTimeFormat('en-IN', { ...IST, month: 'long' });",
				"amount.toLocaleString('en-IN');",
				"amount.toLocaleString('en-IN', { minimumFractionDigits: 2 });",
			].join('\n'),
		),
		[],
	);
	assert.deepEqual(kinds('class A { zone = { timeZone: ZONE }; b = at.toLocaleDateString("en", this.zone); }'), []);
});

test('options that name themselves never send it round for ever', () => {
	assert.deepEqual(kinds('const a = { ...b };\nconst b = { ...a };\nat.toLocaleDateString("en", a);'), ['3:zone']);
});

test('India’s time worked out by hand', () => {
	assert.deepEqual(
		kinds('const a = 330 * 60_000;\nconst b = 5.5 * 3_600_000;\nconst c = 19_800_000;\nconst d = 60 * 5.5;'),
		['1:offset', '2:offset', '3:offset', '4:offset'],
	);
	assert.deepEqual(kinds('const width = 330;\nconst rate = 5.5 * 100;\nconst x = 330 * 2;'), []);
});

test('a day and a time read without a zone, in a text, a template or put together', () => {
	assert.deepEqual(
		kinds("new Date(`${day}T00:00:00`);\nDate.parse(day + 'T09:30');\nnew Date('2026-04-01T00:00:00.000');"),
		['1:no-offset', '2:no-offset', '3:no-offset'],
	);
	assert.deepEqual(kinds('new Date(`${day}T00:00:00+05:30`);\nDate.parse(`${day}T00:00:00Z`);\nnew Date(day);'), []);
});

test('a day’s end written as its last minute', () => {
	assert.deepEqual(
		kinds("const end = `${day}T23:59:59.999Z`;\nconst t = '23:59';\nconst u = `23:59 on ${day} or ${x}`;"),
		['1:last', '2:last', '3:last'],
	);
	assert.deepEqual(kinds('// until 23:59\nconst a = 1; const b = 330;'), []);
});

test('a day taken by the database without India’s zone', () => {
	assert.deepEqual(
		kinds("const g = { $dateToString: { format: '%Y-%m', date: '$at' } };\nconst m = { $month: '$at' };"),
		['1:db', '2:db'],
	);
	assert.deepEqual(
		kinds(
			"const g = { $dateToString: { format: '%Y', date: '$at', timezone: ZONE } };\nconst s = { $dateFromString: { dateString: { $concat: ['$d', 'T00:00:00+05:30'] } } };",
		),
		[],
	);
});

test('a helper of the shared file written again, as a function or an arrow, never one that is only used', () => {
	assert.deepEqual(
		kinds('function istToday() { return x; }\nconst addDays = (day, n) => day;\nconst monthEnd = function () {};'),
		['1:copy', '2:copy', '3:copy'],
	);
	assert.deepEqual(
		kinds('const dayBefore = addDays(day, -1);\nconst t = istDay(now);\ndeclare function istDay(): string;'),
		[],
	);
});

test('templates: the shop’s date pipe names its zone; the admin has a pipe of its own', () => {
	const html =
		"<!-- {{ a | date }} -->\n<b>{{ a | date: 'd MMM' }}</b>\n<i>{{ a | date: 'd MMM' : zone }}</i>\n{{ a | dated }}";
	assert.deepEqual(kinds(html, 'apps/storefront/src/app/a.html'), ['2:zone']);
	assert.deepEqual(kinds(html, 'apps/admin/src/app/a.html'), []);
	assert.deepEqual(kinds("import { DatePipe } from '@angular/common';", 'apps/admin/src/app/a.ts'), ['1:zone']);
	const component =
		"import { DatePipe } from '@angular/common';\n@Component({\n\ttemplate: `\n\t\t{{ a | date: format() }}\n\t`,\n})\nclass A {}";
	assert.deepEqual(kinds(component, 'apps/storefront/src/app/a.ts'), ['4:zone']);
});

test('one finding for each kind on a line, none where the line says why', () => {
	const both = 'const istDay = (at) => new Date(at + 330 * 60_000).toISOString().slice(0, 10);';
	assert.deepEqual(kinds(both), ['1:copy', '1:cut', '1:offset']);
	assert.deepEqual(kinds(`${both} // days:allow the maker's own clock`), []);
	assert.deepEqual(kinds(`${both} // days:allow`), ['1:copy', '1:cut', '1:offset']);
	assert.deepEqual(findingsIn('apps/api/src/a.ts', `\t${both}`)[0], {
		path: 'apps/api/src/a.ts',
		line: 1,
		kind: 'copy',
		text: both,
	});
});

test('what is read: shipping source of the apps, packages, scripts and docker, never tests or the helpers', () => {
	for (const path of [
		'apps/api/src/a.ts',
		'packages/x/src/a/b.mts',
		'scripts/deploy/a.mjs',
		'docker/x/a.cjs',
		'apps/shop/src/a.html',
	])
		assert.ok(inScope(path), path);
	for (const path of [
		'apps/api/test/a.ts',
		'apps/api/src/a.test.ts',
		'apps/admin/src/app/a.spec.ts',
		'packages/x/src/testing/a.ts',
		'scripts/x.test.mjs',
		'docs/a.html',
		'e2e/a.ts',
		...HELPERS,
	])
		assert.ok(!inScope(path), path);
});

test('the run fails on what the list does not hold, and passes with it; the list says what is gone', () => {
	const at = 'const day = now.toISOString().slice(0, 10);';
	const folder = repoWith({
		'apps/api/src/a.ts': `${at}\n`,
		'apps/api/src/b.ts': 'export const b = 1;\n',
		[ALLOWLIST]: JSON.stringify({ entries: [] }),
	});
	const red = said();
	assert.equal(main([], folder, red.out), 1);
	assert.match(red.lines.error.join('\n'), /apps\/api\/src\/a\.ts:1 \[cut\] const day/);
	const list = said();
	assert.equal(main(['--list'], folder, list.out), 0);
	assert.deepEqual(JSON.parse(list.lines.log[0]), scan(folder));
	const known = { path: 'apps/api/src/a.ts', line: 9, kind: 'cut', text: at, why: 'a file name' };
	const gone = { path: 'apps/api/src/b.ts', line: 2, kind: 'clock', text: 'at.getDate();', why: 'was' };
	writeFileSync(join(folder, ALLOWLIST), JSON.stringify({ entries: [known, gone] }));
	const green = said();
	assert.equal(main([], folder, green.out), 0);
	assert.match(green.lines.log[0], /OK \(1 known cases.*1 allowlist entries no longer match/);
	const prune = said();
	assert.equal(main(['--prune'], folder, prune.out), 0);
	assert.deepEqual(prune.lines.log, ['no longer in the code: apps/api/src/b.ts:2 [clock] at.getDate();']);
	rmSync(join(folder, 'apps/api/src/a.ts'));
	assert.deepEqual(scan(folder), []);
	assert.throws(() => scan(join(folder, 'nowhere')));
});
