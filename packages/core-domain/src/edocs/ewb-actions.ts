import type { EDocument, EWayBillActions, EWayBillClosedWhy } from '@saha-textile/contracts';

import { eWayBillCancelOpenUntil } from './edoc-rules';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const state = (why: EWayBillClosedWhy | null) => ({ open: why === null, why });

/**
 * E-way bill actions brief (EW1): which of Update vehicle, Extend and Cancel an e-way bill allows now. Part B changes
 * while the bill is valid (or before it has a validity, a Part A only bill); Extend from 8 hours before it ends to 8
 * hours after, never past 360 days from making it; Cancel within 24 hours of making it. A cancelled bill allows none.
 */
export function eWayBillActionsAt(
	doc: Pick<EDocument, 'status' | 'generatedAt' | 'validUntil'>,
	nowIso: string,
): Pick<EWayBillActions, 'partB' | 'extend' | 'cancel'> {
	const now = new Date(nowIso).getTime();
	if (doc.status === 'cancelled')
		return {
			partB: state('cancelled'),
			extend: { ...state('cancelled'), from: null, until: null },
			cancel: { ...state('cancelled'), until: null },
		};
	const end = doc.validUntil ? new Date(doc.validUntil).getTime() : null;
	const made = doc.generatedAt ? new Date(doc.generatedAt).getTime() : null;
	const partB = state(end !== null && now > end ? 'ended' : null);
	let extendWhy: EWayBillClosedWhy | null = null;
	if (end === null) extendWhy = 'noValidity';
	else if (made !== null && now > made + 360 * DAY) extendWhy = 'past360Days';
	else if (now < end - 8 * HOUR) extendWhy = 'tooEarly';
	else if (now > end + 8 * HOUR) extendWhy = 'tooLate';
	const cancelUntil = doc.generatedAt ? eWayBillCancelOpenUntil(doc.generatedAt) : null;
	const cancelWhy: EWayBillClosedWhy | null =
		cancelUntil === null ? 'noValidity' : now > new Date(cancelUntil).getTime() ? 'past24Hours' : null;
	return {
		partB,
		extend: {
			...state(extendWhy),
			from: end === null ? null : iso(end - 8 * HOUR),
			until: end === null ? null : iso(end + 8 * HOUR),
		},
		cancel: { ...state(cancelWhy), until: cancelUntil },
	};
}
