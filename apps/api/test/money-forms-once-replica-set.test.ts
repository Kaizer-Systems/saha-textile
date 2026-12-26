import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { BankAccountWrite, BankTransferWrite, type JournalVoucher } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { BanksService } from '../src/banks/banks.service';
import { bootOn, type Books, canRun, key, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * Every form that moves money, sent twice on the real books: two presses at the same moment, then the same request
 * again later (a retry after an answer that never came). It is booked once, and the retry is answered with the first.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_money_forms_test -- pnpm --filter @saha-textile/api exec vitest run test/money-forms-once-replica-set.test.ts
 */
const DATABASE = 'saha_textile_money_forms_test';

describe.skipIf(!canRun())('a money form sent twice', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId } = await oneStore(app, '2026-04-01'));
	}, 180_000);
	afterAll(async () => shutDown(app));

	/** The same call from two presses at once, then once more: the one answer they all got. */
	async function thrice<T>(send: () => Promise<T>, idOf: (answer: T) => string): Promise<T> {
		const runs = await raceAtOnce(2, send);
		const answers = runs.map((run) => {
			if (!run.ok) throw run.error;
			return run.value as T;
		});
		answers.push(await send());
		expect(new Set(answers.map(idOf)).size).toBe(1);
		return answers[0] as T;
	}

	it('moves money between two banks once', async () => {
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
		const id = (shortName: string) => items.find((row) => row.shortName === shortName)?.id;
		const before = await books.trial('2026-05-31');
		const write = BankTransferWrite.parse({
			fromId: id('HDFC current account'),
			toId: id('SBI current account'),
			amountPaise: rs(30_000),
			date: '2026-05-10',
			reference: 'UTR 9981',
			requestKey: key(),
		});
		const voucher = await thrice<JournalVoucher>(
			() => banks.transfer(write, owner),
			(answer) => answer.id,
		);
		expect(voucher.totalPaise).toBe(rs(30_000));
		expect(await books.trial('2026-05-31')).toEqual({
			...before,
			'HDFC current account': (before['HDFC current account'] ?? 0) - rs(30_000),
			'SBI current account': rs(30_000),
		});
		// The person changed the amount after an answer that never came: told, and nothing more is booked.
		expect(await refusal(banks.transfer({ ...write, amountPaise: rs(40_000) }, owner))).toBe(
			'bank_transfer_already_booked',
		);
		expect((await books.trial('2026-05-31'))['SBI current account']).toBe(rs(30_000));
		// Another opening of the form is another transfer.
		await banks.transfer({ ...write, requestKey: key() }, owner);
		expect((await books.trial('2026-05-31'))['SBI current account']).toBe(rs(60_000));
	});
});
