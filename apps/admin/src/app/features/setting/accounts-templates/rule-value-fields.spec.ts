import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { TaxRuleEntry, type TaxRuleList } from '@saha-textile/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { choose, chosenIn, isList, isOff, nameOf, optionsOf } from '@shared/ui/select/select.testing';

import { RuleValueFields, valueKindOf, type ValueKind } from './rule-value-fields';

/** SA-05: a law value's, an HSN rate's and a document line's own fields in the builder, each kept in the entry's data. */

const entry = (over: Partial<TaxRuleEntry> = {}): TaxRuleEntry => ({
	key: 'rule',
	name: 'A rule',
	code: '',
	ratePercent: 0,
	expenseRole: null,
	kinds: null,
	from: '2026-04-01',
	to: null,
	source: '',
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	due: null,
	...over,
});
const DUE = { returnType: 'GSTR-3B', scheme: null, day: 30, monthsAfter: 8, states: [], period: null } as const;

async function open(list: TaxRuleList, own: TaxRuleEntry, options: { disabled?: boolean; lang?: 'en' | 'bn' } = {}) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [RuleValueFields, TranslocoTestingModule.forRoot({ langs: { en: {}, bn: {} } })],
	});
	speak(options.lang ?? 'en');
	const fixture = TestBed.createComponent(RuleValueFields);
	const page = fixture.nativeElement as HTMLElement;
	let now = own;
	fixture.componentRef.setInput('entry', own);
	fixture.componentRef.setInput('list', list);
	fixture.componentRef.setInput('disabled', options.disabled ?? false);
	// As the builder does: what changed is kept in the entry, which comes back in.
	fixture.componentInstance.changed.subscribe((change) => {
		now = { ...now, ...change };
		fixture.componentRef.setInput('entry', now);
	});
	const settle = async () => {
		for (let i = 0; i < 3; i += 1) {
			await new Promise((done) => setTimeout(done, 0));
			fixture.detectChanges();
		}
	};
	await settle();
	const at = <T extends HTMLElement>(id: string) => page.querySelector<T>(`#${id}`) as T;
	/** The boxes and lists of the form, without the search box a theme list has of its own. */
	const fields = () =>
		[...page.querySelectorAll<HTMLInputElement>('input, select, select2')].filter(
			(box) => !box.parentElement?.closest('select2'),
		);
	const send = (event: string) => async (id: string, value: string) => {
		if (isList(at(id))) choose(at(id), value);
		else {
			at<HTMLInputElement>(id).value = value;
			at(id).dispatchEvent(new Event(event));
		}
		await settle();
	};
	return {
		at,
		fields,
		/** The entry as it is kept: what the API would read from it. */
		kept: () => TaxRuleEntry.parse(JSON.parse(JSON.stringify(now))),
		now: () => now,
		shown: (id: string) => (isList(at(id)) ? chosenIn(at(id)) : at<HTMLInputElement>(id).value),
		options: (id: string) => [...at<HTMLSelectElement>(id).options].map((option) => option.text.trim()),
		ids: () => fields().map((box) => box.id),
		pick: send('change'),
		type: send('input'),
	};
}

afterEach(() => setDateLanguage('en'));

