import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { gstStateName } from '@saha-textile/core-domain/company';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { everyRow } from '@core/lists/every-row';
import { LOCATION_KEYS, LocationsGateway, type LocationRow } from '@core/locations/locations.gateway';
import { openPdf } from '@core/purchasing/purchasing-format';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { exportRefusal, exportRequest } from '@shared/ui/export-menu/export-menu';

/** K1's chips, as drawn: every location, the warehouses, the stores, and the ones switched off. */
export const LOCATION_CHIPS = ['all', 'warehouses', 'stores', 'inactive'] as const;
export type LocationChip = (typeof LOCATION_CHIPS)[number];

/** Whether a location belongs under a chip: the kinds count active locations only; Inactive the rest. */
export function underChip(l: Pick<LocationRow, 'active' | 'warehouse' | 'store'>, chip: LocationChip): boolean {
	if (chip === 'all') return true;
	if (chip === 'inactive') return !l.active;
	return l.active && (chip === 'stores' ? l.store : l.warehouse);
}

/** The search box's "Name, code, city": any of the three, ignoring case. */
export function matchesSearch(l: Pick<LocationRow, 'name' | 'shortCode' | 'city'>, text: string): boolean {
	const words = text.trim().toLowerCase();
	return !words || [l.name, l.shortCode, l.city].some((part) => part.toLowerCase().includes(words));
}

/**
 * Settings › Locations (accounts brief K1; owner-approved 2026-11-23), as the picture draws it (browser check,
 * 2 Dec): chips with counts and a search, then each location with its kinds in words, address, GSTIN, the stock held
 * there at cost, its users and status; the eye opens the location's page (K3) and the printer prints its stock.
 */
@Component({
	selector: 'app-locations-list',
	imports: [PageWrapper, TranslocoModule, RouterLink, FormsModule],
	templateUrl: './locations-list.html',
})
export class LocationsListPage {
	private readonly gateway = inject(LocationsGateway);
	private readonly company = inject(CompanyGateway);
	private readonly auth = inject(AuthStore);
	private readonly http = inject(HttpClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	readonly canEdit = computed(() => this.auth.permissions().includes('location.edit'));
	/** Stock at cost is drawn only for someone who holds See stock cost; the server sends it to no one else. */
	readonly seesCost = computed(() => this.auth.permissions().includes('stock.cost'));
	readonly query = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.gateway.list()),
	}));
	readonly registrations = injectQuery(() => ({
		queryKey: COMPANY_KEYS.registrations,
		queryFn: () => firstValueFrom(this.company.registrations()),
	}));
	readonly chips = LOCATION_CHIPS;
	readonly chip = signal<LocationChip>('all');
	readonly search = signal('');
	readonly printing = signal<string | null>(null);
	readonly counts = computed(() => {
		const all = this.query.data() ?? [];
		return Object.fromEntries(LOCATION_CHIPS.map((c) => [c, all.filter((l) => underChip(l, c)).length])) as Record<
			LocationChip,
			number
		>;
	});
	readonly rows = computed(() =>
		(this.query.data() ?? []).filter((l) => underChip(l, this.chip()) && matchesSearch(l, this.search())),
	);

	/** The State's name, as the State picker shows it ("Tripura"), not its GST code. */
	stateName(code: string): string {
		return gstStateName(code) ?? code;
	}

	gstinOf(id: string | null): string {
		return (id && this.registrations.data()?.find((r) => r.id === id)?.gstin) || '—';
	}

	/** "Warehouse · Courier pickup · Ships online", "Store (and warehouse) · On the shop's Stores page", "Office (no stock)". */
	kinds(l: LocationRow): string {
		const t = (key: string) => this.transloco.translate(key);
		return [
			l.store ? t('locations_kind_store') : l.warehouse ? t('location_warehouse') : null,
			l.office ? t('locations_kind_office') : null,
			l.courierPickup ? t('locations_kind_pickup') : null,
			l.shipsOnline ? t('location_ships_online') : null,
			l.showOnStoresPage ? t('locations_kind_stores_page') : null,
		]
			.filter(Boolean)
			.join(' · ');
	}

	/** "Barasat, West Bengal 700124", as drawn. */
	place(l: LocationRow): string {
		return [l.city, `${this.stateName(l.stateCode)} ${l.pin}`.trim()].filter(Boolean).join(', ');
	}

	money(paise: number | null | undefined): string {
		return paise === null || paise === undefined ? '—' : rupees(paise);
	}

	/** The printer: the location's stock, every item at cost, as a PDF from the export writer. */
	async printStock(l: LocationRow): Promise<void> {
		this.printing.set(l.id);
		try {
			const lines = await everyRow(
				async (page) => {
					const { items, total } = await firstValueFrom(
						this.gateway.stockHere(l.id, { page, pageSize: 100 }),
					);
					return { rows: items, total };
				},
				(line) => line.variantId,
			);
			const t = (key: string) => this.transloco.translate(key);
			const cost = this.seesCost();
			const request = exportRequest(
				{
					fileName: `stock-${l.shortCode}`,
					// The Value column, and "at cost" in the title, only for someone who holds See stock cost. At a location
					// the reader can only look at the server sends no cost, and the column stays empty.
					title: `${t(cost ? 'location_page_stock_value' : 'location_tab_stock')} · ${l.name}`,
					header: [
						t('item'),
						'SKU',
						t('on_hand'),
						t('held'),
						t('free_to_sell'),
						...(cost ? [t('value')] : []),
					],
					rows: lines.map((s) => [
						s.title,
						s.sku,
						s.onHand,
						s.held,
						s.free,
						...(cost ? [typeof s.valuePaise === 'number' ? s.valuePaise / 100 : null] : []),
					]),
					kinds: { 2: 'number', 3: 'number', 4: 'number', ...(cost ? { 5: 'money' as const } : {}) },
				},
				'pdf',
				t,
			);
			openPdf(
				await firstValueFrom(
					this.http.post(`${runtimeConfig.apiUrl}/admin/exports`, request, {
						...PAGE_EXPLAINS_ERRORS,
						responseType: 'blob',
					}),
				),
			);
		} catch (error) {
			this.notifier.showError(exportRefusal(error, this.transloco));
		} finally {
			this.printing.set(null);
		}
	}
}
