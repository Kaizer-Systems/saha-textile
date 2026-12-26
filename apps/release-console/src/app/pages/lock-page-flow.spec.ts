import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LockPage } from './lock-page';
import { ApiError, ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { Viewport } from '../kit/viewport';

const ASHA = 'asha-asha-asha-asha';
const STATUS = {
	unlocked: false,
	pinSet: true,
	named: true,
	passwordSet: false,
	preferred: 'pin',
	lockedUntil: null as string | null,
	triesLeft: 5,
	account: null,
};
const VIEW = {
	account: { id: ASHA, name: 'Asha Roy', photo: null },
	pinSet: true,
	passwordSet: false,
	preferred: 'pin',
	lockedUntil: null as string | null,
	triesLeft: 5,
};
const NOBODY = new ApiError('No account uses that email or login ID. Check it and try again.', 404);
const WRONG = new ApiError('Wrong PIN or password.', 401);

interface Made {
	size?: 'phone' | 'tablet' | 'desktop';
	status?: Partial<typeof STATUS>;
	api?: Record<string, unknown>;
	under?: boolean;
}

/** The sign-in as it is drawn, over an API that knows one account, "asha". */
async function make({ size = 'desktop', status = {}, api: more = {}, under = false }: Made = {}) {
	const api = {
		lockStatus: vi.fn(async () => ({ ...STATUS, ...status })),
		findAccount: vi.fn(async (id: string) => (id === 'asha' ? VIEW : Promise.reject(NOBODY))),
		signInView: vi.fn(async (): Promise<typeof VIEW> => VIEW),
		unlock: vi.fn(async () => ({ session: 'session-1', account: ASHA, named: true })),
		setupPin: vi.fn(async () => ({ session: 'session-2', account: ASHA, named: false })),
		nameFirst: vi.fn(async () => ({ ok: true })),
		deviceSeen: vi.fn(async () => ({ ok: true })),
		...more,
	};
	const router = { navigateByUrl: vi.fn(async () => true), url: '/lock' };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
		],
	});
	TestBed.inject(Viewport).phone.set(size !== 'desktop');
	TestBed.inject(Viewport).tablet.set(size === 'tablet');
	const fixture = TestBed.createComponent(LockPage);
	fixture.componentRef.setInput('under', under);
	const el = fixture.nativeElement as HTMLElement;
	document.body.append(el);
	/** Draws until the card shows (or says) what the test waits for. */
	const until = <T>(what: () => T) =>
		vi.waitFor(async () => {
			fixture.detectChanges();
			await Promise.resolve();
			const got = what();
			expect(got).toBeTruthy();
			return got as NonNullable<T>;
		});
	const box = () => el.querySelector<HTMLInputElement>('input[aria-label="Email or login ID"]');
	const pins = () => [...el.querySelectorAll<HTMLInputElement>('.pinbox input')];
	const type = (input: HTMLInputElement, value: string) => {
		input.value = value;
		input.dispatchEvent(new Event('input'));
		fixture.detectChanges();
	};
	const send = () => {
		(el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
		fixture.detectChanges();
	};
	return {
		api,
		router,
		el,
		fixture,
		until,
		box,
		pins,
		type,
		send,
		text: () => (el.textContent as string).replace(/\s+/g, ' '),
		alert: () => el.querySelector('[role="alert"]')?.textContent?.trim(),
		session: TestBed.inject(ConsoleSession),
		/** Types an ID and presses Enter. */
		find: async (id: string) => {
			type((await until(box)) as HTMLInputElement, id);
			send();
		},
		/** All six digits, as a paste into the first box. */
		pin: async (digits: string) => {
			await until(() => pins().length === 6 && !pins()[0]?.disabled);
			type(pins()[0] as HTMLInputElement, digits);
		},
	};
}
type Page = Awaited<ReturnType<typeof make>>;
const click = (t: Page, words: string) => {
	const all = [...t.el.querySelectorAll<HTMLElement>('button, [role="button"], [role="tab"]')];
	(all.find((b) => b.textContent?.trim() === words) as HTMLElement).click();
	t.fixture.detectChanges();
};
const enter = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
});
afterEach(() => {
	TestBed.resetTestingModule();
	document.body.replaceChildren();
	delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
	vi.useRealTimers();
});

