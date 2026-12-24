#!/usr/bin/env node
/**
 * Law values never live in code (owner lock 2026-12-12, AGENTS.md §5): "this should not be done at all. no hard coding
 * like that. fix it appropriately immediately and to never repeat such a mistake." Time limits, rates, thresholds,
 * legal dates and States belong in dated rule data read by the document's own date; a State comes from the GST
 * registration, location or employee. This guard fails `pnpm lint` on NEW law-looking literals in shipping source:
 *
 *   state    a GST State code (01–38) as a string literal on a line about a State (`stateCode: '19'`, `?? '19'`)
 *   date     an ISO date as a string literal ('2026-11-30', '2026-04-01T00:00:00Z')
 *   rate     a rate in code: a `*_RATE` / `*_RATES` constant, a percentage constant (`*_PERCENT`, `*_PCT`) given a
 *            number, `* 0.18`, `* 18 / 100` or any share of an amount (`profit * 0.9`) on a line about tax, money or a
 *            rate, or a `max(28)` cap on a rate
 *   limit    a money threshold: one named like a limit (`*_LIMIT*`, `*_ABOVE*`, `*_CAP*`, `*_FROM_INR`) given a number of
 *            4+ digits, or an amount written with its digits grouped (`600_000`) that a line about money compares with,
 *            takes the higher or lower of, or returns
 *
 *   pnpm check:law-values            fails on findings the allowlist does not hold
 *   node scripts/check-law-values.mjs --list     every finding, as JSON
 *   node scripts/check-law-values.mjs --prune    allowlist entries nothing matches any more
 *
 * Only git-tracked files under `apps/<app>/src` and `packages/<package>/src` are read (never the git-ignored working
 * folders). TypeScript's own scanner reads each file, so comments are never taken for code and a quote inside a
 * comment, a regular expression or a template never confuses it. Tests, the dated rule data itself (`RULE_DATA`),
 * sample and seed data, and the tools that handle no tax, payroll or GST law (`NOT_LAW`) are out of scope.
 *
 * Today's known cases are in `scripts/law-values-allowlist.json`: each entry's path, kind and line text (the line
 * number is kept for reading; lines move as files change), with why it may stay or who moves it into rule data. A
 * finding passes when its path, kind and trimmed line text match an entry, so edits elsewhere in a file never trip
 * it, while a new or changed line fails. When a listed value moves into rule data, delete its entry. A line that is
 * genuinely not law (an id or a sample that only looks like one) can carry the marker `law-values:allow <why>`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(join(ROOT, 'package.json'))('typescript');
const K = ts.SyntaxKind;

export const ALLOWLIST = 'scripts/law-values-allowlist.json';

const SOURCE = /^(apps|packages)\/[^/]+\/src\/.+\.(ts|mts|cts|js|mjs|cjs)$/;
const TESTS =
	/(\.(spec|test)\.[cm]?[tj]s$)|(\/(test|tests|__tests__|testing|e2e)\/)|(\/test-setup\.[cm]?[tj]s$)|(\.d\.ts$)/;

/** Where such values belong (the dated rule data itself), or sample and seed data nothing reads as law. */
export const RULE_DATA = [
	// The rule engine's data: tax rule sets (RS-LIMITS, RS-TDS, HSN bands), law packs and starter packs, each entry dated
	// with its own source (agent K's area).
	/^packages\/core-domain\/src\/templates\//,
	// RS-LIMITS' turnover entries kept beside the registration checks (dated, sourced).
	/^packages\/core-domain\/src\/company\/registration-limits\.ts$/,
	// Professional tax starting sets, dated and sourced, copied into a payroll-rules version (brief 26 PT4).
	/^packages\/core-domain\/src\/payroll\/pt-starting-sets\.ts$/,
	// Sample data: the Document formats preview shop, the sandbox's demo orders, seeds, the component gallery.
	/^apps\/api\/src\/documents\/document-previews\.ts$/,
	/^apps\/api\/src\/sandbox\//,
	/^apps\/api\/src\/sandbox-[^/]+\.ts$/,
	/^apps\/api\/src\/seed-[^/]+\.ts$/,
	/^packages\/adapters-db-mongo\/src\/seed\//,
	/^apps\/developer-portal-storybook\/src\/(.+\.stories\.ts|fixtures\/.+)$/,
];

/** Tools that handle no tax, payroll or GST law: the Release Console, the developer portal, the test-only simulator. */
export const NOT_LAW = [
	/^apps\/release-console[^/]*\//,
	/^packages\/release-console-[^/]+\//,
	/^apps\/developer-portal\//,
	/^packages\/gateway-simulator\//,
];

