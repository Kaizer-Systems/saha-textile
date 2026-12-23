import { describe, expect, it } from 'vitest';

import { setOff, setOffPostsNothing } from '../src/gst/gstr3b-rules';

/** Audit 2 C-14: a month with nothing to set off is settled as it stands, never an open set-off. */

const heads = (igst: number, cgst = 0, sgst = 0) => ({ igst, cgst, sgst });
const NONE = heads(0);

describe('a set-off that posts nothing', () => {
	it('is one with no tax, no credit used, no cash and no reverse charge', () => {
		expect(setOffPostsNothing({ ...setOff(NONE, heads(500)), reverseChargeCash: NONE })).toBe(true);
		expect(setOffPostsNothing({ ...setOff(NONE, NONE), reverseChargeCash: NONE, deposited: null })).toBe(true);
	});

	it('posts something when credit is used, cash is due, reverse charge is paid or a deposit is used', () => {
		expect(setOffPostsNothing({ ...setOff(heads(100), heads(500)), reverseChargeCash: NONE })).toBe(false);
		expect(setOffPostsNothing({ ...setOff(heads(100), NONE), reverseChargeCash: NONE })).toBe(false);
		expect(setOffPostsNothing({ ...setOff(NONE, NONE), reverseChargeCash: heads(0, 9, 9) })).toBe(false);
		expect(
			setOffPostsNothing({ ...setOff(heads(100), NONE), reverseChargeCash: NONE, deposited: heads(100) }),
		).toBe(false);
	});
});
