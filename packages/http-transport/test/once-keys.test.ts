import type { ONCE_KEY_HEADER } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { ONCE_KEY_HEADER_NAME, OnceKeys } from '../src/once-keys.js';

/** An app's open forms, with a clock and keys the test can tell apart. */
function app() {
	let at = 1_000;
	let made = 0;
	const keys = new OnceKeys(
		() => `key-${(made += 1)}`,
		() => at,
	);
	const orders = '/admin/purchase-orders';
	return {
		keys,
		wait: (ms: number) => (at += ms),
		send: (contents: string | null = '{"qty":1}', address = orders, item?: string) =>
			keys.take({ address, contents, ...(item === undefined ? {} : { item }) }),
		step: (contents: string, address: string, item?: string) =>
			keys.take({ address, contents, step: true, ...(item === undefined ? {} : { item }) }),
	};
}

describe('the once-only key a form sends', () => {
	it('is the same for every try until the API has answered "done"', () => {
		const { send } = app();
		const first = send();
		expect(first.header).toBe('"key-1"');
		expect(send().header).toBe(first.header);
		// Corrected after a refusal, or changed after a lost answer: still the same form.
		expect(send('{"qty":2}').header).toBe(first.header);
	});

	it('is the same for the same contents within three seconds of "done", and a new one after them', () => {
		const { send, wait } = app();
		send().done();
		wait(2_999);
		const again = send();
		expect(again.header).toBe('"key-1"');
		wait(1);
		expect(send().header).toBe('"key-2"');
	});

	it('counts the three seconds from the last answer', () => {
		const { send, wait } = app();
		send().done();
		wait(2_000);
		send().done();
		wait(2_000);
		expect(send().header).toBe('"key-1"');
	});

	it('is a new one for other contents right after "done"', () => {
		const { send } = app();
		send().done();
		expect(send('{"qty":2}').header).toBe('"key-2"');
	});

	it('is a new one for contents that cannot be compared, right after "done"', () => {
		const { send } = app();
		send(null).done();
		expect(send(null).header).toBe('"key-2"');
	});

	it('is another for each address and for each item of a list', () => {
		const { send } = app();
		const [supplier, order] = [send('{}', '/admin/suppliers'), send('{}')];
		expect(supplier.header).not.toBe(order.header);
		const [home, shop] = [send('{}', '/addresses', 'home'), send('{}', '/addresses', 'shop')];
		expect(home.header).not.toBe(shop.header);
		expect(send('{"line":2}', '/addresses', 'home').header).toBe(home.header);
	});

	it('stays with the one of several saves that failed, and is a new one for the others that are done', () => {
		const { send, wait } = app();
		const [barasat, howrah] = [send('{"qty":1}', '/transfers', 'barasat'), send('{}', '/transfers', 'howrah')];
		barasat.done();
		wait(60_000);
		expect(send('{}', '/transfers', 'howrah').header).toBe(howrah.header);
		// Asked of the first store once more on purpose, in the same popup: another request.
		expect(send('{"qty":2}', '/transfers', 'barasat').header).not.toBe(barasat.header);
	});

	it('stays with every step of a save whose later step failed, however long ago the first was done', () => {
		const { keys, step, wait } = app();
		const steps = () => [
			step('{"name":"Asha"}', '/customers'),
			step('{"line":1}', '/customers/cus_1/addresses', 'home'),
			step('{"line":2}', '/customers/cus_1/addresses', 'shop'),
		];
		const [customer, home, shop] = steps();
		customer?.done();
		home?.done();
		wait(60_000);
		const again = steps();
		expect(again.map(({ header }) => header)).toEqual([customer, home, shop].map((one) => one?.header));
		again.forEach((one) => one.done());
		keys.pageChanged();
		expect(steps()[0]?.header).not.toBe(customer?.header);
	});

	it('is a new one on another page', () => {
		const { keys, send } = app();
		send();
		keys.pageChanged();
		expect(send().header).toBe('"key-2"');
	});

	it('belongs to the popup in front, and the form below keeps its own', () => {
		const { keys, send } = app();
		const [supplierPopup, askPopup] = [{}, {}];
		const page = send();
		keys.popupsOpen([supplierPopup]);
		const popup = send();
		expect(popup.header).toBe('"key-2"');
		keys.popupsOpen([supplierPopup, askPopup]);
		expect(send().header).toBe('"key-3"');
		keys.popupsOpen([supplierPopup]);
		expect(send().header).toBe(popup.header);
		keys.popupsOpen([]);
		expect(send().header).toBe(page.header);
		// The same popup opened again is a form opened anew.
		keys.popupsOpen([{}]);
		expect(send().header).toBe('"key-4"');
	});

	it('reads the clock of the machine when it is given none', () => {
		const keys = new OnceKeys(() => 'key');
		const save = { address: '/a', contents: '{}' };
		keys.take(save).done();
		expect(keys.take(save).header).toBe('"key"');
	});

	it('travels in the header the API reads', () => {
		// The contracts are read as types alone here (`contract-alignment.test.ts`): another name there doesn't compile.
		const read: typeof ONCE_KEY_HEADER = ONCE_KEY_HEADER_NAME;
		expect(read).toBe('idempotency-key');
	});
});
