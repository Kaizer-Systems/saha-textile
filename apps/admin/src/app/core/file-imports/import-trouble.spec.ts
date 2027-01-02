import { describe, expect, it } from 'vitest';

import { IMPORT_PERMISSIONS, importKind } from './import-kinds';
import { importTells } from './import-tells';
import { importRefusal, importTrouble, isForDeveloper } from './import-trouble';
import { madeHead, madeImport, madeRow, shippedBarWords } from './made-import.testing';

import type { FileImportView } from '@saha-textile/contracts';
import type { HeadRefusal, RawRow } from '@saha-textile/core-domain';

const english = shippedBarWords();
const bengali = shippedBarWords('bn');
const stopped = (code: string, number: number | null = null) =>
	madeImport({ state: 'stopped', trouble: { code, number, details: {} } });
/** What the head of a file is refused for: one that is added in core doesn't compile until it stands here. */
const HEADS: Readonly<Record<HeadRefusal, true>> = {
	file_empty: true,
	file_is_excel: true,
	file_is_old_excel: true,
	file_is_pdf: true,
	file_not_text: true,
	file_without_heading: true,
	file_rows_too_wide: true,
};
/** What the common part marks in a row of any file, in the same way; `last_row_open` and `letters_damaged` are its own. */
const MARKS: Readonly<Record<NonNullable<RawRow['fault'] | RawRow['doubt']>, true>> = {
	quote_open: true,
	too_long: true,
	cells_differ: true,
	perhaps_several: true,
	stray_quote: true,
	cells_fewer: true,
};
/** Every reason an import stops for: the head of the file, its rows, and the second reading. */
const STOPS = [
	...Object.keys(HEADS),
	'file_changed',
	'rows_missing',
	'row_fails',
	'file_breaks_off',
	'file_without_rows',
	'check_differs',
];

describe('why an import stands still', () => {
	it('has words of its own in both languages for every reason it stops for', () => {
		for (const words of [english, bengali]) {
			const said = STOPS.map((code) => importTrouble(stopped(code, 1_204), words));
			expect(new Set([...said, words.say('import_stopped_failed', {})]).size).toBe(STOPS.length + 1);
			for (const sentence of said) expect(sentence).not.toMatch(/import_|{{/);
		}
		for (const code of ['row_fails', 'file_breaks_off', 'check_differs'])
			expect(importTrouble(stopped(code, 1_204), english), code).toContain('1,204');
		// A difference between the totals has no row.
		expect(importTrouble(stopped('check_differs'), english)).toBe(
			'Checking found a difference between the totals. Nothing has come into the books.',
		);
	});

	it('has words of its own in both languages for everything that can be odd in a row of any file', () => {
		const marks = [...Object.keys(MARKS), 'last_row_open', 'letters_damaged'];
		for (const { say } of [english, bengali]) {
			const said = marks.map((code) => say(`import_mark_${code}`, {}));
			expect(new Set(said).size).toBe(marks.length);
			for (const sentence of said) expect(sentence).not.toMatch(/import_|{{/);
		}
	});

	it('says that it stopped for a reason it doesn’t know, never the code', () => {
		const general = 'The import has stopped. Nothing of it has come in.';
		expect(importTrouble(stopped('something_new', 3), english)).toBe(general);
		expect(importTrouble(madeImport({ state: 'stopped' }), english)).toBe(general);
	});

	it('tells what only the developer can find from what a corrected file puts right', () => {
		expect(STOPS.filter((code) => isForDeveloper(stopped(code)))).toEqual([
			'file_changed',
			'rows_missing',
			'row_fails',
			'check_differs',
		]);
		expect(isForDeveloper(madeImport())).toBe(false);
	});

	it('says why the last step was refused, in the words of its kind', () => {
		for (const words of [english, bengali]) {
			const said = [
				'bill_parcels_changed',
				'bill_parcels_bill_not_posted',
				'bill_parcels_not_delivery_partner',
			].map((code) => importRefusal(stopped(code), words));
			expect(new Set(said).size).toBe(3);
			for (const sentence of said) expect(sentence).not.toMatch(/bp_|{{/);
		}
		expect(importRefusal(stopped('something_new'), english)).toBe("That didn't go through. Try again.");
	});
});

describe('what an import says of itself', () => {
	const cases: [string, Partial<FileImportView>, string][] = [
		['its columns', { state: 'columns', head: madeHead }, 'Say which column of the file holds what.'],
		['one row', { state: 'placing', open: 1 }, 'The file is read. 1 row waits for your answer.'],
		['rows', { state: 'placing', open: 1_203 }, 'The file is read. 1,203 rows wait for your answer.'],
		['a look', { state: 'placing' }, 'The file is read. Look at it, then bring it in.'],
		[
			'something to be put right',
			{ state: 'needs_you', trouble: { code: 'bill_parcels_bill_not_posted', number: null, details: {} } },
			'Every row is in, but the last step was refused. Only a posted bill can be matched to parcels.',
		],
		['nothing: it stopped', { state: 'stopped' }, 'The import has stopped. Nothing of it has come in.'],
		['nothing: one row is in', { state: 'brought_in', rows: 1 }, '1 row has come in'],
		['nothing: its rows are in', { state: 'brought_in', rows: 124_031 }, '1,24,031 rows have come in'],
		['nothing: no row was counted', { state: 'brought_in' }, '0 rows have come in'],
		[
			'room on the disk',
			{
				state: 'bringing',
				waiting: { for: 'room', since: '', missingBytes: 6_000, again: '', times: 1 },
			},
			"The import waits for room on the database's disk. About 6000 bytes are missing.",
		],
		[
			'room nobody measured',
			{ state: 'bringing', waiting: { for: 'room', since: '', missingBytes: null, again: '', times: 1 } },
			"The import waits for room on the database's disk. About 0 bytes are missing.",
		],
		[
			'the rest of its file',
			{ state: 'given_up' },
			'Nothing more of the file arrived for a day, so the import was given up. Bring the file again.',
		],
	];
	it.each(cases)('waits for %s', (_, over, sentence) => {
		expect(importTells(madeImport(over), english)).toBe(sentence);
		const same = importTells(madeImport(over), bengali);
		expect(same).toMatch(/[\u0980-\u09ff]/);
		expect(same).not.toMatch(/import_|{{|undefined/);
	});
});

describe('the kinds of file', () => {
	it('knows a courier’s list: its page, its card, who may bring one in, and what its rows are', () => {
		const kind = importKind(madeImport());
		expect(kind.page('eb_1')).toEqual(['/expense-bills', 'eb_1']);
		expect(kind.shows('eb_1')).toEqual(['expense-bills', 'eb_1', 'parcels']);
		expect(IMPORT_PERMISSIONS).toEqual(['expense_bill.create']);
		expect([kind.known(madeRow()), kind.known(madeRow({ values: {} }))]).toEqual(['T1', '']);
	});

	it('takes the amount somebody typed before the one the file says, in rupees', () => {
		const { amount } = importKind(madeImport());
		const typed = (amountINR: number) => ({ says: { amountINR }, by: 'adm_1', at: '2027-01-02T04:00:00.000Z' });
		expect(amount(madeRow())).toBe(168);
		expect(amount(madeRow({ answer: typed(-96.5) }))).toBe(-96.5);
		expect(amount(madeRow({ values: { paise: -1 } }))).toBe(-0.01);
		expect(amount(madeRow({ values: { paise: null } }))).toBeNull();
		expect(amount(madeRow({ values: {}, answer: typed(0) }))).toBe(0);
	});
});