describe('a law value', () => {
	it('opens on the kind of value the entry holds', () => {
		const kinds: [ValueKind, Partial<TaxRuleEntry>][] = [
			['due', { due: { ...DUE, states: [] } }],
			['days', { days: 180 }],
			['working_days', { count: { value: 2, unit: 'working_days' } }],
			['month', { month: 4 }],
			['window', { window: { fromDayOfLastMonth: 1, daysAfterYearEnd: 15 } }],
			['row', { tableRow: 3, code: 'creditNote' }],
			['amount', { limitINR: 0 }],
			['plain', { ratePercent: 12, code: '12' }],
		];
		for (const [kind, over] of kinds) expect(valueKindOf(entry(over))).toBe(kind);
	});

	it('is a number in a unit: whole, within what the unit takes, and the one that stands otherwise', async () => {
		const { pick, shown, now, options } = await open('lawValues', entry({ days: 30 }));
		expect([shown('rs_value_kind'), shown('rs_value_number')]).toEqual(['days', '30']);
		expect(options('rs_value_kind')).toEqual([
			...['Days', 'Months', 'Years', 'Working days', 'Kilometres a day', 'Days before the year starts'],
			...['Return periods', 'Month a year starts in', 'Days around the year’s end', 'Row of a return’s table'],
			...['Day after a period ends', 'Amount', 'Only the rate or the code above'],
		]);
		await pick('rs_value_number', '45');
		expect(now().days).toBe(45);
		for (const wrong of ['', '0', '1.5', '4000']) {
			await pick('rs_value_number', wrong);
			expect([now().days, shown('rs_value_number')]).toEqual([45, '45']);
		}
	});

	it('takes its number along to another unit, and leaves nothing of the last kind behind', async () => {
		const { pick, kept, shown } = await open('lawValues', entry({ days: 180, states: ['05'] }));
		await pick('rs_value_kind', 'months');
		expect([kept().count, kept().days]).toEqual([{ unit: 'months', value: 180 }, undefined]);
		await pick('rs_value_number', '72');
		expect(kept().count).toEqual({ unit: 'months', value: 72 });
		await pick('rs_value_kind', 'row');
		await pick('rs_value_number', '4');
		expect([kept().tableRow, kept().count]).toEqual([4, undefined]);
		await pick('rs_value_kind', 'days');
		expect([kept().days, kept().tableRow, shown('rs_value_number')]).toEqual([4, undefined, '4']);
		// A number another kind can't take comes as near as it can: a table has 99 rows at most.
		await pick('rs_value_number', '365');
		await pick('rs_value_kind', 'row');
		expect(kept().tableRow).toBe(99);
		await pick('rs_value_kind', 'plain');
		expect([valueKindOf(kept()), kept().states]).toEqual(['plain', ['05']]);
		await pick('rs_value_kind', 'years');
		expect(kept().count).toEqual({ unit: 'years', value: 0 });
	});

	it('is a month by its name, in both languages', async () => {
		const { pick, kept, options } = await open('lawValues', entry(), { lang: 'bn' });
		await pick('rs_value_kind', 'month');
		expect([kept().month, options('rs_value_month')[3]]).toEqual([1, 'এপ্রিল']);
		await pick('rs_value_month', '4');
		expect(kept().month).toBe(4);
	});

	it('is a window around the year’s end, its two ends each in their bounds', async () => {
		const { pick, kept, shown } = await open('lawValues', entry());
		await pick('rs_value_kind', 'window');
		await pick('rs_value_from_day', '25');
		await pick('rs_value_days_after', '7');
		expect(kept().window).toEqual({ fromDayOfLastMonth: 25, daysAfterYearEnd: 7 });
		await pick('rs_value_from_day', '32');
		await pick('rs_value_days_after', '-1');
		expect([shown('rs_value_from_day'), shown('rs_value_days_after')]).toEqual(['25', '7']);
		expect(kept().window).toEqual({ fromDayOfLastMonth: 25, daysAfterYearEnd: 7 });
	});

	it('is an amount with what it counts, never empty', async () => {
		const { pick, kept, shown, at } = await open('lawValues', entry());
		expect(at('rs_value_per')).toBeNull();
		await pick('rs_value_kind', 'amount');
		await pick('rs_value_amount', '250000');
		expect(nameOf(at('rs_value_per'))).toBe('Counts');
		expect(optionsOf(at('rs_value_per'))[0]).toMatchObject({ value: '', disabled: false });
		await pick('rs_value_per', 'year');
		expect([kept().limitINR, kept().limitPer]).toEqual([250_000, 'year']);
		for (const wrong of ['', '-5']) {
			await pick('rs_value_amount', wrong);
			expect([kept().limitINR, shown('rs_value_amount')]).toEqual([250_000, '250000']);
		}
		await pick('rs_value_per', '');
		expect(kept().limitPer).toBeNull();
	});

	it('keeps what a yearly rate counts in reach', async () => {
		const { ids, shown } = await open('lawValues', entry({ ratePercent: 12, limitPer: 'year' }));
		expect(ids()).toEqual(['rs_value_kind', 'rs_value_per', 'rs_value_tested_on', 'rs_value_states']);
		expect(shown('rs_value_per')).toBe('year');
	});

	it('is a day after a period: the States go with it, there and back', async () => {
		const { pick, kept, at } = await open('lawValues', entry({ states: ['05', '12'] }));
		await pick('rs_value_kind', 'due');
		expect([kept().due?.states, kept().states]).toEqual([['05', '12'], undefined]);
		// A due date's own States box stands with its other boxes.
		expect(at('rs_value_states')).toBeNull();
		await pick('rs_value_kind', 'days');
		expect([kept().due, kept().states, kept().days]).toEqual([null, ['05', '12'], 1]);
		const everywhere = await open('lawValues', entry());
		await everywhere.pick('rs_value_kind', 'due');
		expect(everywhere.kept().due?.states).toEqual([]);
	});

	it('says which States it is for and the day it is tested on', async () => {
		const { pick, kept, shown, options } = await open('lawValues', entry({ days: 30 }));
		await pick('rs_value_states', '19, 7 ,27,19, x');
		expect([kept().states, shown('rs_value_states')]).toEqual([['19', '27'], '19, 27']);
		await pick('rs_value_states', '');
		expect(kept().states).toBeUndefined();
		expect(options('rs_value_tested_on')).toContain('Year’s end');
		await pick('rs_value_tested_on', 'year_end');
		expect(kept().testedOn).toBe('year_end');
		await pick('rs_value_tested_on', '');
		expect(kept().testedOn).toBeUndefined();
	});
});

