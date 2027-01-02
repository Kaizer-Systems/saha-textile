// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { speak } from '@core/accounts/cash-short.testing';
import { runtimeConfig } from '@core/config/runtime-config';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { DAY_REFUSED_SAID, dayRefused } from '@core/date-rules/day-refused.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { choose, chosenIn, isList, optionsOf } from '@shared/ui/select/select.testing';

import { BanksListPage } from './banks-list';
import { BankTransferPopup } from './transfer-popup';

import type { BankAccountRow } from '@saha-textile/contracts';

/** Transfer between bank accounts (brief 26 B6): one contra from one of the business's accounts to another. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const account = (id: string, shortName: string, active = true) =>
	({
		id,
		shortName,
		numberShown: `XX${id}`,
		active,
		kind: 'current',
		usedAt: [],
		lands: [],
	}) as unknown as BankAccountRow;
const ACCOUNTS = [account('b1', 'HDFC main'), account('b2', 'ICICI OD'), account('b3', 'Closed SBI', false)];

afterEach(() => vi.useRealTimers());

function popup(transfer: () => unknown = () => of({ id: 'jv_1' })) {
	TestBed.resetTestingModule();
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = { transfer: vi.fn(transfer) };
	TestBed.configureTestingModule({
		imports: [
			BankTransferPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: BanksGateway, useValue: gateway },
		],
	});
	const fixture = TestBed.createComponent(BankTransferPopup);
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const find = <T extends HTMLElement>(selector: string) => el.querySelector(selector) as T;
	const options = (selector: string) => optionsOf(find(selector)).map((o) => [o.value, o.textContent]);
	const enter = async (selector: string, value: string) => {
		const box = find<HTMLInputElement>(selector);
		if (isList(box)) choose(box, value);
		else {
			box.value = value;
			box.dispatchEvent(new Event('input'));
		}
		await settle(fixture);
	};
	return { fixture, transfer: fixture.componentInstance, modal, gateway, el, find, options, enter };
}

/** Whatever language a case spoke, the next one reads dates in English. */
afterEach(() => setDateLanguage('en'));

