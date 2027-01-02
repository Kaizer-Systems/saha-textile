import 'reflect-metadata';

import type { PaymentMethodNode, PaymentMethodWrite } from '@saha-textile/contracts';
import type { DateFacts } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PAYMENT_METHOD_REPOSITORY, TRANSACTION_MANAGER } from '../src/infra/tokens';
import { LedgerModule } from '../src/ledger/ledger.module';
import { LedgerService } from '../src/ledger/ledger.service';
import { EVERYONE_SETS_UP, PaymentMethodsService, SEEDS } from '../src/payment-methods/payment-methods.service';
import { dayChecks, dayRefusal } from './day-checks';
import { inSteps, STEP } from './steps';

/** Brief 26 revision 9: Settings › Payment methods, set up by staff (owner, 30 Nov 2026). */

const NOW = new Date('2026-11-30T06:30:00.000Z');
const bank = (id: string, ledgerId: string, over: Record<string, unknown> = {}) => ({
	id,
	ledgerId,
	shortName: `${id} short`,
	active: true,
	locationIds: [] as string[],
	...over,
});

function setup(
	options: {
		rows?: PaymentMethodNode[];
		landing?: Record<string, string | null>;
		insertFails?: boolean;
		audit?: boolean;
		saveError?: string;
		groupMissing?: boolean;
		/** The date rules, over these facts, and the last day a row took money. */
		dates?: Partial<DateFacts>;
		taken?: string;
	} = {},
) {
	let rows: PaymentMethodNode[] = options.rows ? [...options.rows] : [];
	const repo = {
		list: vi.fn(async () => [...rows]),
		get: vi.fn(),
		insert: vi.fn(async (made: readonly PaymentMethodNode[]) => {
			if (options.insertFails) {
				rows = [...rows, ...made];
				throw new Error('duplicate');
			}
			rows = [...rows, ...made];
		}),
		save: vi.fn(async (row: PaymentMethodNode, version: number) => {
			if (options.saveError) throw new Error(options.saveError);
			rows = rows.map((r) => (r.id === row.id ? { ...row, version: version + 1 } : r));
			return row;
		}),
		hold: vi.fn(async () => undefined),
		remove: vi.fn(async (id: string) => {
			rows = rows.filter((r) => r.id !== id);
		}),
		markUsed: vi.fn(async () => undefined),
		lastTaken: vi.fn(async () => options.taken ?? null),
	};
	const banks = {
		list: vi.fn(async () => [
			bank('bank_hdfc', 'led_hdfc'),
			bank('bank_sbi', 'led_sbi', { locationIds: ['loc_b'] }),
			bank('bank_old', 'led_old', { active: false }),
		]),
	};
	const locations = { list: vi.fn(async () => [{ id: 'loc_b', name: 'Behala store', active: true, store: true }]) };
	const landing = { get: vi.fn(async () => ({ receivedByUpi: null, cashOnDelivery: null, ...options.landing })) };
	const ledger = {
		ensureRoleLedger: vi.fn(async (role: string, _name: string, group: string) => {
			if (options.groupMissing && group === 'money_on_its_way') throw new Error('books_not_set_up');
			return `led_${role}`;
		}),
	};
	const audit = { append: vi.fn(async () => undefined) };
	const service = new PaymentMethodsService(
		repo as never,
		banks as never,
		locations as never,
		landing as never,
		ledger as never,
		inSteps,
		(options.audit === false ? null : audit) as never,
		null,
		null,
		null,
		options.dates ? dayChecks(options.dates) : null,
	);
	return { service, repo, ledger, audit, current: () => rows };
}

async function seeded(over: Parameters<typeof setup>[0] = {}) {
	const made = setup(over);
	await made.service.rows(undefined, NOW);
	return made;
}

const add = (over: Partial<PaymentMethodWrite>): PaymentMethodWrite => ({
	parentId: 'pm_card',
	kind: 'card',
	name: { en: 'Pine Labs', bn: '' },
	on: true,
	takenAt: null,
	// Revision 11 (L1): a row inside a method names where it is used.
	usedAt: { online: false, locationIds: ['loc_b'] },
	provider: 'Pine Labs',
	merchantId: null,
	terminalId: null,
	upiId: null,
	charges: null,
	firstBank: { bankAccountId: 'bank_hdfc', from: '2026-11-30' },
	...over,
});

