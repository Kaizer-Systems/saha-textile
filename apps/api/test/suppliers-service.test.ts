import { gstinCheckCharacter, type Supplier } from '@saha-textile/contracts';
import { GstinTakenError, StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { NO_PAPERS_BY_HAND } from '../src/infra/steps-by-hand';
import { refuse } from '../src/purchasing/purchasing-support';
import { SupplierDues } from '../src/purchasing/supplier-dues';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { NO_OPENINGS } from './no-openings';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/** Suppliers (s01–s03), with self-invoices on the statement (accounts brief D). Fakes for every store. */

const gstin = (body: string) => `${body}${gstinCheckCharacter(body)}`;
const BOSE = gstin('19AAAPB1234C1Z');
const SAME_PAN = gstin('10AAAPB1234C1Z');
const supplier = (id: string, patch: Record<string, unknown> = {}) => ({
	id,
	legalName: `Supplier ${id}`,
	shortName: '',
	kind: 'regular',
	gstin: null,
	pan: null,
	stateCode: '19',
	stateName: 'West Bengal',
	address: { line: 'Road', city: 'Kolkata', pin: '700001' },
	contactName: null,
	phone: null,
	email: null,
	paymentTermsDays: 30,
	usesItemCodes: false,
	notes: null,
	active: true,
	taxType: 'intra_state',
	createdAt: '2026-04-01T00:00:00.000Z',
	updatedAt: '2026-04-01T00:00:00.000Z',
	...patch,
});
const entry = (id: string, patch: Record<string, unknown> = {}) => ({
	id,
	supplierId: 'sup_a',
	status: 'posted',
	billDate: '2026-11-01',
	dueOn: '2026-12-01',
	totals: { totalINR: 1_000 },
	paidINR: 0,
	paymentStatus: 'unpaid',
	number: `PE/${id}`,
	billNumber: `B-${id}`,
	...patch,
});
const write = (patch: Record<string, unknown> = {}) =>
	({
		legalName: 'Bose Properties',
		shortName: '',
		kind: 'regular',
		gstin: BOSE,
		pan: null,
		stateCode: '19',
		address: { line: 'Road', city: 'Barasat', pin: '700124' },
		contactName: null,
		phone: null,
		email: null,
		paymentTermsDays: 30,
		usesItemCodes: false,
		notes: null,
		active: true,
		revision: 0,
		...patch,
	}) as never;

function setup(options: { hasDealings?: boolean; home?: string | null } = {}) {
	// The shop GSTIN's State; null while none is saved, when a save waits for it (audit MC-05).
	const home = options.home === undefined ? '19' : options.home;
	const saved: unknown[] = [];
	const records: { action: string; text: string }[] = [];
	const repo = {
		list: vi.fn(async () => ({ items: [supplier('sup_a'), supplier('sup_b'), supplier('sup_c')], total: 3 })),
		countActive: async () => ({ all: 2, inactive: 0 }),
		findById: vi.fn(async (id: string) =>
			id === 'sup_none'
				? null
				: id === 'sup_courier'
					? supplier(id, { deliversParcels: true })
					: id === 'sup_msg'
						? supplier(id, {
								prepaidUses: [
									{ id: 'ppu_1', date: '2026-10-31', amountINR: 1, note: '', journalVoucherId: 'jv' },
								],
							})
						: supplier(id),
		),
		findByGstin: async (value: string) => (value === BOSE ? supplier('sup_bose', { gstin: BOSE }) : null),
		findByPan: async () => [
			supplier('sup_bose', { gstin: BOSE }),
			supplier('sup_bihar', { gstin: SAME_PAN }),
			supplier('sup_nogst', { gstin: null }),
			supplier('sup_self', { gstin: SAME_PAN }),
		],
		// As the store does: a save over another revision than the one that stands is refused.
		save: vi.fn(async (s: { id: string }, _context?: unknown, revision = 0): Promise<void> => {
			const read = (await repo.findById.mock.results.at(-1)?.value) as Partial<Supplier> | undefined;
			const stands = read?.id === s.id ? (read.revision ?? 0) : 0;
			if (stands !== revision) throw new StaleRevisionError('supplier', s.id);
			saved.push(s);
		}),
		hasDealings: async () => options.hasDealings ?? false,
		softDelete: vi.fn(async () => undefined),
	};
	const entries = {
		openPayables: async () => [
			entry('e1'),
			entry('e2', { paidINR: 400 }),
			entry('e3', { supplierId: 'sup_b', paidINR: 1_000 }),
		],
		forSupplier: async (id: string) =>
			id === 'sup_a'
				? [
						entry('e1', { billDate: '2026-11-05', dueOn: '2026-12-05' }),
						entry('e2', { billDate: '2026-10-01', dueOn: '2026-10-31', paidINR: 400 }),
						entry('e4', { billDate: '2026-03-01', dueOn: '2026-04-01', paidINR: 1_000 }),
						entry('e6', { billDate: '2026-11-10', dueOn: '2026-12-10' }),
						entry('e5', { status: 'draft' }),
					]
				: [],
	};
	const returns = {
		forSupplier: async () => [
			{
				status: 'sent',
				sentAt: '2026-11-10T00:00:00.000Z',
				totalINR: 50,
				settlements: [],
				number: 'DN/1',
				id: 'r1',
			},
			{
				status: 'sent',
				sentAt: '2026-01-10T00:00:00.000Z',
				totalINR: 5,
				settlements: [],
				number: 'DN/0',
				id: 'r0',
			},
			{ status: 'draft', sentAt: null, totalINR: 9, settlements: [], number: null, id: 'r2' },
			// B7-ED5: sent this year and cancelled: no return this year.
			{
				status: 'cancelled',
				sentAt: '2026-11-12T00:00:00.000Z',
				totalINR: 70,
				settlements: [],
				number: 'DN/2',
				id: 'r3',
			},
		],
	};
	const support = {
		today: () => '2026-11-24',
		homeState: async () => home,
		homeStateOfStep: async () => {
			if (!home) throw refuse('shop_gstin_needed', "Save the shop's GSTIN in Settings › Shop details first.");
			return home;
		},
		nameOf: async (actor: string | null) => actor ?? 'System',
		record: vi.fn(async (r: { action: string; text: string }) => void records.push(r)),
		inTransaction: vi.fn(async (work: (context: object) => Promise<unknown>) => work({ session: 'tx' })),
		activity: vi.fn(async () => ['rows']),
		lastSave: vi.fn(async () => ({ by: 'u2', byName: 'Asha Pal', at: '2026-11-24T06:00:00.000Z' })),
		adding: async <T>(_kind: string, work: (context: unknown) => Promise<T>) => work({}),
	};
	const issued = [
		// Revision 10, H2: a bill from abroad's self-invoice is a tax document only, never owed again.
		{
			status: 'issued',
			taxableINR: 4_041.6,
			paidINR: 0,
			number: 'SI/2',
			date: '2026-11-01',
			id: 'si_do',
			rule: { name: 'Import of services' },
			cancelledAt: null,
			expenseBillId: 'eb_do',
		},
		{
			status: 'issued',
			taxableINR: 60_000,
			paidINR: 10_000,
			number: 'SI/1',
			date: '2026-11-21',
			id: 'si_1',
			rule: { name: 'Rent' },
			cancelledAt: null,
		},
		{
			status: 'draft',
			taxableINR: 5,
			paidINR: 0,
			number: null,
			date: null,
			id: 'si_2',
			rule: { name: 'Rent' },
			cancelledAt: null,
		},
		{
			status: 'issued',
			taxableINR: 100,
			paidINR: 200,
			number: 'SI/2',
			date: '2026-11-22',
			id: 'si_3',
			rule: { name: 'Rent' },
			cancelledAt: null,
		},
	];
	const selfInvoices = {
		openPayables: async () => issued.map((row) => ({ ...row, supplierId: 'sup_a' })),
		forSupplier: async (id = 'sup_a') => (id === 'sup_b' ? [] : issued),
	};
	const vouchers = { forSupplier: async () => [] };
	// A set-off recorded before set-offs settled bills is only on the business's account.
	const setOff = { at: '2026-11-22T06:00:00.000Z', documentId: 'jv_1', documentNumber: 'JV/1', note: 'Agreed' };
	const accounts = {
		balance: async (id: string) => (id === 'sup_c' ? -20 : 0),
		balances: async () => new Map([['sup_c', -20]]),
		list: async (id: string) => ({ rows: id === 'sup_c' ? [{ ...setOff, amountINR: -20 }] : [] }),
	};
	const itemCodes = { remember: vi.fn(async () => undefined) };
	const details = { keepParty: vi.fn(NO_PAPERS_BY_HAND.keepParty) };
	const service = new SuppliersService(
		repo as never,
		itemCodes as never,
		entries as never,
		{ forSupplier: async () => [] } as never,
		returns as never,
		support as never,
		selfInvoices as never,
		vouchers as never,
		{ list: async () => [] } as never,
		new SupplierDues(
			entries as never,
			{ list: async () => [] },
			selfInvoices as never,
			accounts as never,
			NO_OPENINGS,
		),
		accounts as never,
		NO_OPENINGS,
		null,
		null,
		details,
	);
	return { service, repo, saved, records, support, itemCodes, details };
}

describe('suppliers', () => {
	it('lists suppliers with what each is owed, how many bills and the last one', async () => {
		const { service } = setup();
		const page = await service.list({ filter: 'all', page: 1, pageSize: 25 } as never);
		expect(page.items.map((s) => [s.id, s.owedINR, s.purchaseCount, s.lastPurchaseOn])).toEqual([
			// 1,000 + 600 on two purchase entries, 50,000 on one self-invoice and 100 paid over on another.
			['sup_a', 51_500, 4, '2026-11-10'],
			['sup_b', 0, 0, null],
			// They owe us 20 (the set-off kept on their account): nothing is owed to them.
			['sup_c', 0, 0, null],
		]);
		expect(page.counts).toEqual({ all: 2, owed: 1, inactive: 0 });
	});

	it('sums the supplier page, with unpaid self-invoices owed and on the statement', async () => {
		const { service } = setup();
		const summary = await service.summary('sup_a');
		expect(summary).toMatchObject({
			// A self-invoice paid 100 over is netted, as the statement nets it.
			owedINR: 2_600 + 50_000 - 100,
			owedBills: 4,
			nextDueOn: '2026-10-31',
			boughtThisYearINR: 3_000,
			entriesThisYear: 3,
			returnedThisYearINR: 50,
			debitNotesThisYear: 1,
			oldestUnpaidDays: 54,
		});
		expect(summary.statement.filter((r) => r.kind === 'self_invoice').map((r) => r.documentNumber)).toEqual([
			'SI/1',
			'SI/2',
		]);
		const theirs = await setup().service.summary('sup_c');
		const row = theirs.statement.find((r) => r.kind === 'business_set_off');
		expect([row?.documentNumber, row?.paidOrCreditedINR, theirs.statement.at(-1)?.balanceINR]).toEqual([
			'JV/1',
			20,
			// The self-invoices of this test are every supplier's (60,000 + 100), less its debit notes (125) and the 20.
			60_100 - 125 - 20,
		]);
		const none = await setup().service.summary('sup_b');
		expect([none.oldestUnpaidDays, none.nextDueOn]).toEqual([null, null]);
		await expect(service.get('sup_none')).rejects.toThrow();
	});

	it('checks a GSTIN: its shape, State, PAN, and other suppliers with the same GSTIN or PAN', async () => {
		const { service } = setup();
		expect(await service.checkGstin('19AAAPB1234C1Z0', null)).toMatchObject({
			problem: expect.any(String),
			stateCode: null,
		});
		expect((await service.checkGstin('NOT A GSTIN', null)).expectedLastCharacter).toBeNull();
		const taken = await service.checkGstin(` ${BOSE.toLowerCase()} `, null);
		expect(taken).toMatchObject({
			problem: null,
			stateCode: '19',
			pan: 'AAAPB1234C',
			taxType: 'intra_state',
			sameGstin: { id: 'sup_bose', name: 'Supplier sup_bose' },
		});
		expect(taken.samePan.map((s) => s.id)).toEqual(['sup_bihar', 'sup_self']);
		const mine = await service.checkGstin(BOSE, 'sup_bose');
		expect(mine.sameGstin).toBeNull();
		expect((await service.checkGstin(SAME_PAN, 'sup_self')).samePan.map((s) => s.id)).toEqual(['sup_bose']);
	});

	it('waits for the shop GSTIN: the GSTIN line names no tax and a save is refused (MC-05)', async () => {
		const { service, saved } = setup({ home: null });
		const check = await service.checkGstin(SAME_PAN, null);
		expect(check).toMatchObject({ problem: null, stateCode: '10', taxType: null });
		await expect(service.create(write({ gstin: SAME_PAN, stateCode: '10' }), 'u1')).rejects.toMatchObject({
			response: { message: 'shop_gstin_needed' },
		});
		await expect(service.update('sup_bose', write({ paymentTermsDays: 45 }), 'u1')).rejects.toMatchObject({
			response: { message: 'shop_gstin_needed' },
		});
		expect(saved).toEqual([]);
	});

	it('is saved over the copy that was edited, never over somebody else’s newer one', async () => {
		const { service, repo, saved, support, records } = setup();
		await expect(service.update('sup_bose', write({ revision: undefined }), 'u1')).rejects.toMatchObject({
			response: { message: 'revision_required' },
		});
		const first = (params: object) => ({
			status: 409,
			response: { issues: [expect.objectContaining({ code: 'stale_revision', params })] },
		});
		const at = '2026-11-24T06:00:00.000Z';
		// Somebody else saved it since the form was opened, or in the same moment.
		await expect(service.update('sup_bose', write({ revision: 3 }), 'u1')).rejects.toMatchObject(
			first({ changedAt: at, changedBy: 'Asha Pal' }),
		);
		repo.save.mockRejectedValueOnce(new StaleRevisionError('supplier', 'sup_bose'));
		await expect(service.update('sup_bose', write(), 'u2')).rejects.toMatchObject(
			first({ changedAt: at, changedBy: 'Asha Pal', changedByYou: 1 }),
		);
		expect(support.lastSave).toHaveBeenCalledWith(['supplier', 'business'], 'sup_bose');
		expect([saved, records]).toEqual([[], []]);
		await service.update('sup_bose', write(), 'u1');
		expect(repo.save).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 1 }), expect.anything(), 0);
	});

	it('keeps the details its papers carry, and says in the edit log which kind of change it was', async () => {
		const { service, repo, details, support } = setup();
		const rows = [{ id: 'dtl_1' }];
		details.keepParty.mockResolvedValueOnce({ rows, said: { change: 'slip', took: ['PO/1'] } } as never);
		const change = { kind: 'slip', on: null, reason: 'One letter', take: ['po_1'] };
		const done = await service.update('sup_bose', write({ legalName: 'Bose Property', change }), 'u1');
		expect(done.details).toEqual(rows);
		expect(details.keepParty).toHaveBeenCalledWith(
			expect.objectContaining({
				subject: { kind: 'supplier', id: 'sup_bose' },
				rows: undefined,
				was: expect.objectContaining({ legalName: 'Supplier sup_bose' }),
				is: expect.objectContaining({ legalName: 'Bose Property' }),
				madeAt: '2026-04-01T00:00:00.000Z',
				change,
				by: 'u1',
			}),
			{ session: 'tx' },
		);
		expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ details: rows }), expect.anything(), 0);
		const [line] = support.record.mock.calls.at(-1) as unknown as [{ facts: object; diffs: { field: string }[] }];
		expect(line.facts).toEqual({ change: 'slip', took: ['PO/1'] });
		expect(line.diffs.map(({ field }) => field)).not.toContain('revision');
		expect(line.diffs.some(({ field }) => field.startsWith('details'))).toBe(false);
	});

	it('adds and changes suppliers, refusing a GSTIN another supplier has', async () => {
		const { service, saved, records, repo } = setup();
		await expect(service.create(write(), 'u1')).rejects.toMatchObject({ response: { message: 'gstin_taken' } });
		// Free when checked, taken by another save in the same moment, and nobody found under it: no name to give.
		repo.save.mockRejectedValueOnce(new GstinTakenError(SAME_PAN));
		const late = write({ gstin: SAME_PAN, stateCode: '10' });
		await expect(service.create(late, 'u1')).rejects.toMatchObject({
			response: {
				message: 'gstin_taken_elsewhere',
				issues: [{ message: `Another business already has GSTIN ${SAME_PAN}.`, params: { gstin: SAME_PAN } }],
			},
		});
		for (const failure of [new Error('db down'), new GstinTakenError(null)]) {
			repo.save.mockRejectedValueOnce(failure);
			const none = { kind: 'unregistered', gstin: null };
			await expect(service.create(write(none), 'u1')).rejects.toBe(failure);
		}
		const added = await service.create(write({ gstin: SAME_PAN, stateCode: '10' }), 'u1');
		expect(added).toMatchObject({ stateCode: '10', pan: 'AAAPB1234C', taxType: 'inter_state', stateName: 'Bihar' });
		const unregistered = await service.create(
			write({ kind: 'unregistered', gstin: null, pan: 'AAAPB1234C', stateCode: '99' }),
			null,
		);
		expect(unregistered).toMatchObject({ gstin: null, pan: 'AAAPB1234C', stateName: '99', abroad: null });
		// Brief 26 revision 10, H1: a supplier outside India keeps its country and currency, and bills carry no GST.
		const abroad = await service.create(
			write({
				legalName: 'DigitalOcean LLC',
				kind: 'unregistered',
				gstin: null,
				stateCode: '96',
				address: { line: '101 Avenue of the Americas', city: 'New York', pin: 'NY 10013' },
				abroad: { countryCode: 'US', currency: 'USD' },
			}),
			null,
		);
		expect(abroad).toMatchObject({
			stateCode: '96',
			stateName: 'Outside India · United States',
			abroad: { countryCode: 'US', currency: 'USD' },
			taxType: 'none',
		});
		records.pop();
		expect(records.map((r) => r.text)).toEqual([
			expect.stringContaining(`(GSTIN ${SAME_PAN}, Bihar)`),
			expect.stringContaining('(unregistered)'),
		]);
		const changed = await service.update('sup_bose', write({ paymentTermsDays: 45 }), 'u1');
		expect(changed.createdAt).toBe('2026-04-01T00:00:00.000Z');
		expect(records.at(-1)?.text).toContain('paymentTermsDays 30 → 45');
		await service.update(
			'sup_x',
			write({
				gstin: null,
				kind: 'unregistered',
				legalName: 'Supplier sup_x',
				stateCode: '19',
				paymentTermsDays: 30,
			}),
			'u1',
		);
		expect(records.at(-1)?.text).toContain('kind regular → unregistered');
		const same = write({ gstin: null, kind: 'regular', legalName: 'Supplier sup_y' });
		await service.update('sup_y', same, 'u1');
		expect(records.at(-1)?.text).toContain('address.city Kolkata → Barasat; address.pin 700001 → 700124');
		// The same form saved again over what is there now names no field.
		repo.findById.mockResolvedValueOnce(saved.at(-1) as never).mockResolvedValueOnce(saved.at(-1) as never);
		await service.update('sup_y', { ...(same as object), revision: 1 } as never, 'u1');
		expect(records.at(-1)?.text).toMatch(/changed supplier Supplier sup_y\.$/);
		expect(saved).toHaveLength(7);
		const unknownState = await service.create(write({ gstin: gstin('00AAAPB1234C1Z'), stateCode: '00' }), 'u1');
		expect(unknownState.stateName).toBe('00');
		expect(records.at(-1)?.text).toContain(', 00)');
	});

	it('deletes only a supplier with no documents, and shows its activity and remembers its item codes', async () => {
		const blocked = setup({ hasDealings: true });
		await expect(blocked.service.remove('sup_a', 'u1')).rejects.toMatchObject({
			response: { message: 'supplier_has_documents' },
		});
		expect(blocked.repo.softDelete).not.toHaveBeenCalled();
		const { service, repo, support, itemCodes } = setup();
		await service.remove('sup_a', 'u1');
		expect(repo.softDelete).toHaveBeenCalledWith('sup_a', 'u1', expect.any(String));
		expect(await service.activity('sup_a')).toEqual(['rows']);
		expect(support.activity).toHaveBeenCalledWith('supplier', ['sup_a']);
		await service.rememberCode('sup_a', 'NW-12', 'var_1');
		expect(itemCodes.remember).toHaveBeenCalledWith('sup_a', 'NW-12', 'var_1');
	});
});

