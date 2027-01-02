import { HttpErrorResponse } from '@angular/common/http';
import { ApplicationRef, getDebugNode, signal, type EmbeddedViewRef, type TemplateRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2 } from 'ng-select2-component';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CountriesNotOfferedGateway } from '@core/countries-not-offered/countries-not-offered.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CountriesNotOffered } from './countries-not-offered';
import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

/** Settings › Countries we don't offer, as the approved pictures draw it (owner, 24 Dec 2026). */

const state = vi.hoisted(() => ({
	data: undefined as unknown as () => unknown,
	pending: false,
	cache: [] as unknown[][],
	invalidated: [] as unknown[],
}));

interface MutateHandlers {
	onSuccess: () => void;
	onError: (error: unknown) => void;
	onSettled: () => void;
}
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<object>()),
	injectQueryClient: () => ({
		setQueryData: (...entry: unknown[]) => void state.cache.push(entry),
		invalidateQueries: async (filter: unknown) => void state.invalidated.push(filter),
	}),
	injectMutation: (
		build: () => { mutationFn: (vars: unknown) => Promise<unknown>; onSuccess: (value: unknown) => void },
	) => {
		const options = build();
		return {
			mutate: (vars: unknown, handlers: MutateHandlers) =>
				void options
					.mutationFn(vars)
					.then(
						(value) => {
							options.onSuccess(value);
							handlers.onSuccess();
						},
						(error: unknown) => handlers.onError(error),
					)
					.then(() => handlers.onSettled()),
		};
	},
}));
vi.mock('@data-access/queries/countries-not-offered.queries', () => ({
	COUNTRIES_NOT_OFFERED_QUERY_KEY: ['admin-countries-not-offered'],
	injectCountriesNotOfferedQuery: () => ({ data: state.data, isPending: () => state.pending }),
}));

const listed = (code: string, name: string, callingCode: string) => ({
	code,
	name,
	callingCode,
	phoneCode: callingCode,
});
const LISTS = {
	version: 'v1',
	countries: [listed('IN', 'India', '91'), listed('MC', 'Monaco', '377')],
	notOffered: [listed('CW', 'Curaçao', '599'), listed('SM', 'San Marino', '378')],
};
vi.mock('@core/geo/geo.gateway', () => ({
	COUNTRY_LIST_KEY: ['geo', 'countries'],
	injectCountryList: () => () => LISTS,
}));

const use = (addresses = 0, accounts = 0, orders = 0) => ({ addresses, accounts, orders });
const row = (code: string, name: string, callingCode: string, over: Record<string, unknown> = {}) => ({
	code,
	name,
	callingCode,
	note: 'Not on MSG91’s SMS list',
	inUse: use(),
	...over,
});
const PAGE = {
	rows: [row('CW', 'Curaçao', '599'), row('SM', 'San Marino', '378', { note: '' })],
	inUse: use(),
};

const refusal = (status: number, code?: string) =>
	new HttpErrorResponse({ status, error: code ? { error: { issues: [{ path: [], code }] } } : {} });
