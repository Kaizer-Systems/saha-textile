import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList, moveItemInArray } from '@angular/cdk/drag-drop';
import { Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { EMPTY, type Observable, Subject, catchError, concatMap, tap } from 'rxjs';

import { STORE_GO_LIVE_WORDS, goLiveToast } from '@core/catalog/go-live-report';
import { injectMissingLanguage, keepMissing } from '@core/i18n/missing-language';
import { AuthStore } from '@core/state/auth.store';
import { displayPhone } from '@core/stores/store-hours';
import {
	STORE_LOCATIONS_KEY,
	StoreLocationGateway,
	injectStoreLocationsQuery,
} from '@core/stores/store-location.gateway';
import { ITableClickedAction } from '@data-access/interfaces/table.interface';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { MissingLanguageNotice } from '@shared/ui/missing-language-notice/missing-language-notice';
import { DeleteModal } from '@shared/ui/modal/delete-modal/delete-modal';

import type { AdminStoreLocationRow } from '@saha-textile/contracts';

/**
 * Settings › Stores: every store in the order Contact Us shows them. Rows are dragged by their
 * handle, or moved with the arrow buttons on a phone or from the keyboard; each move saves at once.
 */
@Component({
	selector: 'app-stores-settings',
	templateUrl: './stores.html',
	styleUrls: ['./stores.scss'],
	imports: [
		MissingLanguageNotice,
		PageWrapper,
		RouterLink,
		TranslocoModule,
		HasPermissionDirective,
		CdkDropList,
		CdkDrag,
		CdkDragHandle,
		DeleteModal,
	],
})
export class StoresSettings {
	private readonly gateway = inject(StoreLocationGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	private readonly query = injectStoreLocationsQuery();
	/** The rows as shown; a drag moves them here first, so the list never jumps back while saving. */
	readonly rows = signal<AdminStoreLocationRow[]>([]);
	/** Opened from Settings › Languages: only stores still missing one language's text. */
	readonly missingLanguage = injectMissingLanguage('stores');
	private readonly saved = computed(() =>
		keepMissing(this.query.data() ?? [], this.missingLanguage.ids(), (row) => row.store.id),
	);
	readonly loading = computed(() => this.query.isPending());
	readonly canEdit = computed(() => this.auth.permissions().includes('setting.edit'));

	/** The orders to save: one after the other, so each is made from what the one before it left. */
	private readonly orders = new Subject<{ ids: string[]; expectedIds: string[] }>();

	constructor() {
		effect(() => this.rows.set(this.saved()));
		this.orders.pipe(concatMap(({ ids, expectedIds }) => this.saveOrder(ids, expectedIds))).subscribe();
	}

	name(row: AdminStoreLocationRow): string {
		return row.store.name['en'] ?? row.store.id;
	}

	/** The phone as a card shows it, or a dash while it is not known. */
	phone(row: AdminStoreLocationRow): string {
		return row.store.phone ? displayPhone(row.store.phone) : '—';
	}

	/** Languages still missing, for the badge: none, or how many fields in which language. */
	missing(row: AdminStoreLocationRow): number {
		return row.gaps.length;
	}

	drop(event: CdkDragDrop<AdminStoreLocationRow[]>) {
		this.move(event.previousIndex, event.currentIndex);
	}

	move(from: number, to: number) {
		if (from === to || to < 0 || to >= this.rows().length) return;
		const shown = this.rows();
		const next = [...shown];
		moveItemInArray(next, from, to);
		this.rows.set(next);
		const idsOf = (rows: readonly AdminStoreLocationRow[]) => rows.map((row) => row.store.id);
		this.orders.next({ ids: idsOf(next), expectedIds: idsOf(shown) });
	}

	private saveOrder(ids: string[], expectedIds: string[]): Observable<unknown> {
		return this.gateway.reorder(ids, expectedIds).pipe(
			tap(() => {
				this.notifier.showSuccess(this.transloco.translate('store_order_saved'));
				void this.queryClient.invalidateQueries({ queryKey: STORE_LOCATIONS_KEY });
			}),
			catchError(() => {
				this.rows.set(this.saved());
				return EMPTY;
			}),
		);
	}

	toggle(row: AdminStoreLocationRow, event: Event) {
		const input = event.target as HTMLInputElement;
		this.gateway.setActive(row.store.id, input.checked).subscribe((result) => {
			input.checked = result.active;
			if (input.checked !== row.store.active || result.gaps.length) {
				goLiveToast(
					{ live: result.active, gaps: result.gaps },
					this.notifier,
					(key) => this.transloco.translate(key),
					STORE_GO_LIVE_WORDS,
				);
			}
			void this.queryClient.invalidateQueries({ queryKey: STORE_LOCATIONS_KEY });
		});
	}

	/** After the delete modal, which was opened with the store's row. */
	removeFromModal(action: ITableClickedAction) {
		this.remove(action.data as AdminStoreLocationRow);
	}

	remove(row: AdminStoreLocationRow) {
		this.gateway.remove(row.store.id).subscribe(() => {
			this.notifier.showSuccess(this.transloco.translate('store_deleted'));
			void this.queryClient.invalidateQueries({ queryKey: STORE_LOCATIONS_KEY });
		});
	}
}
