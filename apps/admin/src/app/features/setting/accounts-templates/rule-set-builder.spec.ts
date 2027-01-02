// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { DocumentFieldRule } from '@saha-textile/contracts';
import { istDay, todayInIndia } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { pickRange, rangeSaid } from '@core/date-rules/day-limits.testing';
import { dayRefused } from '@core/date-rules/day-refused.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { RuleSetBuilderPage } from './rule-set-builder';

import type { TaxRuleEntry } from '@saha-textile/contracts';

/** Settings › Accounts templates › a tax rule set (AT5). */

const entry = (key: string, over: Partial<TaxRuleEntry> = {}): TaxRuleEntry => ({
	key,
	due: null,
	name: key,
	code: '998212',
	ratePercent: 18,
	expenseRole: 'legal_fees',
	kinds: null,
	from: '2017-07-01',
	to: null,
	source: '13/2017',
	caReview: 'pending',
	limitINR: null,
	limitPer: null,
	...over,
});
const rules = { kind: 'taxRules', entries: [entry('advocate_fees'), entry('sponsorship', { kinds: ['llp'] })] };
const rcm = {
	code: 'RS-RCM',
	name: 'Reverse-charge list',
	kind: 'taxRules',
	versions: [{ version: 1, validFrom: '2017-07-01', content: rules }],
	draft: null,
	updatedAt: 'u1',
};

function setup(options: { template?: unknown; code?: string | null; fail?: unknown; permissions?: string[] } = {}) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const result = () => (options.fail ? throwError(() => options.fail) : of({}));
	const gateway = {
		get: vi.fn(() => of(options.template ?? rcm)),
		changes: vi.fn(() => of({ added: ['Security'], removed: [], renamed: [], changed: ['Advocate'] })),
		saveDraft: vi.fn(result),
		publish: vi.fn(result),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			RuleSetBuilderPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						rs_new_entry: 'New entry',
						date_range_no_end: 'From {{day}}, no end',
						rs_all: 'All',
						co_kind_llp: 'LLP',
						co_kind_partnership: 'Firm',
						rs_per_payment: 'a payment',
						at_problem_template_entry_test: 'Open {{name}}',
						rs_value_days_one: '{{count}} day',
						rs_value_days_other: '{{count}} days',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(convertToParamMap(options.code === null ? {} : { code: options.code ?? 'RS-RCM' })),
				},
			},
			{ provide: AccountsTemplatesGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['accounts_template.edit']) },
			},
		],
	});
	const fixture = TestBed.createComponent(RuleSetBuilderPage);
	return { fixture, page: fixture.componentInstance, gateway, notifier };
}

async function loaded(options: Parameters<typeof setup>[0] = {}) {
	const ready = setup(options);
	ready.fixture.detectChanges();
	await vi.waitFor(() => expect(ready.page.template.data()).toBeTruthy());
	ready.fixture.detectChanges();
	return ready;
}