describe('the rows that arrive set up', () => {
	it('are made on the first read, today’s UPI and courier banks moved in', async () => {
		const { service, current } = setup({ landing: { receivedByUpi: 'led_sbi', cashOnDelivery: 'led_hdfc' } });
		const rows = await service.rows(undefined, NOW);
		expect(rows.map((r) => r.id)).toEqual(SEEDS.map((s) => s.id));
		const upi = current().find((r) => r.id === 'pm_upi');
		expect(upi?.paysInto).toEqual([{ bankAccountId: 'bank_sbi', from: '2026-11-30' }]);
		expect(current().find((r) => r.id === 'pm_cod_shiprocket')?.paysInto).toEqual([
			{ bankAccountId: 'bank_hdfc', from: '2026-11-30' },
		]);
		expect(current().find((r) => r.id === 'pm_cod')?.on).toBe(false);
		expect(current().find((r) => r.id === 'pm_card')).toMatchObject({
			name: { en: 'Card', bn: 'কার্ড' },
			paysInto: [],
		});
	});

	it('leaves a landing that isn’t a bank account out, adds only what is missing, and reads a seeding done at once', async () => {
		const first = setup({ landing: { receivedByUpi: 'led_cash_clearing' } });
		await first.service.rows(undefined, NOW);
		expect(first.current().find((r) => r.id === 'pm_upi')?.paysInto).toEqual([]);
		const some = first.current().filter((r) => r.id !== 'pm_cheque');
		const again = setup({ rows: some });
		await again.service.rows(undefined, NOW);
		expect(again.repo.insert).toHaveBeenCalledWith([expect.objectContaining({ id: 'pm_cheque' })], undefined);
		expect(await again.service.rows()).toHaveLength(SEEDS.length);
		const race = setup({ insertFails: true });
		expect(await race.service.rows(undefined, NOW)).toHaveLength(SEEDS.length);
		expect(race.repo.list).toHaveBeenCalledTimes(2);
	});
});

describe('the Payment methods page', () => {
	it('shows each row with its bank, own or from above, where its money waits, and where it is used', async () => {
		const { service } = await seeded({ landing: { receivedByUpi: 'led_hdfc' } });
		await service.add(add({ usedAt: { online: false, locationIds: ['loc_b', 'loc_x'] } }), 'adm_1', NOW);
		const pine = (await service.view(NOW)).rows.find((r) => r.name.en === 'Pine Labs') as PaymentMethodNode;
		await service.add(
			add({
				parentId: pine.id,
				name: { en: 'Plutus 2', bn: '' },
				firstBank: null,
				usedAt: { online: false, locationIds: ['loc_b', 'loc_x'] },
			}),
			'adm_1',
			NOW,
		);
		const view = await service.view(NOW);
		const by = (name: string) => view.rows.find((r) => r.name.en === name);
		expect(by('Plutus 2')).toMatchObject({
			depth: 2,
			bank: { bankAccountId: 'bank_hdfc', holderName: 'Pine Labs', own: false },
			waitsIn: 'Pine Labs clearing',
			places: ['Behala store', 'loc_x'],
			online: false,
			off: null,
			holdsRows: true,
		});
		expect(by('Pine Labs')).toMatchObject({
			depth: 1,
			bank: { own: true },
			online: false,
			places: ['Behala store', 'loc_x'],
			mayEdit: true,
			defaultPlaces: [],
		});
		expect(by('Card')).toMatchObject({ bank: null, waitsIn: null, off: 'no_bank' });
		expect(by('Cash')).toMatchObject({ waitsIn: null, holdsRows: false, off: null });
		expect(by('Online payment gateways')).toMatchObject({ off: null, waitsIn: null });
		expect(by('UPI ID on our invoices')).toMatchObject({ bank: { holderName: 'UPI', own: false }, online: true });
	});

	it('shows no bank when the bank chosen is gone from Accounts › Banks', async () => {
		const gone = SEEDS.length;
		const { service, current } = await seeded();
		const upi = current().find((r) => r.id === 'pm_upi') as PaymentMethodNode;
		const rows = current().map((r) =>
			r.id === upi.id ? { ...r, paysInto: [{ bankAccountId: 'bank_gone', from: '2026-11-01' }] } : r,
		);
		const again = setup({ rows });
		expect((await again.service.view(NOW)).rows.find((r) => r.id === 'pm_upi')?.bank).toBeNull();
		expect(gone).toBeGreaterThan(0);
		expect(service).toBeDefined();
	});
});

