import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

import type { FeatureKey } from '@saha-textile/contracts';

/** The refusals of a save with words of their own. */
const FEATURE_REFUSALS: readonly string[] = [
	'features_changed',
	'company_edit_needed',
	'feature_in_use',
	'feature_needs',
];

/** A line under a switch's name while it waits on someone (wallet brief W24: PayPal set-off waits for the CA). */
const NOTES: Partial<Record<FeatureKey, string>> = { paypal_set_off: 'feature_note_paypal_set_off' };

/**
 * Settings › Features (accounts brief J3, owner-approved 2026-11-23): each part of the software on
 * or off, with what it opens and how many records use it. A switch in use can't go off, and one
 * that needs another (Stores needs Locations) waits for it; the API refuses the same.
 */
@Component({
	selector: 'app-feature-switches',
	imports: [PageWrapper, TranslocoModule],
	templateUrl: './feature-switches.html',
})
export class FeatureSwitchesSettings {
	private readonly gateway = inject(CompanyGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly canEdit = computed(() => this.auth.permissions().includes('company.edit'));
	readonly query = injectQuery(() => ({
		queryKey: COMPANY_KEYS.features,
		queryFn: () => firstValueFrom(this.gateway.features()),
	}));
	/** Changes not saved yet. */
	readonly changes = signal<Partial<Record<FeatureKey, boolean>>>({});
	readonly saving = signal(false);
	readonly rows = computed(() =>
		(this.query.data()?.rows ?? []).map((row) => {
			const on = this.changes()[row.key] ?? row.on;
			const missing = on
				? (row.needs.find(
						(need) => !(this.changes()[need] ?? this.query.data()?.rows.find((r) => r.key === need)?.on),
					) ?? null)
				: null;
			return { ...row, on, locked: row.on && row.inUse > 0, missing, note: NOTES[row.key] ?? null };
		}),
	);
	readonly dirty = computed(() => Object.keys(this.changes()).length > 0);
	readonly blocked = computed(() => this.rows().some((row) => row.missing));

	/** "14 employees", "1 store": the count with what it counts; a switch without its own words shows the number. */
	inUseText(key: FeatureKey, count: number): string {
		const word = `feature_count_${key}${count === 1 ? '_one' : ''}`;
		const known = word in this.transloco.getTranslation(this.transloco.getActiveLang());
		return known ? this.transloco.translate(word, { count }) : String(count);
	}

	toggle(key: FeatureKey, on: boolean): void {
		this.changes.update((current) => ({ ...current, [key]: on }));
	}

	async save(): Promise<void> {
		if (!this.dirty() || this.blocked() || !this.canEdit()) return;
		this.saving.set(true);
		try {
			await firstValueFrom(this.gateway.saveFeatures(this.changes(), this.query.data()?.updatedAt ?? null));
			this.changes.set({});
			await this.queryClient.invalidateQueries({ queryKey: COMPANY_KEYS.features });
			this.notifier.showSuccess(this.transloco.translate('features_saved'));
		} catch (error) {
			// `feature_needs:<switch>:<the one it needs>`: the switches behind the code are named in the sentence.
			const [code = '', feature, needs] = apiProblem(error, '').split(':');
			const named = (key?: string) => (key ? this.transloco.translate(`feature_${key}`) : '');
			const own = FEATURE_REFUSALS.includes(code) ? `co_problem_${code}` : 'features_save_failed';
			this.notifier.showError(
				this.transloco.translate(lostCodeOf(error) ?? own, { feature: named(feature), needs: named(needs) }),
			);
		} finally {
			this.saving.set(false);
		}
	}
}
