import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';
import { IMPORT_FILE_MAX_BYTES } from './values';

/** Bringing books in from another program (accounts brief I1, W1–W3) and taking them out (W4). */

export const ImportSource = z.enum(['tally_xml', 'template_csv', 'zoho_csv', 'busy_csv']);
export type ImportSource = z.infer<typeof ImportSource>;

export const ImportStart = z.enum(['year_start', 'date']);
export type ImportStart = z.infer<typeof ImportStart>;

/**
 * The one ceiling of a books import: a file of up to 5 MB. Everything else follows from it, so the screen, the
 * contract, the API's route and the proxy in front of it agree:
 * - the screen refuses a larger file before reading it (`IMPORT_FILE_MAX_BYTES`, and says the figure);
 * - the text of such a file is never longer than its bytes, so the contract takes as many characters;
 * - sent as JSON, a quote or a line break is written as two bytes, so the text can double: the two import routes
 *   take a request of 12 MB (`IMPORT_BODY_MAX_BYTES`), which holds a doubled file and the person's choices. The
 *   API sets it on those routes alone, and the edge's own location for them allows the same
 *   (`client_max_body_size 12m` in `docker/production/nginx/edge.conf.template` and `docker/stack/nginx/edge.conf`;
 *   `scripts/deploy/edge-config.test.mjs` keeps the three in step). Every other route keeps the ordinary limits.
 */
export const IMPORT_TEXT_MAX_CHARS = IMPORT_FILE_MAX_BYTES;
export const IMPORT_BODY_MAX_BYTES = 12 * 1024 * 1024;

/**
 * The most rows one import takes. It is brought in in one transaction, whole or not at all, and MongoDB keeps everything a
 * transaction writes in its cache until it is saved: for a new ledger that is the ledger, its line in the journal and its
 * line in the edit log. The database of a 4 GB server has a cache of 0.5 GB. Measured there: 10,000 new ledgers with long
 * names go in, 15,000 are refused.
 */
export const IMPORT_ROWS_MAX = 10_000;

/** W1: the file read, and the day the books start (balances are as at the day before). */
export const ImportInput = z.object({
	source: ImportSource,
	start: ImportStart.default('year_start'),
	startOn: IsoDate,
	fileName: z.string().trim().max(200).default(''),
	text: z.string().min(1).max(IMPORT_TEXT_MAX_CHARS),
});
export type ImportInput = z.infer<typeof ImportInput>;
export type ImportInputValue = z.input<typeof ImportInput>;

export const ImportMatchHow = z.enum(['by_name', 'by_tax_head', 'party', 'new', 'choose']);
export type ImportMatchHow = z.infer<typeof ImportMatchHow>;

export const ImportRow = z.object({
	name: z.string(),
	group: z.string(),
	primary: z.string().nullable(),
	openingPaise: z.number().int(),
	how: ImportMatchHow,
	ledgerId: Id.nullable(),
	groupKey: z.string().nullable(),
});
export type ImportRow = z.infer<typeof ImportRow>;

/** W2–W3: every ledger read with where it goes, and the checks before bringing in. */
export const ImportPreview = z.object({
	rows: z.array(ImportRow),
	matched: z.number().int(),
	toCheck: z.number().int(),
	debitPaise: z.number().int(),
	creditPaise: z.number().int(),
	balanced: z.boolean(),
	toChoose: z.number().int(),
});
export type ImportPreview = z.infer<typeof ImportPreview>;

/** W3 Bring in: the file again, the location the balances sit at, and the person's choices for some ledgers. */
export const ImportBringIn = ImportInput.extend({
	locationId: Id,
	choices: z
		.array(
			z.object({
				name: z.string(),
				ledgerId: Id.nullable().default(null),
				groupKey: z.string().nullable().default(null),
			}),
		)
		.max(IMPORT_ROWS_MAX)
		.default([]),
});
export type ImportBringIn = z.infer<typeof ImportBringIn>;
export type ImportBringInValue = z.input<typeof ImportBringIn>;

export const BooksImport = z.object({
	id: Id,
	source: ImportSource,
	fileName: z.string(),
	startOn: IsoDate,
	locationId: Id,
	voucherId: Id,
	ledgersMade: z.array(Id),
	debitPaise: z.number().int(),
	createdBy: Id.nullable(),
	createdAt: IsoDateTime,
	undoneAt: IsoDateTime.nullable().default(null),
	undoneBy: Id.nullable().default(null),
	/**
	 * What was brought in, as one short name: the day the books start, the location and every ledger's opening balance
	 * (core `importBalancesText`, hashed by the API). Written once with the import and never changed: the same
	 * balances stand once, so a second click or the same file again brings in nothing more. Absent on an import saved
	 * before the name was kept.
	 */
	balancesKey: z.string().max(80).optional(),
});
export type BooksImport = z.infer<typeof BooksImport>;

/** W4: what to export. */
export const BooksExportFormat = z.enum(['tally_xml', 'trial_balance_csv', 'ledger_lines_csv', 'edit_log_csv']);
export type BooksExportFormat = z.infer<typeof BooksExportFormat>;

export const BooksExportQuery = z.object({
	format: BooksExportFormat,
	from: IsoDate,
	to: IsoDate,
	locationId: Id.optional(),
});
export type BooksExportQuery = z.infer<typeof BooksExportQuery>;

export const BooksExportFile = z.object({ fileName: z.string(), text: z.string() });
export type BooksExportFile = z.infer<typeof BooksExportFile>;

/**
 * V-18: a trial balance as at a day (accounts brief U4): the year's income and expense, earlier years' profit in the
 * profit and loss account, and on a year's last day the books before its closing (the profit not yet moved).
 */
export const TrialBalanceQuery = z.object({ on: IsoDate, locationId: Id.optional() });
export type TrialBalanceQuery = z.infer<typeof TrialBalanceQuery>;

/** Each ledger's figure (debit positive), and whether the day is a year's last with its profit moved and left out. */
export const TrialBalanceView = z.object({
	on: IsoDate,
	balances: z.record(z.string(), z.number().int()),
	beforeClosing: z.boolean(),
});
export type TrialBalanceView = z.infer<typeof TrialBalanceView>;
