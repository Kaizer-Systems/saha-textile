// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { MoneyAheadPopup, type AheadPaper } from './money-ahead-popup';
import { PartyOpeningPopup } from './party-opening-popup';
import { PartyOpeningsCard } from './party-openings-card';

import type { PartyOpening, PartyOpenings } from '@saha-textile/contracts';

/** The opening balances of a customer or a supplier on their page, and money paid ahead put on what it pays. */

const h = vi.hoisted(() => ({
	data: undefined as unknown,
	asks: [] as Record<string, unknown>[],
	reason: 'Typed twice',
}));
vi.mock('@core/business/party-openings.gateway', async (original) => ({
	...(await original<typeof import('@core/business/party-openings.gateway')>()),
	injectPartyOpeningsQuery: (id: () => unknown, enabled: () => unknown) => ({
		data: () => (id() && enabled() ? h.data : undefined),
	}),
}));
vi.mock('@features/purchasing/shared/popups', () => ({
	askReason: async (
		_modals: unknown,
		ask: { act: (reason: string) => Promise<unknown> } & Record<string, unknown>,
	) => {
		h.asks.push(ask);
		return h.reason ? ask.act(h.reason).catch((error: unknown) => ((ask['refused'] = error), null)) : null;
	},
}));

const opening = (over: Partial<PartyOpening> = {}) =>
	({
		id: 'open_1',
		side: 'payable',
		kind: 'bill',
		status: 'standing',
		number: 'NT/118',
		date: '2026-02-10',
		dueOn: '2026-02-25',
		amountINR: 47_200,
		paidINR: 20_000,
		version: 1,
		...over,
	}) as PartyOpening;
const openings = (over: Partial<PartyOpenings> = {}): PartyOpenings => ({
	items: [],
	booksStartOn: '2026-04-01',
	closed: null,
	broughtIn: [],
	...over,
});
const line = (over: Partial<PartyOpenings['broughtIn'][number]> = {}) => ({
	voucherId: 'jv_1',
	line: 2,
	name: 'Nila Traders',
	side: 'payable' as const,
	kind: 'bill' as const,
	amountINR: 9_000,
	leftINR: 4_000,
	locationId: 'loc_1',
	...over,
});
const refused = (code: string, params: Record<string, unknown> = {}) =>
	throwError(() => ({ error: { error: { issues: [{ code, message: code, path: [], params }] } } }));

const en = {
	po_problem_opening_over_line: 'Only {{left}} of it is free',
	po_problem_opening_settled: 'Settled',
	purchasing_action_failed: 'Not saved',
};

function setup<T>(
	type: new (...args: never[]) => T,
	gateway: object = {},
	permissions = ['accounts.index', 'accounts.post'],
) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const toasts = { showSuccess: vi.fn(), showError: vi.fn() };
	const modals = { open: vi.fn() };
	const client = { invalidateQueries: vi.fn(async () => undefined) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: NgbModal, useValue: modals },
			{ provide: PartyOpeningsGateway, useValue: gateway },
			{ provide: NotificationService, useValue: toasts },
			{ provide: QueryClient, useValue: client },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
		],
	});
	const fixture = TestBed.createComponent(type as never);
	return {
		fixture,
		page: fixture.componentInstance as T,
		element: fixture.nativeElement as HTMLElement,
		modal,
		modals,
		toasts,
		client,
	};
}
beforeEach(() => {
	h.data = undefined;
	h.asks = [];
	h.reason = 'Typed twice';
});

