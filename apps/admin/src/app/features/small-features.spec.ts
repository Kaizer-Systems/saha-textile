import { Location } from '@angular/common';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { ModalDismissReasons, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { bellReads } from '@core/bell/bell-reads.testing';
import { MediaGateway } from '@core/media/media.gateway';
import { SettingStore } from '@core/state/setting.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ShippingService } from '@data-access/services/shipping.service';

import { Category } from './category/category';
import { EditCategory } from './category/edit-category/edit-category';
import { Tree } from './category/tree/tree';
import { Error403 } from './errors/error403/error403';
import { Error404 } from './errors/error404/error404';
import { Media } from './media/media';
import { Notification } from './notification/notification';
import { FormShipping } from './shipping/form-shipping/form-shipping';
import { ShippingCountryModal } from './shipping/modal/shipping-country-modal/shipping-country-modal';
import { ShippingRuleModal } from './shipping/modal/shipping-rule-modal/shipping-rule-modal';
import { Shipping } from './shipping/shipping';
import { ShippingCountry } from './shipping/shipping-country/shipping-country';
import { CreateTag } from './tag/create-tag/create-tag';
import { EditTag } from './tag/edit-tag/edit-tag';

const categories = signal<unknown>(undefined);
const notifications = signal<unknown>(undefined);
const shippings = signal<unknown>(undefined);
const countries = signal<unknown>(undefined);
/** The server's one list (Settings, Countries we don't offer). */
const LISTS = {
	version: 'v1',
	countries: [{ code: 'IN', name: 'India', callingCode: '91', phoneCode: '91' }],
	notOffered: [
		{ code: 'CW', name: 'Curaçao', callingCode: '599', phoneCode: '599' },
		{ code: 'SM', name: 'San Marino', callingCode: '378', phoneCode: '378' },
	],
};
const lists = signal<unknown>(LISTS);
vi.mock('@core/geo/geo.gateway', () => ({ injectCountryList: () => lists }));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (params: () => unknown) => {
		params();
		return { data: categories };
	},
}));
vi.mock('@data-access/queries/notification.queries', () => ({
	injectNotificationsQuery: () => ({ data: notifications }),
}));
vi.mock('@data-access/queries/shipping.queries', () => ({
	injectShippingsQuery: (params: () => unknown) => {
		params();
		return { data: shippings };
	},
}));
vi.mock('@data-access/queries/country.queries', () => ({ injectCountriesQuery: () => ({ data: countries }) }));

const bare = <T>(type: Type<T>, providers: unknown[] = [], template = '') => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: providers as never[] });
	TestBed.overrideComponent(type, { set: { imports: [], template } });
	return TestBed.createComponent(type);
};
const settings = { provide: SettingStore, useValue: { setting: signal(null) } };
const reasons: [unknown, string][] = [
	[ModalDismissReasons.ESC, 'Dismissed by pressing ESC'],
	[ModalDismissReasons.BACKDROP_CLICK, 'Dismissed by clicking on a backdrop'],
	['cross', 'Dismissed with: cross'],
];
const settle = async () => {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
};

afterEach(() => {
	categories.set(undefined);
	notifications.set(undefined);
	shippings.set(undefined);
	countries.set(undefined);
});

describe('simple screens', () => {
	it('creates the wrappers', async () => {
		expect(bare(EditCategory).componentInstance).toBeInstanceOf(EditCategory);
		expect(bare(CreateTag).componentInstance).toBeInstanceOf(CreateTag);
		expect(bare(EditTag).componentInstance).toBeInstanceOf(EditTag);
		const category = bare(Category).componentInstance;
		categories.set({ data: [] });
		TestBed.tick();
		expect(await firstValueFrom(category.category$)).toEqual({ data: [] });
	});

	it.each<[string, Type<Error403>]>([
		['Error403', Error403],
		['Error404', Error404 as unknown as Type<Error403>],
	])('%s goes back', (_name, type) => {
		const location = { back: vi.fn() };
		bare(type, [{ provide: Location, useValue: location }]).componentInstance.back();
		expect(location.back).toHaveBeenCalledOnce();
	});

	it('lists the notifications', () => {
		const page = bare(Notification, [bellReads([{ line: 'note-2', count: 1 }]).provider]).componentInstance;
		expect(page.notifications()).toEqual([]);
		notifications.set({ data: [{ id: 1 }] });
		expect(page.notifications()).toEqual([{ id: 1 }]);
		// One read in the bell, or read before, is not unread here.
		const unread = [{ id: '1' }, { id: '2' }, { id: '3', read_at: '2026-12-01' }].map((note) =>
			page.isUnread(note as never),
		);
		expect(unread).toEqual([true, false, false]);
	});

	it('lists the shipping countries, with a no-op delete', async () => {
		const page = bare(Shipping).componentInstance;
		shippings.set({ data: [] });
		TestBed.tick();
		expect(await firstValueFrom(page.shipping$)).toEqual({ data: [] });
		expect(page.delete('delete', {} as never)).toBeUndefined();
	});
});