describe('the transfer pop-up (B6)', () => {
	it('dates it today in India, offers the accounts in use, and never the paying one to receive', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		// 01:30 on the 28th in Kolkata is still the 27th in UTC.
		vi.setSystemTime(new Date('2026-11-27T20:00:00.000Z'));
		const { fixture, transfer, find, options, enter } = popup();
		expect(transfer.date()).toBe('2026-11-28');
		transfer.start(ACCOUNTS, 'b1');
		await settle(fixture);
		expect([find('h5').id, find('h5').textContent?.trim()]).toEqual(['bank_transfer_title', 'bank_transfer_title']);
		expect(options('#bank_transfer_from')).toEqual([
			['b1', 'HDFC main · XXb1'],
			['b2', 'ICICI OD · XXb2'],
		]);
		expect(options('#bank_transfer_to')).toEqual([
			['', '—'],
			['b2', 'ICICI OD · XXb2'],
		]);
		expect(chosenIn(find('#bank_transfer_from'))).toBe('b1');
		await enter('#bank_transfer_from', 'b2');
		expect([transfer.fromId(), options('#bank_transfer_to').map(([value]) => value)]).toEqual(['b2', ['', 'b1']]);
		expect(find('small.text-muted').textContent?.trim()).toBe('bank_transfer_help');
	});

	it('is ready only with two different accounts, an amount above nothing, a day, and nothing on its way', async () => {
		const { fixture, transfer, find, enter } = popup();
		transfer.start(ACCOUNTS, '');
		await settle(fixture);
		const button = find<HTMLButtonElement>('#bank_transfer_do');
		expect([transfer.ready(), button.disabled]).toEqual([false, true]);
		transfer.fromId.set('b1');
		expect(transfer.ready()).toBe(false);
		await enter('#bank_transfer_to', 'b1');
		await enter('#bank_transfer_amount', '1500.5');
		// The same account on both sides is no transfer.
		expect([transfer.toId(), transfer.amount(), transfer.ready()]).toEqual(['b1', 1500.5, false]);
		transfer.toId.set('b2');
		expect(transfer.ready()).toBe(true);
		for (const amount of [0, -5, null]) {
			transfer.amount.set(amount);
			expect(transfer.ready()).toBe(false);
		}
		transfer.amount.set(10);
		transfer.date.set('');
		expect(transfer.ready()).toBe(false);
		pickDay(find('#bank_transfer_date'), '2027-11-20');
		await settle(fixture);
		expect(transfer.ready()).toBe(false);
		pickDay(find('#bank_transfer_date'), '2026-11-20');
		await settle(fixture);
		transfer.busy.set(true);
		expect(transfer.ready()).toBe(false);
		transfer.busy.set(false);
		fixture.detectChanges();
		expect([transfer.ready(), button.disabled]).toEqual([true, false]);
	});

	it('posts the transfer in paise with its words trimmed, holding the button, and closes on success', async () => {
		const done = new Subject<{ id: string }>();
		const { fixture, transfer, modal, gateway, find, enter } = popup(() => done);
		transfer.start(ACCOUNTS, 'b1');
		await settle(fixture);
		await enter('#bank_transfer_to', 'b2');
		// B11-ED3T: the box takes two decimals at most, so the third is never typed.
		await enter('#bank_transfer_amount', '1234.565');
		expect(find<HTMLInputElement>('#bank_transfer_amount').value).toBe('1234.56');
		pickDay(find('#bank_transfer_date'), '2026-11-26');
		await enter('#bank_transfer_reference', '  UTR 9981  ');
		await enter('#bank_transfer_note', '  Rent float  ');
		find<HTMLButtonElement>('#bank_transfer_do').click();
		fixture.detectChanges();
		expect(gateway.transfer.mock.calls).toEqual([
			[
				{
					fromId: 'b1',
					toId: 'b2',
					amountPaise: 123_456,
					date: '2026-11-26',
					reference: 'UTR 9981',
					note: 'Rent float',
					requestKey: expect.stringMatching(/^bank-transfer-[\w-]{36}$/),
				},
			],
		]);
		expect([transfer.busy(), find<HTMLButtonElement>('#bank_transfer_do').disabled]).toEqual([true, true]);
		done.next({ id: 'jv_7' });
		done.complete();
		await settle(fixture);
		expect([modal.close.mock.calls, transfer.busy(), transfer.problem()]).toEqual([[[true]], false, null]);
	});

	it('posts nothing when not ready, and words a refusal without closing', async () => {
		const answers = [
			throwError(() => ({ error: { message: 'bank_account_off' } })),
			throwError(() => new Error('offline')),
		];
		const { fixture, transfer, modal, gateway, el } = popup(() => answers.shift());
		await transfer.transfer();
		expect(gateway.transfer).not.toHaveBeenCalled();
		transfer.start(ACCOUNTS, 'b1');
		transfer.toId.set('b2');
		transfer.amount.set(50);
		await transfer.transfer();
		fixture.detectChanges();
		expect([transfer.problem(), transfer.busy()]).toEqual(['bank_problem_bank_account_off', false]);
		expect(modal.close).not.toHaveBeenCalled();
		expect(el.querySelector('.alert-danger')?.textContent?.trim()).toBe('bank_problem_bank_account_off');
		await transfer.transfer();
		expect(transfer.problem()).toBe('bank_problem_failed');
		expect(modal.close).not.toHaveBeenCalled();
		// The retry carries the first press's key.
		const keys = gateway.transfer.mock.calls.map((call) => (call as unknown[])[0]) as { requestKey: string }[];
		expect(keys[1]?.requestKey).toBe(keys[0]?.requestKey);
	});

	it.each(['en', 'bn'] as const)('says why a day is refused, and which days work, in %s', async (lang) => {
		const { fixture, transfer, modal, el } = popup(() => throwError(() => dayRefused('bankTransfer.date')));
		const words = speak(lang);
		transfer.start(ACCOUNTS, 'b1');
		transfer.toId.set('b2');
		transfer.amount.set(50);
		await transfer.transfer();
		fixture.detectChanges();
		expect(el.querySelector('.alert-danger')?.textContent?.trim()).toBe(
			`${words['date_field_bankTransfer_date']} ${DAY_REFUSED_SAID[lang]}`,
		);
		expect([modal.close.mock.calls, transfer.busy()]).toEqual([[], false]);
	});

	it('closes without a transfer from the cross or Cancel', () => {
		const { modal, el } = popup();
		(el.querySelector('.btn-close') as HTMLButtonElement).click();
		const cancel = [...el.querySelectorAll('.modal-footer button')].find(
			(b) => b.textContent?.trim() === 'cancel',
		) as HTMLButtonElement;
		cancel.click();
		expect([modal.dismiss.mock.calls.length, (el.querySelector('.btn-close') as HTMLElement).title]).toEqual([
			2,
			'close',
		]);
	});
});

