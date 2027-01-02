// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { ApplicationRef, type Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { map, of, throwError } from 'rxjs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { EDocsGateway } from '@core/edocs/edocs.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { TransfersGateway } from '@core/transfers/transfers.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { EWayBillActionsView } from '@shared/ui/ewb-actions/ewb-actions';

import { TransferPage } from './transfer-page';
import en from '../../../../public/assets/i18n/en.json';

import type { DateBoundsQuery, DateFieldId, DateLimit } from '@saha-textile/contracts';

/**
 * The six times of an e-way bill, each copied from the portal to the minute (date rules, Part 9; ruling 30): picked as a
 * day, an hour and a minute; the page's HTML changed by hand; a computer whose clock is a day ahead; a tab left open
 * over midnight in India; and the API's refusal in words. It is 10 November 2026, 11:50 pm in India.
 */
const LATE = '2026-11-10T18:20:00.000Z';
const AFTER_MIDNIGHT = '2026-11-10T18:40:00.000Z';
let asOf = LATE;
let asked: DateBoundsQuery[] = [];
let sent: Record<string, unknown>[] = [];
let refused: unknown = null;

/** What the API says of each: made up to now; a new end after the making, or past the end of the 10th it has. */
const LIMITS: Partial<Record<DateFieldId, () => { first?: DateLimit; last?: DateLimit | null }>> = {
	'transfer.ewayBillMadeAt': () => ({ last: { on: asOf, why: 'after_today' } }),
	'eWayBill.partBValidUntil': () => ({
		first: { on: '2026-11-09T05:00:00.000Z', why: 'before_event', event: 'ewb_made' },
	}),
	'eWayBill.extendedUntil': () => ({
		first: { on: '2026-11-10T18:30:00.000Z', why: 'before_event', event: 'ewb_over' },
	}),
};
const bounds = (query: DateBoundsQuery) => {
	asked.push(query);
	const today = asOf === LATE ? '2026-11-10' : '2026-11-11';
	const opensOn = asOf;
	return dayLimits(today, { last: null, asOf, opensOn, ...LIMITS[query.field]?.() }).provider.useValue.bounds(query);
};

const transfer = (over: object) => ({
	id: 'tr_1',
	number: 'TR/26-27/000018',
	fromLocationId: 'loc_b',
	toLocationId: 'loc_g',
	fromName: 'Barasat',
	toName: 'Gariahat',
	pieces: 0,
	lines: [],
	note: '',
	crossGstin: false,
	sealNumber: 'S-1',
	boxes: null,
	photoAssetIds: [],
	vehicle: 'WB 26 C 7781',
	ewayBillNumber: null,
	branchInvoice: null,
	valueINR: 60_000,
	estimatedValueINR: 60_000,
	sentBackBy: [],
	voucherIds: [],
	timeline: [{ status: 'requested', at: '2026-11-09T05:00:00.000Z', by: 'u', byName: null }],
	version: 3,
	ewayBillFromINR: 50_000,
	ewayBillNeeded: true,
	asOf,
	...over,
});
const packing = () => transfer({ status: 'packing', may: { pack: true, cancel: true } });
const onTheWay = () => transfer({ status: 'in_transit', may: { ewayBill: true } });
const bill = {
	document: {
		id: 'edoc_1',
		gstin: '19AAPFS4821K1ZM',
		status: 'active',
		ewbNumber: '14102345678901',
		generatedAt: '2026-11-09T05:00:00.000Z',
		validUntil: '2026-11-10T18:29:00.000Z',
	},
	connected: false,
	partB: { open: true, why: null },
	extend: { open: true, why: null, from: null, until: null },
	cancel: { open: false, why: 'past24Hours', until: null },
};
const save = (...args: unknown[]) => {
	sent.push(args.at(-1) as Record<string, unknown>);
	return refused ? throwError(() => refused) : of({});
};
const savedBill = (...args: unknown[]) => save(...args).pipe(map(() => bill));

