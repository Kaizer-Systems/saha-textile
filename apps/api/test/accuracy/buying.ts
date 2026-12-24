import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	type PurchaseEntry,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	purchaseWarningKey,
	type PurchaseWarning,
} from '@saha-textile/contracts';

import { PurchaseEntriesService } from '../../src/purchasing/purchase-entries.service';
import { key, owner, service } from './boot';

/** One bill line as a test types it; `good` pieces pass the goods check and the rest are refused as damaged. */
export interface Bought {
	variantId: string;
	quantity: number;
	unitPriceINR: number;
	gstRatePct?: number;
	good?: number;
}

/**
 * Types a supplier's bill, checks its goods and posts it, as staff do on the purchase entry's page. Returns the posted
 * entry and the warnings shown before posting.
 */
export async function buy(
	app: NestFastifyApplication,
	bill: { supplierId: string; locationId: string; number: string; date: string; lines: Bought[] },
): Promise<{ entry: PurchaseEntry; warnings: PurchaseWarning[] }> {
	const entries = service(app, PurchaseEntriesService);
	const write = {
		supplierId: bill.supplierId,
		billNumber: bill.number,
		billDate: bill.date,
		goodsReceivedOn: bill.date,
		locationId: bill.locationId,
		lines: bill.lines.map(({ good: _good, ...line }) => ({ gstRatePct: 5, ...line })),
	};
	const typed = await entries.create(PurchaseEntryWrite.parse(write), owner);
	// The total printed on the paper is what the lines come to.
	const draft = await entries.update(
		typed.id,
		PurchaseEntryWrite.parse({
			...write,
			lines: write.lines.map((line, at) => ({ ...line, lineId: typed.lines[at]?.lineId })),
			printedTotalINR: typed.totals.totalINR,
			version: typed.version,
		}),
		owner,
	);
	const checked = await entries.checkGoods(
		draft.id,
		PurchaseGoodsCheck.parse({
			lines: draft.lines.map((line, at) => {
				const good = bill.lines[at]?.good ?? line.quantity;
				return {
					lineId: line.lineId,
					accepted: good,
					damaged: line.quantity - good,
					missing: 0,
					damageReason: good < line.quantity ? 'damaged_on_arrival' : null,
				};
			}),
		}),
		owner,
	);
	const { warnings } = await entries.postPreview(checked.id, owner);
	const entry = await entries.post(
		checked.id,
		{ acceptWarningCodes: warnings.map(purchaseWarningKey), requestKey: `post-${key()}` },
		owner,
	);
	return { entry, warnings };
}
