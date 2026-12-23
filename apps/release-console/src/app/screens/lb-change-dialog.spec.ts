import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type LbChange, LbChangeDialog } from './lb-change-dialog';
import { ServerActionFlow } from './server-action-flow';
import { FOLLOW_MS, READ_TRIES } from './server-restart';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { Viewport } from '../kit/viewport';

import type { ServerRestartRun } from '@saha-textile/release-console-contracts';

/** Dialogs 1 and 2 of the droplet brief's Part 6, and the flow that starts, follows and approves their workflow. */
const run = (over: Partial<ServerRestartRun> = {}): ServerRestartRun => ({
	id: 9,
	url: 'https://github.com/o/r/actions/runs/9',
	status: 'in_progress',
	conclusion: null,
	createdAt: '2026-12-16T10:00:05Z',
	waiting: [],
	job: null,
	failure: null,
	...over,
});
const WAITING = run({ status: 'waiting', waiting: [41] });
const DONE = run({ status: 'completed', conclusion: 'success' });
const ID = 'd'.repeat(22);
let modeNow = 'mac';
const PREVIEW = {
	applies: true,
	token: 'a'.repeat(64),
	waitMs: 0,
	rows: [
		{
			label: 'storefront-2',
			now: { text: 'taking traffic', chip: 'g' },
			after: { text: 'out of traffic', chip: 'a' },
		},
	],
	phoneRows: [{ label: 'this copy', now: { text: 'in', chip: 'g' }, after: { text: 'out', chip: 'a' } }],
	where: 'Nginx on saha-textile-production (edge-1), a graceful reload',
	means: 'No visitor is cut off and nothing restarts.',
	askedFrom: 'MacBook Pro · console.sahatextile.com',
	title: null,
};

function draw(change: LbChange, views: (ServerRestartRun | null)[], phone = false, passkey = false) {
	localStorage.clear();
	if (passkey)
		localStorage.setItem('release-console-device', JSON.stringify({ id: ID, passkey: true, word: 'Face ID' }));
	const api = {
		startServerChange: vi.fn(async () => ({ request: '0123456789ab' })),
		serverChange: vi.fn(async () => ({ run: views.length > 1 ? (views.shift() ?? null) : (views[0] ?? null) })),
		reviewServerChange: vi.fn(async () => ({ ok: true })),
		consoleMode: vi.fn(async () => ({ mode: modeNow, helper: true })),
		cloudChange: vi.fn(async () => PREVIEW),
		checkOptions: vi.fn(async () => ({
			ticket: 't'.repeat(20),
			options: {
				challenge: 'AQ',
				rpId: 'localhost',
				timeout: 1,
				userVerification: 'required',
				allowCredentials: [],
			},
		})),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: ConsoleApi, useValue: api },
			{ provide: ConsoleContext, useValue: { projectId: () => 'p1', repoId: () => 'r1' } },
		],
	});
	TestBed.inject(Viewport).phone.set(phone);
	const f = TestBed.createComponent(LbChangeDialog);
	f.componentRef.setInput('change', change);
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
const COPY: LbChange = {
	kind: 'copy',
	direction: 'out',
	environment: 'production',
	server: 'saha-textile-production',
	copy: 'saha-textile-storefront-2',
};
const SERVER: LbChange = {
	kind: 'server',
	direction: 'out',
	environment: 'production',
	server: 'saha-textile-production-2',
	warn: 'Afterwards only saha-textile-production takes visitors.',
};

afterEach(() => {
	vi.useRealTimers();
	localStorage.clear();
	modeNow = 'mac';
});

