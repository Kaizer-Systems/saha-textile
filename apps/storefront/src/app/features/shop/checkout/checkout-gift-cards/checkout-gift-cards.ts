import { Component, inject, input, model, output, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { addRefusalWords, drawChip, rupees2, shortDay, typedCode, wholeMoney } from '@core/gift-cards/gift-card-words';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';

import type { CheckoutGiftCardDraw, CheckoutGiftCards as CheckoutGiftCardsView } from '@saha-textile/contracts';

/**
 * The checkout's "Your gift cards and wallet" step (brief "Gift cards" S3, approved 7 Dec 2026), its gift card half:
 * the balance, ticked, and the cards that expire first it draws from, each with its day; switched off with the reason
 * when a gift card is in the bag; then (after the wallet, which the checkout projects in) "Have a gift card code?",
 * which adds a card to the account and prices the order again.
 */
@Component({
	selector: 'app-checkout-gift-cards',
	templateUrl: './checkout-gift-cards.html',
	imports: [TranslocoModule],
})
export class CheckoutGiftCards {
	private readonly gateway = inject(GiftCardsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly locale = inject(ACTIVE_LOCALE);

	/** The quote's gift card balance; null when the shopper has none. */
	readonly gift = input<CheckoutGiftCardsView | null>(null);
	/** Use the balance (starts ticked). */
	readonly use = model(true);
	/** A card was added: the checkout prices the order again. */
	readonly added = output<void>();

	readonly rupees2 = rupees2;
	readonly code = signal('');
	readonly adding = signal(false);
	readonly said = signal<{ ok: boolean; words: string } | null>(null);

	/** "Card ending 7Q4R", or a refund's "Refund from order SO/26-27/000142". */
	drawTitle(draw: CheckoutGiftCardDraw): string {
		return draw.kind === 'refund' && draw.orderNumber
			? this.transloco.translate('gc_lot_refund_title', { order: draw.orderNumber })
			: this.transloco.translate('gc_card_ending', { last4: draw.last4 });
	}

	chip(draw: CheckoutGiftCardDraw) {
		return drawChip(draw, this.locale);
	}

	typeCode(event: Event): void {
		const input = event.target as HTMLInputElement;
		const deleting = (event as InputEvent).inputType?.startsWith('delete') ?? false;
		const value = typedCode(input.value, deleting);
		input.value = value;
		this.code.set(value);
		this.said.set(null);
	}

	/** Adds the typed code to the account; the step then shows the new balance. */
	async add(): Promise<void> {
		if (this.adding()) return;
		const t = (key: string, params?: Record<string, string | number>) => this.transloco.translate(key, params);
		if (!this.code().trim()) {
			this.said.set({ ok: false, words: t('gc_add_gift_card_code_wrong') });
			return;
		}
		this.adding.set(true);
		try {
			const card = await firstValueFrom(this.gateway.add({ code: this.code() }));
			this.said.set({
				ok: true,
				words: t('gc_added', {
					amount: wholeMoney(card.amountINR),
					day: shortDay(card.expiresOn, this.locale, true),
				}),
			});
			this.code.set('');
			this.use.set(true);
			this.added.emit();
		} catch (error) {
			this.said.set({ ok: false, words: addRefusalWords(t, error, this.locale) });
		} finally {
			this.adding.set(false);
		}
	}
}
