import { webcrypto } from 'node:crypto';

import { ApplicationRef, type Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BringInDialog, MoveOutDialog, MovePinDialog } from './move-dialogs';
import { ConsoleApi } from '../data/console-api';
import { Viewport } from '../kit/viewport';

import type {
	ConsoleMoveAddress,
	ConsoleMoveStatus,
	MoveCopy,
	MoveCopyFacts,
} from '@saha-textile/release-console-contracts';

const SINCE = new Date('2026-12-06T09:30:12+05:30').toISOString();
const status = (over: Partial<ConsoleMoveStatus> = {}): ConsoleMoveStatus => ({
	consoleId: 'c-mac',
	state: 'active',
	since: SINCE,
	readsFleetFromServer: false,
	runsOn: 'mac',
	bytes: 210_000_000,
	copy: null,
	lastIn: { at: SINCE, from: 'c-server', fromRunsOn: 'server', before: 'before-20261206-093140.db', tables: {} },
	agents: [],
	...over,
});
const COPY: MoveCopy = {
	id: 'copy-20261206-093012-abc123',
	at: new Date('2026-12-06T09:30:41+05:30').toISOString(),
	bytes: 6,
	sha256: 'a'.repeat(64),
	parts: 2,
	partBytes: 3,
	tables: {},
	agents: {},
};
const FACTS: MoveCopyFacts = {
	from: 'c-server',
	madeAt: '2026-12-06T09:30:00.000Z',
	runsOn: 'server',
	tables: { fleet_samples: 2_146_181, agents: 3, alerts: 214, audit: 1912 },
	version: 8,
	here: 8,
	newer: [{ agent: 'staging/mac-test', here: new Date('2026-12-06T10:02:00+05:30').toISOString(), copy: SINCE }],
};
const ADDRESS: ConsoleMoveAddress = { url: 'https://console.sahatextile.com', reaches: 'nobody', other: null };

/** A promise the test settles itself. */
function later<T>() {
	let settle!: (v: T) => void;
	let fail!: (e: Error) => void;
	const promise = new Promise<T>((res, rej) => ((settle = res), (fail = rej)));
	return { promise, settle, fail };
}

let api: Record<string, ReturnType<typeof vi.fn>>;
let queries: QueryClient;
function make<T>(type: Type<T>, inputs: Record<string, unknown>, phone = false) {
	queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(queries),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true), url: '/console/settings' } },
		],
	});
	TestBed.inject(Viewport).phone.set(phone);
	const f: ComponentFixture<T> = TestBed.createComponent(type);
	for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v);
	f.detectChanges();
	const el = f.nativeElement as HTMLElement;
	const render = () => {
		f.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	const button = (t: string) =>
		[...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === t) as HTMLButtonElement;
	const submit = () => el.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
	return { f, el, render, button, submit, c: f.componentInstance as unknown as Record<string, never> };
}
/** Types the PIN into the boxes, as the owner does. */
function typePin(el: HTMLElement, pin = '135790') {
	const box = el.querySelector('.pinbox input') as HTMLInputElement;
	box.value = pin;
	box.dispatchEvent(new Event('input'));
}
const settle = async (t: { render: () => void; el: HTMLElement }, words: string) =>
	vi.waitFor(() => {
		t.render();
		expect(t.el.textContent).toContain(words);
	});

beforeEach(() => {
	vi.stubGlobal('crypto', webcrypto);
	api = {
		moveOut: vi.fn(async () => COPY),
		movePart: vi.fn(async (_id: string, n: number) => new Blob([n === 0 ? 'abc' : 'def'])),
		moveInStart: vi.fn(async () => ({ id: 'in-20261206-1', parts: 1, partBytes: 24 * 1024 * 1024 })),
		moveInPart: vi.fn(async () => ({ received: 1, parts: 1 })),
		moveInCheck: vi.fn(async () => FACTS),
		moveInFinish: vi.fn(async () => ({
			from: 'c-server',
			tables: { fleet_samples: 2_148_310 },
			before: 'before-20261206-093140.db',
		})),
		moveTakeBack: vi.fn(async () => ({})),
		moveUndo: vi.fn(async () => ({ from: null, tables: {}, before: 'before-y.db' })),
	};
});
afterEach(() => vi.unstubAllGlobals());

