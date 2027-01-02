import { BadRequestException } from '@nestjs/common';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';

/**
 * The ledgers the other taxpayers' payments post to, found by role or made once (G2, QRMP: the GST cash ledger,
 * composition tax and its payable), and a quarterly return's filing locking all three of its months (G8).
 */

const GROUPS = [
	{ id: 'grp_loans_and_advances', systemKey: 'loans_and_advances', nature: 'asset' },
	{ id: 'grp_duties_and_taxes', systemKey: 'duties_and_taxes', nature: 'liability' },
];
/** The step a new ledger and its line in the edit log are saved in. */
const STEP = { session: 'tx' };
const terms = (from: string, scheme: string) => ({ from, kind: 'regular', scheme });

function build(options: { ledgers?: unknown[]; groups?: unknown[] } = {}) {
	const books = {
		seedChart: vi.fn(async () => undefined),
		chart: vi.fn(async () => ({ groups: options.groups ?? GROUPS, ledgers: options.ledgers ?? [] })),
		addLedger: vi.fn(async (_ledger: unknown, _context: unknown) => undefined),
		ledgersOf: vi.fn(async (ids: readonly string[], _context: unknown) =>
			((options.ledgers ?? []) as { id: string }[]).filter(({ id }) => ids.includes(id)),
		),
	};
	const audit = { append: vi.fn(async (_line: unknown, _context: unknown) => undefined) };
	const withTransaction = vi.fn(async (work: (context: object) => Promise<unknown>, _options?: { apart?: boolean }) =>
		work(STEP),
	);
	// C-18: Mark filed reads the GSTIN's earlier filings first (none here).
	const gstReturns = { list: vi.fn(async () => []), insert: vi.fn(async () => undefined) };
	const registrations: Record<string, unknown> = {
		reg_q: { id: 'reg_q', gstin: '19AAACQ1234A1Z5', terms: [terms('2026-04-01', 'qrmp')] },
		reg_m: { id: 'reg_m', gstin: '19AAACM1234A1Z5', terms: [terms('2026-04-01', 'monthly')] },
		// Registered in the middle of December: no scheme on its first day.
		reg_new: { id: 'reg_new', gstin: '19AAACN1234A1Z5', terms: [terms('2026-12-10', 'qrmp')] },
	};
	const unused = {} as never;
	const service = new LedgerService(
		books as never,
		unused,
		unused,
		{ getRegistration: async (id: string) => registrations[id] ?? null, getProfile: async () => null } as never,
		unused,
		{ withTransaction } as never,
		audit as never,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		unused,
		gstReturns as never,
		unused,
		unused,
		{ startingChart: async () => ({ chart: { groups: [], ledgers: [] } }) } as never,
	);
	return { service, books, audit, gstReturns, withTransaction };
}

describe('a role’s first ledger made at the same moment twice (review B8)', () => {
	it('is made once: the second finds the first, and any other failure is passed on', async () => {
		const made = build();
		made.books.addLedger.mockImplementationOnce(async () => {
			throw new StaleRevisionError('ledger', 'led_role_customer_wallet');
		});
		made.books.chart
			.mockResolvedValueOnce({
				groups: [...GROUPS, { id: 'grp_cl', systemKey: 'current_liabilities', nature: 'liability' }],
				ledgers: [],
			})
			.mockResolvedValueOnce({
				groups: GROUPS,
				ledgers: [{ id: 'led_role_customer_wallet', active: true, roles: ['customer_wallet'] }],
			});
		expect(
			await made.service.ensureRoleLedger(
				'customer_wallet',
				'Customer wallet balances',
				'current_liabilities',
				null,
			),
		).toBe('led_role_customer_wallet');
		// The fixed id belongs to a switched-off ledger: one new active ledger under its own id, never the old one.
		const off = build({
			groups: [...GROUPS, { id: 'grp_cl', systemKey: 'current_liabilities', nature: 'liability' }],
		});
		off.books.addLedger.mockImplementationOnce(async () => {
			throw new StaleRevisionError('ledger', 'led_role_customer_wallet');
		});
		const id = await off.service.ensureRoleLedger(
			'customer_wallet',
			'Customer wallet balances',
			'current_liabilities',
			null,
		);
		expect(id).toMatch(/^led_[0-9a-f-]{36}$/);
		expect(off.books.addLedger).toHaveBeenCalledTimes(2);
		expect(off.books.addLedger).toHaveBeenLastCalledWith(
			expect.objectContaining({ id, roles: ['customer_wallet'], active: true }),
			STEP,
		);
		// Any other failure is passed on.
		const down = build({
			groups: [...GROUPS, { id: 'grp_cl', systemKey: 'current_liabilities', nature: 'liability' }],
		});
		const failure = new Error('db down');
		down.books.addLedger.mockImplementationOnce(async () => {
			throw failure;
		});
		await expect(
			down.service.ensureRoleLedger('customer_wallet', 'Customer wallet balances', 'current_liabilities', null),
		).rejects.toBe(failure);
	});
});

