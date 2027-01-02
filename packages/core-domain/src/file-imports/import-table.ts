import type { FileImport, FileImportState } from '@saha-textile/contracts';

/** What can happen to an import. */
export type FileImportEvent =
	| 'file_finished'
	| 'same_file'
	| 'columns_picked'
	| 'batch_done'
	| 'ended_right'
	| 'ended_wrong'
	| 'row_answered'
	| 'bring_in'
	| 'choose_again'
	| 'give_up'
	| 'undo'
	| 'nothing_arrived'
	| 'another_file';

/**
 * What follows from it:
 * - a state: the import goes there;
 * - `stays`: the work goes on in the same state;
 * - `same`: nothing changes, and the answer says how the import stands (a second press);
 * - `no`: refused in words;
 * - `late`: a worker that was overtaken; it writes nothing and stops;
 * - `new`: another import begins, by the kind's own rules;
 * - `row`: that row alone, for a row that waited when the others came in.
 */
export type FileImportAnswer = FileImportState | 'stays' | 'same' | 'no' | 'late' | 'new' | 'row';

const ENDED = {
	file_finished: 'same',
	same_file: 'no',
	columns_picked: 'no',
	batch_done: 'late',
	ended_right: 'late',
	ended_wrong: 'late',
	row_answered: 'no',
	bring_in: 'no',
	choose_again: 'no',
	give_up: 'same',
	undo: 'no',
	nothing_arrived: 'late',
	another_file: 'new',
} as const satisfies Record<FileImportEvent, FileImportAnswer>;

/** A worker reads it, looks its rows up, writes them or checks them; giving up is possible all the while. */
const AT_WORK = {
	...ENDED,
	same_file: 'same',
	batch_done: 'stays',
	ended_wrong: 'stopped',
	give_up: 'removing',
	another_file: 'no',
} as const satisfies Record<FileImportEvent, FileImportAnswer>;

/** It waits for a person. */
const ASKING = { ...AT_WORK, batch_done: 'late', ended_wrong: 'late' } as const satisfies Record<
	FileImportEvent,
	FileImportAnswer
>;

/**
 * Every state and every event of an import. It is the only place that says what may follow; the services ask it and
 * the test compares it with a copy written by hand.
 *
 * Notes: a kind without headings to pick goes from `arriving` straight to `reading`. In `columns` the worker reads the
 * start of the file (`ended_right`), and then a person picks. `bring_in` is also "Try again" after a refused last step.
 */
export const IMPORT_TABLE: Readonly<Record<FileImportState, Readonly<Record<FileImportEvent, FileImportAnswer>>>> = {
	arriving: {
		...ASKING,
		file_finished: 'columns',
		same_file: 'stays',
		nothing_arrived: 'removing',
	},
	columns: { ...ASKING, columns_picked: 'reading', ended_right: 'stays', ended_wrong: 'stopped' },
	reading: { ...AT_WORK, ended_right: 'matching' },
	matching: { ...AT_WORK, ended_right: 'placing', choose_again: 'same' },
	placing: { ...ASKING, row_answered: 'stays', bring_in: 'bringing', choose_again: 'same' },
	bringing: { ...AT_WORK, ended_right: 'checking', bring_in: 'same' },
	checking: { ...AT_WORK, ended_right: 'last_step', bring_in: 'same' },
	last_step: { ...ASKING, ended_right: 'brought_in', ended_wrong: 'needs_you', bring_in: 'same' },
	needs_you: { ...ASKING, bring_in: 'last_step', choose_again: 'matching' },
	brought_in: { ...ENDED, row_answered: 'row', bring_in: 'same', give_up: 'no', undo: 'undone' },
	stopped: { ...ASKING, another_file: 'removing' },
	removing: { ...ENDED, batch_done: 'stays', ended_right: 'given_up', ended_wrong: 'stays' },
	given_up: ENDED,
	undone: { ...ENDED, same_file: 'new', give_up: 'no', undo: 'same' },
};

/** What follows from an event in a state; a kind without headings to pick is read as soon as its file is there. */
export function afterEvent(state: FileImportState, event: FileImportEvent, asksForColumns = true): FileImportAnswer {
	const answer = IMPORT_TABLE[state][event];
	return state === 'arriving' && event === 'file_finished' && !asksForColumns ? 'reading' : answer;
}

/** The states in which the worker has something to do, and those of an import that is over. */
export const WORKER_STATES = [
	'columns',
	'reading',
	'matching',
	'bringing',
	'checking',
	'removing',
] as const satisfies readonly FileImportState[];
export const TO_TIDY = ['brought_in', 'given_up', 'undone'] as const satisfies readonly FileImportState[];

/**
 * Whether the worker has something to do for it: in `columns` only until the start of the file is read; and once it is
 * over, until its file and its waiting rows are gone.
 */
export const hasWork = ({ state, head, tidied }: Pick<FileImport, 'state' | 'head' | 'tidied'>): boolean =>
	state === 'columns'
		? !head
		: (WORKER_STATES as readonly FileImportState[]).includes(state) ||
			(!tidied && (TO_TIDY as readonly FileImportState[]).includes(state));

/**
 * One import is under way for one kind and place, until all of it counts or it is given up. While one that was given up is
 * still being taken away, the next may begin: what each wrote carries its own import.
 */
const OVER = ['brought_in', 'removing', 'given_up', 'undone'] as const satisfies readonly FileImportState[];
export const isUnderWay = (state: FileImportState): boolean => !(OVER as readonly FileImportState[]).includes(state);