describe('Move the console (D2) and Handing the console over (D3)', () => {
	it('says what happens, how the copy travels and asks the PIN; then holds, copies and saves the copy here', async () => {
		const t = make(MoveOutDialog, { status: status(), address: ADDRESS });
		const saved = vi.fn();
		(t.c as unknown as MoveOutDialog).saveFile = saved;
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(
			'Move the console to its server',
		);
		expect(t.el.textContent).toContain('about 210 MB');
		expect(t.el.textContent).toContain(
			'The console on its server brings it in with its own PIN; then the address moves there.',
		);
		const picks = [...t.el.querySelectorAll('[aria-pressed]')] as HTMLButtonElement[];
		expect(picks.map((p) => p.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
		expect(picks[1]?.disabled).toBe(true);
		expect(picks[1]?.style.opacity).toBe('0.45');
		expect(t.el.textContent).toContain('console.sahatextile.com · asks that console’s PIN here');
		expect(t.button('Hand over · PIN').disabled).toBe(true);
		typePin(t.el);
		t.render();
		expect(t.button('Hand over · PIN').disabled).toBe(false);
		queries.setQueryData(['console-move'], status({ since: new Date('2026-12-06T09:30:05+05:30').toISOString() }));
		t.submit();
		await settle(t, 'Saved it on this device');
		expect(api['moveOut']).toHaveBeenCalledWith('135790');
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Handing the console over');
		expect(t.el.textContent).toContain('Copy made: 1 MB in 2 parts.');
		expect(t.el.textContent).toContain('copy-20261206-093012-abc123.db.gz');
		expect((t.el.querySelector('.xmeter i') as HTMLElement).style.width).toBe('100%');
		expect(t.el.textContent).toContain(
			'Next, on the console on its server: Bring a copy in, then start it there (Deploy tools · start). Until then nothing is lost; console.sahatextile.com answers nobody.',
		);
		expect(saved).toHaveBeenCalledWith(expect.any(Blob), 'copy-20261206-093012-abc123.db.gz');
		// A second submit does nothing once the copy is made; Take it back and Done close it their ways.
		t.submit();
		expect(api['moveOut']).toHaveBeenCalledTimes(1);
		const took = vi.fn();
		const closed = vi.fn();
		t.f.componentRef.instance.takeBack.subscribe(took);
		t.f.componentRef.instance.closed.subscribe(closed);
		t.button('Take it back · PIN').click();
		t.button('Done').click();
		expect(took).toHaveBeenCalled();
		expect(closed).toHaveBeenCalled();
	});

	it('shows the PIN refused', async () => {
		api['moveOut'] = vi.fn(async () => {
			throw new Error('That PIN is wrong.');
		});
		const t = make(MoveOutDialog, { status: status() });
		typePin(t.el);
		t.render();
		t.submit();
		await settle(t, 'That PIN is wrong.');
	});

	it('shows a save that failed, with the way to try again', async () => {
		api['movePart'] = vi.fn(async () => {
			throw new Error('The console is locked.');
		});
		const t = make(MoveOutDialog, { status: status(), again: COPY });
		await settle(t, 'Saving stopped: The console is locked. Save the copy again from the card.');
		expect(t.el.textContent).toContain('its address answers nobody');
	});

	it('saves a copy made before again, from when the console handed over (or the copy, when it never moved)', async () => {
		const t = make(MoveOutDialog, { status: status({ since: null }), again: COPY });
		await settle(t, 'Saved it on this device');
		expect(t.el.textContent).toContain('09:30:41');
	});

	it('stops saving when it is closed, and says nothing more', async () => {
		const part = later<Blob>();
		api['movePart'] = vi.fn(() => part.promise);
		const t = make(MoveOutDialog, { status: status(), again: COPY }, true);
		await settle(t, 'Saving it on this device: part 1 of 2');
		expect(t.el.querySelector('.xmeter i')).not.toBeNull();
		// The phone draws one full-width button under the other.
		expect((t.button('Done').getAttribute('style') ?? '').includes('justify-content: center')).toBe(true);
		t.button('Done').click();
		part.settle(new Blob(['abc']));
		await vi.waitFor(() => expect(api['movePart']).toHaveBeenCalledTimes(1));
		t.render();
		expect(t.el.textContent).not.toContain('Saving stopped');
		t.f.destroy();
	});

	it('on the server, moves to the Mac', async () => {
		const t = make(MoveOutDialog, { status: status({ runsOn: 'server' }) }, true);
		(t.c as unknown as MoveOutDialog).saveFile = vi.fn();
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Move the console to the Mac');
		expect(t.el.textContent).toContain('The console on the Mac brings it in with its own PIN');
		expect(t.el.textContent).toContain('its address · asks that console’s PIN here');
		typePin(t.el);
		t.render();
		t.submit();
		await settle(t, 'Saved it on this device');
		expect(t.el.textContent).toContain(
			'Next, on the console on the Mac: Bring a copy in, then start it there (pnpm console:tunnel start).',
		);
		// Nothing read the console's state yet: the copy's own time stands for when it handed over.
		expect(t.el.textContent).toContain('09:30:41');
		const cancelled = make(MoveOutDialog, { status: status({ runsOn: 'server' }) });
		const closed = vi.fn();
		cancelled.f.componentRef.instance.closed.subscribe(closed);
		cancelled.button('Cancel').click();
		expect(closed).toHaveBeenCalled();
	});
});

describe('Bring a copy in (D5) and Copy brought in (D6)', () => {
	const file = () => new File(['gzip bytes'], 'copy-20261206-093012.db.gz');

	it('sends the chosen copy, reads it, names newer figures, and brings it in with the tick and the PIN', async () => {
		const t = make(BringInDialog, { status: status(), address: ADDRESS, page: 'http://localhost:4400' });
		const dialog = t.c as unknown as BringInDialog;
		expect(t.button('Bring it in · PIN').disabled).toBe(true);
		// No file chosen: nothing happens.
		t.el.querySelector('input[type=file]')?.dispatchEvent(new Event('change'));
		await dialog.chosen(null);
		expect(api['moveInStart']).not.toHaveBeenCalled();
		await dialog.chosen(file());
		t.render();
		expect((t.el.querySelector('#rc-move-copy') as HTMLInputElement).value).toBe(
			'copy-20261206-093012.db.gz · 1 MB',
		);
		expect(api['moveInCheck']).toHaveBeenCalledWith('in-20261206-1');
		expect([...t.el.querySelectorAll('dd')].map((d) => d.textContent)).toEqual([
			'the console on its server · 6 Dec 2026 15:00 India time',
			'2,148,310 rows · 3 agents · 214 alerts · 1,912 activity lines',
			'yes',
		]);
		expect(t.el.textContent).toContain('This console holds newer figures than the copy for');
		expect(t.el.querySelector('.mono')?.textContent).toBe('staging/mac-test');
		expect(t.el.textContent).toContain('(here 10:02, in the copy 09:30).');
		typePin(t.el);
		t.render();
		expect(t.button('Bring it in · PIN').disabled).toBe(true);
		const tick = t.el.querySelector('[role="checkbox"]') as HTMLElement;
		tick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		t.render();
		expect(tick.getAttribute('aria-checked')).toBe('true');
		tick.click();
		tick.click();
		t.render();
		expect(t.button('Bring it in · PIN').disabled).toBe(false);
		t.submit();
		await settle(t, 'This console takes the agents’ frames now.');
		expect(api['moveInFinish']).toHaveBeenCalledWith('in-20261206-1', '135790', true);
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Copy brought in');
		expect(t.el.textContent).toContain('Copy checked: whole, the same version, from the console on its server.');
		expect(t.el.textContent).toContain('before-20261206-093140.db');
		expect(t.el.textContent).toContain('Brought in: 2,148,310 rows.');
		expect(t.el.textContent).toContain('Waiting for console.sahatextile.com to reach this Mac:');
		expect(t.el.textContent).toContain('pnpm console:tunnel start');
		const undo = vi.fn();
		const closed = vi.fn();
		t.f.componentRef.instance.undo.subscribe(undo);
		t.f.componentRef.instance.closed.subscribe(closed);
		t.button('Undo · PIN').click();
		t.button('Done').click();
		expect(undo).toHaveBeenCalled();
		expect(closed).toHaveBeenCalled();
	});

	it('ticks the last step when the address reaches this console, and needs no tick without newer figures', async () => {
		api['moveInCheck'] = vi.fn(async () => ({ ...FACTS, runsOn: null, newer: [] }));
		const t = make(BringInDialog, {
			status: status({ runsOn: 'server' }),
			address: ADDRESS,
			page: 'https://console.sahatextile.com',
		});
		const dialog = t.c as unknown as BringInDialog;
		await dialog.chosen(file());
		t.render();
		expect(t.el.querySelector('[role="checkbox"]')).toBeNull();
		expect(t.el.querySelector('dd')?.textContent).toContain('another console');
		typePin(t.el);
		t.render();
		t.submit();
		await settle(t, 'console.sahatextile.com reaches this server.');
		// Where the address is not known here, the last step names it plainly.
		const unknown = make(BringInDialog, { status: status() });
		await (unknown.c as unknown as BringInDialog).chosen(file());
		typePin(unknown.el);
		unknown.render();
		unknown.submit();
		await settle(unknown, 'Waiting for its address to reach this Mac:');
	});

	it('keeps Bring it in dimmed for a copy of another version, and shows what went wrong', async () => {
		api['moveInCheck'] = vi.fn(async () => ({ ...FACTS, version: 7, newer: [] }));
		const t = make(BringInDialog, { status: status() }, true);
		const dialog = t.c as unknown as BringInDialog;
		await dialog.chosen(file());
		typePin(t.el);
		t.render();
		expect(t.el.textContent).toContain('no (the copy 7, this console 8): update both to the same release first');
		expect(t.button('Bring it in · PIN').disabled).toBe(true);
		// Pressed anyway (Enter in a box): nothing is sent.
		t.submit();
		expect(api['moveInFinish']).not.toHaveBeenCalled();
		api['moveInCheck'] = vi.fn(async () => {
			throw new Error('That file is not a copy made by Move the console.');
		});
		await dialog.chosen(file());
		await settle(t, 'That file is not a copy made by Move the console.');
	});

	it('says how far the copy is while it is sent, stops when closed, and shows a refused PIN', async () => {
		const part = later<unknown>();
		api['moveInPart'] = vi.fn(() => part.promise);
		const t = make(BringInDialog, { status: status() });
		const dialog = t.c as unknown as BringInDialog;
		const sending = dialog.chosen(file());
		await settle(t, 'Sending the copy here: part 1 of 1 · 0%');
		part.settle({});
		await sending;
		api['moveInPart'] = vi.fn(async () => ({}));
		api['moveInFinish'] = vi.fn(async () => {
			throw new Error('That PIN is wrong.');
		});
		api['moveInCheck'] = vi.fn(async () => ({ ...FACTS, newer: [] }));
		await dialog.chosen(file());
		typePin(t.el);
		t.render();
		t.submit();
		await settle(t, 'That PIN is wrong.');
		const closed = vi.fn();
		t.f.componentRef.instance.closed.subscribe(closed);
		t.button('Cancel').click();
		expect(closed).toHaveBeenCalled();
		// Closed while a copy is still being read on this device: no word about it.
		const reading = later<string>();
		vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
			void reading.promise.then(() => this.onload?.(new ProgressEvent('load') as ProgressEvent<FileReader>));
		});
		const stopped = dialog.chosen(file());
		t.f.destroy();
		reading.settle('');
		await stopped;
		expect(api['moveInStart']).toHaveBeenCalledTimes(3);
	});
});