describe('Transfer on the bank accounts list (B6)', () => {
	async function list(answer: () => Promise<unknown>, items: unknown = ACCOUNTS) {
		TestBed.resetTestingModule();
		const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const invalidate = vi.spyOn(queries, 'invalidateQueries');
		const start = vi.fn();
		const modals = { open: vi.fn(() => ({ componentInstance: { start }, result: answer() })) };
		TestBed.configureTestingModule({
			imports: [
				BanksListPage,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				dayRules(istDay(new Date())).provider,
				provideTanStackQuery(queries),
				provideRouter([]),
				{
					provide: BanksGateway,
					useValue: { list: vi.fn(() => of(items === null ? undefined : { items, counts: {} })) },
				},
				{ provide: NgbModal, useValue: modals },
				{ provide: AuthStore, useValue: { permissions: signal(['accounts.index', 'accounts.edit']) } },
			],
		});
		const fixture = TestBed.createComponent(BanksListPage);
		fixture.detectChanges();
		await settle(fixture);
		return { page: fixture.componentInstance, modals, start, invalidate };
	}
	const row = { ...ACCOUNTS[1], row: ACCOUNTS[1] } as never;

	it('offers Transfer to someone who may change the accounts', async () => {
		const { page } = await list(async () => true);
		expect(page.tableConfig().rowActions?.map((a) => [a.actionToPerform, a.icon, a.permission])).toEqual([
			['view', 'ri-eye-line', 'accounts.index'],
			['transfer', 'ri-arrow-left-right-line', 'accounts.edit'],
		]);
	});

	it('opens the pop-up on the account picked, with every account, and reads the accounts again once done', async () => {
		const { page, modals, start, invalidate } = await list(async () => true);
		page.onAction({ actionToPerform: 'transfer', data: row } as never);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(modals.open.mock.calls).toEqual([
			[BankTransferPopup, { centered: true, windowClass: 'theme-modal', ariaLabelledBy: 'bank_transfer_title' }],
		]);
		expect(start.mock.calls).toEqual([[ACCOUNTS, 'b2']]);
		expect(invalidate).toHaveBeenCalledWith({ queryKey: BANK_KEYS.all });
		// Transfer with no account picked opens nothing.
		page.onAction({ actionToPerform: 'transfer' } as never);
		expect(modals.open).toHaveBeenCalledTimes(1);
	});

	it('reads nothing again when the pop-up is closed or dismissed, and offers no accounts before they are read', async () => {
		for (const answer of [async () => false, async () => Promise.reject(new Error('dismissed'))]) {
			const { page, invalidate } = await list(answer);
			invalidate.mockClear();
			await page.transfer(row);
			expect(invalidate).not.toHaveBeenCalled();
		}
		const empty = await list(async () => false, null);
		await empty.page.transfer(row);
		expect(empty.start.mock.calls).toEqual([[[], 'b2']]);
	});
});

describe('the bank gateway’s transfer and location links (B6, B7)', () => {
	it('posts a transfer, and puts exactly the accounts used at a location', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting()],
		});
		const gateway = TestBed.inject(BanksGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/accounts/banks`;
		const write = {
			fromId: 'b1',
			toId: 'b2',
			amountPaise: 100,
			date: '2026-11-28',
			reference: '',
			note: '',
			requestKey: 'bank-transfer-1',
		};
		gateway.transfer(write).subscribe();
		const post = http.expectOne((req) => req.method === 'POST' && req.urlWithParams === `${api}/transfer`);
		expect(post.request.body).toEqual(write);
		post.flush({});
		const turned = { ticked: ['b1'], unticked: ['b2'] };
		gateway.linkLocation('loc/b', turned).subscribe();
		const put = http.expectOne((req) => req.method === 'PUT' && req.urlWithParams === `${api}/location/loc%2Fb`);
		expect(put.request.body).toEqual(turned);
		put.flush([]);
		http.verify();
	});
});
