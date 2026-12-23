import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { TDS_KEYS, TdsGateway } from '@core/accounts/tds.gateway';
import { runtimeConfig } from '@core/config/runtime-config';

import { TdsDeduct, type TdsPicked } from './tds-deduct';

import type { TdsChoice, TdsQuote, TdsQuoteQuery } from '@saha-textile/contracts';

/**
 * "Deduct TDS" in a pay pop-up (brief 26 B2): the sections in force on the payment's day, and the server's word on
 * whether this payment crosses a limit, at what rate and on what; only a TDS that applies reaches the pop-up.
 */

const WORDS = {
	tds_quote: 'TDS {{rate}}% on {{on}} is {{tds}}',
	tds_crossed_year: 'Crossed the year’s limit: {{paid}} paid',
	tds_crossed_month: 'Crossed the month’s limit: {{paid}} paid',
	tds_no_pan_rate: 'No PAN: the higher rate',
	tds_under_limits: 'Under the limits: {{paid}} paid this year',
	tds_problem_failed: 'Could not work out the TDS',
};

const CHOICES = [
	{ key: 'contract', name: 'Contractors', code: '194C', ratePercent: 1, limits: [], onExcess: false },
	{ key: 'fees', name: 'Professional fees', code: '194J', ratePercent: 10, limits: [], onExcess: false },
] as TdsChoice[];
const quote = (over: Partial<TdsQuote> = {}): TdsQuote => ({
	applies: true,
	crossed: null,
	ratePercent: 1,
	taxedINR: 50_000,
	amountINR: 500,
	noPan: false,
	paidThisYearINR: 1_20_000,
	paidThisMonthINR: 20_000,
	...over,
});

