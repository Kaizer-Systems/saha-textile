#!/usr/bin/env node
/**
 * A day is India's day, whatever clock the server or the reader's computer keeps (the developer, 26 Dec 2026: "the date
 * mismatch is a huge deal"). A moment is kept in UTC; its day, month and hour are read in one place
 * (`packages/core-domain/src/days/days.ts`, `@saha-textile/core-domain/days` in the admin and the shop, `india-time.ts`
 * in the Release Console, `scripts/india-time.mjs` here). This guard fails `pnpm lint` on the shapes that read them
 * anywhere else, each of which has put a wrong day in the books, on paper or on a screen:
 *
 *   cut       a moment cut to its text: `at.toISOString().slice(0, 10)`, `.split('T')`: the day in UTC, which is
 *             yesterday in India until 05:30
 *   clock     a day or an hour by the computer's own clock: `getDate()`, `setMonth()`, `toDateString()`, `new Date(y, m, d)`
 *   zone      a date or a time written out without its zone: `toLocaleDateString('en-IN')`, `new Intl.DateTimeFormat(…)`
 *             whose options name no `timeZone`; in a template `| date` without one. (In the admin the pipe is
 *             `AdminDatePipe`, which writes India's time; Angular's own `DatePipe` is refused there.)
 *   offset    India's time worked out by hand: `330 * 60_000`, `5.5 * 3_600_000`, `19_800_000`
 *   no-offset a day and a time read with no zone: `new Date(`${day}T00:00:00`)`: the computer's midnight, not India's
 *   last      a day's end written as 23:59, which leaves out its last minute or second: an end is the first moment after
 *             (`firstMomentAfter`, `endMoment`)
 *   db        a day taken by the database without `timezone`: `$dateToString`, `$dateTrunc`, `$month`
 *   copy      a helper the shared file has, written again: `istToday`, `dayBefore`, `addDays`, `lastDayOfMonth`
 *
 *   pnpm check:days                       fails on findings the allowlist does not hold
 *   node scripts/check-days.mjs --list    every finding, as JSON
 *   node scripts/check-days.mjs --prune   allowlist entries nothing matches any more
 *
 * Read: git-tracked source under `apps/<app>/src`, `packages/<package>/src`, `scripts` and `docker`, and the templates of
 * the apps; tests, seeds of the tests and samples of screens are left out. TypeScript's own parser reads each file, so a
 * comment or a text is never taken for code.
 *
 * What may stay is in `scripts/days-allowlist.json`, each with why: a finding passes when its path, kind and line text
 * match an entry. A line can also carry the marker `days:allow <why>`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compare } from './check-law-values.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(join(ROOT, 'package.json'))('typescript');

export const ALLOWLIST = 'scripts/days-allowlist.json';

/** Where a day is worked out: the shared helpers themselves. */
export const HELPERS = new Set([
	'packages/core-domain/src/days/days.ts',
	'packages/release-console-contracts/src/india-time.ts',
	'packages/gateway-simulator/src/http.ts',
	'scripts/india-time.mjs',
	'scripts/check-days.mjs',
]);

const SOURCE =
	/^((apps|packages)\/[^/]+\/src|scripts|docker)\/.+\.(ts|mts|cts|js|mjs|cjs)$|^apps\/[^/]+\/src\/.+\.html$/;
const TESTS =
	/\.(spec|test|e2e|persistence|stories|testing)\.[cm]?[tj]s$|\/(test|tests|__tests__|testing|test-support|e2e|fixtures)\/|\/test-setup\.[cm]?[tj]s$|\.d\.ts$/;

export const inScope = (path) => SOURCE.test(path) && !TESTS.test(path) && !HELPERS.has(path);

const CUTS = new Set(['4', '7', '10', '13', '16', '19']);
const OWN_CLOCK =
	/^get(Date|Month|FullYear|Day|Hours|Minutes)$|^set(Date|Month|FullYear|Hours|Minutes)$|^to(Date|Time)String$/;
const DATE_PARTS = /\b(day|month|year|weekday|hour|minute|second|dateStyle|timeStyle)\b\s*:/;
const NO_OFFSET = /T\d\d:\d\d(:\d\d(\.\d+)?)?$/;
const LAST_MINUTE = /23:59/;
const DB_DAYS =
	/^\$(dateToString|dateTrunc|dateFromString|dateToParts|dateFromParts|month|year|dayOfMonth|dayOfYear|dayOfWeek|week|isoWeek|isoWeekYear|isoDayOfWeek|hour|minute)$/;
const COPIES =
	/^(ist(Today|Day|Date)|india(Today|Day|Date)|today(InIndia|IST)|day(Before|After)|previousDay|nextDay|addDays|plusDays|daysBetween|addMonths|monthEnd|endOfMonth|lastDayOf(The)?Month|isRealDay)$/;