interface Form {
	what: string;
	box: string;
	field: DateFieldId;
	record: string;
	component: Type<unknown>;
	/** The transfer the page shows; none for the bill's own pop-ups. */
	of?: () => object;
	open: () => void;
	save: string;
	time: string;
	/** What the script sends when nothing was picked. */
	empty: null | undefined;
	/** A day that works, its name in the calendar, and the time picked in it. */
	day: string;
	sends: string;
}
const el = <E extends HTMLElement>(id: string) => document.querySelector(`#${id}`) as E;
const typed = (id: string, value: string) => {
	const input = el<HTMLInputElement>(id);
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
};
const number = (id: string) => () => typed(id, '14102345679012');
const enter = () => el('tr_ewb_enter').click();
const FORMS: Form[] = [
	{
		what: 'Made on, at packing',
		box: 'tr_eway_made',
		field: 'transfer.ewayBillMadeAt',
		record: 'tr_1',
		component: TransferPage,
		of: packing,
		open: number('tr_eway'),
		save: 'tr_save',
		time: 'ewayBillMadeAt',
		empty: null,
		day: 'Tue, 10 Nov 2026',
		sends: '2026-11-10T04:37:00.000Z',
	},
	{
		what: 'Valid until, at packing',
		box: 'tr_eway_valid',
		field: 'transfer.ewayBillValidUntil',
		record: 'tr_1',
		component: TransferPage,
		of: packing,
		open: number('tr_eway'),
		save: 'tr_save',
		time: 'ewayBillValidUntil',
		empty: null,
		day: 'Thu, 12 Nov 2026',
		sends: '2026-11-12T04:37:00.000Z',
	},
	{
		what: 'Valid until, after Update vehicle',
		box: 'ewb_partb_valid',
		field: 'eWayBill.partBValidUntil',
		record: 'edoc_1',
		component: EWayBillActionsView,
		open: () => el('ewb_part_b').click(),
		save: 'ewb_partb_save',
		time: 'validUntil',
		empty: undefined,
		day: 'Thu, 12 Nov 2026',
		sends: '2026-11-12T04:37:00.000Z',
	},
	{
		what: 'New valid until, after Extend',
		box: 'ewb_extend_valid',
		field: 'eWayBill.extendedUntil',
		record: 'edoc_1',
		component: EWayBillActionsView,
		open: () => el('ewb_extend').click(),
		save: 'ewb_extend_save',
		time: 'validUntil',
		empty: undefined,
		day: 'Thu, 12 Nov 2026',
		sends: '2026-11-12T04:37:00.000Z',
	},
];

function draw(component: Type<unknown>, shown?: () => object) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: DateRulesGateway, useValue: { bounds } },
			{ provide: TransfersGateway, useValue: { one: () => of(shown?.()), pack: save, eWayBill: save } },
			{
				provide: EDocsGateway,
				useValue: { eWayBillActions: () => of(bill), updatePartB: savedBill, extendEWayBill: savedBill },
			},
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'tr_1' })) } },
		],
	});
	const fixture = TestBed.createComponent(component);
	document.body.append(fixture.nativeElement);
	if (component === EWayBillActionsView) fixture.componentRef.setInput('transferId', 'tr_1');
	return fixture;
}

/** The page with its form open, and what a person does in it. */
async function open(component: Type<unknown>, shown: (() => object) | undefined, start: () => void) {
	const fixture: ComponentFixture<unknown> = draw(component, shown);
	const turn = async () => {
		for (let i = 0; i < 6; i++) {
			await vi.advanceTimersByTimeAsync(1);
			fixture.detectChanges();
			TestBed.inject(ApplicationRef).tick();
		}
	};
	await turn();
	start();
	await turn();
	const day = async (box: string, name: string) => {
		// A click beside an open calendar shuts it.
		for (const event of ['mousedown', 'mouseup'])
			document.body.dispatchEvent(new MouseEvent(event, { bubbles: true }));
		await turn();
		el(box).click();
		await turn();
		const cell = [...document.querySelectorAll<HTMLElement>('.dropdown-menu.show .ngb-dp-day')].find((at) =>
			at.getAttribute('aria-label')?.startsWith(name),
		);
		return cell?.querySelector<HTMLElement>('.custom-day') as HTMLElement;
	};
	return {
		turn,
		day,
		/** The day, then its hour and its minute, each from its own list. */
		pick: async (box: string, name: string, hour: string, minute: string) => {
			(await day(box, name)).click();
			await turn();
			for (const [at, row] of [hour, minute].entries()) {
				const list = document.querySelectorAll('.dropdown-menu.show select2')[at] as HTMLElement;
				(list.querySelector('.selection') as HTMLElement).click();
				await turn();
				const rows = [...list.querySelectorAll<HTMLElement>('li[role=option]')];
				(rows.find(({ textContent }) => textContent?.trim() === row) as HTMLElement).click();
				await turn();
			}
		},
		press: async (id: string) => {
			el<HTMLButtonElement>(id).click();
			await turn();
		},
		off: (id: string) => el<HTMLButtonElement>(id).disabled,
		says: (box: string) => el(`${box}_note`)?.textContent?.replace(/\s+/g, ' ').trim(),
	};
}

