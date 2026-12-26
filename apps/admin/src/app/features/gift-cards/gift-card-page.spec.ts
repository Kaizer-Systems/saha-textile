import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { type TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GIFT_CARD_REFUSALS, refusedGiftCard } from '@core/gift-cards/gift-card-refusals.testing';
import { GIFT_CARD_KEYS, GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { GiftCardPage } from './gift-card-page';

import type { AdminGiftCardDetail, GiftCardEntry, GiftCardLot } from '@saha-textile/contracts';

/** One gift card (brief A2): the card, its lots with why each date, its statement, Resend, Block, Refund to buyer. */

const lot = (more: Partial<GiftCardLot> = {}): GiftCardLot =>
	({
		id: 'l1',
		kind: 'loaded',
		amountINR: 5000,
		leftINR: 2000,
		expiresOn: '2027-01-10',
		why: { rule: 'validity', months: 12 },
		source: {},
		...more,
	}) as GiftCardLot;

const entry = (more: Partial<GiftCardEntry> = {}): GiftCardEntry =>
	({
		id: 'e1',
		at: '2026-01-10T10:00:00.000Z',
		kind: 'sold',
		amountINR: 5000,
		cardBalanceINR: 5000,
		party: 'Ananya Das',
		orderNumber: null,
		document: null,
		note: '',
		voucherNumber: 'RC/25-26/000530',
		...more,
	}) as GiftCardEntry;

const detail = (more: Partial<AdminGiftCardDetail['card']> = {}, can = true): AdminGiftCardDetail =>
	({
		card: {
			id: 'g1',
			last4: '7Q4R',
			amountINR: 5000,
			designName: { en: 'Durga Puja', bn: 'দুর্গাপুজো' },
			textTone: 'light',
			recipientName: 'Priya',
			fromName: 'Ananya',
			boughtBy: { customerId: 'c1', name: 'Ananya Das' },
			heldBy: { customerId: 'c2', name: 'Priya Sharma' },
			soldOn: '2026-01-10',
			addedAt: '2026-01-12T10:00:00.000Z',
			orderNumber: 'SO/25-26/000077',
			expiresOn: '2027-01-10',
			blocked: null,
			promo: null,
			...more,
		},
		lots: [lot(), lot({ id: 'l2', kind: 'refund', source: { orderNumber: 'SO/26-27/000142' } } as never)],
		entries: [
			entry(),
			entry({ id: 'e2', kind: 'spent', amountINR: -3000, cardBalanceINR: 2000, orderNumber: 'SO/1' }),
		],
		sizes: [],
		remindOn: ['2026-12-11', '2027-01-03'],
		can: { resend: can, block: can, refundToBuyer: can },
	}) as unknown as AdminGiftCardDetail;

/** Sending again and blocking ask Edit customers; giving the money back asks Give money back (23 Dec 2026). */
const EVERY_RIGHT = ['customer.update', 'refund.action'];

async function render(data: AdminGiftCardDetail | null = detail(), id = 'g1', permissions = EVERY_RIGHT) {
	TestBed.resetTestingModule();
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	if (data) queries.setQueryData(GIFT_CARD_KEYS.card(id), data);
	vi.spyOn(queries, 'invalidateQueries').mockResolvedValue(undefined);
	const modal = { close: vi.fn() };
	const modals = { open: vi.fn(() => modal) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const gateway = {
		resend: vi.fn(() => of({})),
		block: vi.fn(() => of({})),
		refundToBuyer: vi.fn(() => of({})),
	};
	TestBed.configureTestingModule({
		imports: [
			GiftCardPage,
			TranslocoTestingModule.forRoot({
				langs: GIFT_CARD_REFUSALS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			provideTanStackQuery(queries),
			{
				provide: ActivatedRoute,
				useValue: { paramMap: new BehaviorSubject(convertToParamMap(id ? { id } : {})) },
			},
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: GiftCardsGateway, useValue: gateway },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
		],
	});
	const fixture = TestBed.createComponent(GiftCardPage);
	fixture.detectChanges();
	await fixture.whenStable();
	fixture.detectChanges();
	const page = fixture.componentInstance;
	return { fixture, page, el: fixture.nativeElement as HTMLElement, modal, modals, notifier, gateway, queries };
}

const template = {} as TemplateRef<unknown>;

describe('one gift card’s page', () => {
	it('shows the card, its facts, its lots and its statement', async () => {
		const { page, el } = await render();
		expect(page.title()).toBe('gc_card_title •••• 7Q4R');
		expect(page.occasion()).toBe('Durga Puja');
		expect(page.reminders()).toBe('gc_reminders_on');
		expect(el.querySelectorAll('#gc_lots tbody tr')).toHaveLength(2);
		expect(el.querySelectorAll('#gc_statement tbody tr')).toHaveLength(2);
		expect(el.querySelector('#gc_resend')).not.toBeNull();
		expect(el.querySelector('#gc_refund_buyer')).not.toBeNull();
		const [loaded, refund] = page.view()?.lots ?? [];
		expect(page.lotName(loaded as GiftCardLot)).toBe('gc_lot_loaded');
		expect(page.lotName(refund as GiftCardLot)).toBe('gc_lot_refund');
		expect(page.why(loaded as GiftCardLot)).toBe('gc_why_validity');
		const [sold, spent] = page.view()?.entries ?? [];
		expect(page.what(sold as GiftCardEntry)).toBe('gc_entry_sold');
		expect(page.amount(spent as GiftCardEntry)).toBe('−3,000.00');
		expect(page.money(2000)).toBe('2,000.00');
		expect(page.day(null)).toBe('—');
	});

	it('shows a promotional or blocked card, with no buttons it may not use', async () => {
		const { el, page } = await render(
			detail(
				{
					boughtBy: null,
					heldBy: null,
					orderNumber: null,
					designName: {},
					promo: { issuedBy: 'u1', issuedByName: 'Owner', reason: 'Puja offer' },
					blocked: { at: '2026-02-01T10:00:00.000Z', by: 'u1', reason: 'Lost' },
				} as never,
				false,
			),
		);
		expect(page.occasion()).toBe('');
		expect(el.textContent).toContain('Puja offer');
		expect(el.querySelector('#gc_resend')).toBeNull();
		expect(el.querySelector('#gc_block')).toBeNull();
		expect(el.querySelector('#gc_refund_buyer')).toBeNull();
	});

	it('shows each button only to someone who may use it', async () => {
		const buttons = async (...permissions: string[]) => {
			const { el } = await render(detail(), 'g1', permissions);
			return ['#gc_resend', '#gc_block', '#gc_refund_buyer'].map((id) => el.querySelector(id) !== null);
		};
		expect(await buttons()).toEqual([false, false, false]);
		expect(await buttons('customer.update')).toEqual([true, true, false]);
		expect(await buttons('refund.action')).toEqual([false, false, true]);
	});

	it('reads nothing without an id, and says nothing until the card is read', async () => {
		const { page } = await render(null, '');
		expect(page.view()).toBeNull();
		expect(page.title()).toBe('gc_card_title •••• ');
		expect(page.occasion()).toBe('');
		expect(page.reminders()).toBe('');
		expect(page.what(entry({ kind: 'added' }))).toBe('gc_entry_added');
	});

	it('names the occasion in the admin’s language, else in English', async () => {
		const { page } = await render(detail({ designName: { en: 'Wedding' } } as never));
		expect(page.occasion()).toBe('Wedding');
		const both = await render();
		TestBed.inject(TranslocoService).setActiveLang('bn');
		expect(both.page.occasion()).toBe('দুর্গাপুজো');
		TestBed.inject(TranslocoService).setActiveLang('en');
		const english = await render(detail({ designName: { en: 'Wedding' } } as never));
		TestBed.inject(TranslocoService).setActiveLang('bn');
		expect(english.page.occasion()).toBe('Wedding');
	});

	it('resends to the holder, and says so', async () => {
		const { page, gateway, notifier, queries } = await render();
		await page.resend();
		expect(gateway.resend).toHaveBeenCalledWith('g1');
		expect(notifier.showSuccess).toHaveBeenCalledWith('gc_resent');
		expect(queries.invalidateQueries).toHaveBeenCalledWith({ queryKey: GIFT_CARD_KEYS.all });
		expect(page.busy()).toBe(false);
	});

	it('blocks with a reason, and keeps the popup when that fails', async () => {
		const { page, gateway, notifier, modals, modal } = await render();
		await page.block();
		expect(modal.close).not.toHaveBeenCalled();
		page.reason.set('old');
		page.openBlock(template);
		expect(page.reason()).toBe('');
		expect(modals.open).toHaveBeenCalledWith(template, { centered: true });
		page.reason.set('  Lost in the post  ');
		await page.block();
		expect(gateway.block).toHaveBeenCalledWith('g1', 'Lost in the post');
		expect(modal.close).toHaveBeenCalled();
		gateway.block.mockReturnValueOnce(throwError(() => new Error('nope')));
		await page.block();
		expect(notifier.showError).toHaveBeenCalled();
	});

	it('refunds the buyer from its popup', async () => {
		const { page, gateway, modal } = await render();
		await page.refund();
		expect(gateway.refundToBuyer).toHaveBeenCalledWith('g1');
		page.openRefund(template);
		await page.refund();
		expect(modal.close).toHaveBeenCalledTimes(1);
	});
});

describe('Block and Refund to buyer when the server refuses', () => {
	const refusal = (code: string) => () => throwError(() => refusedGiftCard(code));

	it('Block stays open with the reason typed and says why; it closes once the card is blocked', async () => {
		const { page, gateway, notifier, modal } = await render();
		page.openBlock(template);
		page.reason.set('Lost in the post');
		gateway.block.mockImplementationOnce(refusal('gift_card_already_stopped') as never);
		await page.block();
		expect(notifier.showError.mock.calls).toEqual([
			[GIFT_CARD_REFUSALS.en['gc_refusal_gift_card_already_stopped']],
		]);
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		expect(modal.close).not.toHaveBeenCalled();
		expect([page.reason(), page.busy()]).toEqual(['Lost in the post', false]);
		await page.block();
		expect(gateway.block).toHaveBeenLastCalledWith('g1', 'Lost in the post');
		expect(modal.close).toHaveBeenCalledTimes(1);
	});

	it('Refund to buyer stays open and says why; it closes once the money went back', async () => {
		const { page, gateway, notifier, modal } = await render();
		page.openRefund(template);
		gateway.refundToBuyer.mockImplementationOnce(refusal('gift_card_refund_not_allowed') as never);
		await page.refund();
		expect(notifier.showError.mock.calls).toEqual([
			[GIFT_CARD_REFUSALS.en['gc_refusal_gift_card_refund_not_allowed']],
		]);
		expect(modal.close).not.toHaveBeenCalled();
		await page.refund();
		expect(notifier.showSuccess).toHaveBeenCalledWith('gc_refunded');
		expect(modal.close).toHaveBeenCalledTimes(1);
	});
});
