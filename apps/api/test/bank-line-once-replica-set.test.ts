import {
	BankLineModel,
	JournalLineModel,
	JournalVoucherModel,
	MongoAuditLogRepository,
	MongoBankStatementRepository,
	MongoGeneralLedgerRepository,
	MongoTransactionManager,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { BankLine, JournalVoucher } from '@saha-textile/contracts';
import type { TransactionContext, TransactionManagerPort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { ReconcileService } from '../src/banks/reconcile.service';
import { StatementLineRemovalService } from '../src/banks/statement-line-removal';

/**
 * A bank line and the entry it is matched to, decided on by two people at one moment, on the real replica set. The bank
 * lines and the vouchers are the real repositories with their indexes and transactions; the bank account, the chart and
 * the edit log are stand-ins, and a confirmed draft's entry is written by the real ledger store.
 *
 * - One line matched by two people: the first match stands, the second is refused.
 * - One entry picked for two lines: one line has it.
 * - An entry edited after it was picked: the line is not matched to the version replaced.
 * - A draft confirmed on a line matched meanwhile: nothing is posted.
 * - A line taken out while somebody matches it: it stays, with its match.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/bank-line-once-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_bank_once_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const AT = '2026-11-28T06:00:00.000Z';
const PERIOD = { from: '2026-11-01', to: '2026-11-30' };
const line = (id: string, over: Partial<BankLine> = {}) =>
	BankLine.parse({
		id,
		bankAccountId: 'bank_1',
		date: '2026-11-26',
		description: `NEFT CR ${id}`,
		reference: '',
		outPaise: 0,
		inPaise: 150_000,
		balancePaise: null,
		key: `k_${id}`,
		importId: 'imp_1',
		status: 'unmatched',
		match: null,
		createdAt: AT,
		...over,
	});
const voucher = (id: string, over: Partial<JournalVoucher> = {}) =>
	JournalVoucher.parse({
		id,
		number: `RC/26-27/${id}`,
		kind: 'receipt',
		date: '2026-11-25',
		narration: 'Money received',
		lines: [
			{ ledgerId: 'led_bank', locationId: 'loc_1', debitPaise: 150_000 },
			{ ledgerId: 'led_debtors', locationId: 'loc_1', creditPaise: 150_000 },
		],
		idempotencyKey: `key-${id}`,
		totalPaise: 150_000,
		createdAt: AT,
		...over,
	});
const person = (userId: string) => ({ userId, permissions: ['accounts.edit', 'accounts.post'] }) as never;

describe.skipIf(!hasMongoEnv())('a bank line decided on by two people at once, on the replica set', () => {
	const lines = new MongoBankStatementRepository();
	const books = new MongoGeneralLedgerRepository();
	const real = new MongoTransactionManager();
	const models = [BankLineModel, JournalVoucherModel, JournalLineModel] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;

	/** One API copy; `between` runs once, after everything was read and before the step that decides on the line. */
	function copy(between?: () => Promise<unknown>) {
		let waiting = between;
		const tx: TransactionManagerPort = {
			withTransaction: async (run) => {
				const first = waiting;
				waiting = undefined;
				await first?.();
				return real.withTransaction(run);
			},
		};
		return new ReconcileService(
			lines,
			{ get: async (id: string) => ({ id, ledgerId: 'led_bank', locationId: 'loc_1' }) } as never,
			books,
			{ findById: async () => null } as never,
			{ list: async () => [{ id: 'loc_1', name: 'Kolkata warehouse', active: true }] } as never,
			tx,
			{ append: async () => undefined } as never,
			{
				chart: async () => ({ groups: [], ledgers: [] }),
				voucherByKey: (key: string) => books.findVoucherByKey(key),
				post: async (request: { idempotencyKey: string }, context: TransactionContext) => {
					const posted = voucher('jv_draft', { idempotencyKey: request.idempotencyKey });
					await books.insertVoucher(posted, context);
					return posted;
				},
			} as never,
		);
	}
	const link = (service: ReconcileService, lineId: string, voucherId: string, by: string) =>
		service.link('bank_1', lineId, { voucherIds: [voucherId], topUp: null }, person(by));
	const answer = (work: Promise<unknown>) =>
		work.then(
			() => 'done',
			(error: Error) => error.message,
		);
	const matchOf = async (id: string) => {
		const stored = await lines.line(id);
		return [stored?.status, stored?.match?.voucherIds, stored?.match?.by];
	};

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		await lines.insertLines([line('l_1'), line('l_2')]);
		await books.insertVoucher(voucher('jv_a'));
		await books.insertVoucher(voucher('jv_b'));
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('keeps the match made first, and refuses the one worked out before it', async () => {
		const late = copy(() => link(copy(), 'l_1', 'jv_a', 'adm_first'));
		expect(await answer(link(late, 'l_1', 'jv_b', 'adm_second'))).toBe('bank_line_already_matched');
		expect(await matchOf('l_1')).toEqual(['accepted', ['jv_a'], 'adm_first']);
	});

	it('gives one entry to one line, whoever picks it for which line at one moment', async () => {
		const late = copy(() => link(copy(), 'l_1', 'jv_a', 'adm_first'));
		expect(await answer(link(late, 'l_2', 'jv_a', 'adm_second'))).toBe('bank_link_entry_taken');
		expect(await lines.linesHolding('jv_a')).toHaveLength(1);
		// Both at once, over and over: neither step can pass the other's check unseen.
		for (let round = 0; round < 10; round += 1) {
			await BankLineModel.deleteMany({});
			await lines.insertLines([line('l_1'), line('l_2')]);
			const results = await raceAtOnce(2, (at: number) =>
				link(copy(), at === 0 ? 'l_1' : 'l_2', 'jv_b', `adm_${at}`),
			);
			expect(results.filter((result) => result.ok)).toHaveLength(1);
			expect(await lines.linesHolding('jv_b')).toHaveLength(1);
		}
	});

	it('matches no line to a version an edit replaced after it was picked', async () => {
		const late = copy(() =>
			real.withTransaction(async (context) => {
				await books.insertVoucher(voucher('jv_a_rev', { reversalOfId: 'jv_a', replaced: true }), context);
				await books.insertVoucher(voucher('jv_a2', { version: 2, firstVersionId: 'jv_a' }), context);
				await books.replaceVersion('jv_a', 'jv_a2', 'jv_a_rev', context);
			}),
		);
		expect(await answer(link(late, 'l_1', 'jv_a', 'adm_1'))).toBe('bank_entry_changed');
		expect(await matchOf('l_1')).toEqual(['unmatched', undefined, undefined]);
	});

	it('posts nothing for a draft whose line was matched meanwhile', async () => {
		await lines.insertLines([line('l_int', { description: 'INT CR FD 0042' })]);
		const late = copy(() => link(copy(), 'l_int', 'jv_a', 'adm_first'));
		const confirming = late.confirm(
			'bank_1',
			'l_int',
			{ ...PERIOD, lines: null, narration: null },
			person('adm_second'),
		);
		expect(await answer(confirming)).toBe('bank_line_already_matched');
		expect(await books.getVoucher('jv_draft')).toBeNull();
		expect(await matchOf('l_int')).toEqual(['accepted', ['jv_a'], 'adm_first']);
	});

	it('keeps a line somebody matched while it was being taken out', async () => {
		let first = true;
		const removal = new StatementLineRemovalService(
			{
				line: async (id) => {
					const read = await lines.line(id);
					if (first) {
						first = false;
						await link(copy(), 'l_1', 'jv_a', 'adm_first');
					}
					return read;
				},
				removeLine: (id, context) => lines.removeLine(id, context),
			},
			new MongoAuditLogRepository(),
			real,
		);
		expect(await answer(removal.remove('bank_1', 'l_1', person('adm_second')))).toBe('bank_line_accepted');
		expect(await matchOf('l_1')).toEqual(['accepted', ['jv_a'], 'adm_first']);
	});
});
