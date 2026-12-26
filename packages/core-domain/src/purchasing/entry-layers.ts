/**
 * The pieces of a purchase entry, wherever they are now. An entry's line makes one cost layer where its goods come in;
 * a transfer takes pieces off it and makes layers at the place they arrive. Those keep the entry and the line the
 * pieces were bought on, so they can still go back to their supplier, from the place they are at.
 */

/** What a cost layer says about where its pieces were bought. */
export interface LayerOrigin {
	sourceType?: string | null;
	purchaseInvoiceId?: string | null;
	sourceLineId?: string | null;
	entryLineId?: string | null;
}

/**
 * The entry and the line a layer's pieces were bought on; null for pieces no entry brought in (opening stock, found at a
 * count). On the layer an entry made itself, the line is the layer's own source line.
 */
export function boughtOnLine(layer: LayerOrigin): { purchaseInvoiceId: string; entryLineId: string } | null {
	const line =
		layer.entryLineId ??
		((layer.sourceType ?? 'purchase_invoice') === 'purchase_invoice' ? layer.sourceLineId : null) ??
		null;
	return layer.purchaseInvoiceId && line ? { purchaseInvoiceId: layer.purchaseInvoiceId, entryLineId: line } : null;
}

export interface EntryLayer {
	id: string;
	entryLineId: string | null;
	quantityRemaining: number;
	/** Null on layers placed before locations, which count as the default stock location's. */
	locationId?: string | null;
	receivedAt: string;
}

/** The place asked about, and the default stock location, which also holds the layers that name none. */
export interface EntryPlace {
	here: string | null;
	home: string | null;
}

const isHere = (layer: EntryLayer, place: EntryPlace): boolean => (layer.locationId ?? place.home) === place.here;

/** What is left of an entry line's pieces, at one place and at every other. */
export function entryPiecesLeft(
	layers: readonly EntryLayer[],
	entryLineId: string,
	place: EntryPlace,
): { here: number; elsewhere: number } {
	const left = { here: 0, elsewhere: 0 };
	for (const layer of layers)
		if (layer.entryLineId === entryLineId)
			left[isHere(layer, place) ? 'here' : 'elsewhere'] += layer.quantityRemaining;
	return left;
}

/**
 * The layers `quantity` pieces of an entry's line are drawn from at one place, the oldest first; null when that place
 * doesn't have them all.
 */
export function drawEntryPieces(
	layers: readonly EntryLayer[],
	entryLineId: string,
	place: EntryPlace,
	quantity: number,
): Array<{ layerId: string; quantity: number }> | null {
	const open = layers
		.filter((layer) => layer.entryLineId === entryLineId && layer.quantityRemaining > 0 && isHere(layer, place))
		.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
	const drawn: Array<{ layerId: string; quantity: number }> = [];
	let left = quantity;
	for (const layer of open) {
		if (left <= 0) break;
		const take = Math.min(left, layer.quantityRemaining);
		drawn.push({ layerId: layer.id, quantity: take });
		left -= take;
	}
	return left > 0 ? null : drawn;
}
