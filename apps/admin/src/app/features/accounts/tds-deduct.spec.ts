import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of, Subject, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { TDS_KEYS, TdsGateway } from '@core/accounts/tds.gateway';
import { runtimeConfig } from '@core/config/runtime-config';

import { TdsDeduct, amountBeside, tdsWriteOf, type TdsPicked } from './tds-deduct';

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
	tds_problem_tds_supplier_abroad: 'Payees in India only',
	tds_pick_or_untick: 'Pick the section, or untick',
	tds_taken_already: 'Taken already: untick',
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

describe('Deduct TDS on a paper paid in parts', () => {
	it('never offers again what an earlier payment of the same paper had TDS on, and starts anew for another paper', async () => {
		let answer = quote();
		const { fixture, deduct, tds, picked, tick, pick, enter, text } = await block({ quote: () => of(answer) });
		const settle = async (inputs: Record<string, unknown>) => {
			for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
			for (let i = 0; i < 4; i++) {
				fixture.detectChanges();
				await new Promise((resolve) => setTimeout(resolve, 0));
			}
		};
		// ₹1,00,000 before GST, ₹80,000 of it with TDS on already; what is left to pay is ₹50,000 of it.
		await settle({ paperId: 'eb_1', paperINR: 100_000 });
		await tick();
		expect([deduct.baseText(), text('#tds_wait')]).toEqual(['50000', 'Pick the section, or untick']);
		answer = quote({ workedOnPaperINR: 80_000 });
		await pick('contract');
		expect([deduct.baseText(), picked.at(-1)]).toEqual([
			'20000',
			{ key: 'contract', baseINR: 20_000, amountINR: 500 },
		]);
		expect(tds.quote.mock.calls.map(([query]) => [query.paperId, query.baseINR])).toEqual([
			['eb_1', 50_000],
			['eb_1', 20_000],
		]);
		// All of it had TDS: nothing is left to deduct on, so the payment waits for an amount or the box unticked.
		answer = quote({ workedOnPaperINR: 100_000 });
		await pick('fees');
		expect([deduct.baseText(), picked.at(-1), deduct.waits()]).toEqual(['0', null, 'pick']);
		expect(text('#tds_wait')).toBe('Taken already: untick');
		// One typed by hand is asked about as typed: the CA may want it.
		await enter('70000');
		expect([Number(deduct.baseText()), picked.at(-1)?.baseINR]).toEqual([70_000, 70_000]);
		// Another bill, of which nothing had TDS: the amount typed for the first one doesn't come along.
		answer = quote();
		await settle({ paperId: 'eb_2', base: 30_000, paperINR: 30_000 });
		expect([deduct.baseText(), picked.at(-1)?.baseINR]).toEqual(['30000', 30_000]);
	});

	it('keeps the amount a person typed for the payee while it fits beside the TDS', () => {
		const picked = { key: 'contract', baseINR: 40_000, amountINR: 800 };
		expect(
			[
				[null, null],
				[null, 20_000],
				[picked, null],
				[picked, 20_000],
				[picked, 46_400],
				[picked, 47_200],
			].map(([tds, typed]) => amountBeside(tds as typeof picked | null, 47_200, typed as number | null)),
		).toEqual(['47200', '20000', '46400', '20000', '46400', '46400']);
	});
});

