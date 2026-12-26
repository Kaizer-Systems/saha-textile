import 'reflect-metadata';

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccountCodes } from './account-codes.js';
import { AccountsController } from './accounts.controller.js';
import { AccountsService } from './accounts.service.js';
import { AccountsStore } from './accounts-store.js';
import { ASHA, ROHAN, jpegOf, setUpBy } from './person.fixture.js';
import { resetPin } from './reset-pin.js';
import { DeviceJoins } from '../devices/device-joins.js';
import { DeviceJoinsController } from '../devices/device-joins.controller.js';
import { DevicesController } from '../devices/devices.controller.js';
import { DevicesService } from '../devices/devices.service.js';
import { DevicesStore } from '../devices/devices-store.js';
import { LockController } from '../lock/lock.controller.js';
import { LockService } from '../lock/lock.service.js';
import { SessionGuard } from '../lock/session.guard.js';
import { WhoInterceptor } from '../lock/who.interceptor.js';
import { PushService } from '../push/push.service.js';
import { AccessCheck } from '../server-mode/access-check.js';
import { PublicAddress } from '../server-mode/public-address.js';
import { ServerSettings, readServerEnv } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

import type { AccountCode, AccountInvite, AccountRow, Me, UnlockAnswer } from '@saha-textile/release-console-contracts';

/** Accounts through Nest on a real Fastify server, wired as the console wires them: guard, names in the audit, routes. */
const PIN = '482913';
const HIS_PIN = '135790';
const push = { keys: () => null, deviceAdded: vi.fn(async () => 0), forget: vi.fn() };
let app: NestFastifyApplication;
let asha: string;

async function boot(publicUrl: string | null) {
	@Module({
		controllers: [LockController, AccountsController, DeviceJoinsController, DevicesController],
		providers: [
			{ provide: ServerSettings, useValue: readServerEnv({ CONSOLE_MODE: 'mac' }) },
			ConsoleStore,
			AccountsStore,
			AccountCodes,
			AccountsService,
			LockService,
			DevicesStore,
			DevicesService,
			DeviceJoins,
			AccessCheck,
			{ provide: PushService, useValue: push },
			{
				provide: PublicAddress,
				useValue: { url: () => publicUrl, origins: () => ['http://localhost:4400'] },
			},
			{ provide: APP_GUARD, useClass: SessionGuard },
			{ provide: APP_INTERCEPTOR, useClass: WhoInterceptor },
		],
	})
	class Console {}
	const made = await NestFactory.create<NestFastifyApplication>(Console, new FastifyAdapter(), { logger: false });
	await made.init();
	return made;
}
async function call<T>(method: 'GET' | 'POST', url: string, body?: object, session: string | null = asha) {
	const res = await app.inject({
		method,
		url,
		headers: { ...(session ? { 'x-console-session': session } : {}), origin: 'http://localhost:4400' },
		...(body ? { payload: body } : {}),
	});
	const text = res.body;
	return {
		status: res.statusCode,
		body: (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text) as T & { message?: string },
		headers: res.headers,
		raw: res.rawPayload,
	};
}
const tokenOf = (code: AccountCode) => new URL(code.url).searchParams.get('a') as string;
const audit = () => app.get(ConsoleStore).auditEntries(null);

/** Rohan let in by Asha, with his own PIN. */
async function letRohanIn() {
	const { body: code } = await call<AccountCode>('POST', '/api/accounts', { ...ROHAN, pin: PIN });
	const { body } = await call<UnlockAnswer>('POST', `/api/accounts/join/${tokenOf(code)}`, { pin: HIS_PIN }, null);
	return body.session;
}

beforeEach(async () => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-accounts-nest-'));
	app = await boot('https://console.sahatextile.com');
	asha = setUpBy(app.get(LockService), PIN);
});
afterEach(async () => {
	await app.close();
	vi.clearAllMocks();
	delete process.env['CONSOLE_DATA_DIR'];
});

