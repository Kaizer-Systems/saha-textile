import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { CompanyGateway } from '@core/company/company.gateway';
import { refusedDay } from '@core/date-rules/day-limits.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CompanyTurnover } from './company-turnover';

import type { EInvoiceByTurnover, TurnoverRow, TurnoverStatus } from '@saha-textile/contracts';

/** Settings › Company › Turnover by year: who confirmed each year, and a year confirmed or put right, in its real words. */

const h = vi.hoisted(() => ({ reveal: vi.fn() }));
vi.mock('@shared/utils/reveal-opened', () => ({ revealOpened: h.reveal }));

const MITA = {
	financialYear: '2024-25',
	businessINR: 4_875_000,
	professionINR: 0,
	confirmedAt: '2025-04-05T06:00:00.000Z',
	confirmedBy: 'adm_1',
	note: 'From the return',
};
const STATUS: TurnoverStatus = {
	financialYear: '2025-26',
	readIn: '2026-27',
	record: null,
	years: [MITA],
	rows: [
		{ financialYear: '2025-26', record: null, confirmedByName: null },
		{ financialYear: '2024-25', record: MITA, confirmedByName: 'Mita' },
	],
	earlier: ['2023-24', '2022-23'],
	eInvoice: {
		needed: false,
		limitINR: 5_00_00_000,
		since: '2017-18',
		missingYears: ['2017-18', '2018-19', '2025-26'],
	},
	updatedAt: '2026-12-01T00:00:00.000Z',
};

interface Options {
	status?: TurnoverStatus;
	lang?: 'en' | 'bn';
	canEdit?: boolean;
	opened?: string;
}
async function open({ status = STATUS, lang = 'en', canEdit = true, opened }: Options = {}) {
	const gateway = { turnover: vi.fn(() => of(status)), confirmTurnover: vi.fn((_write: unknown) => of([])) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [CompanyTurnover, TranslocoTestingModule.forRoot({ langs: { en: {}, bn: {} } })],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { queryParamMap: convertToParamMap(opened ? { open: opened } : {}) } },
			},
			{ provide: CompanyGateway, useValue: gateway },
			{ provide: AuthStore, useValue: { permissions: signal(canEdit ? ['company.edit'] : []) } },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	speak(lang);
	const fixture = TestBed.createComponent(CompanyTurnover);
	const page = fixture.nativeElement as HTMLElement;
	const settle = async () => {
		for (let i = 0; i < 3; i += 1) {
			await new Promise((done) => setTimeout(done, 0));
			fixture.detectChanges();
		}
	};
	await vi.waitFor(() => (fixture.detectChanges(), expect(page.querySelector('#co_turnover')).not.toBeNull()));
	await settle();
	const at = <T extends HTMLElement>(id: string) => page.querySelector(`#${id}`) as T;
	const type = async (id: string, text: string) => {
		const box = at<HTMLInputElement>(id);
		box.value = text;
		box.dispatchEvent(new Event('input'));
		await settle();
	};
	const press = async (id: string) => {
		at<HTMLButtonElement>(id).click();
		await settle();
	};
	const text = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
	const years = () => [...page.querySelectorAll('tbody tr td:first-child')].map(text);
	/** The card read again, as after a confirmation or when the page comes back into view. */
	const reads = async (next: Partial<TurnoverStatus>) => {
		gateway.turnover.mockReturnValue(of({ ...status, ...next }));
		await fixture.componentInstance.query.refetch();
		await settle();
	};
	const words = (selector: string) => text(page.querySelector(selector));
	const cells = (year: string) => [...page.querySelectorAll(`#co_turnover_${year} td`)].slice(0, 4).map(text);
	const all = { c: fixture.componentInstance, fixture, page, gateway, notifier };
	return { ...all, at, type, press, words, cells, years, reads, settle };
}

beforeEach(() => h.reveal.mockClear());
afterEach(() => setDateLanguage('en'));

