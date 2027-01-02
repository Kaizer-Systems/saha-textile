import { formatCount } from '@saha-textile/core-domain/languages';

import { shippedWords } from '@core/accounts/shipped-words.testing';

import type { BarWords } from './import-bars';
import type { FileImportRow, FileImportView } from '@saha-textile/contracts';

/** For specs only: a courier's list of 1,000 bytes and 200 rows that has just begun to arrive. */
export const madeImport = (over: Partial<FileImportView> = {}): FileImportView => ({
	id: 'imp_1',
	kind: 'parcels',
	placeId: 'eb_1',
	state: 'arriving',
	run: 1,
	file: { name: 'nov.csv', bytes: 1_000 },
	head: null,
	columns: null,
	at: { byte: 0, line: 1, number: 1, row: 1 },
	rows: null,
	sums: {},
	answered: {},
	marks: {},
	found: {},
	open: 0,
	listed: 0,
	check: {},
	choices: 0,
	begun: 0,
	singlyTo: 0,
	written: false,
	tidied: false,
	waiting: null,
	trouble: null,
	startedBy: 'adm_1',
	broughtInBy: null,
	startedAt: '2027-01-02T04:00:00.000Z', // law-values:allow an example moment for specs
	movedAt: '2027-01-02T04:00:00.000Z', // law-values:allow an example moment for specs
	endedAt: null,
	...over,
});

/** For specs only: the heading row of that list. */
export const madeHead: NonNullable<FileImportView['head']> = {
	letters: 'utf-8',
	separator: ',',
	heading: ['AWB No', 'Freight'],
	sorts: [['mixed'], ['amount']],
	filled: [0, 1],
	byte: 15,
	line: 2,
	number: 2,
};

/** For specs only: how far a list is once its rows before `row` are done. */
export const at = (row: number, byte = 0): FileImportView['at'] => ({ byte, line: row + 1, number: row + 1, row });

/** For specs only: a row of that list. */
export const madeRow = (over: Partial<FileImportRow> = {}): FileImportRow => ({
	row: 1,
	line: 2,
	lines: 1,
	number: 2,
	from: 15,
	to: 40,
	key: 'T1',
	values: { tracking: 'T1', paise: 16_800 },
	marks: [],
	sums: {},
	match: null,
	found: [],
	needs: false,
	answer: null,
	...over,
});

/** For specs only: the sentences the admin ships about imports, filled in as `ImportRuns.words` does. */
export function shippedBarWords(lang: 'en' | 'bn' = 'en'): BarWords {
	const shipped = shippedWords(lang, /^(import_|bp_|file_import_|fm_)/);
	return {
		say: (key, figures) => (shipped[key] ?? key).replace(/{{(\w+)}}/g, (_, name: string) => String(figures[name])),
		size: (bytes) => `${bytes} bytes`,
		count: (rows) => formatCount(rows, lang),
	};
}
