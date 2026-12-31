import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { HttpAdminCustomersGateway } from '@core/admin-customers/http-admin-customers.gateway';
import { ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

import { FormCustomer } from './form-customer';

/**
 * A dropdown empties a value that its list doesn't hold. A customer's phone code from abroad is in the list only once the
 * customer is read, and the countries we offer may come later or not at all: the code still stands in its box, and Save
 * sends the number whole.
 */

const country = (code: string, phoneCode: string) => ({ code, name: code, phoneCode, callingCode: phoneCode });
const [india, bangladesh] = [country('IN', '91'), country('BD', '880')];
const offered = { version: '1', countries: [india, bangladesh], notOffered: [] };
const notOffered = { version: '1', countries: [india], notOffered: [bangladesh] };

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

const lists: [string, unknown, (shop: ShopAnswers) => void][] = [
	['a country we offer', offered, () => undefined],
	['a country we don’t offer', notOffered, () => undefined],
	['a list that comes after the customer', offered, (shop) => shop.late.set('geo/countries', 3000)],
	['a list that couldn’t be read', offered, (shop) => shop.refuses.set('geo/countries', 503)],
];
it.each(lists)('keeps the code of a phone from abroad: %s', async (_, answer, set) => {
	const shop = new ShopAnswers();
	shop.answers.set('geo/countries', answer);
	shop.answers.set('customers/one', {
		id: 'one',
		displayName: 'Asha',
		email: 'asha@example.com',
		phone: '+8801700000000',
		status: 'active',
		addresses: [],
		emailVerified: true,
		phoneVerified: true,
	});
	set(shop);
	const { page, el, settle } = await openForm(shop, FormCustomer, {
		id: 'one',
		inputs: { type: 'edit' },
		providers: [{ provide: AdminCustomersGateway, useClass: HttpAdminCustomersGateway }],
	});
	await settle(10_000);
	expect(page.form.getRawValue()).toMatchObject({ country_code: '880', phone: '1700000000' });
	el.querySelector<HTMLButtonElement>('#customer_btn')?.click();
	await settle();
	expect(shop.sent).toMatchObject([{ url: 'customers/one', body: { phone: '+8801700000000' } }]);
});
