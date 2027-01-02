import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { statusClass, statusKey, tableAmount } from '@core/gift-cards/gift-card-words';
import { GIFT_CARD_KEYS, GiftCardsGateway, injectGiftCardList } from '@core/gift-cards/gift-cards.gateway';
import { everyRow } from '@core/lists/every-row';
import { rupees, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { Pagination } from '@shared/ui/pagination/pagination';

import { PromoCardPopup } from './promo-card-popup';

import type { AdminGiftCardFilter, AdminGiftCardRow } from '@saha-textile/contracts';

/** The chips, in the picture's order (brief A1). */
export const FILTERS: readonly AdminGiftCardFilter[] = [
	'all',
	'not_added',
	'active',
	'expiring_soon',
	'used_up',
	'expired',
	'blocked',
];

/**
 * Customers › Gift cards (brief A1, approved 7 Dec 2026): money owed on cards (equal to the ledger), what lapses
 * within 30 days, what lapsed this year and what sold this month; status chips with counts; Issue a promotional card
 * (only "Issue promotional gift cards"); codes always masked, who bought it, who holds it, what is left and until when.
 */
@Component({
	selector: 'app-gift-cards-list',
	templateUrl: './gift-cards-list.html',
	imports: [TranslocoModule, NgTemplateOutlet, PageWrapper, Pagination, ExportMenu],
})
export class GiftCardsList {
	private readonly router = inject(Router);
	/** Shown inside Products › Gift card's Sold cards tab (the route says so). */
	readonly inTab = inject(ActivatedRoute).snapshot.data['inTab'] === true;
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly gateway = inject(GiftCardsGateway);

	readonly filters = FILTERS;
	readonly filter = signal<AdminGiftCardFilter>('all');
	readonly page = signal(1);
	readonly list = injectGiftCardList(() => ({
		filter: this.filter(),
		page: this.page(),
		pageSize: 25,
	}));
	readonly view = computed(() => this.list.data() ?? null);
	readonly canIssue = computed(() => this.auth.permissions().includes('gift_card.promo'));

	/** Whole rupees in a tile ("₹4,82,500"); two places in the table ("5,000.00"). */
	tile(value: number): string {
		return rupees(value).replace(/\.00$/, '');
	}

	money(value: number): string {
		return tableAmount(value);
	}

	day(value: string | null): string {
		return shortDate(value);
	}

	/** Outstanding equals the ledger ("Equals the ledger · 214 cards"), or both figures when they differ. */
	ledgerLine(): string {
		const tiles = this.view()?.tiles;
		if (!tiles) return '';
		const cards = tiles.outstandingCards;
		if (tiles.ledgerINR === null || Math.round(tiles.ledgerINR * 100) === Math.round(tiles.outstandingINR * 100))
			return this.transloco.translate('gc_tile_outstanding_sub', { cards });
		return this.transloco.translate('gc_tile_outstanding_apart', { ledger: this.tile(tiles.ledgerINR), cards });
	}

	status(row: AdminGiftCardRow): { key: string; css: string } {
		return { key: statusKey(row), css: statusClass(row) };
	}

	/** "Ananya Das"; a promotional card's issuer and reason ("Saha Textile (Puja offer)"). */
	boughtBy(row: AdminGiftCardRow): string {
		if (row.promo) return this.transloco.translate('gc_bought_promo', { reason: row.promo.reason });
		return row.boughtBy?.name || '—';
	}

	setFilter(filter: AdminGiftCardFilter): void {
		this.filter.set(filter);
		this.page.set(1);
	}

	open(row: AdminGiftCardRow): void {
		void this.router.navigate(['/gift-cards', row.id]);
	}

	/** Issue a promotional card; the list reads again once one is issued. */
	async issue(): Promise<void> {
		const ref = this.modals.open(PromoCardPopup, { centered: true });
		const issued = await ref.result.catch(() => null);
		if (issued) await this.queryClient.invalidateQueries({ queryKey: GIFT_CARD_KEYS.all });
	}

	/** Every card of the filter, not only the page in view. */
	readonly exportSource = async (): Promise<ExportSource> => {
		const filter = this.filter();
		const cards = await everyRow(
			(page) => firstValueFrom(this.gateway.list({ filter, page, pageSize: 100 })),
			(card) => card.id,
			{ waits: true },
		);
		const t = (key: string) => this.transloco.translate(key);
		return {
			fileName: `gift-cards_${filter}`,
			title: t('gift_cards'),
			area: 'other',
			narrowedBy: 'filters',
			header: [
				t('gc_col_card'),
				t('gc_col_kind'),
				t('gc_col_bought_by'),
				t('gc_col_held_by'),
				t('gc_col_loaded'),
				t('gc_col_left'),
				t('gc_col_expires'),
				t('gc_col_status'),
			],
			rows: cards.map((row) => [
				`•••• ${row.last4}`,
				t(`gc_kind_${row.kind}`),
				this.boughtBy(row),
				row.heldBy?.name ?? t('gc_not_added_yet'),
				row.amountINR,
				row.leftINR,
				row.nextExpiresOn ?? row.expiresOn,
				t(statusKey(row)),
			]),
		};
	};
}
