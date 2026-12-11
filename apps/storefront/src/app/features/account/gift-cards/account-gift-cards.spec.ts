import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';

import { AccountGiftCards, entriesIn, entryKey, lotShare } from './account-gift-cards';

import type { GiftCardEntry, ShopGiftCardLot, ShopGiftCards } from '@saha-textile/contracts';

const mineData = signal<ShopGiftCards | undefined>(undefined);
const statementData = signal<{ entries: GiftCardEntry[] } | undefined>(undefined);
let statementArgs: { cardId: () => string | null; enabled: () => boolean } | null = null;
vi.mock('@core/gift-cards/gift-cards.gateway', async (original) => ({
	...(await original<typeof import('@core/gift-cards/gift-cards.gateway')>()),
	injectMyGiftCardsQuery: (locale: () => string) => (locale(), { data: mineData, isError: () => false }),
	injectGiftCardStatementQuery: (cardId: () => string | null, enabled: () => boolean) => {
		statementArgs = { cardId, enabled };
		return { data: statementData, isPending: () => false };
	},
}));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join(',')})` : key;

const lot = (over: Partial<ShopGiftCardLot> = {}): ShopGiftCardLot => ({
	lotId: 'lot_1',
	cardId: 'gc_1',
	last4: '7Q4R',
	kind: 'loaded',
	fromName: 'Ananya',
	orderNumber: null,
	designName: 'Durga Puja',
	textTone: 'light',
	wordsSide: 'left',
	sizes: [],
	amountINR: 5000,
	leftINR: 2000,
	addedOn: '2026-01-12',
	expiresOn: '2027-01-10',
	graceDays: null,
	state: 'active',
	usedUpOn: null,
	...over,
});

const entry = (over: Partial<GiftCardEntry>): GiftCardEntry =>
	({
		id: 'e1',
		cardId: 'gc_1',
		last4: '7Q4R',
		kind: 'spent',
		amountINR: -3000,
		cardBalanceINR: 2000,
		balanceINR: 2000,
		orderNumber: 'SO/26-27/000142',
		until: null,
		party: null,
		at: '2026-12-02T10:00:00.000Z',
		...over,
	}) as GiftCardEntry;

const render = (gatewayOver: Record<string, unknown> = {}) => {
	const gateway = {
		add: vi.fn(() =>
			of({ cardId: 'gc_2', last4: '2KX9', amountINR: 5000, expiresOn: '2027-12-07', balanceINR: 7000 }),
		),
		statementFile: vi.fn(() => of(new Blob(['%PDF']))),
		...gatewayOver,
	};
	const queries = { invalidateQueries: vi.fn(async () => undefined) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: GiftCardsGateway, useValue: gateway },
			{ provide: QueryClient, useValue: queries },
			{ provide: TranslocoService, useValue: { translate: t } },
			{ provide: ACTIVE_LOCALE, useValue: 'en' },
		],
	});
	TestBed.overrideComponent(AccountGiftCards, { set: { imports: [], template: '' } });
	return { page: TestBed.createComponent(AccountGiftCards).componentInstance, gateway, queries };
};

const typed = (value: string, inputType?: string) => {
	const input = document.createElement('input');
	input.value = value;
	const event = inputType ? new InputEvent('input', { inputType }) : new Event('input');
	Object.defineProperty(event, 'target', { value: input });
	return { event, input };
};

afterEach(() => {
	mineData.set(undefined);
	statementData.set(undefined);
	vi.restoreAllMocks();
});

describe('Account › Gift cards and wallet (brief S6)', () => {
	it('words each statement row, picks the period’s rows and fills each lot’s bar', () => {
		expect(entryKey({ kind: 'added', party: 'Rohan' })).toBe('gc_entry_added_from');
		expect(entryKey({ kind: 'added', party: null })).toBe('gc_entry_added');
		expect(entryKey({ kind: 'sold', party: 'Ananya Das' })).toBe('gc_entry_sold_to');
		expect(entryKey({ kind: 'refund', party: null })).toBe('gc_entry_refund');
		const rows = [entry({ at: '2026-12-02T10:00:00Z' }), entry({ id: 'e0', at: '2025-11-02T10:00:00Z' })];
		expect(entriesIn(rows, 'all')).toHaveLength(2);
		expect(entriesIn(rows, 'year', new Date('2026-12-07T00:00:00Z'))).toHaveLength(1);
		expect(entriesIn(rows, 'year').length).toBeLessThanOrEqual(2);
		expect(lotShare(lot())).toBe(40);
		expect(lotShare(lot({ amountINR: 0, leftINR: 0 }))).toBe(0);
	});

	it('shows the two balances and the next expiry in words', () => {
		const { page } = render();
		expect(page.mine()).toBeNull();
		expect(page.nextExpiry()).toBe('');
		mineData.set({
			balanceINR: 3200,
			nextExpiry: { amountINR: 2000, on: '2027-01-10' },
			lots: [lot()],
			cards: [{ cardId: 'gc_1', last4: '7Q4R', fromName: 'Ananya' }],
			walletINR: 500,
		});
		expect(page.nextExpiry()).toMatch(/^gc_next_expiry\(₹2,000,10 Jan,\d+\)$/);
		expect(page.rupees2(3200)).toBe('₹3,200.00');
		expect(page.whole(5000)).toBe('₹5,000');
		expect(page.day('2027-12-07')).toBe('7 Dec 2027');
	});

	it('words each lot: what is left, a refund and its days, used up', () => {
		const { page } = render();
		expect(page.lotLine(lot())).toBe('gc_lot_left(₹2,000,₹5,000,12 Jan 2026)');
		expect(page.lotLine(lot({ kind: 'refund', amountINR: 1200, addedOn: '2027-01-05', graceDays: 90 }))).toBe(
			'gc_lot_refund_grace(₹1,200,5 Jan 2027,90)',
		);
		expect(page.lotLine(lot({ kind: 'refund', amountINR: 1200, addedOn: '2027-01-05' }))).toBe(
			'gc_lot_refund(₹1,200,5 Jan 2027,0)',
		);
		expect(page.lotLine(lot({ state: 'used_up', usedUpOn: '2026-11-02' }))).toBe('gc_lot_used_up_on(2 Nov 2026)');
		expect(page.lotLine(lot({ state: 'used_up' }))).toBe('gc_lot_left(₹2,000,₹5,000,12 Jan 2026)');
		expect(page.barLabel(lot())).toBe('gc_bar_label(₹2,000,₹5,000)');
		expect(page.chip(lot()).key).toBe('gc_chip_expires');
	});

	it('words the statement and its amounts, signed', () => {
		const { page } = render();
		statementData.set({
			entries: [entry({}), entry({ id: 'e2', kind: 'added', amountINR: 0, cardBalanceINR: 5000 })],
		});
		page.pickPeriod('all');
		expect(page.entries()).toHaveLength(2);
		expect(page.entryWords(entry({}))).toBe('gc_entry_spent(SO/26-27/000142,)');
		expect(page.entryWords(entry({ kind: 'expired', orderNumber: null }))).toBe('gc_entry_expired(,)');
		expect(page.signed(entry({}))).toBe('− ₹3,000.00');
		expect(page.amountOf(entry({ kind: 'added', amountINR: 0, cardBalanceINR: 5000 }))).toBe(5000);
		page.pickPeriod('year');
		expect(page.period()).toBe('year');
		statementData.set(undefined);
		expect(page.entries()).toEqual([]);
	});

	it('filters the statement by card, and reads it only on its tab', () => {
		const { page } = render();
		const args = statementArgs as NonNullable<typeof statementArgs>;
		expect(args.enabled()).toBe(false);
		page.pickTab('statement');
		expect(args.enabled()).toBe(true);
		page.pickCard('gc_1');
		expect(args.cardId()).toBe('gc_1');
		page.pickCard('');
		expect(args.cardId()).toBeNull();
	});

	it('moves between tabs with the arrow keys', () => {
		const { page } = render();
		const list = document.createElement('div');
		for (const tab of page.tabs) {
			const button = document.createElement('button');
			button.id = `gc_tab_${tab}`;
			list.append(button);
		}
		document.body.append(list);
		const press = (key: string, target: Element) => {
			const event = new KeyboardEvent('keydown', { key });
			Object.defineProperty(event, 'currentTarget', { value: target });
			page.moveTab(event);
			return event;
		};
		press('ArrowRight', list.children[0] as Element);
		expect(page.tab()).toBe('statement');
		expect(document.activeElement?.id).toBe('gc_tab_statement');
		press('ArrowLeft', list.children[1] as Element);
		press('ArrowLeft', list.children[0] as Element);
		expect(page.tab()).toBe('wallet');
		expect(press('Enter', list.children[2] as Element).defaultPrevented).toBe(false);
		expect(page.tab()).toBe('wallet');
		press('ArrowRight', document.createElement('button'));
		expect(page.tab()).toBe('cards');
		const lone = document.createElement('div');
		const button = document.createElement('button');
		lone.append(button);
		press('ArrowRight', button);
		expect(page.tab()).toBe('statement');
		list.remove();
	});

	it('formats the code as it is typed', () => {
		const { page } = render();
		const first = typed('k9tm');
		page.typeCode(first.event);
		expect(first.input.value).toBe('K9TM-');
		expect(page.code()).toBe('K9TM-');
		const back = typed('K9TM', 'deleteContentBackward');
		page.typeCode(back.event);
		expect(page.code()).toBe('K9TM');
	});

	it('adds a code, says how much and until when, and reads the cards again', async () => {
		const { page, gateway, queries } = render();
		await page.addCode();
		expect(gateway.add).not.toHaveBeenCalled();
		expect(page.said()).toEqual({ ok: false, words: 'gc_add_gift_card_code_wrong' });
		page.code.set('K9TM-4WQ2-7Q4R-2KX9');
		await page.addCode();
		expect(gateway.add).toHaveBeenCalledWith({ code: 'K9TM-4WQ2-7Q4R-2KX9' });
		expect(page.said()).toEqual({ ok: true, words: 'gc_added(₹5,000,7 Dec 2027)' });
		expect(page.code()).toBe('');
		expect(queries.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['gift-cards'] });
		page.adding.set(true);
		await page.addCode();
		expect(gateway.add).toHaveBeenCalledOnce();
	});

	it('says why a code was refused, with when adding opens again', async () => {
		const add = vi.fn(() =>
			throwError(() => ({
				error: {
					error: { issues: [{ code: 'gift_card_adding_paused', params: { until: '2026-12-07T05:15:00Z' } }] },
				},
			})),
		);
		const { page } = render({ add });
		page.code.set('XXXX');
		await page.addCode();
		expect(page.said()).toEqual({ ok: false, words: 'gc_add_gift_card_adding_paused(10:45 am)' });
		expect(page.adding()).toBe(false);
	});

	it('downloads the statement as a file, and says so when it can’t', async () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
		const create = vi.fn(() => 'blob:statement');
		const revoke = vi.fn();
		vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
		const { page, gateway } = render();
		const menu = document.createElement('details');
		menu.open = true;
		page.pickCard('gc_1');
		await page.download('pdf', menu);
		expect(menu.open).toBe(false);
		expect(gateway.statementFile).toHaveBeenCalledWith('pdf', 'gc_1');
		expect(click).toHaveBeenCalledOnce();
		expect(revoke).toHaveBeenCalledWith('blob:statement');
		await page.download('xlsx');
		expect(gateway.statementFile).toHaveBeenLastCalledWith('xlsx', 'gc_1');

		const failing = render({ statementFile: vi.fn(() => throwError(() => new Error('offline'))) });
		await failing.page.download('pdf');
		expect(failing.page.said()).toEqual({ ok: false, words: 'gc_download_failed' });
		vi.unstubAllGlobals();
	});
});
