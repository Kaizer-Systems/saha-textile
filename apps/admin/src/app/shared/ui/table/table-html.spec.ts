import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * A column of the shared list shows its words as they were typed, unless it says `html` (ITableColumn). A page that
 * builds a cell as markup, or escapes its words, and leaves the mark out would show its tags, or "&amp;", to the person.
 * This reads every page's columns and what fills them, and finds each one without its mark.
 */

const APP = resolve(__dirname, '../../..');
/** The lists whose rows another file builds. */
const ROWS_IN: Readonly<Record<string, string>> = { 'features/order/order.ts': 'core/orders/order-format.ts' };
/** What makes a cell markup: the builders that escape, or a tag written out. */
const MARKUP = /\b(?:escapeHtml|pill|nameLines|itemCell)\b|<\/?[a-z][a-z0-9]*[\s>/]/;
const DRAWN = /'(?:no|image|switch|price|date|rating)'/;

const sources = (folder: string): string[] =>
	readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) return sources(path);
		return entry.name.endsWith('.ts') && !/\.(?:spec|testing)\.ts$/.test(entry.name) ? [path] : [];
	});

interface Read {
	columns: { field: string; html: boolean }[];
	/** What fills each field of a row. */
	fills: Map<string, string[]>;
	/** Each function and value of the file, with its own text. */
	made: Map<string, string[]>;
}

function read(text: string): Read {
	const file = ts.createSourceFile('page.ts', text, ts.ScriptTarget.Latest, true);
	const found: Read = { columns: [], fills: new Map(), made: new Map() };
	const add = (to: Map<string, string[]>, name: string, words: string) =>
		to.set(name, [...(to.get(name) ?? []), words]);
	const bare = (node: ts.Node) => node.getText(file).replace(/^['"]|['"]$/g, '');
	const visit = (node: ts.Node): void => {
		if (ts.isObjectLiteralExpression(node)) {
			const has = new Map(
				node.properties.filter(ts.isPropertyAssignment).map((item) => [bare(item.name), item.initializer]),
			);
			const field = has.get('dataField');
			if (field && has.has('holds') && !has.has('action') && !DRAWN.test(has.get('type')?.getText(file) ?? ''))
				found.columns.push({ field: bare(field), html: has.has('html') });
		}
		if (ts.isPropertyAssignment(node)) add(found.fills, bare(node.name), node.initializer.getText(file));
		if (ts.isShorthandPropertyAssignment(node)) add(found.fills, bare(node.name), bare(node.name));
		if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left))
			add(found.fills, bare(node.left.name), node.right.getText(file));
		if (
			(ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
			node.name
		)
			add(found.made, bare(node.name), node.getText(file));
		ts.forEachChild(node, visit);
	};
	visit(file);
	return found;
}

/** The fields a page fills with markup, itself or through a function or a value of its own. */
function markup({ fills, made }: Read): Set<string> {
	const builds = (text: string, seen: readonly string[]): boolean =>
		MARKUP.test(text) ||
		[...made].some(
			([name, bodies]) =>
				!seen.includes(name) &&
				new RegExp(`(?<![\\w'.-])(?:this\\.)?${name}\\b(?!['\\w:-])`).test(text) &&
				bodies.some((body) => builds(body, [...seen, name])),
		);
	return new Set([...fills].filter(([, texts]) => texts.some((text) => builds(text, []))).map(([f]) => f));
}

const unmarked = (page: Read, rows: Read): string[] => {
	const built = markup(rows);
	return page.columns.filter(({ field, html }) => !html && built.has(field)).map(({ field }) => field);
};

describe('a column of markup says so', () => {
	const pages = sources(APP)
		.map((path) => ({ file: relative(APP, path), page: read(readFileSync(path, 'utf8')) }))
		.filter(({ page }) => page.columns.length > 0);

	it('finds a cell built as markup, straight or through a function of the page', () => {
		const page = read(`
			const chip = (words: string) => \`<span class="badge">\${words}</span>\`;
			const config = { columns: [
				{ dataField: 'typed', holds: 'text' }, { dataField: 'escaped', holds: 'text' },
				{ dataField: 'chip', holds: 'pill' }, { dataField: 'marked', holds: 'pill', html: true },
				{ dataField: 'day', holds: 'date', type: 'date' }, { dataField: 'link', holds: 'count', action: 'open' },
			] };
			const built = { typed: given.name, escaped: escapeHtml(given.name), chip: chip(given.kind), marked: pill('a', 'b'),
				day: pill('a', 'b'), link: pill('a', 'b') };
		`);
		expect(unmarked(page, page)).toEqual(['escaped', 'chip']);
	});

	it('leaves no column of markup without its mark, on any page', () => {
		expect(pages.length).toBeGreaterThan(40);
		expect(
			pages.flatMap(({ file, page }) => {
				const other = ROWS_IN[file];
				const rows = other ? read(readFileSync(join(APP, other), 'utf8')) : page;
				return unmarked(page, rows).map((field) => `${file}: ${field}`);
			}),
		).toEqual([]);
	});
});
