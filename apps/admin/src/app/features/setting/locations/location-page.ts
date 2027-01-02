import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { CASH_KEYS, CashGateway } from '@core/cash/cash.gateway';
import { everyItem } from '@core/lists/every-row';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { shortDate, ShortDatePipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { nobodyHasIt } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { accountsRange } from '@features/accounts/accounts-period';
import { rupees } from '@features/accounts/ledger-helpers';
import { indent, statementFigure } from '@features/accounts/reports/statement-page';
import { Pagination } from '@shared/ui/pagination/pagination';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { locationProblemText } from './location-problems';

import type { Location, LocationPage } from '@saha-textile/contracts';

/** The page's tabs, in the order the picture draws them (K3). */
export const LOCATION_TABS = ['stock', 'orders', 'transfers', 'cash', 'users', 'pl'] as const;
export type LocationTab = (typeof LOCATION_TABS)[number];

/**
 * Settings › Locations › a location (accounts brief K3, D20 "Books per location"; owner-approved 2026-11-23): its stock
 * at cost, pieces, open orders and today's cash sheet; tabs for its stock, orders, transfers, cash sheets, users and
 * its own profit and loss; and the people who work there. Edit opens the location's form; Deactivate is the form's
 * own action, refused in the same words while anything is still open or held there.
 */
@Component({
	selector: 'app-location-page',
	imports: [TranslocoModule, RouterLink, FormsModule, Pagination, ShortDatePipe, ReadFailed],
	templateUrl: './location-page.html',
})
export class LocationPageView {
	readonly nobodyHasIt = nobodyHasIt;
	private readonly gateway = inject(LocationsGateway);
	private readonly cash = inject(CashGateway);
	private readonly reports = inject(ReportsGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);

	private readonly auth = inject(AuthStore);
	/** Stock at cost and the Stock tab's Value column are drawn only for someone who holds See stock cost. */
	readonly seesCost = computed(() => this.auth.permissions().includes('stock.cost'));
	/**
	 * The tabs this reader may open: Cash sheets reads the cash sheets (See cash) and Profit and loss reads the
	 * books (See the books); the others are the page's own read. A tab whose read the server would refuse is not
	 * offered.
	 */
	readonly tabs = computed(() => {
		const held = this.auth.permissions();
		const needs: Partial<Record<LocationTab, string>> = { cash: 'cash.index', pl: 'accounts.index' };
		return LOCATION_TABS.filter((tab) => !needs[tab] || held.includes(needs[tab]));
	});
	readonly money = rupees;
	readonly figure = statementFigure;
	readonly indent = indent;
	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly tab = signal<LocationTab>('stock');
	readonly search = signal('');
	readonly stockPage = signal(1);
	readonly busy = signal(false);
	readonly pageSize = 25;
	/** The cash tab shows this month's sheets; P&L the financial year so far, as Reports › P&L by location opens. */
	readonly month = accountsRange({ period: 'this_month' });
	readonly year = accountsRange({ period: 'this_fy' });

	readonly page = injectQuery(() => ({
		queryKey: LOCATION_KEYS.page(this.id()),
		queryFn: () => firstValueFrom(this.gateway.page(this.id())),
		enabled: !!this.id(),
	}));
	readonly stock = injectQuery(() => {
		const query = { search: this.search(), page: this.stockPage(), pageSize: this.pageSize };
		return {
			queryKey: LOCATION_KEYS.stock(this.id(), query),
			queryFn: () => firstValueFrom(this.gateway.stockHere(this.id(), query)),
			enabled: !!this.id() && this.tab() === 'stock',
		};
	});
	readonly sheets = injectQuery(() => {
		const query = { ...this.month, locationId: this.id(), pageSize: 100 };
		return {
			queryKey: [...CASH_KEYS.sheets(query), 'every'],
			queryFn: () => everyItem((page) => this.cash.sheets({ ...query, page })),
			enabled: !!this.id() && this.tab() === 'cash',
		};
	});
	readonly pl = injectQuery(() => ({
		queryKey: REPORT_KEYS.plByLocation(this.year),
		queryFn: () => firstValueFrom(this.reports.plByLocation(this.year)),
		enabled: !!this.id() && this.tab() === 'pl',
	}));

	/** This location's column of the P&L by location. */
	readonly plRows = computed(() =>
		(this.pl.data()?.rows ?? []).map((row) => ({
			key: row.key,
			label: row.label,
			depth: row.depth,
			paise: row.byLocation[this.id()] ?? 0,
		})),
	);

	/** The P&L note's period in words, "1 Apr 2026 to 2 Dec 2026" (browser check, 2 Dec). */
	readonly yearWords = { from: shortDate(this.year.from), to: shortDate(this.year.to) };
	readonly day = shortDate;

	/** "GRH · Store and warehouse · 19ABCDE1234F1Z5", as the K3 picture draws it: short code, kinds and GSTIN. */
	subline(p: LocationPage): string {
		const l: Location = p.location;
		const lang = this.transloco.getActiveLang();
		const kinds = (['store', 'warehouse', 'office'] as const)
			.filter((kind) => l[kind])
			.map((kind, at) => {
				const word = this.transloco.translate(`location_${kind}`);
				return at ? word.toLocaleLowerCase(lang) : word;
			});
		const joined = new Intl.ListFormat(lang, { type: 'conjunction' }).format(kinds);
		return [l.shortCode, joined, p.gstin].filter(Boolean).join(' · ');
	}

	/** Today's cash sheet: open since a time (India), closed, or not opened. */
	cashLine(p: LocationPage): string {
		if (p.cashToday.state !== 'open' || !p.cashToday.openedAt)
			return this.transloco.translate(`location_page_cash_${p.cashToday.state === 'closed' ? 'closed' : 'none'}`);
		const time = new Date(p.cashToday.openedAt).toLocaleTimeString('en-IN', {
			hour: '2-digit',
			minute: '2-digit',
			hour12: false,
			timeZone: 'Asia/Kolkata',
		});
		return this.transloco.translate('location_page_cash_open', { time });
	}

	findStock(text: string): void {
		this.search.set(text.trim());
		this.stockPage.set(1);
	}

	/** The form's Deactivate / Activate, refused in its words while anything is still open or held here. */
	async toggleActive(p: LocationPage): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.setActive(p.location.id, !p.location.active));
			await this.queryClient.invalidateQueries({ queryKey: ['locations'] });
		} catch (error) {
			this.notifier.showError(locationProblemText(this.transloco, error, 'location_save_failed'));
		} finally {
			this.busy.set(false);
		}
	}
}