describe('the lists where payments are marked', () => {
	it('names the stores a machine is used at, and an unknown one by its id', async () => {
		const { service, current } = await seeded();
		await service.add(add({ usedAt: { online: false, locationIds: ['loc_b', 'loc_x'] } }), null, NOW);
		const pine = current().find((r) => r.name.en === 'Pine Labs') as PaymentMethodNode;
		await service.add(
			add({
				parentId: pine.id,
				name: { en: 'Plutus 2', bn: '' },
				firstBank: null,
				usedAt: { online: false, locationIds: ['loc_b', 'loc_x'] },
			}),
			null,
			NOW,
		);
		const { methods } = await service.choices({ screen: 'counter', locationId: 'loc_b' });
		expect(methods.find((m) => m.id === 'pm_card')?.instruments[0]?.places).toEqual(['Behala store', 'loc_x']);
	});

	it('offers each screen its methods, and checks a pick before a payment keeps it', async () => {
		const { service } = await seeded({ landing: { receivedByUpi: 'led_hdfc' } });
		const counter = await service.choices({ screen: 'counter', locationId: 'loc_b' });
		// Revision 11 (L2): UPI's only row is marked Online, so at Behala UPI is offered with no list.
		expect(counter.methods.map((m) => [m.id, m.instruments.length])).toEqual([
			['pm_cash', 0],
			['pm_upi', 0],
			['pm_card', 0],
		]);
		const record = await service.choices({ screen: 'recordPayment' });
		expect(record.methods.map((m) => m.id)).toEqual(['pm_upi', 'pm_card', 'pm_bank']);
		expect(await service.resolve('recordPayment', undefined, 'upi', null, null)).toEqual({
			methodId: null,
			instrumentId: null,
			methodName: null,
			instrumentName: null,
		});
		expect(await service.resolve('recordPayment', undefined, 'upi', 'pm_upi', undefined)).toEqual({
			methodId: 'pm_upi',
			instrumentId: 'pm_upi_invoice',
			methodName: { en: 'UPI', bn: 'UPI' },
			instrumentName: 'UPI ID on our invoices',
		});
		// Cash holds no instruments, so nothing is named.
		expect(await service.resolve('counter', 'loc_b', 'cash', 'pm_cash', null)).toMatchObject({
			instrumentId: null,
			instrumentName: null,
		});
		await expect(service.resolve('recordPayment', undefined, 'card', 'pm_upi', null)).rejects.toThrow();
		await expect(service.resolve('recordPayment', undefined, 'bankTransfer', 'pm_bank', null)).rejects.toThrow();
		expect(await service.resolve('recordPayment', undefined, 'bankTransfer', 'pm_bank', 'bank_sbi')).toMatchObject({
			instrumentId: 'bank_sbi',
			instrumentName: expect.any(String),
		});
	});
});