describe('the sign-in’s first step: the email or login ID', () => {
	it('asks for it with the keyboard in the box, on the card and on the phone’s full screen', async () => {
		const t = await make();
		const box = (await t.until(t.box)) as HTMLInputElement;
		await vi.waitFor(() => expect(document.activeElement).toBe(box));
		expect(t.text()).toContain('Enter your email or login ID.');
		expect(t.text()).toContain('Keys stay in Infisical. 5 wrong PINs lock an account for 15 minutes.');
		expect(t.text()).toContain('On this computer only.');
		expect(t.el.querySelector('form')?.style.width).toBe('460px');
		// A tablet has room for the card; the phone's box is big enough that it does not zoom in.
		const tablet = await make({ size: 'tablet' });
		await tablet.until(tablet.box);
		expect(tablet.el.querySelector('form')?.style.width).toBe('460px');
		const phone = await make({ size: 'phone' });
		expect(((await phone.until(phone.box)) as HTMLInputElement).style.fontSize).toBe('16px');
		expect(phone.el.querySelector('.papp')).not.toBeNull();
	});

	it('says what is missing or not found under the box, which keeps what was typed and shakes once', async () => {
		const t = await make();
		await t.find('  ');
		expect(t.alert()).toBe('Type your email or login ID.');
		expect(t.api.findAccount).not.toHaveBeenCalled();
		const shaken = vi.fn();
		HTMLElement.prototype.animate = shaken;
		await t.find('asah');
		await t.until(() => t.alert()?.startsWith('No account uses that'));
		expect(t.box()?.value).toBe('asah');
		expect(t.box()?.className).toBe('in e');
		expect(t.box()?.getAttribute('aria-invalid')).toBe('true');
		expect(shaken).toHaveBeenCalledTimes(1);
		// Typing again takes the words away.
		t.type(t.box() as HTMLInputElement, 'ash');
		expect(t.alert()).toBeUndefined();
		expect(t.box()?.className).toBe('in');
	});

	it('looks once however often Enter is pressed, and turns into the person’s picture and PIN', async () => {
		let answer!: (v: typeof VIEW) => void;
		const findAccount = vi.fn(() => new Promise<typeof VIEW>((done) => (answer = done)));
		const t = await make({ api: { findAccount } });
		await t.find(' asha ');
		expect(t.text()).toContain('Looking…');
		t.send();
		expect(findAccount).toHaveBeenCalledTimes(1);
		expect(findAccount).toHaveBeenCalledWith('asha');
		answer(VIEW);
		await t.until(() => t.pins().length === 6);
		expect(t.el.querySelector('rc-picture')?.getAttribute('aria-label')).toBe("Asha Roy's picture");
		expect(t.text()).toContain('asha · Not you?');
		expect(t.text()).toContain('Enter your 6-digit console PIN.');
		expect(t.text()).toContain('5 tries left before a 15-minute lock.');
		await vi.waitFor(() => expect(document.activeElement).toBe(t.pins()[0]));
	});

	it('moves: the rest of the card fades, the box becomes the picture and the PIN rises in', async () => {
		const moved: string[] = [];
		HTMLElement.prototype.animate = function (this: HTMLElement) {
			moved.push(this.tagName);
			return { finished: Promise.resolve(), cancel: vi.fn() } as unknown as Animation;
		};
		const t = await make();
		await t.find('asha');
		await t.until(() => moved.includes('RC-PICTURE'));
		// The box's circle has turned into the picture and is gone again.
		await vi.waitFor(() => expect(moved).toContain('SPAN'));
		expect(
			[...(t.el.querySelector('form') as HTMLElement).children].some((c) => c.matches('span[style*="absolute"]')),
		).toBe(false);
	});

	it('goes back with "Not you?", to an empty box', async () => {
		const t = await make();
		for (const leave of [(e: HTMLElement) => e.click(), enter]) {
			await t.find('asha');
			await t.until(() => t.pins().length === 6);
			const notYou = [...t.el.querySelectorAll<HTMLElement>('[role="button"]')].find(
				(b) => b.textContent?.trim() === 'Not you?',
			) as HTMLElement;
			leave(notYou);
			expect(((await t.until(t.box)) as HTMLInputElement).value).toBe('');
		}
	});

	it('fills in the last ID typed in this browser', async () => {
		localStorage.setItem('release-console-last-id', 'asha');
		const t = await make();
		expect(((await t.until(t.box)) as HTMLInputElement).value).toBe('asha');
	});

	it('goes straight in when the tab is still unlocked', async () => {
		sessionStorage.setItem('release-console-place', '/console/settings');
		const t = await make({ status: { unlocked: true } });
		await vi.waitFor(() => expect(t.router.navigateByUrl).toHaveBeenCalledWith('/console/settings'));
	});

	it('says when the console API does not answer, and draws nothing before the first answer', async () => {
		const waits = await make({ api: { lockStatus: vi.fn(() => new Promise(() => undefined)) } });
		waits.fixture.detectChanges();
		waits.send();
		expect(waits.text().trim()).toBe('RELEASE CONSOLE');
		const down = await make({ api: { lockStatus: vi.fn(async () => Promise.reject(new Error('down'))) } });
		await down.until(() => down.text().includes('The console API is not answering.'));
		expect(down.router.navigateByUrl).not.toHaveBeenCalled();
	});

	it('leaves the keyboard to a dialog drawn over it', async () => {
		const t = await make({ under: true });
		await t.until(t.box);
		await Promise.resolve();
		expect(document.activeElement).toBe(document.body);
	});
});

