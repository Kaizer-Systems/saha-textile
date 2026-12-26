import { z } from 'zod';

import { EXPORT_ROWS_MAX } from './values';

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
 * How large an export may be. One file takes 20,000 rows (`EXPORT_ROWS_MAX`; the Export menu refuses a longer list before
 * sending it), and the screen sends those rows as JSON:
 * - 20,000 rows of the widest lists (the day book and the stock list, twelve columns with long names, in Bengali) come to
 *   about 8 MB, so the export route takes a request of 12 MB (`EXPORT_BODY_MAX_BYTES`). The API sets it on that route
 *   alone, and the edge's own location for it allows the same (`client_max_body_size 12m` in
 *   `docker/production/nginx/edge.conf.template` and `docker/stack/nginx/edge.conf`;
 *   `scripts/deploy/edge-config.test.mjs` keeps the three in step);
 * - a PDF is drawn by a browser in the worker that lays out every row at once, and that takes memory by the cell and by
 *   the length of its text. It takes 4,000 cells (`EXPORT_PDF_CELLS_MAX`: 333 rows of twelve columns, 1,000 of four) and
 *   512 KB of rows (`EXPORT_PDF_ROWS_MAX_BYTES`), which a worker of 1 GB prints; less memory has not been shown to be
 *   enough. CSV and Excel take them all, and the refusal says so.
 */
export const EXPORT_BODY_MAX_BYTES = 12 * 1024 * 1024;
export const EXPORT_PDF_CELLS_MAX = 4_000;
export const EXPORT_PDF_ROWS_MAX_BYTES = 512 * 1024;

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
	/** Accounts exports are written to the edit log (who, what, which filters). */
	area: z.enum(['accounts', 'other']).default('other'),
});
export type ExportRequest = z.infer<typeof ExportRequest>;
export type ExportRequestInput = z.input<typeof ExportRequest>;
