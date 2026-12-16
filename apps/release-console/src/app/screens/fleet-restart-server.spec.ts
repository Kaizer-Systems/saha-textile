import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FleetRestart } from './fleet-restart';
import { FOLLOW_MS } from './server-restart';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { Viewport } from '../kit/viewport';
import { PinBoxes } from '../shared/pin-boxes';

import type { ServerRestartRun } from '@saha-textile/release-console-contracts';

const ID = 'd'.repeat(22);
const TICKET = {
	ticket: 't'.repeat(20),
	options: {
		challenge: 'AQ',
		rpId: 'localhost',
		timeout: 1,
		userVerification: 'required' as const,
		allowCredentials: [],
	},
};
const SIGNED = {
	id: 'AQ',
	rawId: new Uint8Array([1]).buffer,
	response: {
		clientDataJSON: new Uint8Array([123, 125]).buffer,
		authenticatorData: new Uint8Array([1]).buffer,
		signature: new Uint8Array([2]).buffer,
		userHandle: null,
	},
};
const run = (over: Partial<ServerRestartRun> = {}): ServerRestartRun => ({
	id: 9,
	url: 'https://github.com/o/r/actions/runs/9',
	status: 'in_progress',
	conclusion: null,
	createdAt: '2026-12-07T10:00:05Z',
	waiting: [],
	job: null,
	failure: null,
	...over,
});
const WAITING = run({ status: 'waiting', waiting: [41] });
const DONE = run({ status: 'completed', conclusion: 'success' });

/** What the server's agents say (its containers' last restart, Q12 A). */
let agentsNow: unknown[] = [];
/** Where the console runs: on its server, a restart waits 5 seconds first (owner msg 62, part A). */
let modeNow = 'mac';
const PREVIEW = {
	applies: true,
	token: 'a'.repeat(64),
	waitMs: 5000,
	rows: [{ label: 'worker-1', now: { text: 'running', chip: 'g' }, after: { text: 'restarted', chip: 'a' } }],
	where: 'production · app-1',
	means: 'its jobs go back to the queue for a few seconds',
	askedFrom: 'MacBook Pro · console.sahatextile.com',
};

/** The Restart sheet (P10) or dialog for a container on a server: production's app-1. */
function draw(
	views: (ServerRestartRun | null)[],
	passkey: boolean,
	phone = true,
	ids: (string | null)[] = ['proj_1', 'shop'],
) {
	localStorage.clear();
	if (passkey)
		localStorage.setItem('release-console-device', JSON.stringify({ id: ID, passkey: true, word: 'Face ID' }));
	Object.defineProperty(navigator, 'credentials', { value: { get: vi.fn(async () => SIGNED) }, configurable: true });
	let code = 482_910;
	const api = {
		checkOptions: vi.fn(async () => TICKET),
		passkeyCheck: vi.fn(async () => String((code += 1))),
		restartContainer: vi.fn(async () => ({ ok: true })),
		restartOnServer: vi.fn(async () => ({ request: '0123456789ab' })),
		reviewServerRestart: vi.fn(async () => ({ ok: true })),
		serverRestart: vi.fn(async () => ({ run: views.length > 1 ? (views.shift() ?? null) : (views[0] ?? null) })),
		agents: vi.fn(async () => ({ everyMs: 2000, agents: agentsNow })),
		consoleMode: vi.fn(async () => ({ mode: modeNow, helper: true })),
		cloudChange: vi.fn(async () => PREVIEW),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: ConsoleApi, useValue: api },
			{ provide: ConsoleContext, useValue: { projectId: () => ids[0], repoId: () => ids[1] } },
		],
	});
	TestBed.inject(Viewport).phone.set(phone);
	const f = TestBed.createComponent(FleetRestart);
	f.componentRef.setInput('name', 'saha-textile-worker-1');
	f.componentRef.setInput('server', 'app-1');
	f.componentRef.setInput('host', { environment: 'production', server: 'app-1' });
	const closed = vi.fn();
	f.componentInstance.closed.subscribe(closed);
	const render = () => {
		f.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	render();
	const el = f.nativeElement as HTMLElement;
	const type = (pin: string) => {
		const first = el.querySelector('.pinbox input') as HTMLInputElement;
		first.value = pin;
		first.dispatchEvent(new Event('input'));
		render();
	};
	return { f, api, closed, el, render, type };
}