const STATE_VALUE = /^(0[1-9]|[12]\d|3[0-8])$/;
const ABOUT_A_STATE = /state|placeofsupply|\bpos\b/i;
const DATE_VALUE = /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(T[\d:.]+Z?)?$/;
const RATE_CONSTANT = /\b[A-Z][A-Z0-9_]*_RATES?\b\s*(:\s*[^=]+)?=(?!=)/;
const RATE_ARITHMETIC = /\*\s*(0?\.(0[125]|075|1|12|18|28)(?!\d)|(5|12|18|28)\s*\/\s*100\b)/;
const ABOUT_MONEY = /gst|tax|tds|tcs|cess|duty|rate|price|amount|paise|inr|rupee|total|value|fee|charge/i;
/** A percentage held in a constant: `PARTNER_INTEREST_CAP_PERCENT = 12`. */
const PERCENT_CONSTANT = /\b[A-Z][A-Z0-9_]*_(PERCENT|PCT)\b\s*(:\s*[^=]+)?=\s*\d/;
/** An amount by its name in code: `bookProfitINR`, `taxablePaise`, `wages`. */
const NAMES_AN_AMOUNT = /\b[\w.]*(INR|[Pp]aise|[Pp]rofit|[Tt]urnover|[Ii]ncome|[Ww]ages|[Ss]alary|[Rr]upees)\w*/;
/** A share of an amount: `profitINR * 0.9`. */
const SHARE = /[\w)\]]\s*\*\s*0?\.\d+\b/;
/** An amount written out (`600_000`) that a line compares with, takes the higher or lower of, or answers. */
const WRITTEN_AMOUNT =
	/([<>]=?|\breturn)\s*\d{1,3}(_\d{2,3})+\b|\bMath\.(min|max)\((\s*[^()]*,)?\s*[^(),]*\d{1,3}(_\d{2,3})+\b/;
const RATE_CAP = /\bmax\(\s*28\s*\)/;
const ABOUT_A_RATE = /rate|gst|tax|percent|pct/i;
const LIMIT_CONSTANT =
	/\b[A-Z][A-Z0-9_]*(_LIMIT[A-Z0-9_]*|_ABOVE[A-Z0-9_]*|_CAP[A-Z0-9_]*|_FROM_INR)\b\s*(:\s*[^=]+)?=\s*\d[\d_]{3,}/;

/** After these a `/` divides; after anything else it starts a regular expression. */
const ENDS_AN_EXPRESSION = new Set([
	K.Identifier,
	K.PrivateIdentifier,
	K.NumericLiteral,
	K.BigIntLiteral,
	K.StringLiteral,
	K.NoSubstitutionTemplateLiteral,
	K.TemplateTail,
	K.RegularExpressionLiteral,
	K.CloseParenToken,
	K.CloseBracketToken,
	K.CloseBraceToken,
	K.ThisKeyword,
	K.SuperKeyword,
	K.TrueKeyword,
	K.FalseKeyword,
	K.NullKeyword,
	K.PlusPlusToken,
	K.MinusMinusToken,
]);

/**
 * One file read by TypeScript's scanner: its code with every comment blanked (line breaks and positions kept) and its
 * string literals with their line numbers (1-based).
 */
export function readSource(source) {
	const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, source);
	const code = source.split('');
	const strings = [];
	const stack = [];
	let previous = null;
	const starts = [0];
	for (let at = source.indexOf('\n'); at !== -1; at = source.indexOf('\n', at + 1)) starts.push(at + 1);
	/** The 1-based line a position is on. */
	const line = (position) => {
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const mid = (low + high + 1) >> 1;
			if (starts[mid] <= position) low = mid;
			else high = mid - 1;
		}
		return low + 1;
	};
	for (let kind = scanner.scan(); kind !== K.EndOfFileToken; kind = scanner.scan()) {
		if (kind === K.SingleLineCommentTrivia || kind === K.MultiLineCommentTrivia) {
			for (let at = scanner.getTokenStart(); at < scanner.getTokenEnd(); at += 1)
				if (code[at] !== '\n') code[at] = ' ';
			continue;
		}
		if (kind === K.WhitespaceTrivia || kind === K.NewLineTrivia || kind === K.ShebangTrivia) continue;
		if ((kind === K.SlashToken || kind === K.SlashEqualsToken) && !ENDS_AN_EXPRESSION.has(previous)) {
			kind = scanner.reScanSlashToken();
		}
		if (kind === K.TemplateHead) stack.push('template');
		else if (kind === K.OpenBraceToken) stack.push('brace');
		else if (kind === K.CloseBraceToken) {
			if (stack.at(-1) === 'template') {
				kind = scanner.reScanTemplateToken(false);
				if (kind === K.TemplateTail) stack.pop();
			} else stack.pop();
		}
		if (kind === K.StringLiteral || kind === K.NoSubstitutionTemplateLiteral) {
			strings.push({ line: line(scanner.getTokenStart()), value: scanner.getTokenValue() });
		}
		previous = kind;
	}
	return { code: code.join(''), strings };
}

