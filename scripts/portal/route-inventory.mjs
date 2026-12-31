#!/usr/bin/env node
/**
 * The developer portal's API route inventory, `docs/api/route-inventory.md`, written from the code.
 *
 *   pnpm docs:routes              rewrites the page
 *   pnpm check:route-inventory    fails, naming the routes added, removed or changed, when the page differs from
 *                                 what `docs:routes` would write (part of `pnpm lint` and `pnpm lint:shop`)
 *
 * Both take `--root <folder>` to work on another checkout, such as a worktree.
 *
 * Every route comes from a controller in apps/api/src, found and read as `../api-controllers.mjs` describes: its
 * method and address from `@Controller` and the method decorator, its access from `@Public`, `@IdentityProbe`,
 * `@Audience`, `@RequirePermissions`, `@RequireRoles`, `@ResolvePermissions` and the operations-key guard, and its
 * purpose from the `@ApiOperation` summary. Everything else on the page is written by hand in
 * `route-inventory-text.md` beside this file:
 *
 * - Its front matter becomes the page's. `'{{last verified}}'` is the page's own date, kept while nothing else on
 *   the page changes and set to today when something does; the `'{{controller folders}}'` line becomes one line per
 *   top folder of apps/api/src that holds a route.
 * - `{{route count}}` and `{{group count}}` become the numbers of routes and of groups.
 * - A `## ` heading followed by a `<!-- routes … -->` comment is a group of routes: the comment says which routes
 *   it takes, the text under it introduces them, and the table follows that text. A route goes to the first group,
 *   in page order, whose rule takes it; a group that takes none is left off the page.
 * - The `<!-- purposes … -->` comment replaces the purpose of each route it names (`METHOD /path: purpose`).
 * - Any other comment is a note for whoever edits the file and never reaches the page.
 *
 * A rule has one condition per line, and every condition must hold; a line `or` starts another set of conditions:
 *
 *   file <pattern>       the controller's file, relative to apps/api/src, matches the regular expression
 *   path <pattern>       the route's address matches it
 *   not file <pattern>   the file does not match (and `not path <pattern>` for the address)
 *
 * A route no group takes, a purpose for a route that does not exist and a decorator that cannot be read each stop
 * both commands, naming what to fix; nothing is left off the page quietly. The page is formatted with the
 * repository's Prettier settings, so `pnpm format` leaves it as it is.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { blankComments, CONTROLLER_ROOT, controllerFiles } from '../api-controllers.mjs';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const PAGE = 'docs/api/route-inventory.md';
export const TEXT = 'scripts/portal/route-inventory-text.md';

const HTTP_METHODS = new Set(['Get', 'Post', 'Put', 'Patch', 'Delete']);
/** Stands in for the page's date until the page is formatted; the same length as a real date. */
const DATE_MARK = '0000-00-00';

// ---------------------------------------------------------------------------------------------------------------
// Reading the controllers

/** The index of the bracket that closes the one at `open`, past any quoted text; -1 when it never closes. */
function closingBracket(source, open) {
	let depth = 0;
	let quote = null;
	for (let index = open; index < source.length; index += 1) {
		const char = source[index];
		if (quote) {
			if (char === '\\') index += 1;
			else if (char === quote) quote = null;
		} else if (char === "'" || char === '"' || char === '`') quote = char;
		else if (char === '(') depth += 1;
		else if (char === ')' && (depth -= 1) === 0) return index;
	}
	return -1;
}