describe('the providers a payout file comes from (F5)', () => {
	it('lists a provider with its machines and its bank today', async () => {
		const { service, current } = await seeded();
		await service.add(add({ merchantId: '4471' }), null, NOW);
		const pine = current().find((r) => r.name.en === 'Pine Labs') as PaymentMethodNode;
		await service.add(
			add({ parentId: pine.id, name: { en: 'Plutus 1', bn: '' }, terminalId: '8812', firstBank: null }),
			null,
			NOW,
		);
		const { providers } = await service.providers('card', NOW);
		expect(providers).toEqual([
			{
				id: pine.id,
				path: ['Pine Labs'],
				merchantId: '4471',
				bankAccountId: 'bank_hdfc',
				machines: [{ id: expect.any(String), name: 'Plutus 1', terminalId: '8812' }],
			},
		]);
		expect((await service.providers('cashOnDelivery', NOW)).providers).toEqual([]);
	});

	it('lists each online gateway, named by the gateway its file is read as', async () => {
		const { service } = await seeded();
		const { providers } = await service.providers('gateway', NOW);
		expect(providers.filter((row) => row.gateway).map((row) => [row.gateway, row.machines])).toEqual([
			['ccavenue', []],
			['paypal', []],
		]);
	});
});

describe('where a payment’s money waits', () => {
	it('is the clearing of the level holding the bank, made in its group, or in Current assets before the update', async () => {
		const { service, ledger } = await seeded({ landing: { receivedByUpi: 'led_hdfc' } });
		expect(await service.clearingFor('pm_upi_invoice', 'adm_1')).toEqual({
			id: 'led_payment_method_clearing_pm_upi',
		});
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'payment_method_clearing_pm_upi',
			'UPI clearing',
			'money_on_its_way',
			'adm_1',
			['payment_method_clearing'],
		);
		expect(await service.clearingFor(null, null)).toBeNull();
		expect(await service.clearingFor('nothing', null)).toBeNull();
		expect(await service.clearingFor('pm_cash', null)).toBeNull();
		expect(await service.clearingFor('pm_gateways', null)).toBeNull();
		expect(await service.clearingFor('pm_card', null)).toBeNull();
		const old = await seeded({ landing: { receivedByUpi: 'led_hdfc' }, groupMissing: true });
		expect(await old.service.clearingFor('pm_upi', null)).toEqual({ id: 'led_payment_method_clearing_pm_upi' });
		expect(old.ledger.ensureRoleLedger).toHaveBeenLastCalledWith(
			'payment_method_clearing_pm_upi',
			'UPI clearing',
			'current_assets',
			null,
			['payment_method_clearing'],
		);
	});

	it('lands a transfer in the bank picked, and a UPI payment in its clearing', async () => {
		const { service } = await seeded({ landing: { receivedByUpi: 'led_hdfc' } });
		expect(await service.landingFor('pm_bank', 'bank_sbi', null)).toEqual({ id: 'led_sbi' });
		expect(await service.landingFor('pm_bank', null, null)).toBeNull();
		expect(await service.landingFor('pm_bank', 'bank_none', null)).toBeNull();
		expect(await service.landingFor('pm_upi', 'pm_upi_invoice', null)).toEqual({
			id: 'led_payment_method_clearing_pm_upi',
		});
		expect(await service.landingFor('pm_upi', undefined, null)).toEqual({
			id: 'led_payment_method_clearing_pm_upi',
		});
		expect(await service.landingFor(null, null, null)).toBeNull();
		expect(await service.landingFor('nothing', null, null)).toBeNull();
	});

	it('fixes the kind of the rows a payment used', async () => {
		const { service, repo } = await seeded();
		await service.markUsed(['pm_card', null, undefined, 'pm_pine']);
		expect(repo.markUsed).toHaveBeenCalledWith(['pm_card', 'pm_pine'], undefined);
	});
});

