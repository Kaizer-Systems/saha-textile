import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { DateRulesSettingsPage, lawSentence } from './date-rules-settings';
import en from '../../../../../public/assets/i18n/en.json';

import type { DateLawRow, DateRulesView, DateRulesWrite } from '@saha-textile/contracts';

/** Settings › Date rules (Part 9, Q11 and Q12): the company's own numbers, and the locked rows under them. */

const row = (key: DateLawRow['key'], over: Partial<DateLawRow> = {}): DateLawRow => ({
	key,
	inForceOn: null,
	source: null,
	values: {},
	...over,
});
const saved: DateRulesView = {
	settings: {
		lateAfterDays: { delivery: 2, money: 7, stock: 7, supplierBills: 30, journals: 7 },
		horizonMonths: 12,
		claimBackDays: 90,
		staffBackDays: 7,
		attendanceStaffBackDays: 7,
		attendanceManagerBackDays: 30,
		youngestAge: null,
		revision: 3,
		updatedAt: null,
		updatedBy: null,
	},
	countRollDays: null,
	law: { youngestAge: 14, adultAge: 18, countRollDays: 30, countWindow: { from: '2027-03-01', to: '2027-04-15' } },
	yearEnd: '2027-03-31',
	rows: [
		row('books_start', { values: { day: '2025-04-01', eve: '2025-03-31' } }),
		row('gst_filed'),
		row('working_age', { inForceOn: '2026-05-08', source: 'Factories Act 1948 s.67', values: { age: 14 } }),
	],
	updatedByName: null,
};
const noLaw: DateRulesView = {
	...saved,
	law: { youngestAge: null, adultAge: null, countRollDays: null, countWindow: null },
	rows: [],
};

async function open(over: { view?: DateRulesView; fails?: unknown; read?: unknown; permissions?: string[] } = {}) {
	const { view = saved, permissions = ['setting.index', 'setting.edit'] } = over;
	const sent: DateRulesWrite[] = [];
	const said = vi.fn();
	const saveSettings = vi.fn((body: DateRulesWrite) => {
		sent.push(body);
		if (over.fails) return throwError(() => over.fails);
		return of({
			...view,
			settings: { ...view.settings, ...body, updatedAt: '2026-05-08T04:55:00.000Z', updatedBy: 'adm_1' },
			updatedByName: 'Ananya Das',
		} as DateRulesView);
	});
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			DateRulesSettingsPage,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: DateRulesGateway,
				useValue: { settings: () => (over.read ? throwError(() => over.read) : of(view)), saveSettings },
			},
			{ provide: AuthStore, useValue: { permissions: () => permissions } },
			{ provide: NotificationService, useValue: { showSuccess: said } },
		],
	});
	const fixture = TestBed.createComponent(DateRulesSettingsPage);
	const host = fixture.nativeElement as HTMLElement;
	const settle = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	fixture.detectChanges();
	await vi.waitFor(() => {
		fixture.detectChanges();
		expect(host.querySelector('.help-text, .alert')).not.toBeNull();
	});
	await settle();
	const box = (key: string) => host.querySelector<HTMLInputElement>(`#date_set_${key}`)!;
	const type = async (key: string, text: string) => {
		box(key).value = text;
		box(key).dispatchEvent(new Event('input'));
		await settle();
	};
	const press = async () => {
		await fixture.componentInstance.save();
		// The query hands what was saved to the page a moment after the save itself has ended (TanStack's own timer).
		await new Promise((done) => setTimeout(done));
		await settle();
	};
	const text = () => host.textContent.replace(/\s+/g, ' ');
	const button = () => host.querySelector<HTMLButtonElement>('#date_rules_save');
	return { page: fixture.componentInstance, host, sent, said, saveSettings, box, type, press, text, button };
}

