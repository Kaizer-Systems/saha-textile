import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { LockPage } from './lock-page';
import { ApiError, ConsoleApi } from '../data/console-api';

/** The page's members these tests use (protected on the component). */
interface Page {
	pin: () => string;
	message: () => string;
	wrongPin: () => boolean;
	status: { data: () => unknown };
	typed(v: string): void;
	submit(): Promise<void>;
}

function make(refusal: Error) {
	const api = {
		lockStatus: vi.fn(async () => ({
			unlocked: false,
			pinSet: true,
			passwordSet: false,
			preferred: 'pin',
			lockedUntil: null,
			triesLeft: 4,
		})),
		unlock: vi.fn(async () => {
			throw refusal;
		}),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigateByUrl: vi.fn(async () => true) } },
		],
	});
	TestBed.overrideComponent(LockPage, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(LockPage);
	const c = fixture.componentInstance as unknown as Page;
	const boxes = { clear: vi.fn(), wrong: vi.fn() };
	Object.defineProperty(c, 'pins', { value: () => boxes });
	Object.defineProperty(c, 'passwordBox', { value: () => undefined });
	fixture.detectChanges();
	return { c, api, boxes };
}

describe('a wrong PIN on the lock screen (R2, G-21 and G-P3)', () => {
	it('says "Wrong PIN. Try again." over the boxes, turns them red and shakes them, until a digit is typed again', async () => {
		const { c, api, boxes } = make(new ApiError('Wrong PIN or password.', 401));
		await vi.waitFor(() => expect(c.status.data()).toBeTruthy());
		c.typed('135790');
		await c.submit();
		expect(api.unlock).toHaveBeenCalledWith({ pin: '135790' });
		expect(c.wrongPin()).toBe(true);
		expect(c.message()).toBe('');
		expect(boxes.wrong).toHaveBeenCalled();
		expect(boxes.clear).not.toHaveBeenCalled();
		// The boxes emptying keeps the line; the first new digit ends it.
		c.typed('');
		expect(c.wrongPin()).toBe(true);
		c.typed('1');
		expect(c.wrongPin()).toBe(false);
		expect(c.pin()).toBe('1');
	});

	it('keeps the console’s own words when the refusal is a lock or not a wrong PIN', async () => {
		const locked = make(new ApiError('Locked after too many wrong tries.', 401));
		await vi.waitFor(() => expect(locked.c.status.data()).toBeTruthy());
		locked.c.typed('135790');
		await locked.c.submit();
		expect(locked.c.wrongPin()).toBe(false);
		expect(locked.c.message()).toBe('Locked after too many wrong tries.');
		expect(locked.boxes.clear).toHaveBeenCalled();
		const down = make(new ApiError('The console API is not answering.', 503));
		await vi.waitFor(() => expect(down.c.status.data()).toBeTruthy());
		down.c.typed('135790');
		await down.c.submit();
		expect(down.c.wrongPin()).toBe(false);
		expect(down.c.message()).toBe('The console API is not answering.');
	});
});
