import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { refused, speak } from '@core/accounts/cash-short.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { OPENING_PILL, OpeningStock, openingRows, sheetDate } from './opening-stock';

import type { OpeningStockCheckResult } from '@saha-textile/contracts';

describe('opening stock sheet (o01)', () => {
	it('reads the dates people type and refuses impossible ones', () => {
		expect(sheetDate('2026-03-14')).toBe('2026-03-14');
		expect(sheetDate('14/03/2026')).toBe('2026-03-14');
		expect(sheetDate('4-3-2026')).toBe('2026-03-04');
		expect(sheetDate('14.03.2026')).toBe('2026-03-14');
		expect(sheetDate('31/02/2026')).toBeNull();
		expect(sheetDate('2026-13-01')).toBeNull();
		expect(sheetDate('March 14')).toBeNull();
	});

	it('finds columns by heading, keeps sheet row numbers, and skips blank SKUs', () => {
		const sheet = openingRows([
			['Note', 'SKU', 'Quantity', 'Cost each', 'Received on'],
			['first shelf', 'ST-BAN-0412', '2', '₹8,200', '14/03/2026'],
			['', '', '', '', ''],
			['', 'ST-FAB-0007', '42.5', '160', ''],
			['', 'ST-BAL-0108', '1,200', '', '2026-03-14'],
		]);
		expect(sheet.problem).toBeNull();
		expect(sheet.rows).toEqual([
			{
				row: 2,
				sku: 'ST-BAN-0412',
				quantity: 2,
				unitCostINR: 8200,
				receivedOn: '2026-03-14',
				note: 'first shelf',
			},
			{ row: 4, sku: 'ST-FAB-0007', quantity: 42.5, unitCostINR: 160, receivedOn: null, note: '' },
			{ row: 5, sku: 'ST-BAL-0108', quantity: 1200, unitCostINR: null, receivedOn: '2026-03-14', note: '' },
		]);
	});

	it('keeps a long note whole', () => {
		const note = 'Banarasi from the first shelf. '.repeat(20).trim();
		expect(
			openingRows([
				['SKU', 'Quantity', 'Note'],
				['ST-1', '1', ` ${note} `],
			]).rows[0]?.note,
		).toBe(note);
	});

	it('takes "Pieces" or "Metres" as the quantity heading and leaves cost empty when the column is missing', () => {
		const sheet = openingRows([
			['sku', 'Metres'],
			['ST-FAB-0007', '12.5'],
		]);
		expect(sheet.rows[0]).toMatchObject({ quantity: 12.5, unitCostINR: null, receivedOn: null });
		expect(
			openingRows([
				['SKU', 'Pieces'],
				['ST-1', 'two'],
			]).rows[0]?.quantity,
		).toBe(0);
	});

	it('says what is wrong with a sheet that cannot be checked', () => {
		expect(openingRows([]).problem?.key).toBe('import_empty');
		expect(openingRows([['Item', 'Cost']]).problem?.key).toBe('opening_columns_missing');
		expect(openingRows([['SKU', 'Quantity']]).problem?.key).toBe('import_empty');
		const dated = openingRows([
			['SKU', 'Quantity', 'Received on'],
			['ST-1', '1', '31/02/2026'],
			['ST-2', '1', '2026-03-14'],
			['ST-3', '1', 'yesterday'],
		]);
		expect(dated.problem).toEqual({ key: 'opening_date_unreadable', params: { rows: '2, 4' } });
	});

	it('marks only Ready green and Cost missing amber', () => {
		expect(OPENING_PILL.ready).toBe('completed');
		expect(OPENING_PILL.cost_missing).toBe('pending');
		expect(OPENING_PILL.date_invalid).toBe('danger');
	});
});

