import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConsoleApi } from './console-api';
import { injectMe } from './me';
import { ConsoleSession } from './session';

afterEach(() => sessionStorage.clear());

function make() {
	const lockStatus = vi.fn(async () => ({ unlocked: true, account: { id: 'asha-1', name: 'Asha Roy' } }));
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.configureTestingModule({
		providers: [provideTanStackQuery(queries), { provide: ConsoleApi, useValue: { lockStatus } }],
	});
	const me = TestBed.runInInjectionContext(() => injectMe());
	return { me, lockStatus, queries, session: TestBed.inject(ConsoleSession) };
}

describe('the signed-in person', () => {
	it('is asked for only once a session is open', async () => {
		const { me, lockStatus, session } = make();
		TestBed.tick();
		expect(me.person()).toBeNull();
		expect(lockStatus).not.toHaveBeenCalled();
		session.set('token-1');
		await vi.waitFor(() => {
			TestBed.tick();
			expect(me.person()).toMatchObject({ name: 'Asha Roy' });
		});
	});

	it('is read again everywhere they show when their name or picture changes', async () => {
		const { me, queries } = make();
		const read = vi.spyOn(queries, 'invalidateQueries').mockResolvedValue();
		await me.changed();
		expect(read.mock.calls.map(([q]) => q?.queryKey?.[0])).toEqual(['me', 'accounts', 'audit', 'lock-status']);
	});
});
