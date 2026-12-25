import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { indianDay } from '@saha-textile/core-domain/gift-cards';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import {
	addRefusalWords,
	daysLeft,
	lotChip,
	rupees2,
	shortDay,
	signedRupees2,
	statementAmount,
	typedCode,
	wholeMoney,
} from '@core/gift-cards/gift-card-words';
import {
	GiftCardsGateway,
	injectGiftCardStatementQuery,
	injectMyGiftCardsQuery,
} from '@core/gift-cards/gift-cards.gateway';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { GiftCardPreview } from '@shared/ui/gift-card-preview/gift-card-preview';

import { Wallet } from '../wallet/wallet';

import type { GiftCardEntry, GiftCardStatementFile, ShopGiftCardLot } from '@saha-textile/contracts';

export type GiftCardTab = 'cards' | 'statement' | 'wallet';

/** The statement's period: this calendar year (as drawn), or every row. */
export type StatementPeriod = 'year' | 'all';

/** "What happened" on a statement row, as a translation key and its words. */
export function entryKey(entry: Pick<GiftCardEntry, 'kind' | 'party'>): string {
	if (entry.kind === 'added' && entry.party) return 'gc_entry_added_from';
	if (entry.kind === 'sold' && entry.party) return 'gc_entry_sold_to';
	return `gc_entry_${entry.kind}`;
}

/** The rows of a period, newest first as the server sends them. */
export function entriesIn(
	entries: readonly GiftCardEntry[],
	period: StatementPeriod,
	now: Date = new Date(),
): GiftCardEntry[] {
	if (period === 'all') return [...entries];
	const year = indianDay(now).slice(0, 4);
	return entries.filter((entry) => indianDay(new Date(entry.at)).startsWith(year));
}

/** How full a lot's bar is: what is left of what it held, 0–100. */
export const lotShare = (lot: Pick<ShopGiftCardLot, 'amountINR' | 'leftINR'>): number =>
	lot.amountINR > 0 ? Math.round((lot.leftINR / lot.amountINR) * 100) : 0;

/**
 * Account › Gift cards and wallet (brief "Gift cards" S6, approved 7 Dec 2026): the two balances with the next expiry in
 * words, Add a gift card (one field, a big button), then My gift cards (each lot: what is left, who sent it, until when;
 * a refund as its own lot), the Statement (filter by card, download as PDF or Excel) and today's Wallet statement.
 */
