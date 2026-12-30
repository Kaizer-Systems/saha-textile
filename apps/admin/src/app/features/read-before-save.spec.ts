import type { Type } from '@angular/core';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { HttpAdminCustomersGateway } from '@core/admin-customers/http-admin-customers.gateway';
import { HttpMediaProfilesGateway } from '@core/media-profiles/http-media-profiles.gateway';
import { MediaUploads } from '@core/media-library/media-uploads';
import { MediaProfilesGateway } from '@core/media-profiles/media-profiles.gateway';
import { type OpenWith, ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

import { FormCustomer } from './customer/form-customer/form-customer';
import { PriceMethodBuilder } from './product/bundles/price-method-builder';
import { ImageProfileForm } from './setting/image-profiles/image-profile-form/image-profile-form';
import { FormStoreLocation } from './setting/stores/form-store-location/form-store-location';
import { ProductTagForm } from './tag/product-tag-form/product-tag-form';

/**
 * A form opened for a saved record saves nothing until that record is read. Each one is opened with its real page, as a
 * person has it: the reading fails, a name is typed and Save is pressed. An empty form that saved would write over the
 * record, or add a second one.
 */

interface Opened {
	form: string;
	type: Type<unknown>;
	/** The address the record is read at. */
	read: string;
	answer: unknown;
	/** The list it is read from answers with no such record in it, where the others answer 404. */
	inList?: boolean;
	/** What else the form reads. */
	also?: Record<string, unknown>;
	/** What a person types: a box and its text. */
	typed: Record<string, string>;
	/** What a person picks. */
	pick?: (page: never) => void;
	save: string;
	/** Where it is saved, when that isn't the address it is read at. */
	saved?: string;
	with?: OpenWith;
}

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const FORMS: Opened[] = [
	{
		form: 'a store',
		type: FormStoreLocation,
		read: 'store-locations/one',
		answer: {
			store: {
				id: 'one',
				name: { en: 'Saha Textile, Barasat' },
				address: { en: 'KB Basu Road' },
				landmark: {},
				pinCode: '700124',
				mapUrl: '',
				phone: '',
				hours: DAYS.map((day) => ({ day, open: false, opens: null, closes: null })),
				photoAssetIds: [],
				imageVersions: {},
				active: true,
			},
			photos: [],
			gaps: [],
		},
		typed: { '#name': 'Barasat', '#address': 'KB Basu Road' },
		save: '#save_store_btn',
	},
	{
		form: 'an image profile',
		type: ImageProfileForm,
		read: 'media/profiles/one',
		answer: {
			profile: {
				key: 'one',
				name: 'Lookbook',
				builtIn: false,
				shape: { width: 3, height: 4 },
				roles: ['one'],
				widths: { one: [480] },
				quality: null,
				fills: ['crop'],
				minSize: null,
				maxBytes: 25 * 1024 * 1024,
				accepts: ['image/jpeg'],
				mainPhotoOnly: false,
				enabled: true,
				version: 1,
			},
			photos: 3,
		},
		typed: { '#profile_name': 'Lookbook tall' },
		save: '#profile_save',
		with: {
			param: 'key',
			providers: [
				{ provide: MediaProfilesGateway, useClass: HttpMediaProfilesGateway },
				{ provide: MediaUploads, useValue: {} },
			],
		},
	},
	{
		form: 'a price method',
		type: PriceMethodBuilder,
		read: 'catalog/bundle-price-methods/one',
		answer: {
			id: 'one',
			code: 'percent_off',
			name: { en: 'Percent off' },
			help: { en: '' },
			inputs: [],
			base: { kind: 'pieces' },
			rules: [],
			combine: 'all',
			active: true,
			sortOrder: 1,
			seeded: false,
			version: 1,
			usedBy: 0,
		},
		typed: { 'input.form-control': 'Ten percent off' },
		save: '[button] button',
	},
	{
		form: 'a customer',
		type: FormCustomer,
		read: 'customers/one',
		answer: {
			id: 'one',
			displayName: 'Asha',
			email: 'asha@example.com',
			phone: '+919000000000',
			status: 'active',
			addresses: [],
			emailVerified: true,
			phoneVerified: true,
		},
		typed: {
			'[formControlName=displayName]': 'Asha Roy',
			'[formControlName=email]': 'asha@example.com',
			'[formControlName=phone]': '9000000001',
		},
		save: '#customer_btn',
		also: { 'geo/countries': { version: '1', countries: [], notOffered: [] } },
		with: {
			inputs: { type: 'edit' },
			providers: [{ provide: AdminCustomersGateway, useClass: HttpAdminCustomersGateway }],
		},
	},
	{
		form: 'a product tag',
		type: ProductTagForm,
		read: 'catalog/tags/one',
		answer: { id: 'one', name: 'Puja', description: '', revision: 4, products: 0, usedIn: [] },
		typed: { '#name': 'Puja 2027' },
		save: '#tag_btn',
	},
];

let shop: ShopAnswers;

beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
});
afterEach(() => {
	vi.useRealTimers();
});

