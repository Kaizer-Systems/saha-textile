import { describe, expect, it, vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';

/**
 * AT3: setting up a firm's or an LLP's books makes each partner's ledgers from Settings › Company: capital (an LLP's
 * contribution) and, with fixed capital, a current account. Each plays its own role, so it is never made twice. They are
 * added in the step that sets the books up, each with its line in the edit log.
 */

const GROUPS = [
	{ id: 'grp_capital_account', systemKey: 'capital_account', nature: 'liability' },
	{ id: 'grp_partners_current', systemKey: 'partners_current', nature: 'liability' },
];
const TX = { session: 'tx' };
/** A partner id long enough that its role is cut at 60 characters. */
const LONG_ID = `Partner-${'9'.repeat(60)}`;

type Saved = { id: string; name: string; groupId: string; roles: string[]; active?: boolean };
function build(profile: unknown, groups: readonly unknown[] = GROUPS) {
	const saved: Saved[] = [];
	const books = {
		chartIn: vi.fn(async (_context: unknown) => ({ groups, ledgers: [...saved] })),
		addLedgers: async (ledgers: readonly Saved[], context: unknown) => {
			expect(context).toBe(TX);
			saved.push(...ledgers);
		},
	};
	const appendAll = vi.fn(async (_rows: { action: string; entityId: string }[], _context: unknown) => undefined);
	const templates = {
		booksSetUp: async () => false,
		startingChart: async () => ({ chart: { groups: [], ledgers: [] } }),
		installUnlocked: vi.fn(async () => undefined),
		library: async () => 'library',
	};
	const unused = {} as never;
	const service = new LedgerService(
		books as never,
		unused,
		unused,
		{ getProfile: async () => profile } as never,
		unused,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work(TX) } as never,
		{ appendAll } as never,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		templates as never,
	);
	return { service, saved, books, templates, appendAll };
}
const made = (saved: { name: string; groupId: string; roles: string[] }[]) =>
	saved.map((l) => [l.name, l.groupId, l.roles]);

describe('partners’ ledgers at set-up', () => {
	it('makes a firm’s partners their capital and, with fixed capital, current accounts, once', async () => {
		const { service, saved, books, templates, appendAll } = build({
			kind: 'partnership',
			partnersCapital: 'fixed_with_current',
			partners: [
				{ id: 'Prt-01', name: 'Rina Das' },
				{ id: LONG_ID, name: 'Amit Sen' },
			],
		});
		expect(await service.setUpBooks('adm_owner')).toBe('library');
		expect(templates.installUnlocked).toHaveBeenCalledWith('adm_owner', expect.any(Date), TX, 'partnership');
		const cut = `partner_capital_partner_${'9'.repeat(60)}`.slice(0, 60);
		expect(cut).toHaveLength(60);
		expect(made(saved)).toEqual([
			['Rina Das capital', 'grp_capital_account', ['partner_capital_prt_01']],
			['Rina Das current account', 'grp_partners_current', ['partner_current_prt_01']],
			['Amit Sen capital', 'grp_capital_account', [cut]],
			[
				'Amit Sen current account',
				'grp_partners_current',
				[`partner_current_partner_${'9'.repeat(60)}`.slice(0, 60)],
			],
		]);
		// The chart is read in the step, which has added to it, and each ledger has its line in the edit log.
		expect(books.chartIn.mock.calls.every(([context]) => context === TX)).toBe(true);
		expect(appendAll.mock.calls.map(([rows, context]) => [rows.map((row) => row.entityId), context])).toEqual([
			[saved.map(({ id }) => id), TX],
		]);
		// Setting up again finds every one by its role, and logs nothing.
		await service.setUpBooks('adm_owner');
		expect([saved.length, appendAll.mock.calls.length]).toEqual([4, 1]);
	});

	it('makes another for a role whose ledger was switched off, under an id of its own', async () => {
		const { service, saved } = build({ kind: 'llp', partners: [{ id: 'p1', name: 'Shreya Ghosh' }] });
		await service.setUpBooks(null);
		const [first] = saved;
		Object.assign(first as Saved, { active: false });
		await service.setUpBooks(null);
		expect(made(saved)).toEqual(Array(2).fill(['Shreya Ghosh contribution', 'grp_capital_account', first?.roles]));
		expect(saved[1]?.id).not.toBe(first?.id);
	});

	it('refuses the whole set-up when the chart has no group for them', async () => {
		const { service, saved } = build({ kind: 'llp', partners: [{ id: 'p1', name: 'Shreya Ghosh' }] }, []);
		await expect(service.setUpBooks(null)).rejects.toMatchObject({ response: { message: 'books_not_set_up' } });
		expect(saved).toEqual([]);
	});

	it('names an LLP’s capital its contribution, and makes no current account when capital fluctuates', async () => {
		const { service, saved } = build({
			kind: 'llp',
			partnersCapital: 'fluctuating',
			partners: [{ id: 'p1', name: 'Shreya Ghosh' }],
		});
		await service.setUpBooks(null);
		expect(made(saved)).toEqual([['Shreya Ghosh contribution', 'grp_capital_account', ['partner_capital_p1']]]);
	});

	it('makes the share of profit ledger Year close posts to, once the chart has the appropriation account', async () => {
		const withAppropriation = [
			...GROUPS,
			{ id: 'grp_appropriation', systemKey: 'appropriation', nature: 'expense' },
		];
		const { service, saved } = build(
			{ kind: 'llp', partnersCapital: 'fluctuating', partners: [{ id: 'p1', name: 'Shreya Ghosh' }] },
			withAppropriation,
		);
		await service.setUpBooks('adm_owner');
		expect(made(saved)).toEqual([
			['Share of profit to partners', 'grp_appropriation', ['partners_profit_share']],
			['Shreya Ghosh contribution', 'grp_capital_account', ['partner_capital_p1']],
		]);
		await service.setUpBooks('adm_owner');
		expect(saved).toHaveLength(2);
	});

	it('makes nothing for a business with no profile yet, or one that has no partners', async () => {
		for (const profile of [null, { kind: 'proprietorship', partners: [{ id: 'p1', name: 'Owner' }] }]) {
			const { service, saved } = build(profile);
			expect(await service.setUpBooks(null)).toBe('library');
			expect(saved).toEqual([]);
		}
	});
});
