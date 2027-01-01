import { randomUUID } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import { AuditLog, BillParcels, type ExpenseBill } from '@saha-textile/contracts';

import { accountsRefusal } from '../ledger/accounts-refusal';

export const refuse = (code: string) => new ConflictException(accountsRefusal(code));

/** A bill's link after a change of it or of one of its rows: one version on. */
export function linkAfter(
	bill: ExpenseBill,
	before: BillParcels | null,
	change: Pick<BillParcels, 'mode' | 'listId' | 'source'>,
	by: string | null,
	now: Date,
): BillParcels {
	return BillParcels.parse({
		id: before?.id ?? `bpl_${randomUUID()}`,
		expenseBillId: bill.id,
		supplierId: bill.supplierId,
		month: bill.billDate.slice(0, 7),
		...change,
		version: (before?.version ?? -1) + 1,
		updatedAt: now.toISOString(),
		updatedBy: by,
	});
}

/** What a line says beside the bill and how it is matched. */
export type LineDetails = Readonly<Record<string, string | number | null>>;

/**
 * Every admin change is in the audit log (owner lock 2026-07-23), with the bill's own document log: the link, its rows and
 * their line are saved in one step.
 */
export function linkLine(action: string, link: BillParcels, metadata: LineDetails): AuditLog {
	return AuditLog.parse({
		id: `aud_${randomUUID()}`,
		actorUserId: link.updatedBy,
		audience: 'admin',
		action,
		entityType: 'expenseBill',
		entityId: link.expenseBillId,
		retentionTier: 'books',
		metadata: { mode: link.mode, ...metadata },
		createdAt: link.updatedAt,
	});
}
