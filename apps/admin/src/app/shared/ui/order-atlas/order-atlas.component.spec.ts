import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OrderAtlasComponent } from './order-atlas.component';

import type { AtlasLabels, AtlasRange } from './order-atlas';

/** The order globe as a component: built once drawn, again on new words, told new dates in place. */

const RANGE: AtlasRange = { key: 'a', from: '', to: '', label: 'Last 30 days' };
const words = (world: string) => ({ world, legend: ['x'], continents: {}, columns: {} }) as unknown as AtlasLabels;
const format = { count: String, amount: String, when: String, day: String };

class ResizeWatch {
	observe(): void {}
	disconnect(): void {}
}

beforeEach(() => {
	vi.stubGlobal('ResizeObserver', ResizeWatch);
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('OrderAtlasComponent', () => {
	it('builds the globe after drawing, rebuilds on new words, passes new dates, and cleans up', async () => {
		const source = { counts: vi.fn(async () => []), orders: vi.fn(async () => ({ total: 0, rows: [] })) };
		const maps = vi.fn(() => Promise.reject(new Error('no map files in a unit test')));
		const fixture = TestBed.createComponent(OrderAtlasComponent);
		const ref = fixture.componentRef;
		ref.setInput('source', source);
		ref.setInput('maps', maps);
		ref.setInput('labels', words('World'));
		ref.setInput('format', format);
		ref.setInput('range', RANGE);
		ref.setInput('reducedMotion', true);
		const component = fixture.componentInstance;
		expect(component.atlas).toBeNull();
		fixture.detectChanges();
		await fixture.whenStable();
		const first = component.atlas;
		expect(first).not.toBeNull();
		expect(fixture.nativeElement.querySelector('.ins-globe-atlas')).not.toBeNull();

		// New words: built again.
		ref.setInput('labels', words('পৃথিবী'));
		fixture.detectChanges();
		await fixture.whenStable();
		expect(component.atlas).not.toBe(first);

		// New dates reach the globe; the same dates again do not.
		const atlas = component.atlas as NonNullable<typeof component.atlas>;
		// A read that fails while the dates change is the globe's to show; nothing is thrown here.
		const setRange = vi.spyOn(atlas, 'setRange').mockRejectedValueOnce(new Error('down'));
		ref.setInput('range', { ...RANGE, key: 'b' });
		fixture.detectChanges();
		expect(setRange).toHaveBeenCalledWith({ ...RANGE, key: 'b' });
		atlas.range = { ...RANGE, key: 'b' };
		ref.setInput('range', { ...RANGE, key: 'b', label: 'other words' });
		fixture.detectChanges();
		expect(setRange).toHaveBeenCalledTimes(1);

		// The globe's two callbacks come out as outputs.
		const opened: unknown[] = [];
		component.openOrder.subscribe((row) => opened.push(row));
		component.openAll.subscribe((all) => opened.push(all));
		const options = (
			atlas as unknown as {
				o: { onOpenOrder: (row: unknown) => void; onOpenAll: (p: unknown[], n: number) => void };
			}
		).o;
		options.onOpenOrder({ id: 'o1' });
		options.onOpenAll([], 3);
		expect(opened).toEqual([{ id: 'o1' }, { path: [], total: 3 }]);

		const destroy = vi.spyOn(atlas, 'destroy');
		fixture.destroy();
		expect(destroy).toHaveBeenCalled();
	});

	it('cleans up when it goes before the globe was built', () => {
		const fixture = TestBed.createComponent(OrderAtlasComponent);
		fixture.destroy();
		expect(fixture.componentInstance.atlas).toBeNull();
	});
});