describe('the rule set builder (AT5)', () => {
	it('opens the newest version as the drawn table, with what each entry applies to', async () => {
		const { page, fixture } = await loaded();
		expect(page.content()).toEqual(rules);
		expect([page.latest(), page.nextVersion()]).toEqual([1, 2]);
		expect(page.appliesTo(entry('a'))).toBe('All');
		expect(page.appliesTo(entry('b', { kinds: ['llp', 'partnership'] }))).toBe('LLP, Firm');
		page.comparing.set(true);
		await vi.waitFor(() => expect(page.changes.data()).toBeTruthy());
		page.selected.set(0);
		expect(page.isNew()).toBe(false);
		fixture.detectChanges();
		expect(fixture.nativeElement.textContent).toContain('Security');
	});

	it('opens a draft, and nothing to edit for a chart or a set never published', async () => {
		const draft = {
			content: { kind: 'taxRules', entries: [] },
			validFrom: '2027-04-01',
			source: 'Notif.',
			notes: 'n',
		};
		const drafted = await loaded({ template: { ...rcm, draft } });
		expect(drafted.page.content()?.entries).toEqual([]);
		expect([drafted.page.source(), drafted.page.notes()]).toEqual(['Notif.', 'n']);
		const chart = await loaded({
			template: { ...rcm, versions: [{ version: 1, content: { kind: 'chart', groups: [], ledgers: [] } }] },
		});
		expect(chart.page.content()).toBeNull();
		expect(chart.page.isNew()).toBe(true);
		chart.page.addEntry();
		expect(chart.page.content()).toBeNull();
		await chart.page.saveDraft();
		expect(chart.gateway.saveDraft).not.toHaveBeenCalled();
		const fresh = await loaded({ template: { ...rcm, versions: [] } });
		expect([fresh.page.content(), fresh.page.latest()]).toEqual([null, 0]);
		const none = setup({ code: null });
		expect([none.page.code(), none.page.latest(), none.page.nextVersion(), none.page.entry()]).toEqual([
			'',
			0,
			1,
			undefined,
		]);
		expect(none.page.isNew()).toBe(true);
		await none.page.saveDraft();
		await none.page.publish();
		expect(none.gateway.publish).not.toHaveBeenCalled();
	});

	it('adds, edits and removes entries: key, role, the kinds it applies to', async () => {
		const { page, fixture } = await loaded();
		page.addEntry();
		expect(page.entry()).toMatchObject({ key: 'new_entry', name: 'New entry', kinds: null, caReview: 'pending' });
		expect([page.selected(), page.isNew()]).toEqual([2, true]);
		page.patch({ key: 'security', name: 'Security services', code: '998525', ratePercent: 18 });
		expect(page.entry()?.key).toBe('security');
		page.role(' security_services ');
		expect(page.entry()?.expenseRole).toBe('security_services');
		// Several, by commas: the first is posted to, a bill's line on any of them is asked about.
		page.role('security_services, courier_charges, Not A Role,security_services');
		expect(page.entry()).toMatchObject({ expenseRole: 'security_services', alsoRoles: ['courier_charges'] });
		expect(page.rolesText(page.entry() as TaxRuleEntry)).toBe('security_services, courier_charges');
		page.role('Not A Role');
		expect(page.entry()).toMatchObject({ expenseRole: null, alsoRoles: undefined });
		expect(page.rolesText(page.entry() as TaxRuleEntry)).toBe('');
		page.allKinds(false);
		expect(page.entry()?.kinds).toEqual(page.kinds);
		page.toggleKind('llp', false);
		expect(page.entry()?.kinds).not.toContain('llp');
		page.toggleKind('llp', true);
		expect(page.entry()?.kinds).toEqual(page.kinds);
		page.allKinds(true);
		page.toggleKind('partnership', true);
		expect(page.entry()?.kinds).toEqual(['partnership']);
		page.patch({ caReview: 'reviewed', to: '2030-03-31' });
		fixture.detectChanges();
		page.remove();
		expect(page.selected()).toBeNull();
		expect(page.content()?.entries.map((row) => row.key)).toEqual(['advocate_fees', 'sponsorship']);
		expect(page.dirty()).toBe(true);
		fixture.detectChanges();
	});

	it('saves the draft, publishes the next version, and lists every problem in words', async () => {
		const { page, gateway, notifier } = await loaded();
		await page.saveDraft();
		expect(gateway.saveDraft).toHaveBeenCalledWith('RS-RCM', {
			content: rules,
			// The server dates a rule set's version the day it is published.
			validFrom: todayInIndia(),
			source: '',
			notes: '',
			expectedUpdatedAt: 'u1',
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('tb_saved');
		page.dirty.set(true);
		await page.publish();
		expect(gateway.publish).not.toHaveBeenCalled();
		page.dirty.set(false);
		await page.publish();
		expect(gateway.publish).toHaveBeenCalledWith('RS-RCM', 'u1');
		const issues = [
			{ code: 'x', message: 'template_entry_dates:b' },
			{ code: 'x', message: 'template_role_missing:yacht_hire:llp' },
		];
		const refused = await loaded({ fail: { error: { error: { issues } } } });
		await refused.page.publish();
		expect(refused.page.problems()).toEqual([
			'at_problem_template_entry_dates',
			'at_problem_template_role_missing',
		]);
		// The API names the entry by its key; the sentence has its name, or the key of one that is gone.
		const tests = [{ message: 'template_entry_test:a' }, { message: 'template_entry_test:gone' }];
		const content = { ...rules, entries: [entry('a', { name: 'Yacht hire' })] };
		const named = await loaded({
			template: { ...rcm, versions: [{ ...rcm.versions[0], content }] },
			fail: { error: { error: { issues: tests } } },
		});
		await named.page.publish();
		expect(named.page.problems()).toEqual(['Open Yacht hire', 'Open gone']);
		const lost = await loaded({ fail: new Error('offline') });
		await lost.page.saveDraft();
		expect(lost.page.problems()).toEqual(['at_action_failed']);
		// A day of an entry that may not be used: its own sentence, not "that didn't work".
		const day = await loaded({ fail: dayRefused('ruleData.from', 'date_not_a_day') });
		await day.page.saveDraft();
		expect(day.page.problems()).toEqual([expect.stringMatching(/^date_refused_/)]);
		expect(lost.page.busy()).toBe(false);
		const readOnly = await loaded({ permissions: [] });
		expect(readOnly.page.canEdit()).toBe(false);
	});
});

describe('the day a version was published, and what it would change (SA-03, SA-04)', () => {
	const publishedOn = (fixture: { nativeElement: HTMLElement }) =>
		fixture.nativeElement.querySelector<HTMLInputElement>('#rs_published_on');

	it('shows the day the version on the page was published, and that a draft gets its own when it is published', async () => {
		const { page, fixture } = await loaded();
		expect(publishedOn(fixture)?.readOnly).toBe(true);
		expect(publishedOn(fixture)?.value).toBe('1 Jul 2017');
		page.addEntry();
		fixture.detectChanges();
		expect(publishedOn(fixture)?.value).toBe('rs_published_on_waits');
		// A new entry starts today until its own law date is typed.
		expect(page.entry()?.from).toBe(todayInIndia());
		const draft = { content: rules, validFrom: '2026-12-01', source: '', notes: '' };
		const drafted = await loaded({ template: { ...rcm, draft } });
		expect(publishedOn(drafted.fixture)?.value).toBe('rs_published_on_waits');
		const unread = setup({ code: null });
		expect(unread.page.publishedOn()).toBeNull();
	});

	it('lists what the version just published would change, until the next draft is saved or another set opens', async () => {
		const impact = { setCode: 'RS-RCM', version: 2, documents: [], keptLocked: 2, listed: true };
		const { page, fixture, gateway } = await loaded();
		expect(page.impactShown()).toBeNull();
		gateway.publish.mockReturnValue(of({ ...rcm, impact }));
		await page.publish();
		fixture.detectChanges();
		const box = () => (fixture.nativeElement as HTMLElement).querySelector('#rs_impact');
		expect(box()?.textContent).toContain('au_impact_none');
		expect(box()?.querySelector('#au_impact_kept')).not.toBeNull();
		await page.saveDraft();
		fixture.detectChanges();
		expect(box()).toBeNull();
		gateway.publish.mockReturnValue(of({ ...rcm, impact: { ...impact, setCode: 'RS-OTHER' } }));
		await page.publish();
		expect(page.impactShown()).toBeNull();
	});
});

describe('TDS sections and limits (AT5b, AT5c)', () => {
	const tds = {
		...rcm,
		code: 'RS-TDS',
		versions: [
			{
				version: 1,
				validFrom: '2026-04-01',
				content: {
					kind: 'taxRules',
					list: 'tds',
					entries: [
						entry('contractor', { code: '393', ratePercent: 1, limitINR: 30_000, limitPer: 'payment' }),
					],
				},
			},
		],
	};
	const limits = {
		...rcm,
		code: 'RS-LIMITS',
		versions: [
			{
				version: 1,
				validFrom: '2026-04-01',
				content: {
					kind: 'taxRules',
					list: 'limits',
					entries: [entry('llp_audit', { ratePercent: 0, limitINR: 2_500_000 })],
				},
			},
		],
	};

	it('names the columns for the list, and shows each limit with what it counts', async () => {
		const reverse = await loaded();
		expect([reverse.page.list(), reverse.page.nameKey(), reverse.page.codeKey()]).toEqual([
			'reverseCharge',
			'rs_service',
			'rs_sac',
		]);
		const sections = await loaded({ template: tds });
		expect([sections.page.list(), sections.page.nameKey(), sections.page.codeKey()]).toEqual([
			'tds',
			'rs_payment',
			'rs_section',
		]);
		sections.page.selected.set(0);
		sections.fixture.detectChanges();
		expect(sections.page.limitText(sections.page.entry() as TaxRuleEntry)).toBe('₹30,000 a payment');
		const caps = await loaded({ template: limits });
		expect([caps.page.list(), caps.page.nameKey()]).toEqual(['limits', 'rs_what']);
		caps.page.selected.set(0);
		caps.fixture.detectChanges();
		expect(caps.page.limitText(caps.page.entry() as TaxRuleEntry)).toBe('₹25,00,000');
		expect(caps.page.limitText(entry('none'))).toBe('—');
		expect(setup({ code: null }).page.list()).toBe('reverseCharge');
	});

	it('opens a TDS entry’s own terms under its box, and keeps what is changed there', async () => {
		const { page, fixture } = await loaded({ template: tds });
		page.choose(0);
		fixture.detectChanges();
		const firm = fixture.nativeElement.querySelector('#rs_class_firm') as HTMLInputElement;
		firm.click();
		expect(page.entry()?.tds?.deductors).toEqual(['individual_huf', 'company']);
		expect(page.dirty()).toBe(true);
	});

	it('takes a limit typed in rupees, clears an empty box, and never goes below nothing', async () => {
		const { page } = await loaded({ template: tds });
		page.choose(0);
		page.limit(50_000);
		expect(page.entry()?.limitINR).toBe(50_000);
		page.limit('-5');
		expect(page.entry()?.limitINR).toBe(0);
		page.limit('');
		expect(page.entry()?.limitINR).toBeNull();
		page.limit(null);
		expect(page.entry()?.limitINR).toBeNull();
	});
});

/** F-01: a rule whose law changed has one entry for each period, all with the same key. */
describe('an entry with the key of another period', () => {
	const old = entry('interest_late_payment', { from: '2010-07-01', to: '2026-03-31', limitINR: 100 });
	const now = entry('interest_late_payment', { from: '2026-04-01', limitINR: 200 });
	const other = entry('contractor', { limitINR: 30_000 });
	const set = (over: Record<string, unknown> = {}) => ({
		...rcm,
		code: 'RS-TDS',
		versions: [
			{
				version: 1,
				validFrom: '2026-04-01',
				content: { kind: 'taxRules', list: 'tds', entries: [old, now, other] },
			},
		],
		...over,
	});
	type Drawn = Awaited<ReturnType<typeof loaded>>['fixture'];
	const find = <T extends HTMLElement>(fixture: Drawn, selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	const draw = async (fixture: Drawn) => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	const press = async (fixture: Drawn, row: number) => {
		(fixture.nativeElement.querySelectorAll('tbody tr')[row] as HTMLElement).click();
		await draw(fixture);
	};
	const type = async (fixture: Drawn, id: string, value: string) => {
		const box = find<HTMLInputElement>(fixture, `#${id}`) as HTMLInputElement;
		box.value = value;
		box.dispatchEvent(new Event('input'));
		box.dispatchEvent(new Event('change'));
		await draw(fixture);
	};

	it('opens the period that was pressed, and a change stays in it', async () => {
		const { page, fixture } = await loaded({ template: set() });
		await press(fixture, 1);
		expect(rangeSaid(find(fixture, '#rs_in_force')).days).toBe('From 1 Apr 2026, no end');
		expect(find<HTMLInputElement>(fixture, '#rs_limit_input')?.value).toBe('200');
		expect(fixture.nativeElement.querySelectorAll('tr.table-active')).toHaveLength(1);
		await type(fixture, 'rs_limit_input', '250');
		pickRange(find(fixture, '#rs_in_force'), '2026-04-01', '2027-03-31');
		expect(page.content()?.entries).toEqual([old, { ...now, limitINR: 250, to: '2027-03-31' }, other]);
	});

	it('takes a third period, which can be given the same key and deleted again; the published ones stay', async () => {
		const { page, fixture } = await loaded({ template: set() });
		page.addEntry();
		await draw(fixture);
		await type(fixture, 'rs_key', 'interest_late_payment');
		expect(page.entry()).toMatchObject({ key: 'interest_late_payment', name: 'New entry' });
		expect(find(fixture, '#rs_key')).not.toBeNull();
		for (const row of [0, 1]) {
			await press(fixture, row);
			expect([find(fixture, '#rs_key'), find(fixture, '#rs_remove')]).toEqual([null, null]);
		}
		await press(fixture, 3);
		find(fixture, '#rs_remove')?.click();
		expect(page.content()?.entries).toEqual([old, now, other]);
		expect(page.selected()).toBeNull();
	});

	it('keeps the form open on its entry when the set is read again, and closes it when the rows have moved', async () => {
		const { page, fixture, gateway } = await loaded({ template: set() });
		const again = async (entries: TaxRuleEntry[], updatedAt: string) => {
			const draft = { content: { kind: 'taxRules', list: 'tds', entries }, validFrom: '2026-04-01' };
			gateway.get.mockReturnValue(of(set({ draft, updatedAt })));
			await page.template.refetch();
			await vi.waitFor(() => {
				fixture.detectChanges();
				expect(page.content()?.entries).toEqual(entries);
			});
		};
		page.choose(1);
		const reviewed: TaxRuleEntry = { ...now, caReview: 'reviewed' };
		await again([old, reviewed, other], 'u2');
		expect(page.entry()).toEqual(reviewed);
		await again([old, other, reviewed], 'u3');
		expect(page.selected()).toBeNull();
	});
});

/** SA-05: the table's columns follow what the set lists. */
describe('the table of each list', () => {
	const table = async (list: string | undefined, entries: TaxRuleEntry[]) => {
		const content = { kind: 'taxRules', list, entries };
		const { fixture } = await loaded({ template: { ...rcm, versions: [{ version: 1, content }] } });
		const texts = (selector: string) =>
			[...(fixture.nativeElement as HTMLElement).querySelectorAll(selector)].map((cell) =>
				cell.textContent?.replace(/\s+/g, ' ').trim(),
			);
		return { heads: texts('th'), cells: texts('tbody td') };
	};
	const force = '1 Jul 2017 – 31 Mar 2026';
	const own = (over: Partial<TaxRuleEntry>) => entry('rule', { to: '2026-03-31', expenseRole: null, ...over });

	it('shows a law value, the day it is tested on and its States', async () => {
		const { heads, cells } = await table('lawValues', [
			own({ code: '', ratePercent: 0, limitINR: 100_000, testedOn: 'invoice_date' }),
			own({ code: 'micro', ratePercent: 0, caReview: 'reviewed', states: ['05'] }),
		]);
		expect(heads).toEqual(['name', 'rs_value', 'payroll_rules_in_force', 'rs_tested_on', 'rs_states', 'rs_source']);
		expect(cells).toEqual([
			...['rule', '₹1,00,000', force, 'rs_tested_invoice_date', 'rs_every_state', '13/2017 at_ca_review'],
			...['rule', 'micro', force, '—', '05', '13/2017'],
		]);
	});

	it('shows a count of days in the words of its number', async () => {
		const { cells } = await table('lawValues', [
			own({ code: '', ratePercent: 0, days: 1 }),
			own({ code: '', ratePercent: 0, days: 180 }),
		]);
		expect([cells[1], cells[7]]).toEqual(['1 day', '180 days']);
	});

	it('shows a GST rate by HSN with its price band', async () => {
		const { heads, cells } = await table('hsnRates', [own({ code: '61', ratePercent: 5 })]);
		expect(heads.slice(0, 4)).toEqual(['name', 'rs_hsn_or_sac', 'rs_rate', 'rs_band']);
		expect(cells.slice(0, 4)).toEqual(['rule', '61', '5%', 'rs_band_any']);
	});

	it('shows a document’s line and whether it is always printed', async () => {
		const field = { documents: 'gst', line: 'gstin', print: 'locked' } as const;
		const { heads, cells } = await table('documentFields', [own({ field }), own({})]);
		expect(heads.slice(1, 4)).toEqual(['rs_documents', 'rs_line', 'rs_printed']);
		expect(cells.slice(1, 4)).toEqual(['rs_documents_gst', 'docf_field_brand_gstin', 'rs_print_locked']);
		expect(cells.slice(7, 10)).toEqual(['—', '—', '—']);
	});

	it('names every document and line a rule can be about, in both languages', async () => {
		const { documents, line: lines, print: prints } = DocumentFieldRule.shape;
		const fields = lines.options.map((line, at) => ({
			documents: documents.options[at % documents.options.length] as DocumentFieldRule['documents'],
			line,
			print: prints.options[at % prints.options.length] as DocumentFieldRule['print'],
		}));
		const { cells } = await table(
			'documentFields',
			fields.map((field) => own({ field })),
		);
		const keys = cells.filter((cell) => /^(rs_documents|docf_field|rs_print)_/.test(cell ?? '')) as string[];
		expect(keys).toHaveLength(fields.length * 3);
		for (const lang of ['en', 'bn'] as const) {
			const words = shippedWords(lang, /^(rs_documents|docf_field_brand|rs_print)_/);
			expect(keys.filter((key) => !words[key])).toEqual([]);
		}
	});

	it('gives a law value, an HSN rate and a document line fields of their own, kept with the entry', async () => {
		const opened = async (list: string, entries: TaxRuleEntry[]) => {
			const content = { kind: 'taxRules', list, entries };
			const ready = await loaded({ template: { ...rcm, versions: [{ version: 1, content }] } });
			const ids = () =>
				[...(ready.fixture.nativeElement as HTMLElement).querySelectorAll('.box input, .box select')].map(
					(box) => box.id,
				);
			return { ...ready, ids };
		};
		const day = { testedOn: 'year_end' as const };
		const law = await opened('lawValues', [own({ days: 30, ...day }), own({ key: 'other', month: 4, ...day })]);
		law.page.choose(0);
		law.fixture.detectChanges();
		expect(law.ids()).toContain('rs_value_number');
		expect(law.ids()).not.toContain('rs_limit_input');
		const days = law.fixture.nativeElement.querySelector('#rs_value_number') as HTMLInputElement;
		days.value = '45';
		days.dispatchEvent(new Event('change'));
		expect([law.page.entry()?.days, law.page.dirty()]).toEqual([45, true]);
		// A new one is tested on the day every other entry is, and an entry of its own day changes nothing for the rest.
		law.page.addEntry();
		expect(law.page.entry()?.testedOn).toBe('year_end');
		law.page.patch({ testedOn: 'invoice_date' });
		law.page.addEntry();
		expect(law.page.entry()?.testedOn).toBeUndefined();

		const line = await opened('documentFields', [
			own({ field: { documents: 'gst', line: 'pan', print: 'locked' } }),
		]);
		line.page.addEntry();
		expect(line.page.entry()).toMatchObject({ field: { documents: 'gst', line: 'legalName', print: 'ticked' } });
		line.fixture.detectChanges();
		expect(line.ids()).toContain('rs_field_line');

		const rate = await opened('hsnRates', [own({ code: '61' })]);
		rate.page.choose(0);
		rate.fixture.detectChanges();
		expect(rate.ids()).toEqual(expect.arrayContaining(['rs_band_above_input', 'rs_band_upto_input']));
	});

	it('shows who deducts TDS, with what else the section says under it', async () => {
		const terms = {
			effect: 'deduct',
			deductors: null,
			test: { test: 'always' },
			onExcess: true,
			noPanRatePercent: null,
			form: '26Q',
			tanNeeded: true,
			deductAt: 'payment_or_credit',
		} as const;
		const { heads, cells } = await table('tds', [own({ code: '393', tds: terms })]);
		expect(heads).toEqual([
			...['name', 'rs_section', 'rs_rate', 'rs_limit', 'rs_who'],
			...['payroll_rules_in_force', 'rs_source'],
		]);
		expect(cells[4]).toBe('All: rs_who_always rs_who_on_excess');
	});

	it('keeps the reverse-charge list’s columns, and shows a list it does not know by name, dates and source', async () => {
		const services = await table(undefined, [own({ expenseRole: 'legal_fees' }), own({})]);
		expect(services.heads[3]).toBe('rs_expense_role');
		expect([services.cells[3], services.cells[10]]).toEqual(['legal_fees', '—']);
		const unknown = await table('something_new', [own({})]);
		expect(unknown.heads).toEqual(['name', 'payroll_rules_in_force', 'rs_source']);
		expect(unknown.cells).toEqual(['rule', force, '13/2017 at_ca_review']);
	});
});