describe('the opening balances card', () => {
	const card = (data: unknown, gateway: object = {}, permissions?: string[]) => {
		h.data = data;
		const made = setup(PartyOpeningsCard, gateway, permissions);
		made.fixture.componentRef.setInput('businessId', 'biz_1');
		made.fixture.componentRef.setInput('name', 'Nila Traders');
		made.fixture.componentRef.setInput('side', 'payable');
		made.fixture.detectChanges();
		return made;
	};

	it('shows one side’s bills with what is left, advances, and what an import brought in for this party', () => {
		const { element } = card(
			openings({
				items: [
					opening(),
					opening({ id: 'open_2', number: 'NT/90', paidINR: 47_200 }),
					opening({
						id: 'open_3',
						kind: 'advance',
						number: 'PV/7',
						dueOn: null,
						amountINR: 5_000,
						paidINR: 0,
					}),
					opening({ id: 'open_4', side: 'receivable' }),
					opening({ id: 'open_5', status: 'undone' }),
				],
				broughtIn: [line({ name: ' nila traders' }), line({ name: 'Bela' }), line({ side: 'receivable' })],
			}),
		);
		expect([...element.querySelectorAll('h4[id^="opening_"]')].map((each) => each.id)).toEqual([
			'opening_open_1',
			'opening_open_2',
			'opening_open_3',
		]);
		expect(element.querySelector('#opening_open_1')?.textContent).toContain('₹47,200');
		expect(element.querySelector('#opening_open_1')?.textContent).toContain('po_left_due');
		expect(element.querySelector('#opening_open_2')?.textContent).toContain('po_settled');
		expect(element.querySelector('#opening_open_3')?.textContent).toContain('po_kind_payable_advance');
		expect(element.textContent?.match(/po_brought_in/g)).toHaveLength(1);
		expect(element.textContent).toContain('₹4,000');
		expect(element.querySelector('#opening_add_payable')).not.toBeNull();
	});

	it('is not there for someone who may not read the accounts, nor with nothing to show in a closed year', () => {
		expect(card(openings(), {}, []).element.textContent?.trim()).toBe('');
		expect(card(openings({ closed: 'opening_year_closed' })).element.textContent?.trim()).toBe('');
	});

	it('says why nothing can be entered, with no button to', () => {
		const waiting = card(openings({ booksStartOn: null, closed: 'opening_needs_books_start' }));
		expect(waiting.element.textContent).toContain('po_problem_opening_needs_books_start');
		expect(waiting.element.querySelector('#opening_add_payable')).toBeNull();
		const shut = card(openings({ items: [opening()], closed: 'opening_year_closed' }));
		expect(shut.element.querySelector('#opening_undo_open_1')).toBeNull();
	});

	it('opens the form with what it needs, and reads every figure again once one is added', async () => {
		const data = openings();
		const { page, modals, toasts, client } = card(data);
		const start = vi.fn();
		modals.open.mockReturnValueOnce({ componentInstance: { start }, result: Promise.resolve({ id: 'open_9' }) });
		await page.add();
		expect(start).toHaveBeenCalledWith({ id: 'biz_1', name: 'Nila Traders' }, 'payable', data);
		expect(toasts.showSuccess).toHaveBeenCalledWith('po_added');
		expect(client.invalidateQueries).toHaveBeenCalledTimes(3);
		modals.open.mockReturnValueOnce({ componentInstance: { start }, result: Promise.reject(new Error('closed')) });
		await page.add();
		expect(toasts.showSuccess).toHaveBeenCalledTimes(1);
	});

	it('does nothing before its figures are read', async () => {
		const { page, modals } = card(undefined);
		expect([page.items(), page.lines()]).toEqual([[], []]);
		await page.add();
		expect(modals.open).not.toHaveBeenCalled();
	});

	it('undoes one with its reason; a refusal is handed back in words, and Cancel changes nothing', async () => {
		const undo = vi.fn(() => of(opening({ status: 'undone' })) as unknown);
		const { page, toasts } = card(openings({ items: [opening()] }), { undo });
		await page.undo(opening());
		expect(undo).toHaveBeenCalledWith('biz_1', 'open_1', 'Typed twice');
		expect(h.asks[0]).toMatchObject({ params: { number: 'NT/118', amount: '₹47,200' }, help: 'po_undo_help' });
		expect(toasts.showSuccess).toHaveBeenCalledWith('undo_done');
		undo.mockReturnValueOnce(refused('opening_settled'));
		await page.undo(opening());
		expect(h.asks[1]?.['refused']).toEqual({ error: { message: 'Settled' } });
		h.reason = '';
		await page.undo(opening());
		expect(toasts.showSuccess).toHaveBeenCalledTimes(1);
	});
});