/** `@Name(`, with or without type arguments between the two: `@AddsOnce<SuppliersController>(`. */
const DECORATOR = /@([A-Za-z]+)(?:<[^()]*>)?\(/;

/** Every `@Name(…)` decorator that starts between `from` and `to`. */
function decoratorsBetween(source, from, to) {
	const found = [];
	const pattern = new RegExp(DECORATOR, 'g');
	pattern.lastIndex = from;
	for (let match = pattern.exec(source); match && match.index < to; match = pattern.exec(source)) {
		const close = closingBracket(source, match.index + match[0].length - 1);
		if (close < 0) break;
		found.push({ name: match[1], argument: source.slice(match.index + match[0].length, close) });
		pattern.lastIndex = close + 1;
	}
	return found;
}

/** The decorators written one after another from `start`, up to the first thing that is not one. */
function decoratorChain(source, start) {
	const chain = [];
	let position = start;
	for (;;) {
		const gap = /(?:\s+|\/\/[^\n]*)*/y;
		gap.lastIndex = position;
		gap.exec(source);
		position = gap.lastIndex;
		const name = new RegExp(DECORATOR, 'y');
		name.lastIndex = position;
		const match = name.exec(source);
		const close = match ? closingBracket(source, position + match[0].length - 1) : -1;
		if (close < 0) return chain;
		chain.push({ name: match[1], argument: source.slice(position + match[0].length, close), at: position });
		position = close + 1;
	}
}

/** The text of a decorator argument that starts with a single-quoted string, such as `'admin/orders'`. */
const leadingString = (argument) => /^\s*'([^']*)'/.exec(argument)?.[1] ?? '';

/** A route's address, as Nest serves it: prefix and own part joined by single slashes, no slash at the end. */
const addressOf = (prefix, own) =>
	`/${[prefix, own].filter(Boolean).join('/')}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

/**
 * What a set of `@RequirePermissions` decorators asks for, one need per argument. Every need must be met; a need is a
 * list of codes, and any one of them meets it: `'order.index'` is a list of one, `['attendance.index',
 * 'attendance.export']` a list of two.
 */
const needsOf = (decorators) =>
	decorators.flatMap((decorator) =>
		[...decorator.argument.matchAll(/\[([^\]]*)\]|'([^']+)'/g)].map((need) =>
			need[2] ? [need[2]] : [...need[1].matchAll(/'([^']+)'/g)].map((code) => code[1]),
		),
	);

/** The pipe that validates one thing a route takes: its contract's name, written there or in a `const` of the file. */
function contractIn(argument, source) {
	const pipe = /new\s+ZodValidationPipe\(\s*([A-Za-z_$][\w$]*)/;
	const named = /(?:^|,)\s*([A-Za-z_$][\w$]*)\s*,?\s*$/.exec(argument)?.[1];
	const declared = named && new RegExp(`const\\s+${named.replace(/\$/g, '\\$')}\\s*=\\s*([^;]+);`).exec(source)?.[1];
	return (pipe.exec(argument) ?? pipe.exec(declared || ''))?.[1] ?? null;
}

/** What a route takes: each `@Body`, `@Query` and `@Param`, the one part it names, and the contract that validates it. */
const takenIn = (signature, source) =>
	decoratorsBetween(signature, 0, signature.length)
		.filter(({ name }) => name === 'Body' || name === 'Query' || name === 'Param')
		.map(({ name, argument }) => ({
			from: name,
			part: leadingString(argument),
			contract: contractIn(argument, source),
		}));

const lineAt = (source, index) => source.slice(0, index).split('\n').length;

/**
 * The routes one file declares, in the order it declares them, and anything in it that could not be read.
 * `file` is the path relative to apps/api/src.
 */
export function routesInSource(text, file) {
	const source = blankComments(text);
	const routes = [];
	const problems = [];
	const starts = [...source.matchAll(/@Controller\(/g)].map((match) => match.index);
	starts.forEach((start, index) => {
		const end = starts[index + 1] ?? source.length;
		const classAt = source.indexOf('class ', start);
		// A class's own decorators sit between the end of whatever came before it and its `class` keyword.
		const classDecorators = decoratorsBetween(source, Math.max(source.lastIndexOf('\n}\n', start), 0), classAt);
		const controller = classDecorators.find((decorator) => decorator.name === 'Controller');
		// With no `class` after it, nothing lies before it either (`classAt` is -1), so it reads as missing too.
		if (!controller) {
			problems.push(`${file}: could not read the @Controller at line ${lineAt(source, start)}`);
			return;
		}
		const body = source.slice(classAt, end);
		const opening = body.indexOf('{') + 1;
		const methods = [...body.matchAll(/@(Get|Post|Put|Patch|Delete)\(/g)];
		for (const [at, match] of methods.entries()) {
			// A route's decorators start after the blank line or closing brace that ends the member before it.
			const chainStart = Math.max(
				body.lastIndexOf('\n\n', match.index),
				body.lastIndexOf('\n\t}\n', match.index) + 3,
				opening,
			);
			const chain = decoratorChain(body, chainStart);
			const route = chain.find((decorator) => HTTP_METHODS.has(decorator.name));
			if (route?.at !== match.index) {
				problems.push(
					`${file}: could not read the decorators of the @${match[1]} at line ${lineAt(source, classAt + match.index)}`,
				);
				continue;
			}
			const own = (name) => chain.filter((decorator) => decorator.name === name);
			const inherited = (name) => classDecorators.filter((decorator) => decorator.name === name);
			const either = (name) => [...own(name), ...inherited(name)];
			const ownNeeds = needsOf(own('RequirePermissions'));
			const summary = own('ApiOperation')[0]?.argument.match(
				/summary:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`([^`]*)`)/s,
			);
			routes.push({
				file,
				method: route.name.toUpperCase(),
				path: addressOf(leadingString(controller.argument), leadingString(route.argument)),
				summary: (summary?.slice(1).find(Boolean) ?? '').replace(/\\'/g, "'"),
				opsKey: either('UseGuards').some((decorator) => decorator.argument.includes('OpsTokenGuard')),
				shopKey: either('UseGuards').some((decorator) => decorator.argument.includes('ShopServerTokenGuard')),
				receiptKey: either('UseGuards').some((decorator) =>
					decorator.argument.includes('DeliveryReportTokenGuard'),
				),
				identityProbe: own('IdentityProbe').length > 0,
				isPublic: either('Public').length > 0,
				roles: either('RequireRoles').length > 0,
				permissions: ownNeeds.length ? ownNeeds : needsOf(inherited('RequirePermissions')),
				resolvesPermissions: either('ResolvePermissions').length > 0,
				audience: (own('Audience')[0] ?? inherited('Audience')[0])?.argument.replace(/['"\s]/g, '') ?? '',
				takes: takenIn(body.slice(match.index, methods[at + 1]?.index), source),
				addsOnce: leadingString([...own('AddsOnce'), ...own('AddsEachOnce')][0]?.argument ?? '') || null,
			});
		}
	});
	return { routes, problems };
}

