import { randomUUID } from 'node:crypto';

import { AuditLog } from '@saha-textile/contracts';

import { LedgerEntryModel } from '../models/orders-build.model';
import { SupplierModel } from '../models/purchasing.model';
import { MongoAuditLogRepository } from '../repositories/governance.repository';

/** A set-off recorded before set-offs were entered in the books, for a person to put right. */
export interface SetOffOutsideBooks {
	businessId: string;
	business: string;
	documentId: string;
	number: string | null;
	/** The moment it was dated. */
	at: string;
	amountINR: number;
}

/** How many the release's own words name; the audit rows hold every one. */
const NAMED = 20;

interface Row {
	_id: string;
	businessId: string;
	documentId: string;
	documentNumber?: string | null;
	amountINR: number;
	at: string;
}

/**
 * The set-offs that changed only a business's two accounts: a customer-account row with no entry in the books kept on it,
 * and not reversed since. Its bills and orders still show as unpaid, and Sundry debtors and Sundry creditors as they
 * were. Reads only.
 */
export async function setOffsOutsideBooks(): Promise<SetOffOutsideBooks[]> {
	const rows = await LedgerEntryModel.find({ kind: 'setOff', side: 'receivable', setOff: { $exists: false } })
		.sort({ at: 1, _id: 1 })
		.lean<Row[]>()
		.exec();
	const reversed = new Set(
		(
			await LedgerEntryModel.find({ reversalOf: { $in: rows.map((row) => row._id) } })
				.lean<{ reversalOf: string }[]>()
				.exec()
		).map((row) => row.reversalOf),
	);
	const standing = rows.filter((row) => !reversed.has(row._id));
	const names = new Map(
		(
			await SupplierModel.find({ _id: { $in: standing.map((row) => row.businessId) } })
				.lean<{ _id: unknown; legalName?: string }[]>()
				.exec()
		).map((business) => [String(business._id), business.legalName]),
	);
	return standing.map((row) => ({
		businessId: row.businessId,
		business: names.get(row.businessId) ?? row.businessId,
		documentId: row.documentId,
		number: row.documentNumber ?? null,
		at: row.at,
		amountINR: Math.abs(row.amountINR),
	}));
}

/** "JV/1 of 3 Dec 2026, ₹400, Loom House" for the first twenty. */
export function describeSetOffsOutsideBooks(found: readonly SetOffOutsideBooks[]): string {
	if (!found.length) return 'every set-off that stands is entered in the books';
	const day = (at: string) =>
		new Intl.DateTimeFormat('en-IN', {
			day: 'numeric',
			month: 'short',
			year: 'numeric',
			timeZone: 'Asia/Kolkata',
		}).format(new Date(at));
	const named = found
		.slice(0, NAMED)
		.map((one) => `${one.number ?? one.documentId} of ${day(one.at)}, ₹${one.amountINR}, ${one.business}`);
	const more = found.length > NAMED ? `; and ${found.length - NAMED} more in Governance › Audit` : '';
	return `${found.length} to look at, nothing changed: ${named.join('; ')}${more}`;
}

/**
 * The release step: names every such set-off in the release's words and as a warning row in Governance › Audit. It posts
 * nothing and changes nothing: which bills and orders each one was meant to settle is for a person to say, who undoes it
 * on the business's page and records it again.
 */
export async function listSetOffsOutsideBooks(clock: () => Date = () => new Date()): Promise<string> {
	const found = await setOffsOutsideBooks();
	const audit = new MongoAuditLogRepository();
	for (const one of found)
		await audit.append(
			AuditLog.parse({
				id: `aud_${randomUUID()}`,
				audience: 'system',
				action: 'business.setoff_outside_books',
				entityType: 'business',
				entityId: one.businessId,
				severity: 'warn',
				retentionTier: 'books',
				metadata: { ...one },
				createdAt: clock().toISOString(),
			}),
		);
	return describeSetOffsOutsideBooks(found);
}
