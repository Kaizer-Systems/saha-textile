import { PartyOpening } from '@saha-textile/contracts';
import { OpeningEnteredError } from '@saha-textile/core-domain';
import { beforeAll, describe, expect, it } from 'vitest';

import { PartyOpeningModel } from '../src/models/party-openings.model';
import { MongoCashRepository } from '../src/repositories/cash.repository';
import { MongoPartyOpeningRepository } from '../src/repositories/party-openings.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { ownDatabase } from './own-database';

/** What customers and suppliers owed, and were owed, when the books started: entered once each, saved over once. */
describe.skipIf(!hasMongoEnv())('opening balances of customers and suppliers (integration, rs0)', () => {
	ownDatabase('party_openings');
	beforeAll(() => PartyOpeningModel.syncIndexes());
	const repo = new MongoPartyOpeningRepository();
	const transactions = new MongoTransactionManager();
	const opening = (id: string, over: Partial<PartyOpening> = {}) =>
		PartyOpening.parse({
			id,
			businessId: 'biz_1',
			partyName: 'Nila Traders',
			side: 'payable',
			kind: 'bill',
			number: `NT/${id}`,
			date: '2026-02-10',
			dueOn: '2026-02-25',
			amountINR: 1_000,
			note: '',
			bookedOn: '2026-03-31',
			locationId: 'loc_1',
			journalVoucherId: 'jv_1',
			createdAt: '2026-11-20T06:00:00.000Z',
			createdBy: null,
			updatedAt: '2026-11-20T06:00:00.000Z',
			version: 0,
			...over,
		});
	const insert = (each: PartyOpening) => transactions.withTransaction((context) => repo.insert(each, context));

	it('keeps one standing bill of a number for a party and side, however the number is written', async () => {
		await insert(opening('a', { number: 'NT/7' }));
		await expect(insert(opening('b', { number: 'nt / 7' }))).rejects.toBeInstanceOf(OpeningEnteredError);
		await insert(opening('c', { number: 'NT/7', side: 'receivable' }));
		await insert(opening('d', { number: 'NT/7', kind: 'advance' }));
		await insert(opening('e', { number: 'NT/7', businessId: 'biz_2', date: '2026-01-01' }));
		// Any other failure stays itself.
		await expect(insert(opening('f', { partyName: 'x'.repeat(17 * 1024 * 1024) }))).rejects.not.toBeInstanceOf(
			OpeningEnteredError,
		);
		// Undone, its number is free again.
		const undone = { at: '2026-11-21T06:00:00.000Z', by: null, reason: 'Wrong party' };
		const saved = await transactions.withTransaction((context) =>
			repo.save(opening('a', { number: 'NT/7', status: 'undone', undone }), 0, context),
		);
		expect(saved.version).toBe(1);
		await insert(opening('g', { number: '---', date: '2026-02-11' }));
		await insert(opening('h', { number: 'NT/7' }));
		expect((await repo.forBusiness('biz_1')).map(({ id }) => id)).toEqual(['g', 'a', 'c', 'd', 'h'].sort(byRead));
		expect((await repo.standingPayables()).map(({ id }) => id)).toEqual(['e', 'h', 'g']);
	});
	/** By day, then number: `a`, `c`, `d` and `h` share both, so by id; `g` is a day later. */
	const byRead = (one: string, other: string) =>
		Number(one === 'g') - Number(other === 'g') || one.localeCompare(other);

	it('saves over the version it was read at, and only that one', async () => {
		await insert(opening('h'));
		await expect(transactions.withTransaction((context) => repo.save(opening('h'), 5, context))).rejects.toThrow(
			'opening_changed',
		);
		expect(await repo.get('h')).toMatchObject({ version: 0 });
		expect(await repo.get('nobody')).toBeNull();
	});

	it('names those that break up a balance an import brought in, while they stand', async () => {
		const broughtIn = { voucherId: 'jv_import', line: 2 };
		await insert(opening('i', { broughtIn, journalVoucherId: null }));
		const undone = { at: '2026-11-21T06:00:00.000Z', by: null, reason: 'Wrong line' };
		await insert(opening('j', { broughtIn, status: 'undone', undone }));
		expect((await repo.fromImports()).map(({ id }) => id)).toEqual(['i']);
	});

	it('counts the cash receipts put on an opening bill, and not what was taken back', async () => {
		const share = { setOffId: 'rcpt_1', number: 'RC/1', date: '2026-11-20', amountINR: 500 };
		const undone = { on: '2026-11-21', reason: 'Wrong', at: '2026-11-21T06:00:00.000Z', by: null, number: null };
		await insert(
			opening('k', {
				side: 'receivable',
				businessSetOffs: [
					{ ...share, cashINR: 450.5 },
					{ ...share, setOffId: 'rcpt_2' },
					{ ...share, setOffId: 'rcpt_3', cashINR: 100, undone },
				],
			}),
		);
		await insert(opening('l', { side: 'receivable' }));
		expect(await new MongoCashRepository().cashReceivedFor(['k', 'l'])).toEqual([
			{
				orderId: 'k',
				paise: 45_050,
				buyer: { customerId: null, businessId: 'biz_1', gstin: null, pan: null, mobile: null },
			},
		]);
	});
});