describe('Tree', () => {
	const rows = [
		{ id: 1, name: 'Sarees', subcategories: [{ id: 2, name: 'Silk', subcategories: [] }] },
		{ id: 3, name: 'Dress' },
	];
	const render = () => {
		const fixture = bare(Tree);
		fixture.componentRef.setInput('data', rows);
		fixture.componentRef.setInput('recursionKey', 'subcategories');
		fixture.componentInstance.ngOnChanges();
		return fixture.componentInstance;
	};

	it('shows everything, then filters by name or child', () => {
		const tree = render();
		expect(tree.dataToShow).toHaveLength(2);
		tree.treeSearch.setValue('silk');
		expect(tree.dataToShow.map((row) => row.id)).toEqual([1]);
		tree.treeSearch.setValue('dress');
		expect(tree.dataToShow.map((row) => row.id)).toEqual([3]);
		tree.treeSearch.setValue('');
		expect(tree.dataToShow).toHaveLength(2);
	});
});

describe('ShippingCountry', () => {
	const render = (params: Record<string, unknown>, answer: unknown = of({ data: [{ id: 4 }] })) => {
		const fixture = bare(ShippingCountry, [
			{ provide: ActivatedRoute, useValue: { params: new BehaviorSubject(params) } },
			{ provide: ShippingService, useValue: { getShippings: () => answer } },
		]);
		fixture.detectChanges();
		return { fixture, page: fixture.componentInstance };
	};

	it('finds the country from the address', () => {
		const { page } = render({ id: 4 });
		expect(page.shipping()).toEqual({ id: 4 });
		expect(page.id).toBe(4);
		expect(page.delete('delete', {} as never)).toBeUndefined();
	});

	it('does nothing without an id, and copes with a miss', () => {
		expect(render({}).page.shipping()).toBeUndefined();
		const miss = render({ id: 9 });
		expect(miss.page.id).toBeUndefined();
		expect(() => miss.fixture.destroy()).not.toThrow();
	});
});

describe('FormShipping', () => {
	const render = (data?: unknown) => {
		const dismissAll = vi.fn();
		const fixture = bare(FormShipping, [
			settings,
			{ provide: NgbModal, useValue: { dismissAll } },
			{ provide: ActivatedRoute, useValue: { snapshot: { params: { id: 4 } } } },
		]);
		if (data) fixture.componentRef.setInput('data', data);
		const form = fixture.componentInstance;
		form.ngOnChanges();
		return { form, dismissAll };
	};
	const filled = { name: 'n', rule_type: 'r', min: 1, max: 2, amount: 3 };

	it('starts from the address, and fills from a rule', () => {
		expect(render().form.form.value.shipping_id).toBe(4);
		expect(render({ ...filled, shipping_id: 9 }).form.form.value).toMatchObject({ name: 'n', shipping_id: 9 });
	});

	it('drops the amount for free shipping and brings it back', () => {
		const { form } = render();
		form.form.patchValue(filled);
		form.form.controls['shipping_type']?.setValue('free');
		expect(form.form.get('amount')).toBeNull();
		form.selectShippingType();
		form.form.controls['shipping_type']?.setValue('fixed');
		expect(form.form.get('amount')?.value).toBe('');
		const saved = render(filled).form;
		saved.form.controls['shipping_type']?.setValue('free');
		saved.form.controls['shipping_type']?.setValue('fixed');
		expect(saved.form.get('amount')?.value).toBe(3);
		saved.selectShippingType();
		expect(saved.form.get('amount')?.value).toBe('');
	});

	it('closes on a valid form only, with a no-op delete', () => {
		const { form, dismissAll } = render();
		form.submit();
		expect(dismissAll).not.toHaveBeenCalled();
		form.form.patchValue(filled);
		form.submit();
		expect(dismissAll).toHaveBeenCalledOnce();
		expect(form.delete('delete', {} as never)).toBeUndefined();
	});
});