const settle = async () => {
	for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

function render(page: unknown = PAGE, lang = 'en', permissions = ['setting.index', 'setting.edit']) {
	state.data = signal(page ?? undefined);
	state.cache = [];
	state.invalidated = [];
	const gateway = {
		add: vi.fn(() => of(PAGE)),
		change: vi.fn(() => of(PAGE)),
		remove: vi.fn(() => of(PAGE)),
	};
	const notifier = { showSuccess: vi.fn() };
	let popup: EmbeddedViewRef<unknown> | null = null;
	const holder = document.createElement('div');
	const options: unknown[] = [];
	const open = vi.fn((content: TemplateRef<unknown>, how: unknown) => {
		options.push(how);
		const view = content.createEmbeddedView({});
		popup = view;
		TestBed.inject(ApplicationRef).attachView(view);
		view.detectChanges();
		holder.replaceChildren(...(view.rootNodes as Node[]));
		let end: { close: () => void; dismiss: () => void } = { close: () => undefined, dismiss: () => undefined };
		const result = new Promise<void>((resolve, reject) => {
			end = { close: resolve, dismiss: () => reject(new Error('dismissed')) };
		});
		return { result, close: () => end.close(), dismiss: () => end.dismiss() };
	});
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CountriesNotOffered,
			TranslocoTestingModule.forRoot({
				langs: { en, bn } as never,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			{ provide: CountriesNotOfferedGateway, useValue: gateway },
			{ provide: NgbModal, useValue: { open } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
		],
	});
	const fixture = TestBed.createComponent(CountriesNotOffered);
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
	return {
		page: fixture.componentInstance,
		gateway,
		notifier,
		open,
		options,
		root,
		text,
		/** The popup as drawn now. */
		drawn: () => {
			popup?.detectChanges();
			return holder;
		},
	};
}

afterEach(() => {
	state.pending = false;
	vi.restoreAllMocks();
});

describe('Settings › Countries we don’t offer: the page', () => {
	it('lists the countries by name with their codes and notes, and says none is in use', () => {
		const { root, text } = render();
		expect(text(root.querySelector('#add_country_btn'))).toBe('Add a country');
		expect(text(root.querySelector('#countries_in_use'))).toBe(
			'2 countries · none of them is in a saved address, account or order today.',
		);
		const cells = [...root.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map(text));
		expect(cells).toEqual([
			['Curaçao CW · +599', 'CW', '+599', 'Not on MSG91’s SMS list', ''],
			['San Marino SM · +378', 'SM', '+378', '', ''],
		]);
		expect(
			[...root.querySelectorAll('#country_edit_SM, #country_remove_SM')].map((a) => a.getAttribute('title')),
		).toEqual(['Edit', 'Remove']);
		expect(root.querySelector('.table-loader')).toBeNull();
	});

	it('says how much saved data uses them, one country or many, in both languages', () => {
		const many = { rows: [...PAGE.rows], inUse: use(2, 1, 3) };
		expect(render(many).text(render(many).root.querySelector('#countries_in_use'))).toBe(
			'2 countries · used today in 2 saved addresses, 1 account and 3 orders.',
		);
		const one = render({ rows: [PAGE.rows[0]], inUse: use(0, 0, 1) });
		expect(one.text(one.root.querySelector('#countries_in_use'))).toBe('1 country · used today in 1 order.');
		const unused = render({ rows: [PAGE.rows[0]], inUse: use() });
		expect(unused.text(unused.root.querySelector('#countries_in_use'))).toBe(
			'1 country · it is in no saved address, account or order today.',
		);
		const bengali = render(many, 'bn');
		const line = bengali.text(bengali.root.querySelector('#countries_in_use'));
		expect(line).toContain('2টি দেশ · আজ ব্যবহারে আছে:');
		expect(line).toContain('3টি অর্ডার');
		expect(bengali.page.name('SM')).toBe(new Intl.DisplayNames(['bn'], { type: 'region' }).of('SM'));
	});

	it('shows an empty list and a loading one', () => {
		const empty = render({ rows: [], inUse: use() });
		expect(empty.root.querySelector('#countries_in_use')).toBeNull();
		expect(empty.text(empty.root.querySelector('.no-data-added'))).toBe('No Records Found');
		state.pending = true;
		const loading = render(null);
		expect(loading.root.querySelector('.table-loader')).not.toBeNull();
		expect(loading.page.rows()).toEqual([]);
	});

	it('offers no change to staff who may only read Settings', () => {
		const { root } = render(PAGE, 'en', ['setting.index']);
		expect(root.querySelector('#add_country_btn')).toBeNull();
		expect(root.querySelector('#actions')).toBeNull();
		expect(root.querySelectorAll('thead th')).toHaveLength(4);
	});
});

describe('Settings › Countries we don’t offer: Add, Edit and Remove', () => {
	it('adds a country: its codes fill themselves, the ones already here can’t be picked', async () => {
		const { page, gateway, notifier, options, root, text, drawn } = render();
		root.querySelector<HTMLElement>('#add_country_btn')?.click();
		expect(options[0]).toEqual({
			ariaLabelledBy: 'country-dialog-title',
			centered: true,
			windowClass: 'theme-modal text-center',
		});
		expect(text(drawn().querySelector('#country-dialog-title'))).toBe('Add a country we don’t offer');
		expect(page.options()).toMatchObject([
			{ value: 'CW', label: 'Curaçao', disabled: true, data: { taken: true } },
			{ value: 'IN', label: 'India', disabled: false, data: { taken: false } },
			{ value: 'MC', label: 'Monaco', disabled: false, data: { taken: false } },
			{ value: 'SM', label: 'San Marino', disabled: true, data: { taken: true } },
		]);
		const value = (id: string) => drawn().querySelector<HTMLInputElement>(id)?.value;
		const button = () =>
			drawn().querySelector<HTMLButtonElement>(
				'#country_dialog_confirm_btn button, button#country_dialog_confirm_btn',
			);
		expect([value('#country_iso'), value('#country_calling')]).toEqual(['—', '—']);
		expect(button()?.disabled).toBe(true);
		page.confirm();
		expect(gateway.add).not.toHaveBeenCalled();

		page.code.set('MC');
		expect([value('#country_iso'), value('#country_calling')]).toEqual(['MC', '+377']);
		const note = drawn().querySelector('#country_note') as HTMLInputElement;
		note.value = ' No SMS there ';
		note.dispatchEvent(new Event('input'));
		expect(button()?.disabled).toBe(false);
		page.confirm();
		page.confirm();
		await settle();
		expect(gateway.add).toHaveBeenCalledOnce();
		expect(gateway.add).toHaveBeenCalledWith({ code: 'MC', note: 'No SMS there' });
		expect(state.cache).toEqual([[['admin-countries-not-offered'], PAGE]]);
		expect(state.invalidated).toEqual([{ queryKey: ['geo', 'countries'] }]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('Saved');
		expect(page.dialog()).toBeNull();
		expect(page.saving()).toBe(false);
	});

	it('takes the country from the dropdown, and an empty or unknown one leaves the two boxes empty', () => {
		const { page, root, drawn } = render();
		root.querySelector<HTMLElement>('#add_country_btn')?.click();
		const dropdown = drawn().querySelector('select2') as HTMLElement;
		const pick = (value: unknown) =>
			getDebugNode(dropdown)
				?.injector.get(Select2)
				.update.emit({ value } as never);
		pick('MC');
		expect(page.picked()).toMatchObject({ code: 'MC', callingCode: '377' });
		pick(undefined);
		expect(page.code()).toBe('');
		pick('ZZ');
		expect(page.picked()).toBeNull();
	});

	it('edits a row: its own country stays pickable, and it says what uses it today', async () => {
		const inUse = use(1, 0, 2);
		const { page, gateway, root, text, drawn } = render({
			rows: [PAGE.rows[0], row('SM', 'San Marino', '378', { inUse })],
			inUse,
		});
		root.querySelector<HTMLElement>('#country_edit_SM')?.click();
		expect(text(drawn().querySelector('#country-dialog-title'))).toBe('Edit · San Marino');
		expect(text(drawn().querySelector('.help-text'))).toBe(
			'ISO code and calling code come from the country list and follow it. In use today: 1 saved address and 2 orders.',
		);
		expect(
			page
				.options()
				.filter((option) => option.disabled)
				.map((option) => option.value),
		).toEqual(['CW']);
		page.note.set('Asked MSG91');
		page.confirm();
		await settle();
		expect(gateway.change).toHaveBeenCalledWith('SM', { code: 'SM', note: 'Asked MSG91' });

		root.querySelector<HTMLElement>('#country_edit_CW')?.click();
		expect(text(drawn().querySelector('.help-text'))).toContain('no saved address, account or order.');
	});

	it('asks before it removes a country, and No changes nothing', async () => {
		const { page, gateway, root, text, drawn } = render();
		root.querySelector<HTMLElement>('#country_remove_SM')?.click();
		expect(text(drawn().querySelector('#country-dialog-title'))).toBe('Remove San Marino from this list?');
		expect(text(drawn().querySelector('.modal-body p'))).toBe(
			'San Marino (SM, +378) will be offered again in every country list and phone-code list, in the shop and the admin. Check first that MSG91 now sends SMS there.',
		);
		page.cancel();
		await settle();
		expect(page.dialog()).toBeNull();
		expect(gateway.remove).not.toHaveBeenCalled();
		page.cancel();

		root.querySelector<HTMLElement>('#country_remove_SM')?.click();
		page.confirm();
		await settle();
		expect(gateway.remove).toHaveBeenCalledWith('SM');
	});

	it('says why the server refused, and keeps the popup open', async () => {
		const { page, gateway, root, text, drawn } = render();
		root.querySelector<HTMLElement>('#add_country_btn')?.click();
		page.code.set('IN');
		const cases: [unknown, string][] = [
			[
				refusal(409, 'country_is_the_shops_own'),
				'India can’t be on this list: the shop’s locations, GST registrations and address are there.',
			],
			[refusal(409, 'country_already_listed'), 'India is on the list already.'],
			[refusal(400, 'unknown_country'), 'This country isn’t in the shop’s country list.'],
			[
				refusal(404, 'country_not_listed'),
				'Somebody took this country off the list. Close this and open the page again.',
			],
			[refusal(500, 'other'), 'The change was not saved. Please try again.'],
			[refusal(0), 'The change was not saved. Please try again.'],
		];
		for (const [error, words] of cases) {
			gateway.add.mockReturnValueOnce(throwError(() => error) as never);
			page.confirm();
			await settle();
			expect(text(drawn().querySelector('.invalid-feedback'))).toBe(words);
		}
		expect(page.dialog()).not.toBeNull();
		expect(page.saving()).toBe(false);
	});

	it('does nothing before the page is drawn', () => {
		const { page, open } = render();
		Object.defineProperty(page, 'dialogTpl', { value: () => undefined });
		page.openAdd();
		page.confirm();
		expect(open).not.toHaveBeenCalled();
	});
});
