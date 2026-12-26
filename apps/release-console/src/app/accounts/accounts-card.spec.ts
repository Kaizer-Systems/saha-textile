import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AccountsCard } from './accounts-card';
import { ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { Viewport } from '../kit/viewport';

import type { AccountCodeState } from '@saha-textile/release-console-contracts';

const ASHA = {
	id: 'asha-asha-asha-asha',
	name: 'Asha Roy',
	photo: null,
	email: 'asha@example.com',
	login: 'asha',
	signsInWith: ['PIN', 'Touch ID'],
	lastSignIn: '2026-12-25T02:55:00.000Z',
	current: true,
};
const ROHAN = {
	...ASHA,
	id: 'rohan-rohan-rohan-rohan',
	name: 'Rohan Sen',
	email: 'rohan@example.com',
	login: 'rohan',
	signsInWith: [] as string[],
	lastSignIn: null,
	current: false,
};
const code = (kind: 'join' | 'reset') => ({
	id: 'code-code-code-code',
	name: 'Rohan Sen',
	kind,
	code: 'K7Q-2MX',
	url: `https://console.example.com/join?a=${'a'.repeat(43)}`,
	expiresAt: new Date(Date.now() + 299_000).toISOString(),
});

function make(phone = false, more: Record<string, unknown> = {}) {
	let state: AccountCodeState | Error = 'waiting';
	const api = {
		lockStatus: vi.fn(async () => ({ account: ASHA })),
		phonePasskey: vi.fn(async () => ({ available: false, name: null })),
		accounts: vi.fn(async () => [ASHA, ROHAN]),
		addAccount: vi.fn(async () => code('join')),
		resetAccount: vi.fn(async () => code('reset')),
		removeAccount: vi.fn(async () => undefined),
		endAccountCode: vi.fn(async () => undefined),
		accountCode: vi.fn(async () => {
			if (state instanceof Error) throw state;
			return { state, expiresAt: code('join').expiresAt };
		}),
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
	const fixture = TestBed.createComponent(AccountsCard);
	const el = fixture.nativeElement as HTMLElement;
	document.body.append(el);
	fixture.detectChanges();
	const text = () => (el.textContent as string).replace(/\s+/g, ' ');
	const until = (words: string) =>
		vi.waitFor(
			() => {
				fixture.detectChanges();
				expect(text()).toContain(words);
			},
			{ timeout: 4000 },
		);
	const button = (words: string) =>
		[...el.querySelectorAll('button')].filter((b) => b.textContent?.trim() === words).at(-1) as HTMLButtonElement;
	return {
		api,
		el,
		fixture,
		text,
		until,
		button,
		dialog: () => el.querySelector('[role="dialog"]')?.getAttribute('aria-label') ?? null,
		is: (next: AccountCodeState | Error) => (state = next),
		press: (words: string) => {
			button(words).click();
			fixture.detectChanges();
		},
		type: (selector: string, value: string) => {
			const box = el.querySelector(selector) as HTMLInputElement;
			box.value = value;
			box.dispatchEvent(new Event('input'));
			fixture.detectChanges();
		},
		send: () => {
			(el.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }));
			fixture.detectChanges();
		},
	};
}
const PIN = '.pinbox input';
/** The Add an account form, filled in for Rohan. */
async function filled(t: ReturnType<typeof make>) {
	await t.until('Asha Roy');
	t.press('Add an account…');
	t.type('#rc-new-name', 'Rohan Sen');
	t.type('#rc-new-email', 'rohan@example.com');
	t.type('#rc-new-login', 'rohan');
}

afterEach(() => {
	TestBed.resetTestingModule();
	document.body.replaceChildren();
	sessionStorage.clear();
	localStorage.clear();
});

