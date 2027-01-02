import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { refused, speak } from '@core/accounts/cash-short.testing';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { CompanyGateway } from '@core/company/company.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { AccountsTemplatesPage, templateWords } from './accounts-templates-page';

/** Settings › Accounts templates (AT2). */

const row = (patch: Record<string, unknown>) => ({
	code: 'CH-COMMON',
	name: 'Shared chart',
	kind: 'chart',
	appliesTo: { all: true, kinds: [] },
	latestVersion: 2,
	validFrom: '2026-04-01',
	caReview: 'pending',
	locked: false,
	lockReason: null,
	installedVersion: 1,
	updateAvailable: true,
	...patch,
});
const rows = [
	row({}),
	row({
		code: 'CH-PROP',
		appliesTo: { all: false, kinds: ['proprietorship'] },
		latestVersion: 1,
		updateAvailable: false,
	}),
	row({
		code: 'CH-FIRM',
		appliesTo: { all: false, kinds: ['partnership', 'llp'] },
		locked: true,
		installedVersion: null,
	}),
	row({ code: 'RS-RCM', kind: 'taxRules', installedVersion: null, updateAvailable: false }),
	row({
		code: 'CH-NEW',
		appliesTo: { all: false, kinds: ['llp'] },
		latestVersion: null,
		validFrom: null,
		caReview: null,
		hasDraft: true,
		installedVersion: null,
		updateAvailable: false,
	}),
];

const update = {
	code: 'CH-COMMON',
	name: 'Shared chart',
	kind: 'chart',
	installedVersion: 1,
	version: 2,
	validFrom: '2026-12-01',
	changes: { added: ['Legal fees'], removed: ['Old'], renamed: ['Renamed'], changed: ['Moved'] },
	kept: [
		{ kind: 'name', label: 'Indirect expenses', ours: 'Overheads', theirs: 'Indirect expenses' },
		{ kind: 'role', label: 'Shop rent', ours: 'Shop rent (Barasat)', theirs: 'Rent' },
	],
};

function setup(options: { permissions?: string[]; fail?: unknown; updateFails?: unknown } = {}) {
	const close = vi.fn();
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const result = (made: unknown) => (options.fail ? throwError(() => options.fail) : of(made));
	const gateway = {
		library: () => of(rows),
		create: vi.fn((write: { code: string }) => result({ code: write.code })),
		importTemplate: vi.fn((t: { code: string }) => result({ code: t.code })),
		update: vi.fn(() => (options.updateFails ? throwError(() => options.updateFails) : of(update))),
		install: vi.fn(() => result(rows)),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			AccountsTemplatesPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						at_imported: 'Imported {{code}}',
						at_import_not_json: 'Not a template',
						au_kept_name: 'Kept: {{ours}} instead of {{theirs}}',
						au_kept_role: 'Kept: {{label}} to {{ours}} instead of {{theirs}}',
						au_installed: '{{code}} v{{version}} installed',
						au_install: 'Install from {{date}}',
						au_install_version: 'Install v{{version}}',
						at_version_from: 'v{{version}} · from {{date}}',
						at_version_published: 'v{{version}} · published on {{date}}',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{ provide: AccountsTemplatesGateway, useValue: gateway },
			{ provide: CompanyGateway, useValue: { profile: () => of({ kind: 'proprietorship' }) } },
			{ provide: NgbModal, useValue: { open: vi.fn(() => ({ close })) } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['accounts_template.edit']) },
			},
		],
	});
	const fixture = TestBed.createComponent(AccountsTemplatesPage);
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	return { fixture, page: fixture.componentInstance, gateway, notifier, close, navigate };
}

describe('the accounts templates library (AT2)', () => {
	it('lists every template, filtered by kind and type, with another kind’s greyed and the state of each', async () => {
		const { fixture, page } = setup();
		expect(page.rows()).toEqual([]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.rows()).toHaveLength(5));
		await vi.waitFor(() => expect(page.profile.data()).toBeTruthy());
		page.kind.set('llp');
		expect(page.rows().map((r) => r.code)).toEqual(['CH-COMMON', 'CH-FIRM', 'RS-RCM', 'CH-NEW']);
		page.type.set('taxRules');
		expect(page.rows().map((r) => r.code)).toEqual(['RS-RCM']);
		fixture.detectChanges();
		expect(page.appliesTo(rows[0] as never)).toContain('at_all_kinds');
		expect(page.appliesTo(rows[2] as never)).toContain('co_kind_partnership');
		expect(rows.map((r) => page.state(r as never).key)).toEqual([
			'at_state_update',
			'at_state_installed',
			'at_state_locked',
			'at_state_not_installed',
			'at_state_draft',
		]);
		expect(page.day('2026-04-01')).toBe('1 Apr 2026');
	});
});

