import { Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { addRefusalWords, shortDay, wholeMoney } from '@core/gift-cards/gift-card-words';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { AuthStore } from '@core/state/auth.store';
import { AuthService } from '@data-access/services/auth.service';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';
import { GiftCardPreview } from '@shared/ui/gift-card-preview/gift-card-preview';
import { translatedBreadcrumb } from '@shared/util/breadcrumb-i18n';

/**
 * The page a card's email button and text message open (brief "What the recipient gets"): the card as it was sent, who
 * it is from, until when, and one big button that adds it to the account. Someone not signed in signs in first (new to
 * us: a code, no password) and comes back here, where the card is then added without a second press. The page never
 * shows the code, and search engines are asked not to keep it.
 */
@Component({
	selector: 'app-gift-card-link-page',
	templateUrl: './gift-card-link-page.html',
	styleUrls: ['./gift-card-page.scss'],
	imports: [Breadcrumb, GiftCardPreview, RouterLink, TranslocoModule],
})
export class GiftCardLinkPage {
	private readonly gateway = inject(GiftCardsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly auth = inject(AuthStore);
	private readonly authService = inject(AuthService);
	readonly locale = inject(ACTIVE_LOCALE);

	readonly breadcrumb = translatedBreadcrumb('gift_cards', {
		description: 'gc_meta_description',
		robots: 'noindex,nofollow',
		ownHeading: true,
	});

	private readonly params = toSignal(this.route.paramMap.pipe(map((params) => params.get('link') ?? '')), {
		initialValue: '',
	});
	private readonly addAfterSignIn = toSignal(
		this.route.queryParamMap.pipe(map((params) => params.get('add') === '1')),
		{ initialValue: false },
	);
	readonly query = injectQuery(() => ({
		queryKey: ['gift-cards', 'link', this.params(), this.locale],
		queryFn: () => firstValueFrom(this.gateway.link(this.params(), this.locale)),
		enabled: !!this.params(),
		retry: false,
	}));
	readonly card = computed(() => this.query.data() ?? null);

	readonly amount = computed(() => wholeMoney(this.card()?.amountINR ?? 0));
	readonly until = computed(() => {
		const card = this.card();
		return card ? shortDay(card.expiresOn, this.locale, true) : '';
	});
	readonly fromLine = computed(() => {
		const from = this.card()?.fromName;
		return from ? this.transloco.translate('gc_card_from', { name: from }) : '';
	});

	readonly busy = signal(false);
	readonly done = signal<string | null>(null);
	readonly error = signal<string | null>(null);

	constructor() {
		// Back from signing in with ?add=1: add it now, once, so the one button really is one press.
		effect(() => {
			const card = this.card();
			if (card && this.addAfterSignIn() && this.auth.isAuthenticated() && !card.added && card.usable)
				void this.add();
		});
	}

	/** Adds the card to the signed-in account, or sends a guest to sign in and back. */
	async add(): Promise<void> {
		if (this.busy() || this.done()) return;
		if (!this.auth.isAuthenticated()) {
			this.authService.redirectUrl = `/gift-cards/add/${encodeURIComponent(this.params())}?add=1`;
			await this.router.navigate(['/auth/login']);
			return;
		}
		this.busy.set(true);
		this.error.set(null);
		try {
			const added = await firstValueFrom(this.gateway.add({ link: this.params() }));
			this.done.set(
				this.transloco.translate('gc_added', {
					amount: wholeMoney(added.amountINR),
					day: shortDay(added.expiresOn, this.locale, true),
				}),
			);
		} catch (error) {
			this.error.set(addRefusalWords((key, params) => this.transloco.translate(key, params), error, this.locale));
		} finally {
			this.busy.set(false);
		}
	}
}
