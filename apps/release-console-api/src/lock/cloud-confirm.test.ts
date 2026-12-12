import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type CallHandler, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CloudChangeController } from './cloud-change.controller.js';
import { CloudChangeInterceptor, CloudConfirm, TOKENS_PER_SESSION } from './cloud-confirm.js';
import type { CloudDescriber, Described } from './cloud-describe.js';
import { CLOUD_CHANGE } from './cloud-routes.js';
import { readServerEnv } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

/** The two steps of a cloud change on the console's server (round 7 Dec, part A): the token, its 5 s and its push. */

const P = '/api/projects/saha-textile/repos/saha-textile';
const EDIT = `${P}/products/dns/form/edit`;
const change: Described = {
	vendor: 'Cloudflare',
	rows: [{ label: 'Proxy', now: { text: 'proxied', chip: 'a' }, after: { text: 'DNS only', chip: 'm' } }],
	where: 'Cloudflare · zone sahatextile.com · Production',
	means: 'anyone can look up the origin',
	named: 'ftp.sahatextile.com: proxy off',
	generic: 'A DNS record was changed from another device.',
	project: 'saha-textile',
	repo: 'saha-textile',
};

let store: ConsoleStore;
beforeEach(() => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-cloud-'));
	store = new ConsoleStore();
});
afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	vi.restoreAllMocks();
});

function confirmOn(
	mode: 'server' | 'mac' = 'server',
	over: { applies?: boolean; device?: string | null; proven?: boolean } = {},
) {
	const describer = {
		applies: vi.fn(() => over.applies ?? true),
		describe: vi.fn(async () => change),
	};
	const device = over.device === undefined ? 'mac-1' : over.device;
	const lock = {
		deviceOf: vi.fn(() => device),
		provenDeviceOf: vi.fn(() => (over.proven === false ? null : device)),
	};
	const devices = { get: vi.fn((id: string) => (id === 'mac-1' ? { name: 'MacBook Pro' } : null)) };
	const push = { changeMade: vi.fn(async (_c: unknown, _d: unknown, _p: unknown) => 2) };
	const confirm = new CloudConfirm(
		readServerEnv({ CONSOLE_MODE: mode }),
		lock as never,
		devices as never,
		describer as unknown as CloudDescriber,
		push as never,
		store,
	);
	return { confirm, describer, lock, devices, push };
}
const headers = (token?: string | string[]) => ({
	'x-console-session': 's1',
	host: 'console.sahatextile.com',
	...(token ? { 'x-console-confirm': token } : {}),
});
const body = { id: 'rec-1', values: { proxied: false } };
const ask = (c: CloudConfirm, b: unknown = { method: 'POST', path: EDIT, body }) =>
	c.preview('s1', { headers: { host: 'console.sahatextile.com' } }, b);

describe('on the Mac', () => {
	it('asks nothing and waits for nothing (Q1 A)', async () => {
		const { confirm } = confirmOn('mac');
		expect(confirm.on()).toBe(false);
		expect(confirm.needs('POST', EDIT)).toBe(false);
		expect(await ask(confirm)).toEqual({ applies: false });
		await expect(ask(confirm, { method: 'GET', path: EDIT })).rejects.toMatchObject({ status: 400 });
	});
});