describe('the sign-in’s second step: the PIN or password', () => {
	it('opens the page the tab was on with the right PIN, and remembers whose session it is', async () => {
		const t = await make();
		t.session.keep('/console/audit');
		await t.find('asha');
		await t.pin('24');
		t.send();
		expect(t.api.unlock).not.toHaveBeenCalled();
		await t.pin('246810');
		await vi.waitFor(() => expect(t.router.navigateByUrl).toHaveBeenCalledWith('/console/audit'));
		expect(t.api.unlock).toHaveBeenCalledWith({ account: ASHA, pin: '246810' });
		expect(t.session.token()).toBe('session-1');
		expect(t.session.person()).toEqual({ id: ASHA, typed: 'asha' });
		expect(t.session.lastId()).toBe('asha');
	});

	it('says "Wrong PIN. Try again." in red until a digit is typed, with the tries that are left', async () => {
		const t = await make({ api: { unlock: vi.fn(async () => Promise.reject(WRONG)) } });
		t.api.signInView.mockResolvedValue({ ...VIEW, triesLeft: 1 });
		await t.find('asha');
		await t.pin('111111');
		await t.until(() => t.text().includes('Wrong PIN. Try again.'));
		expect(t.el.querySelector('#pin-help')?.className).toBe('t tr');
		await t.until(() => t.text().includes('1 try left before a 15-minute lock.'));
		await t.pin('2');
		expect(t.text()).not.toContain('Wrong PIN');
	});

	it('shows the lock of that account after five, and its PIN again when the 15 minutes are over', async () => {
		vi.useFakeTimers({
			toFake: ['setTimeout', 'clearTimeout', 'Date'],
			now: new Date('2026-12-25T20:40:00+05:30'),
		});
		const lockedUntil = new Date('2026-12-25T20:55:00+05:30').toISOString();
		const refusal = new ApiError('Locked after too many wrong tries.', 401);
		const t = await make({ api: { unlock: vi.fn(async () => Promise.reject(refusal)) } });
		const drawn = async (words: string) => {
			for (let i = 0; i < 40 && !t.text().includes(words); i++) {
				await vi.advanceTimersByTimeAsync(1);
				t.fixture.detectChanges();
			}
			expect(t.text()).toContain(words);
		};
		await drawn('Enter your email or login ID.');
		t.type(t.box() as HTMLInputElement, 'asha');
		t.send();
		await drawn('Enter your 6-digit console PIN.');
		t.api.signInView.mockResolvedValueOnce({ ...VIEW, triesLeft: 0, lockedUntil });
		t.type(t.pins()[0] as HTMLInputElement, '111111');
		await drawn('This account opens again at');
		expect(t.text()).toMatch(/opens again at 8:55 pm\./i);
		expect(t.text()).toContain('Other accounts can still sign in.');
		expect(t.pins()).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(16 * 60_000);
		await drawn('5 tries left before a 15-minute lock.');
	});

	it('keeps the console’s own words when it does not answer, and the PIN step as it was', async () => {
		const silent = new ApiError('The console API is not answering.', 503);
		const t = await make({ api: { unlock: vi.fn(async () => Promise.reject(silent)) } });
		t.api.signInView.mockRejectedValue(silent);
		await t.find('asha');
		await t.pin('246810');
		await t.until(() => t.alert() === 'The console API is not answering.');
		await t.until(() => t.pins().every((p) => p.value === ''));
	});

	it('opens with the password when that is the way chosen, and switches to the PIN and back', async () => {
		const both = vi.fn(async () => ({ ...VIEW, passwordSet: true, preferred: 'password' }));
		const t = await make({ size: 'phone', api: { findAccount: both, signInView: both } });
		await t.find('asha');
		const box = () => t.el.querySelector<HTMLInputElement>('input[type="password"][aria-label="Console password"]');
		const password = (await t.until(box)) as HTMLInputElement;
		await vi.waitFor(() => expect(document.activeElement).toBe(password));
		expect(t.text()).toContain('Enter your console password.');
		// An empty box sends nothing.
		t.send();
		expect(t.api.unlock).not.toHaveBeenCalled();
		t.api.unlock.mockRejectedValueOnce(WRONG);
		t.type(password, 'correct horse battery');
		t.send();
		expect(t.text()).toContain('Unlocking…');
		await t.until(() => t.alert() === 'Wrong PIN or password.');
		click(t, 'PIN');
		expect(t.pins()).toHaveLength(6);
		click(t, 'Password');
		for (const [tab, drawn] of [
			['PIN', () => t.pins().length === 6],
			['Password', () => !!box()],
		] as const) {
			enter([...t.el.querySelectorAll('[role="tab"]')].find((e) => e.textContent?.trim() === tab) as Element);
			await t.until(drawn);
		}
		t.type(box() as HTMLInputElement, 'correct horse battery');
		t.send();
		await vi.waitFor(() => expect(t.session.token()).toBe('session-1'));
		expect(t.api.unlock).toHaveBeenLastCalledWith({ account: ASHA, password: 'correct horse battery' });
	});

	it('says how a person who came with a moved console gets a PIN here', async () => {
		const t = await make({ api: { findAccount: vi.fn(async () => ({ ...VIEW, pinSet: false })) } });
		await t.find('asha');
		await t.until(() => t.text().includes('No PIN is set for this account on this console yet.'));
		expect(t.pins()).toHaveLength(0);
		expect(t.text()).not.toContain('tries left');
	});
});

