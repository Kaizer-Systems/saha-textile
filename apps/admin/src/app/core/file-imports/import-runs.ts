import { HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { formatBytes, formatCount } from '@saha-textile/core-domain/languages';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, type Observable } from 'rxjs';

import { refusalCode, refusalSentence } from '@core/accounts/books-refusal';
import { MediaUploads, type MediaOperation } from '@core/media-library/media-uploads';

import { fileMark } from './file-mark';
import { FILE_IMPORT_KEYS, FileImportsGateway } from './file-imports.gateway';
import { type BarWords, type ImportBar, barAtHand, goesOn, importBars, waitsForPerson } from './import-bars';
import { importKind, OPEN_IMPORT } from './import-kinds';
import { importTells } from './import-tells';
import { importTrouble } from './import-trouble';

import type { FileImportStart, FileImportView } from '@saha-textile/contracts';

/** How often a file under way is asked about. */
export const LOOK_EVERY_MS = 2_000;
/** Parts on their way at the same moment. */
const PARTS_AT_ONCE = 3;
/** How long is waited before the next try when the line is down: longer at first, then the same again and again. */
export const pauseAfter = (tries: number): number => [5_000, 15_000].at(tries) ?? 30_000;
/** So often something is tried that is refused each time, rather than out of reach. */
const REFUSALS = 4;
const PROGRESS_EVERY_MS = 200;

/** A file this browser follows. */
export interface ImportRun {
	readonly file: FileImportView;
	/** How much of it has arrived, while this browser sends it. */
	readonly sent: number | null;
	/** The line is down; it is tried again shortly. */
	readonly paused: boolean;
	/** Why the sending ended before all of it was there. */
	readonly problem: string | null;
}

interface Sending {
	readonly file: File;
	readonly requests: Set<XMLHttpRequest>;
	over: boolean;
}

/** The storage didn't take a part: 0 when it was out of reach. */
class PartNotTaken extends Error {
	constructor(readonly status: number) {
		super('The storage did not take the part');
	}
}
/** Something that went wrong in the browser itself, with the words for it. */
class SaidHere extends Error {}
/** The file on this computer was changed or moved since it was chosen: what is sent now wouldn't fit the rest. */
const fileMoved = (): never => {
	throw new SaidHere('import_file_moved');
};
/** Somebody gave the import up while its file was on its way. */
class SendingOver extends Error {}

/** The line, or a server that is away for a moment: another try can go through. */
function outOfReach(error: unknown): boolean {
	const status = error instanceof PartNotTaken || error instanceof HttpErrorResponse ? error.status : null;
	return status === 0 || status === 429 || (status !== null && status >= 500);
}

/**
 * The files that are being brought in, for the whole admin: moving around never stops one that is on its way, and the tray
 * shows each wherever the person is. A file goes straight to the storage in parts. A part the line loses is sent again, for
 * as long as the tab is open; after that the same file goes on where it stopped. From then on the server works by itself,
 * and this only asks how it stands.
 */
