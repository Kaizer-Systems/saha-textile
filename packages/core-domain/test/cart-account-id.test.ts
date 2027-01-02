import { describe, expect, it } from 'vitest';

import { accountCartId } from '../src/ports/cart.repository';

describe('the id of the bag an account opens', () => {
	it('is the same one each time, and another account’s is another one', () => {
		expect(accountCartId('usr_1')).toBe('cart_usr_1');
		expect(accountCartId('usr_1')).toBe(accountCartId('usr_1'));
		expect(accountCartId('usr_2')).not.toBe(accountCartId('usr_1'));
	});
});
