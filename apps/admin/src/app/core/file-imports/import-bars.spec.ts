import { describe, expect, it } from 'vitest';

import { type BarWords, goesOn, importBars, waitsForPerson } from './import-bars';
import { at, madeHead, madeImport, shippedBarWords } from './made-import.testing';

import type { FileImportState, FileImportView } from '@saha-textile/contracts';

/** A row of bars as the table below writes it: "50 of 200 rows 25", with a tick where the bar is full. */
const shown = (file: FileImportView, sent: number | null, words: BarWords) =>
	importBars(file, sent, words).map(({ word, says, share, full }) =>
		[word.replace('import_bar_', ''), says, String(share), ...(full ? ['full'] : [])].join('|'),
	);

/** The bars of a file that is brought in, each worked out by hand from a file of 1,000 bytes and 200 rows. */
describe('the bars of a file that is brought in', () => {
	const words = shippedBarWords();
	const arrived = 'sending|1000 bytes|100|full';
	const read = 'reading|200 rows read|100|full';
	const brought = 'bringing|200 of 200 rows|100|full';
	const checked = 'checking|200 of 200 rows|100|full';
	const whole = { rows: 200, broughtInBy: 'adm_1' };
	const trouble = { code: 'row_fails', number: 9, details: {} };
	const cases: [string, Partial<FileImportView>, number | null, string[]][] = [
		['sent by another browser', {}, null, ['sending||0', 'reading||0']],
		['a quarter sent', {}, 250, ['sending|250 bytes of 1000 bytes|25', 'reading||0']],
		['its head being read', { state: 'columns' }, null, [arrived, 'reading||0']],
		['its first row read', { state: 'reading', at: at(2, 100) }, null, [arrived, 'reading|1 row read|10']],
		['50 rows read', { state: 'reading', at: at(51, 400) }, null, [arrived, 'reading|50 rows read|40']],
		[
			'50 rows looked up',
			{ state: 'matching', rows: 200, at: at(51) },
			null,
			[arrived, 'reading|50 of 200 rows|25'],
		],
		['waiting for "Bring in"', { state: 'placing', rows: 200 }, null, [arrived, read]],
		['one row only', { state: 'placing', rows: 1 }, null, [arrived, 'reading|1 row read|100|full']],
		[
			'half of it written',
			{ state: 'bringing', ...whole, at: at(101) },
			null,
			[arrived, read, 'bringing|100 of 200 rows|50', 'checking||0'],
		],
		[
			'none checked yet',
			{ state: 'checking', ...whole, at: at(1) },
			null,
			[arrived, read, brought, 'checking|0 of 200 rows|0'],
		],
		[
			'at its last step',
			{ state: 'last_step', ...whole, at: at(1) },
			null,
			[arrived, read, brought, 'checking|200 of 200 rows|100'],
		],
		['refused at its last step', { state: 'needs_you', ...whole }, null, [arrived, read, brought, checked]],
		['in', { state: 'brought_in', ...whole }, null, [arrived, read, brought, checked]],
		['undone', { state: 'undone', ...whole }, null, [arrived, read, brought, checked]],
		['being given up', { state: 'removing', ...whole }, null, ['sending||0', 'reading||0']],
		['given up', { state: 'given_up' }, null, ['sending||0', 'reading||0']],
		[
			'stopped while it was read',
			{ state: 'stopped', at: at(9, 90), trouble },
			null,
			[arrived, 'reading|8 rows read|9'],
		],
		[
			'stopped while it was looked up',
			{ state: 'stopped', rows: 200, at: at(9), trouble },
			null,
			[arrived, 'reading|8 of 200 rows|4'],
		],
		[
			'stopped while it was written',
			{ state: 'stopped', ...whole, at: at(9), trouble },
			null,
			[arrived, read, 'bringing|8 of 200 rows|4', 'checking||0'],
		],
		[
			'stopped while it was checked',
			{ state: 'stopped', ...whole, at: at(9), check: { lines: '8' }, trouble: null },
			null,
			[arrived, read, brought, 'checking|8 of 200 rows|4'],
		],
		[
			'stopped at a difference in the first row',
			{ state: 'stopped', ...whole, at: at(1), trouble: { ...trouble, code: 'check_differs' } },
			null,
			[arrived, read, brought, 'checking|0 of 200 rows|0'],
		],
	];
	it.each(cases)('%s', (_, over, sent, bars) => {
		expect(shown(madeImport(over), sent, words)).toEqual(bars);
	});

	it('says everything in Bengali as well', () => {
		const bengali = shippedBarWords('bn');
		const said = shown(madeImport({ state: 'bringing', ...whole, at: at(101) }), null, bengali).join();
		expect(said).not.toMatch(/import_|rows/);
	});
});

describe('who an import waits for', () => {
	const ONLY_WORKER: readonly FileImportState[] = [
		'reading',
		'matching',
		'bringing',
		'checking',
		'last_step',
		'removing',
	];
	const ONLY_PERSON: readonly FileImportState[] = ['placing', 'needs_you'];
	const NOBODY: readonly FileImportState[] = ['arriving', 'brought_in', 'stopped', 'given_up', 'undone'];
	it('goes on by itself or waits for a person, never both', () => {
		const who = (state: FileImportState, head: FileImportView['head'] = null) => [
			goesOn({ state, head }),
			waitsForPerson({ state, head }),
		];
		for (const state of ONLY_WORKER) expect(who(state), state).toEqual([true, false]);
		for (const state of ONLY_PERSON) expect(who(state), state).toEqual([false, true]);
		for (const state of NOBODY) expect(who(state), state).toEqual([false, false]);
		// Its columns: the worker reads the heading first, then a person says which column holds what.
		expect([who('columns'), who('columns', madeHead)]).toEqual([
			[true, false],
			[false, true],
		]);
	});
});