@Injectable({ providedIn: 'root' })
export class ImportRuns {
	private readonly gateway = inject(FileImportsGateway);
	private readonly tray = inject(MediaUploads);
	private readonly queries = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);

	readonly runs = signal<ReadonlyMap<string, ImportRun>>(new Map());
	private readonly sending = new Map<string, Sending>();
	private looking = false;

	constructor() {
		const warn = (event: BeforeUnloadEvent) => {
			if (!this.sending.size) return;
			event.preventDefault();
			// Older browsers show their own box only when this is set; its words can't be changed.
			event.returnValue = '';
		};
		window.addEventListener('beforeunload', warn);
		inject(DestroyRef).onDestroy(() => window.removeEventListener('beforeunload', warn));
	}

	/**
	 * Begins with a file at the route of the record it is for, or goes on where it stopped; answers as soon as the import
	 * stands. Throws why it can't (`why`).
	 */
	async bring(file: File, begin: (start: FileImportStart) => Observable<FileImportView>): Promise<FileImportView> {
		if (!file.size) throw new SaidHere('import_stopped_file_empty');
		const sameness = await fileMark(file).catch(fileMoved);
		const begun = await firstValueFrom(begin({ name: file.name, bytes: file.size, sameness }));
		this.take(begun);
		if (begun.state === 'arriving' && !this.sending.has(begun.id)) void this.send(begun.id, file);
		return begun;
	}

	/** An import as it was just answered: shown everywhere, and followed for as long as it goes on by itself. */
	take(file: FileImportView): void {
		const before = this.runs().get(file.id);
		// An answer that was overtaken on its way says what no longer is: both only ever grow.
		if (before && (file.run < before.file.run || file.choices < before.file.choices)) return;
		// One is under way at a place at a time: a later one has taken the place of the one before it.
		const beside = [...this.runs().values()].filter(
			({ file: other }) => other.id !== file.id && other.kind === file.kind && other.placeId === file.placeId,
		);
		if (beside.some(({ file: other }) => other.startedAt > file.startedAt)) return;
		for (const { file: other } of beside) this.forget(other.id);
		if (['removing', 'given_up', 'undone'].includes(file.state)) this.forget(file.id);
		else {
			const { sent = null, paused = false, problem = null } = before ?? {};
			this.change(file.id, { file, sent, paused, problem: file.state === 'arriving' ? problem : null });
		}
		if (before && file.state !== before.file.state) {
			void this.queries.invalidateQueries({ queryKey: FILE_IMPORT_KEYS.toTell });
			if (file.state === 'brought_in')
				void this.queries.invalidateQueries({ queryKey: importKind(file).shows(file.placeId) });
		}
		if (goesOn(file)) void this.look();
	}

	/** Gives an import up: nothing more of its file is sent. Throws why it can't (`why`). */
	async giveUp(id: string): Promise<void> {
		const file = await firstValueFrom(this.gateway.giveUp(id));
		this.stopSending(id);
		this.take(file);
	}

	private forget(id: string): void {
		this.stopSending(id);
		this.runs.update((all) => new Map([...all].filter(([one]) => one !== id)));
		this.tray.dismissOperation(trayId(id));
	}

	private change(id: string, run: ImportRun): void {
		const before = this.runs().get(id);
		this.runs.update((all) => new Map(all).set(id, run));
		this.show(run, before?.file.run !== run.file.run);
	}

	private patch(id: string, changes: Partial<Omit<ImportRun, 'file'>>): void {
		for (const run of this.runs().values()) if (run.file.id === id) this.change(id, { ...run, ...changes });
	}

	/** Asks for each that goes on by itself how it stands, until none does. What can't be asked just now is asked again. */
	private async look(): Promise<void> {
		if (this.looking) return;
		this.looking = true;
		for (;;) {
			const going = [...this.runs().values()].filter(({ file }) => goesOn(file));
			if (!going.length) break;
			await wait(LOOK_EVERY_MS);
			for (const { file } of going) await this.lookAt(file.id);
		}
		this.looking = false;
	}

	/** How it stands now, with its rows where somebody has answered one; one that isn't there any more isn't followed any more. */
	async lookAt(id: string): Promise<void> {
		try {
			const file = await firstValueFrom(this.gateway.view(id));
			const before = this.runs().get(id)?.file;
			// Given up while the answer was on its way.
			if (!before) return;
			this.take(file);
			if (file.choices !== before.choices)
				await this.queries.invalidateQueries({ queryKey: FILE_IMPORT_KEYS.rows(id) });
		} catch (error) {
			if (!outOfReach(error)) this.forget(id);
		}
	}

	// --- Sending ---------------------------------------------------------------------------------

	private async send(id: string, file: File): Promise<void> {
		const sending: Sending = { file, requests: new Set(), over: false };
		this.sending.set(id, sending);
		this.patch(id, { sent: 0, paused: false, problem: null });
		let problem: string | null = null;
		let after: FileImportView | null = null;
		try {
			after = await this.sendAll(id, sending);
		} catch (error) {
			problem = this.why(error);
		}
		// Given up here meanwhile: that answer stands already.
		if (sending.over) return;
		// Parts still on their way end with the one that failed.
		this.stopSending(id);
		this.patch(id, { sent: null, paused: false, problem });
		if (after) this.take(after);
		// Somebody else may have given it up, or sent the rest: then its own state says more than the refusal.
		else await this.lookAt(id);
	}

	/** Every part, and then "all of it is there"; what the storage is short of then is sent once more. */
	private async sendAll(id: string, sending: Sending): Promise<FileImportView> {
		for (let round = 1; ; round += 1) {
			await this.sendParts(id, sending);
			try {
				return await this.again(id, sending, () => firstValueFrom(this.gateway.fileFinished(id)));
			} catch (error) {
				if (refusalCode(error) !== 'import_file_incomplete' || round === REFUSALS) throw error;
			}
		}
	}

	private async sendParts(id: string, sending: Sending): Promise<void> {
		const { file } = sending;
		const { partBytes, arrived } = await this.again(id, sending, () => firstValueFrom(this.gateway.parts(id, [])));
		const sizeOf = (part: number) => Math.min(part * partBytes, file.size) - (part - 1) * partBytes;
		const there = new Map(
			arrived.flatMap(({ partNumber, size }) => (size === sizeOf(partNumber) ? [[partNumber, size]] : [])),
		);
		const waiting = Array.from({ length: Math.ceil(file.size / partBytes) }, (_, at) => at + 1).filter(
			(part) => !there.has(part),
		);
		const showAll = () => {
			// A part that was called back says so after the sending has ended.
			if (sending.over) return;
			this.patch(id, { sent: [...there.values()].reduce((sum, bytes) => sum + bytes, 0), paused: false });
		};
		const show = (part: number, sent: number) => {
			there.set(part, sent);
			showAll();
		};
		showAll();
		const sendOne = async (part: number) => {
			const piece = file.slice((part - 1) * partBytes, part * partBytes);
			await this.again(id, sending, async () => {
				// A signed address of its own for each try: an old one may have run out while the line was down.
				const { urls } = await firstValueFrom(this.gateway.parts(id, [part]));
				await this.put(String(urls[0]?.url), piece, sending, (sent) => show(part, sent)).catch(
					async (error: unknown) => {
						show(part, 0);
						await piece.slice(0, 1).arrayBuffer().catch(fileMoved);
						throw error;
					},
				);
			});
			show(part, piece.size);
		};
		const lane = async () => {
			for (let part = waiting.shift(); part !== undefined; part = waiting.shift()) await sendOne(part);
		};
		await Promise.all(Array.from({ length: PARTS_AT_ONCE }, lane));
	}

	/**
	 * Does something until it goes through: without end while the line is down or a server is away, and a few times when it is
	 * refused by the storage. A refusal of the API is the answer.
	 */
	private async again<Answer>(id: string, sending: Sending, work: () => Promise<Answer>): Promise<Answer> {
		let refusals = 0;
		for (let tries = 0; ; tries += 1) {
			if (sending.over) throw new SendingOver();
			try {
				return await work();
			} catch (error) {
				if (sending.over) throw new SendingOver();
				if (!outOfReach(error) && (!(error instanceof PartNotTaken) || ++refusals === REFUSALS)) throw error;
				this.patch(id, { paused: true });
				await wait(pauseAfter(tries));
			}
		}
	}

	/** The bytes go straight to the storage, never with the admin's cookies. */
	private put(url: string, piece: Blob, sending: Sending, progress: (sent: number) => void): Promise<void> {
		return new Promise((done, failed) => {
			const request = new XMLHttpRequest();
			sending.requests.add(request);
			let shown = 0;
			request.upload.onprogress = ({ loaded }) => {
				const now = Date.now();
				if (now - shown < PROGRESS_EVERY_MS) return;
				shown = now;
				progress(loaded);
			};
			request.onloadend = () => {
				sending.requests.delete(request);
				if (request.status >= 200 && request.status < 300) done();
				else failed(new PartNotTaken(request.status));
			};
			request.open('PUT', url);
			request.send(piece);
		});
	}

	private stopSending(id: string): void {
		const sending = this.sending.get(id);
		if (!sending) return;
		sending.over = true;
		this.sending.delete(id);
		for (const request of sending.requests) request.abort();
	}

	/** Why something didn't go through, in a sentence. */
	why(error: unknown): string {
		if (error instanceof SaidHere) return this.transloco.translate(error.message);
		if (error instanceof PartNotTaken) return this.transloco.translate('import_part_refused');
		return refusalSentence(error, 'file_import_problem_', this.transloco);
	}

	/** The page it belongs to, with the import open there unless it is over. */
	open(file: FileImportView): Promise<boolean> {
		const queryParams = file.state === 'brought_in' ? {} : { [OPEN_IMPORT]: '1' };
		return this.router.navigate([...importKind(file).page(file.placeId)], { queryParams });
	}

	// --- The tray --------------------------------------------------------------------------------

	readonly words: BarWords = {
		say: (key, figures) => this.transloco.translate(key, figures),
		size: (bytes) => formatBytes(bytes, this.transloco.getActiveLang()),
		count: (rows) => formatCount(rows, this.transloco.getActiveLang()),
	};

	/**
	 * The bar at hand as a row of the tray, or what it waits for, why it stopped and that it is in. A row that says such a
	 * thing can be closed: it comes back once the import has `moved`, not with every look at it.
	 */
	private show({ file, sent, paused, problem }: ImportRun, moved: boolean): void {
		const id = trayId(file.id);
		const { title, page } = importKind(file);
		const kept: MediaOperation = {
			id,
			label: `${this.transloco.translate(title)} · ${file.file.name}`,
			icon: 'ri-file-text-line',
			done: 0,
			total: 100,
			state: 'running',
			error: null,
			action: { label: 'open', run: () => void this.open(file) },
		};
		const stays = (row: Partial<MediaOperation>) => {
			if (moved || this.tray.operations().some((op) => op.id === id)) this.tray.putOperation({ ...kept, ...row });
		};
		const bars = importBars(file, sent, this.words);
		const bar = bars[barAtHand(file)];
		const note = this.transloco.translate(paused ? 'import_paused' : 'import_tray_tab');
		if (problem !== null) stays({ state: 'failed', error: problem });
		else if (file.state === 'stopped') stays({ state: 'failed', error: importTrouble(file, this.words) });
		else if (file.state === 'needs_you') stays({ state: 'waits', error: importTells(file, this.words) });
		else if (waitsForPerson(file)) stays({ state: 'waits', note: importTells(file, this.words) });
		else if (!bar) stays({ state: 'done', done: 100, count: importTells(file, this.words) });
		else if (sent !== null) this.tray.putOperation({ ...kept, ...barRow(bar), note });
		else if (goesOn(file)) this.tray.putOperation({ ...kept, ...barRow(bar) });
		// Another browser sends it.
		else this.tray.dismissOperation(id);
	}
}

const trayId = (id: string) => `import_${id}`;
const barRow = ({ word, share, says }: ImportBar) => ({ phase: word, done: share, count: says });
const wait = (ms: number) => new Promise((settle) => setTimeout(settle, ms));
