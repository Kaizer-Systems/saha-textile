import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { starterTemplates } from '@saha-textile/core-domain';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { speak } from '@core/accounts/cash-short.testing';
import { choose, chosenIn, isOff, nameOf, optionsOf } from '@shared/ui/select/select.testing';

import { PLAIN_TERMS } from './rule-columns';
import { RuleTdsTerms } from './rule-tds-terms';

import type { TaxRuleEntry, TaxRuleSetContent, TdsTerms } from '@saha-textile/contracts';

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
const BUYER = 'tds_194q_buyer_turnover';
const SELLER = 'tcs_206c1h_seller_turnover';
const PAIR = [BUSINESS, PROFESSION];
/** The turnover limits as RS-LIMITS holds them under both Acts; the seller's ended on 31 March 2025. */
const ACT_1961 = { from: '2020-04-01', to: '2026-03-31' };
const LIMITS = [
	entry(BUSINESS, undefined, { code: 'business', name: 'Deductor’s business turnover above', ...ACT_1961 }),
	entry(BUSINESS, undefined, { code: 'business', name: 'Deductor’s business turnover above' }),
	entry(PROFESSION, undefined, { code: 'profession', name: 'Deductor’s gross receipts above', ...ACT_1961 }),
	entry(PROFESSION, undefined, { code: 'profession', name: 'Deductor’s gross receipts above' }),
	entry(BUYER, undefined, { code: 'business', name: 'Buyer’s business turnover above', ...ACT_1961 }),
	entry(BUYER, undefined, { code: 'business', name: 'Buyer’s business turnover above' }),
	entry(SELLER, undefined, {
		code: 'business',
		name: 'Seller’s business turnover above',
		from: '2020-10-01',
		to: '2025-03-31',
	}),
	entry('einvoice_turnover', undefined, { code: '' }),
];
const above = (limits: string[]) => ({ test: 'prev_year_turnover_above' as const, limits });
/** The set's other sections, as RS-TDS has them: most name the deductor's pair, goods its buyer's limit, 206C(1H) its seller's. */
const SECTIONS = [
	entry('goods', { test: above([BUYER]) }),
	entry('contractor', { test: above(PAIR) }),
	entry('rent', { test: above([PROFESSION, BUSINESS]) }),
	entry('sale_of_goods', { test: above([SELLER]) }, { from: '2020-10-01', to: '2025-03-31' }),
	entry('salary', { effect: 'salary' }),
	entry('older_section'),
];

/** What the statements are called, as RS-TDS-FORMS keeps it: two of them, under both Acts. */
const FORMS = [
	entry('form_26q', undefined, {
		code: '26Q',
		name: 'Payments other than salary',
		from: '2021-04-01',
		to: '2026-03-31',
	}),
	entry('form_26q', undefined, { code: '140', name: 'Payments other than salary' }),
	entry('form_26qc', undefined, { code: '141', name: 'Rent paid by an individual' }),
];

