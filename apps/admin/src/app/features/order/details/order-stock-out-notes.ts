import { NgTemplateOutlet } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { ORDERS_KEY } from '@core/orders/orders.gateway';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { openPdf, RupeesPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';

import type { StockOutNoteView, StockOutReason, StockOutRowWrite } from '@saha-textile/contracts';

type Row = StockOutNoteView['rows'][number];

/** Picture 1's list of what can be wrong with a piece. */
export const REASONS: readonly StockOutReason[] = ['damaged', 'stained', 'missing', 'wrong_item', 'other'];

/** The server's refusals the card words itself; anything else is "Couldn't save". */
const ERRORS: Record<string, string> = {
	stock_out_note_changed: 'sn_changed',
	location_out_of_scope: 'ships_from_out_of_scope',
	stock_out_note_closed: 'sn_changed',
};

/**
 * The order page's stock-out notes (Order to Invoice brief, pictures 1 and 7, approved 2026-12-22), in place of the Pack
 * list: one card per place the order goes from. Staff print the note, take each piece off the shelf and mark it Good or
 * "Can't go" with what is wrong, a note and photos, and whether another one of the same goes instead. "Make the tax
 * invoice" opens once every piece is marked. A table on a wide screen; on a tablet or phone each piece is a small card.
 */
@Component({
	selector: 'app-order-stock-out-notes',
	imports: [TranslocoModule, FormsModule, RupeesPipe, NgTemplateOutlet, AdminDatePipe],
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
	/** "Make the tax invoice" on a note every piece of which is marked. */
	readonly makeInvoice = output<StockOutNoteView>();
	readonly REASONS = REASONS;

	private readonly url = computed(
		() => `${runtimeConfig.apiUrl}/admin/orders/${encodeURIComponent(this.orderId())}/stock-out-notes`,
	);
	readonly canCheck = computed(() => this.auth.permissions().includes('order.update'));
	readonly notes = injectQuery(() => ({
		queryKey: [...ORDERS_KEY, 'stock-out-notes', this.orderId()],
		queryFn: () => firstValueFrom(this.http.get<StockOutNoteView[]>(this.url())),
		enabled: !!this.orderId(),
	}));
	/** Open notes to check, and invoiced ones folded to one line (picture 3); a cancelled note isn't shown. */
	readonly shown = computed(() => (this.notes.data() ?? []).filter((note) => note.status !== 'cancelled'));
	/** More than one place: each note says its place makes its own tax invoice (picture 7). */
	readonly several = computed(() => (this.notes.data() ?? []).length > 1);
	readonly busy = signal<string | null>(null);

	private async refresh(): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
	}

	private failed(error: unknown): void {
		const code = (error as { error?: { error?: { message?: string } } }).error?.error?.message ?? '';
		this.notifier.showError(this.transloco.translate(ERRORS[code] ?? 'sn_failed'));
	}

	/** Saves one piece's mark over the note as last read. */
	async mark(note: StockOutNoteView, row: Row, change: Partial<StockOutRowWrite>): Promise<void> {
		const write: StockOutRowWrite = {
			check: row.check,
			reason: row.reason,
			comment: row.comment,
			photoAssetIds: row.photoAssetIds,
			outcome: row.outcome,
			revision: note.revision,
			...change,
		};
		// A can't-go piece starts as "Damaged or torn", left out, until staff say otherwise.
		if (write.check === 'cant_go') {
			write.reason ??= 'damaged';
			write.outcome ??= 'leave_out';
		}
		// "Other" waits for its note before it is saved (the server needs one).
		if (write.check === 'cant_go' && write.reason === 'other' && !write.comment.trim()) {
			this.drafts.update((all) => ({ ...all, [row.rowId]: write }));
			return;
		}
		this.busy.set(row.rowId);
		try {
			await firstValueFrom(
				this.http.put(
					`${this.url()}/${encodeURIComponent(note.id)}/rows/${encodeURIComponent(row.rowId)}`,
					write,
				),
			);
			this.drafts.update((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== row.rowId)));
			await this.refresh();
		} catch (error) {
			this.failed(error);
		} finally {
			this.busy.set(null);
		}
	}

	/** A piece marked "Other" before its note is typed: shown as chosen, saved with the note. */
	readonly drafts = signal<Record<string, StockOutRowWrite>>({});
	reasonOf(row: Row): StockOutReason | null {
		return this.drafts()[row.rowId]?.reason ?? row.reason;
	}

	async addPhotos(note: StockOutNoteView, row: Row): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'damage_photos_pick',
			accept: 'image',
			max: 6,
			already: row.photoAssetIds.length,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (!picked?.length) return;
		await this.mark(note, row, {
			photoAssetIds: [...row.photoAssetIds, ...picked.map((p) => p.assetId)].slice(0, 6),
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
			await this.refresh();
		} catch (error) {
			this.failed(error);
		} finally {
			this.busy.set(null);
		}
	}

	/** An invoiced note's pieces that couldn't go: "Cream Kalamkari Print Saree, “Tear near border”". */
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
