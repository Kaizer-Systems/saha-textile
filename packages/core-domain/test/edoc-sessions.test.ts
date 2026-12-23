import { describe, expect, it, vi } from 'vitest';

import { LeasedEDocSessions } from '../src/edocs/edoc-sessions';
import { EDocUnavailableError, type EDocSession, type EDocSessionStore } from '../src/ports/edocs.port';
import type { JobLease, JobLeasePort } from '../src/ports/job-lease.port';

/** One lease per name at a time, as the database answers it. */
function memoryLeases(): JobLeasePort & { held: Set<string> } {
	const held = new Set<string>();
	const lease = (name: string, holder: string): JobLease => ({
		name,
		holder,
		token: `${name}:${holder}`,
		acquiredAt: new Date(0),
		until: new Date(0),
		nextRunAt: null,
		mark: null,
	});
	return {
		held,
		acquire: async (name, holder) => (held.has(name) ? null : (held.add(name), lease(name, holder))),
		renew: async (current) => current,
		release: async (current) => void held.delete(current.name),
		read: async () => null,
	};
}

function memoryStore(): EDocSessionStore & { rows: Map<string, EDocSession> } {
	const rows = new Map<string, EDocSession>();
	return {
		rows,
		get: async (key) => rows.get(key) ?? null,
		put: async (key, session) => void rows.set(key, session),
	};
}

const NOW = 1_000_000;
const options = { leaseMs: 60_000, waitMs: 1_000, pollMs: 100, now: () => NOW, sleep: async () => undefined };
const session = (token: string, expiresAt = NOW + 3_600_000): EDocSession => ({ token, secret: 'c2Vr', expiresAt });

describe('shared e-document sign-ins (A-08)', () => {
	it('signs in once for every copy, and every copy then uses the stored token', async () => {
		const store = memoryStore();
		const leases = memoryLeases();
		const signIn = vi.fn(async () => {
			await new Promise((done) => setTimeout(done, 5));
			return session('tok-1');
		});
		const copies = ['copy-a', 'copy-b', 'copy-c'].map(
			(holder) =>
				new LeasedEDocSessions(store, leases, holder, {
					...options,
					sleep: (ms) => new Promise((done) => setTimeout(done, ms / 50)),
				}),
		);
		const got = await Promise.all(
			copies.map((copy) => copy.session('irp:19AAACR5055K1Z5', signIn, { marginMs: 600_000 })),
		);
		expect(got.map((one) => one.token)).toEqual(['tok-1', 'tok-1', 'tok-1']);
		expect(signIn).toHaveBeenCalledExactlyOnceWith(false);
		expect(leases.held.size).toBe(0);
		await copies[0]?.session('irp:19AAACR5055K1Z5', signIn, { marginMs: 600_000 });
		expect(signIn).toHaveBeenCalledOnce();
	});

	it('signs in again when the token nears its end, and forces a fresh one after a refusal', async () => {
		const store = memoryStore();
		const copy = new LeasedEDocSessions(store, memoryLeases(), 'copy-a', options);
		store.rows.set('k', session('old', NOW + 60_000));
		const signIn = vi.fn(async (force: boolean) => session(force ? 'forced' : 'renewed'));
		await expect(copy.session('k', signIn, { marginMs: 600_000 })).resolves.toMatchObject({ token: 'renewed' });
		await expect(copy.session('k', signIn, { marginMs: 600_000, stale: 'renewed' })).resolves.toMatchObject({
			token: 'forced',
		});
		expect(store.rows.get('k')?.token).toBe('forced');
	});

	it('uses another copy’s new token after a refusal instead of signing in over it', async () => {
		const store = memoryStore();
		store.rows.set('k', session('new-from-copy-b'));
		const signIn = vi.fn(async () => session('never'));
		const copy = new LeasedEDocSessions(store, memoryLeases(), 'copy-a', options);
		await expect(copy.session('k', signIn, { marginMs: 600_000, stale: 'old' })).resolves.toMatchObject({
			token: 'new-from-copy-b',
		});
		expect(signIn).not.toHaveBeenCalled();
	});

	it('takes the session another copy made while it waited, and re-reads under the lease before signing in', async () => {
		const store = memoryStore();
		const leases = memoryLeases();
		leases.held.add('edoc-session:k');
		const signIn = vi.fn(async () => session('mine'));
		const copy = new LeasedEDocSessions(store, leases, 'copy-a', {
			...options,
			sleep: async () => void store.rows.set('k', session('theirs')),
		});
		await expect(copy.session('k', signIn, { marginMs: 600_000 })).resolves.toMatchObject({ token: 'theirs' });
		expect(signIn).not.toHaveBeenCalled();

		// The lease is free, but another copy stored a session between this copy's first read and its lease.
		const racing = memoryStore();
		let reads = 0;
		const late: EDocSessionStore = {
			get: async (key) => (reads++ === 0 ? null : racing.get(key)),
			put: racing.put,
		};
		racing.rows.set('k', session('just-made'));
		const second = new LeasedEDocSessions(late, memoryLeases(), 'copy-b', options);
		await expect(second.session('k', signIn, { marginMs: 600_000 })).resolves.toMatchObject({ token: 'just-made' });
		expect(signIn).not.toHaveBeenCalled();
	});

	it('gives up after its wait when another copy holds the sign-in, and gives the lease back when a sign-in fails', async () => {
		let now = NOW;
		const leases = memoryLeases();
		leases.held.add('edoc-session:k');
		const copy = new LeasedEDocSessions(memoryStore(), leases, 'copy-a', {
			...options,
			now: () => now,
			sleep: async (ms) => void (now += ms),
		});
		await expect(copy.session('k', async () => session('x'), { marginMs: 0 })).rejects.toThrow(
			EDocUnavailableError,
		);
		await expect(copy.session('k', async () => session('x'), { marginMs: 0 })).rejects.toThrow('edoc_signin_busy');

		const free = memoryLeases();
		const failing = new LeasedEDocSessions(memoryStore(), free, 'copy-b', options);
		await expect(failing.session('k', () => Promise.reject(new Error('refused')), { marginMs: 0 })).rejects.toThrow(
			'refused',
		);
		expect(free.held.size).toBe(0);
	});
});
