import { describe, expect, it } from 'vitest';

import { eWayBillActionsAt } from '../src/edocs/ewb-actions';

/** E-way bill actions brief (EW1): which actions an e-way bill allows now. */
describe('what an e-way bill allows now', () => {
	// Made 30 Nov, 4:31 pm India time (11:01 UTC); valid until 3 Dec, 11:59:59 pm India time.
	const bill = {
		status: 'active' as const,
		generatedAt: '2026-11-30T11:01:00.000Z',
		validUntil: '2026-12-03T18:29:59.000Z',
	};

	it('on 1 Dec: a new vehicle and a cancel, not yet an extension', () => {
		const now = eWayBillActionsAt(bill, '2026-12-01T05:00:00.000Z');
		expect(now.partB).toEqual({ open: true, why: null });
		expect(now.extend).toEqual({
			open: false,
			why: 'tooEarly',
			from: '2026-12-03T10:29:59.000Z',
			until: '2026-12-04T02:29:59.000Z',
		});
		expect(now.cancel).toEqual({ open: true, why: null, until: '2026-12-01T11:01:00.000Z' });
	});

	it('on 3 Dec at 6 pm: extend, but cancel has gone after 24 hours', () => {
		const now = eWayBillActionsAt(bill, '2026-12-03T12:30:00.000Z');
		expect([now.partB.open, now.extend.open, now.cancel.why]).toEqual([true, true, 'past24Hours']);
	});

	it('after it ends: extend for 8 hours more, then nothing but the record', () => {
		const ended = eWayBillActionsAt(bill, '2026-12-04T01:00:00.000Z');
		expect([ended.partB.why, ended.extend.open]).toEqual(['ended', true]);
		expect(eWayBillActionsAt(bill, '2026-12-04T03:00:00.000Z').extend.why).toBe('tooLate');
	});

	it('never extends past 360 days from making it', () => {
		const old = { ...bill, validUntil: '2027-11-26T18:29:59.000Z' };
		expect(eWayBillActionsAt(old, '2027-11-26T12:00:00.000Z').extend.why).toBe('past360Days');
	});

	it('a Part A only bill takes its first vehicle; one with no times can only take Part B; a cancelled one nothing', () => {
		const partA = eWayBillActionsAt({ status: 'active', generatedAt: null, validUntil: null }, bill.generatedAt);
		expect(partA).toEqual({
			partB: { open: true, why: null },
			extend: { open: false, why: 'noValidity', from: null, until: null },
			cancel: { open: false, why: 'noValidity', until: null },
		});
		const cancelled = eWayBillActionsAt({ ...bill, status: 'cancelled' }, '2026-12-01T05:00:00.000Z');
		expect([cancelled.partB.why, cancelled.extend.why, cancelled.cancel.why]).toEqual([
			'cancelled',
			'cancelled',
			'cancelled',
		]);
	});
});