describe.each([
	{ name: 'ShippingCountryModal', type: ShippingCountryModal as Type<unknown>, opener: 'openModal' },
	{ name: 'ShippingRuleModal', type: ShippingRuleModal as Type<unknown>, opener: 'openModal' },
])('$name', ({ type }) => {
	const render = (result: Promise<unknown> = Promise.resolve('closed')) => {
		const open = vi.fn(() => ({ result }));
		const dismissAll = vi.fn();
		const fixture = bare(type, [{ provide: NgbModal, useValue: { open, dismissAll } }]);
		return { fixture, modal: fixture.componentInstance as ShippingCountryModal, open, dismissAll };
	};

	it('opens', async () => {
		const { modal, open } = render();
		await modal.openModal();
		await settle();
		expect(open).toHaveBeenCalledOnce();
	});

	it.each(reasons)('records how it was dismissed (%s)', async (reason, text) => {
		const { modal } = render(Promise.reject(reason));
		await modal.openModal();
		await settle();
		expect(modal.closeResult).toBe(text);
	});

	it('closes an open dialog when destroyed, and leaves others alone', async () => {
		const closed = render();
		closed.fixture.destroy();
		expect(closed.dismissAll).not.toHaveBeenCalled();
		const opened = render();
		await opened.modal.openModal();
		opened.fixture.destroy();
		expect(opened.dismissAll).toHaveBeenCalledOnce();
	});
});

describe('ShippingCountryModal form', () => {
	const render = () => {
		const dismissAll = vi.fn();
		const open = vi.fn(() => ({ result: Promise.resolve() }));
		const modal = bare(ShippingCountryModal, [
			{ provide: NgbModal, useValue: { open, dismissAll } },
		]).componentInstance;
		return { modal, dismissAll };
	};

	it('lists the countries', async () => {
		const { modal } = render();
		TestBed.tick();
		expect(await firstValueFrom(modal.countries$)).toEqual([]);
		countries.set([
			{ id: 1, name: 'India', iso_3166_2: 'IN' },
			{ id: 2, name: 'San Marino', iso_3166_2: 'SM' },
		]);
		TestBed.tick();
		expect(await firstValueFrom(modal.countries$)).toEqual([{ label: 'India', value: 1 }]);
		// A saved rule for a country listed later still shows it (Settings, Countries we don't offer).
		await modal.openModal({ country_id: 2, status: 1, country: { iso_3166_2: 'SM' } } as never);
		TestBed.tick();
		expect(await firstValueFrom(modal.countries$)).toMatchObject([{ value: 1 }, { value: 2 }]);
	});

	it('fills from a saved country', async () => {
		const { modal } = render();
		await modal.openModal({ country_id: 4, status: 0 } as never);
		expect(modal.form.value).toEqual({ country_id: 4, status: 0 });
	});

	it('closes on a valid form only', () => {
		const { modal, dismissAll } = render();
		modal.submit();
		expect(dismissAll).not.toHaveBeenCalled();
		(modal.form as FormGroup).patchValue({ country_id: 4 });
		modal.submit();
		expect(dismissAll).toHaveBeenCalledOnce();
	});
});

describe('Media page', () => {
	const render = () => {
		const gateway = { remove: vi.fn(() => of<unknown>(undefined)) };
		const client = { invalidateQueries: vi.fn(async () => undefined) };
		const notification = { showError: vi.fn() };
		const page = bare(Media, [
			{ provide: MediaGateway, useValue: gateway },
			{ provide: QueryClient, useValue: client },
			{ provide: NotificationService, useValue: notification },
			// The words come from the language files (24 Dec 2026), so the page asks for them by key.
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
		]).componentInstance;
		return { page, gateway, client, notification };
	};

	it('keeps the selection and clears it on delete all', () => {
		const { page } = render();
		page.selectImage([{ id: 1 }] as never);
		page.onActionClicked('other');
		expect(page.images).toHaveLength(1);
		page.onActionClicked('deleteAll');
		expect(page.images).toEqual([]);
		// A box that hands back one image on its own is a selection of one.
		page.selectImage({ id: 2 } as never);
		expect(page.images).toEqual([{ id: 2 }]);
	});

	it('deletes one image and refreshes', async () => {
		const { page, gateway, client } = render();
		page.images = [{ id: 1 }, { id: 2 }] as never;
		await page.deleteImage(1);
		expect(gateway.remove).toHaveBeenCalledWith('1');
		expect(page.images).toEqual([{ id: 2 }]);
		expect(client.invalidateQueries).toHaveBeenCalledOnce();
	});

	it('shows a refusal, or the generic message in the reader’s language, and keeps the image chosen', async () => {
		const { page, gateway, client, notification } = render();
		page.images = [{ id: 1 }] as never;
		const issue = { path: ['request'], code: 'x', message: 'In use' };
		gateway.remove.mockReturnValueOnce(
			throwError(() => ({ error: { error: { code: 'validation_failed', message: 'x', issues: [issue] } } })),
		);
		await page.deleteImage(1);
		expect(notification.showError).toHaveBeenCalledWith('In use');
		gateway.remove.mockReturnValueOnce(throwError(() => new Error('down')));
		await page.deleteImage(1);
		expect(notification.showError).toHaveBeenLastCalledWith('media_delete_failed');
		expect(page.images).toEqual([{ id: 1 }]);
		expect(client.invalidateQueries).not.toHaveBeenCalled();
	});
});
