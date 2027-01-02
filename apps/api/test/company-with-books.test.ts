import { type CompanyProfileWrite, DetailChange } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { CompanyWithBooksController, CompanyWithBooksService } from '../src/ledger/company-with-books';

/** "Save and set up the books" on Settings › Company: judged by the company's own rules, saved by the ledger in one step. */
describe('the company saved with its books', () => {
	const profile = { kind: 'llp' } as CompanyProfileWrite;
	const person = (userId: string, ...permissions: string[]) => ({ userId, permissions }) as never;
	const body = { profile, expectedUpdatedAt: '2026-12-26T04:30:00.000Z' };

	it('asks the company’s own save, with who asks, whether they may and how a detail changed, and hands it to the ledger', async () => {
		const ready = { profile, save: async () => undefined };
		const profileToSave = vi.fn(async (..._asked: unknown[]) => ready);
		const saveWithBooks = vi.fn(async (company: () => Promise<typeof ready>, _by: string | null) => {
			return (await company()).profile;
		});
		const routes = new CompanyWithBooksController(
			new CompanyWithBooksService({ profileToSave } as never, { saveWithBooks } as never),
		);
		expect(await routes.save(body, person('adm_owner', 'company.edit'))).toBe(profile);
		expect(await routes.save(body, person('adm_ca', 'accounts_template.edit'))).toBe(profile);
		const change = DetailChange.parse({ kind: 'day', on: '2026-12-26' });
		expect(await routes.save({ ...body, change }, undefined)).toBe(profile);
		expect(profileToSave.mock.calls).toEqual([
			[profile, 'adm_owner', true, body.expectedUpdatedAt, undefined],
			[profile, 'adm_ca', false, body.expectedUpdatedAt, undefined],
			[profile, null, false, body.expectedUpdatedAt, change],
		]);
		expect(saveWithBooks.mock.calls.map(([, by]) => by)).toEqual(['adm_owner', 'adm_ca', null]);
	});
});