describe('a supplier’s Udyam (MSME) registration', () => {
	const MSME = { udyam: 'UDYAM-WB-10-0012345', size: 'micro', activity: 'manufacturer', agreedDays: null };

	it('keeps their answer, and a form that does not ask leaves it as it was', async () => {
		const { service, repo, records } = setup();
		const [micro, none, unasked] = [
			supplier('sup_bose', { gstin: BOSE, msme: MSME }),
			supplier('sup_bose', { gstin: BOSE, msme: null }),
			supplier('sup_bose', { gstin: BOSE }),
		];
		// Read before the step and again inside it.
		const was = (previous: object) =>
			void repo.findById.mockResolvedValueOnce(previous as never).mockResolvedValueOnce(previous as never);
		// Nobody has asked: the record says nothing, and the activity names no change.
		was(unasked);
		expect(await service.update('sup_bose', write(), 'u1')).not.toHaveProperty('msme');
		expect(records.at(-1)?.text).not.toContain('Udyam');
		was(unasked);
		expect(await service.update('sup_bose', write({ msme: MSME }), 'u1')).toMatchObject({ msme: MSME });
		expect(records.at(-1)?.text).toContain(
			'Udyam registration not asked → UDYAM-WB-10-0012345 (micro manufacturer, no days agreed in writing)',
		);
		was(micro);
		expect(await service.update('sup_bose', write(), 'u1')).toMatchObject({ msme: MSME });
		expect(records.at(-1)?.text).not.toContain('Udyam');
		was(micro);
		await service.update('sup_bose', write({ msme: { ...MSME, agreedDays: 30 } }), 'u1');
		expect(records.at(-1)?.text).toContain('(micro manufacturer, 30 days agreed in writing)');
		was(none);
		expect(await service.update('sup_bose', write(), 'u1')).toMatchObject({ msme: null });
		was(micro);
		await service.update('sup_bose', write({ msme: null }), 'u1');
		expect(records.at(-1)?.text).toContain('no days agreed in writing) → none');
	});

	it('is never kept for a supplier outside India', async () => {
		const { service } = setup();
		const abroad = await service.create(
			write({
				kind: 'unregistered',
				gstin: null,
				stateCode: '96',
				address: { line: '101 Avenue of the Americas', city: 'New York', pin: 'NY 10013' },
				abroad: { countryCode: 'US', currency: 'USD' },
				msme: MSME,
			}),
			null,
		);
		expect(abroad.msme).toBeNull();
	});
});

