/**
 * Settings › Features › Tax invoices switched off (owner, 23 Dec 2026: "Tax invoices are obviously required"). A goods
 * order reaches Packed one way only: stock-out note, tax invoice, Packed. With the switch off the order page says where
 * to switch it on, with the way there for a person who may change it and plain words for one who may not.
 *
 * Who may change it is what the server asks on its two routes: the Features page reads with See Settings pages and
 * saves with Edit company (`apps/api/src/company/company.controller.ts`).
 */
export function mayChangeFeatures(held: readonly string[]): boolean {
	return held.includes('setting.index') && held.includes('company.edit');
}

/** The Features page. */
export const FEATURES_PAGE = '/setting/features';
