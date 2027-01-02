import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { speak } from '@core/accounts/cash-short.testing';
import { choose, isOff, nameOf, optionsOf } from '@shared/ui/select/select.testing';

import { PLAIN_TERMS } from './rule-columns';
import { RuleTdsTerms } from './rule-tds-terms';

import type { TaxRuleEntry, TdsTerms } from '@saha-textile/contracts';

/** SA-05: a TDS entry's terms in the builder, each choice kept in the entry's own data. */

const entry = (key: string, tds?: Partial<TdsTerms>, over: Partial<TaxRuleEntry> = {}): TaxRuleEntry => ({
	key,
	name: key,
	code: '393',
	ratePercent: 10,
	expenseRole: null,
	kinds: null,
	from: '2026-04-01',
	to: null,
	source: '',
	caReview: 'pending',
	limitINR: 50_000,
	limitPer: 'year',
	due: null,
	...(tds ? { tds: { ...PLAIN_TERMS, ...tds } } : {}),
	...over,
});
const BUSINESS = 'tds_deductor_turnover_business';
const PROFESSION = 'tds_deductor_turnover_profession';
const LIMITS = [
	entry(BUSINESS, undefined, { code: 'business' }),
	entry(BUSINESS, undefined, { code: 'business', from: '2027-04-01' }),
	entry(PROFESSION, undefined, { code: 'profession' }),
	entry('einvoice_turnover', undefined, { code: '' }),
];