describe('New template and Import (AT2)', () => {
	it('starts a draft from a valid code, a name and who it applies to, then opens its builder', async () => {
		const { fixture, page, gateway, close, navigate } = setup();
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.library.data()).toBeTruthy());
		page.openNew({} as never);
		expect(page.canCreate()).toBe(false);
		await page.create();
		expect(gateway.create).not.toHaveBeenCalled();
		page.patchNew({ code: 'CH-FIRM-DEED', name: 'Partners from the deed' });
		page.toggleKind('partnership', true);
		page.toggleKind('llp', true);
		page.toggleKind('llp', false);
		expect(page.fresh().appliesTo).toEqual({ all: false, kinds: ['partnership'] });
		expect(page.startOptions().map((o) => o.code)).toEqual(['CH-COMMON', 'CH-PROP', 'CH-FIRM']);
		page.toggleKind('partnership', false);
		expect(page.canCreate()).toBe(false);
		page.patchNew({ appliesTo: { all: true, kinds: [] }, startFrom: 'CH-FIRM' });
		fixture.detectChanges();
		expect(page.canCreate()).toBe(true);
		await page.create();
		expect(gateway.create).toHaveBeenCalledWith(
			expect.objectContaining({ code: 'CH-FIRM-DEED', startFrom: 'CH-FIRM' }),
		);
		expect(close).toHaveBeenCalled();
		expect(navigate).toHaveBeenCalledWith(['/setting/accounts-templates', 'CH-FIRM-DEED']);
		page.creating.set(true);
		expect(page.canCreate()).toBe(false);
	});

	it('says why a new template was refused', async () => {
		const refused = {
			error: { error: { issues: [{ code: 'duplicate_template_code', message: 'duplicate_template_code' }] } },
		};
		const { page, notifier } = setup({ fail: refused });
		page.patchNew({ code: 'CH-FIRM', name: 'x' });
		await page.create();
		expect(notifier.showError).toHaveBeenCalledWith('at_problem_duplicate_template_code');
		expect(page.creating()).toBe(false);
	});

	it('imports a saved template file, and says when the file is not one', async () => {
		const file = (text: string) => ({ files: [{ text: async () => text }], value: 'C:\\fake.json' });
		const { page, gateway, notifier } = setup();
		const input = file('{"code":"CH-FIRM-KOL"}');
		await page.importFile(input);
		expect(gateway.importTemplate).toHaveBeenCalledWith({ code: 'CH-FIRM-KOL' });
		expect(notifier.showSuccess).toHaveBeenCalledWith('Imported CH-FIRM-KOL');
		expect(input.value).toBe('');
		await page.importFile(file('not json'));
		expect(notifier.showError).toHaveBeenCalledWith('Not a template');
		await page.importFile({ files: null, value: '' });
		await page.importFile({ files: [], value: '' });
		const failing = setup({ fail: new Error('offline') });
		await failing.page.importFile(file('{}'));
		expect(failing.notifier.showError).toHaveBeenCalledWith('at_action_failed');
	});

	it('says in either language which day of an imported version is wrong, and which days work', async () => {
		// Version 1 of the file starts on 1 April 2026 and ends the day before.
		const fail = refused('date_before_start', {
			field: 'ruleData.to',
			why: 'before_start',
			sent: '2026-03-31',
			boundary: '2026-04-01',
			event: 'start',
			first: '2026-04-01',
			today: '2026-12-26', // law-values:allow an example day for specs
		});
		const { page, notifier } = setup({ fail });
		for (const [lang, days] of [
			['en', ['31 Mar 2026', '1 Apr 2026']],
			['bn', ['31 মার্চ 2026', '1 এপ্রিল 2026']],
		] as const) {
			const words = speak(lang);
			await page.importFile({ files: [{ text: async () => '{}' }], value: '' });
			const said = String(notifier.showError.mock.lastCall?.[0]);
			expect(said).toContain(words['date_field_ruleData_to']);
			for (const day of days) expect(said).toContain(day);
		}
		setDateLanguage('en');
	});

	it('shows a template with only a draft, and hides the buttons from those who can’t make templates', async () => {
		const { page } = setup({ permissions: [] });
		expect(page.canEdit()).toBe(false);
		expect(page.startOptions()).toEqual([]);
		expect(page.state(row({ latestVersion: null }) as never)).toEqual({ key: 'at_state_draft', version: 0 });
		expect(templateWords('template_role_missing:cash:llp', (k) => k)).toBe('at_problem_template_role_missing');
		expect(templateWords('Network down', (k) => k)).toBe('at_action_failed');
	});
});