describe('Console settings › Accounts', () => {
	it('lists everyone with how they sign in, "you" on your own row and the two actions on the others', async () => {
		const t = make();
		expect(t.text()).toContain('Reading the accounts…');
		await t.until('Rohan Sen');
		const rows = [...t.el.querySelectorAll('tbody tr')].map((r) =>
			[...r.querySelectorAll('td')].map((c) => (c.textContent as string).replace(/\s+/g, ' ').trim()),
		);
		expect(rows[0]?.slice(0, 4)).toEqual(['Asha Roy', 'asha', 'asha@example.com', 'PIN, Touch ID']);
		expect(rows[0]?.[4]).toMatch(/25 Dec/);
		expect(rows[0]?.[5]).toBe('you');
		// Came with a moved console: no way in here until a code gives one.
		expect(rows[1]?.[3]).toBe('no PIN here yet');
		expect(rows[1]?.[5]).toBe('Reset PIN… Remove…');
		const down = make(false, { accounts: vi.fn(async () => Promise.reject(new Error('down'))) });
		await down.until('The console API is not answering.');
	});

	it('lists them on a phone, where another person’s row opens the two choices', async () => {
		const t = make(true);
		expect(t.text()).toContain('Reading the accounts…');
		await t.until('Rohan Sen');
		const rows = () => [...t.el.querySelectorAll<HTMLElement>('.plist .li')];
		expect(rows()[0]?.textContent).toMatch(/asha · PIN, Touch ID · 25 Dec/);
		expect(rows()[1]?.textContent).toMatch(/rohan · no PIN here yet›/);
		rows()[0]?.click();
		t.fixture.detectChanges();
		expect(t.dialog()).toBeNull();
		rows()[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await t.until('rohan@example.com');
		expect(t.dialog()).toBe('Rohan Sen');
		// Enter on the choices themselves does nothing.
		t.send();
		t.press('Remove…');
		expect(t.dialog()).toBe('Remove Rohan Sen');
		t.press('Cancel');
		rows()[1]?.click();
		t.fixture.detectChanges();
		t.press('Reset PIN…');
		expect(t.dialog()).toBe("Reset Rohan's PIN");
		t.press('Cancel');
		t.press('Add an account…');
		expect(t.dialog()).toBe('Add an account');
		t.press('Cancel');
		expect(t.dialog()).toBeNull();
	});

	it('makes a joining code with your PIN, and follows how far the person has got', async () => {
		const t = make();
		await filled(t);
		// Without the whole PIN the form sends nothing.
		t.type(PIN, '24');
		t.send();
		expect(t.api.addAccount).not.toHaveBeenCalled();
		t.type('#rc-new-login', 'a@b');
		t.type(PIN, '246810');
		t.send();
		expect(t.el.querySelector('.err')?.textContent?.trim()).toMatch(/^Use 2 to 32/);
		t.type('#rc-new-login', 'rohan');
		t.api.addAccount.mockRejectedValueOnce(new Error('Someone already has this email or login ID.'));
		t.type(PIN, '246810');
		t.send();
		expect(t.button('Making…').disabled).toBe(true);
		t.send();
		await t.until('Someone already has this email or login ID.');
		expect(t.api.addAccount).toHaveBeenCalledTimes(1);
		t.type(PIN, '246810');
		t.send();
		await t.until("Point Rohan's camera at this code");
		expect(t.api.addAccount).toHaveBeenLastCalledWith({
			name: 'Rohan Sen',
			email: 'rohan@example.com',
			login: 'rohan',
			pin: '246810',
		});
		expect(t.dialog()).toBe('Rohan Sen can join');
		expect(t.text()).toContain('open console.example.com/join and type K7Q-2MX');
		expect(t.text()).toMatch(/once, for 5 minutes · 4:5\d left/);
		expect(t.text()).toContain('Waiting for Rohan to open it');
		expect(t.text()).toContain('can also make its passkey');
		t.is(new Error('down'));
		await vi.waitFor(() => expect(t.api.accountCode).toHaveBeenCalled(), { timeout: 4000 });
		t.is('waiting');
		const before = t.api.accountCode.mock.calls.length;
		await vi.waitFor(() => expect(t.api.accountCode.mock.calls.length).toBeGreaterThan(before), { timeout: 4000 });
		expect(t.text()).toContain('Waiting for Rohan to open it');
		t.is('opened');
		await t.until('Rohan opened it');
		t.is('joined');
		await t.until('Rohan chose a PIN and is signed in.');
		expect(t.text()).toContain('used: it opens nothing any more');
		expect(t.api.accounts.mock.calls.length).toBeGreaterThan(1);
		// It has ended well: nothing more is asked.
		const asked = t.api.accountCode.mock.calls.length;
		await new Promise((done) => setTimeout(done, 1100));
		expect(t.api.accountCode).toHaveBeenCalledTimes(asked);
		t.press('Done');
		expect(t.dialog()).toBeNull();
	}, 15_000);

	it('ends a code with Cancel, leaves it with Done or Close, and makes a new one after its five minutes', async () => {
		const t = make();
		await filled(t);
		t.type(PIN, '246810');
		t.send();
		await t.until('Waiting for Rohan');
		t.api.endAccountCode.mockRejectedValueOnce(new Error('down'));
		t.press('Cancel');
		expect(t.api.endAccountCode).toHaveBeenCalledWith('code-code-code-code');
		expect(t.dialog()).toBeNull();
		await filled(t);
		t.type(PIN, '246810');
		t.send();
		await t.until('Waiting for Rohan');
		t.is('expired');
		await t.until('ended: make a new one');
		t.press('New code');
		expect(t.dialog()).toBe('Add an account');
		expect((t.el.querySelector('#rc-new-name') as HTMLInputElement).value).toBe('Rohan Sen');
		t.type(PIN, '246810');
		t.send();
		await t.until('ended: make a new one');
		t.press('Close');
		expect(t.dialog()).toBeNull();
		expect(t.api.endAccountCode).toHaveBeenCalledTimes(1);
	}, 15_000);

	it('gives a person a code for a new PIN', async () => {
		const t = make();
		await t.until('Rohan Sen');
		t.press('Reset PIN…');
		expect(t.text()).toContain('This makes a code for Rohan to choose a new PIN.');
		t.send();
		expect(t.api.resetAccount).not.toHaveBeenCalled();
		t.api.resetAccount.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		t.type(PIN, '111111');
		t.send();
		expect(t.button('Making…').disabled).toBe(true);
		await t.until('Wrong PIN or password.');
		t.type(PIN, '246810');
		t.send();
		await t.until('Rohan chooses a new PIN.');
		expect(t.api.resetAccount).toHaveBeenLastCalledWith(ROHAN.id, '246810');
		expect(t.dialog()).toBe('Rohan Sen can choose a new PIN');
		t.is('expired');
		await t.until('ended: make a new one');
		t.press('New code');
		expect(t.dialog()).toBe("Reset Rohan's PIN");
		t.press('Cancel');
	}, 15_000);

	it('removes a person with your PIN', async () => {
		const t = make();
		await t.until('Rohan Sen');
		t.press('Remove…');
		expect(t.text()).toContain('Audit keeps the name.');
		t.type(PIN, '246810');
		t.send();
		expect(t.button('Removing…').disabled).toBe(true);
		await vi.waitFor(() => {
			t.fixture.detectChanges();
			expect(t.dialog()).toBeNull();
		});
		expect(t.api.removeAccount).toHaveBeenCalledWith(ROHAN.id, '246810');
	});

	it('closes a dialog with Escape', async () => {
		const t = make();
		await t.until('Rohan Sen');
		for (const open of ['Reset PIN…', 'Add an account…']) {
			t.press(open);
			expect(t.dialog()).not.toBeNull();
			document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			t.fixture.detectChanges();
			expect(t.dialog()).toBeNull();
		}
		await filled(t);
		t.type(PIN, '246810');
		t.send();
		await t.until('Waiting for Rohan');
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		t.fixture.detectChanges();
		expect(t.dialog()).toBeNull();
	});
});
