import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
	BankLayoutWrite,
	CommissionExceptionUpdate,
	CustomerAddressReplace,
	EDocKeysWrite,
	GstRegistrationUpdate,
	InboxDraftUpdate,
	LedgerUpdate,
	LocationUpdate,
	MatchRuleSave,
	PurchaseOrderUpdate,
	PurchaseReturnUpdate,
	ShippingExceptionUpdate,
} from '../src/index';

/**
 * A change that writes its whole form over a record names the copy the form was filled from. Left out, the save would be
 * taken as the newest one and write over whatever somebody else saved, so it is refused.
 */
const refusedFor = (schema: z.ZodType, field: string, value?: unknown) =>
	(schema.safeParse(value === undefined ? {} : { [field]: value }).error?.issues ?? []).some(
		({ path }) => path[0] === field,
	);

describe('a change that writes over a record', () => {
	/** Each with what it may say instead of a copy: null where the record may not be there yet, or nobody has changed it. */
	it.each([
		['a ledger', LedgerUpdate, 'expectedUpdatedAt', false],
		['a location', LocationUpdate, 'expectedUpdatedAt', false],
		['a GST registration', GstRegistrationUpdate, 'expectedUpdatedAt', false],
		['a purchase order', PurchaseOrderUpdate, 'version', false],
		['a purchase return', PurchaseReturnUpdate, 'version', false],
		// "Keep mine" over a newer draft is the writer's own choice, and says so.
		['an inbox draft', InboxDraftUpdate, 'version', true],
		['the keys of an e-invoice path', EDocKeysWrite, 'expectedUpdatedAt', true],
		['a bank matching rule', MatchRuleSave, 'expectedUpdatedAt', true],
		['a statement layout', BankLayoutWrite, 'expectedUpdatedAt', true],
		['a commission exception', CommissionExceptionUpdate, 'expectedUpdatedAt', true],
		['a delivery exception', ShippingExceptionUpdate, 'expectedUpdatedAt', true],
		['a saved address', CustomerAddressReplace, 'expectedUpdatedAt', true],
	] as const)('%s: names its copy, and is refused without', (_name, schema, field, orNull) => {
		expect(refusedFor(schema, field)).toBe(true);
		expect(refusedFor(schema, field, null)).toBe(!orNull);
		expect(refusedFor(schema, field, field === 'version' ? (orNull ? 'v1' : 1) : '2027-01-02T04:30:00.000Z')).toBe(
			false,
		);
	});
});
