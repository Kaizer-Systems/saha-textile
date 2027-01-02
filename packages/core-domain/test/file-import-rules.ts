import type { FileImport, FileImportRow } from '@saha-textile/contracts';

import { afterEvent, inOneOrder, type FileImportEvent } from '../src/index';
import type { MadeFile } from './file-import-made-files';
import type { MadeStorage, WrittenThing } from './file-import-store';

/** What the rules are told from: everything that stands at one moment. */
export interface Standing {
	readonly truth: ReadonlyMap<string, MadeFile>;
	readonly asksForColumns: boolean;
	rowsOf(id: string): FileImportRow[];
	keptOf(id: string): FileImportRow[];
	writtenOf(id: string): WrittenThing[];
	/** What a reader of the books sees. */
	seen(): WrittenThing[];
}

const WRITES: readonly string[] = ['bringing', 'checking', 'last_step', 'needs_you', 'brought_in', 'undone'];
const EVENTS: readonly FileImportEvent[] = [
	'file_finished',
	'same_file',
	'columns_picked',
	'batch_done',
	'ended_right',
	'ended_wrong',
	'row_answered',
	'bring_in',
	'choose_again',
	'give_up',
	'undo',
	'nothing_arrived',
	'another_file',
];

/**
 * Everything that has to hold at every single moment of an import (INVARIANTS.md), told from what whoever made the file knows
 * of it. `was` is the record before the change, and `keys` what the change wrote.
 */