it('has words for every refusal of a version waiting and of how law updates are installed', () => {
	const codes = [
		'template_not_waiting',
		'template_not_rule_set',
		'law_updates_changed',
		'template_not_found',
		'template_version_not_found',
	];
	for (const lang of ['en', 'bn'] as const) {
		const said = shippedWords(lang, /^at_problem_/);
		for (const code of codes)
			expect(templateWords(code, (key) => said[key] ?? '')).toBe(said[`at_problem_${code}`]);
		expect(codes.every((code) => (said[`at_problem_${code}`] ?? '').length > 10)).toBe(true);
	}
});

it('has words for every value of an entry that publishing refuses, which name the entry and say what to do', () => {
	for (const lang of ['en', 'bn'] as const) {
		const said = shippedWords(lang, /^at_problem_/);
		const say = (key: string, params?: { name: string }) =>
			(said[key] ?? '').replace('{{name}}', params?.name ?? '');
		const sentences = ['test', 'tds', 'due', 'field', 'value'].map((own) =>
			templateWords(`template_entry_${own}:contract`, say, (key) => (key === 'contract' ? 'Contractor' : key)),
		);
		expect(new Set(sentences).size).toBe(5);
		for (const sentence of sentences) expect(sentence).toMatch(/^“Contractor”.{40,}[.।]$/);
	}
});

describe('Update available (AT7)', () => {
	it('opens the newer version with what it changes and what is kept, and installs it', async () => {
		const { fixture, page, gateway, notifier } = setup();
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.rows()).toHaveLength(5));
		expect(page.update.data()).toBeUndefined();
		page.updating.set('CH-COMMON');
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.update.data()).toEqual(update));
		fixture.detectChanges();
		expect(gateway.update).toHaveBeenCalledWith('CH-COMMON');
		expect(page.keptWords(update.kept[0] as never)).toBe('Kept: Overheads instead of Indirect expenses');
		expect(page.keptWords(update.kept[1] as never)).toBe('Kept: Shop rent to Shop rent (Barasat) instead of Rent');
		expect(fixture.nativeElement.textContent).toContain('Legal fees');
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('#au_install')?.textContent?.trim()).toBe('Install from 1 Dec 2026');
		expect(el.querySelector('app-rule-impact')).toBeNull();
		await page.install(update as never);
		expect(gateway.install).toHaveBeenCalledWith('CH-COMMON', 2);
		expect(notifier.showSuccess).toHaveBeenCalledWith('CH-COMMON v2 installed');
		expect([page.updating(), page.installing()]).toEqual([null, false]);
		expect(page.updateProblem()).toBeNull();
	});

	it('offers a rule set’s newer version by its number, with the documents it would change', async () => {
		const impact = { setCode: 'RS-RCM', version: 2, documents: [], keptLocked: 0, listed: false };
		const { fixture, page, gateway } = setup();
		gateway.update.mockReturnValue(of({ ...update, code: 'RS-RCM', kind: 'taxRules', impact } as never));
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.rows()).toHaveLength(5));
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		const versions = [...el.querySelectorAll('tbody tr')].map((tr) =>
			(tr.querySelectorAll('td')[4]?.textContent ?? '').replace(/\s+/g, ' ').trim(),
		);
		// SA-03: a rule set's version is the day it was published; a chart's applies from its day.
		expect(versions[0]).toMatch(/^v2 · from 1 Apr 2026/);
		expect(versions[3]).toMatch(/^v2 · published on 1 Apr 2026/);
		page.updating.set('RS-RCM');
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.update.data()).toBeTruthy());
		fixture.detectChanges();
		expect(el.querySelector('#au_install')?.textContent?.trim()).toBe('Install v2');
		expect(el.querySelector('#au_impact_none')?.textContent?.trim()).toBe('au_impact_not_listed');
	});

	it('says why an update could not be read or installed', async () => {
		const refused = (message: string) => ({ error: { error: { issues: [{ code: message, message }] } } });
		const unread = setup({ updateFails: refused('template_no_update') });
		unread.fixture.detectChanges();
		unread.page.updating.set('CH-COMMON');
		unread.fixture.detectChanges();
		await vi.waitFor(() => expect(unread.page.updateProblem()).toBe('at_problem_template_no_update'));
		unread.fixture.detectChanges();
		const failing = setup({ fail: refused('template_update_changed') });
		await failing.page.install(update as never);
		expect(failing.notifier.showError).toHaveBeenCalledWith('at_problem_template_update_changed');
		expect(failing.page.installing()).toBe(false);
	});
});
