import type { TaxInvoice } from '@saha-textile/contracts';

/** An order's issued invoice waiting for its parcel or, failing that, its latest one (e-documents cite it). */
export const currentInvoice = <T extends Pick<TaxInvoice, 'status' | 'shipmentId'>>(
	invoices: readonly T[],
): T | null => {
	const issued = invoices.filter((invoice) => invoice.status === 'issued');
	return issued.find((invoice) => !invoice.shipmentId) ?? issued.at(-1) ?? null;
};
