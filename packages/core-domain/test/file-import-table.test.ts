import type { FileImportState } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { afterEvent, IMPORT_TABLE, isUnderWay, WORKER_STATES, type FileImportEvent } from '../src/index';

const EVENTS: FileImportEvent[] = [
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

/** The plan's table (part 9.5), written by hand: a row per state, a word per event in the order above. */
const BY_HAND: Record<FileImportState, string> = {
	arriving: 'columns stays no late late late no no no removing no removing no',
	columns: 'same same reading late stays stopped no no no removing no late no',
	reading: 'same same no stays matching stopped no no no removing no late no',
	matching: 'same same no stays placing stopped no no same removing no late no',
	placing: 'same same no late late late stays bringing same removing no late no',
	bringing: 'same same no stays checking stopped no same no removing no late no',
	checking: 'same same no stays last_step stopped no same no removing no late no',
	last_step: 'same same no late brought_in needs_you no same no removing no late no',
	needs_you: 'same same no late late late no last_step matching removing no late no',
	brought_in: 'same no no late late late row same no no undone late new',
	stopped: 'same same no late late late no no no removing no late removing',
	removing: 'same no no stays given_up stays no no no same no late new',
	given_up: 'same no no late late late no no no same no late new',
	undone: 'same new no late late late no no no no same late new',
};

describe('what follows from each event in each state of an import', () => {
	it('is the plan’s table, for every one of the 14 × 13 pairs', () => {
		const states = Object.keys(BY_HAND) as FileImportState[];
		expect(Object.keys(IMPORT_TABLE).sort()).toEqual([...states].sort());
		const pairs = states.flatMap((state) => EVENTS.map((event) => `${state} ${event} ${afterEvent(state, event)}`));
		expect(pairs).toHaveLength(182);
		expect(pairs).toEqual(
			states.flatMap((state) =>
				BY_HAND[state].split(' ').map((answer, at) => `${state} ${EVENTS[at]} ${answer}`),
			),
		);
	});

	it('reads a file without headings to pick as soon as it is there, and changes nothing else for it', () => {
		for (const state of Object.keys(BY_HAND) as FileImportState[])
			for (const event of EVENTS)
				expect(afterEvent(state, event, false)).toBe(
					state === 'arriving' && event === 'file_finished' ? 'reading' : afterEvent(state, event),
				);
	});

	it('reaches every state from a file that arrives, and ends from each of them', () => {
		const next = (state: FileImportState) =>
			EVENTS.map((event) => afterEvent(state, event)).filter(
				(answer): answer is FileImportState => answer in BY_HAND,
			);
		const reached = new Set<FileImportState>(['arriving']);
		for (const state of reached) for (const one of next(state)) reached.add(one);
		expect([...reached].sort()).toEqual(Object.keys(BY_HAND).sort());
		for (const state of reached) {
			const later = new Set([state]);
			for (const one of later) for (const other of next(one)) later.add(other);
			expect([...later].some((one) => !isUnderWay(one))).toBe(true);
		}
	});

	it('lets the next one begin once an import counts or is given up, while it is still being taken away too', () => {
		const ended = (Object.keys(BY_HAND) as FileImportState[]).filter((state) => !isUnderWay(state));
		expect(ended.sort()).toEqual(['brought_in', 'given_up', 'removing', 'undone']);
		expect(WORKER_STATES.filter((state) => !isUnderWay(state))).toEqual(['removing']);
	});
});
