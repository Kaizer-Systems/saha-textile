import { describe, expect, it } from 'vitest';

import { correctionKey, disposalKey, saleNoteKey } from '../src/assets/disposal-rules';
import { productTagKey } from '../src/catalog/product-tags';
import { lapsedCreditKey } from '../src/gst/lapsed-credit';
import { accountTurn } from '../src/orders/account-hold';
import { bonusEntryKey, bonusInOneEntry } from '../src/payroll/bonus';
import { AccountAlreadyExistsError } from '../src/ports/admin-user.repository';
import { InvitePendingError } from '../src/ports/auth.repository';
import { NumberingSettingsUnreadableError } from '../src/ports/orders-build.port';
import { ExtraAlreadyGivenError } from '../src/ports/role.repository';
import { PayoutHeldError } from '../src/ports/settlement.repository';
import { CreditNoteUsedMeanwhileError } from '../src/purchasing/return-credit-note';

describe('what a store refuses, by name, so a caller can answer it in words', () => {
	it.each([
		[new AccountAlreadyExistsError(), 'AccountAlreadyExistsError', {}],
		[new InvitePendingError('staff@example.test'), 'InvitePendingError', { emailNormalized: 'staff@example.test' }],
		[
			new ExtraAlreadyGivenError('adm_1', 'order.edit'),
			'ExtraAlreadyGivenError',
			{ userId: 'adm_1', code: 'order.edit' },
		],
		[
			new NumberingSettingsUnreadableError('no series'),
			'NumberingSettingsUnreadableError',
			{ reason: 'no series' },
		],
		[new CreditNoteUsedMeanwhileError('cn|1'), 'CreditNoteUsedMeanwhileError', { key: 'cn|1' }],
	])('%s', (error, name, facts) => {
		expect(error).toBeInstanceOf(Error);
		expect(error).toMatchObject({ name, ...facts });
	});

	it('never says whose address an invitation waits for, and keeps what the database said of a held payout', () => {
		expect(new InvitePendingError('staff@example.test').message).not.toContain('staff@example.test');
		const cause = new Error('duplicate key');
		expect(new PayoutHeldError({ cause })).toMatchObject({
			name: 'PayoutHeldError',
			message: 'payout_held',
			cause,
		});
	});
});

describe('the keys an entry is posted once under', () => {
	it('are one per disposal and per credit note of an asset, and one for its correction', () => {
		const keys = [
			disposalKey('fa_1', 1),
			disposalKey('fa_1', 2),
			saleNoteKey('fa_1', 1),
			correctionKey('fa_1'),
			correctionKey('fa_2'),
		];
		expect(new Set(keys).size).toBe(keys.length);
	});

	it('are one per bonus payment, and the year alone for one made in one entry for everyone', () => {
		expect(bonusEntryKey('2025-26', bonusInOneEntry('2025-26'))).toBe('bonusPay:2025-26');
		expect(bonusEntryKey('2025-26', 'pay_1')).toBe('bonusPay:2025-26:pay_1');
	});

	it('are one per bill’s lost credit, and one turn per business’s account', () => {
		expect(lapsedCreditKey('purchaseEntry' as never, 'pe_1')).not.toBe(
			lapsedCreditKey('expenseBill' as never, 'pe_1'),
		);
		expect(accountTurn('biz_1')).toBe('account:biz_1');
	});

	it('make one tag of names that differ only in case, spaces or how a letter is stored', () => {
		expect(new Set(['Puja 2027', 'puja  2027', 'Puja2027', 'Ｐuja 2027'].map(productTagKey))).toEqual(
			new Set(['puja2027']),
		);
		expect(productTagKey('Café')).toBe(productTagKey('Cafe\u0301'));
	});
});
