// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, Subject, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { TdsGateway } from '@core/accounts/tds.gateway';
import { BusinessesGateway } from '@core/business/businesses.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { choose } from '@shared/ui/select/select.testing';

import { BusinessSetOffPopup } from './business-setoff-popup';

import type { Business, SetOffChoices } from '@saha-textile/contracts';

/**
 * A set-off with TDS picked and then another day chosen (25 Dec 2026): the box stays ticked, the TDS is worked out
 * again for that day, a section not in force on it is asked for again, and nothing is recorded without the TDS a
 * person ticked. The pop-up and its TDS box are the real ones here.
 */

const BUSINESS = { id: 'biz_1', legalName: 'Roy Textiles LLP', setOff: { mode: 'agreement', reference: 'STS/1' } };
/** ₹11,800 owed on a bill of ₹10,000 before GST, against an order of ₹20,000. */
const choices = (on: string): SetOffChoices => ({
	on,
	bills: [
		{
			kind: 'expenseBill',
			id: 'eb_1',
			number: 'EB/1',
			billNumber: 'RT/1',
			date: '2026-03-01',
			dueOn: null,
			leftINR: 11_800,
			leftBeforeGstINR: 10_000,
		} as never,
	],
	orders: [
		{
			orderId: 'ord_1',
			orderNumber: 'ST-1',
			invoiceNumbers: ['TI/1'],
			date: '2026-03-02',
			dueOn: null,
			leftINR: 20_000,
		},
	],
	leftOut: [],
	owesUsINR: 20_000,
	weOweINR: 11_800,
	advanceINR: 0,
	mostINR: 11_800,
});
const YEAR_START = '2026-04-01';
/** Before 1 April one section is in force, from that day another, and `both` on either side. */
const inForce = (day: string) => [{ key: day < YEAR_START ? 'old_contract' : 'contract' }, { key: 'both' }];
/** What they may have deducted under: one key in both Acts, under each one's number. */
const fromUs = (day: string) => [
	{ key: 'goods', name: 'Goods', code: day < YEAR_START ? '194Q' : '393' },
	{ key: 'fees', name: 'Fees', code: day < YEAR_START ? '194J' : '393' },
];

async function open() {
	const quote = vi.fn((query: { day: string; baseINR: number }): Observable<unknown> => {
		const percent = query.day < YEAR_START ? 1 : 2;
		return of({
			applies: true,
			ratePercent: percent,
			amountINR: (query.baseINR * percent) / 100,
			paidThisYearINR: 0,
		});
	});
	const recordSetOff = vi.fn((_id: string, _body: unknown) => of([{ id: 'led_1' }]));
	const theirs = vi.fn((day: string): Observable<ReturnType<typeof fromUs>> => of(fromUs(day)));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			BusinessSetOffPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{
				provide: BusinessesGateway,
				useValue: { setOffChoices: vi.fn((_id: string, on: string) => of(choices(on))), recordSetOff },
			},
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: TdsGateway,
				useValue: {
					choices: vi.fn((day: string) => of(inForce(day))),
					quote,
					fromUs: theirs,
				},
			},
		],
	});
	const fixture = TestBed.createComponent(BusinessSetOffPopup);
	const page = fixture.nativeElement as HTMLElement;
	const settle = async () => {
		for (let turn = 0; turn < 4; turn += 1) {
			fixture.detectChanges();
			await fixture.whenStable();
		}
	};
	const c = fixture.componentInstance;
	await c.start(BUSINESS as unknown as Business);
	c.note.set('Agreed on the phone');
	await settle();
	const box = page.querySelector('app-tds-deduct') as HTMLElement;
	const tick = box.querySelector('input[type=checkbox]') as HTMLInputElement;
	const pick = async (key: string) => {
		choose(box.querySelector('select2'), key);
		await settle();
	};
	tick.click();
	await settle();
	const day = async (value: string) => {
		c.setDay(value);
		await settle();
	};
	return { c, page, settle, pick, day, quote, recordSetOff, theirs, tick };
}

