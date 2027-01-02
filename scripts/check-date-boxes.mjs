#!/usr/bin/env node
/**
 * No date, month or time is ever typed (the developer, 26 Dec 2026: "only selections from the picker can be done", "no
 * html input type based normal datepickers any where"). The browser's own box (`<input type="date">` and its kin) takes
 * typing, reads its limits from the page's HTML and goes by the computer's clock, so none ships in the admin, the shop or
 * the Release Console (date rules, Part 9). Each app picks with elements of its own, in its own style, in its `shared`
 * folder; the apps share the rules (limits, India's day, refusals), never a screen. So an import of one app's code from
 * another is refused here too.
 *
 *   pnpm check:date-boxes                       in `pnpm lint`: fails on such a box in a file the list doesn't name, on a
 *                                               file the list names that has none left, and on an app
 *                                               that imports from another
 *   node scripts/check-date-boxes.mjs --list    every box: file, line, the box
 *   node scripts/check-date-boxes.mjs --write   takes the files that are done off the list; it never adds one
 *
 * The files still to do are in `scripts/date-boxes-allowlist.json`. The list only gets shorter, and goes when it is empty.
 *
 * Read: templates (`.html`) and the templates written inside a component (`.ts`), tests left out. Found: `type="date"`
 * (`datetime-local`, `month`, `time`, `week`), `[type]="…'date'…"`, a type given by a script (`box.type = 'date'`,
 * `setAttribute('type', 'date')`), and a plain text box made into a date by its calendar or its hint (`ngbDatepicker`,
 * `placeholder="yyyy-mm-dd"`) that can be typed into: it isn't `readonly`, or it listens to `(input)`.
 *
 * Refused in the same templates: a form's box greyed by `[disabled]` or `[attr.disabled]`. Its control opens it again, so
 * it is closed only in the code. The control greys it: `control.disable()`.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** The three apps, each with what picks a date in it. */
export const APPS = {
	'apps/admin': 'app-date-box (a day, a day and time, a month, a year) or app-period-picker (a range)',
	'apps/storefront': 'the shop’s own date and time elements (apps/storefront/src/app/shared)',
	'apps/release-console': 'the console’s own date and time elements (apps/release-console/src/app/shared)',
};
export const ALLOWLIST = 'scripts/date-boxes-allowlist.json';

const KINDS = 'date|datetime-local|month|time|week';
const INPUT = /<input\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const BROWSERS = [
	new RegExp(`\\stype\\s*=\\s*["']?(?:${KINDS})\\b`, 'i'),
	new RegExp(`\\s\\[(?:attr\\.)?type\\]\\s*=\\s*"[^"]*'(?:${KINDS})'`, 'i'),
];
/** A plain text box that holds a date: the calendar's own, or one that asks for "yyyy-mm-dd". */
const TEXT = /\sngbDatepicker[\s=/>]|\splaceholder\s*=\s*["'](?:y{2,4}|d{1,2}|m{1,2})[-/. ](?:mm?|dd?)[-/. ]/i;
const TYPED_INTO = (tag) => !/\sreadonly[\s=/>]/i.test(tag) || /\s\(input\)\s*=/.test(tag);
const SCRIPTED = new RegExp(
	`\\.type\\s*=\\s*['"](?:${KINDS})['"]|setAttribute\\(\\s*['"]type['"]\\s*,\\s*['"](?:${KINDS})['"]`,
	'g',
);

/** A file's text without its comments; their lines stay, so the numbers are the file's own. */
const withoutComments = (text) => text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));
const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const oneLine = (box) => box.replace(/\s+/g, ' ');

/** The boxes in one file's text, each with its line. */
export function dateBoxes(text, file) {
	const shown = withoutComments(text);
	const tags = [...shown.matchAll(INPUT)].filter(
		([tag]) => BROWSERS.some((kind) => kind.test(tag)) || (TEXT.test(tag) && TYPED_INTO(tag)),
	);
	const scripted = file.endsWith('.ts') ? [...shown.matchAll(SCRIPTED)] : [];
	return [...tags, ...scripted]
		.sort((a, b) => a.index - b.index)
		.map(({ 0: box, index }) => ({
			line: lineAt(shown, index),
			box: oneLine(box),
		}));
}

