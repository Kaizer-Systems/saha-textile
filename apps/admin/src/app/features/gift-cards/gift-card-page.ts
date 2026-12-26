import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import { dayMonth, entryText, lotLabel, signedAmount, tableAmount, whyText } from '@core/gift-cards/gift-card-words';
import { GIFT_CARD_KEYS, GiftCardsGateway, injectGiftCard } from '@core/gift-cards/gift-cards.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { GiftCardPreview } from '@shared/ui/gift-card-preview/gift-card-preview';

import type { GiftCardEntry, GiftCardLot } from '@saha-textile/contracts';

/**
 * One gift card (brief A2, approved 7 Dec 2026): the card as bought, who bought and holds it, until when and the
 * reminder days; its lots, each with the reason for its date; its statement with the vouchers. Resend to holder, and
 * Block (lost or misused) stops it at once. Refund to buyer (within 7 days, nobody having added it) is not drawn and
 * sits beside them.
 */
@Component({
	selector: 'app-gift-card-page',
	templateUrl: './gift-card-page.html',
	imports: [HasPermissionDirective, TranslocoModule, FormsModule, PageWrapper, GiftCardPreview],
})
export class GiftCardPage {
	private readonly gateway = inject(GiftCardsGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	/** The admin's language, so the occasion's name follows its switch. */
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly detail = injectGiftCard(() => this.id());
	readonly view = computed(() => this.detail.data() ?? null);
	readonly busy = signal(false);
	readonly reason = signal('');
	private modal: NgbModalRef | null = null;

	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	readonly title = computed(() => `${this.t('gc_card_title')} •••• ${this.view()?.card.last4 ?? ''}`);
	readonly occasion = computed(() => {
		const card = this.view()?.card;
		return card ? card.designName[this.lang()] || card.designName['en'] || '' : '';
	});

	money(value: number): string {
		return tableAmount(value);
	}

	day(value: string | null): string {
		return shortDate(value);
	}

	why(lot: GiftCardLot): string {
		return whyText(lot.why, this.t);
	}

	lotName(lot: GiftCardLot): string {
		return lotLabel(lot, this.t);
	}

	what(entry: GiftCardEntry): string {
		return entryText(entry, this.view()?.card ?? { heldBy: null }, this.t);
	}

	amount(entry: GiftCardEntry): string {
		return signedAmount(entry.amountINR, (value) => this.money(value));
	}

	/** "reminders on 11 Dec and 3 Jan". */
	reminders(): string {
		const [first, second] = this.view()?.remindOn ?? [];
		return first && second ? this.t('gc_reminders_on', { first: dayMonth(first), second: dayMonth(second) }) : '';
	}

	/** True once it is done; a refusal is said in words, and the pop-up it was pressed in stays with what was typed. */
	private async act(run: () => Promise<unknown>, done: string): Promise<boolean> {
		this.busy.set(true);
		try {
			await run();
			this.notifier.showSuccess(this.t(done));
			await this.queryClient.invalidateQueries({ queryKey: GIFT_CARD_KEYS.all });
			return true;
		} catch (error) {
			this.notifier.showError(giftCardRefusal(error, this.transloco) ?? this.t('gc_action_failed'));
			return false;
		} finally {
			this.busy.set(false);
		}
	}

	async resend(): Promise<void> {
		await this.act(() => firstValueFrom(this.gateway.resend(this.id())), 'gc_resent');
	}

	openBlock(template: TemplateRef<unknown>): void {
		this.reason.set('');
		this.modal = this.modals.open(template, { centered: true });
	}

	async block(): Promise<void> {
		const blocked = await this.act(
			() => firstValueFrom(this.gateway.block(this.id(), this.reason().trim())),
			'gc_blocked',
		);
		if (blocked) this.modal?.close();
	}

	openRefund(template: TemplateRef<unknown>): void {
		this.modal = this.modals.open(template, { centered: true });
	}

	async refund(): Promise<void> {
		const refunded = await this.act(() => firstValueFrom(this.gateway.refundToBuyer(this.id())), 'gc_refunded');
		if (refunded) this.modal?.close();
	}
}
