import { randomUUID } from 'node:crypto';

import { MongoAuditLogRepository } from '@saha-textile/adapters-db-mongo';
import { BankAccountWrite, CashSettingsWrite } from '@saha-textile/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { BanksService } from '../src/banks/banks.service';
import { CashService } from '../src/cash/cash.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { bootOn, canRun, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * A bank account's and a cash box's ledger carry the record's own name, and whether it is active. Both are saved in the
 * record's step: a Save that stops on its way leaves the ledgers as they were too, never one name on the account and
 * another in the books.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_ledger_with_record_test pnpm --filter @saha-textile/api exec vitest run test/ledger-with-its-record-replica-set.test.ts
 */
const DATABASE = 'saha_textile_ledger_with_record_test';

describe.skipIf(!canRun())('a ledger that carries its record’s name', () => {
	let app: NestFastifyApplication;
	let storeId = '';

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ storeId } = await oneStore(app, '2026-04-01'));
	}, 180_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => shutDown(app));

	const banks = () => service(app, BanksService);
	const cash = () => service(app, CashService);
	/** These ledgers' names as the books hold them, and whether each is active. */
	const inBooks = async (ids: readonly string[]) => {
		const { ledgers } = await service(app, LedgerService).chart();
		return ids.map((id) => {
			const found = ledgers.find((ledger) => ledger.id === id);
			return [found?.name, found?.active];
		});
	};
	/** The server stops at the log line of the nth ledger changed, the ledger itself already written. */
	const stopAtLedger = (nth: number) => {
		const append = MongoAuditLogRepository.prototype.append;
		let seen = 0;
		vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockImplementation(async function (
			this: MongoAuditLogRepository,
			...args
		) {
			if (args[0].action === 'accounts.ledger.update' && ++seen === nth) throw new Error('the server stopped');
			return append.apply(this, args);
		});
	};

	it('keeps a bank account’s old name with the account when its Save stops, and takes the new one with it', async () => {
		const typed = BankAccountWrite.parse({
			kind: 'current',
			ifsc: 'HDFC0000060',
			bankName: 'HDFC Bank',
			holder: 'Saha Textile',
			number: '50200011122233',
			shortName: 'HDFC second account',
			locationId: storeId,
			locationIds: [storeId],
		});
		const { id, ledgerId, version } = await banks().add(typed, owner);
		const rename = () => banks().edit(id, { ...typed, shortName: 'HDFC Gariahat', version }, owner);
		const now = async () => {
			const account = (await banks().list(owner)).items.find((one) => one.id === id);
			return [account?.shortName, ...(await inBooks([ledgerId]))];
		};
		stopAtLedger(1);
		await expect(rename()).rejects.toThrow('the server stopped');
		expect(await now()).toEqual(['HDFC second account', ['HDFC second account', true]]);
		vi.restoreAllMocks();
		await rename();
		expect(await now()).toEqual(['HDFC Gariahat', ['HDFC Gariahat', true]]);
	});

	it('keeps every cash box’s ledger when a Save of several stops at the second, and changes them together', async () => {
		const save = async (boxes: unknown[]) => {
			const { updatedAt: expectedUpdatedAt, ...kept } = (await cash().settingsView()).settings;
			return cash().saveSettings(CashSettingsWrite.parse({ ...kept, boxes, expectedUpdatedAt }), OWNER_ID);
		};
		const box = (name: string) => ({
			name,
			locationId: storeId,
			kind: 'day_sheet',
			floatPaise: 0,
			countedBy: 'cashier',
			reviewedBy: 'location_manager',
		});
		const tag = randomUUID().slice(0, 4);
		const { boxes } = await save([box(`Till ${tag}`), box(`Desk ${tag}`)]);
		const ids = boxes.map(({ ledgerId }) => ledgerId);
		const before = await inBooks(ids);
		const renamed = boxes.map((row) => ({ ...row, name: `${row.name} new`, active: false }));
		stopAtLedger(2);
		await expect(save(renamed)).rejects.toThrow('the server stopped');
		expect([(await cash().settingsView()).boxes.map(({ name }) => name), await inBooks(ids)]).toEqual([
			boxes.map(({ name }) => name),
			before,
		]);
		vi.restoreAllMocks();
		await save(renamed);
		expect((await inBooks(ids)).map(([name, active]) => [String(name).split(' · ')[0], active])).toEqual(
			renamed.map(({ name }) => [name, false]),
		);
	});
});