describe('how a supplier’s recharges are billed (brief 26 revision 10, H3)', () => {
	it('marks a delivery partner, and a write that leaves the switch out keeps it as it was (split-charge brief DB3)', async () => {
		const { service } = setup();
		expect((await service.update('sup_bose', write({ deliversParcels: true }), 'u1')).deliversParcels).toBe(true);
		// A writer that doesn't know the switch never turns it off; one that sends it can.
		const courier = { gstin: null, kind: 'unregistered', stateCode: '19' };
		expect((await service.update('sup_courier', write(courier), 'u1')).deliversParcels).toBe(true);
		expect(
			(await service.update('sup_courier', write({ ...courier, deliversParcels: false }), 'u1')).deliversParcels,
		).toBe(false);
		// A new supplier starts off.
		expect(
			(await service.create(write({ gstin: null, kind: 'unregistered', legalName: 'New courier' }), 'u1'))
				.deliversParcels,
		).toBe(false);
	});

	it('keeps the choice and, for a recharge billed at once, the ledger its use goes to and the uses made', async () => {
		const { service } = setup();
		const prepaid = await service.update(
			'sup_msg',
			write({
				gstin: null,
				kind: 'unregistered',
				stateCode: '19',
				rechargeStyle: 'prepaid',
				usedUpLedgerId: 'led_sms',
			}),
			'u1',
		);
		expect(prepaid).toMatchObject({
			rechargeStyle: 'prepaid',
			usedUpLedgerId: 'led_sms',
			prepaidUses: [expect.objectContaining({ id: 'ppu_1' })],
		});
		const noLedger = await service.update('sup_bose', write({ rechargeStyle: 'prepaid' }), 'u1');
		expect([noLedger.usedUpLedgerId, noLedger.prepaidUses]).toEqual([null, undefined]);
		const advance = await service.update(
			'sup_bose',
			write({ rechargeStyle: 'advance', usedUpLedgerId: 'led_sms' }),
			'u1',
		);
		expect([advance.rechargeStyle, advance.usedUpLedgerId]).toEqual(['advance', null]);
		expect(
			(await service.create(write({ gstin: null, kind: 'unregistered', stateCode: '19' }), 'u1')).rechargeStyle,
		).toBeNull();
	});
});
