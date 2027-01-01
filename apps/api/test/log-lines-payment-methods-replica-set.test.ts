import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel, MongoBankRepository, MongoPaymentMethodRepository } from '@saha-textile/adapters-db-mongo';
import { PaymentMethodEdit, PaymentMethodFeesWrite, PaymentMethodWrite } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { PaymentMethodsService } from '../src/payment-methods/payment-methods.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';
import { oneStore } from './accuracy/one-store';

/**
 * Settings › Payment methods: each change, the default it takes from another row and its line in the edit log are one
 * step, on the whole API and the replica set (`oneWithItsLine`). A store has one default in a method, whatever fails
 * and with two people at the same moment.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_payment_methods_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-payment-methods-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_payment_methods_test';
const TODAY = '2026-12-02';
const EVERYONE = { full: true, locationIds: [] };

describe.skipIf(!canRun())('a payment method and its line in the edit log', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let bankAccountId = '';
	const rows = new MongoPaymentMethodRepository();
	const methods = () => service(app, PaymentMethodsService);
	const now = () => new Date();
	const machine = (name: string, over: Record<string, unknown> = {}) =>
		PaymentMethodWrite.parse({
			parentId: 'pm_card',
			kind: 'card',
			name: { en: name, bn: '' },
			on: false,
			usedAt: { online: false, locationIds: [storeId] },
			...over,
		});
	const named = async (name: string) => {
		const row = (await rows.list()).find((one) => one.name.en === name);
		if (!row) throw new Error(`no ${name}`);
		return row;
	};
	/** The machines that are the store's default. */
	const defaults = async () =>
		(await rows.list()).filter((one) => one.defaultAt?.includes(storeId)).map((one) => one.name.en);
	const makeDefault = async (name: string) => {
		const { version } = await named(name);
		return PaymentMethodEdit.parse({ ...machine(name), isDefault: true, version });
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${TODAY}T04:30:00.000Z`));
		({ storeId } = await oneStore(app, '2026-04-01'));
		bankAccountId = (await new MongoBankRepository().list())[0]?.id ?? '';
		await methods().rows();
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('added, as the store’s default; the next one takes it over, or nothing is changed', async () => {
		const { line } = await oneWithItsLine('paymentMethod.add', () =>
			methods().add(machine('Machine 1', { isDefault: true }), OWNER_ID, now()),
		);
		expect(line).toMatchObject({ actorUserId: OWNER_ID, metadata: { name: 'Machine 1', kind: 'card' } });
		await methods().add(machine('Machine 2'), OWNER_ID, now());
		expect(await defaults()).toEqual(['Machine 1']);
		// The old default can't be cleared: the new one isn't there either.
		const save = MongoPaymentMethodRepository.prototype.save;
		vi.spyOn(MongoPaymentMethodRepository.prototype, 'save').mockImplementation(function (
			this: never,
			row,
			...rest
		) {
			if (row.name.en === 'Machine 1') throw new Error('the disk is full');
			return save.call(this, row, ...rest);
		});
		await expect(methods().add(machine('Machine 3', { isDefault: true }), OWNER_ID, now())).rejects.toThrow(
			'the disk is full',
		);
		const second = await named('Machine 2');
		await expect(methods().edit(second.id, await makeDefault('Machine 2'), OWNER_ID, now())).rejects.toThrow(
			'the disk is full',
		);
		expect(await defaults()).toEqual(['Machine 1']);
		expect((await rows.list()).some((one) => one.name.en === 'Machine 3')).toBe(false);
		expect(await named('Machine 2')).toEqual(second);
		vi.restoreAllMocks();
		const edit = await makeDefault('Machine 2');
		await oneWithItsLine('paymentMethod.edit', () => methods().edit(second.id, edit, OWNER_ID, now()));
		expect(await defaults()).toEqual(['Machine 2']);
	});

	it('made the default of a store by two people at the same moment, one of them is', async () => {
		const { version, id } = await named('Machine 2');
		await methods().edit(id, PaymentMethodEdit.parse({ ...machine('Machine 2'), version }), OWNER_ID, now());
		expect(await defaults()).toEqual([]);
		const [one, two] = [await named('Machine 1'), await named('Machine 2')];
		const [first, second] = [await makeDefault('Machine 1'), await makeDefault('Machine 2')];
		await Promise.all([
			methods().edit(one.id, first, OWNER_ID, now()),
			methods().edit(two.id, second, 'adm_second', now()),
		]);
		expect(await defaults()).toHaveLength(1);
	});

	it('given its bank and its charges, the bank taken off again, and removed', async () => {
		const { id } = await named('Machine 1');
		const version = async () => (await named('Machine 1')).version;
		const bank = { bankAccountId, from: '2026-12-02', version: await version() };
		await oneWithItsLine('paymentMethod.bank', () => methods().setBank(id, bank, OWNER_ID, now(), EVERYONE));
		expect((await named('Machine 1')).paysInto).toEqual([{ bankAccountId, from: '2026-12-02' }]);
		const fees = PaymentMethodFeesWrite.parse({
			feeInvoicesFrom: null,
			chargesLedgerId: null,
			version: await version(),
		});
		await oneWithItsLine('paymentMethod.fees', () => methods().setFees(id, fees, OWNER_ID, now()));
		const read = await version();
		await oneWithItsLine('paymentMethod.bankCleared', () =>
			methods().clearBank(id, read, OWNER_ID, now(), EVERYONE),
		);
		expect((await named('Machine 1')).paysInto).toEqual([]);
		await oneWithItsLine('paymentMethod.remove', () => methods().remove(id, OWNER_ID, now(), EVERYONE));
		expect(await rows.get(id)).toBeNull();
	});

	it('removed while somebody puts a row inside it: never a row under one that is gone', async () => {
		const provider = await named('Machine 2');
		const lines = await AuditLogModel.countDocuments({ action: 'paymentMethod.remove' });
		const [inside, removed] = await Promise.allSettled([
			methods().add(machine('Inside', { parentId: provider.id }), OWNER_ID, now()),
			methods().remove(provider.id, OWNER_ID, now(), EVERYONE),
		]);
		expect([inside.status, removed.status].sort()).toEqual(['fulfilled', 'rejected']);
		const kept = await rows.list();
		expect(kept.every((one) => !one.parentId || kept.some((row) => row.id === one.parentId))).toBe(true);
		expect(await AuditLogModel.countDocuments({ action: 'paymentMethod.remove' })).toBe(
			lines + (removed.status === 'fulfilled' ? 1 : 0),
		);
	});
});
