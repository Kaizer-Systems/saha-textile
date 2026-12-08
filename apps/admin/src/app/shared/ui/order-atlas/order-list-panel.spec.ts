import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AtlasOrders, fill, OrderListPanel, type PanelOptions } from './order-list-panel';

/** The order globe's hover panel: a place's orders, latest first, at a fixed height that scrolls. */

const labels = {
	ordersIn: 'Orders in {name}',
	panelSub: '{count} orders · {range}',
	latestOf: 'Latest {shown} of {total}',
	allShown: 'All {total} shown',
	openAll: 'Open all {total} in Orders',
	loading: 'Loading…',
	empty: 'None.',
	rowAria: '{no}, {who}, {amount}, {when}, {status}',
};
const format = {
	count: (n: number) => `#${n}`,
	amount: (v: number) => `₹${v}`,
	when: (iso: string) => `W:${iso}`,
	day: (d: string) => d,
};
const row = (i: number) => ({
	id: `o${i}`,
	no: `ST-${i}`,
	when: `2026-12-0${i}`,
	who: `Buyer ${i}`,
	amount: 100 * i,
	status: 'Delivered',
});
const rect = (left: number, top: number, width: number, height: number) =>
	({
		left,
		top,
		right: left + width,
		bottom: top + height,
		width,
		height,
		x: left,
		y: top,
		toJSON: () => null,
	}) as DOMRect;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let host: HTMLElement;
const make = (over: Partial<PanelOptions> = {}) => {
	const panel = new OrderListPanel(host, { labels, format, ...over });
	Object.defineProperty(panel.el, 'offsetHeight', { configurable: true, get: () => 120 });
	return panel;
};

beforeEach(() => {
	host = document.createElement('div');
	document.body.append(host);
	host.getBoundingClientRect = () => rect(0, 0, 800, 500);
});
afterEach(() => {
	host.remove();
	vi.useRealTimers();
});

describe('fill', () => {
	it('fills placeholders and leaves unknown ones empty', () => {
		expect(fill('{a} and {b}', { a: 1 })).toBe('1 and ');
		expect(fill('plain')).toBe('plain');
	});
});