describe('entering an opening balance', () => {
	const form = (over: Partial<PartyOpenings> = {}, gateway: object = {}) => {
		const made = setup(PartyOpeningPopup, gateway);
		made.page.start({ id: 'biz_1', name: 'Nila Traders' }, 'payable', openings(over));
		made.fixture.detectChanges();
		return made;
	};

	it('takes a bill with its due day, up to the day before the books start, and sends one key with every press', async () => {
		const add = vi.fn(() => of(opening()) as unknown);
		const { page, element, modal, fixture } = form({}, { add });
		expect(page.last()).toBe('2026-03-31');
		expect(element.querySelector('#opening_line')).toBeNull();
		expect(page.canSave()).toBe(false);
		page.number.set(' NT/118 ');
		page.date.set('2026-02-10');
		page.amount.set('47,200');
		expect(page.canSave()).toBe(false);
		page.dueOn.set('2026-02-09');
		fixture.detectChanges();
		expect(page.canSave()).toBe(false);
		page.dueOn.set('2026-02-25');
		page.note.set(' Loom parts ');
		fixture.detectChanges();
		(element.querySelector('#opening_confirm') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(modal.close).toHaveBeenCalledWith(opening()));
		await page.save();
		const [[id, first], [, second]] = add.mock.calls as unknown as [string, Record<string, unknown>][];
		expect([id, first]).toEqual([
			'biz_1',
			{
				requestKey: expect.stringMatching(/^party-opening-[\w-]{36}$/),
				side: 'payable',
				kind: 'bill',
				number: 'NT/118',
				date: '2026-02-10',
				dueOn: '2026-02-25',
				amountINR: 47_200,
				note: 'Loom parts',
				broughtIn: null,
			},
		]);
		expect(second?.['requestKey']).toBe(first?.['requestKey']);
	});

	it('is a part of the sum an import brought in under this party’s name; an advance is of its own', async () => {
		const add = vi.fn(() => refused('opening_over_line', { leftINR: 4_000 }) as unknown);
		const { page, element, modal, fixture } = form(
			{ broughtIn: [line({ name: 'Bela', line: 1 }), line(), line({ kind: 'advance', line: 3, name: 'Other' })] },
			{ add },
		);
		expect(page.line()).toBe('jv_1:2');
		expect(element.querySelectorAll('#opening_line option')).toHaveLength(3);
		page.number.set('NT/1');
		page.date.set('2026-02-10');
		page.dueOn.set('2026-02-25');
		page.amount.set('9000');
		await page.save();
		expect(add).toHaveBeenCalledWith(
			'biz_1',
			expect.objectContaining({ broughtIn: { voucherId: 'jv_1', line: 2 } }),
		);
		expect(page.error()).toBe('Only ₹4,000 of it is free');
		fixture.detectChanges();
		expect(element.querySelector('.alert')?.textContent).toContain('Only ₹4,000');
		expect(modal.close).not.toHaveBeenCalled();
		page.setKind('advance');
		expect(page.line()).toBe('');
		fixture.detectChanges();
		expect(element.querySelector('#opening_due')).toBeNull();
		await page.save();
		expect(add).toHaveBeenLastCalledWith(
			'biz_1',
			expect.objectContaining({ kind: 'advance', dueOn: null, broughtIn: null }),
		);
	});

	it('sends nothing while a field is missing, and names no last day before the books have a start', async () => {
		const add = vi.fn();
		expect(setup(PartyOpeningPopup).page.lines()).toEqual([]);
		const { page } = form({ booksStartOn: null }, { add });
		expect(page.last()).toBe('');
		await page.save();
		expect(add).not.toHaveBeenCalled();
		expect(page.day('2026-02-10')).toContain('2026');
	});

	it('says what an answer with no words of its own means', async () => {
		const { page } = form({}, { add: () => throwError(() => new Error('down')) });
		page.number.set('NT/1');
		page.date.set('2026-02-10');
		page.dueOn.set('2026-02-10');
		page.amount.set('1');
		await page.save();
		expect(page.error()).toBe('Not saved');
	});
});

