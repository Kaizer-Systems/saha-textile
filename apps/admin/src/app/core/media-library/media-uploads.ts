import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import { ToastrService } from '@damjantonkli/ngx-toastr';
import { TranslocoService } from '@jsverse/transloco';
import { formatBytes } from '@saha-textile/core-domain/languages';
import { MULTIPART_FROM_BYTES, MULTIPART_PART_BYTES } from '@saha-textile/core-domain/media-files';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Subject, lastValueFrom } from 'rxjs';

import { MEDIA_LIBRARY_KEY } from '@data-access/queries/media-library.queries';
import { ErrorService } from '@data-access/services/error.service';
import { translateCount } from '@shared/pipes/language.pipes';
import { omit } from '@shared/util/omit';

import { MediaLibraryGateway } from './media-library.gateway';

import type { MediaFill, MediaZip } from '@saha-textile/contracts';

/** `making`: a photo has arrived and the image worker is making its versions (R4-8, bar 2). */
export type UploadState = 'waiting' | 'uploading' | 'making' | 'done' | 'failed';

/** One file in the upload tray (B08, B20). */
export interface UploadJob {
	id: string;
	/** The name it was picked with. */
	name: string;
	/** The name Media gave it: “(1)” when keeping both (B14). */
	savedAs: string | null;
	bytes: number;
	sent: number;
	contentType: string;
	folderId: string | null;
	state: UploadState;
	error: string | null;
	assetId: string | null;
	startedAt: number | null;
	/** A big upload in parts: its id at Spaces, so it can carry on (S11). */
	uploadId: string | null;
	/** The line dropped; the part is tried again shortly (B15). */
	paused: boolean;
	/** A photo: after the upload, its versions are made before it is done. */
	photo: boolean;
}

/** A big upload cut off by a closed tab (B16): enough to carry on once the same file is chosen. */
export interface CutOffUpload {
	assetId: string;
	uploadId: string;
	name: string;
	bytes: number;
	lastModified: number;
	folderId: string | null;
	/** About how much had arrived. */
	sent: number;
}

/** Where cut-off uploads are remembered in this browser (S11); nothing else is kept there. */
export const RESUME_KEY = 'saha-textile.media.resume';
/** A part that fails is tried again after this long (B15), this many times. */
export const PART_RETRY_MS = 5000;
export const PART_RETRIES = 3;

/** What the page hands over once the popups are answered. */
export interface UploadRequest {
	file: File;
	name: string;
	contentType: string;
	folderId: string | null;
	sha256: string | null;
	/** A photo (media step 2): its decoded size and the versions to make. */
	photo?: { width: number; height: number; versions: { profileKey: string; fill: MediaFill }[] };
}

/** How often a photo's versions are checked on, and for how long, before the tray says to look later. */
export const MAKING_POLL_MS = 2000;
/** The tray asks about this many photos per call while their versions are made. */
export const VERSIONS_STATUS_PER_CALL = 1000;
export const MAKING_GIVE_UP_MS = 10 * 60_000;
/** A profile brought up to date can hold thousands of photos: the tray follows it for up to two hours. */
const REFRESH_GIVE_UP_MS = 2 * 60 * 60 * 1000;

/** One Replace's three steps (S7, C08): upload, making versions, switching pages. */
export interface ReplaceRun {
	fileId: string;
	name: string;
	step: 'uploading' | 'making' | 'done' | 'failed';
	sent: number;
	bytes: number;
	/** Sizes made and in all, as the image worker counts them. */
	made: number;
	total: number;
	/** Places that show the photo: they switch together when it is in place. */
	places: number;
	error: string | null;
}

/** A bulk change in the tray (A48): its words, its icon, and real counts from the API's answers. */
export interface MediaOperation {
	id: string;
	label: string;
	icon: string;
	done: number;
	total: number;
	/** How far it is, in words of its own ("7,46,000 of 12,40,318 rows"); "3 of 8" when absent. */
	count?: string;
	/** `waits`: it goes on once the person has done something; its `note` or `error` says what. */
	state: 'running' | 'done' | 'failed' | 'waits';
	error: string | null;
	/** The icon tile's colour class (a .zip's is `k-zip`); `k-other` when absent. */
	kind?: string;
	/** The step's words while it runs (“Adding files”); “Working” when absent. */
	phase?: string;
	/** A line under the row, such as a ready .zip's size and how long its link works. */
	note?: string;
	/** One link on the row: Cancel while a .zip is made, Download once it is ready. */
	action?: { label: string; run: () => void };
	/** A .zip's size: the floating box shows it beside the files (A30, A30B). */
	bytes?: number;
}

/** A .zip is followed this long at most; its row then says it is still being made on the server. */
export const ZIP_GIVE_UP_MS = 6 * 60 * 60_000;

