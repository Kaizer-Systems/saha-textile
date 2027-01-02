import type { AccountsTemplate } from '@saha-textile/contracts';
import { DUE_DATES, DUE_DATES_V3 } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';

import { memoryTemplateStores } from './accounts-templates-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('at_problem_');

/** A tax rule set's entries on a day, from the version installed (accounts templates T2; RS-DUE for GST due dates). */

const at = '2026-11-24T10:00:00.000Z';
const serviceFor = (rows: AccountsTemplate[] = [], installs = [] as never[]) => {
	const stores = memoryTemplateStores(rows, installs);
	return {
		stores,
		service: new AccountsTemplatesService(stores.templates, stores.installs, {
			getProfile: async () => null,
		} as never),
	};
};

/** A template that is not a tax rule set (a statement layout). */
const layout: AccountsTemplate = {
	id: 'tpl_rs_layout',
	code: 'RS-LAYOUT',
	kind: 'report',
	name: 'A layout',
	description: '',
	appliesTo: { all: true, kinds: [] },
	draft: null,
	versions: [
		{
			version: 1,
			validFrom: '2017-07-01',
			validTo: null,
			source: '',
			caReview: 'pending',
			notes: '',
			content: { kind: 'report', columns: 'thisAndLast', notes: false, level: null, lines: [] },
			publishedAt: at,
			publishedBy: 'usr_ca',
		},
	],
	createdAt: at,
	updatedAt: at,
};

describe('a template saved or read as something else', () => {
	it('names no TDS section where the books have no TDS rule set', async () => {
		const { service } = serviceFor([{ ...layout, id: 'tpl_rs_tds', code: 'RS-TDS' }]);
		expect(await service.tdsSectionsOn('2026-11-24')).toEqual([]);
	});

	it('refuses a draft saved over someone else’s, in words, and passes any other failure on', async () => {
		const { service, stores } = serviceFor([layout]);
		const draft = {
			content: layout.versions[0]!.content,
			validFrom: '2026-12-01',
			source: '',
			notes: 'Mine',
			expectedUpdatedAt: '2026-11-20T10:00:00.000Z',
		} as never;
		await expect(service.saveDraft('RS-LAYOUT', draft, 'usr_ca')).rejects.toMatchObject({
			status: 409,
			response: { message: 'template_changed' },
		});
		vi.spyOn(stores.templates, 'save').mockRejectedValueOnce(new Error('disk full'));
		await expect(service.saveDraft('RS-LAYOUT', draft, 'usr_ca')).rejects.toThrow('disk full');
		expect(stores.templates.rows.find((row) => row.code === 'RS-LAYOUT')?.draft).toBeNull();
	});
});

describe('a tax rule set’s entries on a day', () => {
	it('reads the starter due-date rules from the version installed, installing the newest the first time', async () => {
		const { service, stores } = serviceFor();
		// The newest version (v3, published 26 Dec 2026): the other taxpayers' returns, GSTR-4 in two spans of years.
		const inForce = DUE_DATES_V3.entries.filter((e) => e.to === null);
		expect(await service.ruleSetEntries('RS-DUE')).toEqual(DUE_DATES_V3.entries);
		expect(stores.installs.rows.map((i) => [i.code, i.version])).toEqual([['RS-DUE', 3]]);
		// F-01: a day before the version's publish day still reads the installed version, entry by entry: v1's rules and
		// the added returns whose own law dates have begun (IFF and PMT-06 from 2021, CMP-08 from 2019…).
		expect(await service.ruleSetEntries('RS-DUE', '2026-11-24')).toEqual(inForce);
		expect((await service.ruleSetEntries('RS-DUE', '2019-06-01')).map((e) => e.key)).toEqual(
			DUE_DATES.entries
				.filter((e) => e.from <= '2019-06-01')
				.map((e) => e.key)
				.concat(['cmp08_quarter', 'gstr6_monthly']),
		);
		// A day before the entries' law dates has none.
		expect(await service.ruleSetEntries('RS-DUE', '2017-06-30')).toEqual([]);
	});

	it('gives nothing for a set that doesn’t exist, one installed at no version, or a template that isn’t tax rules', async () => {
		expect(await serviceFor().service.ruleSetEntries('RS-NONE', '2026-11-28')).toEqual([]);
		const notInstalled = serviceFor([], [
			{ code: 'RS-DUE', version: 0, installedAt: at, installedBy: null },
		] as never[]);
		expect(await notInstalled.service.ruleSetEntries('RS-DUE', '2026-11-28')).toEqual([]);
		expect(await serviceFor([layout]).service.ruleSetEntries('RS-LAYOUT', '2026-11-28')).toEqual([]);
	});
});