describe('a session that ended in the middle of the work', () => {
	beforeEach(() =>
		sessionStorage.setItem('release-console-person', JSON.stringify({ id: ASHA, typed: 'asha@example.com' })),
	);

	it('opens at that person’s picture and PIN, without asking for the ID', async () => {
		const t = await make();
		await t.until(() => t.pins().length === 6);
		expect(t.api.signInView).toHaveBeenCalledWith(ASHA);
		expect(t.api.findAccount).not.toHaveBeenCalled();
		expect(t.text()).toContain('Asha Roy');
		expect(t.text()).toContain('asha@example.com · Not you?');
		await t.pin('246810');
		await vi.waitFor(() => expect(t.session.token()).toBe('session-1'));
	});

	it('names nobody’s ID when none was typed (a passkey opened that session)', async () => {
		sessionStorage.setItem('release-console-person', JSON.stringify({ id: ASHA, typed: '' }));
		const t = await make();
		await t.until(() => t.pins().length === 6);
		expect(t.text()).toContain('Asha Roy Not you?');
	});

	it('asks for the ID again when the account is gone, and still knows whose it was when the API is down', async () => {
		const gone = await make({
			api: {
				signInView: vi.fn(async () => Promise.reject(new ApiError('This account is no longer here.', 404))),
			},
		});
		await gone.until(gone.box);
		expect(gone.session.person()).toBeNull();
		sessionStorage.setItem('release-console-person', JSON.stringify({ id: ASHA, typed: 'asha' }));
		const down = await make({
			api: { signInView: vi.fn(async () => Promise.reject(new ApiError('Not answering.', 503))) },
		});
		await down.until(down.box);
		expect(down.session.person()).toEqual({ id: ASHA, typed: 'asha' });
	});
});