describe('adding and changing rows', () => {
	it('judges a new row again by the rows of its own step, and adds nothing when they have changed', async () => {
		const { service, repo, audit } = await seeded();
		const rows = await repo.list();
		repo.list.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows.filter(({ id }) => id !== 'pm_card'));
		await expect(service.add(add({}), 'adm_1', NOW)).rejects.toThrow();
		expect(repo.insert).toHaveBeenCalledOnce();
		expect(audit.append).not.toHaveBeenCalled();
	});

	it('answers a save sent again with the tree, while the row it added is there', async () => {
		const { service, repo, current } = await seeded();
		await service.add(add({}), 'adm_1', NOW);
		const pine = current().find(({ name }) => name.en === 'Pine Labs');
		repo.get.mockResolvedValueOnce(pine).mockResolvedValueOnce(null);
		const again = await service.added(String(pine?.id), EVERYONE_SETS_UP);
		expect(again.rows.map(({ id }) => id)).toContain(pine?.id);
		await expect(service.added(String(pine?.id), EVERYONE_SETS_UP)).rejects.toMatchObject({ status: 404 });
	});

	it('adds a provider with its bank at the end of its method, and logs it', async () => {
		const { service, current, audit, repo } = await seeded();
		await service.add(
			add({ takenAt: { counter: true, recordPayment: true, businessReceipt: true } }),
			'adm_1',
			NOW,
		);
		const pine = current().find((r) => r.name.en === 'Pine Labs');
		expect(pine).toMatchObject({
			parentId: 'pm_card',
			order: 0,
			takenAt: null,
			systemKey: null,
			updatedBy: 'adm_1',
		});
		expect(pine?.paysInto).toEqual([{ bankAccountId: 'bank_hdfc', from: '2026-11-30' }]);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'paymentMethod.add', entityId: pine?.id }),
			STEP,
		);
		// Its method is held for the step, so another change inside Card at the same moment comes after it.
		expect(repo.hold.mock.calls).toEqual([['pm_card', STEP]]);
		await service.add(
			add({
				parentId: null,
				name: { en: 'Meal card', bn: 'মিল কার্ড' },
				takenAt: { counter: true, recordPayment: false, businessReceipt: false },
				firstBank: null,
				on: false,
			}),
			null,
			NOW,
		);
		expect(current().find((r) => r.name.en === 'Meal card')).toMatchObject({
			order: 7,
			takenAt: { counter: true },
			paysInto: [],
		});
		await expect(service.add(add({ kind: 'upi' }), null, NOW)).rejects.toThrow();
	});

	it('saves, moves to the end of a new parent, keeps a place when not moved, and refuses a stale or wrong save', async () => {
		const { service, current } = await seeded();
		await service.add(add({}), null, NOW);
		await service.add(add({ name: { en: 'Mswipe', bn: '' }, provider: 'Mswipe' }), null, NOW);
		const pine = current().find((r) => r.name.en === 'Pine Labs') as PaymentMethodNode;
		const mswipe = current().find((r) => r.name.en === 'Mswipe') as PaymentMethodNode;
		await service.add(add({ parentId: pine.id, name: { en: 'Plutus 1', bn: '' }, firstBank: null }), null, NOW);
		const plutus = current().find((r) => r.name.en === 'Plutus 1') as PaymentMethodNode;
		await service.edit(
			plutus.id,
			{ ...add({ parentId: mswipe.id, name: { en: 'Plutus 1', bn: '' }, firstBank: null }), version: 0 },
			'adm_2',
			NOW,
		);
		expect(current().find((r) => r.id === plutus.id)).toMatchObject({
			parentId: mswipe.id,
			order: 0,
			updatedBy: 'adm_2',
		});
		await service.edit(
			mswipe.id,
			{ ...add({ name: { en: 'Mswipe Ltd', bn: '' }, firstBank: null }), version: 0 },
			null,
			NOW,
		);
		expect(current().find((r) => r.id === mswipe.id)).toMatchObject({ name: { en: 'Mswipe Ltd' }, order: 1 });
		await service.edit(
			'pm_cash',
			{
				...add({
					parentId: null,
					kind: 'cash',
					name: { en: 'Cash', bn: 'নগদ' },
					takenAt: { counter: true, recordPayment: true, businessReceipt: true },
					firstBank: null,
				}),
				version: 0,
			},
			null,
			NOW,
		);
		expect(current().find((r) => r.id === 'pm_cash')?.takenAt).toEqual({
			counter: true,
			recordPayment: true,
			businessReceipt: true,
		});
		await expect(service.edit('nothing', { ...add({}), version: 0 }, null, NOW)).rejects.toThrow(
			'payment_method_unknown',
		);
		await expect(service.edit(mswipe.id, { ...add({ kind: 'upi' }), version: 0 }, null, NOW)).rejects.toThrow();
		const stale = await seeded({ saveError: 'payment_method_changed' });
		await expect(
			stale.service.edit(
				'pm_cash',
				{
					...add({
						parentId: null,
						kind: 'cash',
						name: { en: 'Cash', bn: 'ক্যাশ' },
						takenAt: { counter: true, recordPayment: false, businessReceipt: true },
						firstBank: null,
					}),
					version: 0,
				},
				null,
				NOW,
			),
		).rejects.toThrow('payment_method_changed');
		const broken = await seeded({ saveError: 'disk full' });
		await expect(
			broken.service.edit(
				'pm_cash',
				{
					...add({
						parentId: null,
						kind: 'cash',
						name: { en: 'Cash', bn: 'ক্যাশ' },
						takenAt: { counter: true, recordPayment: false, businessReceipt: true },
						firstBank: null,
					}),
					version: 0,
				},
				null,
				NOW,
			),
		).rejects.toThrow('disk full');
	});

	it('takes a bank’s day only where the money already taken leaves it open, whatever a script sends', async () => {
		const { service, current } = await seeded({ dates: { booksStartOn: '2026-04-01' }, taken: '2026-11-28' });
		const bank = (from: string, version: number) =>
			service.setBank('pm_card', { bankAccountId: 'bank_hdfc', from, version }, 'adm_1', NOW, EVERYONE_SETS_UP);
		// Its first bank: any day from the books' start.
		await expect(bank('2026-03-31', 0)).rejects.toMatchObject(dayRefusal('date_before_books'));
		await bank('2026-11-01', 0);
		await expect(bank('2026-11-27', 1)).rejects.toMatchObject(dayRefusal('date_before_event'));
		await expect(bank('2027-12-01', 1)).rejects.toMatchObject(dayRefusal('date_beyond_horizon'));
		await bank('2026-11-28', 1);
		expect(
			current()
				.find((r) => r.id === 'pm_card')
				?.paysInto.map(({ from }) => from),
		).toEqual(['2026-11-01', '2026-11-28']);
		const added = (from: string) =>
			service.add(add({ firstBank: { bankAccountId: 'bank_hdfc', from } }), null, NOW);
		await expect(added('2026-03-31')).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'date_before_books', path: 'firstBank.from' })] },
		});
		await added('2026-12-05');
	});

	it('gives a row its own bank from a later day, and refuses what F2 rules out', async () => {
		const { service, current } = await seeded({ audit: false });
		await service.setBank(
			'pm_card',
			{ bankAccountId: 'bank_hdfc', from: '2026-11-30', version: 0 },
			'adm_1',
			NOW,
			EVERYONE_SETS_UP,
		);
		await service.setBank(
			'pm_card',
			{ bankAccountId: 'bank_sbi', from: '2026-12-15', version: 1 },
			'adm_1',
			NOW,
			EVERYONE_SETS_UP,
		);
		expect(current().find((r) => r.id === 'pm_card')?.paysInto).toEqual([
			{ bankAccountId: 'bank_hdfc', from: '2026-11-30' },
			{ bankAccountId: 'bank_sbi', from: '2026-12-15' },
		]);
		await expect(
			service.setBank(
				'pm_card',
				{ bankAccountId: 'bank_hdfc', from: '2026-12-01', version: 2 },
				null,
				NOW,
				EVERYONE_SETS_UP,
			),
		).rejects.toThrow();
		await expect(
			service.setBank(
				'pm_gateways',
				{ bankAccountId: 'bank_hdfc', from: '2026-12-31', version: 0 },
				null,
				NOW,
				EVERYONE_SETS_UP,
			),
		).rejects.toThrow();
		await expect(
			service.setBank(
				'pm_cash',
				{ bankAccountId: 'bank_hdfc', from: '2026-12-31', version: 0 },
				null,
				NOW,
				EVERYONE_SETS_UP,
			),
		).rejects.toThrow();
		await expect(
			service.setBank(
				'pm_upi',
				{ bankAccountId: 'bank_old', from: '2026-12-31', version: 0 },
				null,
				NOW,
				EVERYONE_SETS_UP,
			),
		).rejects.toThrow();
		await expect(
			service.setBank(
				'pm_upi',
				{ bankAccountId: 'bank_none', from: '2026-12-31', version: 0 },
				null,
				NOW,
				EVERYONE_SETS_UP,
			),
		).rejects.toThrow();
		const gatewayRow = await seeded();
		const rows = gatewayRow.current().map((r) => (r.id === 'pm_card' ? { ...r, gateway: 'paypal' as const } : r));
		await expect(
			setup({ rows }).service.setBank(
				'pm_card',
				{ bankAccountId: 'bank_hdfc', from: '2026-12-31', version: 0 },
				null,
				NOW,
				EVERYONE_SETS_UP,
			),
		).rejects.toThrow();
	});

	it('takes the bank from above again only while unused, and not for a row switched on with none above', async () => {
		const { service, current } = await seeded();
		await service.add(add({}), null, NOW);
		const pine = current().find((r) => r.name.en === 'Pine Labs') as PaymentMethodNode;
		await service.add(add({ parentId: pine.id, name: { en: 'Plutus 1', bn: '' } }), null, NOW);
		const plutus = current().find((r) => r.name.en === 'Plutus 1') as PaymentMethodNode;
		await service.clearBank(plutus.id, 0, null, NOW, EVERYONE_SETS_UP);
		expect(current().find((r) => r.id === plutus.id)?.paysInto).toEqual([]);
		await expect(service.clearBank(pine.id, 0, null, NOW, EVERYONE_SETS_UP)).rejects.toThrow();
		await service.edit(pine.id, { ...add({ on: false, firstBank: null }), version: 0 }, null, NOW);
		await service.clearBank(pine.id, 1, null, NOW, EVERYONE_SETS_UP);
		const used = current().map((r) => (r.id === 'pm_card' ? { ...r, used: true } : r));
		await expect(
			setup({ rows: used }).service.clearBank('pm_card', 0, null, NOW, EVERYONE_SETS_UP),
		).rejects.toThrow();
	});

	it('removes an unused row staff added, never a set-up one, a used one or one with rows inside', async () => {
		const { service, current } = await seeded();
		await service.add(add({}), null, NOW);
		const pine = current().find((r) => r.name.en === 'Pine Labs') as PaymentMethodNode;
		await service.add(add({ parentId: pine.id, name: { en: 'Plutus 1', bn: '' } }), null, NOW);
		const plutus = current().find((r) => r.name.en === 'Plutus 1') as PaymentMethodNode;
		await expect(service.remove('pm_card', null, NOW, EVERYONE_SETS_UP)).rejects.toThrow();
		await expect(service.remove('pm_upi_invoice', null, NOW, EVERYONE_SETS_UP)).rejects.toThrow();
		await expect(service.remove(pine.id, null, NOW, EVERYONE_SETS_UP)).rejects.toThrow();
		const used = current().map((r) => (r.id === plutus.id ? { ...r, used: true } : r));
		await expect(setup({ rows: used }).service.remove(plutus.id, null, NOW, EVERYONE_SETS_UP)).rejects.toThrow();
		await service.remove(plutus.id, 'adm_1', NOW, EVERYONE_SETS_UP);
		expect(current().some((r) => r.id === plutus.id)).toBe(false);
	});
});

describe('wiring', () => {
	it('is provided and exported by the ledger module, from its repository token', () => {
		expect(Reflect.getMetadata('providers', LedgerModule)).toContain(PaymentMethodsService);
		expect(Reflect.getMetadata('exports', LedgerModule)).toContain(PaymentMethodsService);
		const self = Reflect.getMetadata('self:paramtypes', PaymentMethodsService) as {
			index: number;
			param: unknown;
		}[];
		expect(self).toEqual(
			expect.arrayContaining([
				{ index: 0, param: PAYMENT_METHOD_REPOSITORY },
				{ index: 4, param: LedgerService },
				{ index: 5, param: TRANSACTION_MANAGER },
			]),
		);
		expect(Reflect.getMetadata('optional:paramtypes', PaymentMethodsService)).toContain(6);
	});
});
