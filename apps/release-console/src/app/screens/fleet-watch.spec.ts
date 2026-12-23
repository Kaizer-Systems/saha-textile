import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { FleetWatch, type WakeLocks, type WakeSentinel, WatchMode, injectWatchMode } from './fleet-watch';

/** A browser's screen wake lock: each lock can be let go by the browser (the page hides, the device locks). */
function locks(refuse = false) {
	const held: { sentinel: WakeSentinel; release: () => void; released: ReturnType<typeof vi.fn> }[] = [];
	const api: WakeLocks = {
		request: vi.fn(async () => {
			if (refuse) throw new DOMException('Not allowed', 'NotAllowedError');
			let onRelease: () => void = () => undefined;
			const released = vi.fn(async () => undefined);
			const sentinel: WakeSentinel = {
				release: released,
				addEventListener: (_type, fn) => (onRelease = fn),
			};
			held.push({ sentinel, release: () => onRelease(), released });
			return sentinel;
		}),
	};
	return { api, held };
}

describe('Watch mode (round-7 brief D-P2, D-D1; Q3 A)', () => {
	afterEach(() => TestBed.resetTestingModule());

	it('keeps the screen awake while on, and lets it sleep when switched off', async () => {
		const l = locks();
		const mode = new WatchMode(l.api);
		await mode.toggle();
		expect(mode.on()).toBe(true);
		expect(l.api.request).toHaveBeenCalledWith('screen');
		await mode.toggle();
		expect(mode.on()).toBe(false);
		expect(l.held[0]?.released).toHaveBeenCalled();
		// A release the browser makes later for an old lock changes nothing.
		l.held[0]?.release();
		expect(mode.on()).toBe(false);
	});

	it('goes off when the browser lets the lock go (the device locks, the page hides) or refuses it', async () => {
		const l = locks();
		const mode = new WatchMode(l.api);
		await mode.toggle();
		l.held[0]?.release();
		expect(mode.on()).toBe(false);
		const refused = new WatchMode(locks(true).api);
		await refused.toggle();
		expect(refused.on()).toBe(false);
		// A browser without a wake lock: the switch stays off.
		const none = new WatchMode(null);
		await none.toggle();
		expect(none.on()).toBe(false);
	});

	it('asks once at a time, and lets go of a lock granted after the screen was left', async () => {
		let grant: (s: WakeSentinel) => void = () => undefined;
		const released = vi.fn(async () => undefined);
		const api: WakeLocks = { request: vi.fn(() => new Promise<WakeSentinel>((done) => (grant = done))) };
		const mode = new WatchMode(api);
		const first = mode.toggle();
		await mode.toggle();
		expect(api.request).toHaveBeenCalledTimes(1);
		mode.end();
		grant({ release: released, addEventListener: () => undefined });
		await first;
		expect(released).toHaveBeenCalled();
		expect(mode.on()).toBe(false);
		// A release that fails is no matter.
		const l = locks();
		const failing = new WatchMode(l.api);
		await failing.toggle();
		l.held[0]?.released.mockRejectedValueOnce(new Error('gone'));
		failing.end();
		await Promise.resolve();
		expect(failing.on()).toBe(false);
		const late = vi.fn(async () => Promise.reject(new Error('gone')));
		let grantLate: (s: WakeSentinel) => void = () => undefined;
		const after = new WatchMode({ request: () => new Promise<WakeSentinel>((done) => (grantLate = done)) });
		const asking = after.toggle();
		after.end();
		grantLate({ release: late, addEventListener: () => undefined });
		await asking;
		expect(late).toHaveBeenCalled();
	});

	it('is each screen’s own, ended when the screen goes, from the browser’s wake lock', () => {
		const l = locks();
		TestBed.configureTestingModule({
			providers: [{ provide: DOCUMENT, useValue: { defaultView: { navigator: { wakeLock: l.api } } } }],
		});
		const mode = TestBed.runInInjectionContext(() => injectWatchMode());
		const end = vi.spyOn(mode, 'end');
		TestBed.resetTestingModule();
		expect(end).toHaveBeenCalled();
		TestBed.configureTestingModule({ providers: [{ provide: DOCUMENT, useValue: { defaultView: null } }] });
		const none = TestBed.runInInjectionContext(() => injectWatchMode());
		expect(none.on()).toBe(false);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [{ provide: DOCUMENT, useValue: { defaultView: { navigator: {} } } }],
		});
		expect(TestBed.runInInjectionContext(() => injectWatchMode()).on()).toBe(false);
	});

	it('draws the chip: beside the time range on a desktop, under the switch with its words on a phone', async () => {
		const l = locks();
		const mode = new WatchMode(l.api);
		const f = TestBed.createComponent(FleetWatch);
		f.componentRef.setInput('mode', mode);
		f.detectChanges();
		const el = f.nativeElement as HTMLElement;
		const chip = () => el.querySelector('[role="switch"]') as HTMLElement;
		expect(chip().textContent?.trim()).toBe('Watch mode · off');
		expect(chip().classList.contains('m')).toBe(true);
		expect(chip().getAttribute('aria-checked')).toBe('false');
		chip().click();
		await vi.waitFor(() => expect(mode.on()).toBe(true));
		f.detectChanges();
		expect(chip().textContent?.trim()).toBe('Watch mode · on');
		expect(chip().classList.contains('c')).toBe(true);
		expect(chip().style.boxShadow).toBe('0 0 16px -4px var(--c)');
		expect(chip().getAttribute('aria-checked')).toBe('true');
		chip().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await vi.waitFor(() => expect(mode.on()).toBe(false));
		chip().dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
		await vi.waitFor(() => expect(mode.on()).toBe(true));
		f.componentRef.setInput('phone', true);
		f.detectChanges();
		expect(el.querySelector('.row .xm.tm')?.textContent?.trim()).toBe('screen stays awake');
		mode.stop();
		f.detectChanges();
		expect(el.querySelector('.row .xm.tm')?.textContent?.trim()).toBe('');
	});
});