// The theme's dropdown finds its chosen row by the text a browser shows, which jsdom doesn't work out.
const shownText = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'innerText');
beforeAll(() => {
	Object.defineProperty(HTMLElement.prototype, 'innerText', {
		configurable: true,
		get(this: HTMLElement) {
			return this.textContent ?? '';
		},
	});
});
afterAll(() => {
	if (shownText) Object.defineProperty(HTMLElement.prototype, 'innerText', shownText);
	else Reflect.deleteProperty(HTMLElement.prototype, 'innerText');
});
beforeEach(() => {
	vi.useFakeTimers({ now: new Date(LATE) });
	asOf = LATE;
	asked = [];
	sent = [];
	refused = null;
});
afterEach(() => {
	TestBed.resetTestingModule();
	document.body.replaceChildren();
	setDateLanguage('en');
	vi.useRealTimers();
});

describe.each(FORMS)('$what', (form) => {
	const start = () => open(form.component, form.of, form.open);

	it('sends the day, hour and minute picked, within the limits of its own record', async () => {
		const { pick, press } = await start();
		expect(el<HTMLInputElement>(form.box).value).toBe('');
		await pick(form.box, form.day, '10 am', '07');
		expect(asked).toContainEqual({ field: form.field, record: form.record });
		expect(el<HTMLInputElement>(form.box).value).toBe(`${form.day} · 10:07 am`);
		await press(form.save);
		expect(sent.at(-1)?.[form.time]).toBe(form.sends);
	});

	it('sends no time written into the page’s HTML', async () => {
		const { press } = await start();
		const input = el<HTMLInputElement>(form.box);
		for (const name of ['readonly', 'type']) input.removeAttribute(name);
		input.value = '2027-11-10T10:07';
		for (const event of ['input', 'change', 'blur']) input.dispatchEvent(new Event(event, { bubbles: true }));
		await press(form.save);
		expect(sent.at(-1)?.[form.time]).toBe(form.empty);
	});
});