@Component({
	selector: 'app-account-gift-cards',
	templateUrl: './account-gift-cards.html',
	styleUrls: ['./account-gift-cards.scss'],
	imports: [GiftCardPreview, TranslocoModule, Wallet],
})
export class AccountGiftCards {
	private readonly gateway = inject(GiftCardsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly queries = inject(QueryClient);
	readonly locale = inject(ACTIVE_LOCALE);

	readonly tab = signal<GiftCardTab>('cards');
	readonly cardFilter = signal<string | null>(null);
	readonly period = signal<StatementPeriod>('year');

	readonly mineQuery = injectMyGiftCardsQuery(() => this.locale);
	readonly statementQuery = injectGiftCardStatementQuery(
		() => this.cardFilter(),
		() => this.tab() === 'statement',
	);
	readonly mine = computed(() => this.mineQuery.data() ?? null);
	readonly entries = computed(() => entriesIn(this.statementQuery.data()?.entries ?? [], this.period()));

	readonly tabs: readonly GiftCardTab[] = ['cards', 'statement', 'wallet'];
	readonly rupees2 = rupees2;
	readonly whole = (amount: number) => wholeMoney(amount);
	readonly signed = (entry: GiftCardEntry) => signedRupees2(statementAmount(entry));
	readonly amountOf = statementAmount;
	readonly share = lotShare;

	/** "₹2,000 expires 10 Jan, in 34 days" under the gift card balance. */
	readonly nextExpiry = computed(() => {
		const next = this.mine()?.nextExpiry;
		if (!next) return '';
		return this.transloco.translate('gc_next_expiry', {
			amount: wholeMoney(next.amountINR),
			day: shortDay(next.on, this.locale),
			days: daysLeft(next.on),
		});
	});

	/* Add a gift card. */
	readonly code = signal('');
	readonly adding = signal(false);
	readonly said = signal<{ ok: boolean; words: string } | null>(null);

	/** Short day, with the year: "7 Dec 2027". */
	day(day: string): string {
		return shortDay(day, this.locale, true);
	}

	/** The day in India a statement row happened on. */
	entryDay(entry: Pick<GiftCardEntry, 'at'>): string {
		return this.day(indianDay(new Date(entry.at)));
	}

	chip(lot: ShopGiftCardLot) {
		return lotChip(lot, this.locale);
	}

	/** The words under a lot's bar: what is left of what, and when it came or was used up. */
	lotLine(lot: ShopGiftCardLot): string {
		if (lot.state === 'used_up' && lot.usedUpOn)
			return this.transloco.translate('gc_lot_used_up_on', { day: this.day(lot.usedUpOn) });
		if (lot.kind === 'refund')
			return this.transloco.translate(lot.graceDays ? 'gc_lot_refund_grace' : 'gc_lot_refund', {
				amount: wholeMoney(lot.amountINR),
				day: this.day(lot.addedOn),
				days: lot.graceDays ?? 0,
			});
		return this.transloco.translate('gc_lot_left', {
			left: wholeMoney(lot.leftINR),
			amount: wholeMoney(lot.amountINR),
			day: this.day(lot.addedOn),
		});
	}

	/** "₹2,000 of ₹5,000 left", for the bar's screen reader name. */
	barLabel(lot: ShopGiftCardLot): string {
		return this.transloco.translate('gc_bar_label', {
			left: wholeMoney(lot.leftINR),
			amount: wholeMoney(lot.amountINR),
		});
	}

	/** The words a statement row's "What happened" reads. */
	entryWords(entry: GiftCardEntry): string {
		return this.transloco.translate(entryKey(entry), { order: entry.orderNumber ?? '', party: entry.party ?? '' });
	}

	typeCode(event: Event): void {
		const input = event.target as HTMLInputElement;
		const deleting = (event as InputEvent).inputType?.startsWith('delete') ?? false;
		const value = typedCode(input.value, deleting);
		input.value = value;
		this.code.set(value);
		this.said.set(null);
	}

	/** Adds the typed code: the success line with how much and until when, or the refusal in plain words. */
	async addCode(): Promise<void> {
		if (this.adding()) return;
		if (!this.code().trim()) {
			this.said.set({ ok: false, words: this.transloco.translate('gc_add_gift_card_code_wrong') });
			return;
		}
		this.adding.set(true);
		try {
			const added = await firstValueFrom(this.gateway.add({ code: this.code() }));
			this.said.set({
				ok: true,
				words: this.transloco.translate('gc_added', {
					amount: wholeMoney(added.amountINR),
					day: this.day(added.expiresOn),
				}),
			});
			this.code.set('');
			await this.queries.invalidateQueries({ queryKey: ['gift-cards'] });
		} catch (error) {
			this.said.set({
				ok: false,
				words: addRefusalWords((key, params) => this.transloco.translate(key, params), error, this.locale),
			});
		} finally {
			this.adding.set(false);
		}
	}

	pickTab(tab: GiftCardTab): void {
		this.tab.set(tab);
	}

	/** Arrow keys move between the three tabs, as a tab list should. */
	moveTab(event: KeyboardEvent): void {
		const tabs = this.tabs;
		const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
		if (!step) return;
		event.preventDefault();
		const next = tabs[(tabs.indexOf(this.tab()) + step + tabs.length) % tabs.length] as GiftCardTab;
		this.tab.set(next);
		(event.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>(`#gc_tab_${next}`)?.focus();
	}

	pickCard(value: string): void {
		this.cardFilter.set(value || null);
	}

	pickPeriod(value: string): void {
		this.period.set(value === 'all' ? 'all' : 'year');
	}

	/** Saves the statement (the card filter applies) as a PDF or an Excel file. */
	async download(format: GiftCardStatementFile, menu?: HTMLDetailsElement): Promise<void> {
		if (menu) menu.open = false;
		try {
			const file = await firstValueFrom(this.gateway.statementFile(format, this.cardFilter()));
			const url = URL.createObjectURL(file);
			const link = document.createElement('a');
			link.href = url;
			link.download = `gift-card-statement.${format}`;
			link.click();
			URL.revokeObjectURL(url);
		} catch {
			this.said.set({ ok: false, words: this.transloco.translate('gc_download_failed') });
		}
	}
}
