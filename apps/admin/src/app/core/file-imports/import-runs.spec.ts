import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { MediaLibraryGateway } from '@core/media-library/media-library.gateway';
import { MediaUploads } from '@core/media-library/media-uploads';

import { FILE_IMPORT_KEYS, FileImportsGateway } from './file-imports.gateway';
import { fileMark } from './file-mark';
import { ImportRuns, LOOK_EVERY_MS, pauseAfter } from './import-runs';
import { at, madeHead, madeImport } from './made-import.testing';

import type { FileImportParts, FileImportStart, FileImportView } from '@saha-textile/contracts';

vi.mock('./file-mark', () => ({ fileMark: vi.fn(async (file: File) => `mark of ${file.name}`) }));

/** The browser's request for a part, which a test ends as it likes. */
class SentPart {
	static sent: SentPart[] = [];
	readonly upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
	onloadend: (() => void) | null = null;
	status = 0;
	address = '';
	bytes = 0;
	over = false;
	open(method: string, url: string) {
		this.address = `${method} ${url}`;
	}
	send(piece: Blob) {
		this.bytes = piece.size;
		SentPart.sent.push(this);
	}
	abort() {
		this.end(0);
	}
	end(status: number) {
		if (this.over) return;
		this.over = true;
		this.status = status;
		this.onloadend?.();
	}
}
const onTheirWay = () => SentPart.sent.filter(({ over }) => !over);
/** Lets everything go on that waits for nothing but an answer that is there. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const PART = 4;
/** Ten bytes: two parts of four, and one of two. */
const list = (name = 'nov.csv') => new File(['AWB,168\nT1'], name);
const refusal = (status: number, code: string) =>
	throwError(
		() => new HttpErrorResponse({ status, error: { error: { message: code, issues: [{ code, message: code }] } } }),
	);
const away = (status = 0) => throwError(() => new HttpErrorResponse({ status }));

function bench() {
	let signed = 0;
	const standing: { arrived: FileImportParts['arrived']; view: () => Observable<FileImportView> } = {
		arrived: [],
		view: () => of(madeImport()),
	};
	const gateway = {
		parts: vi.fn((_id: string, numbers: readonly number[]): Observable<FileImportParts> => {
			const urls = numbers.map((partNumber) => ({
				partNumber,
				url: `https://storage.test/${partNumber}?${(signed += 1)}`,
			}));
			return of({ partBytes: PART, arrived: standing.arrived, urls });
		}),
		fileFinished: vi.fn((): Observable<FileImportView> => of(madeImport({ state: 'columns', run: 2 }))),
		view: vi.fn(() => standing.view()),
		giveUp: vi.fn((): Observable<FileImportView> => of(madeImport({ state: 'removing', run: 9 }))),
	};
	const queries = { invalidateQueries: vi.fn(async (_asked: unknown) => undefined) };
	const router = { navigate: vi.fn(async () => true) };
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en: shippedWords('en', /^(import_|bp_|file_import_|fm_|accounts_)/) },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: FileImportsGateway, useValue: gateway },
			{ provide: MediaLibraryGateway, useValue: {} },
			{ provide: QueryClient, useValue: queries },
			{ provide: Router, useValue: router },
		],
	});
	const runs = TestBed.inject(ImportRuns);
	const tray = TestBed.inject(MediaUploads);
	const begin = vi.fn((_start: FileImportStart) => of(madeImport({ file: { name: 'nov.csv', bytes: 10 } })));
	return {
		runs,
		gateway,
		queries,
		router,
		standing,
		begin,
		run: (id = 'imp_1') => runs.runs().get(id),
		row: (id = 'imp_1') => tray.operations().find((one) => one.id === `import_${id}`),
		tray,
		bring: () => runs.bring(list(), begin),
	};
}
/** Whether the browser would ask before the tab is closed. */
const asksBeforeLeaving = () => {
	const leaving = new Event('beforeunload', { cancelable: true });
	window.dispatchEvent(leaving);
	return leaving.defaultPrevented;
};