/** Every route the API declares, file by file, and anything that could not be read. */
export function readRoutes(root) {
	const sourceRoot = join(root, CONTROLLER_ROOT);
	const routes = [];
	const problems = [];
	for (const path of controllerFiles(sourceRoot)) {
		const found = routesInSource(readFileSync(path, 'utf8'), relative(sourceRoot, path).split(sep).join('/'));
		routes.push(...found.routes);
		problems.push(...found.problems);
	}
	return { routes, problems };
}

// ---------------------------------------------------------------------------------------------------------------
// What the page says about a route

/** Who may call a route, in the words of the page's Access column. */
export function accessOf(route) {
	if (route.opsKey) return 'Ops key';
	if (route.shopKey) return 'Shop server key';
	if (route.receiptKey) return 'Message provider key';
	if (route.identityProbe) return 'Public (identity probe)';
	if (route.isPublic) return 'Public';
	if (route.roles) return 'Staff or admin session';
	if (route.permissions.length)
		return route.permissions.map((need) => need.map((code) => `\`${code}\``).join(' or ')).join(', ');
	if (route.resolvesPermissions) return 'Admin session (permission-aware)';
	if (route.audience === 'admin') return 'Admin session';
	if (route.audience === 'storefront') return 'Storefront session';
	return 'Any session';
}

const NOTE_WORDS = /brief|revision \d+|DEC-|EW6C|REQUEST-\d+|payfix/;
const REFERENCE =
	/^(?:[A-Za-z]{1,4}-?\d+[a-z]?(?:\.\d+)?|p\d+[a-z]|revision \d+|v\d+|Q\d+|CA D\d+[.\d]*|DEC-[\w-]+)(?: Details| Q\d+)?$/;

