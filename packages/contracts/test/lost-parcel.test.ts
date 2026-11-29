import { describe, expect, it } from 'vitest';

import { CreditNote, LostParcelWrite } from '../src/index';

/** A parcel the courier lost or damaged (CA D14, D14.2, recommended and built 29 Nov). */

describe('lost or damaged parcel', () => {
	it('writes off a lost parcel, and lets a damaged one be held as damaged', () => {
		expect(LostParcelWrite.parse({ cause: 'lost' })).toEqual({ cause: 'lost', outcome: 'write_off', note: '' });
		expect(LostParcelWrite.parse({ cause: 'damaged', outcome: 'damaged' }).outcome).toBe('damaged');
	});

	it('refuses holding a lost parcel as damaged: nothing came back to hold', () => {
		const held = LostParcelWrite.safeParse({ cause: 'lost', outcome: 'damaged' });
		expect(held.error?.issues[0]?.message).toBe('lost_parcel_written_off');
	});

	it('reads an older credit note with no courier claim', () => {
		expect(CreditNote.shape.courierClaim.parse(undefined)).toBeUndefined();
	});
});
