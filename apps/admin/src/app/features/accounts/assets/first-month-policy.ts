import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { ASSET_KEYS } from '@core/accounts/assets.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { translatedOptions } from '@shared/ui/select/translated-options';

import { assetProblem } from './asset-problem';

import type { AssetFirstMonthBasis, AssetFirstMonthChoice } from '@saha-textile/contracts';

/** What an asset put to use on a day is charged for its first month: the latest choice by that day, else all of it. */
export function firstMonthOn(choices: readonly AssetFirstMonthChoice[], day: string): AssetFirstMonthBasis {
	return choices.filter((choice) => choice.from <= day).at(-1)?.basis ?? 'full_month';
}

/**
 * The company's policy for an asset's first month of use (V-14): the whole month, or its days from the day it was put
 * to use, for the assets put to use from a day on. Never a day already past; the server refuses it too.
 */
@Component({
	selector: 'app-first-month-policy',
	imports: [DateBox, FormsModule, HasPermissionDirective, Select2, TranslocoModule],
	templateUrl: './first-month-policy.html',
})
export class FirstMonthPolicy {
	private readonly gateway = inject(CompanyGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	get today(): string {
		return todayInIndia();
	}
	readonly from = signal('');
	private readonly picked = signal<AssetFirstMonthBasis | null>(null);
	readonly busy = signal(false);
	readonly company = injectQuery(() => ({
		queryKey: COMPANY_KEYS.profile,
		queryFn: () => firstValueFrom(this.gateway.profile()),
	}));
	readonly choices = computed(() => this.company.data()?.assetFirstMonth ?? []);
	readonly now = computed(() => firstMonthOn(this.choices(), this.today));
	/** What the list shows: the choice made, else the policy in force on the day typed. */
	readonly basis = computed(() => this.picked() ?? firstMonthOn(this.choices(), this.from() || this.today));
	readonly options = translatedOptions(() => [
		{ value: 'full_month', key: 'assets_first_month_full_month' },
		{ value: 'by_days', key: 'assets_first_month_by_days' },
	]);

	day(date: string): string {
		return shortDate(date);
	}

	pick(event: Select2UpdateEvent): void {
		this.picked.set(event.value === 'by_days' ? 'by_days' : 'full_month');
	}

	async save(): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.saveAssetFirstMonth({
					from: this.from(),
					basis: this.basis(),
					expectedUpdatedAt: this.company.data()?.updatedAt ?? null,
				}),
			);
			this.picked.set(null);
			this.notifier.showSuccess(this.transloco.translate('assets_first_month_saved'));
			await Promise.all([
				this.queries.invalidateQueries({ queryKey: COMPANY_KEYS.profile }),
				this.queries.invalidateQueries({ queryKey: ASSET_KEYS.all }),
			]);
		} catch (error) {
			this.notifier.showError(assetProblem(this.transloco, error));
		} finally {
			this.busy.set(false);
		}
	}
}
