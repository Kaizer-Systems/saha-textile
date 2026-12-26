import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { injectCustomerChoices } from './customer-choices';

/** The customers a picker offers, searched on the server. */

const h = vi.hoisted(() => ({
	params: null as null | (() => unknown),
	answer: null as null | { set: (value: unknown) => void },
}));
vi.mock('./admin-customers.queries', async () => {
	const { signal: make } = await import('@angular/core');
	return {
		injectAdminCustomersQuery: (params: () => unknown) => {
			h.params = params;
			const data = make<unknown>(undefined);
			h.answer = data;
			return { data };
		},
	};
});

const asha = { id: 'c1', displayName: 'Asha' };
const bina = { id: 'c2', email: 'bina@example.test' };

describe('the customers a picker offers', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	const setup = () => {
		const chosen = signal<string | null>(null);
		const picker = TestBed.runInInjectionContext(() => injectCustomerChoices(chosen));
		return { ...picker, chosen, labels: () => picker.choices().map(({ label }) => label) };
	};

	it('looks for what is typed, a moment after the last key, and shows the first hundred without it', () => {
		const { search } = setup();
		expect(h.params?.()).toEqual({ page: 1, pageSize: 100 });
		search('as');
		search(' ash ');
		vi.advanceTimersByTime(299);
		expect(h.params?.()).toEqual({ page: 1, pageSize: 100 });
		vi.advanceTimersByTime(1);
		expect(h.params?.()).toEqual({ page: 1, pageSize: 100, q: 'ash' });
		search('');
		vi.advanceTimersByTime(300);
		expect(h.params?.()).toEqual({ page: 1, pageSize: 100 });
	});

	it('names a customer by name, else e-mail, else id, and keeps the last list while the next one is read', () => {
		const { labels } = setup();
		expect(labels()).toEqual([]);
		h.answer?.set({ items: [asha, bina, { id: 'c3' }] });
		expect(labels()).toEqual(['Asha', 'bina@example.test', 'c3']);
		h.answer?.set(undefined);
		expect(labels()).toEqual(['Asha', 'bina@example.test', 'c3']);
	});

	it('keeps the customer chosen among the choices when another is looked for, until another is chosen', () => {
		const { labels, chosen } = setup();
		h.answer?.set({ items: [asha] });
		chosen.set('c1');
		expect(labels()).toEqual(['Asha']);
		h.answer?.set({ items: [bina] });
		expect(labels()).toEqual(['Asha', 'bina@example.test']);
		chosen.set('c2');
		expect(labels()).toEqual(['bina@example.test']);
		chosen.set(null);
		h.answer?.set({ items: [] });
		expect(labels()).toEqual([]);
	});
});