/**
 * A summary as the page's Purpose column says it. Brackets that only name the brief, decision or item a route was
 * built for, such as `(S5)`, `(brief 26 B6)` or `(DEC-B2B-ZONES)`, are working notes rather than a description,
 * so they are left out; anything else in a bracket stays. A note always follows a space, so a bracket written
 * against a word, such as the clause in `CARO 3(ii)(a)`, is part of the text.
 */
export function purposeFrom(summary) {
	return summary
		.replace(/(^|\s)\(([^()]*)\)/g, (whole, before, inner) => {
			if (NOTE_WORDS.test(inner)) {
				const kept = inner
					.split(';')
					.map((part) => part.trim())
					.filter((part) => part && !NOTE_WORDS.test(part) && !REFERENCE.test(part));
				return kept.length ? `${before}(${kept.join('; ')})` : before;
			}
			return inner.split(/[,;]/).every((part) => REFERENCE.test(part.trim())) ? before : whole;
		})
		.replace(/\s{2,}/g, ' ')
		.replace(/\s+([.,;])/g, '$1')
		.trim();
}

// ---------------------------------------------------------------------------------------------------------------
// The hand-written text

const RULE_LINE = /^(not )?(file|path) (.+)$/;
const PURPOSE_LINE = /^(GET|POST|PUT|PATCH|DELETE) (\S+): (.+)$/;
const COMMENT = /<!--[\s\S]*?-->/g;

/** A group's rule, from the lines of its `<!-- routes … -->` comment. */
function ruleFrom(lines, title, problems) {
	const alternatives = [[]];
	for (const line of lines) {
		if (line === 'or') {
			alternatives.push([]);
			continue;
		}
		const parts = RULE_LINE.exec(line);
		if (!parts) {
			problems.push(`the rule of "${title}" has a line that is not a condition: ${line}`);
			continue;
		}
		try {
			alternatives.at(-1).push({ field: parts[2], negate: Boolean(parts[1]), pattern: new RegExp(parts[3]) });
		} catch {
			problems.push(`the rule of "${title}" has a pattern that is not a regular expression: ${parts[3]}`);
		}
	}
	if (alternatives.some((conditions) => conditions.length === 0))
		problems.push(`the rule of "${title}" has an empty part`);
	return (route) =>
		alternatives.some((conditions) =>
			conditions.every((condition) => condition.pattern.test(route[condition.field]) !== condition.negate),
		);
}

const commentLines = (body) =>
	body
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);

/**
 * The text file, read into the parts the page is made of: the front matter, the text before the first heading,
 * the sections in order (a group carries its rule), the purposes that replace summaries, and any problems.
 */
export function readText(text) {
	const problems = [];
	const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(text);
	if (!frontMatter) return { problems: ['the text file does not start with front matter between two --- lines'] };
	let body = text.slice(frontMatter[0].length);

	const purposes = new Map();
	body = body.replace(/<!-- purposes\n([\s\S]*?)-->/, (whole, list) => {
		for (const line of commentLines(list)) {
			const parts = PURPOSE_LINE.exec(line);
			if (parts) purposes.set(`${parts[1]} ${parts[2]}`, parts[3]);
			else problems.push(`a purposes line is not "METHOD /path: purpose": ${line}`);
		}
		return '';
	});

	// Split at the `## ` headings, never inside a fenced code block.
	const sections = [{ heading: '', lines: [] }];
	let fenced = false;
	for (const line of body.split('\n')) {
		if (line.startsWith('```')) fenced = !fenced;
		if (!fenced && line.startsWith('## ')) sections.push({ heading: line, lines: [] });
		else sections.at(-1).lines.push(line);
	}

	const parts = sections.map(({ heading, lines }) => {
		const title = heading.slice(3).trim();
		let content = lines.join('\n');
		const rule = /^\s*<!-- routes\n([\s\S]*?)-->/.exec(content);
		content = content
			.slice(rule ? rule[0].length : 0)
			.replace(COMMENT, '')
			.trim();
		return { heading, title, content, takes: rule ? ruleFrom(commentLines(rule[1]), title, problems) : null };
	});
	return { frontMatter: frontMatter[1], preamble: parts[0].content, sections: parts.slice(1), purposes, problems };
}