/** A change that ends sooner than this shows no bar at all (A49): a bar that flashes is flicker. */
export const OPERATION_BAR_AFTER_MS = 300;

/** Uploads at once: enough to fill a line, few enough that each shows steady progress. */
export const UPLOADS_AT_ONCE = 3;
/** The tray's numbers update at most this often per file, so a fast line does not redraw the page constantly. */
const PROGRESS_EVERY_MS = 200;
/** The lists refresh this long after the last finished file, so a big batch refreshes once, not per file. */
const REFRESH_AFTER_MS = 800;

interface Running {
	file: File;
	sha256: string | null;
	reservationId: string | null;
	request: XMLHttpRequest | null;
	uploadId: string | null;
	partBytes: number;
	/** Carry on: ask Spaces which parts it already has. */
	resume: boolean;
	photo: UploadRequest['photo'] | null;
}

/**
 * The Media page's uploads (step 1.5e). App-wide, so moving around the admin never stops them
 * (B08): each file is named in its folder by the API, sent straight to Spaces with real progress,
 * then finished. A batch runs under one storage approval, released when its last file settles.
 * Closing or reloading the tab while files are sending gets the browser's own warning (S4, B09).
 */
@Injectable({ providedIn: 'root' })
export class MediaUploads {
	private readonly gateway = inject(MediaLibraryGateway);
	private readonly queries = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);
	private readonly errors = inject(ErrorService);
	/** Toasts for a ready .zip; optional, so pages and tests without the toast service still work. */
	private readonly toastr = inject(ToastrService, { optional: true });

	readonly jobs = signal<readonly UploadJob[]>([]);
	readonly operations = signal<readonly MediaOperation[]>([]);
	readonly runningOperations = computed(() => this.operations().filter((op) => op.state === 'running'));
	readonly active = computed(() => this.jobs().filter((job) => job.state === 'waiting' || job.state === 'uploading'));
	readonly doneCount = computed(() => this.jobs().filter((job) => job.state === 'done').length);
	readonly failedCount = computed(() => this.jobs().filter((job) => job.state === 'failed').length);
	/** Files that finished under another name than they were picked with (B14). */
	readonly renamed = new Subject<UploadJob>();

	private readonly running = new Map<string, Running>();
	private refreshTimer: ReturnType<typeof setTimeout> | null = null;
	private counter = 0;

	constructor() {
		const warn = (event: BeforeUnloadEvent) => {
			if (!this.active().length) return;
			event.preventDefault();
			// Older browsers show their own box only when this is set; its words cannot be changed.
			event.returnValue = '';
		};
		// Never-run guard removed: the admin runs only in a browser (it has no server build).
		window.addEventListener('beforeunload', warn);
		inject(DestroyRef).onDestroy(() => window.removeEventListener('beforeunload', warn));
	}

	/** Queues files; `reservationId` is the storage approval the whole batch runs under (B18). */
	add(requests: readonly UploadRequest[], reservationId: string | null): void {
		const added: UploadJob[] = requests.map((request) => {
			this.counter += 1;
			const id = `upl_${Date.now().toString(36)}_${this.counter}`;
			this.running.set(id, {
				file: request.file,
				sha256: request.sha256,
				reservationId,
				request: null,
				uploadId: null,
				partBytes: MULTIPART_PART_BYTES,
				resume: false,
				photo: request.photo ?? null,
			});
			return {
				id,
				name: request.name,
				savedAs: null,
				bytes: request.file.size,
				sent: 0,
				contentType: request.contentType,
				folderId: request.folderId,
				state: 'waiting',
				error: null,
				assetId: null,
				startedAt: null,
				uploadId: null,
				paused: false,
				photo: !!request.photo,
			};
		});
		if (!added.length) {
			if (reservationId) void this.release(reservationId);
			return;
		}
		this.jobs.update((jobs) => [...jobs, ...added]);
		this.pump();
	}

	/** Tries a failed file again: a big one carries on; a small one starts again, its record dropped first. */
	retry(id: string): void {
		const job = this.find(id);
		if (!job || job.state !== 'failed') return;
		const held = this.running.get(id);
		if (held?.uploadId && job.assetId) {
			held.resume = true;
			this.patch(id, { state: 'waiting', error: null, paused: false });
			this.pump();
			return;
		}
		if (job.assetId) void this.forget(job.assetId);
		this.patch(id, { state: 'waiting', error: null, sent: 0, assetId: null, startedAt: null });
		this.pump();
	}

	/**
	 * Runs a bulk change part by part, counting as the API answers (A48). It appears in the tray only
	 * if it is still running after 0.3 s (A49). Answers what each part answered; throws the first refusal.
	 */
	async operation<T>(
		label: string,
		icon: string,
		parts: readonly number[],
		run: (index: number) => Promise<T>,
	): Promise<T[]> {
		this.counter += 1;
		const id = `op_${this.counter}`;
		const total = parts.reduce((sum, size) => sum + size, 0);
		let shown = false;
		let done = 0;
		const show = setTimeout(() => {
			shown = true;
			this.operations.update((ops) => [...ops, { id, label, icon, done, total, state: 'running', error: null }]);
		}, OPERATION_BAR_AFTER_MS);
		const patch = (changes: Partial<MediaOperation>) =>
			shown && this.operations.update((ops) => ops.map((op) => (op.id === id ? { ...op, ...changes } : op)));
		const answers: T[] = [];
		try {
			for (const [index, size] of parts.entries()) {
				answers.push(await run(index));
				done += size;
				patch({ done });
			}
			patch({ state: 'done' });
			return answers;
		} catch (error) {
			patch({
				state: 'failed',
				error: this.errors.getClientErrorMessage(error, 'fm_action_failed'),
			});
			throw error;
		} finally {
			clearTimeout(show);
		}
	}

	/**
	 * Versions being made after Reprocess (R4-8, A48): one tray row counting the photos whose new versions are done,
	 * from the image worker's real state, checked every couple of seconds. It stops waiting after ten minutes; the
	 * Media page's rows keep showing each photo's own state.
	 */
	watchVersions(label: string, fileIds: readonly string[]): void {
		if (!fileIds.length) return;
		this.counter += 1;
		const id = `op_${this.counter}`;
		const total = fileIds.length;
		this.operations.update((ops) => [
			...ops,
			{ id, label, icon: 'ri-refresh-line', done: 0, total, state: 'running', error: null },
		]);
		const patch = (changes: Partial<MediaOperation>) =>
			this.operations.update((ops) => ops.map((op) => (op.id === id ? { ...op, ...changes } : op)));
		const parts: string[][] = [];
		for (let at = 0; at < fileIds.length; at += VERSIONS_STATUS_PER_CALL)
			parts.push(fileIds.slice(at, at + VERSIONS_STATUS_PER_CALL));
		void (async () => {
			const started = Date.now();
			while (Date.now() - started < MAKING_GIVE_UP_MS) {
				await new Promise((resolve) => setTimeout(resolve, MAKING_POLL_MS));
				const answers = await Promise.all(
					parts.map((part) => lastValueFrom(this.gateway.versionsStatus(part)).catch(() => null)),
				);
				if (answers.some((answer) => !answer)) continue;
				const making = answers.reduce((sum, answer) => sum + (answer?.making ?? 0), 0);
				const failed = answers.reduce((sum, answer) => sum + (answer?.failed ?? 0), 0);
				patch({ done: total - making });
				if (making > 0) continue;
				void this.queries.invalidateQueries({ queryKey: MEDIA_LIBRARY_KEY });
				patch(
					failed
						? {
								state: 'failed',
								error: translateCount(this.transloco, 'fm_versions_failed_photos', failed),
							}
						: { state: 'done' },
				);
				return;
			}
			patch({ state: 'done' });
		})();
	}

	/**
	 * A .zip being made (media step 5, A30, A48): one tray row with the worker's real counts and Cancel. When it is
	 * ready the download starts by itself, a toast says so, and the row keeps Download for the 24 hours its link works.
	 *
	 * Cancel is the person's last word: once the API has taken it, the row goes and nothing downloads, also when the
	 * worker finished the .zip before the cancel landed (the API then answers it as ready and keeps it its 24 hours).
	 * A cancel that does not reach the API leaves the row and its Cancel as they were.
	 */
	watchZip(zip: MediaZip): void {
		const id = `zip_${zip.id}`;
		if (this.operations().some((op) => op.id === id)) return;
		const words = (key: string, params: Record<string, unknown> = {}) =>
			this.transloco.translate(key, { name: zip.name, ...params });
		const tray = (changes: Partial<MediaOperation>) =>
			this.operations.update((ops) => ops.map((op) => (op.id === id ? { ...op, ...changes } : op)));
		const leave = () => this.operations.update((ops) => ops.filter((op) => op.id !== id));
		/** A cancel on its way to the API: whether the API took it. One at a time; one that failed can be asked again. */
		let cancelling: Promise<boolean> | null = null;
		const cancel = (): void => {
			cancelling ??= lastValueFrom(this.gateway.cancelZip(zip.id)).then(
				() => {
					leave();
					return true;
				},
				() => {
					cancelling = null;
					return false;
				},
			);
		};
		this.operations.update((ops) => [
			...ops,
			{
				id,
				label: zip.name,
				icon: 'ri-file-zip-line',
				kind: 'k-zip',
				phase: 'fm_zip_adding',
				done: zip.files.done,
				total: zip.files.total,
				bytes: zip.bytes.total,
				state: 'running',
				error: null,
				action: { label: 'cancel', run: cancel },
			},
		]);
		void (async () => {
			const started = Date.now();
			while (Date.now() - started < ZIP_GIVE_UP_MS) {
				await new Promise((resolve) => setTimeout(resolve, MAKING_POLL_MS));
				const now = await lastValueFrom(this.gateway.zip(zip.id)).catch(() => null);
				// A cancel asked for meanwhile decides first: once the API took it, this answer (even "ready") is not
				// acted on; if it failed, the answer counts as usual.
				if (cancelling && (await cancelling)) return;
				if (!now) continue;
				tray({ done: now.files.done, total: now.files.total, bytes: now.bytes.total });
				if (now.state === 'adding') continue;
				if (now.state === 'ready') {
					const save = () => void this.saveZip(zip.id);
					tray({
						state: 'done',
						label: words('fm_zip_ready'),
						note: words('fm_zip_ready_note', {
							size: formatBytes(now.bytes.total, this.transloco.getActiveLang()),
						}),
						action: { label: 'fm_download', run: save },
					});
					save();
				} else if (now.state === 'cancelled') {
					leave();
				} else {
					// The failed row loses its Cancel button.
					this.operations.update((ops) =>
						ops.map((op) =>
							op.id === id
								? { ...omit(op, 'action'), state: 'failed', error: words('fm_zip_failed') }
								: op,
						),
					);
				}
				return;
			}
		})();
	}

	/** A row that is kept elsewhere (a file that is brought in), in the place of the one it had before. */
	putOperation(row: MediaOperation): void {
		const stands = this.operations().some((op) => op.id === row.id);
		this.operations.update((ops) => (stands ? ops.map((op) => (op.id === row.id ? row : op)) : [...ops, row]));
	}

	/** Dismiss on a ready .zip's box (A30B): only that one leaves; its link keeps working for the 24 hours. */
	dismissOperation(id: string): void {
		this.operations.update((ops) => ops.filter((op) => op.id !== id));
	}

	/** The person's own .zip files still being made, followed again after a reload (A48). */
	async resumeZips(): Promise<void> {
		const answer = await lastValueFrom(this.gateway.zips()).catch(() => null);
		for (const zip of answer?.zips ?? []) if (zip.state === 'adding') this.watchZip(zip);
	}

	/** Starts saving a ready .zip from a fresh five-minute link, under its own name. */
	private async saveZip(zipId: string): Promise<void> {
		const link = await lastValueFrom(this.gateway.zipLink(zipId)).catch(() => null);
		if (!link) {
			this.toastr?.error(this.transloco.translate('fm_zip_link_gone'));
			return;
		}
		const anchor = document.createElement('a');
		anchor.href = link.url;
		anchor.rel = 'noopener';
		document.body.appendChild(anchor);
		anchor.click();
		anchor.remove();
	}

	/** Replaces under way (S7, C08), by file id: their three steps, for the progress popup. */
	readonly replaces = signal<ReadonlyMap<string, ReplaceRun>>(new Map());

	/**
	 * Replace a photo (S7, C08): the new photo uploads beside the old one, its versions are made by the image worker,
	 * then every page using the photo switches to it at once. The popup and the tray follow the three steps; the
	 * website keeps the old photo until the last one. A failure leaves the old photo in place and says why.
	 */
	async replacePhoto(input: {
		fileId: string;
		name: string;
		file: Blob;
		request: Parameters<MediaLibraryGateway['startReplace']>[1];
	}): Promise<void> {
		const { fileId } = input;
		const opId = `rp_${fileId}`;
		const words = (key: string, params: Record<string, unknown> = {}) =>
			this.transloco.translate(key, { name: input.name, ...params });
		const run = (changes: Partial<ReplaceRun>) => {
			const next = new Map(this.replaces());
			const before = next.get(fileId) ?? {
				fileId,
				name: input.name,
				step: 'uploading',
				sent: 0,
				bytes: input.file.size,
				made: 0,
				total: 0,
				places: 0,
				error: null,
			};
			next.set(fileId, { ...before, ...changes });
			this.replaces.set(next);
		};
		const tray = (changes: Partial<MediaOperation>) =>
			this.operations.update((ops) => ops.map((op) => (op.id === opId ? { ...op, ...changes } : op)));
		run({ step: 'uploading', sent: 0, error: null });
		this.operations.update((ops) => [
			...ops.filter((op) => op.id !== opId),
			{
				id: opId,
				label: words('fm_rp_step_uploading'),
				icon: 'ri-swap-line',
				done: 0,
				total: 3,
				state: 'running',
				error: null,
			},
		]);
		const fail = (error: unknown, said?: string) => {
			const message = said ?? this.errors.getClientErrorMessage(error, 'fm_action_failed');
			run({ step: 'failed', error: message });
			tray({ state: 'failed', error: message });
		};
		try {
			const upload = await lastValueFrom(this.gateway.startReplace(fileId, input.request));
			try {
				await this.put(upload.uploadUrl, upload.headers, input.file, (sent) => run({ sent }));
			} catch (error) {
				await lastValueFrom(this.gateway.cancelReplace(fileId)).catch(() => undefined);
				throw error;
			}
			run({ step: 'making', sent: input.file.size });
			tray({ done: 1, label: words('fm_rp_step_making') });
			const queued = await lastValueFrom(this.gateway.finishReplace(fileId));
			run({ places: queued.places });
		} catch (error) {
			fail(error);
			return;
		}
		const started = Date.now();
		while (Date.now() - started < MAKING_GIVE_UP_MS) {
			await new Promise((resolve) => setTimeout(resolve, MAKING_POLL_MS));
			const status = await lastValueFrom(this.gateway.replaceStatus(fileId)).catch(() => null);
			if (!status) continue;
			// A count of 0 means the worker has not planned the sizes yet; the last real count stays.
			run({ ...(status.total ? { made: status.made, total: status.total } : {}), places: status.places });
			if (status.phase === 'failed') {
				fail(null, words('fm_rp_failed_reason', { reason: status.error ?? '' }));
				await lastValueFrom(this.gateway.cancelReplace(fileId)).catch(() => undefined);
				return;
			}
			if (status.phase === 'done') {
				run({ step: 'done' });
				tray({ done: 3, state: 'done', label: words('fm_rp_step_done') });
				void this.queries.invalidateQueries({ queryKey: MEDIA_LIBRARY_KEY });
				return;
			}
		}
		run({ step: 'done' });
		tray({ done: 3, state: 'done' });
	}

	/**
	 * A new focal point (S10, C06): saved, then the photo's Crop versions are remade around it by the image worker; one
	 * tray row follows it to the end. A photo with no Crop version only keeps the point (nothing to follow). Throws
	 * the API's refusal.
	 */
	async refocus(fileId: string, name: string, focal: { x: number; y: number } | null): Promise<boolean> {
		// A refusal (versions still being made, a Replace under way) is the caller's to say.
		const status = await lastValueFrom(this.gateway.setFocal(fileId, focal));
		if (status.phase === 'done') return true;
		return this.followRemake(fileId, name, {
			id: `fp_${fileId}`,
			icon: 'ri-focus-3-line',
			label: 'fm_focal_tray',
			done: 'fm_focal_tray_done',
		});
	}

	/**
	 * A new web file name (R5-6, media step 3d) was saved: the worker makes every file again under it, like a Replace.
	 * The tray follows it until the new files are in place.
	 */
	followRename(fileId: string, name: string): Promise<boolean> {
		return this.followRemake(fileId, name, {
			id: `fn_${fileId}`,
			icon: 'ri-text',
			label: 'fm_rename_files_tray',
			done: 'fm_rename_files_tray_done',
		});
	}

	/**
	 * “Bring older versions up to date” (F02, media step 3e): one tray row counts the photos as the worker finishes
	 * them (“230 of 612 photos”), from the runs still under way.
	 */
	async followRefresh(
		name: string,
		total: number,
		poll: () => Promise<{ running: number; failed: number }>,
	): Promise<void> {
		const id = `pr_${name}`;
		const words = (key: string, params: Record<string, unknown> = {}) =>
			this.transloco.translate(key, { name, ...params });
		this.operations.update((ops) => [
			...ops.filter((op) => op.id !== id),
			{
				id,
				label: words('profile_refresh_tray'),
				icon: 'ri-refresh-line',
				done: 0,
				total,
				state: 'running',
				error: null,
			},
		]);
		const tray = (changes: Partial<MediaOperation>) =>
			this.operations.update((ops) => ops.map((op) => (op.id === id ? { ...op, ...changes } : op)));
		const started = Date.now();
		while (Date.now() - started < REFRESH_GIVE_UP_MS) {
			await new Promise((resolve) => setTimeout(resolve, MAKING_POLL_MS));
			const now = await poll().catch(() => null);
			if (!now) continue;
			tray({ done: Math.max(0, total - now.running) });
			if (now.running === 0) {
				tray(
					now.failed
						? { state: 'failed', error: words('profile_refresh_failed', { count: now.failed }) }
						: { state: 'done', label: words('profile_refresh_tray_done') },
				);
				void this.queries.invalidateQueries({ queryKey: MEDIA_LIBRARY_KEY });
				return;
			}
		}
		tray({ state: 'done' });
	}

	/** One tray row that follows the worker remaking a photo's files on its own original (focal point, new name). */
	private async followRemake(
		fileId: string,
		name: string,
		row: { id: string; icon: string; label: string; done: string },
	): Promise<boolean> {
		const words = (key: string, params: Record<string, unknown> = {}) =>
			this.transloco.translate(key, { name, ...params });
		this.operations.update((ops) => [
			...ops.filter((op) => op.id !== row.id),
			{
				id: row.id,
				label: words(row.label),
				icon: row.icon,
				done: 0,
				total: 1,
				state: 'running',
				error: null,
			},
		]);
		const tray = (changes: Partial<MediaOperation>) =>
			this.operations.update((ops) => ops.map((op) => (op.id === row.id ? { ...op, ...changes } : op)));
		const started = Date.now();
		while (Date.now() - started < MAKING_GIVE_UP_MS) {
			await new Promise((resolve) => setTimeout(resolve, MAKING_POLL_MS));
			const next = await lastValueFrom(this.gateway.replaceStatus(fileId)).catch(() => null);
			if (!next) continue;
			if (next.phase === 'failed') {
				tray({ state: 'failed', error: words('fm_rp_failed_reason', { reason: next.error ?? '' }) });
				await lastValueFrom(this.gateway.cancelReplace(fileId)).catch(() => undefined);
				return false;
			}
			if (next.phase === 'done') {
				tray({ done: 1, state: 'done', label: words(row.done) });
				void this.queries.invalidateQueries({ queryKey: MEDIA_LIBRARY_KEY });
				return true;
			}
		}
		tray({ done: 1, state: 'done' });
		return true;
	}

	/** Clears finished and failed files and changes from the tray; failed uploads leave nothing behind. */
	dismiss(): void {
		this.operations.update((ops) => ops.filter((op) => op.state === 'running'));
		for (const job of this.jobs()) {
			if (job.state === 'failed' && job.assetId) void this.forget(job.assetId, job.uploadId ?? undefined);
			if (job.state === 'done' || job.state === 'failed') this.running.delete(job.id);
		}
		this.jobs.update((jobs) =>
			jobs.filter((job) => job.state === 'waiting' || job.state === 'uploading' || job.state === 'making'),
		);
	}

	/** Upload progress per stored file, for the list's status cell and the folder cards (B06). */
	readonly byAsset = computed(() => {
		const out = new Map<string, UploadJob>();
		for (const job of this.jobs()) if (job.assetId && job.state !== 'done') out.set(job.assetId, job);
		return out;
	});

	private pump(): void {
		const uploading = this.jobs().filter((job) => job.state === 'uploading').length;
		const next = this.jobs()
			.filter((job) => job.state === 'waiting')
			.slice(0, Math.max(0, UPLOADS_AT_ONCE - uploading));
		for (const job of next) void this.run(job.id);
	}

	private async run(id: string): Promise<void> {
		const job = this.find(id);
		const held = this.running.get(id);
		if (!job || !held) return;
		this.patch(id, { state: 'uploading', startedAt: Date.now(), paused: false });
		try {
			let assetId = job.assetId;
			if (assetId && held.uploadId) {
				// Carrying on a big upload: Spaces says which parts it already has.
				await this.sendInParts(id, held, assetId);
			} else {
				const presigned = await lastValueFrom(
					this.gateway.presignFile({
						fileName: job.name,
						contentType: job.contentType,
						byteSize: job.bytes,
						folderId: job.folderId,
						...(held.sha256 ? { sha256: held.sha256 } : {}),
						...(held.reservationId ? { reservationId: held.reservationId } : {}),
						...(held.photo ? held.photo : {}),
					}),
				);
				assetId = presigned.assetId;
				this.patch(id, { assetId, savedAs: presigned.name, sent: 0 });
				this.refreshSoon();
				if (job.bytes >= MULTIPART_FROM_BYTES) await this.sendInParts(id, held, assetId);
				else
					await this.put(
						presigned.uploadUrl,
						presigned.headers,
						held.file,
						(sent) => this.patch(id, { sent }),
						held,
					);
			}
			await lastValueFrom(this.gateway.finalizeFile(assetId, held.uploadId ?? undefined));
			this.unremember(assetId);
			if (held.photo) {
				this.patch(id, { state: 'making', sent: job.bytes, paused: false });
				await this.whileMaking(id, assetId);
			} else this.patch(id, { state: 'done', sent: job.bytes, paused: false });
			const finished = this.find(id);
			if (finished && finished.savedAs && finished.savedAs !== finished.name) this.renamed.next(finished);
		} catch (error) {
			this.patch(id, {
				state: 'failed',
				paused: false,
				error:
					error instanceof SendFailed
						? this.transloco.translate('fm_upload_connection_lost')
						: this.errors.getClientErrorMessage(error, 'fm_action_failed'),
			});
		} finally {
			held.request = null;
			this.refreshSoon();
			this.settle(held.reservationId);
			this.pump();
		}
	}

	/**
	 * A photo's second bar (R4-8): its versions are being made. Checked every couple of seconds until the image
	 * worker says ready or failed; after ten minutes the tray stops waiting and the Media page shows the state.
	 */
	private async whileMaking(id: string, assetId: string): Promise<void> {
		const started = Date.now();
		while (Date.now() - started < MAKING_GIVE_UP_MS) {
			await new Promise((resolve) => setTimeout(resolve, MAKING_POLL_MS));
			const status = await lastValueFrom(this.gateway.photoStatus(assetId)).catch(() => null);
			if (status?.state === 'ready') {
				this.patch(id, { state: 'done' });
				return;
			}
			if (status?.state === 'failed') {
				this.patch(id, {
					state: 'failed',
					error: this.transloco.translate('fm_versions_failed', { reason: status.error ?? '' }),
				});
				return;
			}
		}
		this.patch(id, { state: 'done' });
	}

	/**
	 * A big file (S11) in parts, three at once, each straight to Spaces. A part whose line drops is
	 * tried again after 5 s (B15). The upload is remembered in this browser, so after a reload the
	 * same file carries on from the parts Spaces already has (B16).
	 */
	private async sendInParts(id: string, held: Running, assetId: string): Promise<void> {
		const job = this.find(id);
		if (!job) return;
		if (!held.uploadId) {
			const started = await lastValueFrom(this.gateway.startMultipart(assetId));
			held.uploadId = started.uploadId;
			held.partBytes = started.partBytes;
			this.patch(id, { uploadId: started.uploadId });
		}
		const uploadId = held.uploadId;
		const size = held.partBytes;
		const count = Math.max(1, Math.ceil(held.file.size / size));
		const have = new Set<number>();
		let base = 0;
		if (held.resume) {
			const stored = await lastValueFrom(this.gateway.uploadedParts(assetId, uploadId));
			for (const part of stored.parts) {
				have.add(part.partNumber);
				base += part.size;
			}
		}
		const entry: CutOffUpload = {
			assetId,
			uploadId,
			name: job.name,
			bytes: job.bytes,
			lastModified: held.file.lastModified,
			folderId: job.folderId,
			sent: base,
		};
		this.remember(entry);
		const loaded = new Map<number, number>();
		const sentNow = () => base + [...loaded.values()].reduce((sum, bytes) => sum + bytes, 0);
		const waiting = Array.from({ length: count }, (_, index) => index + 1).filter((part) => !have.has(part));
		const sendPart = async (part: number): Promise<void> => {
			for (let attempt = 0; ; attempt += 1) {
				try {
					const { urls } = await lastValueFrom(
						this.gateway.partUrls(assetId, { uploadId, partNumbers: [part] }),
					);
					const slice = held.file.slice((part - 1) * size, Math.min(part * size, held.file.size));
					await this.put(urls[0]?.url ?? '', {}, slice, (sent) => {
						loaded.set(part, sent);
						this.patch(id, { sent: sentNow() });
					});
					loaded.set(part, slice.size);
					this.patch(id, { sent: sentNow(), paused: false });
					this.remember({ ...entry, sent: sentNow() });
					return;
				} catch (error) {
					loaded.delete(part);
					if (attempt >= PART_RETRIES) throw error;
					this.patch(id, { paused: true });
					await new Promise((settle) => setTimeout(settle, PART_RETRY_MS));
				}
			}
		};
		const lanes = Array.from({ length: Math.min(UPLOADS_AT_ONCE, waiting.length) }, async () => {
			for (let part = waiting.shift(); part !== undefined; part = waiting.shift()) await sendPart(part);
		});
		await Promise.all(lanes);
	}

	/** The bytes go straight to Spaces with the signed headers; never the admin's cookies. */
	private put(
		url: string,
		headers: Record<string, string>,
		body: Blob,
		progress: (sent: number) => void,
		held?: Running,
	): Promise<void> {
		return new Promise((done, failed) => {
			const request = new XMLHttpRequest();
			if (held) held.request = request;
			request.open('PUT', url);
			for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
			let shown = 0;
			request.upload.onprogress = (event) => {
				const now = Date.now();
				if (now - shown < PROGRESS_EVERY_MS && event.loaded < event.total) return;
				shown = now;
				progress(event.loaded);
			};
			request.onload = () =>
				request.status >= 200 && request.status < 300 ? done() : failed(new SendFailed(request.status));
			request.onerror = () => failed(new SendFailed(0));
			request.onabort = () => failed(new SendFailed(0));
			request.send(body);
		});
	}

	/** When every file of a batch has settled, its storage approval is given back. */
	private settle(reservationId: string | null): void {
		if (!reservationId) return;
		const open = this.jobs().some(
			(job) =>
				(job.state === 'waiting' || job.state === 'uploading') &&
				this.running.get(job.id)?.reservationId === reservationId,
		);
		if (!open) void this.release(reservationId);
	}

	private async release(reservationId: string): Promise<void> {
		try {
			await lastValueFrom(this.gateway.releaseHold(reservationId));
		} catch {
			// The hold ends by itself within the hour.
		}
	}

	private async forget(assetId: string, uploadId?: string): Promise<void> {
		this.unremember(assetId);
		try {
			await lastValueFrom(this.gateway.cancelUpload(assetId, uploadId));
		} catch {
			// Already gone, or finished meanwhile.
		}
		this.refreshSoon();
	}

	// --- Cut-off big uploads (S11, B16) ----------------------------------------------------------

	private readonly saved = signal<readonly CutOffUpload[]>(this.readSaved());
	/** Big uploads cut off by a closed or reloaded tab, not running here now. */
	readonly cutOff = computed(() =>
		this.saved().filter((entry) => !this.jobs().some((job) => job.assetId === entry.assetId)),
	);

	/** Carries on with the same file: same name, size and date; anything else is refused. */
	resumeWith(entry: CutOffUpload, file: File): boolean {
		if (file.name !== entry.name || file.size !== entry.bytes || file.lastModified !== entry.lastModified)
			return false;
		this.counter += 1;
		const id = `upl_${Date.now().toString(36)}_${this.counter}`;
		this.running.set(id, {
			file,
			sha256: null,
			reservationId: null,
			request: null,
			uploadId: entry.uploadId,
			partBytes: MULTIPART_PART_BYTES,
			resume: true,
			photo: null,
		});
		this.jobs.update((jobs) => [
			...jobs,
			{
				id,
				name: entry.name,
				savedAs: entry.name,
				bytes: entry.bytes,
				sent: entry.sent,
				contentType: file.type,
				folderId: entry.folderId,
				state: 'waiting',
				error: null,
				assetId: entry.assetId,
				startedAt: null,
				uploadId: entry.uploadId,
				paused: false,
				photo: false,
			},
		]);
		this.pump();
		return true;
	}

	/** Gives up on a cut-off upload: its record and stored parts go. */
	discard(entry: CutOffUpload): void {
		void this.forget(entry.assetId, entry.uploadId);
	}

	private readSaved(): CutOffUpload[] {
		try {
			// Never-run guard removed: the admin runs only in a browser, where localStorage exists (it may still throw).
			const raw = localStorage.getItem(RESUME_KEY);
			const list = raw ? (JSON.parse(raw) as unknown) : [];
			return Array.isArray(list)
				? (list as CutOffUpload[]).filter((entry) => !!entry?.assetId && !!entry.uploadId)
				: [];
		} catch {
			return [];
		}
	}

	private writeSaved(list: readonly CutOffUpload[]): void {
		this.saved.set(list);
		try {
			if (list.length) localStorage.setItem(RESUME_KEY, JSON.stringify(list));
			else localStorage.removeItem(RESUME_KEY);
		} catch {
			// A private window or blocked storage: the upload still runs; only carrying on later is lost.
		}
	}

	private remember(entry: CutOffUpload): void {
		this.writeSaved([...this.saved().filter((row) => row.assetId !== entry.assetId), entry]);
	}

	private unremember(assetId: string): void {
		if (this.saved().some((row) => row.assetId === assetId))
			this.writeSaved(this.saved().filter((row) => row.assetId !== assetId));
	}

	private refreshSoon(): void {
		if (this.refreshTimer) clearTimeout(this.refreshTimer);
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = null;
			void this.queries.invalidateQueries({ queryKey: MEDIA_LIBRARY_KEY });
		}, REFRESH_AFTER_MS);
	}

	private find(id: string): UploadJob | undefined {
		return this.jobs().find((job) => job.id === id);
	}

	private patch(id: string, changes: Partial<UploadJob>): void {
		this.jobs.update((jobs) => jobs.map((job) => (job.id === id ? { ...job, ...changes } : job)));
	}
}

/** The PUT to Spaces did not complete: the connection dropped, or Spaces said no. */
class SendFailed extends Error {
	constructor(readonly status: number) {
		super(`Upload to storage failed (${status})`);
	}
}
