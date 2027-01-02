import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProfilePage } from './profile-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { Viewport } from '../kit/viewport';

const ME = {
	id: 'asha-asha-asha-asha',
	name: 'Asha Roy',
	photo: null as string | null,
	email: 'asha@example.com',
	login: 'asha',
};
const STATUS = { unlocked: true, passwordSet: false, preferred: 'pin', account: ME };

async function make(status: object = {}, more: Record<string, unknown> = {}, phone = false) {
	const answer = { ...STATUS, ...status };
	const api = {
		lockStatus: vi.fn(async () => answer),
		savePhoto: vi.fn(async () => ME),
		defaultPhoto: vi.fn(async () => ME),
		saveProfile: vi.fn(async (given: { name: string; email: string; login: string }) => ({ ...ME, ...given })),
		changePin: vi.fn(async () => undefined),
		setPassword: vi.fn(async () => undefined),
		removePassword: vi.fn(async () => undefined),
		setPreferred: vi.fn(async () => undefined),
		...more,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
		],
	});
	TestBed.inject(ConsoleSession).set('token-1');
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(ProfilePage);
	const el = fixture.nativeElement as HTMLElement;
	fixture.detectChanges();
	const until = (words: string) =>
		vi.waitFor(() => {
			fixture.detectChanges();
			expect(el.textContent?.replace(/\s+/g, ' ')).toContain(words);
		});
	return {
		api,
		el,
		fixture,
		until,
		/** Types into the box with this id. */
		type: (id: string, value: string) => {
			const box = el.querySelector(`#${id}`) as HTMLInputElement;
			box.value = value;
			box.dispatchEvent(new Event('input'));
			fixture.detectChanges();
		},
		box: (id: string) => el.querySelector(`#${id}`) as HTMLInputElement,
		press: (words: string) => {
			const button = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === words);
			(button as HTMLButtonElement).click();
			fixture.detectChanges();
		},
		/** Sends the form this box is in (jsdom has no submit by a button's press inside a component). */
		send: (id: string) => {
			const form = (el.querySelector(`#${id}`) as HTMLInputElement).form as HTMLFormElement;
			form.dispatchEvent(new Event('submit', { cancelable: true }));
			fixture.detectChanges();
		},
		status: () => [...el.querySelectorAll('[role="status"]')].map((s) => s.textContent?.trim()),
	};
}

beforeEach(() => {
	const draw = { fillRect: vi.fn(), drawImage: vi.fn() };
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(draw as never);
	vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,c3F1YXJl');
	vi.stubGlobal(
		'createImageBitmap',
		vi.fn(async () => ({ width: 10, height: 10, close: vi.fn() })),
	);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	sessionStorage.clear();
	localStorage.clear();
});

