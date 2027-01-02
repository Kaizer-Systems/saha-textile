import { HttpClient } from '@angular/common/http';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { orderRefusal } from '@core/orders/order-refusal';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import type { OrderRoutingSettings, OrderRoutingSettingsWrite } from '@saha-textile/contracts';

const KEY = ['settings', 'order-routing'] as const;

/**
 * Settings › Order routing (accounts brief M2; redrawn in the Order to Invoice brief, picture 14, approved 2026-12-22):
 * one question with three choices for courier orders (website orders and Create order, never a counter sale), and who
 * may assign, which is a permission (round 3: Order › Edit, among the places a person works at).
 */
@Component({
	selector: 'app-order-routing',
	imports: [PageWrapper, TranslocoModule, RouterLink],
	templateUrl: './order-routing.html',
})
export class OrderRoutingPage {
	private readonly http = inject(HttpClient);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly url = `${runtimeConfig.apiUrl}/admin/settings/order-routing`;

	readonly canEdit = computed(() => this.auth.permissions().includes('setting.edit'));
	readonly query = injectQuery(() => ({
		queryKey: KEY,
		queryFn: () => firstValueFrom(this.http.get<OrderRoutingSettings>(this.url)),
	}));
	readonly form = signal<OrderRoutingSettingsWrite | null>(null);
	readonly saving = signal(false);
	readonly modes = ['auto', 'auto_no_split', 'manual'] as const;

	constructor() {
		effect(() => {
			const data = this.query.data();
			if (!data) return;
			untracked(() => this.form.set({ mode: data.mode, expectedUpdatedAt: data.updatedAt }));
		});
	}

	set(mode: OrderRoutingSettingsWrite['mode']): void {
		this.form.update((f) => (f ? { ...f, mode } : f));
	}

	async save(): Promise<void> {
		const form = this.form();
		if (!form || !this.canEdit()) return;
		this.saving.set(true);
		try {
			await firstValueFrom(this.http.put<OrderRoutingSettings>(this.url, form));
			await this.queryClient.invalidateQueries({ queryKey: KEY });
			this.notifier.showSuccess(this.transloco.translate('routing_saved'));
		} catch (error) {
			if (orderRefusal(error).code === 'routing_changed') {
				// Someone else saved meanwhile: the settings are read again (the form follows them) before the words.
				await this.queryClient.invalidateQueries({ queryKey: KEY });
				this.notifier.showError(this.transloco.translate(lostCodeOf(error) ?? 'ships_from_routing_changed'));
			} else this.notifier.showError(this.transloco.translate(lostCodeOf(error) ?? 'routing_save_failed'));
		} finally {
			this.saving.set(false);
		}
	}
}