afterEach(() => {
	vi.useRealTimers();
	localStorage.clear();
	modeNow = 'mac';
});

describe('restarting a container on a server (owner, 7 Dec 2026)', () => {
	it('P10 with Face ID: the check starts the restart; production waits for you; a second check approves it', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const t = draw([WAITING, DONE], true);
		const sheet = t.el.querySelector('form.xsheet') as HTMLElement;
		// Drawn 1.41305 times, its height limit is divided by that, so the sheet stays inside the screen (16 Dec).
		expect(sheet.getAttribute('style')).toContain('zoom: 1.41305; max-height: calc(88dvh / 1.41305)');
		expect(sheet.querySelector('b')?.textContent?.trim()).toBe('Restart worker-1 on app-1?');
		(sheet.querySelector('.xauth') as HTMLElement).click();
		await vi.waitFor(() =>
			expect(t.api.restartOnServer).toHaveBeenCalledWith('proj_1', 'shop', 'production', {
				pin: '482911',
				server: 'app-1',
				part: 'worker-1',
			}),
		);
		await vi.waitFor(() => {
			t.render();
			expect(sheet.querySelector('.xpill.tv')?.textContent).toBe('APPROVAL');
		});
		expect(sheet.querySelector('.xp .xh')?.textContent).toContain('Waiting for you');
		expect(sheet.querySelector('.xp .xm')?.textContent?.trim()).toBe('production · worker-1 on app-1');
		expect(t.api.restartContainer).not.toHaveBeenCalled();
		(sheet.querySelector('.xauth') as HTMLElement).click();
		await vi.waitFor(() =>
			expect(t.api.reviewServerRestart).toHaveBeenCalledWith('proj_1', 'shop', 'production', {
				pin: '482912',
				runId: 9,
				approve: true,
				server: 'app-1',
				part: 'worker-1',
				request: '0123456789ab',
			}),
		);
		await vi.waitFor(() => expect(t.closed).toHaveBeenCalled());
		expect(t.api.serverRestart).toHaveBeenCalledTimes(2);
	});

	it('the dialog with the PIN: Restart, then Approve with the PIN typed again, and the server’s own words', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const t = draw([null, WAITING], false, false);
		const submit = () => t.el.querySelector('button.btn.d') as HTMLButtonElement;
		expect(submit().textContent?.trim()).toBe('Restart');
		t.type('135790');
		submit().click();
		await vi.waitFor(() => expect(t.api.restartOnServer).toHaveBeenCalled());
		t.render();
		// The run is not listed yet: it is starting.
		expect(submit().textContent?.trim()).toBe('Restarting…');
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		t.render();
		expect(t.el.querySelector('.xpill.tv')?.textContent).toBe('APPROVAL');
		expect(submit().textContent?.trim()).toBe('Approve');
		// The first check's digits never count for the approval.
		expect(submit().disabled).toBe(true);
		t.api.serverRestart.mockResolvedValue({
			run: run({ status: 'completed', conclusion: 'failure', failure: 'worker-1 did not come back ready.' }),
		});
		t.type('135790');
		submit().click();
		await vi.waitFor(() => expect(t.api.reviewServerRestart).toHaveBeenCalled());
		await vi.waitFor(() => {
			t.render();
			expect(t.el.querySelector('.err')?.textContent).toBe('worker-1 did not come back ready.');
		});
		expect(t.closed).not.toHaveBeenCalled();
		// A refused check says why, and asks again.
		t.api.restartOnServer.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		t.type('000000');
		submit().click();
		await vi.waitFor(() => {
			t.render();
			expect(t.el.querySelector('.err')?.textContent).toBe('Wrong PIN or password.');
		});
	});

	it('the PIN dialog: when GitHub lists the run late, “Waiting for you” frees the boxes and they take the keyboard', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const t = draw([null, WAITING], false, false);
		document.body.appendChild(t.el);
		const boxes = () => [...t.el.querySelectorAll<HTMLInputElement>('.pinbox input')];
		t.type('135790');
		(t.el.querySelector('button.btn.d') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(t.api.restartOnServer).toHaveBeenCalled());
		t.render();
		// The run is not listed yet: the boxes wait.
		expect(t.el.querySelector('.xpill.tv')).toBeNull();
		expect(boxes()[0]?.disabled).toBe(true);
		(document.activeElement as HTMLElement | null)?.blur();
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		t.render();
		t.render();
		expect(t.el.querySelector('.xpill.tv')?.textContent).toBe('APPROVAL');
		expect(boxes().every((b) => !b.disabled && b.value === '')).toBe(true);
		expect(document.activeElement).toBe(boxes()[0]);
		t.el.remove();
	});

	it('the Face ID sheet: when GitHub lists the run late, its check is offered again for the approval', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const t = draw([null, WAITING, DONE], true);
		const sheet = t.el.querySelector('form.xsheet') as HTMLElement;
		(sheet.querySelector('.xauth') as HTMLElement).click();
		await vi.waitFor(() => expect(t.api.restartOnServer).toHaveBeenCalled());
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		t.render();
		expect(sheet.querySelector('.xpill.tv')?.textContent).toBe('APPROVAL');
		// R3 #7: the approval's passkey request is fetched before the tap (Safari asks only straight from a tap).
		await vi.waitFor(() => expect(t.api.checkOptions).toHaveBeenCalledTimes(2));
		(sheet.querySelector('.xauth') as HTMLElement).click();
		await vi.waitFor(() =>
			expect(t.api.reviewServerRestart).toHaveBeenCalledWith(
				'proj_1',
				'shop',
				'production',
				expect.objectContaining({ pin: '482912', runId: 9 }),
			),
		);
		await vi.waitFor(() => expect(t.closed).toHaveBeenCalled());
	});

	it('says plainly that the shop pauses while a data service restarts, for how long its last restart took (Q12 A)', async () => {
		const t = draw([null], false, false);
		expect(t.el.textContent).toContain('Requests to it fail for a few seconds meanwhile.');
		t.f.componentRef.setInput('name', 'saha-textile-mongo-1');
		t.render();
		// No measure yet: the line without its seconds.
		expect(t.el.textContent).toContain('The shop pauses while mongo-1 restarts.');
		// Its server's agent measured its last restart (Docker's stop, start and health times): about 12 s.
		agentsNow = [
			{ environment: 'staging', server: 'app-1', frame: null },
			{
				environment: 'production',
				server: 'app-1',
				frame: { containers: [{ name: 'saha-textile-mongo-1', readyS: 12 }, { name: 'other' }] },
			},
		];
		const measured = draw([null], false, false);
		measured.f.componentRef.setInput('name', 'saha-textile-mongo-1');
		measured.render();
		await vi.waitFor(() => {
			measured.render();
			expect(measured.el.textContent).toContain('The shop pauses while mongo-1 restarts (about 12 s).');
		});
		agentsNow = [];
		const sheet = draw([null], true);
		sheet.f.componentRef.setInput('name', 'saha-textile-redis-1');
		sheet.render();
		expect(sheet.el.querySelector('.xm.tm')?.textContent).toContain('The shop pauses while redis-1 restarts.');
		// This Mac's own container: no agent to ask.
		const mac = draw([null], false, false);
		mac.f.componentRef.setInput('host', null);
		mac.f.componentRef.setInput('name', 'saha-textile-search');
		mac.render();
		expect(mac.el.textContent).toContain('The shop pauses while search restarts.');
	});

	it('R3 #1: closed during “Restarting…”, it asks GitHub nothing more and says nothing after', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const t = draw([DONE], false, false);
		let started: (v: { request: string }) => void = () => undefined;
		t.api.restartOnServer.mockReturnValueOnce(new Promise((ok) => (started = ok)));
		t.type('135790');
		(t.el.querySelector('button.btn.d') as HTMLButtonElement).click();
		t.render();
		expect((t.el.querySelector('button.btn.d') as HTMLButtonElement).textContent?.trim()).toBe('Restarting…');
		// The dialog closes before the check answers: nothing after, not even emptying boxes that are gone (NG0911).
		const thrown: unknown[] = [];
		const keep = (reason: unknown) => thrown.push(reason);
		process.on('unhandledRejection', keep);
		t.f.destroy();
		started({ request: '0123456789ab' });
		await vi.advanceTimersByTimeAsync(FOLLOW_MS * 10);
		await new Promise((done) => setImmediate(done));
		process.off('unhandledRejection', keep);
		expect(thrown).toEqual([]);
		expect(t.api.serverRestart).not.toHaveBeenCalled();
		expect(t.closed).not.toHaveBeenCalled();
	});

	it('R3 #4: a restart it can no longer read says so, with a link to its run', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const t = draw([run()], false, false);
		t.type('135790');
		(t.el.querySelector('button.btn.d') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(t.api.restartOnServer).toHaveBeenCalled());
		await vi.advanceTimersByTimeAsync(0);
		t.api.serverRestart.mockRejectedValue(new Error('GitHub answered 502.'));
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		t.render();
		expect(t.el.querySelector('.err')?.textContent).toContain('The console could not read this restart on GitHub');
		const link = t.el.querySelector('a.tc') as HTMLAnchorElement;
		expect(link.textContent?.trim()).toBe('Open the run on GitHub');
		expect(link.getAttribute('href')).toBe('https://github.com/o/r/actions/runs/9');
		// The boxes are free again for another try.
		expect((t.el.querySelector('.pinbox input') as HTMLInputElement).disabled).toBe(false);
	});

	it('NG0911: boxes that are gone are never emptied or focused again', () => {
		const t = draw([null], false, false);
		const pins = t.f.debugElement.query(By.directive(PinBoxes)).componentInstance as PinBoxes;
		const changed = vi.fn();
		pins.changed.subscribe(changed);
		t.f.destroy();
		expect(() => pins.clear()).not.toThrow();
		expect(changed).not.toHaveBeenCalled();
	});

	it('stops following when it closes', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		// Opened before the repository is known (a page still loading), it asks with empty ids; the API refuses those.
		const t = draw([null], false, false, [null, null]);
		t.type('135790');
		(t.el.querySelector('button.btn.d') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(t.api.serverRestart).toHaveBeenCalledTimes(1));
		expect(t.api.restartOnServer.mock.calls[0]?.slice(0, 2)).toEqual(['', '']);
		t.f.destroy();
		await vi.advanceTimersByTimeAsync(FOLLOW_MS * 3);
		expect(t.api.serverRestart).toHaveBeenCalledTimes(1);
	});
});