// ---------------------------------------------------------------------------------------------------------------
// The page

const escapeCell = (text) => text.replace(/\|/g, '\\|');

function table(routes, purposes) {
	const rows = routes.map(
		(route) =>
			`| \`${route.method}\` | \`${route.path}\` | ${escapeCell(accessOf(route))} | ${escapeCell(purposes.get(`${route.method} ${route.path}`) ?? purposeFrom(route.summary))} |`,
	);
	return ['| Method | Route | Access | Purpose |', '| --- | --- | --- | --- |', ...rows].join('\n');
}

/**
 * The page for these routes and this text, unformatted, with `DATE_MARK` for its date. Problems (a route in no
 * group, a purpose for a route that does not exist) and notes (a group that takes no route) come back beside it.
 */
export function composePage(routes, text) {
	const problems = [];
	const notes = [];
	const groups = text.sections.filter((section) => section.takes).map((section) => ({ section, routes: [] }));
	for (const route of routes) {
		const group = groups.find((candidate) => candidate.section.takes(route));
		if (group) group.routes.push(route);
		else
			problems.push(
				`${route.method} ${route.path} (${CONTROLLER_ROOT}/${route.file}) is in no group: add it to a group's rule in ${TEXT}`,
			);
	}
	const keys = new Set(routes.map((route) => `${route.method} ${route.path}`));
	for (const key of text.purposes.keys())
		if (!keys.has(key)) problems.push(`${TEXT} gives a purpose for ${key}, which is not a route: remove it`);

	const shown = groups.filter((group) => group.routes.length > 0);
	for (const group of groups)
		if (group.routes.length === 0)
			notes.push(`"${group.section.title}" takes no route, so it is left off the page`);

	const folders = [...new Set(routes.map((route) => `${CONTROLLER_ROOT}/${route.file.split('/')[0]}`))].sort();
	const frontMatter = text.frontMatter
		.replace("'{{last verified}}'", `'${DATE_MARK}'`)
		.replace(/^([ \t]*)- '\{\{controller folders\}\}'$/m, (line, indent) =>
			folders.map((folder) => `${indent}- ${folder}`).join('\n'),
		);
	const blocks = [text.preamble];
	for (const section of text.sections) {
		const group = groups.find((candidate) => candidate.section === section);
		if (!group) blocks.push(section.heading, section.content);
		else if (group.routes.length) blocks.push(section.heading, section.content, table(group.routes, text.purposes));
	}
	const body = blocks
		.filter(Boolean)
		.join('\n\n')
		.replaceAll('{{route count}}', String(routes.length))
		.replaceAll('{{group count}}', String(shown.length));
	return { page: `---\n${frontMatter}\n---\n\n${body}\n`, problems, notes, groups: shown.length };
}

/** The page's own date, from its front matter. */
export const dateOf = (page) => /^last_verified: '(\d{4}-\d{2}-\d{2})'$/m.exec(page)?.[1] ?? null;

