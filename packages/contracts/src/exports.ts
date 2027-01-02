import { z } from 'zod';

import { EXPORT_ROWS_MAX } from './export-parts';

/**
 * Export any list or report (brief 25 EX1, EX2; approved 2026-11-25): the screen sends what it shows (every row its
 * filters match, the columns in view), and the API writes it as CSV, Excel or PDF. Money arrives in rupees as numbers,
 * dates as `YYYY-MM-DD`; for a PDF the screen writes them in its reader's language ("1 Apr 2026").
 */
export const ExportFormat = z.enum(['csv', 'xlsx', 'pdf']);
export type ExportFormat = z.infer<typeof ExportFormat>;

export const ExportColumn = z.object({
	key: z.string().min(1).max(60),
	label: z.string().max(120),
	kind: z.enum(['text', 'number', 'money', 'date']).default('text'),
});
export type ExportColumn = z.infer<typeof ExportColumn>;

const Cell = z.union([z.string().max(2000), z.number(), z.null()]);

/**
 * How large one file of an export may be. A longer list comes in several, cut by `exportParts` (in `export-parts.ts`, with the
 * figures); the screen sends one file's rows at a time, as JSON:
 * - CSV and Excel take 20,000 rows (`EXPORT_ROWS_MAX`);
 * - 20,000 rows of the widest lists (the day book and the stock list, twelve columns with long names, in Bengali) come to
 *   about 8 MB, so the export route takes a request of 12 MB (`EXPORT_BODY_MAX_BYTES`). The API sets it on that route
 *   alone, and the edge's own location for it allows the same (`client_max_body_size 12m` in
 *   `docker/production/nginx/edge.conf.template` and `docker/stack/nginx/edge.conf`;
 *   `scripts/deploy/edge-config.test.mjs` keeps the three in step);
 * - a PDF takes 20,000 cells (`EXPORT_PDF_CELLS_MAX`: 1,666 rows of twelve columns, 5,000 of four). A browser in the worker
 *   draws it in parts that are joined into one file, so its length is a matter of time: this much is ready while the person
 *   waits, and the edge gives an answer up after 60 seconds;
 * - its rows come to at most 768 KB (`EXPORT_PDF_ROWS_MAX_BYTES`), which with all else in the request stays within the 1 MB of
 *   an ordinary one. Only a larger one waits for the turn of large requests, and keeps it until its file is made: a PDF
 *   under way keeps nobody else's export or import waiting. The API refuses more by the same rule.
 */
export const ExportRequest = z.object({
	format: ExportFormat,
	title: z.string().trim().min(1).max(120),
	/** The file's name without its extension. */
	fileName: z.string().regex(/^[a-z0-9-]{1,80}$/),
	/** The filters the screen had, written above the table ("Period: 1 April 2026 to 31 March 2027" on a PDF). */
	filters: z
		.array(z.object({ label: z.string().max(80), value: z.string().max(200) }))
		.max(20)
		.default([]),
	columns: z.array(ExportColumn).min(1).max(40),
	rows: z.array(z.record(z.string(), Cell)).max(EXPORT_ROWS_MAX, { message: 'export_too_large' }),
	/** A totals row, by column key, written last in bold. */
	totals: z.record(z.string(), Cell).nullable().default(null),
	/** A row before the first, by column key: the balance a statement's part begins with. */
	opening: z.record(z.string(), Cell).nullable().default(null),
	/**
	 * This file is one of the several a long list comes in: its place among them, and the line that says so and names what
	 * it holds ("Part 1 of 3. Holds 1 April to 14 September 2026. Asked: 1 April 2026 to 31 March 2027.").
	 */
	part: z
		.object({
			number: z.number().int().min(1),
			of: z.number().int().min(2),
			line: z.string().trim().min(1).max(300),
		})
		.refine((part) => part.number <= part.of, { path: ['number'] })
		.nullable()
		.default(null),
	/** Accounts exports are written to the edit log (who, what, which filters). */
	area: z.enum(['accounts', 'other']).default('other'),
});
export type ExportRequest = z.infer<typeof ExportRequest>;
export type ExportRequestInput = z.input<typeof ExportRequest>;