describe('on the console’s server', () => {
	it('shows what changes with a token it takes only after 5 seconds, from this device', async () => {
		const { confirm } = confirmOn();
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now);
		const told = await ask(confirm);
		expect(told).toMatchObject({
			applies: true,
			waitMs: 5000,
			rows: change.rows,
			where: change.where,
			means: change.means,
			askedFrom: 'MacBook Pro · console.sahatextile.com',
		});
		const token = (told as { token: string }).token;
		const req = { method: 'POST', url: `${EDIT}?x=1`, headers: headers(token), body: { ...body, pin: '135790' } };
		expect(() => confirm.hold(req)).toThrow(expect.objectContaining({ status: 425 }));
		vi.spyOn(Date, 'now').mockReturnValue(now + 5000);
		const held = confirm.hold(req);
		expect(() => confirm.hold(req)).toThrow(expect.objectContaining({ status: 409 }));
		confirm.release(held);
		expect(confirm.hold(req)).toBe(held);
	});

	it('refuses a missing or unknown token, and one given for another change', async () => {
		const { confirm } = confirmOn();
		const token = ((await ask(confirm)) as { token: string }).token;
		const now = Date.now() + 5000;
		vi.spyOn(Date, 'now').mockReturnValue(now);
		const base = { method: 'POST', url: EDIT, headers: headers(token), body };
		expect(() => confirm.hold({ ...base, headers: headers() })).toThrow(expect.objectContaining({ status: 428 }));
		expect(() => confirm.hold({ ...base, headers: headers('f'.repeat(64)) })).toThrow(
			expect.objectContaining({ status: 428 }),
		);
		for (const other of [
			{ headers: { ...headers(token), 'x-console-session': 's2' } },
			{ method: 'PUT' },
			{ url: `${P}/products/dns/form/add` },
			{ body: { ...body, values: { proxied: true } } },
		])
			expect(() => confirm.hold({ ...base, ...other })).toThrow(expect.objectContaining({ status: 403 }));
		// The token travels as one header; a repeated header counts its first value.
		expect(confirm.hold({ ...base, headers: headers([token, 'x']) }).token).toBe(token);
	});

	it('lets a token lapse after 10 minutes, and keeps only 20 waiting per session', async () => {
		const { confirm } = confirmOn('server', { device: null });
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now);
		const first = (await ask(confirm)) as { token: string; askedFrom: string };
		expect(first.askedFrom).toBe('a browser not listed in Devices · console.sahatextile.com');
		vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000 + 1);
		const late = { method: 'POST', url: EDIT, headers: headers(first.token), body };
		expect(() => confirm.hold(late)).toThrow(expect.objectContaining({ status: 428 }));
		expect(() => confirm.hold(late)).toThrow(/open it again/);
		const other = (i: number) => ({ method: 'POST', path: `${P}/products/dns${i}/form/edit`, body });
		for (let i = 0; i < TOKENS_PER_SESSION; i++) await ask(confirm, other(i));
		await expect(ask(confirm, other(99))).rejects.toMatchObject({ status: 429 });
	});

	it('drops a dialog’s older token when it asks again for the same change, so edits never reach the cap (R5 F9)', async () => {
		const { confirm } = confirmOn();
		const tokens = (confirm as unknown as { tokens: Map<string, { path: string }> }).tokens;
		let last = '';
		for (let i = 0; i < TOKENS_PER_SESSION + 5; i++)
			last = (
				(await ask(confirm, { method: 'POST', path: EDIT, body: { id: 'r', values: { n: i } } })) as {
					token: string;
				}
			).token;
		expect([...tokens.keys()]).toEqual([last]);
		// A token being sent is kept: the dialog is not asking again then.
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now + 6000);
		confirm.hold({
			method: 'POST',
			url: EDIT,
			headers: headers(last),
			body: { id: 'r', values: { n: TOKENS_PER_SESSION + 4 } },
		});
		await ask(confirm);
		expect(tokens.size).toBe(2);
	});

	it('forgets lapsed tokens except one being sent', async () => {
		const { confirm } = confirmOn();
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now);
		const sending = ((await ask(confirm)) as { token: string }).token;
		const ADD = `${P}/products/dns/form/add`;
		const idle = ((await ask(confirm, { method: 'POST', path: ADD, body })) as { token: string }).token;
		vi.spyOn(Date, 'now').mockReturnValue(now + 6000);
		confirm.hold({ method: 'POST', url: EDIT, headers: headers(sending), body });
		vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
		await ask(confirm, { method: 'POST', path: `${P}/products/dns/form/destroy`, body });
		const tokens = (confirm as unknown as { tokens: Map<string, unknown> }).tokens;
		expect(tokens.has(sending)).toBe(true);
		expect(tokens.has(idle)).toBe(false);
	});

	it('names the console it was asked from only by a plain host name', async () => {
		const { confirm } = confirmOn('server', { device: 'gone' });
		const from = (host: unknown) =>
			confirm
				.preview('s1', { headers: { host } as never }, { method: 'POST', path: EDIT, body })
				.then((t) => (t as { askedFrom: string }).askedFrom);
		expect(await from('evil<script>')).toBe('a browser not listed in Devices · this console');
		expect(await from(undefined)).toBe('a browser not listed in Devices · this console');
		expect(await from(['127.0.0.1:4857'])).toBe('a browser not listed in Devices · 127.0.0.1:4857');
		const told = (headers: Record<string, unknown>) =>
			confirm
				.preview('s1', { headers: headers as never }, { method: 'POST', path: EDIT, body })
				.then((t) => t as { askedFrom: string; title: string | null });
		// The page's own address, as the browser shows it, before the API's.
		expect((await told({ origin: 'https://console.sahatextile.com', host: '127.0.0.1:4857' })).askedFrom).toBe(
			'a browser not listed in Devices · console.sahatextile.com',
		);
		expect((await told({ origin: 'null', host: 'console.sahatextile.com' })).askedFrom).toBe(
			'a browser not listed in Devices · console.sahatextile.com',
		);
		expect((await told({})).title).toBeNull();
	});

	it('leaves out what its describer leaves out (a pull request’s merge), and fails closed on an unknown route', async () => {
		// Owner msg 64, "Cover them all": deploy starts, rollbacks, pipelines and variables wait now (review R5 F3); a
		// merge changes no server until a deploy is started, so it stays out.
		const MERGE = `${P}/products/pulls/form/merge`;
		const { confirm, describer } = confirmOn('server', { applies: false });
		expect(await ask(confirm, { method: 'POST', path: MERGE, body })).toEqual({ applies: false });
		expect(confirm.needs('POST', MERGE)).toBe(false);
		expect(describer.applies).toHaveBeenCalledWith({
			kind: 'product',
			params: ['saha-textile', 'saha-textile', 'pulls', 'merge'],
		});
		expect(confirm.needs('POST', '/api/unknown')).toBe(true);
		await expect(ask(confirm, { method: 'POST', path: '/api/unknown', body: {} })).rejects.toMatchObject({
			status: 400,
		});
	});

	it('once done: spends the token, records the device, pushes to the others', async () => {
		const { confirm, push, describer } = confirmOn();
		describer.describe.mockResolvedValueOnce({ ...change, title: 'Save record · ftp.sahatextile.com' } as never);
		expect(((await ask(confirm)) as { title: string }).title).toBe('Save record · ftp.sahatextile.com');
		const token = ((await ask(confirm)) as { token: string }).token;
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
		const held = confirm.hold({ method: 'POST', url: EDIT, headers: headers(token), body });
		confirm.done(held);
		expect(store.auditEntries(null, 5)[0]).toMatchObject({
			action: 'cloud-change',
			detail: 'Cloudflare · ftp.sahatextile.com: proxy off · from MacBook Pro',
		});
		expect(push.changeMade).toHaveBeenCalledWith(
			{
				vendor: 'Cloudflare',
				generic: change.generic,
				named: change.named,
				url: '/p/saha-textile/r/saha-textile/audit',
			},
			'mac-1',
			'mac-1',
		);
		expect(() => confirm.hold({ method: 'POST', url: EDIT, headers: headers(token), body })).toThrow(
			expect.objectContaining({ status: 428 }),
		);
	});

	it('leaves out of the push only a device its passkey proved; one a PIN browser said it is hears too (R5 F12)', async () => {
		const { confirm, push } = confirmOn('server', { proven: false });
		const token = ((await ask(confirm)) as { token: string }).token;
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
		confirm.done(confirm.hold({ method: 'POST', url: EDIT, headers: headers(token), body }));
		expect(push.changeMade.mock.calls[0]?.slice(1)).toEqual(['mac-1', null]);
		expect(store.auditEntries(null, 1)[0]?.detail).toBe(
			'Cloudflare · ftp.sahatextile.com: proxy off · from MacBook Pro (said by a PIN browser, not proven by its passkey)',
		);
	});

	it('pushes a project-wide change to the console’s start page, even when the push fails', async () => {
		const { confirm, push, describer } = confirmOn('server', { device: null });
		describer.describe.mockResolvedValueOnce({ ...change, repo: null });
		push.changeMade.mockRejectedValueOnce(new Error('offline'));
		const token = ((await ask(confirm)) as { token: string }).token;
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
		confirm.done(confirm.hold({ method: 'POST', url: EDIT, headers: headers(token), body }));
		expect(push.changeMade.mock.calls[0]?.[0]).toMatchObject({ url: '/' });
		expect(store.auditEntries(null, 1)[0]?.detail).toContain('from a browser not listed in Devices');
		await Promise.resolve();
	});
});

