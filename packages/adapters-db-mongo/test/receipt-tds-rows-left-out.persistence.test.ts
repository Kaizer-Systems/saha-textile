import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { addReceiptTdsRows } from '../src/migrations/receipt-tds-rows';
import { addReceiptTdsRowsLeftOut } from '../src/migrations/receipt-tds-rows-left-out';
import { TdsReceivableModel } from '../src/models/cash.model';
import { LedgerEntryModel } from '../src/models/orders-build.model';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Release steps 0026 and 0064 on the database itself: a business receipt where the customer deducted TDS gets the
 * row that takes the TDS off the customer's account, once. Money truth table for one business:
 *
 *   receipt     money     TDS    on the account before        rows the step adds     the account afterwards
 *   plain      −10,000    none   receipt −10,000              none                   −10,000
 *   left_out    −9,370    630    receipt −9,370               tdsDeducted −630       −10,000
 *   has_it      −4,694    306    receipt −4,694, TDS −306     none                    −5,000
 *   reversed    −2,000    100    receipt −2,000 taken back    none (its TDS went too)       0
 *
 * 0064 by two runners at once and then a third time: the same one row. On a test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_s16_it -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/receipt-tds-rows-left-out.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())(
	'release steps 0026 and 0064: the TDS row of a business receipt (integration, rs0)',
	() => {
		const scope = runPrefix('m64');
		const id = (name: string) => `${scope}${name}`;
		const at = '2026-05-20T06:00:00.000Z';
		const row = (
			name: string,
			receipt: string,
			kind: string,
			amountINR: number,
			over: Record<string, unknown> = {},
		) =>
			insertRaw(LedgerEntryModel, {
				_id: id(name),
				businessId: id('biz'),
				side: 'receivable',
				kind,
				amountINR,
				documentType: 'receipt',
				documentId: id(receipt),
				documentNumber: `RC/${scope}/${receipt}`,
				dueOn: null,
				note: null,
				reversalOf: null,
				agreement: null,
				at,
				by: 'staff_1',
				...over,
			});
		const tds = (receipt: string, amountINR: number, over: Record<string, unknown> = {}) =>
			insertRaw(TdsReceivableModel, {
				_id: id(`tds_${receipt}`),
				businessId: id('biz'),
				section: '194Q',
				amountINR,
				receiptId: id(receipt),
				receiptNumber: `RC/${scope}/${receipt}`,
				...over,
			});
		/** The TDS rows on the business's account: `[receipt, amount, section, row id without the scope]`. */
		const tdsRows = async () =>
			(
				await LedgerEntryModel.find({ businessId: id('biz'), kind: 'tdsDeducted' })
					.sort({ documentId: 1 })
					.lean<{ _id: string; documentId: string; amountINR: number; note: string }[]>()
					.exec()
			).map((entry) => [
				entry.documentId.replace(scope, ''),
				entry.amountINR,
				entry.note,
				entry._id.replace(scope, ''),
			]);
		const owedOn = async (receipt: string) =>
			(
				await LedgerEntryModel.find({ businessId: id('biz'), documentId: id(receipt) })
					.lean<{ amountINR: number }[]>()
					.exec()
			).reduce((sum, entry) => sum + entry.amountINR, 0);

		beforeAll(async () => {
			await connectMongo();
			await row('plain_r', 'plain', 'receipt', -10_000);
			await row('left_out_r', 'left_out', 'receipt', -9_370);
			await tds('left_out', 630);
			await row('has_it_r', 'has_it', 'receipt', -4_694);
			await row('has_it_t', 'has_it', 'tdsDeducted', -306, { note: '194Q' });
			await tds('has_it', 306);
			// Entered wrongly and taken back whole: the receipt's row turned round, its TDS reversed with it.
			await row('reversed_r', 'reversed', 'receipt', -2_000);
			await row('reversed_u', 'reversed', 'receiptReversed', 2_000, { reversalOf: id('reversed_r') });
			await tds('reversed', 100, { reversed: true });
		});
		afterAll(async () => {
			await LedgerEntryModel.deleteMany({ businessId: id('biz') });
			await TdsReceivableModel.deleteMany({ businessId: id('biz') });
			await disconnectMongo();
		});

		it('0064, two runners at once, then a third run: the receipt left out gets its TDS row once', async () => {
			const said = await Promise.all([addReceiptTdsRowsLeftOut(), addReceiptTdsRowsLeftOut()]);
			expect(said.filter((line) => line.startsWith('1 receipt with TDS got the row'))).toHaveLength(1);
			expect(await addReceiptTdsRowsLeftOut()).toBe(
				'every business receipt with TDS has its row on the customer account',
			);
			expect(await tdsRows()).toEqual([
				['has_it', -306, '194Q', 'has_it_t'],
				['left_out', -630, '194Q', 'led_tds_left_out'],
			]);
			const added = await LedgerEntryModel.findById(`led_tds_${id('left_out')}`)
				.lean<Record<string, unknown>>()
				.exec();
			expect(added).toMatchObject({
				businessId: id('biz'),
				side: 'receivable',
				documentType: 'receipt',
				documentNumber: `RC/${scope}/left_out`,
				dueOn: null,
				reversalOf: null,
				at,
				by: 'staff_1',
			});
			expect(await owedOn('plain')).toBe(-10_000);
			expect(await owedOn('left_out')).toBe(-10_000);
			expect(await owedOn('has_it')).toBe(-5_000);
			expect(await owedOn('reversed')).toBe(0);
		});

		it('0026 on the database: it asks for the TDS row by its kind, so a receipt that has one gets no second', async () => {
			await addReceiptTdsRows();
			const rows = await tdsRows();
			expect(rows.filter(([receipt]) => receipt === 'left_out')).toEqual([
				['left_out', -630, '194Q', 'led_tds_left_out'],
			]);
			expect(rows.filter(([receipt]) => receipt === 'has_it')).toEqual([['has_it', -306, '194Q', 'has_it_t']]);
		});
	},
);