describe('a ledger the system adds the first time something posts to it', () => {
	const PAYABLE = { name: 'PF payable', groupId: 'grp_duties_and_taxes', active: true, expectedUpdatedAt: null };
	/** Books in which somebody else saved a ledger under the fixed id since they were read. */
	const beaten = (standing: object[]) => {
		const made = build();
		made.books.chart
			.mockResolvedValueOnce({ groups: GROUPS, ledgers: [] })
			.mockResolvedValueOnce({ groups: GROUPS, ledgers: standing });
		made.books.addLedger.mockImplementationOnce(async () => {
			throw new StaleRevisionError('ledger', 'taken');
		});
		return made;
	};

	it('is made under its fixed id, with its roles, and logged', async () => {
		const { service, books, audit } = build();
		const made = await service.addLedger(PAYABLE, 'adm_ca', ['pf'], 'led_role_pf');
		expect(made).toMatchObject({ id: 'led_role_pf', name: 'PF payable', roles: ['pf'], active: true });
		expect([books.addLedger.mock.calls, audit.append.mock.calls.length]).toEqual([[[made, STEP]], 1]);
	});

	it.each([
		[
			'made for a role, in a step of its own whatever step runs',
			{ apart: true },
			(s: LedgerService) => s.ensureRoleLedger('pf', 'PF payable', 'duties_and_taxes', 'adm_ca'),
		],
		['added by a person', undefined, (s: LedgerService) => s.addLedger(PAYABLE, 'adm_ca')],
	])('is saved with its line in one step: one %s', async (_, step, add) => {
		const { service, books, audit, withTransaction } = build();
		await add(service);
		expect(withTransaction.mock.calls.map(([, options]) => options)).toEqual([step]);
		expect([books.addLedger.mock.calls[0]?.[1], audit.append.mock.calls[0]?.[1]]).toEqual([STEP, STEP]);
		// Its line can't be written: whoever asked for the ledger hears so.
		const full = build();
		full.audit.append.mockRejectedValueOnce(new Error('disk_full'));
		await expect(add(full.service)).rejects.toThrow('disk_full');
	});

	it('is saved, with its line, in the step of what it is made for', async () => {
		const { service, books, audit, withTransaction } = build();
		const group = { id: 'grp_bank', nature: 'asset' as const };
		const made = await service.addLedgerIn(STEP, { name: 'HDFC current', group, active: false }, 'adm_ca');
		expect(made).toMatchObject({ name: 'HDFC current', groupId: 'grp_bank', nature: 'asset', active: false });
		expect(books.addLedger).toHaveBeenCalledExactlyOnceWith(made, STEP);
		expect(audit.append).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ action: 'accounts.ledger.create', entityId: made.id, actorUserId: 'adm_ca' }),
			STEP,
		);
		expect(withTransaction).not.toHaveBeenCalled();
	});

	it('is the one somebody else made at that moment: by its id where it plays no role, renamed or not', async () => {
		const other = { id: 'led_payroll_pfPayable', name: 'Provident fund', active: true };
		const { service, books, audit } = beaten([{ id: 'led_else', active: true }, other]);
		expect(await service.addLedger(PAYABLE, 'adm_ca', [], 'led_payroll_pfPayable')).toBe(other);
		expect([books.addLedger.mock.calls.length, audit.append.mock.calls.length]).toEqual([1, 0]);
	});

	it.each([
		['switched off', [], { active: false }],
		['of a ledger the role was taken from', ['pf'], { active: true, roles: [] }],
	])('is a new one under an id of its own when the fixed one is %s', async (_, roles, over) => {
		const { service, books, audit } = beaten([{ id: 'led_payroll_pfPayable', ...over }]);
		const made = await service.addLedger(PAYABLE, 'adm_ca', roles, 'led_payroll_pfPayable');
		expect(made).toMatchObject({ name: 'PF payable', roles, active: true });
		expect(made.id).toMatch(/^led_[0-9a-f-]{36}$/);
		expect(books.addLedger).toHaveBeenLastCalledWith(made, STEP);
		expect(audit.append).toHaveBeenCalledTimes(1);
	});
});