describe('letting someone in (Console settings › Accounts)', () => {
	it('makes a code after her PIN; nothing is added until he opens it and chooses his own', async () => {
		expect((await call('POST', '/api/accounts', { ...ROHAN, pin: '000000' })).status).toBe(403);
		const { body: code } = await call<AccountCode>('POST', '/api/accounts', { ...ROHAN, pin: PIN });
		expect(code).toMatchObject({ name: 'Rohan Das', kind: 'join' });
		expect(code.url).toMatch(/^https:\/\/console\.sahatextile\.com\/join\?a=/);
		const state = async () => (await call<{ state: string }>('GET', `/api/accounts/codes/${code.id}`)).body.state;
		expect(await state()).toBe('waiting');
		expect((await call<AccountRow[]>('GET', '/api/accounts')).body.map((a) => a.login)).toEqual(['asha']);

		const invite = await call<AccountInvite>('GET', `/api/accounts/join/${tokenOf(code)}`, undefined, null);
		expect(invite.body).toMatchObject({ person: { name: 'Rohan Das', photo: null }, login: 'rohan', kind: 'join' });
		expect(await state()).toBe('opened');
		const joined = await call<UnlockAnswer>('POST', `/api/accounts/join/${tokenOf(code)}`, { pin: HIS_PIN }, null);
		expect(joined.body.named).toBe(true);
		expect(await state()).toBe('joined');
		// The account he got is the one the picture on his join page was drawn for.
		const { body: rows } = await call<AccountRow[]>('GET', '/api/accounts', undefined, joined.body.session);
		expect(rows.map((a) => [a.login, a.current, a.signsInWith])).toEqual([
			['rohan', true, ['PIN']],
			['asha', false, ['PIN']],
		]);
		expect(rows[0]?.id).toBe(invite.body.person.id);
		expect(rows[0]?.lastSignIn).not.toBeNull();
		expect(audit().slice(0, 2)).toMatchObject([
			{
				action: 'account-added',
				detail: 'Rohan Das (rohan) joined with a code from Asha Sen',
				who: { name: 'Rohan Das' },
			},
			{ action: 'account-code', detail: 'A joining code for Rohan Das (rohan)', who: { name: 'Asha Sen' } },
		]);
		// Once only.
		expect((await call('POST', `/api/accounts/join/${tokenOf(code)}`, { pin: HIS_PIN }, null)).body.message).toBe(
			'This code has been used or has ended. Ask for a new one.',
		);
	});

	it('refuses an email or login ID someone has, also when it was taken after the code was made', async () => {
		const taken = await call('POST', '/api/accounts', { ...ROHAN, email: 'ASHA@example.com', pin: PIN });
		expect([taken.status, taken.body.message]).toEqual([409, 'Another account uses that email.']);
		expect((await call('POST', '/api/accounts', { ...ROHAN, login: 'Asha', pin: PIN })).body.message).toBe(
			'Another account uses that login ID.',
		);
		const { body: code } = await call<AccountCode>('POST', '/api/accounts', { ...ROHAN, pin: PIN });
		app.get(AccountsStore).insert({ ...ROHAN, email: 'other@example.com' }, null);
		const late = await call('POST', `/api/accounts/join/${tokenOf(code)}`, { pin: HIS_PIN }, null);
		expect([late.status, late.body.message]).toEqual([409, 'Another account uses that login ID.']);
	});

	it('takes the typed code too, on the page that also takes a device’s', async () => {
		const { body: code } = await call<AccountCode>('POST', '/api/accounts', { ...ROHAN, pin: PIN });
		const typed = await call<{ token: string; kind: string }>(
			'POST',
			'/api/devices/join/code',
			{ code: code.code.toLowerCase().replace('-', ' ') },
			null,
		);
		expect(typed.body.kind).toBe('account');
		expect((await call('GET', `/api/accounts/join/${typed.body.token}`, undefined, null)).status).toBe(200);
		const { body: device } = await call<{ code: string }>('POST', '/api/devices/joins', {});
		expect(
			(await call<{ kind: string }>('POST', '/api/devices/join/code', { code: device.code }, null)).body.kind,
		).toBe('device');
		// Ten wrong codes in a row end the accounts' codes too.
		for (let i = 0; i < 10; i++) await call('POST', '/api/devices/join/code', { code: 'ZZZ-ZZZ' }, null);
		expect((await call('GET', `/api/accounts/join/${typed.body.token}`, undefined, null)).status).toBe(410);
	});

	it('ends a code when its dialog is closed', async () => {
		const { body: code } = await call<AccountCode>('POST', '/api/accounts', { ...ROHAN, pin: PIN });
		expect((await call('POST', `/api/accounts/codes/${code.id}/end`)).body).toEqual({ ok: true });
		expect((await call('GET', `/api/accounts/join/${tokenOf(code)}`, undefined, null)).status).toBe(410);
		expect((await call<{ state: string }>('GET', `/api/accounts/codes/${code.id}`)).body.state).toBe('expired');
	});
});

