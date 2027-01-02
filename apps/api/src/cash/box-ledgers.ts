import type { CashBox, Ledger, Location } from '@saha-textile/contracts';

/**
 * The turn of a location's name: a rename takes it, and so does a save of the cash boxes that names their ledgers after
 * it, so of the two at one moment the second sees what the first saved.
 */
export const placeNameTurn = (locationId: string): string => `place-name:${locationId}`;

/** A cash box's ledger as the chart names it: the box, then its location. */
export const boxLedgerName = (box: string, place: string): string => `${box} · ${place}`;

/** The ledgers of these boxes that say something else than their box and its location do now, with what they should say. */
export function boxLedgersBehind(
	boxes: readonly Pick<CashBox, 'ledgerId' | 'locationId' | 'name' | 'active'>[],
	places: readonly Pick<Location, 'id' | 'name'>[],
	ledgers: readonly Ledger[],
): { ledger: Ledger; name: string; active: boolean }[] {
	return boxes.flatMap((box) => {
		const place = places.find(({ id }) => id === box.locationId);
		const ledger = ledgers.find(({ id }) => id === box.ledgerId);
		if (!place || !ledger) return [];
		const name = boxLedgerName(box.name, place.name);
		return ledger.name === name && ledger.active === box.active ? [] : [{ ledger, name, active: box.active }];
	});
}

/**
 * The same on the day a location's name typed ahead begins, when nobody is saving: only the ledgers still called what
 * their box called them under an earlier name of the location. One that somebody named themselves stays:
 * a save by a person names every ledger of the box (`boxLedgersBehind`), a timed job never goes over what a person typed.
 * The two differ on purpose.
 */
export function boxLedgersOnItsDay(
	boxes: readonly Pick<CashBox, 'ledgerId' | 'locationId' | 'name' | 'active'>[],
	place: Pick<Location, 'id' | 'name' | 'places'>,
	ledgers: readonly Ledger[],
): { ledger: Ledger; name: string }[] {
	const earlier = (place.places ?? []).map(({ name }) => name).filter((name) => name !== place.name);
	return boxes.flatMap((box) =>
		boxLedgersBehind([box], [place], ledgers).filter(({ ledger }) =>
			earlier.some((name) => ledger.name === boxLedgerName(box.name, name)),
		),
	);
}