/** A day as YYYY-MM-DD in this computer's time zone, as the portal validator reads it. */
export const localDate = (day) =>
	[day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');

/** Formats the page the way `pnpm format` would. */
async function formatted(page) {
	const prettier = await import('prettier');
	const pagePath = join(REPOSITORY_ROOT, PAGE);
	const config = await prettier.resolveConfig(pagePath);
	return prettier.format(page, { ...config, filepath: pagePath });
}

// ---------------------------------------------------------------------------------------------------------------
// Comparing the page with the code

/** The routes a page's tables list, by `METHOD /path`, with the group, access and purpose it gives each. */
export function routesOnPage(page) {
	const found = new Map();
	let group = '';
	let fenced = false;
	for (const line of page.split('\n')) {
		if (line.startsWith('```')) fenced = !fenced;
		if (!fenced && line.startsWith('## ')) group = line.slice(3).trim();
		const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim());
		const method = /^`(GET|POST|PUT|PATCH|DELETE)`$/.exec(cells[1] ?? '');
		if (line.startsWith('|') && method)
			found.set(`${method[1]} ${cells[2].replaceAll('`', '')}`, { group, access: cells[3], purpose: cells[4] });
	}
	return found;
}

/** What differs between the page and the generator's page, in lines a reader can act on. */
export function differences(current, expected) {
	const before = routesOnPage(current);
	const after = routesOnPage(expected);
	const lines = [];
	for (const [key, route] of after) if (!before.has(key)) lines.push(`added    ${key} (${route.group})`);
	for (const key of before.keys()) if (!after.has(key)) lines.push(`removed  ${key}`);
	for (const [key, route] of after) {
		const was = before.get(key);
		if (!was) continue;
		for (const field of ['group', 'access', 'purpose'])
			if (was[field] !== route[field])
				lines.push(`changed  ${key}: ${field} "${was[field]}" is now "${route[field]}"`);
	}
	if (lines.length) return lines;
	const currentLines = current.split('\n');
	const expectedLines = expected.split('\n');
	const at = expectedLines.findIndex((line, index) => line !== currentLines[index]);
	const line = at < 0 ? expectedLines.length : at;
	return [
		`the routes match, but the text differs at line ${line + 1} (the page's words come from ${TEXT})`,
		`  page:      ${currentLines[line] ?? '(nothing)'}`,
		`  generated: ${expectedLines[line] ?? '(nothing)'}`,
	];
}

// ---------------------------------------------------------------------------------------------------------------
// Command line

/**
 * Writes the page, or with `--check` only compares it. Returns the exit code: 0 when the page is (now) what the
 * code says, 1 when it is not or when something could not be read.
 */
export async function main(argv, { today = localDate(new Date()), log = console.log, error = console.error } = {}) {
	let check = false;
	let root = REPOSITORY_ROOT;
	for (let index = 0; index < argv.length; index += 1) {
		if (argv[index] === '--check') check = true;
		else if (argv[index] === '--root' && argv[index + 1]) root = resolve(argv[(index += 1)]);
		else {
			error(
				`route-inventory: usage: route-inventory.mjs [--check] [--root <folder>] (not understood: ${argv[index]})`,
			);
			return 1;
		}
	}
	const name = check ? 'check-route-inventory' : 'route-inventory';

	const text = readText(readFileSync(join(root, TEXT), 'utf8'));
	const read = readRoutes(root);
	const composed = text.problems.length ? { problems: [], notes: [] } : composePage(read.routes, text);
	const problems = [...text.problems, ...read.problems, ...composed.problems];
	if (problems.length) {
		for (const problem of problems) error(`${name}: ${problem}`);
		error(`${name}: ${problems.length} problem(s)${check ? '' : '; the page was not written'}.`);
		return 1;
	}
	for (const note of composed.notes) log(`${name}: note: ${note}`);

	const pagePath = join(root, PAGE);
	const current = existsSync(pagePath) ? readFileSync(pagePath, 'utf8') : '';
	const page = await formatted(composed.page);
	const kept = page.replace(DATE_MARK, dateOf(current) ?? today);
	const counts = `${read.routes.length} routes in ${composed.groups} groups`;
	if (kept === current) {
		log(`${name}: ${check ? 'OK, ' : ''}${PAGE} matches the controllers (${counts})`);
		return 0;
	}
	if (check) {
		error(`${name}: ${PAGE} differs from what the controllers say:`);
		for (const line of differences(current, kept)) error(`  ${line}`);
		error(`${name}: run \`pnpm docs:routes\` to rewrite the page from the code.`);
		return 1;
	}
	mkdirSync(dirname(pagePath), { recursive: true });
	writeFileSync(pagePath, page.replace(DATE_MARK, today));
	log(`${name}: wrote ${PAGE} (${counts})`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exitCode = await main(process.argv.slice(2));