describe('a forgotten PIN, and removing an account', () => {
	it('lets another account give a new PIN: the old one works until then, and its sessions end', async () => {
		const rohan = await letRohanIn();
		const { body: me } = await call<{ account: Me }>('GET', '/api/lock/status', undefined, rohan);
		const { body: code } = await call<AccountCode>('POST', `/api/accounts/${me.account.id}/reset`, { pin: PIN });
		expect(code.kind).toBe('reset');
		expect(app.get(LockService).valid(rohan)).toBe(true);
		const { body } = await call<UnlockAnswer>(
			'POST',
			`/api/accounts/join/${tokenOf(code)}`,
			{ pin: '246802' },
			null,
		);
		expect(app.get(LockService).valid(rohan)).toBe(false);
		expect(app.get(LockService).whoIs(body.session)?.name).toBe('Rohan Das');
		expect(audit()[0]).toMatchObject({
			action: 'pin-reset',
			detail: 'A new PIN was chosen with a code from Asha Sen',
		});
	});

	it('removes someone else, with their sessions, devices and picture; the audit keeps their name', async () => {
		const rohan = await letRohanIn();
		await call(
			'POST',
			'/api/devices/add',
			{
				name: 'Linux',
				proof: 'Console PIN',
				platform: 'linux',
				pin: HIS_PIN,
				passkey: null,
			},
			rohan,
		);
		const { body: rows } = await call<AccountRow[]>('GET', '/api/accounts');
		const [her, him] = rows as [AccountRow, AccountRow];
		expect((await call('POST', `/api/accounts/${her.id}/remove`, { pin: PIN })).body.message).toBe(
			'You cannot remove your own account. Another account can.',
		);
		const { body: code } = await call<AccountCode>('POST', `/api/accounts/${him.id}/reset`, { pin: PIN });
		expect((await call('POST', `/api/accounts/${him.id}/remove`, { pin: PIN })).body).toEqual({ ok: true });
		expect((await call('GET', '/api/accounts', undefined, rohan)).status).toBe(401);
		expect(push.forget).toHaveBeenCalledTimes(1);
		expect(app.get(DevicesStore).all()).toEqual([]);
		expect((await call('GET', `/api/accounts/join/${tokenOf(code)}`, undefined, null)).status).toBe(410);
		expect((await call('POST', `/api/accounts/${him.id}/remove`, { pin: PIN })).status).toBe(404);
		expect(audit()[0]).toMatchObject({ action: 'account-removed', who: { name: 'Asha Sen' } });
		expect(audit().find((e) => e.action === 'account-added')?.who).toMatchObject({ name: 'Rohan Das' });
	});

	it('takes a code made on the console’s own computer: for someone who came with a move, or has no name yet', async () => {
		const accounts = app.get(AccountsStore);
		const him = accounts.insert(ROHAN, null);
		accounts.setPhoto(him.id, jpegOf(256, 256));
		// He came without his PIN: he is listed, and signs in with nothing yet.
		const { body: rows } = await call<AccountRow[]>('GET', '/api/accounts');
		expect(rows[1]).toMatchObject({ login: 'rohan', signsInWith: [], lastSignIn: null });
		const link = async (typed: string) =>
			new URL(resetPin(typed, app.get(ConsoleStore))[1] as string).searchParams.get('a');
		const token = await link('rohan');
		const { body: invite } = await call<AccountInvite>('GET', `/api/accounts/join/${token}`, undefined, null);
		expect(invite).toMatchObject({
			person: { name: 'Rohan Das', photo: accounts.get(him.id)?.photo },
			kind: 'reset',
		});
		const joined = await call<UnlockAnswer>('POST', `/api/accounts/join/${token}`, { pin: HIS_PIN }, null);
		expect(joined.body.named).toBe(true);
		expect(audit()[0]?.detail).toBe('A new PIN was chosen with a code made on the console’s own computer');
		// The console's first account, still without a name: the code opens it, and it is asked for one next.
		app.get(ConsoleStore).db().exec('DELETE FROM accounts; DELETE FROM account_codes');
		app.get(LockService).setup(PIN);
		const [, first] = resetPin(undefined, app.get(ConsoleStore));
		const nameless = await call<UnlockAnswer>(
			'POST',
			`/api/accounts/join/${new URL(first as string).searchParams.get('a')}`,
			{ pin: '246802' },
			null,
		);
		expect(nameless.body.named).toBe(false);
		expect((await call('GET', '/api/accounts', undefined, nameless.body.session)).body.message).toBe(
			'Say who you are first: your name, email and login ID.',
		);
	});

	it('ends a reset code whose account went another way', async () => {
		await letRohanIn();
		const him = app.get(AccountsStore).find('rohan')?.id as string;
		const { body: code } = await call<AccountCode>('POST', `/api/accounts/${him}/reset`, { pin: PIN });
		app.get(AccountsStore).remove(him);
		expect((await call('GET', `/api/accounts/join/${tokenOf(code)}`, undefined, null)).status).toBe(410);
	});
});

