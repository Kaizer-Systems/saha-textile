import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import {
	GIFT_CARD_KEYS,
	GiftCardsGateway,
	injectGiftCardDesigns,
	injectGiftCardSettings,
} from '@core/gift-cards/gift-cards.gateway';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { FormFields } from '@shared/ui/form-fields/form-fields';

import type { GiftCardSettingsWrite, GiftCardValidityMonths } from '@saha-textile/contracts';

/** "1,000 · 2,500 · 5,000" → [1000, 2500, 5000]: the chips as typed, in any separators. */
export function amountsOf(typed: string): number[] {
	return typed
		.split(/[·;\s]+|,(?!\d{2,3}\b)/)
		.map((part) => Number(part.replace(/[^\d]/g, '')))
		.filter((value) => value > 0);
}

/** [1000, 2500] → "1,000 · 2,500". */
export function amountsText(values: readonly number[]): string {
	return values.map((value) => value.toLocaleString('en-IN')).join(' · ');
}

/**
 * Settings › Gift cards (brief A4, approved 7 Dec 2026): every rule the cards follow, in one place. Selling on the
 * website, how long a sold card lasts, the chips and the other amount's range are set here; the reminders, the refund
 * grace (the owner's rule) and who may issue promotional cards are shown read-only.
 */
@Component({
	selector: 'app-gift-card-settings',
	templateUrl: './gift-card-settings.html',
	imports: [TranslocoModule, FormsModule, RouterLink, PageWrapper, FormFields],
})
export class GiftCardSettingsPage {
	private readonly gateway = inject(GiftCardsGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	/** The admin's language, so the occasions' names follow its switch. */
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	readonly settings = injectGiftCardSettings();
	readonly designs = injectGiftCardDesigns();
	readonly canEdit = computed(() => this.auth.permissions().includes('setting.edit'));
	readonly validities: readonly GiftCardValidityMonths[] = [12, 24, 36];

	readonly sell = signal(true);
	readonly months = signal<GiftCardValidityMonths>(12);
	readonly amounts = signal('');
	readonly minINR = signal(500);
	readonly maxINR = signal(50_000);
	readonly busy = signal(false);
	readonly problem = signal('');

	/** The occasions' names in the admin's language, for the Designs row. */
	readonly occasions = computed(() =>
		(this.designs.data()?.occasions ?? []).map((o) => o.name[this.lang()] || o.name['en'] || ''),
	);

	constructor() {
		effect(() => {
			const saved = this.settings.data();
			if (!saved) return;
			untracked(() => {
				this.sell.set(saved.sellOnWebsite);
				this.months.set(saved.validityMonths);
				this.amounts.set(amountsText(saved.amountsINR));
				this.minINR.set(saved.minINR);
				this.maxINR.set(saved.maxINR);
			});
		});
	}

	async save(): Promise<void> {
		const write: GiftCardSettingsWrite = {
			sellOnWebsite: this.sell(),
			validityMonths: this.months(),
			amountsINR: amountsOf(this.amounts()),
			minINR: this.minINR(),
			maxINR: this.maxINR(),
		};
		this.busy.set(true);
		this.problem.set('');
		try {
			await firstValueFrom(this.gateway.saveSettings(write));
			this.notifier.showSuccess(this.transloco.translate('gc_settings_saved'));
			await this.queryClient.invalidateQueries({ queryKey: GIFT_CARD_KEYS.settings });
		} catch (error) {
			this.problem.set(apiProblem(error, this.transloco.translate('gc_settings_failed')));
		} finally {
			this.busy.set(false);
		}
	}
}