describe('Settings › Date rules', () => {
	it('shows the numbers as drawn, with the law’s own where the company set none', async () => {
		const { page, box, text, button } = await open();
		expect(page.boxes().map(({ key }) => [key, box(key).value])).toEqual([
			['delivery', '2'],
			['money', '7'],
			['stock', '7'],
			['supplierBills', '30'],
			['journals', '7'],
			['horizonMonths', '12'],
			['claimBackDays', '90'],
			['staffBackDays', '7'],
			['attendanceStaffBackDays', '7'],
			['attendanceManagerBackDays', '30'],
			['youngestAge', '14'],
			['countRollDays', '30'],
		]);
		expect(text()).toContain('A full stock count may be worked back or forward to 31 March by');
		expect(text()).toContain('count window 1 March – 15 April');
		expect(text()).toContain('Not below the law’s floor (14 today); set 18 to employ adults only.');
		expect(text()).not.toContain('Last changed');
		expect(button()?.disabled).toBe(false);
	});

	it('locks the rows of the law and of the books, each with where it comes from', async () => {
		const { host } = await open();
		const rows = [...host.querySelectorAll('#date_law_rows li')];
		expect(rows.map((item) => item.textContent.replace(/\s+/g, ' ').trim())).toEqual([
			'Nothing before the books start, 1 Apr 2025, but the opening balances on 31 Mar 2025. · Settings › Company',
			'A GST-filed return never reopens, not even for the super admin. Only a filing marked by mistake can be taken back. · your rule',
			'The law’s youngest working age: 14 years. · labour rule data, in force on 8 May 2026',
		]);
		expect(rows[2]?.querySelector('small')?.title).toBe('Factories Act 1948 s.67');
	});

	it('sends the numbers with the version it read, and nothing of the law’s own', async () => {
		const { type, press, sent, said, text, box } = await open();
		await type('horizonMonths', '18');
		await type('delivery', '3');
		await press();
		expect(sent).toEqual([
			{
				lateAfterDays: { delivery: 3, money: 7, stock: 7, supplierBills: 30, journals: 7 },
				horizonMonths: 18,
				claimBackDays: 90,
				staffBackDays: 7,
				attendanceStaffBackDays: 7,
				attendanceManagerBackDays: 30,
				youngestAge: null,
				countRollDays: null,
				revision: 3,
			},
		]);
		expect(said).toHaveBeenCalledWith('Settings saved.');
		expect(box('horizonMonths').value).toBe('18');
		expect(text()).toMatch(/Last changed 8 May 2026.* by Ananya Das\./);
	});

	it('keeps the company’s own age and count distance, and an emptied one goes back to the law’s', async () => {
		const own = { ...saved, settings: { ...saved.settings, youngestAge: 18 }, countRollDays: 45 };
		const { type, press, sent, box } = await open({ view: own });
		expect([box('youngestAge').value, box('countRollDays').value]).toEqual(['18', '45']);
		await type('countRollDays', '');
		await press();
		expect(sent[0]).toMatchObject({ youngestAge: 18, countRollDays: null });
	});

	it('says what is wrong in a box and saves nothing then', async () => {
		const { type, press, text, button, saveSettings, page } = await open();
		await type('youngestAge', '13');
		await type('claimBackDays', '');
		await type('countRollDays', '121');
		expect(page.invalid()).toEqual(['claimBackDays', 'youngestAge', 'countRollDays']);
		expect(text()).toContain('Type a whole number from 14 to 99.');
		expect(button()?.disabled).toBe(true);
		await press();
		expect(saveSettings).not.toHaveBeenCalled();
	});

	it('works with no law data in force: the two boxes stand empty and say nothing of the law', async () => {
		const { box, text, page, type, press, sent } = await open({ view: noLaw });
		expect([box('youngestAge').value, box('countRollDays').value, page.invalid()]).toEqual(['', '', []]);
		expect(text()).not.toContain('Not below the law’s floor');
		expect(text()).not.toContain('count window');
		await type('youngestAge', '16');
		await press();
		expect(sent[0]).toMatchObject({ youngestAge: 16, countRollDays: null });
	});

	it('says why a save was refused, and keeps what was typed', async () => {
		const refusal = (code: string, params = {}) => ({
			error: {
				statusCode: 400,
				message: 'refused',
				issues: [{ code, path: ['youngestAge'], message: 'x', params }],
			},
		});
		const stale = await open({ fails: refusal('stale_revision') });
		await stale.type('money', '9');
		await stale.press();
		expect(stale.text()).toContain('Someone else changed the date rules first.');
		expect(stale.box('money').value).toBe('9');
		const young = await open({ fails: refusal('age_below_law', { age: 15 }) });
		await young.press();
		expect(young.text()).toContain('can’t be below the law’s, which is 15 years today.');
		const down = await open({ fails: new Error('offline') });
		await down.press();
		expect(down.text()).toContain("That didn't work. Please try again.");
	});

	it('is only read without the right to change settings', async () => {
		const { box, button } = await open({ permissions: ['setting.index'] });
		expect(box('money').disabled).toBe(true);
		expect(button()).toBeNull();
	});

	it('says so when the settings can’t be read, and has nothing to save then', async () => {
		const { page, text, host, saveSettings } = await open({ read: new Error('offline') });
		expect(text()).toContain("That didn't work. Please try again.");
		expect(host.querySelector('#date_set_money')).toBeNull();
		page.type('money', '9');
		await page.save();
		expect(saveSettings).not.toHaveBeenCalled();
		expect([page.invalid(), page.rows()]).toEqual([[], []]);
	});

	it('says a locked row in general words when a value it names is missing', () => {
		expect(lawSentence(row('records_kept', { values: { months: 72 } })).key).toBe('date_law_records_kept_plain');
		expect(lawSentence(row('records_kept', { values: { months: 72, from: '2019-04-01' } }))).toEqual({
			key: 'date_law_records_kept',
			params: { months: '72', from: '1 Apr 2019' },
		});
		const words = en as Record<string, string>;
		for (const key of ['books_start', 'einvoice_window', 'working_age', 'records_kept'] as const)
			expect([words[lawSentence(row(key)).key], words[`date_law_${key}`]]).not.toContain(undefined);
	});
});