describe('Deduct TDS while the amount it is on changes', () => {
	it('offers the new amount while nobody typed another, keeping the TDS picked until the new one is known', async () => {
		let answer = quote();
		const { fixture, deduct, tds, picked, tick, pick, enter } = await block({ quote: () => of(answer) });
		const settles = async (base: number) => {
			fixture.componentRef.setInput('base', base);
			for (let i = 0; i < 3; i++) {
				fixture.detectChanges();
				await new Promise((resolve) => setTimeout(resolve, 0));
			}
		};
		const asking: unknown[] = [];
		deduct.asking.subscribe((value) => asking.push(value));
		// Switched off: another amount asks nothing.
		await settles(40_000);
		expect(picked).toEqual([]);
		await tick();
		await pick('contract');
		expect(picked).toEqual([null, null, { key: 'contract', baseINR: 40_000, amountINR: 500 }]);
		answer = quote({ amountINR: 250 });
		picked.length = 0;
		await settles(25_000);
		expect([deduct.baseText(), picked]).toEqual(['25000', [{ key: 'contract', baseINR: 25_000, amountINR: 250 }]]);
		expect(asking).toEqual(['pick', 'answer', null, 'answer', null]);
		// Under the limits now: nothing is deducted any more.
		answer = quote({ applies: false });
		await settles(20_000);
		expect(picked.at(-1)).toBeNull();
		// The amount taken out altogether: nothing to ask about.
		const asked = tds.quote.mock.calls.length;
		await settles(0);
		expect([picked.at(-1), tds.quote.mock.calls.length]).toEqual([null, asked]);
		// One typed by hand is never written over.
		await enter('60000');
		await settles(30_000);
		expect(String(deduct.baseText())).toBe('60000');
	});

	it('says what a ticked box still waits for, and asks again for the section it shows when ticked again', async () => {
		let answer: () => unknown = () => of(quote());
		const { deduct, tds, picked, tick, pick } = await block({ quote: () => answer() });
		const waits: unknown[] = [];
		deduct.asking.subscribe((value) => waits.push(value));
		await tick();
		expect([waits, tds.quote.mock.calls.length]).toEqual([['pick'], 0]);
		await pick('contract');
		expect(waits.at(-1)).toBeNull();
		await pick('');
		expect([waits.at(-1), picked.at(-1)]).toEqual(['pick', null]);
		await pick('contract');
		await tick();
		expect([waits.at(-1), picked.at(-1)]).toEqual([null, null]);
		await tick();
		expect([waits.slice(-3), picked.at(-1)?.key]).toEqual([['pick', 'answer', null], 'contract']);
		// No answer: it goes on waiting, never as if nothing were to be deducted.
		answer = () => throwError(() => new Error('offline'));
		await pick('contract');
		expect([waits.at(-1), picked.at(-1), deduct.problem()]).toEqual(['answer', null, true]);
	});

	it('drops an answer that comes after a later question, and one that failed for it', async () => {
		const answers = [new Subject<TdsQuote>(), new Subject<TdsQuote>(), new Subject<TdsQuote>()];
		let asked = 0;
		const { deduct, picked, tick, pick, enter } = await block({ quote: () => answers[asked++] });
		await tick();
		await pick('contract');
		await enter('10000');
		await enter('20000');
		picked.length = 0;
		answers[0]?.next(quote({ amountINR: 1 }));
		answers[0]?.complete();
		answers[1]?.error(new Error('offline'));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect([picked, deduct.problem()]).toEqual([[], false]);
		answers[2]?.next(quote({ amountINR: 200 }));
		answers[2]?.complete();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(picked).toEqual([{ key: 'contract', baseINR: 20_000, amountINR: 200 }]);
	});
});