/** A file with none of these has nothing to find; most files stop here. */
const WORTH_READING = new RegExp(
	[
		/toISOString|toLocale(Date|Time)?String|DateTimeFormat|DatePipe|\bto(Date|Time)String\b/,
		/\.[gs]et(Date|Month|FullYear|Day|Hours|Minutes)\(|new Date\([^)]|Date\.parse|23:59|\b330\b|\b5\.5\b|\b19_?800/,
		/\$(date|month|year|day|week|iso|hour|minute)|\|\s*date\b/,
		new RegExp(`\\b${COPIES.source.slice(1, -1)}\\b`),
	]
		.map(({ source }) => source)
		.join('|'),
);

const lineAt = (text, position) => text.slice(0, position).split('\n').length;

/** `| date` with no zone behind its format, in a template. */
function pipes(text) {
	const shown = text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));
	return [...shown.matchAll(/\|\s*date\b(?!\w)(\s*:\s*('[^']*'|"[^"]*"|[\w.$]+(\([^()]*\))?)(\s*:\s*\S)?)?/g)]
		.filter((found) => !found[4])
		.map(({ index }) => index);
}

/** The date-reading shapes of one parsed file, as `[position, kind]`. */
function shapes(path, source, admin) {
	const file = ts.createSourceFile(
		path,
		source,
		ts.ScriptTarget.Latest,
		true,
		/\.[cm]?ts$/.test(path) ? ts.ScriptKind.TS : ts.ScriptKind.JS,
	);
	const said = (node) => node.getText(file);
	const found = [];
	const add = (node, kind) => found.push([node.getStart(file), kind]);
	/** The values this file gives a name, so that options kept in one (`const IST = { timeZone: … }`) are read too. */
	const named = new Map();
	const learn = (node) => {
		if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
			named.set(node.name.text, node.initializer);
		else if (ts.isPropertyDeclaration(node) && node.initializer) named.set(said(node.name), node.initializer);
		ts.forEachChild(node, learn);
	};
	learn(file);
	const words = (node, depth = 0) => {
		const own = said(node);
		if (depth > 3) return own;
		const parts = [own];
		const look = (inner) => {
			const name = ts.isIdentifier(inner) ? inner.text : null;
			if (name && named.has(name) && named.get(name) !== inner) parts.push(words(named.get(name), depth + 1));
			ts.forEachChild(inner, look);
		};
		look(node);
		return parts.join('\n');
	};
	/** The text of a string or a template, with each value in it as nothing. */
	const text = (node) => {
		if (ts.isStringLiteralLike(node)) return node.text;
		if (ts.isTemplateExpression(node))
			return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('');
		if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
			return text(node.left) + text(node.right);
		return '';
	};
	const number = (node) => (ts.isNumericLiteral(node) ? Number(node.text) : null);
	const isDate = (node) => ts.isNewExpression(node) && said(node.expression) === 'Date';

	const visit = (node) => {
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
			const { name, expression: on } = node.expression;
			const args = node.arguments;
			const iso = ts.isCallExpression(on) && /\.toISOString$/.test(said(on.expression));
			if (iso && /^(slice|substring|substr)$/.test(name.text) && args.length === 2 && CUTS.has(said(args[1])))
				add(name, 'cut');
			else if (iso && name.text === 'split' && args[0] && text(args[0]) === 'T') add(name, 'cut');
			else if (OWN_CLOCK.test(name.text) && (name.text.startsWith('set') ? args.length > 0 : args.length === 0))
				add(name, 'clock');
			else if (/^toLocale(Date|Time)?String$/.test(name.text)) {
				const options = args.map((arg) => words(arg)).join('\n');
				const writesDate = name.text !== 'toLocaleString' || DATE_PARTS.test(options) || isDate(on);
				if (writesDate && !/\btimeZone\b/.test(options)) add(name, 'zone');
			} else if (said(on) === 'Date' && name.text === 'parse' && args[0] && NO_OFFSET.test(text(args[0])))
				add(node, 'no-offset');
		}
		if (
			(ts.isNewExpression(node) || ts.isCallExpression(node)) &&
			/(^|\.)DateTimeFormat$/.test(said(node.expression)) &&
			!/\btimeZone\b/.test((node.arguments ?? []).map((arg) => words(arg)).join('\n'))
		)
			add(node, 'zone');
		if (isDate(node)) {
			const args = node.arguments ?? [];
			if (args.length > 1) add(node, 'clock');
			else if (args[0] && NO_OFFSET.test(text(args[0]))) add(node, 'no-offset');
		}
		if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) {
			const pair = [number(node.left), number(node.right)];
			if (
				(pair.includes(330) && pair.some((n) => n === 60_000 || n === 60)) ||
				(pair.includes(5.5) && pair.some((n) => n === 3_600_000 || n === 60))
			)
				add(node, 'offset');
		}
		if (ts.isNumericLiteral(node) && /^19800(000)?$/.test(node.text)) add(node, 'offset');
		if (
			(ts.isStringLiteralLike(node) ||
				ts.isTemplateHead(node) ||
				ts.isTemplateMiddle(node) ||
				ts.isTemplateTail(node)) &&
			LAST_MINUTE.test(node.text)
		)
			add(node, 'last');
		if (
			ts.isPropertyAssignment(node) &&
			DB_DAYS.test(said(node.name).replace(/['"]/g, '')) &&
			!/\btimezone\b|\+05:30/.test(said(node))
		)
			add(node, 'db');
		if (ts.isFunctionDeclaration(node) && node.name && node.body && COPIES.test(node.name.text)) add(node, 'copy');
		if (
			ts.isVariableDeclaration(node) &&
			ts.isIdentifier(node.name) &&
			COPIES.test(node.name.text) &&
			node.initializer &&
			(ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
		)
			add(node, 'copy');
		if (
			admin &&
			ts.isImportDeclaration(node) &&
			text(node.moduleSpecifier) === '@angular/common' &&
			/\bDatePipe\b/.test(said(node))
		)
			add(node, 'zone');
		// A template written inside a component (`template: '…'`).
		if (
			!admin &&
			ts.isPropertyAssignment(node) &&
			said(node.name) === 'template' &&
			ts.isStringLiteralLike(node.initializer)
		)
			for (const at of pipes(said(node.initializer))) found.push([node.initializer.getStart(file) + at, 'zone']);
		ts.forEachChild(node, visit);
	};
	visit(file);
	return found;
}

/** Every such shape in one file: `{ path, line, kind, text }`, one per kind and line. */
export function findingsIn(path, source) {
	if (!WORTH_READING.test(source)) return [];
	const admin = path.startsWith('apps/admin/');
	const places = path.endsWith('.html')
		? admin
			? []
			: pipes(source).map((at) => [at, 'zone'])
		: shapes(path, source, admin);
	const lines = source.split('\n');
	const seen = new Set();
	return places
		.map(([at, kind]) => ({ line: lineAt(source, at), kind }))
		.sort((a, b) => a.line - b.line || (a.kind < b.kind ? -1 : 1))
		.filter(({ line, kind }) => {
			const key = `${line} ${kind}`;
			if (seen.has(key) || /days:allow \S/.test(lines[line - 1])) return false;
			seen.add(key);
			return true;
		})
		.map(({ line, kind }) => ({ path, line, kind, text: lines[line - 1].trim() }));
}

/** Every finding in the git-tracked files under `root`. */
export function scan(root = ROOT) {
	const listed = spawnSync('git', ['ls-files', '-z', '--', 'apps', 'packages', 'scripts', 'docker'], {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 1 << 26,
	});
	if (listed.status !== 0) throw new Error(listed.stderr || 'git ls-files failed');
	return listed.stdout
		.split('\0')
		.filter((path) => path && inScope(path))
		.flatMap((path) => {
			let source;
			try {
				source = readFileSync(join(root, path), 'utf8');
			} catch {
				// Tracked but deleted in the working tree: nothing to read.
				return [];
			}
			return findingsIn(path, source);
		});
}

export function main(argv, root = ROOT, out = console) {
	const findings = scan(root);
	if (argv.includes('--list')) {
		out.log(JSON.stringify(findings, null, '\t'));
		return 0;
	}
	const { entries } = JSON.parse(readFileSync(join(root, ALLOWLIST), 'utf8'));
	const { fresh, stale } = compare(findings, entries);
	if (argv.includes('--prune')) {
		for (const entry of stale)
			out.log(`no longer in the code: ${entry.path}:${entry.line} [${entry.kind}] ${entry.text}`);
		return 0;
	}
	if (fresh.length) {
		out.error(
			"A day, a month or an hour read without India's clock. Take it from `@saha-textile/core-domain` (days.ts: `istDay`, " +
				'`todayInIndia`, `firstMomentOf`, `firstMomentAfter`, `addDays`, `monthEnd`), in the admin and the shop from ' +
				'`@saha-textile/core-domain/days`, in the Release Console from india-time.ts. Not a day of ours? Mark the line ' +
				'`days:allow <why>`.',
		);
		for (const finding of fresh) out.error(`  ${finding.path}:${finding.line} [${finding.kind}] ${finding.text}`);
		return 1;
	}
	const note = stale.length ? `; ${stale.length} allowlist entries no longer match (--prune lists them)` : '';
	out.log(`check-days: OK (${findings.length} known cases, each in ${ALLOWLIST}${note})`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = main(process.argv.slice(2));
}
