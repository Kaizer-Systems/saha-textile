import { UnauthorizedException } from '@nestjs/common';
import type { BellLine } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AdminBellController } from '../src/admin/admin-bell.controller';
import type { AuthenticatedPrincipal } from '../src/auth/session.guard';

/** A person's own bell: what they read is theirs alone, whoever else asks ("Mark all as read", approved 22 Dec 2026). */
describe('what the signed-in person read in the bell', () => {
	const kept = new Map<string, BellLine[]>([['adm_2', [{ line: 'worklist', count: 4 }]]]);
	const reads = {
		find: vi.fn(async (id: string) => kept.get(id) ?? []),
		keep: vi.fn(async (_id: string, lines: readonly BellLine[]) => [...lines]),
	};
	const bell = new AdminBellController(reads);
	const person = (userId: string) => ({ userId }) as AuthenticatedPrincipal;

	it('reads and marks on the account of whoever asks', async () => {
		expect(await bell.read(person('adm_2'))).toEqual({ lines: [{ line: 'worklist', count: 4 }] });
		expect(await bell.read(person('adm_3'))).toEqual({ lines: [] });
		const lines = [{ line: 'storage', count: 91 }];
		expect(await bell.mark({ lines }, person('adm_3'))).toEqual({ lines });
		expect(reads.keep).toHaveBeenCalledExactlyOnceWith('adm_3', lines);
	});

	it('answers nobody without a session', async () => {
		await expect(bell.read()).rejects.toBeInstanceOf(UnauthorizedException);
		await expect(bell.mark({ lines: [{ line: 'worklist', count: 1 }] })).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
	});
});