export function brokenRules(
	database: Standing,
	storage: MadeStorage,
	file: FileImport,
	was: FileImport | null,
	keys: readonly string[],
): string[] {
	const made = database.truth.get(file.id);
	if (!made) return [];
	const broken: string[] = [];
	const rule = (name: string, holds: boolean, what: unknown = '') => {
		if (!holds) broken.push(`${name} at ${file.state} ${file.at.row}: ${String(what)}`);
	};
	const { state, at } = file;
	const rows = database.rowsOf(file.id);
	const written = database.writtenOf(file.id);
	const kept = made.rows.filter((row) => row.cells);
	/** The numbers of the rows a person is shown. */
	const shown = kept.flatMap(({ cells }, place) => {
		const marked = cells?.paise === null || /^(New|Ask)/.test(cells?.name ?? '');
		return marked || (made.open && place === kept.length - 1) ? [place + 1] : [];
	});
	// Once it is over, its waiting rows go at once.
	const dropped = ['brought_in', 'given_up', 'undone'].includes(state) && !rows.length;
	const sum = (amounts: readonly (bigint | null)[]) =>
		String(amounts.reduce<bigint>((all, one) => all + (one ?? 0n), 0n));

	// R1, R2, R3: what stands is the file's own beginning, whole rows, none left out, and the record says so.
	const reading = state === 'reading';
	const done = reading ? made.rows.filter(({ to }) => to <= at.byte && at.byte > made.heading) : made.rows;
	const doneRows = done.filter((row) => row.cells);
	if ((file.rows !== null || reading) && !dropped) {
		rule(
			'R2 rows',
			rows.length === doneRows.length && (reading ? at.row - 1 : file.rows) === rows.length,
			rows.length,
		);
		rule(
			'R2 numbers',
			rows.every(({ row }, place) => row === place + 1),
		);
		rule(
			'R2 row by row',
			rows.every(({ line, lines, to, values }, place) => {
				const is = doneRows[place];
				const paise = is?.cells?.paise ?? null;
				return (
					!!is &&
					is.line === line &&
					is.lines === lines &&
					is.to === to &&
					values.name === is.cells?.name &&
					values.amount === (paise === null ? null : String(paise))
				);
			}),
		);
		if (reading && file.head) {
			const byte = done.at(-1)?.to ?? made.heading;
			rule('R2 byte', at.byte === byte, at.byte);
		}
		const lines = doneRows.reduce((all, one) => all + one.lines, 0);
		rule('R1', BigInt(file.sums.lines ?? 0) === BigInt(lines), file.sums.lines);
		rule('R1 blank', BigInt(file.sums.blank ?? 0) === BigInt(done.length - doneRows.length), file.sums.blank);
		rule('R3', (file.sums.amount ?? '0') === sum(doneRows.map(({ cells }) => cells?.paise ?? null)));
		const unreadable = doneRows.filter(({ cells }) => cells?.paise === null).length;
		rule('R15 marks', (file.marks.amount_unreadable ?? 0) === unreadable, file.marks.amount_unreadable);
		const lastIsOpen = made.open && done.length === made.rows.length;
		rule('C15', (file.marks.last_row_open ?? 0) === Number(lastIsOpen), file.marks.last_row_open);
	}
	const looked = state === 'matching' ? kept.slice(0, at.row - 1) : kept;
	if (['matching', 'placing', ...WRITES].includes(state) && !dropped) {
		const isNew = looked.filter(({ cells }) => cells?.name.startsWith('New')).length;
		rule('R15 found', (file.found.new_name ?? 0) === isNew, file.found.new_name);
		const open = rows.filter(
			({ row, answer }) =>
				row <= looked.length &&
				!answer &&
				(kept[row - 1]?.cells?.paise === null || kept[row - 1]?.cells?.name.startsWith('Ask')),
		).length;
		rule('R15 open', file.open === open, `${file.open} for ${open}`);
		const times = looked.map(({ cells }, place) => {
			const before = looked.slice(0, place).filter((one) => one.cells?.name === cells?.name);
			return before.length + 1;
		});
		rule(
			'C16',
			rows.slice(0, looked.length).every(({ match }, place) => match?.time === times[place]),
			times.join(),
		);
		const listed = shown.filter((row) => row <= looked.length).length;
		rule('R15 listed', file.listed === listed, `${file.listed} for ${listed}`);
	}
	// R15: whoever looks at an import that counts sees its marked rows as they were, and no others.
	if (state === 'brought_in') {
		const stay = database.keptOf(file.id);
		const due = shown.filter((row) => row < at.row || file.tidied);
		rule('R15 kept', stay.map(({ row }) => row).join() === due.join(), due.join());
		rule(
			'R15 kept as it was',
			stay.every(
				(row) => (dropped || inOneOrder(row) === inOneOrder(rows[row.row - 1])) && (!row.needs || row.answer),
			),
		);
	} else if (state !== 'undone') rule('R15 none kept', !database.keptOf(file.id).length);
	if (WRITES.includes(state)) rule('R15 none open', file.open === 0);

	// C24: what the answers change is what each answered row comes in with, less what the file says, whoever answered it and
	// however often; so the file's own sum and this one make up what comes in.
	if (!dropped && rows.length) {
		const changed = rows.map(({ row, answer }) => {
			const inFile = kept[row - 1]?.cells?.paise ?? 0n;
			return answer ? amountSaid(answer.says, inFile) - inFile : 0n;
		});
		rule('C24', (file.answered.amount ?? '0') === sum(changed), `${file.answered.amount} for ${sum(changed)}`);
	}

	// R4: written is what was placed, each row once, with what was answered. After an undo it goes, batch by batch.
	if (WRITES.includes(state) && state !== 'undone' && !dropped) {
		const due = state === 'bringing' ? rows.slice(0, at.row - 1) : rows;
		rule(
			'R4',
			written.length === due.length &&
				due.every(({ row, answer }, place) => {
					const cells = kept[row - 1]?.cells;
					const out = answer?.says.leaveOut === true;
					const thing = written[place];
					const name = out ? '' : (answer?.says.name ?? cells?.name);
					return (
						thing?.row === row &&
						thing.name === name &&
						thing.amount === String(amountSaid(answer?.says ?? {}, cells?.paise ?? 0n))
					);
				}),
			written.length,
		);
	} else if (!dropped && !file.written && !['removing', 'stopped', 'undone'].includes(state))
		rule('R4 nothing yet', written.length === 0);

	// R6: nobody sees anything of it before it counts, and everybody all of it after that.
	const seen = database.seen().filter(({ importId }) => importId === file.id).length;
	rule('R6', seen === (state === 'brought_in' ? kept.length : 0), seen);

	// R9: only what the table allows, and the row only grows within one run of a state.
	if (was && was.state !== state) {
		const ways = EVENTS.map((event) => afterEvent(was.state, event, database.asksForColumns));
		rule('R9', ways.includes(state), was.state);
		rule('R9 run', file.run === was.run + 1);
	}
	if (was && was.run === file.run && was.state !== 'arriving')
		rule('R9 back', at.row >= was.at.row && (at.byte >= was.at.byte || at.byte === 0), was.at.row);

	// R13: a change writes one import's own things and nothing else, but for the two of "another file instead".
	const several = new Set(keys.map((key) => key.split('|')[1])).size;
	rule('R13', several === 1 || keys.every((key) => key.startsWith('import|')), keys.join());

	// R14: no more of the file was asked for than the piece in hand and the row it cuts. Whoever moved it on has its stream
	// open, so a single open one is theirs, and not that of a worker that fell asleep with a batch read.
	const moved = !!was && was.run === file.run && at.byte > was.at.byte;
	if (reading && moved && storage.streamsOf(String(file.file.key)) === 1) {
		const ahead = (storage.given.get(String(file.file.key)) ?? 0) - at.byte;
		const longest = Math.max(
			...made.rows.map(({ to }, place) => to - (made.rows[place - 1]?.to ?? made.heading)),
			0,
		);
		rule('R14', ahead <= storage.pieceBytes + longest, ahead);
	}
	return file.tidied ? [...broken, ...leftOver(database, storage, file)] : broken;
}

/** What a row comes in with after an answer: nothing when it is left out, else the amount that was typed, else the file's. */
function amountSaid({ leaveOut, amount }: Readonly<Record<string, unknown>>, inFile: bigint): bigint {
	if (leaveOut === true) return 0n;
	return typeof amount === 'string' ? BigInt(amount) : inFile;
}

/** R10: once it is over, its record is all that is left of a file that was given up. */
function leftOver(database: Standing, storage: MadeStorage, file: FileImport): string[] {
	const broken: string[] = [];
	if (database.rowsOf(file.id).length) broken.push('R10: waiting rows are left');
	if (file.state !== 'brought_in' && database.writtenOf(file.id).length) broken.push('R10: written rows are left');
	if (file.state !== 'brought_in' && (database.keptOf(file.id).length || file.listed))
		broken.push('R10: marked rows are left');
	if ([...storage.files.keys()].some((key) => key.includes(file.id))) broken.push('R10: its file is left');
	if ([...storage.uploads.values()].some(({ key }) => key.includes(file.id))) broken.push('R10: an upload is left');
	return broken;
}
