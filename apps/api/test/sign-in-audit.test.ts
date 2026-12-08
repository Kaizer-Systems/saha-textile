import { describe, expect, it, vi } from 'vitest';

import { SignInAuditService } from '../src/auth/sign-in-audit';

/** Brief 26 N10: sign-ins, failures, lock-outs and sign-outs in the audit trail, with hashed device and network marks. */
const config = { cookies: { csrfSecret: 'test-secret-for-signins' }, jwt: { refreshSecret: 'r' } } as never;
const UA =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

describe('sign-in records (N10)', () => {
	it('records a sign-in with the browser, hashed marks and the method, never the address', async () => {
		const append = vi.fn(async () => undefined);
		const service = new SignInAuditService(config, { append } as never);
		await service.record(
			'success',
			{ userId: 'adm_1', method: 'pin', userAgent: UA, ip: '203.0.113.9' },
			new Date('2026-11-27T04:30:00Z'),
		);
		const [entry] = append.mock.calls[0] as unknown as [
			Record<string, unknown> & { metadata: Record<string, unknown> },
		];
		expect(entry).toMatchObject({
			action: 'signin.success',
			actorUserId: 'adm_1',
			entityId: 'adm_1',
			severity: 'info',
			createdAt: '2026-11-27T04:30:00.000Z',
			metadata: { method: 'pin' },
		});
		expect(String(entry.metadata['device'])).toContain('Chrome');
		expect(entry.metadata['deviceMark']).toMatch(/^[0-9a-f]{8}$/);
		expect(entry.metadata['networkMark']).toMatch(/^[0-9a-f]{8}$/);
		expect(JSON.stringify(entry)).not.toContain('203.0.113.9');
		expect(entry.metadata).not.toHaveProperty('reason');
		expect(entry.metadata).not.toHaveProperty('unknownAccount');
	});

	it('marks a failure for an unknown login with its reason, and works without a browser or address', async () => {
		const append = vi.fn(async () => undefined);
		const service = new SignInAuditService(config, { append } as never);
		await service.record('failed', {
			userId: null,
			method: 'password',
			reason: 'no_such_login',
			userAgent: undefined,
			ip: undefined,
		});
		await service.record('locked', {
			userId: 'adm_1',
			method: 'pin',
			reason: 'pin_locked',
			userAgent: UA,
			ip: '::1',
		});
		await service.record('signout', { userId: 'adm_1', method: null, userAgent: UA, ip: '::1' });
		const entries = append.mock.calls.map(
			(c) => (c as unknown as [Record<string, unknown> & { metadata: Record<string, unknown> }])[0],
		);
		expect(entries[0]).toMatchObject({
			action: 'signin.failed',
			severity: 'warn',
			actorUserId: null,
			ipHash: null,
			userAgentHash: null,
			metadata: { reason: 'no_such_login', unknownAccount: true, deviceMark: null, networkMark: null },
		});
		expect(entries[1]).toMatchObject({ action: 'signin.locked', severity: 'warn' });
		expect(entries[2]).toMatchObject({ action: 'signin.signout', severity: 'info', metadata: { method: null } });
	});

	it('records nothing without the audit trail', async () => {
		await expect(
			new SignInAuditService(config).record('success', {
				userId: 'adm_1',
				method: 'password',
				userAgent: UA,
				ip: '::1',
			}),
		).resolves.toBeUndefined();
	});
});