/** Every law-looking line of one file: `{ path, line, kind, text }`, one per kind and line. */
export function findingsIn(path, source) {
	const { code, strings } = readSource(source);
	const codeLines = code.split('\n');
	const lines = source.split('\n');
	const kinds = new Map();
	const add = (line, kind) => {
		if (!kinds.has(line)) kinds.set(line, new Set());
		kinds.get(line).add(kind);
	};
	for (const { line, value } of strings) {
		if (STATE_VALUE.test(value) && ABOUT_A_STATE.test(codeLines[line - 1] ?? '')) add(line, 'state');
		if (DATE_VALUE.test(value)) add(line, 'date');
	}
	codeLines.forEach((text, index) => {
		const rate =
			RATE_CONSTANT.test(text) ||
			PERCENT_CONSTANT.test(text) ||
			(SHARE.test(text) && NAMES_AN_AMOUNT.test(text)) ||
			(RATE_ARITHMETIC.test(text) && ABOUT_MONEY.test(text)) ||
			(RATE_CAP.test(text) && ABOUT_A_RATE.test(text));
		if (rate) add(index + 1, 'rate');
		const limit = LIMIT_CONSTANT.test(text) || (WRITTEN_AMOUNT.test(text) && NAMES_AN_AMOUNT.test(text));
		if (limit) add(index + 1, 'limit');
	});
	const found = [];
	for (const [line, set] of [...kinds].sort((a, b) => a[0] - b[0])) {
		const text = (lines[line - 1] ?? '').trim();
		if (/law-values:allow/.test(text)) continue;
		for (const kind of ['state', 'date', 'rate', 'limit'])
			if (set.has(kind)) found.push({ path, line, kind, text });
	}
	return found;
}

/** Whether a tracked path is shipping source this guard reads. */
export function inScope(path) {
	return (
		SOURCE.test(path) &&
		!TESTS.test(path) &&
		!RULE_DATA.some((rule) => rule.test(path)) &&
		!NOT_LAW.some((rule) => rule.test(path))
	);
}

const keyOf = (entry) => `${entry.path}\u0000${entry.kind}\u0000${entry.text}`;

/** Findings the allowlist does not hold, and allowlist entries nothing matches any more. */
export function compare(findings, allowlist) {
	const left = new Map();
	for (const entry of allowlist) left.set(keyOf(entry), [...(left.get(keyOf(entry)) ?? []), entry]);
	const fresh = [];
	for (const finding of findings) {
		const waiting = left.get(keyOf(finding));
		if (waiting?.length) waiting.shift();
		else fresh.push(finding);
	}
	return { fresh, stale: [...left.values()].flat() };
}

/** Git-tracked files under apps/ and packages/, read from `root`. */
export function scan(root = ROOT) {
	const listed = spawnSync('git', ['ls-files', '-z', '--', 'apps', 'packages'], { cwd: root, encoding: 'utf8' });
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
	const allowlist = JSON.parse(readFileSync(join(root, ALLOWLIST), 'utf8')).entries;
	const { fresh, stale } = compare(findings, allowlist);
	if (argv.includes('--prune')) {
		for (const entry of stale)
			out.log(`no longer in the code: ${entry.path}:${entry.line} [${entry.kind}] ${entry.text}`);
		return 0;
	}
	if (fresh.length) {
		out.error(
			'Law values in code (owner lock 2026-12-12, AGENTS.md §5): keep each in dated rule data read by the ' +
				"document's date, and take a State from the GST registration, location or employee. Not law? Mark the " +
				'line `law-values:allow <why>`.',
		);
		for (const finding of fresh) out.error(`  ${finding.path}:${finding.line} [${finding.kind}] ${finding.text}`);
		return 1;
	}
	const note = stale.length ? `; ${stale.length} allowlist entries no longer match (--prune lists them)` : '';
	out.log(`check-law-values: OK (${findings.length} known cases, each in ${ALLOWLIST}${note})`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = main(process.argv.slice(2));
}
