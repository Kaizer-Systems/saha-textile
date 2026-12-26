import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BOXES, CA, ROOT, emptyContent, tempFolder, writeSampleQuestions } from '../test/kit.js';
import { LIVE_BOXES, runBoxes } from './boxes.js';
import { AnswersStore } from './store.js';

let folder: ReturnType<typeof tempFolder>;
let env: Record<string, string>;
let said: string[];
beforeEach(async () => {
	folder = tempFolder();
	env = {
		PORTAL_ANSWERS_DATA_DIR: join(folder.dir, 'data'),
		PORTAL_ANSWERS_QUESTIONS: await writeSampleQuestions(folder.dir),
	};
	said = [];
});
afterEach(() => folder.remove());

function boxesFile(list: unknown): string {
	const file = join(folder.dir, 'boxes.json');
	writeFileSync(file, JSON.stringify(list));
	return file;
}
const run = (file: string, path?: string) => runBoxes(env, file, (line) => void said.push(line), path);

/** What the answers file holds, read on its own. */
function inFile<T>(read: (store: AnswersStore) => T): T {
	const store = AnswersStore.open(join(folder.dir, 'data'));
	try {
		return read(store);
	} finally {
		store.close();
	}
}

describe('pnpm portal:answers boxes', () => {
	it('puts the file’s boxes in the answers file, in page order, and says which', async () => {
		expect(LIVE_BOXES).toBe(join(ROOT, 'scripts/ca-questionnaire/live-boxes.mjs'));
		expect(await run(boxesFile(BOXES))).toBe(0);
		expect(said).toEqual(['2 follow-up boxes are on the page: r2:+A1.1+A1.2, r2:+B1.1. Reload it to see them.']);
		expect(inFile((store) => store.state().boxes)).toMatchObject([
			{ key: 'r2:+A1.1+A1.2', tone: 'conflict', of: ['r2:A1.1', 'r2:A1.2'], need: '' },
			{ key: 'r2:+B1.1', tone: 'more', cells: ['t0r0c1'], options: [{ words: false }, { words: true }] },
		]);
	});

	it('leaves the boxes as they were when the file, the settings or the box maker is no good', async () => {
		await run(boxesFile(BOXES));
		expect(await run(boxesFile([{ ...BOXES[0], of: ['r2:Z9'] }]))).toBe(1);
		expect(await run(join(folder.dir, 'none.json'))).toBe(1);
		const empty = join(folder.dir, 'empty.mjs');
		writeFileSync(empty, 'export const nothing = 1;\n');
		expect(await run(boxesFile(BOXES), empty)).toBe(1);
		inFile((store) =>
			store.save('r2:+B1.1', null, { ...emptyContent('h'), note: 'x' }, CA, '2026-12-26T06:00:00Z'),
		);
		expect(await run(boxesFile([BOXES[1]]))).toBe(1);
		expect(said.slice(1)).toEqual([
			'The boxes were not changed: Box 1 names questions that are not on the page (r2:Z9).',
			expect.stringMatching(/^The boxes were not changed: ENOENT/),
			'The boxes were not changed: The box maker has no boxQuestions.',
			'The boxes were not changed: people have already answered or commented on r2:+B1.1; keep it in the file.',
		]);
		expect(inFile((store) => store.boxes()).length).toBe(2);
	});
});
