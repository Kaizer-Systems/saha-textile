import { LowerCasePipe, NgTemplateOutlet } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { orderWords } from '@core/orders/order-refusal';
import { ORDERS_KEY } from '@core/orders/orders.gateway';
import { FEATURES_PAGE, mayChangeFeatures } from '@core/orders/tax-invoices-off';
import { apiIssues, openPdf, RupeesPipe, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { askConfirm } from '@features/purchasing/shared/popups';

import { OrderShipEarly } from './order-ship-early';

import type {
	AdminOrderDetail,
	StockOutCloseWrite,
	StockOutNote,
	StockOutNoteView,
	StockOutReason,
	StockOutRowWrite,
} from '@saha-textile/contracts';

type Row = StockOutNoteView['rows'][number];
/** One piece's mark as the screen holds it: what a write sends, less the note's revision. */
export type PieceMark = Omit<StockOutRowWrite, 'revision'>;

/** Picture 1's list of what can be wrong with a piece. */
export const REASONS: readonly StockOutReason[] = ['damaged', 'stained', 'missing', 'wrong_item', 'other'];

/** A refusal that means the screen's copy is old: the notes are read again before the words are shown (OA-05). */
export const NOTE_STALE: readonly string[] = [
	'stock_out_note_changed',
	'stock_out_note_closed',
	'stock_out_note_not_found',
	'stock_out_row_not_found',
	'stock_out_note_not_checked',
	'stock_out_note_has_good_pieces',
	'stock_out_order_not_open',
	'order_changed',
];

/** The server's refusals the card and the invoice pop-up word themselves; anything else is "Couldn't save". */
export const NOTE_ERRORS: Readonly<Record<string, string>> = {
	stock_out_note_changed: 'sn_changed',
	order_changed: 'sn_changed',
	stock_out_note_closed: 'sn_closed_meanwhile',
	stock_out_note_not_found: 'sn_problem_stock_out_note_not_found',
	stock_out_row_not_found: 'sn_problem_stock_out_row_not_found',
	stock_out_note_not_checked: 'sn_problem_stock_out_note_not_checked',
	stock_out_note_has_good_pieces: 'sn_problem_stock_out_note_has_good_pieces',
	stock_out_nothing_to_invoice: 'mi_nothing',
	stock_out_order_not_open: 'sn_problem_stock_out_order_not_open',
	order_held_by_dispute: 'ord_problem_order_held_by_dispute',
	stock_out_swap_no_spare: 'sn_problem_stock_out_swap_no_spare',
	stock_out_swap_made_to_order: 'sn_problem_stock_out_swap_made_to_order',
	order_not_found: 'sn_problem_order_not_found',
	location_out_of_scope: 'ships_from_out_of_scope',
};

/** A row's mark as the note holds it. */
const savedMark = (row: Row): PieceMark => ({
	check: row.check,
	reason: row.reason,
	comment: row.comment,
	photoAssetIds: row.photoAssetIds,
	outcome: row.outcome,
});

/**
 * A mark with a change laid over it: a can't-go piece starts as "Damaged or torn", left out, until staff say otherwise;
 * a piece that is good (or not checked) carries no reason, note, photos or outcome, as the server keeps it.
 */
export function withChange(mark: PieceMark, change: Partial<PieceMark>): PieceMark {
	const next = { ...mark, ...change };
	if (next.check !== 'cant_go')
		return { check: next.check, reason: null, comment: '', photoAssetIds: [], outcome: null };
	return { ...next, reason: next.reason ?? 'damaged', outcome: next.outcome ?? 'leave_out' };
}

/** "Other" waits for its note before it is saved (the server needs one). */
const waitsForNote = (mark: PieceMark): boolean =>
	mark.check === 'cant_go' && mark.reason === 'other' && !mark.comment.trim();

/**
 * The order page's stock-out notes (Order to Invoice brief, pictures 1, 3 and 7, approved 2026-12-22), in place of the
 * Pack list: one card per place the order goes from. Staff print the note, take each piece off the shelf and mark it
 * Good or "Can't go" with what is wrong, a note and photos, and whether another one of the same goes instead. "Make the
 * tax invoice" opens once every piece is marked; a note none of whose pieces can go is closed with nothing to invoice.
 * A note that is invoiced or closed folds to one line, in every status of the order. A table on a wide screen; on a
 * tablet or phone each piece is a small card.
 *
 * Saving (OA-03, audit verdict 23 Dec 2026): what staff choose is shown at once and kept beside the note as read; the
 * saves go to the server one after another, each built when it is sent from the newest note and carrying the newest
 * revision the screen holds (the last answer's, or the last read's). Two quick actions by one person therefore never
 * refuse each other. A refusal because someone else changed the note reads it again and shows it as it now is.
 */
@Component({
	selector: 'app-order-stock-out-notes',
	imports: [
		TranslocoModule,
		RupeesPipe,
		StockQuantityPipe,
		NgTemplateOutlet,
		AdminDatePipe,
		LowerCasePipe,
		RouterLink,
		OrderShipEarly,
	],
	templateUrl: './order-stock-out-notes.html',
})
export class OrderStockOutNotes {
	private readonly http = inject(HttpClient);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly orderId = input.required<string>();
	/** The order as the page read it, for the day its customer asked to wait for. */
	readonly order = input<AdminOrderDetail | null>(null);
	/** The order is being packed, so a note is expected: the card says so while it is read (OA-21). */
	readonly expected = input(false);
	/**
	 * Settings › Features › Tax invoices is off (the order page's read says so): the pieces can still be checked, but
	 * no tax invoice can be made, so each open note says where to switch it on and "Make the tax invoice" waits.
	 */
	readonly invoicesOff = input(false);
	/** The person may switch a feature on, so the note offers the way to the Features page. */
	readonly mayFeatures = computed(() => mayChangeFeatures(this.auth.permissions()));
	readonly FEATURES_PAGE = FEATURES_PAGE;
	/** "Make the tax invoice" on a note every piece of which is marked. */
	readonly makeInvoice = output<StockOutNoteView>();
	readonly REASONS = REASONS;

	private readonly url = computed(
		() => `${runtimeConfig.apiUrl}/admin/orders/${encodeURIComponent(this.orderId())}/stock-out-notes`,
	);
	/** Printing a note and marking its pieces: Order › Check pieces, as the server asks. */
	readonly canCheck = computed(() => this.auth.permissions().includes('order.check'));
	/** Making the tax invoice, or closing a note with nothing to invoice: Order › Make the tax invoice. */
	readonly canInvoice = computed(() => this.auth.permissions().includes('order.invoice'));
	readonly notes = injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'stock-out-notes', this.orderId()],
		queryFn: () => firstValueFrom(this.http.get<StockOutNoteView[]>(this.url())),
		enabled: !!this.orderId(),
	}));
	/** Open notes to check, and invoiced or closed ones folded to one line (picture 3); a cancelled note isn't shown. */
	readonly shown = computed(() => (this.notes.data() ?? []).filter((note) => note.status !== 'cancelled'));
	/** More than one place: each note says its place makes its own tax invoice (picture 7). */
	readonly several = computed(() => this.shown().length > 1);
	readonly busy = signal<string | null>(null);

	/**
	 * What staff chose for a piece and the server has not confirmed in a read yet, by row: shown at once, sent in turn,
	 * and dropped when the notes read after the save carry it (or when the save is refused).
	 */
	readonly marks = signal<Readonly<Record<string, PieceMark>>>({});
	/** A save is waiting or on its way: the invoice and close buttons wait for it. */
	readonly saving = signal(false);
	/** The newest revision an answer gave for each note; the read's own is used when it is newer. */
	private readonly revisions = new Map<string, number>();
	/** Marks the server has saved, waiting for the read that shows them. */
	private readonly saved = new Set<PieceMark>();
	private chain: Promise<void> = Promise.resolve();
	private waiting = 0;

	private async refresh(): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
	}

	/** A refusal in words; one that means the screen's copy is old reads the notes again first. */
	private async refused(error: unknown, noteId: string, fallback: string): Promise<void> {
		const code = apiIssues(error)[0]?.code ?? '';
		if (NOTE_STALE.includes(code)) {
			this.revisions.delete(noteId);
			await this.refresh();
		}
		const own = NOTE_ERRORS[code];
		this.notifier.showError(
			(own ? this.transloco.translate(own) : orderWords(error, this.transloco)) ??
				this.transloco.translate(fallback),
		);
	}

	private noteOf(noteId: string): StockOutNoteView | undefined {
		return (this.notes.data() ?? []).find((note) => note.id === noteId);
	}

	/** A piece as the screen shows it: what staff chose since the last read, else what the note holds. */
	markOf(row: Row): PieceMark {
		return this.marks()[row.rowId] ?? savedMark(row);
	}

	/**
	 * A note at a location the person can only look at (OA-18): the server says so with each note (`mine`), so it
	 * is drawn look-only before any press. An older API copy that sends nothing reads as theirs; the server decides.
	 */
	notMine(note: StockOutNoteView): boolean {
		return note.mine === false;
	}

	/** Whether the person may mark this note's pieces: the permission, and a location they work at. */
	canMark(note: StockOutNoteView): boolean {
		return this.canCheck() && !this.notMine(note);
	}

	private drop(rowId: string): void {
		this.marks.update((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== rowId)));
	}

	/** Staff changed one piece's mark: shown at once, then saved in its turn. */
	choose(noteId: string, rowId: string, change: Partial<PieceMark>): void {
		const row = this.noteOf(noteId)?.rows.find((r) => r.rowId === rowId);
		if (!row) return;
		const next = withChange(this.markOf(row), change);
		this.marks.update((all) => ({ ...all, [rowId]: next }));
		// "Other" stays on the screen until its note is typed; everything chosen meanwhile is kept with it (OA-17).
		if (waitsForNote(next)) return;
		this.waiting += 1;
		this.saving.set(true);
		this.chain = this.chain
			.then(() => this.save(noteId, rowId))
			// Whatever a save met, the next one still takes its turn.
			.catch(() => undefined)
			.then(() => this.saveDone());
	}

	/** One save, built when its turn comes: the row's newest mark over the newest revision the screen holds. */
	private async save(noteId: string, rowId: string): Promise<void> {
		const mark = this.marks()[rowId];
		const note = this.noteOf(noteId);
		// Nothing left to send: an earlier save of this row already carried this mark, or the row has gone.
		if (!mark || !note || this.saved.has(mark) || waitsForNote(mark)) return;
		const write: StockOutRowWrite = {
			...mark,
			revision: Math.max(note.revision, this.revisions.get(noteId) ?? 0),
		};
		try {
			const answer = await firstValueFrom(
				this.http.put<StockOutNote>(
					`${this.url()}/${encodeURIComponent(noteId)}/rows/${encodeURIComponent(rowId)}`,
					write,
				),
			);
			this.revisions.set(noteId, answer.revision);
			this.saved.add(mark);
		} catch (error) {
			// The radios and lists follow the note again, as it is read.
			this.drop(rowId);
			await this.refused(error, noteId, 'sn_failed');
		}
	}

	/** After the last waiting save: the notes are read again, and the marks that read now carries are let go. */
	private async saveDone(): Promise<void> {
		this.waiting -= 1;
		if (this.waiting > 0) return;
		await this.refresh().catch(() => undefined);
		// A mark made while that read was on its way has its own save waiting; it is kept.
		if (this.waiting > 0) return;
		this.marks.update((all) => Object.fromEntries(Object.entries(all).filter(([, mark]) => !this.saved.has(mark))));
		this.saved.clear();
		this.saving.set(false);
	}

	async addPhotos(noteId: string, rowId: string): Promise<void> {
		const before = this.noteOf(noteId)?.rows.find((r) => r.rowId === rowId);
		if (!before) return;
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'damage_photos_pick',
			accept: 'image',
			max: 6,
			already: this.markOf(before).photoAssetIds.length,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (!picked?.length) return;
		// Added to the piece as it is now, not as it was when the file manager opened.
		const row = this.noteOf(noteId)?.rows.find((r) => r.rowId === rowId);
		if (!row) return;
		this.choose(noteId, rowId, {
			check: 'cant_go',
			photoAssetIds: [...this.markOf(row).photoAssetIds, ...picked.map((p) => p.assetId)].slice(0, 6),
		});
	}

	async print(note: StockOutNoteView): Promise<void> {
		this.busy.set(`print:${note.id}`);
		try {
			openPdf(
				await firstValueFrom(
					this.http.get(`${this.url()}/${encodeURIComponent(note.id)}/pdf`, { responseType: 'blob' }),
				),
			);
			// The first print starts the note (the order becomes Processing).
			await this.refresh();
		} catch (error) {
			await this.refused(error, note.id, 'sn_print_failed');
		} finally {
			this.busy.set(null);
		}
	}

	/**
	 * "Close the note: nothing can go" (OS-06): no piece on the note can go, so no invoice is made from it. On an order
	 * with other places their invoices stand and the money for these pieces is held; when no place can send anything
	 * the server says so, and the order is cancelled from Update status.
	 */
	async close(note: StockOutNoteView): Promise<void> {
		const yes = await askConfirm(this.modals, {
			icon: 'ri-close-circle-line',
			title: 'sn_close_title',
			body: 'sn_close_help',
			params: { number: note.number },
			yes: 'sn_close_note',
		});
		if (!yes) return;
		this.busy.set(`close:${note.id}`);
		try {
			const write: StockOutCloseWrite = {
				revision: Math.max(note.revision, this.revisions.get(note.id) ?? 0),
			};
			const done = await firstValueFrom(
				this.http.post<{ nothingToSend: boolean }>(`${this.url()}/${encodeURIComponent(note.id)}/close`, write),
			);
			await this.refresh();
			if (done.nothingToSend) this.notifier.showWarning(this.transloco.translate('sn_nothing_to_send'));
			else this.notifier.showSuccess(this.transloco.translate('sn_closed_done'));
		} catch (error) {
			await this.refused(error, note.id, 'sn_failed');
		} finally {
			this.busy.set(null);
		}
	}

	/** An invoiced or closed note's pieces that couldn't go: "Cream Kalamkari Print Saree, “Tear near border”". */
	leftWords(note: StockOutNoteView): string {
		return note.rows
			.filter((row) => row.check === 'cant_go')
			.map((row) => (row.comment ? `${row.title}, “${row.comment}”` : row.title))
			.join('; ');
	}

	/** "3 pieces", "1 piece". */
	pieces(note: StockOutNoteView): number {
		return note.rows.reduce((sum, row) => sum + row.quantity, 0);
	}
}