describe('money paid ahead put on what it pays', () => {
	const papers: AheadPaper[] = [
		{ kind: 'purchaseEntry', id: 'pe_1', number: 'PE/1', leftINR: 2_100 },
		{ kind: 'openingBill', id: 'open_1', number: 'NT/118', leftINR: 4_000 },
	];
	const popup = (side: 'payable' | 'receivable', held: number, list = papers, gateway: object = {}) => {
		const made = setup(MoneyAheadPopup, gateway);
		made.page.start({ id: 'biz_1', name: 'Nila Traders' }, side, held, list);
		made.fixture.detectChanges();
		return made;
	};

	it('an advance goes on the oldest bill first, as much as fits, on the day typed', async () => {
		const useAdvance = vi.fn(() => of({ advanceHeldINR: 2_900 }) as unknown);
		const { page, element, modal, fixture } = popup('payable', 5_000, papers, { useAdvance });
		expect([page.paperId(), page.amount()]).toEqual(['pe_1', '2100']);
		page.choose('open_1');
		expect(page.amount()).toBe('4000');
		page.amount.set('4000.01');
		fixture.detectChanges();
		expect([page.tooMuch(), page.canSave()]).toEqual([true, false]);
		expect(element.querySelector('.text-danger')).not.toBeNull();
		await page.save();
		expect(useAdvance).not.toHaveBeenCalled();
		page.amount.set('1,500');
		page.date.set('2026-11-12');
		await page.save();
		expect(useAdvance).toHaveBeenCalledWith('biz_1', {
			requestKey: expect.stringMatching(/^money-ahead-[\w-]{36}$/),
			kind: 'openingBill',
			id: 'open_1',
			amountINR: 1_500,
			date: '2026-11-12',
		});
		expect(modal.close).toHaveBeenCalledWith({ advanceHeldINR: 2_900 });
		page.amount.set('');
		expect([page.tooMuch(), page.canSave()]).toEqual([false, false]);
		await page.save();
		expect(useAdvance).toHaveBeenCalledTimes(1);
	});

	it('a customer’s goes on the oldest first, or on the order picked', async () => {
		const useAccountMoney = vi.fn(() => of({}) as unknown);
		const orders: AheadPaper[] = [
			{ kind: 'order', id: 'ord_1', number: 'ORD/1', leftINR: 1_000 },
			{ kind: 'order', id: 'ord_2', number: 'ORD/2', leftINR: 1_500 },
		];
		const { page, element } = popup('receivable', 2_000, orders, { useAccountMoney });
		expect(element.querySelector('#ahead_date')).toBeNull();
		expect([page.paperId(), page.amount()]).toEqual(['', '2000']);
		await page.save();
		expect(useAccountMoney).toHaveBeenCalledWith(
			'biz_1',
			expect.objectContaining({ amountINR: 2_000, allocations: [] }),
		);
		page.choose('ord_1');
		await page.save();
		expect(useAccountMoney).toHaveBeenLastCalledWith(
			'biz_1',
			expect.objectContaining({ amountINR: 1_000, allocations: [{ orderId: 'ord_1', amountINR: 1_000 }] }),
		);
	});

	it('keeps a refusal in the box, and has nothing to offer with no paper', async () => {
		const failing = popup('payable', 100, papers, { useAdvance: () => refused('something_new') });
		await failing.page.save();
		expect(failing.page.error()).toBe('Not saved');
		failing.fixture.detectChanges();
		expect(failing.element.querySelector('.alert')).not.toBeNull();
		const none = popup('payable', 100, []);
		expect([none.page.paperId(), none.page.canSave()]).toEqual(['', false]);
	});
});