describe('the interceptor around a marked route', () => {
	const context = (marked: boolean, req: object) => {
		const handler = () => undefined;
		if (marked) Reflect.defineMetadata(CLOUD_CHANGE, true, handler);
		return {
			getHandler: () => handler,
			switchToHttp: () => ({ getRequest: () => req }),
		} as unknown as ExecutionContext;
	};
	const next = (result: 'ok' | 'fail'): CallHandler => ({
		handle: () => (result === 'ok' ? of('answer') : throwError(() => new Error('wrong PIN'))),
	});

	it('runs an unmarked route, and a marked one where nothing waits, as before', async () => {
		const confirm = { needs: vi.fn(() => false), hold: vi.fn() };
		const i = new CloudChangeInterceptor(new Reflector(), confirm as never);
		expect(await lastValueFrom(i.intercept(context(false, {}), next('ok')))).toBe('answer');
		expect(await lastValueFrom(i.intercept(context(true, { method: 'POST', url: `${EDIT}?a` }), next('ok')))).toBe(
			'answer',
		);
		expect(confirm.needs).toHaveBeenCalledWith('POST', EDIT);
		expect(confirm.hold).not.toHaveBeenCalled();
	});

	it('takes the token first; spends it when the route answers, keeps it when the route refuses', async () => {
		const held = { token: 't' };
		const confirm = { needs: () => true, hold: vi.fn(() => held), done: vi.fn(), release: vi.fn() };
		const i = new CloudChangeInterceptor(new Reflector(), confirm as never);
		const req = { method: 'POST', url: EDIT };
		expect(await lastValueFrom(i.intercept(context(true, req), next('ok')))).toBe('answer');
		expect(confirm.done).toHaveBeenCalledWith(held);
		await expect(lastValueFrom(i.intercept(context(true, req), next('fail')))).rejects.toThrow('wrong PIN');
		expect(confirm.release).toHaveBeenCalledWith(held);
	});
});

describe('the preview route', () => {
	it('hands the session, the request’s headers and its body to the safeguard', async () => {
		const confirm = { preview: vi.fn(async () => ({ applies: false })) };
		const c = new CloudChangeController(confirm as never);
		const req = { headers: { 'x-console-session': 's1', host: 'h' } };
		expect(await c.preview(req, { method: 'POST', path: EDIT })).toEqual({ applies: false });
		expect(confirm.preview).toHaveBeenCalledWith('s1', req, { method: 'POST', path: EDIT });
	});
});