describe('a GST rate by HSN', () => {
	it('holds from one price to another, or at any price', async () => {
		const { type, pick, kept, ids } = await open('hsnRates', entry({ code: '61', ratePercent: 5 }));
		expect(ids()).toEqual(['rs_band_above_input', 'rs_band_upto_input', 'rs_value_tested_on']);
		await type('rs_band_upto_input', '1000');
		const priceBasis = 'tax_included_unit_price';
		expect(kept().hsnRate).toEqual({ aboveINR: null, upToINR: 1000, priceBasis });
		await type('rs_band_above_input', '500');
		expect(kept().hsnRate).toEqual({ aboveINR: 500, upToINR: 1000, priceBasis });
		await type('rs_band_upto_input', '');
		expect(kept().hsnRate).toEqual({ aboveINR: 500, upToINR: null, priceBasis });
		await type('rs_band_above_input', '');
		expect(kept().hsnRate).toBeNull();
		await pick('rs_value_tested_on', 'time_of_supply');
		expect(kept().testedOn).toBe('time_of_supply');
	});
});

describe('a document’s line', () => {
	it('is picked with the documents it is on and whether it is always printed', async () => {
		const { pick, kept, ids, options } = await open('documentFields', entry());
		expect(ids()).toEqual(['rs_field_documents', 'rs_field_line', 'rs_field_print']);
		expect(options('rs_field_documents')).toEqual(['Every GST document']);
		expect(options('rs_field_print')).toEqual(['Always (cannot be unticked)', 'Ticked to start']);
		await pick('rs_field_line', 'gstin');
		expect(kept().field).toEqual({ documents: 'gst', line: 'gstin', print: 'ticked' });
		await pick('rs_field_print', 'locked');
		await pick('rs_field_documents', 'gst');
		expect(kept().field).toEqual({ documents: 'gst', line: 'gstin', print: 'locked' });
	});
});

it('is only read by who can’t change it', async () => {
	for (const [list, over] of [
		['lawValues', { days: 30 }],
		['lawValues', { month: 4 }],
		['lawValues', { window: { fromDayOfLastMonth: 1, daysAfterYearEnd: 15 } }],
		['lawValues', { limitINR: 5 }],
		['hsnRates', {}],
		['documentFields', {}],
	] as const) {
		const { fields } = await open(list, entry(over), { disabled: true });
		const off = fields().map((box) => (isList(box) ? isOff(box) : box.disabled));
		expect(off.length > 2 && off.every(Boolean)).toBe(true);
	}
});