describe('taking a copy out of traffic, or a server out of the rotation (Part 6, dialogs 1 and 2)', () => {
	it('dialog 1 on a desktop: the words, the PIN, Take out, then production waits and the PIN approves it', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const t = draw(COPY, [null, WAITING, DONE]);
		expect(t.el.querySelector('.card .ch')?.textContent?.trim()).toBe(
			'Take storefront-2 out of traffic on saha-textile-production',
		);
		expect(t.el.textContent).toContain('storefront-2 gets no new requests.');
		expect(t.el.textContent).toContain(
			'Production: after your PIN it waits for your approval on GitHub, like a restart.',
		);
		const submit = () => t.el.querySelector('button.btn.d') as HTMLButtonElement;
		expect(submit().textContent?.trim()).toBe('Take out');
		t.type('135790');
		submit().click();
		await vi.waitFor(() =>
			expect(t.api.startServerChange).toHaveBeenCalledWith('p1', 'r1', 'production', 'balancing/traffic', {
				server: 'saha-textile-production',
				direction: 'out',
				copy: 'saha-textile-storefront-2',
				pin: '135790',
			}),
		);
		t.render();
		expect(submit().textContent?.trim()).toBe('Working…');
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		t.render();
		expect(t.el.querySelector('.xpill.tv')?.textContent).toBe('APPROVAL');
		expect(t.el.textContent).toContain('production · storefront-2 out of traffic');
		expect(submit().textContent?.trim()).toBe('Approve');
		t.type('135790');
		submit().click();
		await vi.waitFor(() =>
			expect(t.api.reviewServerChange).toHaveBeenCalledWith('p1', 'r1', 'production', 'balancing/traffic', {
				server: 'saha-textile-production',
				direction: 'out',
				copy: 'saha-textile-storefront-2',
				pin: '135790',
				runId: 9,
				approve: true,
				request: '0123456789ab',
			}),
		);
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		await vi.waitFor(() => expect(t.closed).toHaveBeenCalled());
		// Cancel closes it.
		const again = draw(COPY, [null]);
		(again.el.querySelector('button.btn:not(.d)') as HTMLButtonElement).click();
		expect(again.closed).toHaveBeenCalled();
	});

	it('dialog 2 on the console’s server: what changes, the one-left warning, then a refused check and a failed run', async () => {
		modeNow = 'server';
		const t = draw(SERVER, [
			run({
				status: 'completed',
				conclusion: 'failure',
				failure: 'the last address of admin.sahatextile.com stays',
			}),
		]);
		await vi.waitFor(() => {
			t.render();
			expect(t.el.querySelector('table.tb')).not.toBeNull();
		});
		expect(t.el.querySelector('.card .ch')?.textContent?.trim()).toBe(
			'Take saha-textile-production-2 out of the rotation',
		);
		expect(t.el.textContent).toContain(
			'Cloudflare stops sending saha-textile-production-2 new visitors within seconds.',
		);
		expect(t.el.querySelector('.xm.ta')?.textContent?.trim()).toBe(
			'Afterwards only saha-textile-production takes visitors.',
		);
		expect(t.el.textContent).toContain('Production: after your PIN it waits for your approval on GitHub.');
		expect(t.api.cloudChange).toHaveBeenCalledWith({
			method: 'POST',
			path: '/api/projects/p1/repos/r1/balancing/production/rotation',
			body: { server: 'saha-textile-production-2', direction: 'out' },
		});
		t.api.startServerChange.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		t.type('000000');
		(t.el.querySelector('button.btn.d') as HTMLButtonElement).click();
		await vi.waitFor(() => {
			t.render();
			expect(t.el.querySelector('.err')?.textContent).toBe('Wrong PIN or password.');
		});
		t.type('135790');
		(t.el.querySelector('button.btn.d') as HTMLButtonElement).click();
		await vi.waitFor(() => {
			t.render();
			expect(t.el.querySelector('.err')?.textContent).toBe('the last address of admin.sahatextile.com stays');
		});
		expect(t.el.querySelector('a.tc')?.getAttribute('href')).toBe('https://github.com/o/r/actions/runs/9');
		// Pressing again while nothing is typed does nothing.
		(t.el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
	});

	it('on a phone: the sheet with the short question, the phone’s rows, Face ID, and Escape or Cancel close it', async () => {
		modeNow = 'server';
		const t = draw({ ...COPY, direction: 'in' }, [null], true);
		const sheet = t.el.querySelector('form.xsheet') as HTMLElement;
		expect(sheet.getAttribute('style')).toContain('max-height: calc(88dvh / 1.41305)');
		expect(sheet.querySelector('b')?.textContent?.trim()).toBe('Put storefront-2 back in traffic?');
		expect(t.el.textContent).toContain('storefront-2 takes requests again once it passes 2 checks in a row.');
		await vi.waitFor(() => {
			t.render();
			expect(t.el.querySelector('table.tb td b')?.textContent).toBe('this copy');
		});
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		expect(t.closed).toHaveBeenCalledTimes(1);
		(t.el.querySelector('.xov') as HTMLElement).click();
		(sheet.querySelector('.xbtn') as HTMLElement).click();
		(sheet.querySelector('.xbtn') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		sheet.click();
		expect(t.closed).toHaveBeenCalledTimes(4);
		const out = draw(SERVER, [null], true);
		expect(out.el.querySelector('b')?.textContent?.trim()).toBe('Take production-2 out of the rotation?');
		const s = draw({ ...SERVER, direction: 'in', warn: null }, [null], true);
		expect(s.el.querySelector('b')?.textContent?.trim()).toBe('Put production-2 back in the rotation?');
		expect(s.el.textContent).toContain('Cloudflare sends saha-textile-production-2 visitors again within seconds');
		const desk = draw({ ...SERVER, direction: 'in' }, [null]);
		expect(desk.el.querySelector('.card .ch')?.textContent?.trim()).toBe(
			'Put saha-textile-production-2 back in the rotation',
		);
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
	});

	it('a worker’s words, staging going ahead after the check, and the phone with its passkey', async () => {
		const w = draw({ ...COPY, copy: 'saha-textile-worker-2', environment: 'staging' }, [null]);
		expect(w.el.querySelector('.card .ch')?.textContent?.trim()).toBe(
			'Take worker-2 out of jobs on saha-textile-production',
		);
		expect(w.el.textContent).toContain('worker-2 stops taking new jobs and finishes the one it has.');
		expect(w.el.textContent).toContain('staging: it goes ahead after your device check.');
		const back = draw({ ...COPY, copy: 'saha-textile-worker-2', direction: 'in' }, [null], true, true);
		expect(back.el.querySelector('b')?.textContent?.trim()).toBe('Put worker-2 back in jobs?');
		expect(back.el.textContent).toContain('worker-2 takes new jobs again.');
		expect(back.el.querySelector('.xauth')).not.toBeNull();
		const desk = draw({ ...COPY, copy: 'saha-textile-worker-2', direction: 'in' }, [null]);
		expect(desk.el.querySelector('.card .ch')?.textContent?.trim()).toBe(
			'Put worker-2 back in jobs on saha-textile-production',
		);
		// A copy whose name is not the stack's is named as given.
		const odd = draw({ kind: 'copy', direction: 'out', environment: 'production', server: 's' }, [null]);
		expect(odd.el.querySelector('.card .ch')?.textContent?.trim()).toBe('Take  out of traffic on s');
	});

	it('closing while the change runs stops following it', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const t = draw(COPY, [null]);
		t.type('135790');
		(t.el.querySelector('button.btn.d') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(t.api.startServerChange).toHaveBeenCalled());
		t.f.destroy();
		await vi.advanceTimersByTimeAsync(FOLLOW_MS * 4);
		expect(t.api.serverChange).not.toHaveBeenCalled();
	});
});