async function open(
	own: TaxRuleEntry,
	others: TaxRuleEntry[] = [],
	limits: unknown = LIMITS,
	disabled = false,
	forms: unknown = FORMS,
) {
	const set = (entries: unknown) =>
		of({ versions: entries ? [{ version: 1, content: { kind: 'taxRules', list: 'limits', entries } }] : [] });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [RuleTdsTerms, TranslocoTestingModule.forRoot({ langs: { en: {}, bn: {} } })],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{
				provide: AccountsTemplatesGateway,
				useValue: { get: vi.fn((code: string) => set(code === 'RS-TDS-FORMS' ? forms : limits)) },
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
		fixture.componentRef.setInput('entries', [now, ...others]);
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
	const DEDUCTOR = 'Deductor’s business turnover above · Profession turnover';
	const ALONE = ['Deductor’s business turnover above', 'Profession turnover', 'Buyer’s business turnover above'];

	it('above last year’s turnover: starts with what most sections name, each limit told apart', async () => {
		const { pick, options, tds, at } = await open(entry('fees', { deductors: ['individual_huf'] }), SECTIONS);
		expect(at('rs_turnover_limits')).toBeNull();
		await pick('rs_test', 'prev_year_turnover_above');
		expect(tds()?.test).toEqual(above(PAIR));
		// The pair, the buyer's limit, then each alone; never the seller's, which ended before this entry began.
		expect(options('rs_turnover_limits')).toEqual([DEDUCTOR, ALONE[2], ALONE[0], ALONE[1]]);
		expect([...at('rs_limits_named').children].map((name) => name.textContent)).toEqual([
			'Deductor’s business turnover above',
			'Deductor’s gross receipts above',
		]);
		await pick('rs_turnover_limits', PROFESSION);
		expect(tds()?.test).toEqual(above([PROFESSION]));
		await pick('rs_test', 'always');
		expect(tds()?.test).toEqual({ test: 'always' });
	});

	it('offers the seller’s limit, and what its section names, to an entry from its years', async () => {
		const { options, pick, tds } = await open(entry('fees', { test: above(PAIR) }, ACT_1961), SECTIONS);
		expect(options('rs_turnover_limits')).toEqual([
			DEDUCTOR,
			ALONE[2],
			'Seller’s business turnover above',
			ALONE[0],
			ALONE[1],
		]);
		await pick('rs_turnover_limits', SELLER);
		expect(tds()?.test).toEqual(above([SELLER]));
	});

	it('takes in a limit added later with the same code, alone and by its own name', async () => {
		const later = entry('tds_new_turnover', undefined, {
			code: 'business',
			name: 'A new section’s turnover above',
		});
		const { options, pick, tds } = await open(entry('fees'), SECTIONS, [...LIMITS, later]);
		await pick('rs_test', 'prev_year_turnover_above');
		expect(tds()?.test).toEqual(above(PAIR));
		expect(options('rs_turnover_limits')).toEqual([DEDUCTOR, ALONE[2], ALONE[0], ALONE[1], later.name]);
	});

	it('starts with nothing chosen where no section names a limit, and calls a limit by its turnover when it is the only one', async () => {
		const only = LIMITS.filter((row) => PAIR.includes(row.key));
		const { options, pick, tds, at } = await open(entry('fees'), [entry('contractor')], only);
		await pick('rs_test', 'prev_year_turnover_above');
		// The API refuses to save this, in words: an entry needs its limit.
		expect(tds()?.test).toEqual(above([]));
		expect(chosenIn(at('rs_turnover_limits'))).toBe('');
		expect(options('rs_turnover_limits')).toEqual(['—', 'Business turnover', 'Profession turnover']);
		await pick('rs_turnover_limits', BUSINESS);
		expect(tds()?.test).toEqual(above([BUSINESS]));
		expect(options('rs_turnover_limits')).toEqual(['Business turnover', 'Profession turnover']);
	});

	it('keeps an entry’s own choice when no section names it, last and by whole names', async () => {
		const all = [BUSINESS, PROFESSION, BUYER, SELLER];
		const { options, at, changes } = await open(entry('fees', { test: above(all) }), SECTIONS);
		expect(options('rs_turnover_limits')).toEqual([
			DEDUCTOR,
			ALONE[2],
			ALONE[0],
			ALONE[1],
			`Seller’s business turnover above · ${ALONE[2]} · ${DEDUCTOR}`,
		]);
		expect(chosenIn(at('rs_turnover_limits'))).toBe(optionsOf(at('rs_turnover_limits'))[4]?.value);
		expect(at('rs_limits_named').querySelectorAll('small')).toHaveLength(4);
		expect(changes).toEqual([]);
	});

	it('reads the shipped rules: repairs of 2026 are tested against the deductor’s two limits, each named whole', async () => {
		const newest = (code: string) =>
			starterTemplates('2026-04-01T00:00:00.000Z')
				.find((each) => each.code === code)
				?.versions.at(-1)?.content;
		const [sections, limits] = [newest('RS-TDS'), newest('RS-LIMITS')] as TaxRuleSetContent[];
		const rows = sections?.entries ?? [];
		const own = rows.find(
			(row) =>
				row.key === 'contractor_other_payment' && !row.to && row.tds?.deductors?.includes('individual_huf'),
		) as TaxRuleEntry;
		const plain = { ...own, tds: { ...(own.tds as TdsTerms), test: { test: 'always' as const } } };
		const { options, pick, tds, at } = await open(
			plain,
			rows.filter((row) => row !== own),
			limits?.entries,
		);
		await pick('rs_test', 'prev_year_turnover_above');
		expect(tds()?.test).toEqual(own.tds?.test);
		const deductor = 'TDS by an individual or HUF: business turnover in the preceding year above';
		const buyer = 'TDS on purchase of goods: buyer’s business turnover in the preceding year above';
		expect(options('rs_turnover_limits')).toEqual([
			`${deductor} · Profession turnover`,
			buyer,
			deductor,
			'Profession turnover',
		]);
		expect(at('rs_limits_named').querySelectorAll('small')).toHaveLength(2);
	});

	it('keeps a limit the newest limits no longer hold, by its key', async () => {
		const { options, at } = await open(entry('fees', { test: above(['older_limit']) }), [], null);
		expect(options('rs_turnover_limits')).toEqual(['older_limit']);
		expect(at('rs_limits_named').textContent?.trim()).toBe('older_limit');
		expect(options('rs_test')).toEqual(['Always', 'Only above last year’s turnover limits']);
	});

	it('when not liable under other sections: each one ticked, never none', async () => {
		const others = [
			entry('contractor'),
			entry('contractor', undefined, { from: '2025-04-01', name: 'Contract work' }),
			entry('commission'),
			entry('no_pan', { effect: 'higher_rate' }),
			// Only ever deducted from the company: it can't be liable under it.
			entry('operator_sales', { deductedFrom: 'us' }),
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

describe('the statement a section goes on', () => {
	const offered = async (...given: Parameters<typeof open>) => (await open(...given)).options('rs_statement');

	it('is called as the law the entry stands under calls it', async () => {
		expect(await offered(entry('fees'))).toEqual([
			'24Q',
			'140 · Payments other than salary',
			'26QB',
			'141 · Rent paid by an individual',
			'26QD',
			'27EQ',
		]);
		// An entry that ended with the 1961 Act, whenever it began; one from before the names were kept.
		const ended = await offered(entry('fees', undefined, { from: '1962-04-01', to: '2026-03-31' }));
		expect([ended[1], ended[3]]).toEqual(['26Q · Payments other than salary', '26QC']);
	});

	it('is called by its id where the rules name none', async () => {
		expect(await offered(entry('fees'), [], LIMITS, false, null)).toEqual([
			'24Q',
			'26Q',
			'26QB',
			'26QC',
			'26QD',
			'27EQ',
		]);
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
