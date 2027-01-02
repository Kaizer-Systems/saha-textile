import { HttpClient } from '@angular/common/http';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Select2, type Select2Data } from 'ng-select2-component';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ShopAnswers, openForm } from './saved-picks.testing';

/** A page with one picker on a tab, for what the helper says when a test asks it for something that isn't there. */
@Component({
	selector: 'app-two-colours',
	imports: [Select2],
	template: `
		<a
			class="nav-link"
			(click)="tab.set('Colours')"
		>
			Colours
		</a>
		@if (tab()) {
			<select2
				[data]="colours"
				[multiple]="true"
				[value]="['red']"
			/>
		}
		{{ broken() ? fails() : '' }}
	`,
})
class TwoColours {
	readonly tab = signal('');
	readonly broken = signal(false);
	readonly colours: Select2Data = [
		{ value: 'red', label: 'Red' },
		{ value: 'blue', label: 'Blue' },
	];
	fails(): string {
		throw new Error('no colour');
	}
}

let shop: ShopAnswers;
beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
});
afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = '';
});

describe('the shop behind a form', () => {
	it('names the product it has not, and what was sent when the address asked for got nothing', async () => {
		expect(() => shop.product('p999')).toThrow('no product p999');
		await openForm(shop, TwoColours, {});
		TestBed.inject(HttpClient).post('/api/v1/admin/colours', { name: 'Red' }).subscribe();
		expect(shop.saved('colours')).toEqual({ name: 'Red' });
		expect(() => shop.saved('sizes')).toThrow('nothing was sent to sizes; sent: colours');
	});

	it('answers twenty products to a read that names no number', async () => {
		await openForm(shop, TwoColours, {});
		const read = vi.fn();
		TestBed.inject(HttpClient)
			.get<{ items: unknown[]; total: number }>('/api/v1/admin/catalog/products')
			.subscribe(read);
		await vi.advanceTimersByTimeAsync(1);
		expect(read.mock.calls[0]?.[0].items).toHaveLength(20);
		expect(read.mock.calls[0]?.[0].total).toBe(130);
	});
});

describe('the opened form', () => {
	it('says which pickers, choices and chips there are when the one asked for is missing', async () => {
		const form = await openForm(shop, TwoColours, { tab: 'Colours', picker: 'select2' });
		expect(form.chips()).toEqual(['Red']);
		await expect(form.pick('green')).rejects.toThrow('green is not in the list: red, blue');
		await expect(form.takeOff('Blue')).rejects.toThrow('no chip Blue: Red');
		const closed = await openForm(shop, TwoColours, { picker: '#sizes' });
		expect(() => closed.picker()).toThrow('no picker #sizes; drawn: ');
		const other = await openForm(shop, TwoColours, { tab: 'Colours', picker: '#sizes' });
		expect(() => other.picker()).toThrow(/^no picker #sizes; drawn: select2/);
	});

	it('goes on when drawing it throws, and keeps what was thrown', async () => {
		const form = await openForm(shop, TwoColours, {});
		expect(form.errors).toEqual([]);
		form.page.broken.set(true);
		await form.settle();
		expect(new Set(form.errors)).toEqual(new Set(['Error: no colour']));
	});
});