async function open(own: TaxRuleEntry, others: TaxRuleEntry[] = [], limits: unknown = LIMITS, disabled = false) {
	const content = limits && { kind: 'taxRules', list: 'limits', entries: limits };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [RuleTdsTerms, TranslocoTestingModule.forRoot({ langs: { en: {}, bn: {} } })],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{
				provide: AccountsTemplatesGateway,
				useValue: { get: vi.fn(() => of({ versions: content ? [{ version: 1, content }] : [] })) },
			},
		],
	});
	speak('en');
	const fixture = TestBed.createComponent(RuleTdsTerms);
	const page = fixture.nativeElement as HTMLElement;
	const changes: Partial<TaxRuleEntry>[] = [];
	let now = own;
	fixture.componentRef.setInput('entry', own);
	fixture.componentRef.setInput('entries', [own, ...others]);
	fixture.componentRef.setInput('disabled', disabled);
	// As the builder does: what changed is kept in the entry, which comes back in.
	fixture.componentInstance.changed.subscribe((change) => {
		changes.push(change);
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
	const at = <T extends HTMLElement>(id: string) => page.querySelector(`#${id}`) as T;
	const options = (id: string) => optionsOf(at(id)).map(({ textContent }) => textContent);
	const pick = async (id: string, value: string) => {
		choose(at(id), value);
		await settle();
	};
	const press = async (id: string) => {
		at<HTMLInputElement>(id).click();
		await settle();
	};
	const type = async (id: string, text: string) => {
		at<HTMLInputElement>(id).value = text;
		at(id).dispatchEvent(new Event('input'));
		await settle();
	};
	return { c: fixture.componentInstance, page, changes, tds: () => now.tds, at, options, pick, press, type };
}

describe('who deducts', () => {
	it('is every class until one is unticked, and the last one stays', async () => {
		const { at, press, tds } = await open(entry('fees'));
		const ticked = () =>
			['individual_huf', 'firm', 'company'].map((each) => at<HTMLInputElement>(`rs_class_${each}`).checked);
		expect(ticked()).toEqual([true, true, true]);
		await press('rs_class_individual_huf');
		expect(tds()?.deductors).toEqual(['firm', 'company']);
		await press('rs_class_firm');
		expect([tds()?.deductors, at<HTMLInputElement>('rs_class_company').disabled]).toEqual([['company'], true]);
		await press('rs_class_firm');
		await press('rs_class_individual_huf');
		expect(tds()?.deductors).toBeNull();
	});
});

describe('when they deduct', () => {
	it('above last year’s turnover: every limit first, then the one picked', async () => {
		const { pick, options, tds, at } = await open(entry('fees', { deductors: ['individual_huf'] }));
		expect(at('rs_turnover_limits')).toBeNull();
		await pick('rs_test', 'prev_year_turnover_above');
		expect(tds()?.test).toEqual({ test: 'prev_year_turnover_above', limits: [BUSINESS, PROFESSION] });
		expect(options('rs_turnover_limits')).toEqual([
			'Business turnover · Profession turnover',
			'Business turnover',
			'Profession turnover',
		]);
		await pick('rs_turnover_limits', PROFESSION);
		expect(tds()?.test).toEqual({ test: 'prev_year_turnover_above', limits: [PROFESSION] });
		await pick('rs_test', 'always');
		expect(tds()?.test).toEqual({ test: 'always' });
	});

	it('keeps a limit the newest limits no longer hold, by its key', async () => {
		const test = { test: 'prev_year_turnover_above', limits: ['older_limit'] } as const;
		const { options } = await open(entry('fees', { test: { ...test, limits: ['older_limit'] } }), [], null);
		expect(options('rs_turnover_limits')).toEqual(['older_limit']);
		expect(options('rs_test')).toEqual(['Always', 'Only above last year’s turnover limits']);
	});

	it('when not liable under other sections: each one ticked, never none', async () => {
		const others = [
			entry('contractor'),
			entry('contractor', undefined, { from: '2025-04-01', name: 'Contract work' }),
			entry('commission'),
			entry('no_pan', { effect: 'higher_rate' }),
		];
		const { pick, press, tds, at, page } = await open(entry('fees'), others);
		await pick('rs_test', 'not_liable_under');
		expect(tds()?.test).toEqual({ test: 'not_liable_under', keys: ['contractor'] });
		expect(page.querySelector('#rs_sections_named')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
			'The sections it names Contract work · 393 commission · 393',
		);
		expect(at<HTMLInputElement>('rs_section_contractor').disabled).toBe(true);
		await press('rs_section_commission');
		await press('rs_section_contractor');
		expect(tds()?.test).toEqual({ test: 'not_liable_under', keys: ['commission'] });
	});

	it('offers only what it can name, and keeps the entry’s own choice', async () => {
		const { options, c, changes } = await open(entry('fees'), [], null);
		expect(options('rs_test')).toEqual(['Always']);
		c.setTest('prev_year_turnover_above');
		c.setTest('not_liable_under');
		expect(changes).toEqual([]);
		expect([c.limitKeys(), c.named()]).toEqual(['', []]);
	});
});

describe('the rest of a TDS entry', () => {
	it('keeps the statement, the TAN, the time, the rate without a PAN, the part above the limit and the day tested', async () => {
		const { pick, press, type, tds, changes, at } = await open(entry('rent'));
		await pick('rs_statement', '26QC');
		await press('rs_tan');
		await pick('rs_deduct_at', 'year_or_tenancy_end');
		await press('rs_on_excess');
		await type('rs_no_pan', '120');
		expect(tds()).toEqual({
			...PLAIN_TERMS,
			form: '26QC',
			tanNeeded: false,
			deductAt: 'year_or_tenancy_end',
			onExcess: true,
			noPanRatePercent: 100,
		});
		await type('rs_no_pan', '');
		expect(tds()?.noPanRatePercent).toBeNull();
		expect(at<HTMLInputElement>('rs_no_pan').placeholder).toBe('The general rate');
		await pick('rs_tested_on', 'credit_or_payment');
		expect(changes.at(-1)).toEqual({ testedOn: 'credit_or_payment' });
		await pick('rs_tested_on', '');
		expect(changes.at(-1)).toEqual({ testedOn: undefined });
	});

	it('only shows them to who may not change a rule set', async () => {
		const test = { test: 'not_liable_under' as const, keys: ['contractor'] };
		const { page } = await open(entry('fees', { test }), [entry('contractor'), entry('rent')], LIMITS, true);
		const boxes = [...page.querySelectorAll<HTMLInputElement>('.row input')].filter(
			(box) => !box.closest('select2'),
		);
		const lists = [...page.querySelectorAll('select2')];
		expect(boxes.length).toBeGreaterThan(5);
		expect(boxes.every((box) => box.disabled)).toBe(true);
		expect(lists.map(nameOf)).toEqual(['When they deduct', 'Statement', 'Deducted', 'Tested on']);
		expect(lists.every(isOff)).toBe(true);
	});
});