describe('OrderListPanel', () => {
	it('opens beside the number, loads the orders and fills the rows', async () => {
		const onOpen = vi.fn();
		const onOpenAll = vi.fn();
		const panel = make({ onOpen, onOpenAll });
		expect(panel.el.getAttribute('role')).toBe('dialog');
		panel.show(
			rect(100, 100, 20, 20),
			{ id: 'IN', name: 'India', count: 3 },
			Promise.resolve({ total: 3, rows: [row(1), row(2)] }),
			{
				rangeLabel: 'This quarter',
			},
		);
		expect(panel.open).toBe(true);
		expect(panel.el.textContent).toContain('Loading…');
		expect(panel.el.textContent).toContain('#3 orders · This quarter');
		expect(panel.el.style.left).toBe('130px');
		expect(panel.el.style.top).toBe('50px');
		await flush();
		const rows = panel.el.querySelectorAll<HTMLButtonElement>('.ins-globe-tip-row');
		expect(rows).toHaveLength(2);
		expect(rows[0]?.getAttribute('aria-label')).toBe('ST-1, Buyer 1, ₹100, W:2026-12-01, Delivered');
		expect(panel.el.textContent).toContain('Latest #2 of #3');
		rows[1]?.click();
		expect(onOpen).toHaveBeenCalledWith(row(2));
		panel.allBtn.click();
		expect(onOpenAll).toHaveBeenCalledWith({ id: 'IN', name: 'India', count: 3 });
		panel.destroy();
		expect(host.contains(panel.el)).toBe(false);
	});

	it('says when every order is shown, and when there are none', async () => {
		const panel = make();
		panel.show(
			rect(10, 10, 10, 10),
			{ id: 'a', name: 'A', count: 1 },
			Promise.resolve({ total: 1, rows: [row(1)] }),
		);
		await flush();
		expect(panel.el.textContent).toContain('All #1 shown');
		panel.show(rect(10, 10, 10, 10), { id: 'b', name: 'B', count: 0 }, Promise.resolve({ total: 0, rows: [] }));
		await flush();
		expect(panel.el.textContent).toContain('None.');
	});

	it('ignores an answer for a place no longer shown, and words a failed read as empty', async () => {
		const panel = make();
		let answer: (value: AtlasOrders) => void = () => undefined;
		panel.show(
			rect(10, 10, 10, 10),
			{ id: 'a', name: 'A', count: 1 },
			new Promise((resolve) => (answer = resolve)),
		);
		panel.show(rect(10, 10, 10, 10), { id: 'b', name: 'B', count: 1 }, Promise.reject(new Error('down')));
		answer({ total: 1, rows: [row(1)] });
		await flush();
		expect(panel.el.querySelectorAll('.ins-globe-tip-row')).toHaveLength(0);
		expect(panel.el.textContent).toContain('None.');
		let late: (value: AtlasOrders) => void = () => undefined;
		let fail: (error: Error) => void = () => undefined;
		panel.show(rect(10, 10, 10, 10), { id: 'c', name: 'C', count: 1 }, new Promise((resolve) => (late = resolve)));
		panel.hide();
		late({ total: 1, rows: [row(1)] });
		panel.show(rect(10, 10, 10, 10), { id: 'd', name: 'D', count: 1 }, new Promise((_, reject) => (fail = reject)));
		panel.hide();
		fail(new Error('down'));
		await flush();
		expect(panel.el.querySelectorAll('.ins-globe-tip-row')).toHaveLength(0);
	});

	it('keeps inside the host: left of the anchor, below it, or above it', () => {
		const panel = make();
		const place = { id: 'a', name: 'A', count: 1 };
		panel.show(rect(700, 200, 20, 20), place, new Promise(() => undefined));
		expect(panel.el.style.left).toBe('370px');
		panel.show(rect(190, 100, 20, 20), place, new Promise(() => undefined), {});
		host.getBoundingClientRect = () => rect(0, 0, 400, 500);
		panel.position();
		expect([panel.el.style.left, panel.el.style.top]).toEqual(['40px', '130px']);
		panel.position(rect(200, 450, 20, 20));
		expect(panel.el.style.top).toBe('320px');
		panel.hide();
		panel.position(rect(1, 1, 1, 1));
		expect(panel.el.style.top).toBe('320px');
		panel.position(null);
	});

	it('moves with the keyboard, Escape closes and gives focus back, Tab leaves both ways', async () => {
		const onClose = vi.fn();
		const onTabOut = vi.fn();
		const panel = make({ onClose, onTabOut });
		const anchor = document.createElement('button');
		host.append(anchor);
		panel.show(
			rect(10, 10, 10, 10),
			{ id: 'a', name: 'A', count: 2 },
			Promise.resolve({ total: 2, rows: [row(1), row(2)] }),
			{ anchorEl: anchor },
		);
		await flush();
		const key = (key: string, shiftKey = false) =>
			panel.el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));
		const rows = [...panel.el.querySelectorAll<HTMLButtonElement>('.ins-globe-tip-row')];
		key('ArrowDown');
		expect(document.activeElement).toBe(rows[0]);
		key('ArrowDown');
		key('ArrowDown');
		expect(document.activeElement).toBe(rows[1]);
		key('ArrowUp');
		expect(document.activeElement).toBe(rows[0]);
		key('Tab', true);
		expect(onTabOut).toHaveBeenLastCalledWith('back', { id: 'a', name: 'A', count: 2 });
		panel.allBtn.focus();
		key('Tab');
		expect(onTabOut).toHaveBeenLastCalledWith('forward', { id: 'a', name: 'A', count: 2 });
		(rows[1] as HTMLButtonElement).focus();
		key('Tab');
		key('Tab', true);
		key('x');
		expect(onTabOut).toHaveBeenCalledTimes(2);
		panel.focusFirst();
		expect(document.activeElement).toBe(rows[0]);
		key('Escape');
		expect(panel.open).toBe(false);
		expect(onClose).toHaveBeenCalledWith({ id: 'a', name: 'A', count: 2 }, { returnFocus: true });
		panel.hide();
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('with no rows: arrows do nothing, Tab back from Open all leaves, and Open all takes focus', async () => {
		const onTabOut = vi.fn();
		const panel = make({ onTabOut });
		panel.show(rect(10, 10, 10, 10), { id: 'a', name: 'A', count: 0 }, Promise.resolve({ total: 0, rows: [] }));
		await flush();
		panel.focusFirst();
		expect(document.activeElement).toBe(panel.allBtn);
		panel.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		expect(document.activeElement).toBe(panel.allBtn);
		panel.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
		expect(onTabOut).toHaveBeenCalledWith('back', expect.objectContaining({ id: 'a' }));
		panel.allBtn.click();
	});

	it('closes on Escape anywhere, returning focus only from inside', () => {
		const onClose = vi.fn();
		const onOpenAll = vi.fn();
		const panel = make({ onClose, onOpenAll });
		panel.show(rect(10, 10, 10, 10), { id: 'a', name: 'A', count: 1 }, new Promise(() => undefined));
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		panel.allBtn.click();
		expect(onOpenAll).not.toHaveBeenCalled();
		expect(onClose).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'a' }), { returnFocus: false });
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(onClose).toHaveBeenCalledTimes(1);
		panel.destroy();
	});

	it('hides a moment after the pointer or focus leaves, unless it comes back', () => {
		vi.useFakeTimers();
		const panel = make();
		const anchor = document.createElement('button');
		const inside = document.createElement('span');
		anchor.append(inside);
		host.append(anchor);
		const outside = document.createElement('button');
		host.append(outside);
		panel.show(rect(10, 10, 10, 10), { id: 'a', name: 'A', count: 1 }, new Promise(() => undefined), {
			anchorEl: anchor,
		});
		panel.el.dispatchEvent(new Event('pointerleave'));
		panel.el.dispatchEvent(new Event('pointerenter'));
		vi.advanceTimersByTime(300);
		expect(panel.open).toBe(true);
		// Focus on the number that opened it keeps it open.
		anchor.focus();
		panel.scheduleHide();
		vi.advanceTimersByTime(300);
		expect(panel.open).toBe(true);
		expect(panel.anchorHolds(inside)).toBe(true);
		expect(panel.anchorHolds(null)).toBe(false);
		panel.el.dispatchEvent(new FocusEvent('focusout', { relatedTarget: anchor }));
		panel.el.dispatchEvent(new FocusEvent('focusout', { relatedTarget: panel.allBtn }));
		vi.advanceTimersByTime(300);
		expect(panel.open).toBe(true);
		outside.focus();
		panel.el.dispatchEvent(new FocusEvent('focusout', { relatedTarget: outside }));
		vi.advanceTimersByTime(300);
		expect(panel.open).toBe(false);
		// Focus inside the panel keeps it open too.
		panel.show(rect(10, 10, 10, 10), { id: 'a', name: 'A', count: 1 }, new Promise(() => undefined));
		panel.allBtn.focus();
		panel.scheduleHide(10);
		vi.advanceTimersByTime(20);
		expect(panel.open).toBe(true);
		const hover = vi.spyOn(panel.el, 'matches').mockReturnValue(true);
		outside.focus();
		panel.el.dispatchEvent(new FocusEvent('focusout', { relatedTarget: null }));
		vi.advanceTimersByTime(300);
		expect(panel.open).toBe(true);
		hover.mockRestore();
		expect(panel.anchorHolds(outside)).toBe(false);
	});
});
