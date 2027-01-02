import type { FileImportState, FileImportView } from '@saha-textile/contracts';

/** How a bar is written: a word with its figures, a size, and a count. */
export interface BarWords {
	say(key: string, figures: Readonly<Record<string, string>>): string;
	size(bytes: number): string;
	count(rows: number): string;
}

/** One of the bars of a file that is brought in. */
export interface ImportBar {
	readonly word: 'import_bar_sending' | 'import_bar_reading' | 'import_bar_bringing' | 'import_bar_checking';
	/** "312 MB of 440 MB"; nothing before it has begun. */
	readonly says: string;
	/** Its length, 0 to 100: what its own figures say. */
	readonly share: number;
	readonly full: boolean;
}

const BARS = ['import_bar_sending', 'import_bar_reading', 'import_bar_bringing', 'import_bar_checking'] as const;

/** The bar at hand in each state, counted from 0; 4 once all are full. Where it waits for a person, the one that follows. */
const AT_HAND: Readonly<Record<Exclude<FileImportState, 'stopped'>, number>> = {
	arriving: 0,
	columns: 1,
	reading: 1,
	matching: 1,
	placing: 2,
	bringing: 2,
	checking: 3,
	last_step: 3,
	needs_you: 4,
	brought_in: 4,
	removing: 0,
	given_up: 0,
	undone: 4,
};

/** Where one that stopped was: its record says how far it had come. */
function stoppedAt({ rows, broughtInBy, check, trouble }: FileImportView): number {
	if (rows === null || broughtInBy === null) return 1;
	return trouble?.code === 'check_differs' || Object.keys(check).length ? 3 : 2;
}

export const barAtHand = (file: FileImportView): number =>
	file.state === 'stopped' ? stoppedAt(file) : AT_HAND[file.state];

const shareOf = (done: number, total: number) => (done / total) * 100;
/** One row is said with a word of its own. */
const rowsRead = (rows: number, { say, count }: BarWords) =>
	say(rows === 1 ? 'import_rows_read_one' : 'import_rows_read', { n: count(rows) });

/**
 * The bars of a file that is brought in, each as long as its own figures: the file on its way, its rows read and looked up,
 * and, once somebody said so, brought in and held against the file again. Everything comes from the import's record, except
 * how much of the file this browser has `sent`: null when it is another one that sends it.
 */
export function importBars(file: FileImportView, sent: number | null, words: BarWords): readonly ImportBar[] {
	const hand = barAtHand(file);
	const { bytes } = file.file;
	const rows = file.rows ?? 0;
	// Each state begins at the first row again, the last step too: by then all of them are checked.
	const done = file.state === 'last_step' ? rows : file.at.row - 1;
	const ofAll = (count: number) => ({
		says: words.say('import_rows_of', { done: words.count(count), total: words.count(rows) }),
		share: shareOf(count, rows),
	});
	const nothing = { says: '', share: 0 };
	const figures = (place: number) => {
		const full = place < hand;
		if (place === 0) {
			if (full) return { says: words.size(bytes), share: 100 };
			if (sent === null) return nothing;
			const figure = { sent: words.size(sent), total: words.size(bytes) };
			return { says: words.say('fm_sent_of', figure), share: shareOf(sent, bytes) };
		}
		if (place === 1) {
			if (full) return { says: rowsRead(rows, words), share: 100 };
			if (rows) return ofAll(done);
			return done ? { says: rowsRead(done, words), share: shareOf(file.at.byte, bytes) } : nothing;
		}
		return ofAll(full ? rows : done);
	};
	const shown = hand < 2 || file.state === 'placing' ? 2 : 4;
	return BARS.slice(0, shown).map((word, place) => {
		if (place > hand) return { word, ...nothing, full: false };
		const { says, share } = figures(place);
		return { word, says, share, full: place < hand };
	});
}

/** Whether it goes on by itself: then how it stands is asked for again and again. */
export const goesOn = ({ state, head }: Pick<FileImportView, 'state' | 'head'>): boolean =>
	state === 'columns'
		? head === null
		: ['reading', 'matching', 'bringing', 'checking', 'last_step', 'removing'].includes(state);

/** Whether it waits for somebody: to say which column holds what, to answer and bring in, or to put something right. */
export const waitsForPerson = ({ state, head }: Pick<FileImportView, 'state' | 'head'>): boolean =>
	state === 'columns' ? head !== null : ['placing', 'needs_you'].includes(state);