describe('when the e-way bill was made', () => {
	it('is no later than now by the API’s clock, though this computer’s is a day ahead', async () => {
		vi.setSystemTime(new Date('2026-11-11T18:20:00.000Z'));
		const { day } = await open(TransferPage, packing, number('tr_eway'));
		expect((await day('tr_eway_made', 'Wed, 11 Nov 2026')).classList).toContain('text-muted');
		const [now] = document.querySelectorAll('.dropdown-menu.show [ngbdropdownitem]');
		expect(now?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Now Tue, 10 Nov, 11:50 pm');
	});

	it('left open over midnight, the new day opens', async () => {
		const { pick, press, turn } = await open(TransferPage, packing, number('tr_eway'));
		asOf = AFTER_MIDNIGHT;
		await vi.advanceTimersByTimeAsync(20 * 60_000);
		await turn();
		await pick('tr_eway_made', 'Wed, 11 Nov 2026', '12 am', '05');
		await press('tr_save');
		expect(sent.at(-1)?.['ewayBillMadeAt']).toBe('2026-11-10T18:35:00.000Z');
	});
});

describe('the end of an e-way bill', () => {
	it('goes with the goods while it lasts, whatever this computer’s clock says', async () => {
		// By this computer it is the 12th, and the bill seems to have ended.
		vi.setSystemTime(new Date('2026-11-12T18:20:00.000Z'));
		const { pick, off } = await open(TransferPage, packing, number('tr_eway'));
		await pick('tr_eway_made', 'Tue, 10 Nov 2026', '10 am', '07');
		await pick('tr_eway_valid', 'Wed, 11 Nov 2026', '11 pm', '59');
		expect(off('tr_dispatch')).toBe(false);
	});

	it('that is not after its making can’t be saved, at packing or in the pop-up, and the box says why', async () => {
		const why =
			'Valid until 9 Nov 2026, 10:07 am is not after the e-way bill was made (10 Nov 2026, 10:07 am). Choose a time from 10 Nov 2026, 10:07 am on.';
		// A bill that has ended may be saved half way at packing; for goods on their way it is refused for that already.
		for (const [shown, begin, box, prefix, button, ended] of [
			[packing, () => undefined, 'tr_eway', 'tr_eway', 'tr_save', false],
			[onTheWay, enter, 'tr_ewb_entry_number', 'tr_ewb_entry', 'tr_ewb_entry_save', true],
		] as const) {
			const { pick, off, says, turn } = await open(TransferPage, shown, begin);
			number(box)();
			await pick(`${prefix}_made`, 'Mon, 9 Nov 2026', '10 am', '05');
			await pick(`${prefix}_valid`, 'Mon, 9 Nov 2026', '10 am', '07');
			expect([off(button), says(`${prefix}_valid`)]).toEqual([ended, undefined]);
			await pick(`${prefix}_made`, 'Tue, 10 Nov 2026', '10 am', '07');
			await turn();
			expect([off(button), says(`${prefix}_valid`)]).toEqual([true, why]);
			TestBed.resetTestingModule();
			document.body.replaceChildren();
		}
	});

	it('is entered with its making for goods already on their way', async () => {
		const { pick, press } = await open(TransferPage, onTheWay, enter);
		number('tr_ewb_entry_number')();
		await pick('tr_ewb_entry_made', 'Tue, 10 Nov 2026', '10 am', '07');
		await pick('tr_ewb_entry_valid', 'Wed, 11 Nov 2026', '11 pm', '59');
		await press('tr_ewb_entry_save');
		expect(sent.at(-1)).toMatchObject({
			ewayBillMadeAt: '2026-11-10T04:37:00.000Z',
			ewayBillValidUntil: '2026-11-11T18:29:00.000Z',
		});
	});

	it('is extended past the one it has: the day it ends on is shut, and says so', async () => {
		const { day } = await open(EWayBillActionsView, undefined, () => el('ewb_extend').click());
		const shut = await day('ewb_extend_valid', 'Tue, 10 Nov 2026');
		expect(shut.parentElement?.title).toBe('Before the day its present validity is over (Wed, 11 Nov 2026)');
		expect((await day('ewb_extend_valid', 'Wed, 11 Nov 2026')).classList).not.toContain('text-muted');
	});

	it('refused by the API is said in words, in the pop-up', async () => {
		const { pick, press } = await open(EWayBillActionsView, undefined, () => el('ewb_extend').click());
		await pick('ewb_extend_valid', 'Thu, 12 Nov 2026', '11 pm', '59');
		const params = {
			field: 'eWayBill.extendedUntil',
			sent: '2026-11-12T18:29:00.000Z',
			boundary: '2026-11-12T18:30:00.000Z',
			why: 'before_event',
			event: 'ewb_over',
			first: '2026-11-12T18:30:00.000Z',
		};
		refused = {
			error: { error: { issues: [{ code: 'date_before_event', message: 'date_before_event', params }] } },
		};
		await press('ewb_extend_save');
		expect(el('ewb_problem').textContent?.trim()).toBe(
			'New valid until 12 Nov 2026, 11:59 pm is before its present validity is over (13 Nov 2026, 12:00 am). Choose a time from 13 Nov 2026, 12:00 am on.',
		);
	});
});