describe('the files that are being brought in', () => {
	beforeEach(() => {
		SentPart.sent = [];
		vi.useFakeTimers({ now: new Date('2027-01-02T04:00:00.000Z') });
		vi.stubGlobal('XMLHttpRequest', SentPart);
	});
	afterEach(() => {
		TestBed.resetTestingModule();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('sends a file in parts, straight to the storage, and shows how far it is on every page', async () => {
		const made = bench();
		expect(await made.bring()).toMatchObject({ id: 'imp_1', state: 'arriving' });
		expect(made.begin).toHaveBeenCalledWith({ name: 'nov.csv', bytes: 10, sameness: 'mark of nov.csv' });
		await settle();
		expect(SentPart.sent.map(({ address, bytes }) => [address, bytes])).toEqual([
			['PUT https://storage.test/1?1', 4],
			['PUT https://storage.test/2?2', 4],
			['PUT https://storage.test/3?3', 2],
		]);
		expect(made.row()).toMatchObject({
			label: 'Parcels on this bill · nov.csv',
			state: 'running',
			phase: 'import_bar_sending',
			count: '0 bytes of 10 bytes',
			note: 'Keep this tab open until the file is sent.',
		});
		expect(asksBeforeLeaving()).toBe(true);
		// Its progress is shown a few times a second, not with every packet.
		SentPart.sent[0]?.upload.onprogress?.({ loaded: 3 });
		SentPart.sent[0]?.upload.onprogress?.({ loaded: 4 });
		expect(made.run()?.sent).toBe(3);
		await pass(200);
		SentPart.sent[0]?.upload.onprogress?.({ loaded: 4 });
		expect(made.run()?.sent).toBe(4);
		expect(made.row()).toMatchObject({ done: 40, total: 100, count: '4 bytes of 10 bytes' });
		for (const part of SentPart.sent) part.end(200);
		expect(made.gateway.fileFinished).not.toHaveBeenCalled();
		await settle();
		expect(made.gateway.fileFinished).toHaveBeenCalledExactlyOnceWith('imp_1');
		expect(made.run()).toMatchObject({ file: { state: 'columns' }, sent: null, paused: false, problem: null });
		expect([made.row()?.phase, made.row()?.note]).toEqual(['import_bar_reading', undefined]);
		expect(asksBeforeLeaving()).toBe(false);
	});

	it('sends three parts at once of a longer one, and the next as soon as one is there', async () => {
		const made = bench();
		const long = new File(['x'.repeat(18)], 'nov.csv');
		made.begin.mockReturnValue(of(madeImport({ file: { name: 'nov.csv', bytes: 18 } })));
		await made.runs.bring(long, made.begin);
		await settle();
		expect(onTheirWay()).toHaveLength(3);
		SentPart.sent[1]?.end(204);
		await settle();
		expect([onTheirWay().length, SentPart.sent.length]).toEqual([3, 4]);
		while (onTheirWay().length) {
			for (const part of onTheirWay()) part.end(200);
			await settle();
		}
		expect(SentPart.sent.map(({ bytes }) => bytes)).toEqual([4, 4, 4, 4, 2]);
		expect(made.gateway.fileFinished).toHaveBeenCalledOnce();
	});

	it('goes on where the same file stopped: a part that is there whole isn’t sent again', async () => {
		const made = bench();
		// The second one was cut off.
		made.standing.arrived = [
			{ partNumber: 1, size: 4 },
			{ partNumber: 2, size: 3 },
		];
		await made.bring();
		await settle();
		expect(SentPart.sent.map(({ address }) => address.slice(0, 26))).toEqual([
			'PUT https://storage.test/2',
			'PUT https://storage.test/3',
		]);
		expect(made.run()?.sent).toBe(4);
		// Chosen once more while it is on its way: the same sending goes on.
		await made.bring();
		await settle();
		expect(SentPart.sent).toHaveLength(2);
	});

	it('tries again without end while the line is down, each time with a new address, and says so', async () => {
		const made = bench();
		made.standing.arrived = [
			{ partNumber: 1, size: 4 },
			{ partNumber: 2, size: 4 },
		];
		await made.bring();
		await settle();
		expect([pauseAfter(0), pauseAfter(1), pauseAfter(2), pauseAfter(40)]).toEqual([5_000, 15_000, 30_000, 30_000]);
		for (const tries of [0, 1, 2, 3, 4, 5]) {
			expect(onTheirWay(), `try ${tries}`).toHaveLength(1);
			SentPart.sent.at(-1)?.end([0, 503, 429][tries % 3] ?? 0);
			await settle();
			expect(made.run()).toMatchObject({ paused: true, problem: null, sent: 8 });
			expect(made.row()?.note).toBe('The connection is lost. The rest is sent as soon as it is back.');
			await pass(pauseAfter(tries) - 1);
			expect(onTheirWay(), `try ${tries}`).toHaveLength(0);
			await pass(1);
		}
		expect(new Set(SentPart.sent.map(({ address }) => address)).size).toBe(7);
		SentPart.sent.at(-1)?.end(200);
		await settle();
		expect(made.run()).toMatchObject({ file: { state: 'columns' }, paused: false });
	});

	it('waits for the server as well, when it is away for a moment', async () => {
		const made = bench();
		made.gateway.parts.mockReturnValueOnce(away(502));
		made.gateway.fileFinished.mockReturnValueOnce(away());
		await made.bring();
		await settle();
		expect([SentPart.sent.length, made.run()?.paused]).toEqual([0, true]);
		await pass(pauseAfter(0));
		for (const part of onTheirWay()) part.end(200);
		await settle();
		expect([made.run()?.file.state, made.run()?.paused]).toEqual(['arriving', true]);
		await pass(pauseAfter(0));
		expect(made.run()?.file.state).toBe('columns');
	});

	it('gives up on a part the storage refuses four times, calls the others back, and says what to do', async () => {
		const made = bench();
		await made.bring();
		await settle();
		for (const tries of [0, 1, 2]) {
			onTheirWay()
				.find(({ address }) => address.includes('/3?'))
				?.end(403);
			await pass(pauseAfter(tries));
		}
		expect(onTheirWay()).toHaveLength(3);
		onTheirWay()
			.find(({ address }) => address.includes('/3?'))
			?.end(403);
		await settle();
		expect(onTheirWay()).toHaveLength(0);
		const problem =
			'The storage did not take the file. Choose the same file again, and it goes on where it stopped. If that does not help, tell the developer.';
		// Nothing a called-back part says afterwards changes that.
		expect(made.run()).toMatchObject({ file: { state: 'arriving' }, sent: null, paused: false, problem });
		expect(made.row()).toMatchObject({ state: 'failed', error: problem });
		expect(asksBeforeLeaving()).toBe(false);
		// The same file again: it goes on, and the reason is gone.
		await made.bring();
		await settle();
		expect(made.run()).toMatchObject({ sent: 0, problem: null });
	});

	it('sends once more what the storage is short of, and stops when it stays short', async () => {
		const made = bench();
		made.gateway.fileFinished.mockReturnValueOnce(refusal(409, 'import_file_incomplete'));
		await made.bring();
		await settle();
		const sendAll = async () => {
			for (const part of onTheirWay()) part.end(200);
			await settle();
		};
		await sendAll();
		expect(onTheirWay()).toHaveLength(3);
		await sendAll();
		expect(made.run()?.file.state).toBe('columns');

		const short = madeImport({ id: 'imp_2', placeId: 'eb_2', file: { name: 'dec.csv', bytes: 10 } });
		made.begin.mockReturnValue(of(short));
		made.standing.view = () => of(short);
		made.gateway.fileFinished.mockReturnValue(refusal(409, 'import_file_incomplete'));
		await made.runs.bring(list('dec.csv'), made.begin);
		await settle();
		for (let round = 1; round <= 4; round += 1) await sendAll();
		expect(onTheirWay()).toHaveLength(0);
		expect(made.run('imp_2')?.problem).toBe(
			'Not all of the file has arrived. Choose the same file again, and it goes on where it stopped.',
		);
	});

	it('says that the file was changed or moved on this computer, and sends nothing that wouldn’t fit', async () => {
		const made = bench();
		const moved =
			"The file can't be read from this computer any more: it was changed, moved or deleted. Choose it again.";
		const unreadable = new Blob(['x']);
		vi.spyOn(unreadable, 'arrayBuffer').mockRejectedValue(new DOMException('gone', 'NotReadableError'));
		const piece = new Blob(['AWB,']);
		vi.spyOn(piece, 'slice').mockReturnValue(unreadable);
		const file = list();
		vi.spyOn(file, 'slice').mockReturnValue(piece);
		await made.runs.bring(file, made.begin);
		await settle();
		SentPart.sent[0]?.end(0);
		await settle();
		expect([made.run()?.problem, onTheirWay().length]).toEqual([moved, 0]);
		// Before it was sent: it can't be read, or there is nothing in it.
		vi.mocked(fileMark).mockRejectedValueOnce(new DOMException('gone', 'NotReadableError'));
		const why = (bringing: Promise<unknown>) =>
			bringing.then(
				() => null,
				(error: unknown) => made.runs.why(error),
			);
		expect(await why(made.bring())).toBe(moved);
		expect(await why(made.runs.bring(new File([], 'nov.csv'), made.begin))).toBe('This file is empty.');
		made.begin.mockReturnValueOnce(refusal(409, 'import_under_way'));
		expect(await why(made.bring())).toBe(
			'Another file is being brought in here. Wait until it has ended, or give it up first.',
		);
	});

	it('takes a refusal of the server for the answer, and shows how the import stands then', async () => {
		const made = bench();
		made.gateway.parts.mockReturnValueOnce(refusal(409, 'import_not_now'));
		// Somebody else gave it up meanwhile.
		made.standing.view = () => of(madeImport({ state: 'removing', run: 2 }));
		await made.bring();
		await settle();
		expect([SentPart.sent.length, made.run(), made.row()]).toEqual([0, undefined, undefined]);
	});

	it('gives an import up: what is on its way is called back, and nothing of it stays here', async () => {
		const made = bench();
		await made.bring();
		await settle();
		made.gateway.giveUp.mockReturnValueOnce(away(503));
		await expect(made.runs.giveUp('imp_1')).rejects.toBeInstanceOf(HttpErrorResponse);
		// It isn't given up: the sending goes on.
		expect(onTheirWay()).toHaveLength(3);
		await made.runs.giveUp('imp_1');
		await settle();
		expect([onTheirWay().length, made.run(), made.row()]).toEqual([0, undefined, undefined]);
		expect(made.queries.invalidateQueries).toHaveBeenCalledWith({ queryKey: FILE_IMPORT_KEYS.toTell });
		await pass(60_000);
		expect(SentPart.sent).toHaveLength(3);
	});

	it('doesn’t go on with one that was given up while the line was down', async () => {
		const made = bench();
		await made.bring();
		await settle();
		for (const part of onTheirWay()) part.end(0);
		await settle();
		await made.runs.giveUp('imp_1');
		await pass(60_000);
		expect([SentPart.sent.length, made.run()]).toEqual([3, undefined]);
	});

	it('asks how it stands every two seconds for as long as it goes on by itself, several in turn', async () => {
		const made = bench();
		const other = madeImport({ id: 'imp_2', placeId: 'eb_2', state: 'placing', run: 3 });
		made.runs.take(other);
		made.runs.take(madeImport({ state: 'reading', run: 3, head: madeHead, at: at(3, 200) }));
		expect(made.row()).toMatchObject({ phase: 'import_bar_reading', done: 20, count: '2 rows read' });
		made.standing.view = () => of(madeImport({ state: 'matching', run: 4, rows: 200, at: at(51) }));
		await pass(LOOK_EVERY_MS - 1);
		expect(made.gateway.view).not.toHaveBeenCalled();
		await pass(1);
		expect(made.gateway.view).toHaveBeenCalledExactlyOnceWith('imp_1');
		expect(made.row()).toMatchObject({ done: 25, count: '50 of 200 rows' });
		// Out of reach for a moment: it is asked again. An answer that was overtaken changes nothing.
		made.standing.view = () => away();
		await pass(LOOK_EVERY_MS);
		made.standing.view = () => of(madeImport({ state: 'reading', run: 3 }));
		await pass(LOOK_EVERY_MS);
		expect(made.run()?.file.state).toBe('matching');
		made.standing.view = () => of(madeImport({ state: 'placing', run: 5, rows: 200, open: 2 }));
		await pass(LOOK_EVERY_MS);
		expect(made.row()).toMatchObject({ state: 'waits', note: 'The file is read. 2 rows wait for your answer.' });
		const asked = made.gateway.view.mock.calls.length;
		await pass(60_000);
		expect(made.gateway.view).toHaveBeenCalledTimes(asked);
	});

	it('shows the rows where they count as soon as they are in, and forgets one that isn’t there any more', async () => {
		const made = bench();
		const whole = { rows: 1_200, broughtInBy: 'adm_1', head: madeHead };
		made.runs.take(madeImport({ state: 'last_step', run: 6, ...whole }));
		made.standing.view = () => of(madeImport({ state: 'brought_in', run: 7, ...whole }));
		await pass(LOOK_EVERY_MS);
		expect(made.queries.invalidateQueries.mock.calls).toEqual([
			[{ queryKey: FILE_IMPORT_KEYS.toTell }],
			[{ queryKey: ['expense-bills', 'eb_1', 'parcels'] }],
		]);
		expect(made.row()).toMatchObject({ state: 'done', done: 100, count: '1,200 rows have come in' });
		made.standing.view = () => refusal(404, 'import_not_found');
		await made.runs.lookAt('imp_1');
		expect([made.run(), made.row()]).toEqual([undefined, undefined]);
		// Given up while the answer was on its way: it doesn't come back.
		made.standing.view = () => of(madeImport({ state: 'reading', run: 2 }));
		await made.runs.lookAt('imp_1');
		expect(made.run()).toBeUndefined();
	});

	it('reads the rows again where somebody else has answered one meanwhile, and only then', async () => {
		const made = bench();
		const placing = { state: 'placing', run: 5, rows: 1_200, open: 2, head: madeHead } as const;
		made.runs.take(madeImport({ ...placing, choices: 3 }));
		made.standing.view = () => of(madeImport({ ...placing, choices: 3 }));
		await made.runs.lookAt('imp_1');
		expect(made.queries.invalidateQueries).not.toHaveBeenCalled();
		made.standing.view = () => of(madeImport({ ...placing, open: 1, choices: 4 }));
		await made.runs.lookAt('imp_1');
		expect(made.queries.invalidateQueries.mock.calls).toEqual([[{ queryKey: FILE_IMPORT_KEYS.rows('imp_1') }]]);
		expect(made.run()?.file).toMatchObject({ open: 1, choices: 4 });
		// Two rows were answered at once, and the first answer comes back last: every row has its amount.
		made.runs.take(madeImport({ ...placing, open: 0, choices: 6 }));
		made.runs.take(madeImport({ ...placing, open: 1, choices: 5 }));
		expect(made.run()?.file).toMatchObject({ open: 0, choices: 6 });
	});

	it('lets a later import take the place of the one before it, never the other way round', () => {
		const made = bench();
		const stopped = madeImport({ state: 'stopped', run: 4 });
		made.runs.take(stopped);
		const later = madeImport({ id: 'imp_2', startedAt: '2027-01-02T04:30:00.000Z' });
		made.runs.take(later);
		expect([...made.runs.runs().keys()]).toEqual(['imp_2']);
		expect(made.row()).toBeUndefined();
		// The card was read before the corrected file was sent.
		made.runs.take(stopped);
		expect([...made.runs.runs().keys()]).toEqual(['imp_2']);
		// One for another bill stands beside it.
		made.runs.take(madeImport({ id: 'imp_3', placeId: 'eb_3' }));
		expect([...made.runs.runs().keys()]).toEqual(['imp_2', 'imp_3']);
	});

	it('keeps what waits for the person in the tray until they close it, and shows it again once it has moved', () => {
		const made = bench();
		const placing = madeImport({ state: 'placing', run: 5, rows: 200, open: 1 });
		made.runs.take(placing);
		expect(made.row()).toMatchObject({ state: 'waits', note: 'The file is read. 1 row waits for your answer.' });
		made.runs.take({ ...placing, open: 0, choices: 1 });
		expect(made.row()?.note).toBe('The file is read. Look at it, then bring it in.');
		made.tray.dismiss();
		const answered = { ...placing, open: 0, choices: 2 };
		made.runs.take(answered);
		expect(made.row()).toBeUndefined();
		const trouble = { code: 'bill_parcels_changed', number: null, details: {} };
		made.runs.take({ ...answered, state: 'needs_you', run: 9, trouble });
		expect(made.row()).toMatchObject({
			state: 'waits',
			error: expect.stringContaining(
				'the last step was refused. The parcels on this bill were changed meanwhile.',
			),
		});
		const broken = { code: 'file_breaks_off', number: 77, details: {} };
		made.runs.take({ ...answered, state: 'stopped', run: 10, trouble: broken });
		expect(made.row()).toMatchObject({
			state: 'failed',
			error: expect.stringContaining('The file ends in the middle of row 77.'),
		});
		// One whose file another browser sends has no row here.
		made.runs.take(madeImport({ id: 'imp_2', placeId: 'eb_2' }));
		expect(made.row('imp_2')).toBeUndefined();
	});

	it('opens the page it belongs to, with the import open there until it is in', async () => {
		const made = bench();
		made.runs.take(madeImport({ state: 'placing', run: 5 }));
		made.row()?.action?.run();
		expect(made.router.navigate).toHaveBeenLastCalledWith(['/expense-bills', 'eb_1'], {
			queryParams: { import: '1' },
		});
		await made.runs.open(madeImport({ state: 'brought_in', run: 8 }));
		expect(made.router.navigate).toHaveBeenLastCalledWith(['/expense-bills', 'eb_1'], { queryParams: {} });
	});
});
