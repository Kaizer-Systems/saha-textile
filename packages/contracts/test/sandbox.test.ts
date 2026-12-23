import { describe, expect, it } from 'vitest';

import {
	SandboxOutboxResponse,
	SandboxRole,
	SandboxSignInRequest,
	SandboxSignInResponse,
	SandboxSnapshotFile,
	SandboxStatusResponse,
} from '../src/sandbox';

describe('the API sandbox shapes', () => {
	it('signs in as one of the five roles the bar offers', () => {
		expect(SandboxRole.options).toEqual(['administrator', 'store-manager', 'accountant', 'customer', 'signed-out']);
		expect(SandboxSignInRequest.safeParse({ role: 'customer' }).success).toBe(true);
		expect(SandboxSignInRequest.safeParse({ role: 'owner' }).success).toBe(false);
		expect(
			SandboxSignInResponse.parse({
				role: 'signed-out',
				audience: null,
				name: null,
				email: null,
				csrfToken: null,
			}),
		).toMatchObject({ audience: null });
	});

	it('lists what would have been sent, and when the data resets', () => {
		expect(
			SandboxOutboxResponse.parse({
				entries: [
					{
						id: 'sbx_1',
						kind: 'eWayBill',
						to: 'E-way bill portal',
						subject: 'Generate',
						details: {},
						createdAt: '2026-12-02T00:00:00Z',
					},
				],
				total: 1,
			}).entries,
		).toHaveLength(1);
		expect(
			SandboxStatusResponse.safeParse({
				mode: 'sandbox',
				roles: ['customer'],
				lastResetAt: null,
				nextResetAt: '2026-12-02T21:30:00.000Z',
				outboxTotal: 0,
			}).success,
		).toBe(true);
	});

	it('checks the saved demo copy file', () => {
		expect(
			SandboxSnapshotFile.safeParse({
				database: 'x_sandbox',
				takenAt: '2026-12-19T04:30:00.000Z',
				collections: { a: [{}] },
			}).success,
		).toBe(true);
		expect(SandboxSnapshotFile.safeParse({ database: '', takenAt: 't', collections: {} }).success).toBe(false);
	});
});
