import { randomUUID } from 'node:crypto';

import { AuditLog } from '@saha-textile/contracts';
import type { ReleaseStep } from '@saha-textile/core-domain';

import { INVOICED_LINE_KEY } from '../models/guarded-indexes';
import { TaxInvoiceModel } from '../models/ledger.model';
import { MongoAuditLogRepository } from '../repositories/governance.repository';

/** An order line on more than one issued tax invoice (OS-05), as a person needs it to put it right. */
export interface LineInvoicedTwice {
	orderId: string;
	orderNumber: string | null;
	lineId: string;
	/** Every issued invoice that bills the line, oldest first. */
	invoices: { id: string; number: string; date: string }[];
}

interface Group {
	_id: { orderId: string; lineId: string };
	orderNumber: string | null;
	invoices: { id: string; number: string; date: string }[];
}

/** How many lines the release's own words name; the audit rows hold every one. */
const NAMED = 20;

/** Order lines billed on more than one issued tax invoice. Reads only: no invoice is changed or cancelled. */
export async function linesInvoicedTwice(): Promise<LineInvoicedTwice[]> {
	const groups = await TaxInvoiceModel.aggregate<Group>([
		{ $match: INVOICED_LINE_KEY.partialFilterExpression },
		{ $sort: { createdAt: 1, _id: 1 } },
		{ $unwind: '$lines' },
		{
			$group: {
				_id: { orderId: '$orderId', lineId: '$lines.lineId' },
				orderNumber: { $first: '$orderNumber' },
				// One invoice counts once, however often it names the line.
				invoices: { $addToSet: { id: '$_id', number: '$number', date: '$date' } },
			},
		},
		{ $match: { 'invoices.1': { $exists: true } } },
		{ $sort: { '_id.orderId': 1, '_id.lineId': 1 } },
	]).exec();
	return groups.map((group) => ({
		orderId: group._id.orderId,
		orderNumber: group.orderNumber,
		lineId: group._id.lineId,
		invoices: [...group.invoices].sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number)),
	}));
}

/** "ST-2612-000001 line ln_2: TI/26-27/000004, TI/26-27/000009" for each line, the first twenty by name. */
export function describeInvoicedTwice(lines: readonly LineInvoicedTwice[]): string {
	const named = lines
		.slice(0, NAMED)
		.map(
			(line) =>
				`${line.orderNumber ?? line.orderId} line ${line.lineId}: ${line.invoices.map((i) => i.number).join(', ')}`,
		);
	const more = lines.length > NAMED ? `; and ${lines.length - NAMED} more in Governance › Audit` : '';
	return `${named.join('; ')}${more}`;
}

const waiting = (lines: readonly LineInvoicedTwice[]): string =>
	`${lines.length} order ${lines.length === 1 ? 'line is' : 'lines are'} on more than one tax invoice, so the ` +
	`one-invoice-per-line key waits until the accountant has put ${lines.length === 1 ? 'it' : 'them'} right with a ` +
	`credit note against the extra invoice (and cancelled that invoice where its month is not filed): ` +
	describeInvoicedTwice(lines);

/** One warning row per line in Governance › Audit, so the accountant finds the list there. */
async function logTwice(lines: readonly LineInvoicedTwice[], at: Date): Promise<void> {
	const audit = new MongoAuditLogRepository();
	for (const line of lines)
		await audit.append(
			AuditLog.parse({
				id: `aud_${randomUUID()}`,
				audience: 'system',
				action: 'taxInvoice.line_invoiced_twice',
				entityType: 'order',
				entityId: line.orderId,
				severity: 'warn',
				retentionTier: 'books',
				metadata: { orderNumber: line.orderNumber, lineId: line.lineId, invoices: line.invoices },
				createdAt: at.toISOString(),
			}),
		);
}

/** The key as MongoDB holds it, when it matches its definition; null when it is missing or different. */
async function liveKey(): Promise<'same' | 'different' | null> {
	const live = await TaxInvoiceModel.collection.indexes().catch((error: unknown) => {
		// A database with no tax invoice yet has no collection to ask.
		if ((error as { code?: number }).code === 26) return [];
		throw error;
	});
	const found = live.find((index) => index.name === INVOICED_LINE_KEY.name);
	if (!found) return null;
	const shape = (index: { key: unknown; unique?: unknown; partialFilterExpression?: unknown }) =>
		JSON.stringify([index.key, Boolean(index.unique), index.partialFilterExpression]);
	return shape(found) === shape({ ...INVOICED_LINE_KEY, unique: true }) ? 'same' : 'different';
}

/**
 * OS-05 (audit verdict, 23 Dec 2026): the unique key that keeps an order line to one issued tax invoice. Lines already
 * billed twice are listed first (in the release's words and as warning rows in Governance › Audit) and the key is
 * built only when there are none; until then the release goes on without it, and the invoice step's own check inside
 * its transaction still refuses a second invoice. Never changes an invoice: a posted document is put right with a
 * credit note, by a person.
 */
export function invoicedLineKeyStep(clock: () => Date = () => new Date()): ReleaseStep {
	return {
		key: 'invoiced-line-key',
		label: 'One tax invoice per order line',
		cadence: 'when-changed',
		needed: async () => {
			const live = await liveKey();
			if (live === 'same') return { needed: false, reason: 'the key is in place' };
			return { needed: true, reason: live ? 'the key differs from its definition' : 'the key is not built yet' };
		},
		run: async () => {
			const twice = await linesInvoicedTwice();
			if (twice.length) {
				await logTwice(twice, clock());
				return waiting(twice);
			}
			if ((await liveKey()) === 'different') await TaxInvoiceModel.collection.dropIndex(INVOICED_LINE_KEY.name);
			try {
				await TaxInvoiceModel.collection.createIndex(INVOICED_LINE_KEY.key, {
					name: INVOICED_LINE_KEY.name,
					unique: true,
					partialFilterExpression: INVOICED_LINE_KEY.partialFilterExpression,
				});
			} catch (error) {
				// The release before this one still serves meanwhile, and may invoice a line twice after the list was read.
				if ((error as { code?: number }).code !== 11000) throw error;
				const late = await linesInvoicedTwice();
				await logTwice(late, clock());
				return waiting(late);
			}
			return 'built: no order line is on more than one issued tax invoice';
		},
		check: async () => {
			if ((await liveKey()) === 'same')
				return { ok: true, detail: 'every order line is on at most one issued tax invoice (key in place)' };
			// Lines billed twice are for the accountant to put right; the release never stops for them.
			const twice = await linesInvoicedTwice();
			return { ok: true, detail: twice.length ? waiting(twice) : 'the key is not built yet' };
		},
	};
}
