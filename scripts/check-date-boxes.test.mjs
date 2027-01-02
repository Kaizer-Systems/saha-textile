import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import { ALLOWLIST, borrowed, dateBoxes, found, openedAgain, run } from './check-date-boxes.mjs';

/** The guard that keeps the browser's own date boxes out: what it takes for one, and how its list only gets shorter. */
const root = mkdtempSync(join(tmpdir(), 'date-boxes-'));
after(() => rmSync(root, { recursive: true, force: true }));
const put = (file, text) => {
	mkdirSync(dirname(join(root, file)), { recursive: true });
	writeFileSync(join(root, file), text);
};
const lines = (text, file = 'x.html') => dateBoxes(text, file).map(({ line }) => line);

describe('what a date box is', () => {
	test('every kind the browser has, however its type is written', () => {
		for (const kind of ['date', 'datetime-local', 'month', 'time', 'week'])
			assert.deepEqual(lines(`<p></p>\n<input\n\tid="a"\n\ttype="${kind}"\n/>`), [2]);
		assert.deepEqual(lines(`<input [type]="whole ? 'date' : 'text'">`), [1]);
		assert.deepEqual(lines(`<input [attr.type]="'time'">`), [1]);
		assert.deepEqual(lines(`<input (input)="a > b" type=date>`), [1]);
	});

	test('a text box that takes a date by hand, but not one that only shows it', () => {
		assert.deepEqual(lines('<input ngbDatepicker #d="ngbDatepicker">'), [1]);
		assert.deepEqual(lines('<input placeholder="yyyy-mm-dd">\n<input placeholder="DD/MM/YYYY" />'), [1, 2]);
		assert.deepEqual(lines('<input placeholder="yyyy-mm-dd" readonly (input)="x = read(box.value)">'), [1]);
		assert.deepEqual(lines('<input placeholder="yyyy-mm-dd" readonly>\n<input ngbDatepicker readonly/>'), []);
	});

	test('nothing else: another type, another element, a comment', () => {
		assert.deepEqual(lines('<input type="text"><input type="number"><input type="datetime">'), []);
		assert.deepEqual(lines('<app-table type="date"></app-table><!-- was <input type="date"> -->'), []);
		assert.deepEqual(lines('<!-- one\ntwo --><input type="date">'), [2]);
	});

	test('a template inside a component, and a type given by a script', () => {
		const text =
			"@Component({ template: `\n<input type=\"date\">` })\nbox.type = 'month';\nbox.setAttribute('type', 'week');";
		assert.deepEqual(lines(text, 'x.ts'), [2, 3, 4]);
		assert.deepEqual(lines("box.type = 'date'", 'x.html'), []);
	});
});

describe('the list of files still to do', () => {
	const apps = { app: 'the app’s own calendar' };
	const told = [];
	const go = (...argv) => {
		told.length = 0;
		const say = (text) => told.push(text);
		return run(argv, { root, apps, log: say, error: say });
	};
	const list = () => JSON.parse(readFileSync(join(root, ALLOWLIST), 'utf8')).files;

	test('a box in a listed file passes, one in any other fails, and tests are not read', () => {
		put('app/src/old.html', '<input type="date">');
		put('app/src/deep/old.spec.ts', '`<input type="date">`');
		put('app/src/deep/plain.ts', 'export {};');
		put(ALLOWLIST, JSON.stringify({ about: 'x', files: ['app/src/old.html'] }));
		assert.deepEqual([...found(root, apps).keys()], ['app/src/old.html']);
		assert.equal(go(), 0);
		assert.match(told[0], /1 files still to do/);
		put('app/src/deep/new.html', '<input type="time">');
		assert.equal(go(), 1);
		assert.match(told[0], /^app\/src\/deep\/new\.html:1: <input type="time">\n.*use the app’s own calendar\.$/);
		assert.equal(go('--list'), 0);
		assert.equal(told.length, 2);
		// The list never takes a new one in.
		assert.equal(go('--write'), 1);
		assert.deepEqual(list(), ['app/src/old.html']);
		rmSync(join(root, 'app/src/deep/new.html'));
	});

	test('a file that is done has to come off, and an empty list says so', () => {
		put('app/src/old.html', '<app-date-box />');
		assert.equal(go(), 1);
		assert.match(told[0], /old\.html is done/);
		assert.equal(go('--write'), 0);
		assert.deepEqual(list(), []);
		assert.equal(told[0], 'check-date-boxes: OK (no date, month or time is typed)');
	});
});

describe('each app has its own elements', () => {
	const apps = { 'apps/one': 'one’s calendar', 'apps/two': 'two’s calendar' };

	test('an app that imports from another is refused, by path or by package, a test or a package of ours is not', () => {
		put('apps/two/src/day.ts', 'export const day = 1;');
		put('apps/one/src/a/x.html', '<p>from "../../../two/src/day"</p>');
		put('apps/one/src/a/x.spec.ts', "import { day } from '../../../two/src/day';");
		put('apps/one/src/a/own.ts', "import { a } from './b';\nimport { c } from '@saha-textile/core-domain/days';");
		assert.deepEqual(borrowed(root, apps), []);
		put(
			'apps/one/src/a/x.ts',
			"import { a } from './b';\nimport { day } from '../../../two/src/day';\nconst b = () => import('@saha-textile/two/day');\nimport 'apps/two/src/day';",
		);
		assert.deepEqual(
			borrowed(root, apps).map(({ file, line }) => `${file}:${line}`),
			['apps/one/src/a/x.ts:2', 'apps/one/src/a/x.ts:3', 'apps/one/src/a/x.ts:4'],
		);
		put(ALLOWLIST, JSON.stringify({ about: 'x', files: [] }));
		const told = [];
		assert.equal(run([], { root, apps, log: () => undefined, error: (text) => told.push(text) }), 1);
		assert.match(told[0], /two\/src\/day\n.*An app never imports from another/);
	});
});

test('a form’s box that only its template greys is refused', () => {
	const at = (text) => openedAgain(text).map(({ line }) => line);
	assert.deepEqual(at('<p></p>\n<select\n\tformControlName="zone"\n\t[attr.disabled]="may() ? null : true"\n>'), [2]);
	assert.deepEqual(
		at('<input [disabled]="a > b" [formControl]="box">\n<x-y [formControlName]="n" [disabled]="c" />'),
		[1, 2],
	);
	// A box no form holds, one greyed never, a button beside it, a comment.
	assert.deepEqual(at('<input [disabled]="a" [(ngModel)]="b"><x-y formControlName="n" [disabled]="false" />'), []);
	assert.deepEqual(at('<input formControlName="n"><button [disabled]="a"></button>'), []);
	assert.deepEqual(at('<!-- <input formControlName="n" [disabled]="a"> -->'), []);
	const apps = { shut: 'its calendar' };
	put('shut/src/a.ts', '@Component({ template: `<input formControlName="n" [disabled]="a">` })');
	put(ALLOWLIST, JSON.stringify({ about: 'x', files: [] }));
	const told = [];
	assert.equal(run([], { root, apps, log: () => undefined, error: (text) => told.push(text) }), 1);
	assert.match(told[0], /^shut\/src\/a\.ts:1: <input .*\n.*grey it by its control/);
});

test('the repository itself passes', () => {
	assert.equal(run([], { log: () => undefined }), 0);
});
