import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorklistGateway } from '@core/worklist/worklist.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { WorklistPage } from './worklist-page';

import type { WorklistRow } from '@saha-textile/contracts';

/** What the worklist's rows from the books, stock, orders and go-live say, in the admin's own English words. */

const en = JSON.parse(readFileSync(resolve('public/assets/i18n/en.json'), 'utf8')) as Record<string, string>;
const row = (kind: string, params: Record<string, unknown>) => ({ id: `${kind}:1`, kind, params }) as WorklistRow;

let page: WorklistPage;
beforeEach(() => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			WorklistPage,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: WorklistGateway, useValue: { rows: vi.fn(() => of([])), mine: vi.fn(() => of([])) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
		],
	});
	TestBed.overrideComponent(WorklistPage, { set: { template: '' } });
	page = TestBed.createComponent(WorklistPage).componentInstance;
});

describe('work on a photo that is tried again every day', () => {
	const words = (params: Record<string, unknown>) => page.what(row('photo_work_stuck', params));

	it('names the photo, or that it is a deleted one', () => {
		expect(words({ what: 'name', name: 'Red silk saree' })).toMatch(/^Red silk saree: .*Tried again every day$/);
		expect(words({ what: 'private', name: '' })).toMatch(
			/^A deleted photo is private now, .*Tried again every day$/,
		);
		expect(words({ what: 'files', count: 1 })).toMatch(/^The files of a deleted picture .*Tried again every day$/);
	});

	it('gives the number when it is more than a few, for every sort of work', () => {
		for (const what of ['sharing', 'name', 'swatch', 'private', 'files']) {
			expect(words({ what, name: 'X' })).not.toContain('wl_');
			expect(words({ what, count: 120 })).toMatch(/120 .*Tried again every day$/);
		}
	});
});

describe('a customer nobody told of a changed email or phone', () => {
	it('says what was changed, and that it is tried every day', () => {
		const words = (what: string) => page.what(row('customer_not_warned', { name: 'Maya Sen', what }));
		expect(words('phone')).toContain('Maya Sen could not be told that their phone number was changed');
		expect(words('email')).toContain('their email was changed');
		expect(words('both')).toContain('their email and phone number were changed');
		for (const what of ['phone', 'email', 'both']) expect(words(what)).toMatch(/Tried again every day$/);
	});
});

describe('a row from the orders', () => {
	it('names an invoice on credit nobody has sent, with the day its money is due', () => {
		const words = page.what(
			row('invoice_not_sent', {
				invoiceNumber: 'TI/26-27/000300',
				orderNumber: 'ST-2612-1',
				name: 'Test Stores',
				dueOn: '2027-01-15',
			}),
		);
		expect(words).toContain('TI/26-27/000300 for Test Stores · order ST-2612-1 · on credit, due 15 Jan 2027');
	});
});

describe('a row from the stock', () => {
	it('says how many pieces an item is short, and metres for fabric, which is counted in tenths', () => {
		const short = (soldBy: string) =>
			page.what(
				row('stock_below_zero', { title: 'Mulmul', sku: 'ST-F', location: 'Barasat', short: 25, soldBy }),
			);
		expect(short('piece')).toContain('Mulmul (ST-F): Barasat is 25 short');
		expect(short('metre')).toContain('Barasat is 2.5 m short');
	});
});

describe('a row from the books', () => {
	it('says since when a bank account is below zero, or past its limit, and by how much', () => {
		const bank = (limit: number) =>
			page.what(row('bank_below_zero', { bank: 'Test Bank', day: '2026-12-03', short: 1250.5, limit }));
		expect(bank(0)).toContain('Test Bank has been below zero in the books since 3 Dec 2026, now by ₹1,250.50');
		expect(bank(200_000)).toContain('Test Bank has been past its ₹2,00,000 limit');
		expect(bank(200_000)).toContain('since 3 Dec 2026, now by ₹1,250.50');
	});

	it('names a paper book’s one missing leaf, or how many and the first', () => {
		const leaves = (count: number) =>
			page.what(
				row('paper_leaf_missing', {
					first: 'HB/0001',
					last: 'HB/0100',
					shop: 'Hatibagan store',
					number: 'HB/0042',
					count,
				}),
			);
		expect(leaves(1)).toBe(
			'HB/0001 to HB/0100, Hatibagan store: 1 leaf missing, HB/0042. Enter it or mark it cancelled',
		);
		expect(leaves(3)).toBe(
			'HB/0001 to HB/0100, Hatibagan store: 3 leaves missing, the first HB/0042. Enter them or mark them cancelled',
		);
	});

	it('says why a voucher’s planned reversal has not happened', () => {
		const waiting = (why: string) =>
			page.what(row('reversal_waiting', { number: 'JV/26-27/000009', day: '2026-12-01', why }));
		expect(waiting('no_open_month')).toMatch(/^JV\/26-27\/000009 was to be reversed on 1 Dec 2026 .*are locked/);
		expect(waiting('refused')).toMatch(/^JV\/26-27\/000009 was to be reversed on 1 Dec 2026 .*switched off/);
	});

	it('shows what the box should hold beside cash asked for from it', () => {
		const asked = (kind: string) =>
			page.what(row(kind, { from: 'Till', to: 'Test Bank', amount: 150_000, slip: '', holds: 162_500 }));
		expect(asked('cash_deposit')).toBe(
			'Bank deposit of ₹1,50,000 from Till to Test Bank (the box should hold ₹1,62,500)',
		);
		expect(asked('cash_move')).toBe(
			'Cash move of ₹1,50,000 from Till to Test Bank (the box should hold ₹1,62,500)',
		);
	});
});

describe('a row from the go-live check', () => {
	it('names each message that can’t go yet as Settings › Communications does', () => {
		const words = page.what(
			row('setup', {
				check: 'message_templates_missing',
				channel: 'sms',
				count: 2,
				messages: 'order_shipped,signin_code',
			}),
		);
		expect(words).toMatch(/^SMS: .*\(2\): Order shipped, with tracking link, Sign-in code$/);
	});

	it('writes the day a step names in words, and a step without one as it is', () => {
		expect(page.what(row('setup', { check: 'books_start_not_confirmed', day: '2026-04-01' }))).toContain(
			'1 Apr 2026 was worked out for you',
		);
		expect(page.what(row('setup', { check: 'messages_not_set_up' }))).toBe(en['wl_setup_messages_not_set_up']);
	});

	it('names the year whose turnover nobody has confirmed', () => {
		expect(page.what(row('setup', { check: 'turnover_not_confirmed', year: '2025-26' }))).toBe(
			'Turnover: confirm 2025-26’s turnover for your PAN. It decides whether you must deduct TDS this year, and counts towards whether e-invoices are needed.',
		);
	});

	it('names who a new PF wage ceiling brings in, its day and amount in words', () => {
		const joins = { day: '2026-09-17', cap: 25_000, count: 2, names: 'Asha Das, Rafiq Ali' };
		expect(page.what(row('setup', { check: 'pf_must_join', ...joins }))).toBe(
			'PF: must be members from 17 Sept 2026, because their PF wages are within ₹25,000 (2): Asha Das, Rafiq Ali. Tick PF for each one in Payroll › Employees',
		);
		expect(page.what(row('setup', { check: 'pf_pension_must_join', ...joins }))).toContain(
			'were within ₹25,000 on that day (2): Asha Das, Rafiq Ali. Tick In the pension scheme',
		);
	});
});