describe('a set-off with TDS, and then another day', () => {
	it('is not recorded on a day outside its calendar', async () => {
		const { c, pick, day } = await open();
		await pick('both');
		expect(c.canSave()).toBe(true);
		await day('2099-01-01');
		expect([c.loaded(), c.canSave()]).toEqual([true, false]);
	});

	it('keeps the tick and works the TDS out again for the new day, also across 1 April', async () => {
		const { c, pick, day, quote, recordSetOff, page, tick } = await open();
		expect([c.canSave(), !!page.querySelector('#tds_wait')]).toEqual([false, true]);
		await pick('both');
		expect([c.tds()?.amountINR, c.amount(), c.canSave()]).toEqual([200, '11600', true]);
		await day('2026-04-01');
		expect([c.tds()?.amountINR, c.amount(), c.canSave(), tick.checked]).toEqual([200, '11600', true, true]);
		await day('2026-03-31');
		expect(quote.mock.calls.at(-1)?.[0]).toMatchObject({ day: '2026-03-31', baseINR: 10_000 });
		expect([c.tds()?.amountINR, c.amount(), c.canSave(), tick.checked]).toEqual([100, '11700', true, true]);
		await c.save();
		expect(recordSetOff.mock.calls[0]?.[1]).toMatchObject({
			on: '2026-03-31',
			amountINR: 11_700,
			tds: { key: 'both', baseINR: 10_000 },
		});
	});

	it('asks again for a section that is not in force on the new day, and records nothing until it is picked', async () => {
		const { c, pick, day, recordSetOff, page, tick } = await open();
		await pick('contract');
		expect(c.canSave()).toBe(true);
		await day('2026-03-31');
		expect([tick.checked, c.tds(), c.tdsAsking(), c.canSave()]).toEqual([true, null, 'pick', false]);
		expect(page.querySelector('#tds_wait')).not.toBeNull();
		await c.save();
		expect(recordSetOff).not.toHaveBeenCalled();
		await pick('old_contract');
		expect([c.tds()?.amountINR, c.canSave(), page.querySelector('#tds_wait')]).toEqual([100, true, null]);
	});

	it('waits while the new day’s TDS cannot be worked out, and is freed by unticking it', async () => {
		const { c, pick, day, quote, settle, recordSetOff, tick } = await open();
		await pick('both');
		quote.mockReturnValue(throwError(() => new Error('offline')));
		await day('2026-04-02');
		expect([c.tdsAsking(), c.canSave()]).toEqual(['answer', false]);
		tick.click();
		await settle();
		expect([c.tds(), c.amount(), c.canSave()]).toEqual([null, '11800', true]);
		await c.save();
		expect(recordSetOff.mock.calls[0]?.[1]).toMatchObject({ on: '2026-04-02', amountINR: 11_800, tds: null });
	});

	it('shows a dash for the accounts until the day is read, then their figures', async () => {
		const { c, page, settle } = await open();
		const figures = () =>
			[...page.querySelectorAll('.modal-body li')].map((line) => line.textContent ?? '').join(' ');
		expect(figures()).toContain('₹11,800');
		c.choices.set(null);
		await settle();
		expect([figures().includes('₹'), figures().includes('—')]).toEqual([false, true]);
	});

	it('names the supplier’s own number on a phone’s card only when the paper has one', async () => {
		const { c, page, settle } = await open();
		const card = () => (page.querySelector('.d-md-none small')?.textContent ?? '').replace(/\s+/g, ' ').trim();
		expect(card()).toMatch(/^RT\/1 · \S/);
		c.shares.update((all) => ({ ...all, bills: all.bills.map((row) => ({ ...row, sub: '' })) }));
		await settle();
		expect(card()).toMatch(/^[^·\s]/);
		expect(card()).not.toContain('·');
	});

	it('asks the TDS they deducted beside ours, with its section, and says what their orders are settled by', async () => {
		const { c, page, settle, pick, day, recordSetOff } = await open();
		await day('2026-04-01');
		await pick('both');
		const typed = page.querySelector('#setoff_their_tds') as HTMLInputElement;
		expect(page.textContent).not.toContain('biz_setoff_their_tds_help');
		typed.value = '100';
		typed.dispatchEvent(new Event('input'));
		await settle();
		expect(page.textContent).toContain('biz_setoff_their_tds_help');
		const section = page.querySelector('#setoff_their_tds_section') as HTMLSelectElement;
		const offered = () => [...section.options].map((option) => option.textContent?.trim());
		expect(offered()).toEqual(['393 · Goods', '393 · Fees']);
		// Every name begins with the same number, so the list has the whole line: beside the amount, two names look alike.
		expect(section.classList).toContain('w-100');
		section.value = 'fees';
		section.dispatchEvent(new Event('change'));
		// A day before 1 April 2026: the same section, under the number it had then.
		await day('2026-03-31');
		await vi.waitFor(async () => {
			await settle();
			expect([offered(), section.value]).toEqual([['194Q · Goods', '194J · Fees'], 'fees']);
		});
		await c.save();
		expect(recordSetOff.mock.calls[0]?.[1]).toMatchObject({
			tds: { key: 'both' },
			tdsDeducted: { amountINR: 100, section: '194J', key: 'fees' },
		});
	});

	it('records no TDS they deducted under the sections of the day before, while the new day’s are read', async () => {
		const { c, day, settle, recordSetOff, theirs } = await open();
		await day('2026-04-01');
		c.setTheirTds('100');
		await vi.waitFor(async () => {
			await settle();
			expect(c.theirTdsUnder.saved()).toEqual({ section: '393', key: 'goods' });
		});
		const later = new Subject<ReturnType<typeof fromUs>>();
		theirs.mockReturnValueOnce(later);
		await day('2026-03-31');
		c.tds.set(null);
		c.tdsAsking.set(null);
		expect([c.theirTdsUnder.key(), c.canSave()]).toEqual(['goods', false]);
		await c.save();
		expect(recordSetOff).not.toHaveBeenCalled();
		// Without TDS the sections hold nothing up.
		c.setTheirTds('');
		expect(c.canSave()).toBe(true);
		c.setTheirTds('100');
		later.next(fromUs('2026-03-31'));
		later.complete();
		await vi.waitFor(async () => {
			await settle();
			expect([c.theirTdsUnder.saved(), c.canSave()]).toEqual([{ section: '194Q', key: 'goods' }, true]);
		});
	});
});
