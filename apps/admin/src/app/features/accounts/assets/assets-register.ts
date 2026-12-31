import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ASSET_KEYS, AssetsGateway } from '@core/accounts/assets.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { RegisterTie } from './register-tie';

import type { FixedAsset } from '@saha-textile/contracts';

/** An asset's book value now (paise). */
export function bookValue(asset: Pick<FixedAsset, 'costINR' | 'accumulatedPaise'>): number {
	return Math.round(asset.costINR * 100) - asset.accumulatedPaise;
}

type AssetChip = FixedAsset['status'];

/**
 * Fixed assets (accounts brief R1): the register with cost, depreciation taken and book value: in use, disposed of, and
 * (once there is one) taken out of it. `RegisterTie` under it sets the register beside the books.
 */
@Component({
	selector: 'app-assets-register',
	imports: [PageWrapper, RegisterTie, TranslocoModule, RouterLink, ReadFailed],
	templateUrl: './assets-register.html',
})
export class AssetsRegisterPage {
	private readonly gateway = inject(AssetsGateway);

	readonly money = rupees;
	readonly value = bookValue;
	readonly chip = signal<AssetChip>('active');
	readonly assets = injectQuery(() => ({
		queryKey: ASSET_KEYS.list,
		queryFn: () => firstValueFrom(this.gateway.list()),
	}));
	readonly rows = computed(() => (this.assets.data() ?? []).filter((a) => a.status === this.chip()));
	private readonly counts = computed(() => {
		const assets = this.assets.data();
		const count = (status: AssetChip) => assets?.filter((a) => a.status === status).length;
		return { active: count('active'), disposed: count('disposed'), cancelled: count('cancelled') };
	});
	readonly chips = computed(() =>
		(['active', 'disposed', 'cancelled'] as const)
			.map((key) => ({ key, count: this.counts()[key] }))
			.filter((chip) => chip.key !== 'cancelled' || !!chip.count),
	);

	day(date: string): string {
		return shortDate(date);
	}
}
