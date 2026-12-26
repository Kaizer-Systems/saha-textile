import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { ConsoleMoveCard, type MoveDialog } from './move-card';
import { ConsoleApi } from '../data/console-api';
import { Viewport } from '../kit/viewport';

import type { ConsoleMoveStatus, MoveCopy } from '@saha-textile/release-console-contracts';

const SINCE = new Date('2026-12-06T09:31:00+05:30').toISOString();
const COPY: MoveCopy = {
	id: 'copy-20261206-093012-abc123',
	at: SINCE,
	bytes: 212_000_000,
	sha256: 'a'.repeat(64),
	parts: 9,
	partBytes: 24 * 1024 * 1024,
	tables: {},
	agents: {},
};
const status = (over: Partial<ConsoleMoveStatus> = {}): ConsoleMoveStatus => ({
	consoleId: 'c-mac',
	state: 'active',
	since: SINCE,
	readsFleetFromServer: false,
	runsOn: 'mac',
	bytes: 210_000_000,
	copy: null,
	lastIn: { at: SINCE, from: 'c-server', fromRunsOn: 'server', before: 'before-x.db', tables: {} },
	agents: [{ environment: 'staging', server: 'mac-test', lastAt: SINCE }],
	...over,
});

interface Card {
	dialog: { set(d: MoveDialog): void; (): MoveDialog };
}

function draw(opts: { phone?: boolean; status?: ConsoleMoveStatus | Error; addressPending?: boolean } = {}) {
	const api = {
		moveStatus: vi.fn(async () => {
			if (opts.status instanceof Error) throw opts.status;
			return opts.status ?? status();
		}),
		moveAddress: vi.fn(() =>
			opts.addressPending
				? new Promise(() => undefined)
				: Promise.resolve({ url: 'https://console.sahatextile.com', reaches: 'here', other: null }),
		),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true), url: '/console/settings' } },
		],
	});
	TestBed.inject(Viewport).phone.set(!!opts.phone);
	const f = TestBed.createComponent(ConsoleMoveCard);
	f.detectChanges();
	const render = () => {
		f.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	return { f, c: f.componentInstance as unknown as Card, el: f.nativeElement as HTMLElement, render, api };
}
const settled = async (t: ReturnType<typeof draw>, words: string) => {
	await vi.waitFor(() => {
		t.render();
		expect(t.el.textContent).toContain(words);
	});
};
const buttons = (el: HTMLElement) => [...el.querySelectorAll('button')].map((b) => b.textContent?.trim());
const dialogTitle = (el: HTMLElement) => el.querySelector('[role="dialog"]')?.getAttribute('aria-label');

describe('Console settings › Where the console runs', () => {
	it('draws D1 on a desktop: green chip, the rows, the note and three buttons', async () => {
		const t = draw();
		expect(t.el.textContent).toContain('Reading where the console runs…');
		await settled(t, 'takes the agents');
		expect(t.el.querySelector('.card .ch')?.textContent).toContain('Where the console runs');
		expect(t.el.querySelector('.chipg.g')?.textContent?.trim()).toBe('takes the agents');
		expect([...t.el.querySelectorAll('dt')].map((d) => d.textContent)).toEqual([
			'Runs on',
			'Holds the data',
			'Its address',
			'The agents',
			'The console on its server',
		]);
		expect(t.el.querySelector('.card .row')).not.toBeNull();
		expect(buttons(t.el)).toEqual(['Move to its server…', 'Bring a copy in…', 'Undo the last copy…']);
		expect(t.el.querySelector('.btn.p')?.textContent?.trim()).toBe('Move to its server…');
		// Each button opens its dialog.
		(t.el.querySelector('.btn.p') as HTMLButtonElement).click();
		t.render();
		expect(dialogTitle(t.el)).toBe('Move the console to its server');
		t.c.dialog.set('in');
		t.render();
		expect(dialogTitle(t.el)).toBe('Bring a copy in');
		t.c.dialog.set('undo');
		t.render();
		expect(dialogTitle(t.el)).toBe('Undo the last copy');
		(t.el.querySelector('[role="dialog"] .btn:not(.p)') as HTMLButtonElement).click();
		t.render();
		expect(t.el.querySelector('[role="dialog"]')).toBeNull();
	});

	it('dims Move on a Mac that reads Fleet from the server, with the reason', async () => {
		const t = draw({ status: status({ readsFleetFromServer: true, lastIn: null }) });
		await settled(t, 'CONSOLE_FLEET_URL');
		const move = t.el.querySelector('.btn.p') as HTMLButtonElement;
		expect(move.disabled).toBe(true);
		expect(buttons(t.el)).toEqual(['Move to its server…', 'Bring a copy in…']);
	});

	it('draws D4: the amber banner with Take it back, the amber card, Bring a copy in and Save the copy again', async () => {
		const t = draw({ status: status({ state: 'moved-out', copy: COPY }) });
		await settled(t, 'handed over');
		expect(t.el.querySelector('.card.hot')).not.toBeNull();
		expect(t.el.querySelector('.chipg.a')?.textContent?.trim()).toBe('handed over');
		expect(t.el.textContent).toContain('This console handed its data over on 6 Dec 2026 09:31');
		expect(buttons(t.el)).toEqual(['Take it back · PIN', 'Bring a copy in…', 'Save the copy again']);
		(t.el.querySelector('[k-act]') as HTMLButtonElement).click();
		t.render();
		expect(dialogTitle(t.el)).toBe('Take the console back');
		t.c.dialog.set('again');
		t.render();
		expect(dialogTitle(t.el)).toBe('Handing the console over');
		t.c.dialog.set(null);
		t.render();
	});

	it('on the server, offers the move to the Mac; once the copy is gone, only Bring a copy in', async () => {
		const t = draw({ status: status({ runsOn: 'server', lastIn: null }) });
		await settled(t, 'Runs onthis server');
		expect(buttons(t.el)).toEqual(['Move to the Mac…', 'Bring a copy in…']);
		const out = draw({ status: status({ state: 'moved-out', copy: null }) });
		await settled(out, 'handed over');
		expect(buttons(out.el)).toEqual(['Take it back · PIN', 'Bring a copy in…']);
	});

	it('draws P-a and P-c on the phone: the heading, the card, full-width buttons under it', async () => {
		const t = draw({ phone: true });
		await settled(t, 'takes the agents');
		expect(t.el.querySelector('.pgh')?.textContent).toContain('Where the console runs');
		expect(t.el.querySelector('.pcard .row')).toBeNull();
		expect(
			[...t.el.querySelectorAll('button')].every((b) => (b as HTMLElement).style.justifyContent === 'center'),
		).toBe(true);
		const out = draw({ phone: true, status: status({ state: 'moved-out', copy: COPY }) });
		await settled(out, 'handed over');
		expect(out.el.querySelector('.pcard')?.textContent).toContain('This console handed its data over');
	});

	it('draws the card before its address has answered', async () => {
		const t = draw({ addressPending: true, status: status({ lastIn: null }) });
		await settled(t, 'takes the agents');
		expect([...t.el.querySelectorAll('dt')].map((d) => d.textContent)).toEqual([
			'Runs on',
			'Holds the data',
			'The agents',
		]);
	});

	it('says so when the console API does not answer', async () => {
		const t = draw({ status: new Error('down') });
		await settled(t, 'The console API is not answering.');
	});
});
