import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	type PurchaseEntry,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	purchaseWarningKey,
	type PurchaseWarning,
} from '@saha-textile/contracts';

import type { AuthenticatedPrincipal } from '../../src/auth/session.guard';
import { PurchaseEntriesService } from '../../src/purchasing/purchase-entries.service';
import { key, owner, service } from './boot';

/** One bill line as a test types it; `good` pieces pass the goods check, `missing` never came, the rest are damaged. */
export interface Bought {
	variantId: string;
	quantity: number;
	unitPriceINR: number;
	gstRatePct?: number;
	good?: number;
	missing?: number;
}

export interface TypedBill {
	supplierId: string;
	locationId: string;
	number: string;
	date: string;
	/** The day the goods came, when it isn't the bill's own. */
	goodsReceivedOn?: string;
	/** The freight on the bill, with its own rate. */
	freightINR?: number;
	freightGstRatePct?: number;
	lines: Bought[];
}

/** Types a supplier's bill and checks its goods, as staff do on the purchase entry's page: ready to post. */
export async function checkedBill(
	app: NestFastifyApplication,
	bill: TypedBill,
	who: AuthenticatedPrincipal = owner,
): Promise<PurchaseEntry> {
	const entries = service(app, PurchaseEntriesService);
	const write = {
		supplierId: bill.supplierId,
		billNumber: bill.number,
		billDate: bill.date,
		goodsReceivedOn: bill.goodsReceivedOn ?? bill.date,
		locationId: bill.locationId,
		...(bill.freightINR ? { freightINR: bill.freightINR, freightGstRatePct: bill.freightGstRatePct } : {}),
		lines: bill.lines.map(({ good: _good, missing: _missing, ...line }) => ({ gstRatePct: 5, ...line })),
	};
	const typed = await entries.create(PurchaseEntryWrite.parse(write), who);
	// The total printed on the paper is what the lines come to.
	const draft = await entries.update(
		typed.id,
		PurchaseEntryWrite.parse({
			...write,
			lines: write.lines.map((line, at) => ({ ...line, lineId: typed.lines[at]?.lineId })),
			printedTotalINR: typed.totals.totalINR,
			version: typed.version,
		}),
		who,
	);
	return entries.checkGoods(
		draft.id,
		PurchaseGoodsCheck.parse({
			lines: draft.lines.map((line, at) => {
				const missing = bill.lines[at]?.missing ?? 0;
				const good = bill.lines[at]?.good ?? line.quantity - missing;
				const damaged = line.quantity - good - missing;
				return {
					lineId: line.lineId,
					accepted: good,
					damaged,
					missing,
					damageReason: damaged ? 'damaged_on_arrival' : null,
				};
			}),
		}),
		who,
	);
}

/**
 * Types a supplier's bill, checks its goods and posts it, as staff do on the purchase entry's page. Returns the posted
 * entry and the warnings shown before posting.
 */
export async function buy(
	app: NestFastifyApplication,
	bill: TypedBill,
): Promise<{ entry: PurchaseEntry; warnings: PurchaseWarning[] }> {
	const entries = service(app, PurchaseEntriesService);
	const checked = await checkedBill(app, bill);
	const { warnings } = await entries.postPreview(checked.id, owner);
	const entry = await entries.post(
		checked.id,
		{ acceptWarningCodes: warnings.map(purchaseWarningKey), requestKey: `post-${key()}` },
		owner,
	);
	return { entry, warnings };
}