describe('Profile', () => {
	it('changes the name, email and login ID with the PIN; the audit keeps the old name in older rows', async () => {
		const next = { name: 'Asha Sen-Roy', email: 'asha.roy@example.com', login: 'asha.roy' };
		expect((await call('POST', '/api/accounts/me', { ...next, pin: '000000' })).status).toBe(403);
		const { body } = await call<Me>('POST', '/api/accounts/me', { ...next, pin: PIN });
		expect(body).toMatchObject(next);
		expect(audit()[0]).toMatchObject({
			action: 'account-changed',
			detail: 'Asha Sen (asha, asha@example.com) is now Asha Sen-Roy (asha.roy, asha.roy@example.com)',
			who: { name: 'Asha Sen-Roy' },
		});
		expect(audit().at(-2)?.who?.name).toBe(ASHA.name);
		// Her own email and login ID are not "taken" by herself.
		expect((await call('POST', '/api/accounts/me', { ...next, name: 'Asha', pin: PIN })).status).toBe(200);
	});

	it('keeps a photo of 256 × 256, serves it without a session under its own address, and goes back', async () => {
		const image = jpegOf(256, 256);
		const { body: me } = await call<Me>('POST', '/api/accounts/me/photo', { image: image.toString('base64') });
		const got = await call('GET', `/api/accounts/${me.id}/photo/${me.photo}`, undefined, null);
		expect(got.headers).toMatchObject({
			'content-type': 'image/jpeg',
			'x-content-type-options': 'nosniff',
			'cache-control': 'private, max-age=31536000, immutable',
		});
		expect(Buffer.compare(got.raw, image)).toBe(0);
		// The sign-in and the audit show it as well.
		expect(app.get(LockService).find('asha')?.account.photo).toBe(me.photo);
		expect(audit()[0]).toMatchObject({ action: 'photo-changed', who: { name: 'Asha Sen', photo: me.photo } });
		for (const wrong of [jpegOf(200, 256), jpegOf(256, 200), Buffer.from('<svg onload="x()"></svg>')])
			expect(
				(await call('POST', '/api/accounts/me/photo', { image: wrong.toString('base64') })).body.message,
			).toBe('That is not a photo the console can keep. Choose a JPG, PNG or WebP.');
		expect((await call<Me>('POST', '/api/accounts/me/photo/default', {})).body.photo).toBeNull();
		expect((await call('GET', `/api/accounts/${me.id}/photo/${me.photo}`, undefined, null)).status).toBe(404);
	});

	it('lists each way a person signs in once, and refuses a closed session', async () => {
		const lock = app.get(LockService);
		lock.setPassword(asha, PIN, 'a long password here');
		const id = lock.accountOf(asha)?.id as string;
		const row = {
			name: 'Mac',
			proof: 'Touch ID · passkey',
			platform: 'mac' as const,
			publicKey: 'k',
			alg: -7,
			signCount: 0,
			transports: [],
			createdAt: 'x',
			lastUsedAt: null,
			rpId: 'localhost',
			account: id,
		};
		for (const credentialId of ['one', 'two']) app.get(DevicesStore).insert({ ...row, credentialId });
		const { body } = await call<AccountRow[]>('GET', '/api/accounts');
		expect(body[0]?.signsInWith).toEqual(['PIN', 'Password', 'Touch ID']);
		expect((await call('GET', '/api/accounts', undefined, null)).status).toBe(401);
		expect(() => app.get(AccountsService).rows('no-session')).toThrow('The console is locked.');
	});
});

describe('the address a code opens', () => {
	it('is the public one; without one, the page’s own', async () => {
		await app.close();
		app = await boot(null);
		asha = app.get(LockService).unlock({ account: app.get(AccountsStore).all()[0]?.id as string, pin: PIN });
		const { body: code } = await call<AccountCode>('POST', '/api/accounts', { ...ROHAN, pin: PIN });
		expect(code.url).toMatch(/^http:\/\/localhost:4400\/join\?a=/);
		// Nor a page's address (a script): the console's own.
		expect(app.get(AccountsService).add(asha, { ...ROHAN, pin: PIN }, null).url).toMatch(
			/^http:\/\/localhost:4400/,
		);
	});
});
