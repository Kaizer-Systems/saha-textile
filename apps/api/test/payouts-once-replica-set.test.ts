import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { BankAccountWrite, SettlementImportWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { BanksService } from '../src/banks/banks.service';
import { SettlementsService } from '../src/banks/settlements.service';
import { bootOn, type Books, canRun, owner, rs, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * Payout files on the real books, imported by two people at the same moment: one payout, one voucher, the bank
 * debited once, whatever name each of them gave the provider (review R2-11).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_payouts_once_test -- pnpm --filter @saha-textile/api exec vitest run test/payouts-once-replica-set.test.ts
 */
const DATABASE = 'saha_textile_payouts_once_test';
const DAY = '2026-05-20';
const BANK = 'HDFC current account';

describe.skipIf(!canRun())('a payout file imported twice', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let bankOf: (shortName: string) => string;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId } = await oneStore(app, '2026-04-01'));
		const banks = service(app, BanksService);
		await banks.add(
			BankAccountWrite.parse({
				kind: 'current',
				ifsc: 'SBIN0000002',
				bankName: 'State Bank of India',
				holder: 'Saha Textile',
				number: '30200087654321',
				shortName: 'SBI current account',
				locationId: storeId,
				locationIds: [storeId],
			}),
			owner,
		);
		const { items } = await banks.list(owner);
		bankOf = (shortName) => items.find((row) => row.shortName === shortName)?.id as string;
	}, 180_000);
	afterAll(async () => shutDown(app));

	const file = (payoutReference: string, over: Record<string, unknown> = {}) =>
		SettlementImportWrite.parse({
			kind: 'gateway',
			provider: 'CCAvenue',
			bankAccountId: bankOf(BANK),
			rows: [
				{
					payoutReference,
					date: DAY,
					reference: `T-${payoutReference}`,
					grossPaise: rs(1_000),
					chargesPaise: rs(20),
					gstPaise: rs(3.6),
				},
			],
			...over,
		});
	const inBank = async (name = BANK) => (await books.trial('2026-05-31'))[name] ?? 0;

	it('books one payout for two presses under two names, and none for a third or for another bank', async () => {
		const settlements = service(app, SettlementsService);
		const before = await inBank();
		const names = ['CCAvenue', 'CC Avenue', 'ccavenue'];
		const runs = await raceAtOnce(3, (index: number) =>
			settlements.import(file('UTR1001', { provider: names[index] }), owner),
		);
		const answers = runs.map((run) => {
			if (!run.ok) throw run.error;
			return run.value;
		});
		expect(answers.flatMap((answer) => answer.saved.map((payout) => [payout.provider, payout.gateway]))).toEqual([
			['CCAvenue', 'ccavenue'],
		]);
		expect(answers.flatMap((answer) => answer.skipped)).toEqual(['UTR1001', 'UTR1001']);
		expect((await inBank()) - before).toBe(rs(976.4));
		// Again later, its reference typed another way, by its row in Payment methods, and into another bank account.
		for (const over of [
			{ provider: 'CC-Avenue' },
			{ provider: 'x-y', methodRowId: 'pm_gateway_ccavenue' },
			{ bankAccountId: bankOf('SBI current account') },
		]) {
			const answer = await settlements.import(file(' utr 1001', over), owner);
			expect([answer.saved, answer.skipped]).toEqual([[], ['utr 1001']]);
		}
		expect([(await inBank()) - before, await inBank('SBI current account')]).toEqual([rs(976.4), 0]);
		// Another gateway's payout of that number, into the other bank account, is another payout.
		const other = await settlements.import(
			file('UTR1001', { provider: 'PayPal', bankAccountId: bankOf('SBI current account') }),
			owner,
		);
		expect(other.saved.map((payout) => payout.gateway)).toEqual(['paypal']);
		expect(await inBank('SBI current account')).toBe(rs(976.4));
	});
});