async function block(gateway: { choices?: () => unknown; quote?: () => unknown } = {}) {
	TestBed.resetTestingModule();
	const tds = {
		choices: vi.fn((_day: string) => (gateway.choices ?? (() => of(CHOICES)))()),
		quote: vi.fn((_query: TdsQuoteQuery) => (gateway.quote ?? (() => of(quote())))()),
	};
	TestBed.configureTestingModule({
		imports: [
			TdsDeduct,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [{ provide: TdsGateway, useValue: tds }],
	});
	const fixture = TestBed.createComponent(TdsDeduct);
	fixture.componentRef.setInput('supplierId', 'sup_1');
	fixture.componentRef.setInput('day', '2026-11-28');
	fixture.componentRef.setInput('base', 50_000);
	fixture.detectChanges();
	const picked: (TdsPicked | null)[] = [];
	fixture.componentInstance.picked.subscribe((value) => picked.push(value));
	const el = fixture.nativeElement as HTMLElement;
	const settle = async () => {
		for (let i = 0; i < 3; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			fixture.detectChanges();
		}
	};
	const find = <T extends HTMLElement = HTMLElement>(selector: string) => el.querySelector(selector) as T | null;
	const text = (selector: string) => find(selector)?.textContent?.replace(/\s+/g, ' ').trim();
	const tick = async () => {
		find('#tds_on')?.click();
		await settle();
	};
	const pick = async (key: string) => {
		const select = find<HTMLSelectElement>('#tds_section') as HTMLSelectElement;
		select.value = key;
		select.dispatchEvent(new Event('change'));
		await settle();
	};
	const enter = async (value: string) => {
		const box = find<HTMLInputElement>('#tds_base') as HTMLInputElement;
		box.value = value;
		box.dispatchEvent(new Event('input'));
		await settle();
	};
	return { fixture, deduct: fixture.componentInstance, tds, picked, el, find, text, tick, pick, enter };
}

describe('Deduct TDS (B2)', () => {
	it('is off until ticked, then offers the sections in force on the payment’s day, worked on the bill before GST', async () => {
		const { deduct, tds, picked, el, find, text, tick } = await block();
		expect([find('#tds_section'), text('label.form-check')]).toEqual([null, 'tds_deduct']);
		await tick();
		expect([deduct.on(), tds.choices.mock.calls, picked]).toEqual([true, [['2026-11-28']], [null]]);
		expect(
			[...(find<HTMLSelectElement>('#tds_section')?.options ?? [])].map((o) => [o.value, o.textContent?.trim()]),
		).toEqual([
			['', '—'],
			['contract', '194C · Contractors · 1%'],
			['fees', '194J · Professional fees · 10%'],
		]);
		expect([deduct.baseText(), find<HTMLInputElement>('#tds_base')?.value]).toEqual(['50000', '50000']);
		expect(el.textContent).toContain('tds_base_help');
	});

	it('says when the sections can’t be read, and hands back nothing when switched off', async () => {
		let failing = true;
		const { deduct, picked, find, text, tick } = await block({
			choices: () => (failing ? throwError(() => new Error('offline')) : of(CHOICES)),
		});
		await tick();
		expect([deduct.problem(), text('.alert-danger')]).toEqual([true, 'Could not work out the TDS']);
		await tick();
		expect([deduct.on(), find('#tds_section'), find('.alert-danger'), picked]).toEqual([
			false,
			null,
			null,
			[null, null],
		]);
		failing = false;
		await tick();
		expect([deduct.problem(), deduct.choices()]).toEqual([false, CHOICES]);
	});

	it('hands the pop-up a TDS that applies, with the rate, what it is on and what it comes to', async () => {
		const { tds, picked, text, tick, pick, enter } = await block();
		await tick();
		await pick('contract');
		expect(tds.quote.mock.calls).toEqual([
			[{ key: 'contract', baseINR: 50_000, supplierId: 'sup_1', day: '2026-11-28' }],
		]);
		expect(picked.at(-1)).toEqual({ key: 'contract', baseINR: 50_000, amountINR: 500 });
		expect(text('#tds_quote')).toBe('TDS 1% on ₹50,000.00 is ₹500.00');
		await enter('42000.5');
		expect(tds.quote.mock.lastCall).toEqual([
			{ key: 'contract', baseINR: 42_000.5, supplierId: 'sup_1', day: '2026-11-28' },
		]);
	});

	it('notes the limit crossed this year or this month, and the higher rate without the payee’s PAN', async () => {
		const answers = [
			quote({ crossed: 'year' }),
			quote({ crossed: 'month', noPan: true, ratePercent: 20, amountINR: 10_000 }),
			quote({ crossed: 'payment' }),
		];
		const { picked, find, text, tick, pick } = await block({ quote: () => of(answers.shift()) });
		await tick();
		await pick('fees');
		expect(text('#tds_quote small')).toBe('Crossed the year’s limit: ₹1,20,000.00 paid');
		await pick('contract');
		expect([...(find('#tds_quote')?.querySelectorAll('small') ?? [])].map((s) => s.textContent?.trim())).toEqual([
			'Crossed the month’s limit: ₹20,000.00 paid',
			'No PAN: the higher rate',
		]);
		expect(picked.at(-1)).toEqual({ key: 'contract', baseINR: 50_000, amountINR: 10_000 });
		await pick('fees');
		expect(find('#tds_quote small')).toBeNull();
	});

	it('takes no TDS under the limits, saying what has been paid this year', async () => {
		const { picked, find, text, tick, pick } = await block({ quote: () => of(quote({ applies: false })) });
		await tick();
		await pick('contract');
		expect([find('#tds_quote'), text('#tds_under')]).toEqual([
			null,
			'Under the limits: ₹1,20,000.00 paid this year',
		]);
		expect(picked.every((p) => p === null)).toBe(true);
	});

	it('asks nothing without a section or a base above nothing, and says when the quote can’t be read', async () => {
		let failing = false;
		const { deduct, tds, picked, text, tick, pick, enter } = await block({
			quote: () => (failing ? throwError(() => new Error('offline')) : of(quote())),
		});
		await tick();
		await enter('1000');
		for (const base of ['0', '']) {
			await pick('contract');
			await enter(base);
			expect([deduct.quote(), picked.at(-1)]).toEqual([null, null]);
		}
		// B11-ED3T: the box takes no sign or letters, so a base like these only arrives from elsewhere; it asks nothing.
		for (const base of ['-20', 'lots']) {
			await pick('contract');
			deduct.setBase(base);
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect([deduct.quote(), picked.at(-1)]).toEqual([null, null]);
		}
		await pick('');
		await enter('1000');
		// Only the first pick had a section and a base above nothing; no section asks nothing either.
		expect(tds.quote.mock.calls.map(([query]) => query.baseINR)).toEqual([1_000]);
		failing = true;
		await pick('fees');
		expect([deduct.problem(), deduct.quote(), picked.at(-1), text('.alert-danger')]).toEqual([
			true,
			null,
			null,
			'Could not work out the TDS',
		]);
	});
});

describe('the TDS gateway (B2, B3)', () => {
	it('keys everything under tds, and calls each TDS route', () => {
		expect([TDS_KEYS.all, TDS_KEYS.choices('2026-11-28'), TDS_KEYS.payable, TDS_KEYS.quarter('2026-Q3')]).toEqual([
			['tds'],
			['tds', 'choices', '2026-11-28'],
			['tds', 'payable'],
			['tds', '26q', '2026-Q3'],
		]);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(TdsGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/accounts/tds`;
		const challan = {
			month: '2026-10',
			code: '194C',
			amountINR: 1_500,
			paidOn: '2026-11-05',
			cin: '0510308 05112026 00042',
			paidFromLedgerId: 'led_hdfc',
		};
		const calls: [() => { subscribe: () => unknown }, string, string, unknown][] = [
			[() => gateway.choices('2026-11-28'), 'GET', '/choices?day=2026-11-28', null],
			[
				() => gateway.quote({ key: 'contract', baseINR: 500, supplierId: 'sup 1', day: '2026-11-28' }),
				'GET',
				'/quote?key=contract&baseINR=500&supplierId=sup%201&day=2026-11-28',
				null,
			],
			[() => gateway.payable(), 'GET', '/payable', null],
			[() => gateway.challan(challan), 'POST', '/challans', challan],
			[() => gateway.quarter('2026-Q3'), 'GET', '/26q?quarter=2026-Q3', null],
		];
		for (const [call, method, path, body] of calls) {
			call().subscribe();
			const req = http.expectOne((r) => r.method === method && r.urlWithParams === api + path);
			expect(req.request.body).toEqual(body);
			req.flush([]);
		}
		http.verify();
	});
});