describe('Deduct TDS when the payment’s day or payee changes', () => {
	async function onADay(gateway: Parameters<typeof block>[0] = {}) {
		const made = await block(gateway);
		const waits: unknown[] = [];
		made.deduct.asking.subscribe((value) => waits.push(value));
		const change = async (input: 'day' | 'supplierId', value: string) => {
			made.fixture.componentRef.setInput(input, value);
			made.fixture.detectChanges();
			const atOnce = waits.at(-1);
			for (let i = 0; i < 3; i++) {
				await new Promise((resolve) => setTimeout(resolve, 0));
				made.fixture.detectChanges();
			}
			return atOnce;
		};
		return { ...made, waits, change };
	}

	it('says to pick a section until one is picked, and asks nothing while the box is not ticked', async () => {
		const { tds, waits, change, find, text, tick, pick } = await onADay();
		await change('day', '2026-11-29');
		expect([tds.choices.mock.calls, waits]).toEqual([[], []]);
		await tick();
		expect(text('#tds_wait')).toBe('Pick the section, or untick');
		// No section yet: the sections of the new day are read, and there is no TDS to ask about.
		expect(await change('day', '2026-11-30')).toBe('pick');
		expect([tds.choices.mock.calls, tds.quote.mock.calls]).toEqual([[['2026-11-29'], ['2026-11-30']], []]);
		await pick('contract');
		expect([find('#tds_wait'), waits.at(-1)]).toEqual([null, null]);
	});

	it('waits at once and works the TDS out again for the new day, and for another payee', async () => {
		let answer = quote({ applies: false });
		const { tds, picked, waits, change, tick, pick } = await onADay({ quote: () => of(answer) });
		await tick();
		await pick('contract');
		expect([waits.at(-1), picked.at(-1)]).toEqual([null, null]);
		answer = quote({ amountINR: 750 });
		expect(await change('day', '2027-04-01')).toBe('answer');
		expect([waits.at(-1), picked.at(-1)?.amountINR]).toEqual([null, 750]);
		expect(tds.quote.mock.lastCall?.[0]).toMatchObject({ day: '2027-04-01', supplierId: 'sup_1' });
		expect(await change('supplierId', 'sup_2')).toBe('answer');
		expect(tds.quote.mock.lastCall?.[0]).toMatchObject({ day: '2027-04-01', supplierId: 'sup_2' });
	});

	it('asks for a section again when the one picked is not in force on the new day', async () => {
		let sections = CHOICES;
		const { deduct, picked, waits, change, text, tick, pick } = await onADay({ choices: () => of(sections) });
		await tick();
		await pick('fees');
		sections = CHOICES.slice(0, 1);
		await change('day', '2027-04-01');
		expect([deduct.key(), waits.at(-1), picked.at(-1)]).toEqual(['', 'pick', null]);
		expect(text('#tds_wait')).toBe('Pick the section, or untick');
	});

	it('goes on waiting when the new day’s sections can’t be read, and drops those of a day left behind', async () => {
		const reads = [new Subject<TdsChoice[]>(), new Subject<TdsChoice[]>(), new Subject<TdsChoice[]>()];
		let read = -1;
		const { deduct, tds, waits, change, tick, pick } = await onADay({
			choices: () => (read < 0 ? of(CHOICES) : reads[read++]),
		});
		await tick();
		await pick('contract');
		read = 0;
		await change('day', '2026-12-01');
		await change('day', '2026-12-02');
		await change('day', '2026-12-03');
		const asked = tds.quote.mock.calls.length;
		reads[0]?.next([]);
		reads[0]?.complete();
		reads[1]?.error(new Error('offline'));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect([deduct.choices(), deduct.problem(), deduct.key()]).toEqual([CHOICES, false, 'contract']);
		reads[2]?.error(new Error('offline'));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect([deduct.problem(), waits.at(-1), tds.quote.mock.calls.length]).toEqual([true, 'answer', asked]);
	});
});

describe('Deduct TDS for a section deducted once a year', () => {
	it('asks again when this is the tenancy’s last payment', async () => {
		const rent = { ...CHOICES[0], key: 'rent', deductAt: 'year_or_tenancy_end' } as TdsChoice;
		const { deduct, tds, picked, tick, pick } = await block({ choices: () => of([rent]) });
		await tick();
		await pick('rent');
		deduct.setTenancyEnds(true);
		await vi.waitFor(() => expect(picked.at(-1)).toMatchObject({ key: 'rent', tenancyEnds: true }));
		expect(tds.quote.mock.calls.at(-1)?.[0]).toMatchObject({ tenancyEnds: true });
		expect(tdsWriteOf(picked.at(-1) ?? null)).toEqual({ key: 'rent', baseINR: 50_000, tenancyEnds: true });
		expect(tdsWriteOf(null)).toBeNull();
	});
});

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

	it('says why in words when the server refuses to work the TDS out', async () => {
		const refused = {
			status: 400,
			error: { error: { code: 'validation_failed', issues: [{ message: 'tds_supplier_abroad' }] } },
		};
		const { tick, pick, text, picked, deduct } = await block({ quote: () => throwError(() => refused) });
		await tick();
		await pick('fees');
		expect([text('.alert-danger'), picked.at(-1), deduct.waits()]).toEqual([
			'Payees in India only',
			null,
			'answer',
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
