import { type CompanyNames, CompanyNamesOverTime, CompanyProfile } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { CompanyController } from '../src/company/company.controller';
import { CompanyService } from '../src/company/company.service';

/** Settings › Company lists the earlier names and the next, each change with the person who wrote it down. */
const row = (id: string, from: string | null, legalName: string, recordedBy: string | null): CompanyNames => ({
	...{ id, from, legalName, tradeName: '', pan: null, recordedBy, reason: null, kind: from ? 'day' : 'first' },
	recordedAt: `${from ?? '2024-04-02'}T05:00:00.000Z`,
});

function routes(names: CompanyNames[] | undefined, people: Record<string, string> | null) {
	const namesOf = vi.fn(
		async (ids: readonly string[]) => new Map(ids.flatMap((id) => (people?.[id] ? [[id, people[id]]] : []))),
	);
	// A company whose names never changed keeps no list of them.
	const profile = names && CompanyProfile.parse({ legalName: 'K.R. Marketing', ...(names.length ? { names } : {}) });
	const service = new CompanyService(
		{ getProfile: async () => profile ?? null } as never,
		{} as never,
		{} as never,
		{} as never,
		...([null, null, null, null, null, null, null, null, null, null] as const),
		people ? { namesOf, findById: async () => null } : null,
	);
	return { controller: new CompanyController(service), namesOf };
}

describe('the company’s names over time', () => {
	const rows = [
		row('a', null, 'K.R. Traders', null),
		row('b', '2025-04-01', 'K.R. Textiles', 'adm_gone'),
		row('c', '2026-04-01', 'K.R. Marketing', 'adm_1'),
	];

	it('name who changed each, and nobody for a person the staff list does not have', async () => {
		const { controller, namesOf } = routes(rows, { adm_1: 'Anita Sen' });
		const listed = CompanyNamesOverTime.parse(await controller.names());
		expect(listed).toMatchObject({
			since: '2026-04-01',
			rows: [
				{ id: 'b', names: ['K.R. Textiles'], to: '2026-03-31', by: 'Anita Sen' },
				{ id: 'a', names: ['K.R. Traders'], to: '2025-03-31', by: null },
			],
		});
		expect(namesOf).toHaveBeenCalledExactlyOnceWith(['adm_1', 'adm_gone']);
		const first = [row('a', null, 'K.R. Traders', null), { ...row('b', '2025-04-01', 'K.R. Textiles', null) }];
		expect((await routes(first, { adm_1: 'Anita Sen' }).controller.names()).rows[0]?.by).toBeNull();
		expect((await routes(rows, null).controller.names()).rows[0]?.by).toBeNull();
	});

	it('take back one only for somebody who may change the company, and only one that is there', async () => {
		const { controller } = routes(rows, null);
		const undo = (...permissions: string[]) =>
			controller.undoNames('gone', { expectedUpdatedAt: null }, { userId: 'adm_1', permissions } as never);
		const refused = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });
		await expect(undo('setting.index')).rejects.toMatchObject(refused('company_edit_needed'));
		await expect(undo('company.edit')).rejects.toMatchObject(refused('detail_row_unknown'));
		const by = { userId: 'adm_1', permissions: ['company.edit'] } as never;
		for (const never of [undefined, []])
			await expect(
				routes(never, null).controller.undoNames('b', { expectedUpdatedAt: null }, by),
			).rejects.toMatchObject(refused('detail_row_unknown'));
	});

	it('are none for a company nobody has saved, or whose names never changed', async () => {
		expect(await routes(undefined, {}).controller.names()).toEqual({ since: null, rows: [] });
		expect(await routes([], {}).controller.names()).toEqual({ since: null, rows: [] });
	});
});
