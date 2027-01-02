import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { refused, speak } from '@core/accounts/cash-short.testing';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';

import { OldDaysPage } from './old-days-page';

import type { OldDayRow } from '@saha-textile/contracts';

/** "Days to put right" with the seven examples of the approved picture, read in the real sentences of both languages. */

const row = (id: string, over: Partial<OldDayRow>): OldDayRow => ({
	id,
	kind: 'journal',
	recordId: id.split(':')[1] as string,
	number: id,
	day: '2026-06-31',
	why: 'no_such_day',
	booksStartOn: null,
	month: null,
	amountPaise: 420_000,
	signOff: false,
	signed: null,
	...over,
});
const SEVEN: OldDayRow[] = [
	row('receipt:rc_140', { kind: 'receipt', day: '2027-01-14', why: 'after_today', amountPaise: 1_250_000 }),
	row('purchase:pe_90', { kind: 'purchase', day: '2027-01-03', why: 'bill_after_today' }),
	row('purchase:pe_44', {
		kind: 'purchase',
		number: 'PE/26-27/000044',
		day: '2026-11-31',
		why: 'goods_no_such_day',
		month: '2026-11',
		signOff: true,
		amountPaise: 577_500,
	}),
	row('journal:jv_31', {}),
	row('journal:jv_4', { day: '2026-03-31', why: 'before_books', booksStartOn: '2026-04-01' }),
	row('tdsChallan:tdc_1', { kind: 'tdsChallan', day: '2026-13', why: 'no_such_month', amountPaise: 80_000 }),
	row('gstFiling:gst_wb:GSTR-3B:2026-06', {
		kind: 'gstFiling',
		number: 'GSTR-3B',
		day: '2026-06-28',
		why: 'before_period_end',
		month: '2026-06',
		amountPaise: null,
		signOff: true,
		signed: { by: 'Anita Sen', on: '2026-12-24', reason: 'Day mistyped. The portal shows 18 July 2026.' },
	}),
];

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

afterEach(() => {
	document.querySelectorAll('ngb-modal-window, ngb-modal-backdrop').forEach((one) => one.remove());
	setDateLanguage('en');
});

async function opened(
	options: {
		rows?: OldDayRow[];
		lang?: 'en' | 'bn';
		permissions?: string[];
		signOffOldDay?: () => unknown;
	} = {},
) {
	TestBed.resetTestingModule();
	const gateway = {
		oldDays: vi.fn(() => of(options.rows ?? SEVEN)),
		signOffOldDay: vi.fn(options.signOffOldDay ?? (() => of([]))),
		vouchersBeforeBooks: vi.fn(() => of({ items: [], total: 0, page: 1, pageSize: 25, booksStartOn: null })),
	};
	TestBed.configureTestingModule({
		imports: [
			OldDaysPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en', reRenderOnLangChange: true },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: LedgerGateway, useValue: gateway },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['accounts.post', 'accounts.lock']) },
			},
		],
	});
	speak(options.lang ?? 'en');
	const fixture = TestBed.createComponent(OldDaysPage);
	fixture.detectChanges();
	await settle(fixture);
	const page = fixture.nativeElement as HTMLElement;
	const text = (at: Element | null | undefined) => at?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
	/** Each row's cells as they are read: what stands on a line of its own is parted by a blank. */
	const read = (td: Element) => {
		td.querySelectorAll('.d-block').forEach((line) => line.prepend(' '));
		return text(td);
	};
	const cells = () =>
		[...page.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => read(td)));
	const chip = async (name: string) => {
		page.querySelector<HTMLElement>(`#old_days_${name}`)?.click();
		await settle(fixture);
	};
	return { fixture, page, gateway, text, cells, chip };
}