describe('the approval’s words for each change', () => {
	it('names a server’s and a copy’s change while it waits for you', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		for (const [change, words] of [
			[{ ...SERVER, direction: 'in' }, 'production · saha-textile-production-2 back in the rotation'],
			[SERVER, 'production · saha-textile-production-2 out of the rotation'],
			[{ ...COPY, direction: 'in', copy: 'saha-textile-worker-1' }, 'production · worker-1 back in jobs'],
		] as [LbChange, string][]) {
			const t = draw(change, [WAITING]);
			t.type('135790');
			(t.el.querySelector('button.btn.d') as HTMLButtonElement).click();
			await vi.waitFor(() => expect(t.api.startServerChange).toHaveBeenCalled());
			await vi.advanceTimersByTimeAsync(0);
			t.render();
			expect(t.el.textContent).toContain(words);
		}
	});
});

describe('the flow of a change that runs as a GitHub workflow', () => {
	const target = () => ({
		projectId: 'p1',
		repoId: 'r1',
		environment: 'production',
		change: 'scaling/scale' as const,
		fields: { server: 's', part: 'shop', copies: 3, why: 'Sale' },
	});

	it('starts, follows, retries failed reads waiting longer, and says when it cannot read the run', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const api = {
			startServerChange: vi.fn(async () => ({ request: '0123456789ab' })),
			serverChange: vi.fn(async () => Promise.reject(new Error('offline'))),
			reviewServerChange: vi.fn(async () => ({ ok: true })),
		};
		const done = vi.fn();
		const flow = new ServerActionFlow(api as never, target, done);
		expect(await flow.start('135790')).toBe(true);
		expect(api.serverChange).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(0);
		expect(api.serverChange).toHaveBeenCalledWith('p1', 'r1', 'production', 'scaling/scale', {
			server: 's',
			part: 'shop',
			copies: '3',
			why: 'Sale',
			request: '0123456789ab',
		});
		for (let i = 1; i < READ_TRIES; i++) await vi.advanceTimersByTimeAsync(30_000);
		expect(flow.state()).toBe('failed');
		expect(flow.message()).toContain('could not read this change on GitHub (offline)');
		// A failed run without its own words says so; a done one tells.
		api.serverChange.mockResolvedValue({ run: run({ status: 'completed', conclusion: 'failure' }) });
		const f2 = new ServerActionFlow(api as never, target, done, 'The scale');
		await f2.start('135790');
		await vi.advanceTimersByTimeAsync(0);
		expect(f2.message()).toBe('The scale did not finish on GitHub. Its run says why.');
		api.serverChange.mockResolvedValue({ run: DONE });
		const f3 = new ServerActionFlow(api as never, target, done);
		await f3.start('135790');
		await vi.advanceTimersByTimeAsync(0);
		expect(done).toHaveBeenCalled();
		expect(f3.runUrl()).toBe('https://github.com/o/r/actions/runs/9');
	});

	const apiOf = () => ({
		startServerChange: vi.fn(async () => ({ request: '0123456789ab' })),
		serverChange: vi.fn(async (): Promise<unknown> => ({ run: null })),
		reviewServerChange: vi.fn(async (): Promise<unknown> => ({ ok: true })),
	});

	it('refuses a second press while busy, and a start answered after it stopped follows nothing', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		let answer: (v: unknown) => void = () => undefined;
		const api = apiOf();
		api.startServerChange.mockImplementationOnce(() => new Promise((ok) => (answer = ok)) as never);
		const flow = new ServerActionFlow(api as never, target, vi.fn());
		const first = flow.start('135790');
		expect(await flow.start('135790')).toBe(false);
		flow.stop();
		answer({ request: '0123456789ab' });
		expect(await first).toBe(true);
		expect(flow.state()).toBeNull();
	});

	it('stopped while a read is due, failing or answering, counts nothing', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const due = apiOf();
		const g = new ServerActionFlow(due as never, target, vi.fn());
		await g.start('135790');
		g.stop();
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		expect(due.serverChange).not.toHaveBeenCalled();
		let fail: (e: unknown) => void = () => undefined;
		const failing = apiOf();
		failing.serverChange.mockImplementationOnce(() => new Promise((_ok, no) => (fail = no)));
		const h = new ServerActionFlow(failing as never, target, vi.fn());
		await h.start('135790');
		await vi.advanceTimersByTimeAsync(0);
		h.stop();
		fail(new Error('late'));
		await vi.advanceTimersByTimeAsync(0);
		expect(h.message()).toBe('');
		let late: (v: unknown) => void = () => undefined;
		const answering = apiOf();
		answering.serverChange.mockImplementationOnce(() => new Promise((ok) => (late = ok)));
		const k = new ServerActionFlow(answering as never, target, vi.fn());
		await k.start('135790');
		await vi.advanceTimersByTimeAsync(0);
		k.stop();
		late({ run: DONE });
		await vi.advanceTimersByTimeAsync(0);
		expect(k.run()).toBeNull();
	});

	it('a read chained behind one still on its way is dropped once a newer start came', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		let first: (v: unknown) => void = () => undefined;
		const api = apiOf();
		api.serverChange.mockImplementationOnce(() => new Promise((ok) => (first = ok)));
		const flow = new ServerActionFlow(api as never, target, vi.fn());
		expect(flow.runUrl()).toBeNull();
		await flow.start('135790');
		await vi.advanceTimersByTimeAsync(0);
		await flow.start('135790');
		await vi.advanceTimersByTimeAsync(0);
		flow.stop();
		first({ run: DONE });
		await vi.advanceTimersByTimeAsync(0);
		expect(api.serverChange).toHaveBeenCalledTimes(1);
		expect(flow.run()).toBeNull();
	});

	it('an approval answered after it stopped leaves it waiting', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const api = apiOf();
		api.serverChange.mockResolvedValue({ run: WAITING });
		const a = new ServerActionFlow(api as never, target, vi.fn());
		await a.start('135790');
		await vi.advanceTimersByTimeAsync(0);
		expect(a.waiting()).toBe(true);
		let approved: (v: unknown) => void = () => undefined;
		api.reviewServerChange.mockImplementationOnce(() => new Promise((ok) => (approved = ok)));
		const going = a.approve('135790');
		a.stop();
		approved({ ok: true });
		await going;
		expect(a.state()).toBe('waiting');
	});
});