/** The page as it stands, with what the API answers for a sheet of one row left blank and one with a day typed. */
describe('the day opening stock came (owner, 26 Dec 2026)', () => {
	afterEach(() => setDateLanguage('en'));

	const row = { sku: 'ST-1', quantity: 2, unitCostINR: 900, note: '', title: 'Tant saree', soldBy: 'piece' } as const;
	const answer = (typed: OpeningStockCheckResult['rows'][number]['result']): OpeningStockCheckResult => ({
		rows: [
			{ ...row, row: 2, variantId: 'v_1', receivedOn: null, result: 'ready' },
			{ ...row, row: 3, sku: 'ST-2', variantId: 'v_2', receivedOn: '2026-04-20', result: typed },
		],
		counts: {
			ready: 1,
			readyPieces: 2,
			readyTenths: 0,
			costMissing: 0,
			unknownSku: 0,
			alreadyHasStock: 0,
			invalid: 1,
		},
		on: '2026-03-31',
		nextNumber: 'OS/25-26/000001',
	});
	const sheet = {
		files: [
			{
				name: 'stock.csv',
				text: async () => 'SKU,Quantity,Cost each,Received on\nST-1,2,900,\nST-2,2,900,20/04/2026',
			},
		],
		value: 'x',
	} as unknown as HTMLInputElement;

	function setup(checked: OpeningStockCheckResult | Error | object) {
		const gateway = {
			openingLoads: () => of([]),
			checkOpening: () => ('rows' in checked ? of(checked) : throwError(() => checked)),
		};
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [OpeningStock, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
			providers: [
				provideRouter([]),
				provideTanStackQuery(new QueryClient()),
				{ provide: StockGateway, useValue: gateway },
				{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			],
		});
		const fixture = TestBed.createComponent(OpeningStock);
		const read = async () => {
			await fixture.componentInstance.read(sheet);
			fixture.detectChanges();
			const page = fixture.nativeElement as HTMLElement;
			return {
				intro: page.querySelector('p.text-muted')?.textContent?.trim(),
				help: page.querySelector('.help-text')?.textContent?.trim(),
				alert: page.querySelector('[role="alert"]')?.textContent?.trim() ?? null,
				rows: [...page.querySelectorAll('tbody tr')].map((line) => line.textContent),
			};
		};
		return read;
	}

	it('shows a blank as the day before the books start, and says why a later day is wrong', async () => {
		const read = setup(answer('date_invalid'));
		speak('en');
		const english = await read();
		expect(english.help).toContain('up to the day before your books start; empty means that day');
		expect(english.rows[0]).toContain('31 Mar 2026');
		expect(english.rows[1]).toContain('20 Apr 2026');
		expect(english.rows[1]).toContain('Date wrong');
		expect(english.alert).toBe(
			'Date wrong: those goods came after 31 Mar 2026, the day before your books start. Enter them on a purchase entry instead.',
		);
		const inBengali = setup(answer('date_invalid'));
		speak('bn');
		const bengali = await inBengali();
		expect(bengali.rows[1]).toContain('তারিখ ভুল');
		expect(bengali.alert).toContain('ওই মাল এসেছে 31 মার্চ 2026 তারিখের পরে');
	});

	it('sends the goods of a branch opened later to a stock transfer or a purchase entry', async () => {
		const read = setup(answer('ready'));
		speak('en');
		const english = (await read()).intro;
		expect(english).toContain('A branch opened later gets its goods by a stock transfer or a purchase entry.');
		expect(english).not.toContain('or a new branch');
		const inBengali = setup(answer('ready'));
		speak('bn');
		expect((await inBengali()).intro).toContain('পরে খোলা ব্রাঞ্চের মাল আসে স্টক ট্রান্সফারে বা ক্রয়ের বিলে।');
	});

	it('says nothing of the sort while every day is right', async () => {
		const read = setup(answer('ready'));
		speak('en');
		expect((await read()).alert).toBeNull();
	});

	it('sends a shop whose books have no start to Settings › Company, in the reader’s words', async () => {
		const read = setup(refused('opening_needs_books_start'));
		speak('en');
		expect((await read()).alert).toBe(
			'Set the day the books start first, in Settings › Company. Opening stock is what the shop held the day before.',
		);
		speak('bn');
		expect((await read()).alert).toContain('সেটিংস › কোম্পানি');
	});
});