describe('Profile', () => {
	it('shows the default picture, the details, the PIN and the password, on a computer and a phone', async () => {
		for (const phone of [false, true]) {
			const t = await make({}, {}, phone);
			expect(t.el.textContent).toContain('Reading your profile…');
			await t.until('Your default picture');
			expect(t.el.querySelector('.chipg')?.textContent?.trim()).toBe('default');
			expect(t.box('rc-me-name').value).toBe('Asha Roy');
			expect(t.box('rc-me-email').value).toBe('asha@example.com');
			expect(t.box('rc-me-login').value).toBe('asha');
			expect([...t.el.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual([
				'Upload a photo…',
				'Save',
				'Change PIN',
				'Set password',
			]);
			expect([...t.el.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['set', 'not set', 'the PIN']);
		}
	});

	it('says when the console API does not answer', async () => {
		const t = await make({}, { lockStatus: vi.fn(async () => Promise.reject(new Error('down'))) });
		await t.until('The console API is not answering.');
	});

	it('saves the middle square of a chosen photo, or says why it cannot, and gives the default picture back', async () => {
		const t = await make({ account: { ...ME, photo: 'v1' } });
		await t.until('Your own photo');
		expect(t.el.querySelector('.chipg')).toBeNull();
		const file = t.el.querySelector('input[type="file"]') as HTMLInputElement;
		const opened = vi.spyOn(file, 'click').mockImplementation(() => undefined);
		t.press('Change the photo…');
		expect(opened).toHaveBeenCalled();
		const choose = (...files: unknown[]) => {
			Object.defineProperty(file, 'files', { value: files, configurable: true });
			file.dispatchEvent(new Event('change'));
			t.fixture.detectChanges();
		};
		// The file window closed without a choice.
		choose();
		expect(t.api.savePhoto).not.toHaveBeenCalled();
		choose({ type: 'image/png', size: 1000 });
		expect(t.el.textContent).toContain('Saving…');
		await t.until('Photo saved.');
		expect(t.api.savePhoto).toHaveBeenCalledWith('c3F1YXJl');
		choose({ type: 'image/gif', size: 1000 });
		await t.until('Choose a JPG, PNG or WebP photo.');
		t.press('Use the default picture');
		await t.until('Your default picture is back.');
		expect(t.api.defaultPhoto).toHaveBeenCalled();
	});

	it('saves the name, email and login ID with the PIN, and says what is wrong with them', async () => {
		const t = await make();
		await t.until('Your details');
		t.type('rc-me-login', 'a@b');
		t.send('rc-me-pin');
		expect(t.el.querySelector('.err')?.textContent?.trim()).toMatch(/^Use 2 to 32 letters/);
		t.type('rc-me-login', 'Asha.Roy');
		t.send('rc-me-pin');
		expect(t.status()).toEqual(['Type your 6-digit PIN to confirm.']);
		t.api.saveProfile.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		t.type('rc-me-pin', '111111');
		t.send('rc-me-pin');
		await t.until('Wrong PIN or password.');
		t.type('rc-me-pin', '246810');
		t.send('rc-me-pin');
		await t.until('Saved.');
		expect(t.api.saveProfile).toHaveBeenLastCalledWith({
			name: 'Asha Roy',
			email: 'asha@example.com',
			login: 'asha.roy',
			pin: '246810',
		});
		expect(t.box('rc-me-pin').value).toBe('');
		expect(t.box('rc-me-login').value).toBe('asha.roy');
		// The next sign-in is filled in with the login ID as it is now.
		const session = TestBed.inject(ConsoleSession);
		expect(session.person()).toEqual({ id: ME.id, typed: 'asha.roy' });
		expect(session.lastId()).toBe('asha.roy');
	});

	it('changes the PIN when both are six digits, and says when it is refused', async () => {
		const t = await make();
		await t.until('Change PIN');
		for (const [current, next] of [
			['123', '654321'],
			['123456', '65'],
		]) {
			t.type('rc-pin-current', current as string);
			t.type('rc-pin-new', next as string);
			t.send('rc-pin-new');
			expect(t.status()).toEqual(['Both PINs are 6 digits.']);
		}
		t.type('rc-pin-new', '654321');
		t.send('rc-pin-new');
		await t.until('PIN changed.');
		expect(t.api.changePin).toHaveBeenCalledWith('123456', '654321');
		expect(t.box('rc-pin-new').value).toBe('');
		t.api.changePin.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		t.type('rc-pin-current', '123456');
		t.type('rc-pin-new', '654321');
		t.send('rc-pin-new');
		await t.until('Wrong PIN or password.');
	});

	it('sets a password only when it is long enough and typed twice', async () => {
		const t = await make();
		await t.until('Sign in with a PIN or a password');
		t.type('rc-signin-pin', '246810');
		t.type('rc-signin-password', 'short');
		t.send('rc-signin-pin');
		expect(t.status()).toEqual(['Use 12 or more characters.']);
		t.type('rc-signin-password', 'long enough here');
		t.send('rc-signin-pin');
		expect(t.status()).toEqual(['The two passwords differ.']);
		t.type('rc-signin-again', 'long enough here');
		t.send('rc-signin-pin');
		await t.until('Password saved.');
		expect(t.api.setPassword).toHaveBeenCalledWith('246810', 'long enough here');
		expect(t.box('rc-signin-password').value).toBe('');
	});

	it('chooses what the sign-in opens with, and removes the password, each with the PIN', async () => {
		for (const phone of [false, true]) {
			const t = await make({ passwordSet: true, preferred: 'password' }, {}, phone);
			await t.until('the password');
			t.type('rc-signin-pin', '246810');
			t.press('Open with the PIN');
			await t.until('Your sign-in now opens with the PIN.');
			t.press('Open with the password');
			await t.until('Your sign-in now opens with the password.');
			expect(t.api.setPreferred.mock.calls).toEqual([
				['246810', 'pin'],
				['246810', 'password'],
			]);
			t.press('Remove password');
			await t.until('Password removed; the PIN stays the way in.');
			expect(t.api.removePassword).toHaveBeenCalledWith('246810');
			t.api.setPreferred.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
			t.press('Open with the PIN');
			await t.until('Wrong PIN or password.');
		}
	});

	it('sends a change once however often its button is pressed, with every button off until it is answered', async () => {
		for (const phone of [false, true]) {
			const t = await make({ passwordSet: true }, {}, phone);
			await t.until('Change PIN');
			const off = () =>
				[...t.el.querySelectorAll('button')].filter((b) => b.disabled).map((b) => b.textContent?.trim());
			let answer = (): void => undefined;
			t.api.changePin.mockImplementationOnce(() => new Promise((done) => (answer = () => done(undefined))));
			t.type('rc-pin-current', '123456');
			t.type('rc-pin-new', '654321');
			t.send('rc-pin-new');
			// A second one would be told "Wrong PIN", since the first has changed it, and count as a wrong try.
			t.send('rc-pin-new');
			expect(off()).toEqual([
				'Save',
				'Change PIN',
				'Change password',
				'Open with the PIN',
				'Open with the password',
				'Remove password',
			]);
			answer();
			await t.until('PIN changed.');
			expect(t.api.changePin).toHaveBeenCalledOnce();
			expect(off()).toEqual([]);
		}
	});
});
