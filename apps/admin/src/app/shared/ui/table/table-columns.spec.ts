import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Every table's columns are as wide as what they hold (owner, 23 Dec 2026): each heading of a list's table names its
 * column's kind with one `holds-*` class, and the kind sets the least and the most width in _table.scss. A heading
 * without a kind would leave its column to chance. The browser check of the widths is e2e/table-columns.admin.spec.ts.
 */

const APP = resolve(__dirname, '../../..');
const STYLES = resolve(APP, '../../public/assets/scss/components/_table.scss');
/** The report builder's preview: whoever builds the report picks its columns, and every cell of it stays on one line. */
const PICKED_COLUMNS = ['features/accounts/reports/report-builder-page.html'];

const templates = (folder: string): string[] =>
	readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) return templates(path);
		return /(?<!\.spec)\.(html|ts)$/.test(entry.name) ? [path] : [];
	});
const openingTags = (html: string, tag: string): string[] =>
	html.match(new RegExp(`<${tag}\\b(?:"[^"]*"|'[^']*'|[^>"'])*>`, 'g')) ?? [];

/** Every list table of the admin's templates, with its headings; a calendar's days (`cal-month`) keep widths of their own. */
const tables = templates(APP)
	.map((path) => ({ file: relative(APP, path), html: readFileSync(path, 'utf8') }))
	.filter(({ file }) => !PICKED_COLUMNS.includes(file))
	.flatMap(({ file, html }) =>
		(html.match(/<table\b[\s\S]*?<\/table>/g) ?? []).map((table) => ({
			file,
			opening: openingTags(table, 'table')[0] ?? '',
			headings: openingTags(table.match(/<thead\b[\s\S]*?<\/thead>/)?.[0] ?? '', 'th'),
		})),
	)
	.filter(({ opening }) => opening.includes('theme-table') && !opening.includes('cal-month'));

const kinds = [...readFileSync(STYLES, 'utf8').matchAll(/^\t([a-z]+): \d+px,$/gm)].map(([, kind]) => kind);

describe('every list table names what each column holds', () => {
	it('reads the tables and the kinds', () => {
		expect(tables.length).toBeGreaterThan(150);
		expect(kinds).toEqual(expect.arrayContaining(['pick', 'picture', 'name', 'money', 'number', 'date', 'pill']));
	});

	it('gives every heading a kind the stylesheet knows', () => {
		const bare = tables.flatMap(({ file, headings }) =>
			headings
				.filter((heading) => {
					const kind = /\bholds-([a-z]+)/.exec(heading)?.[1];
					// Two tables write their kind from their own columns, whose type is the kinds (TableColumnKind): the shared
					// list and a tax rule set's table.
					const typed = /'holds-' \+ (columnHead\.holds|columnHolds\[column\])/.test(heading);
					return !typed && !(kind && kinds.includes(kind));
				})
				.map((heading) => `${file}: ${heading.replace(/\s+/g, ' ')}`),
		);
		expect(bare).toEqual([]);
	});

	it('looks for a heading from the `thead`, never from the whole table, which made a long table take seconds', () => {
		const rules = readFileSync(STYLES, 'utf8').replace(/^\s*\/\/.*$/gm, '');
		expect(rules).toMatch(/> thead:has\(\s*> tr/);
		expect(rules).not.toMatch(/:has\(\s*> thead\s*>/);
	});

	it('never asks a whole table what one of its rows holds: every compact table would be styled again at each row', () => {
		const rules = readFileSync(STYLES, 'utf8').replace(/^\s*\/\/.*$/gm, '');
		expect(rules).not.toMatch(/\.theme-table[\w.-]*:has\(/);
	});

	it('gives a cell one rule for its most width, whatever its column holds', () => {
		const rules = readFileSync(STYLES, 'utf8').replace(/^\s*\/\/.*$/gm, '');
		expect(rules.match(/max-width: var\(--column-#\{\$place\}-most\);/g)).toHaveLength(1);
		expect(rules).toMatch(/holds-#\{\$kind\}\) ~ tbody \{\s*--column-#\{\$place\}-most: #\{\$most\};/);
		// A table inside a cell starts without the widths of the table around it.
		expect(rules).toMatch(/> tbody \{\s*--column-#\{\$place\}-most: none;/);
	});

	it("closes up only the parcels' table on the order page, the one compact table there with a column of numbers", () => {
		const rule = 'app-details .theme-table.table-sm > thead:has(> tr > th.holds-number)';
		expect(readFileSync(STYLES, 'utf8').split(rule)).toHaveLength(3);
		const numbered = tables.filter(
			({ file, opening, headings }) =>
				file.startsWith('features/order/details/') &&
				opening.includes('table-sm') &&
				headings.some((heading) => heading.includes('holds-number')),
		);
		expect(numbered.map(({ file, headings }) => [file, headings.length])).toEqual([
			// "From" among them, which shows once the parcels left from more than one place.
			['features/order/details/details.html', 8],
		]);
	});
});