describe('a console before its accounts', () => {
	it('sets a first PIN typed twice, then asks once for the name, email and login ID', async () => {
		const t = await make({ status: { pinSet: false } });
		await t.until(() => t.text().includes('First time: choose a 6-digit console PIN.'));
		expect(t.text()).toContain('5 wrong tries lock the console for 15 minutes.');
		// Enter with fewer than six digits does nothing.
		t.send();
		await t.pin('111111');
		await t.until(() => t.text().includes('Type the same 6 digits again.'));
		await t.pin('222222');
		await t.until(() => t.alert() === 'The two PINs differ. Start again.');
		await t.pin('246810');
		await t.until(() => t.text().includes('Type the same 6 digits again.'));
		await t.pin('246810');
		await t.until(() => t.text().includes('One more step: make this PIN yours.'));
		expect(t.api.setupPin).toHaveBeenCalledWith('246810');
		// Nothing opens before the name: the session is not this tab's yet.
		expect(t.session.token()).toBeNull();
		await vi.waitFor(() => expect(document.activeElement?.id).toBe('rc-first-name'));
		t.send();
		expect([...t.el.querySelectorAll('.err')].map((e) => e.textContent?.trim())).toEqual([
			'Type a name.',
			'Type an email address, like name@example.com.',
			'Use 2 to 32 letters, digits, dots, dashes or underscores.',
		]);
		for (const [id, value] of [
			['name', ' Asha Roy '],
			['email', 'Asha@Example.com'],
			['login', 'asha'],
		])
			t.type(t.el.querySelector(`#rc-first-${id}`) as HTMLInputElement, value as string);
		t.api.nameFirst.mockRejectedValueOnce(new ApiError('The console API is not answering.', 503));
		t.send();
		expect(t.text()).toContain('Saving…');
		await t.until(() => t.alert() === 'The console API is not answering.');
		t.send();
		await vi.waitFor(() => expect(t.session.token()).toBe('session-2'));
		expect(t.api.nameFirst).toHaveBeenLastCalledWith('session-2', {
			name: 'Asha Roy',
			email: 'asha@example.com',
			login: 'asha',
		});
		expect(t.session.lastId()).toBe('asha');
		expect(t.router.navigateByUrl).toHaveBeenCalledWith('/');
	});

	it('says when the first PIN was refused', async () => {
		const setupPin = vi.fn(async () => Promise.reject(new Error('The PIN is already set.')));
		const t = await make({ status: { pinSet: false }, api: { setupPin } });
		await t.pin('246810');
		await t.until(() => t.text().includes('Type the same 6 digits again.'));
		await t.pin('246810');
		await t.until(() => t.alert() === 'The PIN is already set.');
	});

	it('opens today’s one PIN without an ID, reads its tries again, and asks for the PIN again after a long wait', async () => {
		const unlock = vi.fn().mockRejectedValueOnce(WRONG).mockResolvedValue({
			session: 'session-3',
			account: ASHA,
			named: false,
		});
		const nameFirst = vi.fn(async () => Promise.reject(new ApiError('The console is locked.', 401)));
		const t = await make({ status: { named: false }, api: { unlock, nameFirst } });
		await t.pin('111111');
		await t.until(() => t.text().includes('Wrong PIN. Try again.'));
		await vi.waitFor(() => expect(t.api.lockStatus.mock.calls.length).toBeGreaterThan(2));
		await t.pin('246810');
		await t.until(() => t.text().includes('One more step'));
		expect(unlock).toHaveBeenLastCalledWith({ account: null, pin: '246810' });
		for (const [id, value] of [
			['name', 'Asha Roy'],
			['email', 'asha@example.com'],
			['login', 'asha'],
		])
			t.type(t.el.querySelector(`#rc-first-${id}`) as HTMLInputElement, value as string);
		t.send();
		await t.until(() => t.alert() === 'That took too long. Enter your PIN again.');
		expect(t.pins()).toHaveLength(6);
	});

	it('says when the console itself is locked', async () => {
		const lockedUntil = new Date(Date.now() + 60_000).toISOString();
		const t = await make({ status: { named: false, triesLeft: 0, lockedUntil } });
		await t.until(() => t.text().includes('The console opens again at'));
		expect(t.text()).not.toContain('Other accounts');
	});
});