describe('Turnover by year', () => {
	it('adds no year before GST’s first, however often the button is pressed before it goes away', async () => {
		const { c, years, settle } = await open();
		for (let press = 0; press < 3; press += 1) c.addEarlier();
		await settle();
		expect(years()).toEqual(['2025-26', '2024-25', '2023-24', '2022-23']);
		expect(c.nextEarlier()).toBeNull();
	});

	it('has no year to show, add or send while the card is still being read', async () => {
		const { c, fixture, gateway, page } = await open();
		gateway.turnover.mockReturnValue(NEVER);
		TestBed.inject(QueryClient).clear();
		const unread = TestBed.createComponent(CompanyTurnover);
		unread.detectChanges();
		expect([unread.componentInstance.rows(), unread.componentInstance.nextEarlier()]).toEqual([[], null]);
		const [row] = c.rows() as [TurnoverRow];
		expect(unread.componentInstance.of(row).openedOn.updatedAt).toBeNull();
		expect((unread.nativeElement as HTMLElement).querySelector('tbody')).toBeNull();
		expect(page.querySelector('tbody')).not.toBeNull();
		fixture.destroy();
	});

	it('shows a row a year with who confirmed it, and which year this year’s TDS reads', async () => {
		const { words, cells, page } = await open();
		expect(cells('2024-25')).toEqual(['2024-25', '₹48,75,000', '₹0', 'Mita · 5 Apr 2025']);
		expect(cells('2025-26')[3]).toBe('Not confirmed');
		expect(words('#co_turnover small.help-text')).toBe('For TDS in 2026-27 the app reads 2025-26.');
		expect(page.querySelector('#co_turnover_locked')).toBeNull();
		expect(h.reveal).not.toHaveBeenCalled();
	});

	it('says whether e-invoices are needed, and names the years missing while it can’t be told', async () => {
		const say = async (eInvoice: Partial<EInvoiceByTurnover> | null, lang: 'en' | 'bn' = 'en') => {
			const asked = eInvoice && { ...(STATUS.eInvoice as EInvoiceByTurnover), ...eInvoice };
			return (await open({ status: { ...STATUS, eInvoice: asked }, lang })).words('#co_turnover_einvoice');
		};
		expect(await say({})).toBe(
			'E-invoices: the app can’t tell yet. They are needed once any year since 2017-18 is above ₹5 crore. No confirmed year is. Not confirmed: 2017-18 to 2018-19 and 2025-26. Until it can tell, the app makes none.',
		);
		expect(await say({ missingYears: ['2024-25'] }, 'bn')).toBe(
			'ই-ইনভয়েস: অ্যাপ এখনও বলতে পারছে না। 2017-18 থেকে কোনো বছরের টার্নওভার ₹5 কোটি পেরোলে ই-ইনভয়েস লাগে। নিশ্চিত করা কোনো বছর তা পেরোয়নি। নিশ্চিত নয়: 2024-25। বলতে না পারা পর্যন্ত অ্যাপ ই-ইনভয়েস বানায় না।',
		);
		expect(await say({ needed: true, missingYears: [] })).toBe(
			'E-invoices: needed. A confirmed year is above ₹5 crore, the limit for any year since 2017-18.',
		);
		expect(await say({ missingYears: [] })).toBe(
			'E-invoices: not needed. No year since 2017-18 is above ₹5 crore.',
		);
		expect(await say(null)).toBeNull();
		// Only said: nothing red, and nothing waits for it.
		const { at } = await open();
		expect(at('co_turnover_einvoice').className).toBe('help-text d-block mt-2');
	});

	it('confirms the year that has no figure, once both boxes hold one, and reads the card again', async () => {
		const { at, type, press, gateway, notifier } = await open();
		const confirm = () => at<HTMLButtonElement>('co_turnover_confirm_2025-26');
		expect(confirm().disabled).toBe(true);
		await type('co_turnover_business_2025-26', '6240000.50');
		await type('co_turnover_profession_2025-26', '');
		expect(confirm().disabled).toBe(true);
		await type('co_turnover_profession_2025-26', '0');
		await press('co_turnover_confirm_2025-26');
		expect(gateway.confirmTurnover).toHaveBeenCalledExactlyOnceWith({
			financialYear: '2025-26',
			businessINR: 6_240_000.5,
			professionINR: 0,
			note: '',
			expectedUpdatedAt: '2026-12-01T00:00:00.000Z',
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('The turnover of 2025-26 is confirmed.');
		expect(gateway.turnover).toHaveBeenCalledTimes(2);
	});

	it('corrects a confirmed year with the pencil, keeping its note; Cancel leaves it as it was', async () => {
		const { at, c, press, type, page, gateway, settle } = await open();
		await press('co_turnover_edit_2024-25');
		expect(at<HTMLInputElement>('co_turnover_business_2024-25').value).toBe('4875000');
		const cancel = [...page.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Cancel');
		cancel?.click();
		await settle();
		await press('co_turnover_edit_2024-25');
		expect(at<HTMLInputElement>('co_turnover_profession_2024-25').value).toBe('0');
		await type('co_turnover_business_2024-25', '4900000');
		await press('co_turnover_confirm_2024-25');
		expect(gateway.confirmTurnover).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ financialYear: '2024-25', businessINR: 4_900_000, note: 'From the return' }),
		);
		expect(at('co_turnover_confirm_2024-25')).toBeNull();
		// A year with no figure yet has nothing to correct.
		c.edit(STATUS.rows[0] as never);
		expect(c.editing().size).toBe(0);
	});

	it('adds earlier years one by one, and confirms them like the others', async () => {
		const { at, years, press, type, cells, gateway, reads } = await open();
		expect(years()).toEqual(['2025-26', '2024-25']);
		await press('co_turnover_earlier');
		expect(years()).toEqual(['2025-26', '2024-25', '2023-24']);
		expect(cells('2023-24')[3]).toBe('Not confirmed');
		await press('co_turnover_earlier');
		expect(years()).toEqual(['2025-26', '2024-25', '2023-24', '2022-23']);
		// GST's first year stands there: none is left to add.
		expect(at('co_turnover_earlier')).toBeNull();
		await type('co_turnover_business_2022-23', '3100000');
		await press('co_turnover_confirm_2022-23');
		expect(gateway.confirmTurnover).toHaveBeenCalledExactlyOnceWith({
			financialYear: '2022-23',
			businessINR: 3_100_000,
			professionINR: 0,
			note: '',
			expectedUpdatedAt: STATUS.updatedAt,
		});
		// The answer has its row now, with the year between: each stands there once.
		const older = { ...MITA, financialYear: '2022-23', businessINR: 3_100_000 };
		const between = { financialYear: '2023-24', record: null, confirmedByName: null };
		const confirmed = { financialYear: '2022-23', record: older, confirmedByName: 'Mita' };
		await reads({ rows: [...STATUS.rows, between, confirmed], earlier: [] });
		expect(years()).toEqual(['2025-26', '2024-25', '2023-24', '2022-23']);
		expect(cells('2022-23')[1]).toBe('₹31,00,000');
	});

	it('names the copy the boxes were opened on once somebody else gave this year a newer figure', async () => {
		const { type, press, gateway, reads } = await open();
		const sent = () =>
			(gateway.confirmTurnover.mock.lastCall?.[0] as { expectedUpdatedAt: string }).expectedUpdatedAt;
		await type('co_turnover_business_2025-26', '7');
		await press('co_turnover_edit_2024-25');
		await type('co_turnover_business_2024-25', '4900000');
		// Something else of the company was saved: the boxes are as good as they were.
		const [first, last] = STATUS.rows as [TurnoverRow, TurnoverRow];
		await reads({ updatedAt: '2026-12-02T00:00:00.000Z' });
		await press('co_turnover_confirm_2025-26');
		expect(sent()).toBe('2026-12-02T00:00:00.000Z');
		// This year's own figure was: the copy they were opened on is named, which the API refuses.
		const theirs = { ...MITA, businessINR: 5_000_000, confirmedAt: '2026-12-03T00:00:00.000Z' };
		await reads({ rows: [first, { ...last, record: theirs }], updatedAt: '2026-12-03T00:00:00.000Z' });
		await press('co_turnover_confirm_2024-25');
		expect(sent()).toBe(STATUS.updatedAt);
	});

	it('waits while the page holds something not saved, and says so', async () => {
		const { fixture, at, type, words, c, gateway, settle } = await open();
		await type('co_turnover_business_2025-26', '1');
		fixture.componentRef.setInput('locked', true);
		await settle();
		expect(at<HTMLButtonElement>('co_turnover_confirm_2025-26').disabled).toBe(true);
		expect(words('#co_turnover_locked')).toBe('Save the changes on this page first, then confirm.');
		await c.confirm(STATUS.rows[0] as never);
		expect(gateway.confirmTurnover).not.toHaveBeenCalled();
	});

	it('keeps what was typed on a refusal, and says it in words', async () => {
		const { type, press, at, gateway, notifier } = await open();
		await type('co_turnover_business_2025-26', '5');
		const refused = (code: string, field?: string) =>
			throwError(() => ({ error: { error: { message: code, issues: [{ path: field, code, message: code }] } } }));
		gateway.confirmTurnover.mockReturnValueOnce(refused('company_profile_changed') as never);
		await press('co_turnover_confirm_2025-26');
		expect(notifier.showError).toHaveBeenLastCalledWith(
			'Someone else saved this page. Open it again and make your change.',
		);
		expect(at<HTMLInputElement>('co_turnover_business_2025-26').value).toBe('5');
		gateway.confirmTurnover.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await press('co_turnover_confirm_2025-26');
		expect(notifier.showError).toHaveBeenLastCalledWith('Couldn’t save. Try again.');
		gateway.confirmTurnover.mockReturnValueOnce(
			throwError(() => refusedDay('yearTurnover.financialYear', '2026-27', 'not_over')) as never,
		);
		await press('co_turnover_confirm_2025-26');
		expect(notifier.showError.mock.lastCall?.[0]).not.toMatch(/^Couldn’t save|^date_/);
	});

	it('only reads for who may not change the company, in Bengali too', async () => {
		const { page, words, cells } = await open({ canEdit: false, lang: 'bn' });
		expect(page.querySelectorAll('input, button')).toHaveLength(0);
		expect(cells('2025-26')).toEqual(['2025-26', '—', '—', 'নিশ্চিত নয়']);
		expect(words('#co_turnover h5')).toBe('বছরওয়ারি টার্নওভার');
	});

	it('leaves out a name that can’t be read, and comes into view for the worklist’s row', async () => {
		const rows = [{ financialYear: '2024-25', record: MITA, confirmedByName: null }];
		const { cells, c, settle } = await open({ status: { ...STATUS, rows }, opened: 'turnover' });
		expect(cells('2024-25')[3]).toBe('5 Apr 2025');
		expect(h.reveal).toHaveBeenCalledExactlyOnceWith(document, 'co_turnover', { block: 'start' });
		await c.query.refetch();
		await settle();
		expect(h.reveal).toHaveBeenCalledTimes(1);
	});
});