describe('a ledger playing a role', () => {
	it('is the active ledger with that role when the books have one', async () => {
		const { service, books } = build({
			ledgers: [
				{ id: 'led_old_cash', active: false, roles: ['gst_cash_ledger'] },
				{ id: 'led_gst_cash', active: true, roles: ['gst_cash_ledger'] },
			],
		});
		expect(
			await service.ensureRoleLedger(
				'gst_cash_ledger',
				'GST electronic cash ledger',
				'loans_and_advances',
				'adm_ca',
			),
		).toBe('led_gst_cash');
		expect(books.addLedger).not.toHaveBeenCalled();
	});

	it('is made once in the group with the system key, with that role, and logged', async () => {
		const { service, books, audit } = build({
			ledgers: [{ id: 'led_gst_cash_off', active: false, roles: ['gst_cash_ledger'] }],
		});
		const id = await service.ensureRoleLedger(
			'composition_tax_payable',
			'Composition tax payable',
			'duties_and_taxes',
			'adm_ca',
		);
		expect(id).toMatch(/^led_/);
		expect(books.addLedger).toHaveBeenCalledWith(
			expect.objectContaining({
				id,
				name: 'Composition tax payable',
				groupId: 'grp_duties_and_taxes',
				nature: 'liability',
				roles: ['composition_tax_payable'],
				active: true,
				updatedBy: 'adm_ca',
			}),
			STEP,
		);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				actorUserId: 'adm_ca',
				action: 'accounts.ledger.create',
				entityType: 'ledger',
				entityId: id,
			}),
			STEP,
		);
	});

	it('plays the roles it is given beside its own from the start (brief 26 revision 9, F7)', async () => {
		const { service, books } = build({
			groups: [...GROUPS, { id: 'grp_money', systemKey: 'money_on_its_way', nature: 'asset' }],
		});
		await service.ensureRoleLedger(
			'payment_method_clearing_pm_pine',
			'Pine Labs clearing',
			'money_on_its_way',
			null,
			['payment_method_clearing'],
		);
		expect(books.addLedger).toHaveBeenCalledWith(
			expect.objectContaining({
				groupId: 'grp_money',
				roles: ['payment_method_clearing_pm_pine', 'payment_method_clearing'],
			}),
			STEP,
		);
	});

	it('is refused when the books have no group to make it in', async () => {
		const refused = build({ groups: [] }).service.ensureRoleLedger(
			'composition_tax',
			'Composition tax',
			'indirect_expenses',
			null,
		);
		await expect(refused).rejects.toBeInstanceOf(BadRequestException);
		await expect(refused).rejects.toMatchObject({ response: { message: 'books_not_set_up' } });
	});
});

describe('the months a filing locks', () => {
	/** After the quarter is over, its figures approved: a return is marked filed only then. */
	const TODAY = new Date('2027-01-25T06:30:00.000Z');
	const filed = async (service: LedgerService, gstRegistrationId: string, returnType: string, month: string) => {
		Object.assign(service, { gstDrafts: { find: async () => ({ status: 'approved' }) } });
		const write = { gstRegistrationId, returnType, month, arn: 'AA1911260012345', filedOn: '2027-01-20' };
		return (await service.markFiled(write as never, undefined, TODAY)).months;
	};

	it('is the quarter’s three for a QRMP GSTIN’s quarterly GSTR-1 and GSTR-3B, and for CMP-08', async () => {
		const { service, gstReturns } = build();
		expect(await filed(service, 'reg_q', 'GSTR-3B', '2026-12')).toEqual(['2026-10', '2026-11', '2026-12']);
		expect(await filed(service, 'reg_q', 'IFF', '2026-10')).toEqual([]);
		expect(await filed(service, 'reg_m', 'GSTR-1', '2026-12')).toEqual([]);
		expect(gstReturns.insert).toHaveBeenCalledTimes(3);
	});

	it('reads no scheme in the month a GSTIN was registered in, so only CMP-08 covers a quarter', async () => {
		const { service } = build();
		expect(await filed(service, 'reg_new', 'GSTR-1', '2026-12')).toEqual([]);
		expect(await filed(service, 'reg_new', 'CMP-08', '2026-12')).toEqual(['2026-10', '2026-11', '2026-12']);
		// A month before it had no return to file.
		await expect(filed(service, 'reg_new', 'GSTR-1', '2026-11')).rejects.toMatchObject({
			response: { message: 'gst_period_before_registration:2026-12' },
		});
	});
});

describe('a ledger’s name on a paper', () => {
	it('is read for a ledger switched off since too, and is nothing for none or one not in the chart', async () => {
		const { service, books } = build({ ledgers: [{ id: 'led_sbi', name: 'SBI current', active: false }] });
		expect(await service.ledgerName('led_sbi')).toBe('SBI current');
		expect([await service.ledgerName(null), await service.ledgerName('led_gone')]).toEqual([null, null]);
		// For a voucher that keeps it, as the step that makes the voucher sees it.
		expect([await service.ledgerName('led_sbi', STEP), await service.ledgerName('led_gone', STEP)]).toEqual([
			'SBI current',
			null,
		]);
		expect(books.ledgersOf).toHaveBeenCalledWith(['led_sbi'], STEP);
	});
});
