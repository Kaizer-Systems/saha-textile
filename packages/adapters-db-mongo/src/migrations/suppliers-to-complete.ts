import { MongoSupplierRepository } from '../repositories/purchasing.repository';

/**
 * Migration 0077. A business marked "sells to us" on the Businesses form was saved without the supplier's own fields
 * (its GST kind, payment terms, item codes and tax type), so no bill could be entered for it. The form now saves them
 * and the store refuses to read such a party as a supplier until it is complete. This step lists the parties already
 * saved that way, by name with what each lacks, for staff to open under Businesses and save once.
 *
 * It changes nothing: no kind, term or tax type is assumed for any party, and no bill, order or payment is touched.
 *
 * Safe to run twice: it only reads.
 */
export async function listSuppliersToComplete(): Promise<string> {
	const rows = await new MongoSupplierRepository().listIncomplete();
	if (!rows.length) return 'every business that sells to us has its supplier details saved';
	const named = rows.map((row) => `${row.legalName} (${row.id}: ${row.missing.join(', ')})`).join('; ');
	return `${rows.length} ${rows.length === 1 ? 'business sells' : 'businesses sell'} to us without supplier details, to be opened under Businesses and saved: ${named}`;
}