describe('Days to put right', () => {
	it('lists what is left, each with its day as it was saved, what is wrong and its amount', async () => {
		const { cells, chip, page, text } = await opened();
		expect(cells()).toEqual([
			['14 Jan 2027', 'receipt:rc_140 Receipt', 'After today.', '₹12,500.00', 'Open'],
			[
				'3 Jan 2027',
				'purchase:pe_90 Purchase entry',
				"The supplier's bill is dated after today.",
				'₹4,200.00',
				'Open',
			],
			[
				'31 Nov 2026',
				'PE/26-27/000044 Purchase entry',
				"The goods came on a day that doesn't exist. November 2026's GST return is filed, so it can't be reversed.",
				'₹5,775.00',
				'Sign off',
			],
			['31 Jun 2026', 'journal:jv_31 Journal voucher', 'There is no such day.', '₹4,200.00', 'Open'],
			['31 Mar 2026', 'journal:jv_4 Journal voucher', 'Before the books start, 1 Apr 2026.', '₹4,200.00', 'Open'],
			[
				'Month 13 of 2026',
				'tdsChallan:tdc_1 TDS challan',
				"It pays a month that doesn't exist.",
				'₹800.00',
				'Open',
			],
		]);
		expect(['open', 'signed', 'all'].map((name) => text(page.querySelector(`#old_days_${name}`)))).toEqual([
			'To put right 6',
			'Signed off 1',
			'All 7',
		]);
		await chip('signed');
		expect(cells()).toEqual([
			[
				'28 Jun 2026',
				'GSTR-3B GST return marked filed',
				'Marked filed before June 2026 had ended. Signed off by Anita Sen, 24 Dec 2026: Day mistyped. The portal shows 18 July 2026.',
				'—',
				'Signed off',
			],
		]);
		await chip('all');
		expect(cells()).toHaveLength(7);
	});

	it('says it in Bengali too', async () => {
		const { cells, chip } = await opened({ lang: 'bn' });
		await chip('all');
		const shown = cells();
		expect(shown[2]).toEqual([
			'31 নভেঃ 2026',
			'PE/26-27/000044 ক্রয়ের বিল',
			'মাল আসার তারিখটাই নেই। নভেম্বর 2026-এর GST রিটার্ন ফাইল হয়ে গেছে, তাই উল্টানো যাবে না।',
			'₹5,775.00',
			'সই করুন',
		]);
		expect(shown[5]?.[0]).toBe('2026-এর 13 নম্বর মাস');
	});

	it('opens each entry where it is put right', async () => {
		const kinds = ['payment', 'contra', 'opening', 'document', 'expense'] as const;
		const { page, chip, cells } = await opened({
			rows: [...SEVEN, ...kinds.map((kind) => row(`${kind}:x1`, { kind }))],
		});
		await chip('all');
		const links = [...page.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('a')?.getAttribute('href'));
		expect(links).toEqual([
			'/accounts/vouchers/rc_140',
			'/purchase-entries/pe_90',
			'/purchase-entries/pe_44',
			'/accounts/vouchers/jv_31',
			'/accounts/vouchers/jv_4',
			'/accounts/tds',
			'/accounts/gst/returns',
			'/accounts/vouchers/x1',
			'/accounts/vouchers/x1',
			'/accounts/vouchers/x1',
			'/accounts/vouchers/x1',
			'/expense-bills/x1',
		]);
		expect(
			cells()
				.slice(7)
				.map((one) => one[1]),
		).toEqual([
			'payment:x1 Payment',
			'contra:x1 Contra',
			'opening:x1 Opening balances',
			'document:x1 From a document',
			'expense:x1 Expense bill',
		]);
	});

	it('counts what is left on its tab, among the voucher tabs', async () => {
		const { page, text } = await opened();
		const tab = page.querySelector('#vouchers_tab_old_days');
		expect([text(tab), tab?.classList.contains('active'), tab?.getAttribute('href')]).toEqual([
			'Days to put right 6',
			true,
			'/accounts/vouchers/days-to-put-right',
		]);
		expect(page.querySelector('a[href="/accounts/vouchers/drafts"]')).not.toBeNull();
		const reader = await opened({ permissions: ['accounts.index'] });
		expect(reader.page.querySelector('a[href="/accounts/vouchers/drafts"]')).toBeNull();
	});

	it('says when nothing is left, and before the list has come', async () => {
		const { cells, page } = await opened({ rows: [] });
		expect(cells()).toEqual([['Nothing is left to put right.']]);
		expect(page.querySelector('#vouchers_tab_old_days .badge')).toBeNull();
	});
});

describe('signing an entry off', () => {
	const window = () => document.querySelector('ngb-modal-window') as HTMLElement;
	const said = (at: Element | null) => at?.textContent?.replace(/\s+/g, ' ').trim();
	async function asked(options: Parameters<typeof opened>[0] = {}, id = 'purchase:pe_44') {
		const all = await opened(options);
		all.page.querySelector<HTMLElement>(`[id="old_day_sign_${id}"]`)?.click();
		await settle(all.fixture);
		const write = async (reason: string) => {
			const box = window().querySelector('#reason_popup_text') as HTMLTextAreaElement;
			box.value = reason;
			box.dispatchEvent(new Event('input'));
			await settle(all.fixture);
			window().querySelector<HTMLElement>('#reason_popup_confirm')?.click();
			await settle(all.fixture);
		};
		return { ...all, write };
	}

	it('asks why, with the day and the filed month, and shows the list as it then is', async () => {
		const signed = SEVEN.map((one) =>
			one.id === 'purchase:pe_44'
				? { ...one, signed: { by: 'Anita Sen', on: '2026-12-26', reason: 'The goods came on 30 November.' } }
				: one,
		);
		const { gateway, write, page, text } = await asked({ signOffOldDay: () => of(signed) });
		expect(said(window().querySelector('#reason_popup_title'))).toBe('Sign off PE/26-27/000044?');
		expect(said(window())).toContain(
			"It is dated 31 Nov 2026, a day that doesn't exist. November 2026's GST return is filed, so the entry can't be reversed. It stays as it is and leaves this list.",
		);
		expect(said(window())).toContain('Your name, the day and this reason stay with the entry.');
		await write('The goods came on 30 November.');
		expect(gateway.signOffOldDay).toHaveBeenCalledWith({
			id: 'purchase:pe_44',
			reason: 'The goods came on 30 November.',
		});
		expect(text(page.querySelector('#old_days_signed'))).toBe('Signed off 2');
		expect(text(page.querySelector('#vouchers_tab_old_days'))).toBe('Days to put right 5');
	});

	it('says what is wrong with an entry whose day does exist', async () => {
		const filing = { ...(SEVEN[6] as OldDayRow), signed: null };
		await asked({ rows: [filing] }, filing.id);
		expect(said(window())).toContain(
			"Marked filed before June 2026 had ended. June 2026's GST return is filed, so it can't be undone. It stays as it is and leaves this list.",
		);
	});

	it('keeps the window open with the reason when it is refused', async () => {
		const { write, page, text } = await asked({
			signOffOldDay: () => throwError(() => refused('old_day_can_be_undone')),
		});
		await write('It is fine.');
		expect(said(window())).toContain(
			"This entry can be reversed, so it can't be signed off. Open it, reverse it and enter it again on its real day.",
		);
		expect(text(page.querySelector('#old_days_signed'))).toBe('Signed off 1');
	});

	it('is offered only to someone who may lock a month; anyone else opens the entry', async () => {
		const { cells } = await opened({ permissions: ['accounts.post'] });
		expect(cells()[2]?.[4]).toBe('Open');
	});
});
