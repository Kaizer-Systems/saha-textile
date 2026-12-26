import { describe, expect, it, vi } from 'vitest';

import { KeptSignIns, type KeptSession } from '../src/sign-ins/kept-sign-ins';

const MARGIN = { marginMs: 60_000 };
const START = Date.parse('2026-12-20T10:00:00Z');

/** Kept sign-ins on a clock the test moves; each sign-in gives the next token, good for an hour. */
function setUp() {
	let now = START;
	const formers: Array<string | null> = [];
	const signIn = vi.fn(async (former: KeptSession | null): Promise<KeptSession> => {
		formers.push(former?.token ?? null);
		return { token: `token-${formers.length}`, expiresAt: now + 3_600_000 };
	});
	return { kept: new KeptSignIns(() => now), signIn, formers, pass: (ms: number) => (now += ms) };
}

describe('sign-ins kept for a provider', () => {
	it('keeps one per account until a minute before it ends, and tells the next sign-in which one it replaces', async () => {
		const { kept, signIn, formers, pass } = setUp();
		await expect(kept.get('a', signIn, MARGIN)).resolves.toMatchObject({ token: 'token-1' });
		pass(3_600_000 - 60_001);
		await expect(kept.get('a', signIn, MARGIN)).resolves.toMatchObject({ token: 'token-1' });
		pass(1);
		await expect(kept.get('a', signIn, MARGIN)).resolves.toMatchObject({ token: 'token-2' });
		await expect(kept.get('b', signIn, MARGIN)).resolves.toMatchObject({ token: 'token-3' });
		expect(formers).toEqual([null, 'token-1', null]);
	});

	it('uses the computer’s clock when it is given none', async () => {
		const kept = new KeptSignIns();
		const signIn = vi.fn(async () => ({ token: 't', expiresAt: Date.now() + 3_600_000 }));
		await kept.get('a', signIn, MARGIN);
		await kept.get('a', signIn, MARGIN);
		expect(signIn).toHaveBeenCalledOnce();
	});

	it('shares one sign-in between calls at the same moment, its failure too, and never keeps a failure', async () => {
		const { kept, signIn } = setUp();
		signIn.mockRejectedValueOnce(new Error('offline'));
		const crowd = await Promise.allSettled([1, 2, 3].map(() => kept.get('a', signIn, MARGIN)));
		expect(crowd.map((one) => one.status)).toEqual(['rejected', 'rejected', 'rejected']);
		expect(signIn).toHaveBeenCalledOnce();
		await expect(kept.get('a', signIn, MARGIN)).resolves.toMatchObject({ token: 'token-1' });
	});

	it('clears a sign-in that throws before it even asks', async () => {
		const { kept, signIn } = setUp();
		const broken = () => {
			throw new Error('no keys');
		};
		await expect(kept.get('a', broken, MARGIN)).rejects.toThrow('no keys');
		await expect(kept.get('a', signIn, MARGIN)).resolves.toMatchObject({ token: 'token-1' });
	});

	it('drops a token the provider refused for good, and keeps a newer one another call already has', async () => {
		const { kept, signIn } = setUp();
		await kept.get('a', signIn, MARGIN);
		signIn.mockRejectedValueOnce(new Error('offline'));
		await expect(kept.get('a', signIn, { ...MARGIN, stale: 'token-1' })).rejects.toThrow('offline');
		// The refused token is not handed out again after the failed sign-in.
		await expect(kept.get('a', signIn, MARGIN)).resolves.toMatchObject({ token: 'token-2' });
		await expect(kept.get('a', signIn, { ...MARGIN, stale: 'token-1' })).resolves.toMatchObject({
			token: 'token-2',
		});
	});

	it('takes a session made elsewhere, and forgets one, a sign-in under way included', async () => {
		const { kept, signIn } = setUp();
		kept.keep('a', { token: 'connected', expiresAt: START + 3_600_000 });
		await expect(kept.get('a', signIn, MARGIN)).resolves.toMatchObject({ token: 'connected' });
		kept.forget('a');
		const underWay = kept.get('a', signIn, MARGIN);
		kept.forget('a');
		// Its callers get their answer, but it is not kept for the next one.
		await expect(underWay).resolves.toMatchObject({ token: 'token-1' });
		await expect(kept.get('a', signIn, MARGIN)).resolves.toMatchObject({ token: 'token-2' });
	});
});