describe('the restart’s 5 seconds on the console’s server (owner msg 62, part A)', () => {
	it('shows what the restart changes, counts 5 seconds on its button, then the device check; its approval waits again', async () => {
		vi.useFakeTimers({
			toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
		});
		modeNow = 'server';
		const t = draw([WAITING], false, false);
		const path = '/api/projects/proj_1/repos/shop/server-restart/production';
		await vi.waitFor(() => {
			t.render();
			expect(t.api.cloudChange).toHaveBeenCalledWith({
				method: 'POST',
				path,
				body: { server: 'app-1', part: 'worker-1' },
			});
		});
		await vi.advanceTimersByTimeAsync(0);
		t.render();
		const button = () => t.el.querySelector('button.btn.d') as HTMLButtonElement;
		expect(button().textContent?.trim()).toBe('Restart · 5 s');
		expect(t.el.querySelector('table.tb td')?.textContent?.trim()).toBe('worker-1');
		t.type('135790');
		expect(button().disabled).toBe(true);
		// Pressed before its 5 seconds (Enter in the boxes): nothing is sent.
		t.el.querySelector('form')?.dispatchEvent(new Event('submit'));
		expect(t.api.restartOnServer).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(5000);
		t.render();
		expect(button().textContent?.trim()).toBe('Restart · PIN');
		expect(button().disabled).toBe(false);
		button().click();
		await vi.waitFor(() => expect(t.api.restartOnServer).toHaveBeenCalled());
		// GitHub waits for the owner: the approval names the run and the restart, and waits its own 5 seconds.
		await vi.waitFor(async () => {
			await vi.advanceTimersByTimeAsync(10);
			t.render();
			expect(t.api.cloudChange).toHaveBeenLastCalledWith({
				method: 'POST',
				path: `${path}/review`,
				body: { runId: 9, approve: true, server: 'app-1', part: 'worker-1', request: '0123456789ab' },
			});
		});
		await vi.advanceTimersByTimeAsync(0);
		t.render();
		expect(button().textContent?.trim()).toBe('Approve · 5 s');
		await vi.advanceTimersByTimeAsync(5000);
		t.render();
		expect(button().textContent?.trim()).toBe('Approve · PIN');
	});

	it('on the Mac nothing waits: the dialog is as it was', async () => {
		const t = draw([DONE], false, false);
		t.render();
		await Promise.resolve();
		t.render();
		expect(t.api.cloudChange).not.toHaveBeenCalled();
		expect((t.el.querySelector('button.btn.d') as HTMLButtonElement).textContent?.trim()).toBe('Restart');
		expect(t.el.querySelector('.xmeter')).toBeNull();
	});
});
