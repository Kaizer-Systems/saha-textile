/**
 * A tag's key: two names that differ only in case or spaces are one tag ("Puja 2027", "puja  2027", "Puja2027").
 * Letters that look the same but are stored differently (a full-width digit, a joined accent) count as the same.
 */
export function productTagKey(name: string): string {
	return name.normalize('NFKC').toLocaleLowerCase('en').replace(/\s+/g, '');
}