function open(one: Opened) {
	for (const [address, answer] of Object.entries(one.also ?? {})) shop.answers.set(address, answer);
	return openForm(shop, one.type, { id: 'one', ...one.with });
}

/** Opens the form, types into its boxes and presses Save, then sends the form as Enter does. */
async function typeAndSave(one: Opened) {
	const page = await open(one);
	const sent = async () => {
		for (const [box, text] of Object.entries(one.typed)) {
			const field = page.el.querySelector<HTMLInputElement>(box);
			if (!field) throw new Error(`${one.form} has no ${box}`);
			field.value = text;
			field.dispatchEvent(new Event('input'));
			field.dispatchEvent(new Event('change'));
		}
		one.pick?.(page.page as never);
		await page.settle();
		button().click();
		page.el.querySelector('form')?.dispatchEvent(new Event('submit'));
		await page.settle();
		return shop.sent;
	};
	const button = () => {
		const found = page.el.querySelector<HTMLButtonElement>(`button${one.save}, ${one.save} button, ${one.save}`);
		if (!found) throw new Error(`${one.form} has no ${one.save}`);
		return found;
	};
	return { page, button, sent };
}

describe.each(FORMS)('$form', (one) => {
	it('saves nothing when its reading failed, and does not say it was deleted', async () => {
		shop.refuses.set(one.read, 503);
		const { page, button, sent } = await typeAndSave(one);
		expect(await sent()).toEqual([]);
		expect(button().disabled).toBe(true);
		expect(page.el.textContent).not.toContain('answer_not_found');
	});

	it('saves nothing while it is on its way', async () => {
		shop.answers.set(one.read, one.answer);
		shop.late.set(one.read, 60_000);
		const { button, sent } = await typeAndSave(one);
		expect(button().disabled).toBe(true);
		expect(await sent()).toEqual([]);
	});

	it('says so in place of the form when nobody has it', async () => {
		if (one.inList) shop.answers.set(one.read, []);
		else shop.refuses.set(one.read, 404);
		const page = await open(one);
		expect(page.el.querySelector('app-record-missing')?.textContent?.trim()).toBe('answer_not_found');
		expect(page.el.querySelector('form, .theme-form')).toBeNull();
		expect(shop.sent).toEqual([]);
	});

	it('is saved over its own record once it is read', async () => {
		shop.answers.set(one.read, one.answer);
		// The same record comes back from the save.
		if (!one.inList)
			for (const method of ['POST', 'PUT', 'PATCH']) shop.answers.set(`${method} ${one.read}`, one.answer);
		const { page, button, sent } = await typeAndSave(one);
		expect(page.errors).toEqual([]);
		expect(button().disabled).toBe(false);
		const [first] = await sent();
		expect(first?.url).toBe(one.saved ?? one.read);
		// Saved by its code in the body, where the address holds none.
		if (one.inList && !one.saved) expect(first?.body).toMatchObject({ code: 'one' });
	});
});