describe('Take it back and Undo the last copy', () => {
	it('takes the console back with the PIN', async () => {
		const t = make(MovePinDialog, { kind: 'take-back', status: status() });
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Take the console back');
		expect(t.el.textContent).toContain('on the console on its server afterwards');
		const closed = vi.fn();
		t.f.componentRef.instance.closed.subscribe(closed);
		t.submit();
		expect(api['moveTakeBack']).not.toHaveBeenCalled();
		typePin(t.el);
		t.render();
		t.submit();
		await vi.waitFor(() => expect(closed).toHaveBeenCalled());
		expect(api['moveTakeBack']).toHaveBeenCalledWith('135790');
	});

	it('undoes the last copy, and shows a refusal', async () => {
		const t = make(MovePinDialog, { kind: 'undo', status: status() }, true);
		expect(t.el.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Undo the last copy');
		expect(t.el.textContent).toContain('saved as before-20261206-093140.db');
		api['moveUndo'] = vi.fn(async () => {
			throw new Error('No data was saved before a copy came in.');
		});
		typePin(t.el);
		t.render();
		t.submit();
		await settle(t, 'No data was saved before a copy came in.');
		const none = make(MovePinDialog, { kind: 'undo', status: status({ lastIn: null }) });
		expect(none.el.textContent).toContain('saved as the saved file');
		typePin(none.el);
		none.render();
		none.submit();
		await vi.waitFor(() => expect(api['moveUndo']).toHaveBeenCalledWith('135790'));
		const closed = vi.fn();
		none.f.componentRef.instance.closed.subscribe(closed);
		none.button('Cancel').click();
		expect(closed).toHaveBeenCalled();
	});
});