const TAG = /<[a-z][\w-]*\s(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const OF_A_FORM = /\s(?:formControlName|\[formControl(?:Name)?\])\s*=/;
/** `="false"` greys nothing, so there is nothing to open again. */
const GREYED = /\s\[(?:attr\.)?disabled\]\s*=\s*(?!["']false["'])/;

/** The boxes of a form that only their template greys, each with its line. */
export function openedAgain(text) {
	const shown = withoutComments(text);
	return [...shown.matchAll(TAG)]
		.filter(([tag]) => OF_A_FORM.test(tag) && GREYED.test(tag))
		.map(({ 0: box, index }) => ({ line: lineAt(shown, index), box: oneLine(box) }));
}

const isRead = (name) => /\.(html|ts)$/.test(name) && !/\.(spec|test|testing)\.ts$/.test(name);
const filesIn = (dir) =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return filesIn(path);
		return isRead(entry.name) ? [path] : [];
	});

const sourcesOf = (root, app) => filesIn(join(root, app, 'src'));

/** Every file with such a box, and its boxes. */
export function found(root = ROOT, apps = APPS) {
	return new Map(
		Object.keys(apps)
			.flatMap((app) => sourcesOf(root, app))
			.map((path) => [relative(root, path), dateBoxes(readFileSync(path, 'utf8'), path)])
			.filter(([, boxes]) => boxes.length)
			.sort(([a], [b]) => (a < b ? -1 : 1)),
	);
}

const IMPORT = /\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;

/** Every import in one app of another's code, by its path or by the app's package name. */
export function borrowed(root = ROOT, apps = APPS) {
	const names = Object.keys(apps);
	return names.flatMap((app) => {
		const others = names.filter((name) => name !== app);
		const theirs = (path, from) => {
			const at = from.startsWith('.') ? relative(root, resolve(dirname(path), from)) : from;
			return others.some((other) =>
				[other, `@saha-textile/${basename(other)}`].some((name) => at === name || at.startsWith(`${name}/`)),
			);
		};
		return sourcesOf(root, app).flatMap((path) => {
			const text = path.endsWith('.ts') ? readFileSync(path, 'utf8') : '';
			return [...text.matchAll(IMPORT)]
				.filter(([, from]) => theirs(path, from))
				.map(({ 1: from, index }) => ({
					file: relative(root, path),
					line: text.slice(0, index).split('\n').length,
					from,
				}));
		});
	});
}

export function run(argv, { root = ROOT, apps = APPS, log = console.log, error = console.error } = {}) {
	const path = join(root, ALLOWLIST);
	const list = JSON.parse(readFileSync(path, 'utf8'));
	const now = found(root, apps);
	if (argv.includes('--list')) {
		for (const [file, boxes] of now) for (const { line, box } of boxes) log(`${file}:${line}\t${box}`);
		return 0;
	}
	if (argv.includes('--write')) {
		list.files = list.files.filter((file) => now.has(file));
		writeFileSync(path, `${JSON.stringify(list, null, '\t')}\n`);
	}
	const left = new Set(list.files);
	const fresh = [...now].filter(([file]) => !left.has(file));
	const done = list.files.filter((file) => !now.has(file));
	for (const [file, boxes] of fresh) {
		const own = apps[Object.keys(apps).find((app) => file.startsWith(`${app}/`))];
		for (const { line, box } of boxes)
			error(`${file}:${line}: ${box}\n    A day is picked, never typed: use ${own}.`);
	}
	const taken = borrowed(root, apps);
	for (const { file, line, from } of taken)
		error(
			`${file}:${line}: ${from}\n    An app never imports from another: its date and time elements are its own, in its ` +
				'own style. Rules both need live in packages/core-domain and packages/contracts.',
		);
	const open = Object.keys(apps)
		.flatMap((app) => sourcesOf(root, app))
		.flatMap((path) =>
			openedAgain(readFileSync(path, 'utf8')).map((at) => ({ file: relative(root, path), ...at })),
		);
	for (const { file, line, box } of open)
		error(
			`${file}:${line}: ${box}\n    The form opens this box again: grey it by its control, control.disable(); a select2 by [value], [disabled] and (update) without its control.`,
		);
	for (const file of done)
		error(`${ALLOWLIST}: ${file} is done. Take it off: node scripts/check-date-boxes.mjs --write.`);
	if (fresh.length || done.length || taken.length || open.length) return 1;
	const rest = left.size ? `; ${left.size} files still to do, none new` : '';
	log(`check-date-boxes: OK (no date, month or time is typed${rest})`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exit(run(process.argv.slice(2)));
