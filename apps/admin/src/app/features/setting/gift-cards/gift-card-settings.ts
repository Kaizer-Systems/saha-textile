import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import {
	GIFT_CARD_KEYS,
	GiftCardsGateway,
	injectGiftCardDesigns,
	injectGiftCardSettings,
} from '@core/gift-cards/gift-cards.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { MadeFrom } from '@shared/util/made-from';
import { saidRefusalKey } from '@shared/util/said-refusals';

import type { GiftCardSettings, GiftCardSettingsWrite, GiftCardValidityMonths } from '@saha-textile/contracts';

type Values = Omit<GiftCardSettingsWrite, 'expectedUpdatedAt'>;

/** What the form shows for these settings. */
const valuesOf = ({ sellOnWebsite, validityMonths, amountsINR, minINR, maxINR }: GiftCardSettings): Values => ({
	sellOnWebsite,
	validityMonths,
	amountsINR: [...amountsINR],
	minINR,
	maxINR,
});

/** "2,500", "₹2,500", "2500" → 2500; null when it isn't a whole number. */
export function amountOf(typed: string): number | null {
	const digits = typed.replace(/[₹,\s]/g, '');
	return /^\d+$/.test(digits) ? Number(digits) : null;
}

/**
 * Settings › Gift cards (brief A4, approved 7 Dec 2026): every rule the cards follow, in one place. Selling on the
 * website, how long a sold card lasts, the chips and the other amount's range are set here; the reminders, the refund
 * grace (the owner's rule) and who may issue promotional cards are shown as plain text (gift card face brief, 11 Dec
 2026: Valid for full width, the amounts as chips with × on each and Add amount, a link to Roles).
 */
@Component({
	selector: 'app-gift-card-settings',
	templateUrl: './gift-card-settings.html',
	imports: [
		TranslocoModule,
		FormsModule,
		RouterLink,
		NgTemplateOutlet,
		PageWrapper,
		FormFields,
		Select2,
		Select2OptionDirective,
	],
})
export class GiftCardSettingsPage {
	private readonly gateway = inject(GiftCardsGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	/** The admin's language, so the occasions' names follow its switch. */
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	/** Shown inside Products › Gift card's Amounts and rules tab (the route says so). */
	readonly inTab = inject(ActivatedRoute).snapshot.data['inTab'] === true;
	readonly settings = injectGiftCardSettings();
	readonly designs = injectGiftCardDesigns();
	readonly canEdit = computed(() => this.auth.permissions().includes('setting.edit'));
	readonly validities: readonly GiftCardValidityMonths[] = [12, 24, 36];

	readonly sell = signal(true);
	readonly months = signal<GiftCardValidityMonths>(12);
	readonly amounts = signal<readonly number[]>([]);
	readonly maxChips = 8;
	readonly minINR = signal(500);
	readonly maxINR = signal(50_000);
	readonly busy = signal(false);
	readonly problem = signal('');
	/** The settings the form was filled from: its save names them, so somebody else's newer Save is never written over. */
	private readonly made = new MadeFrom<Values>();

	/** The occasions' names in the admin's language, for the Designs row. */
	readonly occasions = computed(() =>
		(this.designs.data()?.occasions ?? []).map((o) => o.name[this.lang()] || o.name['en'] || ''),
	);

	constructor() {
		effect(() => {
			const saved = this.settings.data();
			if (!saved) return;
			untracked(() => {
				if (!this.made.fillsWith({ id: 'settings', updatedAt: saved.updatedAt }, valuesOf(saved), this.shown()))
					return;
				this.sell.set(saved.sellOnWebsite);
				this.months.set(saved.validityMonths);
				this.amounts.set(saved.amountsINR);
				this.minINR.set(saved.minINR);
				this.maxINR.set(saved.maxINR);
			});
		});
	}

	/** What the form shows, as its save sends it. */
	private shown(): Values {
		return {
			sellOnWebsite: this.sell(),
			validityMonths: this.months(),
			amountsINR: [...this.amounts()],
			minINR: this.minINR(),
			maxINR: this.maxINR(),
		};
	}

	/** "₹2,500", as a chip shows it. */
	chip(amount: number): string {
		return `₹${amount.toLocaleString('en-IN')}`;
	}

	/** Enter or leaving the box adds what was typed ("20,000" is one amount; once, in order); the server checks the
	 * hundreds rule. */
	addAmount(box: { value: string }): void {
		const amount = amountOf(box.value);
		box.value = '';
		if (amount === null || amount <= 0 || this.amounts().includes(amount) || this.amounts().length >= this.maxChips)
			return;
		this.amounts.update((amounts) => [...amounts, amount].sort((a, b) => a - b));
	}

	removeAmount(amount: number): void {
		this.amounts.update((amounts) => amounts.filter((value) => value !== amount));
	}

	async save(): Promise<void> {
		const sent = this.shown();
		this.busy.set(true);
		this.problem.set('');
		try {
			const saved = await firstValueFrom(
				this.gateway.saveSettings({ ...sent, expectedUpdatedAt: this.made.expectedUpdatedAt }),
			);
			this.made.saved({ id: 'settings', updatedAt: saved.updatedAt }, sent);
			this.notifier.showSuccess(this.transloco.translate('gc_settings_saved'));
			await this.queryClient.invalidateQueries({ queryKey: GIFT_CARD_KEYS.settings });
		} catch (error) {
			this.problem.set(
				giftCardRefusal(error, this.transloco) ??
					this.transloco.translate(saidRefusalKey(error) ?? 'gc_settings_failed'),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
