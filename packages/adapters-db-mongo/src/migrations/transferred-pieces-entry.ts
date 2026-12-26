import { type DrawnLayer, boughtOnLine, splitArrived } from '@saha-textile/core-domain';

import { InventoryCostLayerModel } from '../models/inventory.model';
import { StockTransferModel } from '../models/transfer.model';

/** A received transfer as this step reads it. */
interface ReceivedTransfer {
	_id: string;
	number: string;
	timeline?: Array<{ status: string; at: string }>;
	lines: Array<{ lineId: string; sku: string; arrived: number | null; drawn?: DrawnLayer[] }>;
}

/** What tells the layers of one transfer line apart: the day, cost and GST rate they were bought at, and how many came. */
const looks = (of: {
	receivedAt: string | Date;
	unitCostINR: number;
	inputTaxRatePct?: number | null;
	quantity: number;
}): string => [new Date(of.receivedAt).toISOString(), of.unitCostINR, of.inputTaxRatePct ?? '', of.quantity].join('|');

/** When a transfer was received; the ones received first are linked first, so a second journey finds the first's link. */
const receivedAt = (transfer: ReceivedTransfer): string =>
	transfer.timeline?.find((step) => step.status === 'received' || step.status === 'received_short')?.at ?? '';

/**
 * Migration 0112 (review R5-03). Receiving a transfer made cost layers that no longer said which purchase entry the
 * pieces were bought on, so pieces moved between two locations could not go back to their supplier.
 *
 * The link is worked out, never guessed. A received transfer keeps the layers its pieces left and how many of each
 * arrived is a fixed rule (`splitArrived`), so each layer it made is found again by its own transfer line, its age, its
 * cost, its GST rate and its pieces, and takes the entry and line of the layer it came from. Where two layers of one line look the
 * same and came from different entries, they can't be told apart: both stay without a link and are named. Pieces no
 * entry brought in (opening stock) have none to take.
 *
 * Safe to run twice: a layer that has its link is left alone.
 */
export async function linkTransferredPieces(): Promise<string> {
	const transfers = await StockTransferModel.find({ status: { $in: ['received', 'received_short'] } })
		.select({ number: 1, timeline: 1, lines: 1 })
		.lean<ReceivedTransfer[]>()
		.exec();
	let linked = 0;
	const unclear = new Set<string>();
	for (const transfer of transfers.sort((a, b) => receivedAt(a).localeCompare(receivedAt(b)))) {
		const waiting = await InventoryCostLayerModel.find({
			sourceType: 'transfer',
			sourceLineId: { $in: transfer.lines.map((line) => line.lineId) },
			purchaseInvoiceId: null,
		})
			.lean()
			.exec();
		if (!waiting.length) continue;
		const left = await InventoryCostLayerModel.find({
			_id: { $in: transfer.lines.flatMap((line) => (line.drawn ?? []).map((part) => part.layerId)) },
		})
			.lean()
			.exec();
		const origin = new Map(left.map((layer) => [layer._id, boughtOnLine(layer)]));
		for (const line of transfer.lines) {
			const parts = splitArrived(line.drawn ?? [], line.arrived ?? 0).arrived;
			for (const layer of waiting.filter((row) => row.sourceLineId === line.lineId)) {
				const alike = parts.filter(
					(part) => looks(part) === looks({ ...layer, quantity: layer.quantityReceived }),
				);
				const from = [
					...new Map(
						alike.map((part) => {
							const bought = origin.get(part.layerId) ?? null;
							return [bought ? `${bought.purchaseInvoiceId}:${bought.entryLineId}` : '', bought];
						}),
					).values(),
				];
				const [bought] = from;
				if (from.length > 1) unclear.add(`${transfer.number} ${line.sku}`);
				if (from.length !== 1 || !bought) continue;
				await InventoryCostLayerModel.updateOne(
					{ _id: layer._id, purchaseInvoiceId: null },
					{ $set: bought },
				).exec();
				linked += 1;
			}
		}
	}
	const said = linked
		? `cost layers of transferred pieces given back the purchase entry they were bought on: ${linked}`
		: 'every transferred piece whose purchase entry is known already says it';
	return unclear.size
		? `${said}; left as they are, because two entries at one cost on one day can't be told apart: ${[...unclear].join(', ')}`
		: said;
}
