import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	BankAccountWrite,
	CompanyProfileWrite,
	GstRegistrationWrite,
	LocationWrite,
	ShopDetailsWrite,
	SupplierWrite,
} from '@saha-textile/contracts';

import { BanksService } from '../../src/banks/banks.service';
import { CompanyService } from '../../src/company/company.service';
import { LedgerService } from '../../src/ledger/ledger.service';
import { LocationsService } from '../../src/locations/locations.service';
import { ShopDetailsService } from '../../src/purchasing/shop-details.service';
import { SuppliersService } from '../../src/purchasing/suppliers.service';
import { Books, gstin, OWNER_ID, owner, service } from './boot';

/** The PAN and GSTIN of the made-up company the smaller money tests keep books for. */
export const ONE_STORE_PAN = 'AAAPS4321Q';
export const ONE_STORE_GSTIN = gstin('19', ONE_STORE_PAN);

/**
 * A company with one store and one bank account, its books set up and started on a day: what a money test needs before
 * its own documents. `kind`: a partnership deducts TDS whatever its turnover, a proprietorship only past a limit.
 * `registeredFrom`: the GST registration's first day, when the books began before it.
 */
export async function oneStore(
	app: NestFastifyApplication,
	startsOn: string,
	kind: 'proprietorship' | 'partnership' = 'proprietorship',
	registeredFrom = startsOn,
): Promise<{ books: Books; storeId: string; bankId: string; registrationId: string }> {
	const owners =
		kind === 'partnership'
			? {
					partners: ['A', 'B'].map((name, index) => ({
						id: `ptn_${name}`,
						name: `Partner ${name}`,
						pan: `AAAPT432${index}Q`,
						working: true,
						profitSharePercent: 50,
						capitalINR: 0,
						interestOnCapitalPercent: 0,
						monthlyRemunerationINR: 0,
					})),
				}
			: { proprietor: { name: 'Test Proprietor', pan: ONE_STORE_PAN, openingCapitalINR: 0 } };
	const name = 'Saha Textile (one store)';
	await service(app, CompanyService).saveProfile(
		CompanyProfileWrite.parse({
			kind,
			legalName: name,
			tradeName: 'Saha Textile',
			pan: ONE_STORE_PAN,
			tan: 'CALS01234A',
			booksStartOn: startsOn,
			...owners,
		}),
		OWNER_ID,
		true,
		null,
	);
	const registration = await service(app, CompanyService).saveRegistration(
		null,
		GstRegistrationWrite.parse({
			gstin: ONE_STORE_GSTIN,
			legalName: name,
			terms: { from: registeredFrom, kind: 'regular', scheme: 'monthly' },
		}),
		true,
		() => 'gst_one',
	);
	const store = await service(app, LocationsService).create(
		LocationWrite.parse({
			name: 'One store',
			shortCode: 'ONE',
			warehouse: true,
			store: true,
			address: '2 Hatibagan Road',
			pin: '700004',
			stateCode: '19',
			city: 'Kolkata',
			gstRegistrationId: registration.id,
		}),
		OWNER_ID,
	);
	await service(app, ShopDetailsService).update(
		ShopDetailsWrite.parse({
			legalName: name,
			gstin: ONE_STORE_GSTIN,
			address: '2 Hatibagan Road',
			city: 'Kolkata',
			pin: '700004',
		}),
		OWNER_ID,
		{ canEdit: true },
	);
	await service(app, LedgerService).setUpBooks(OWNER_ID);
	await service(app, BanksService).add(
		BankAccountWrite.parse({
			kind: 'current',
			ifsc: 'HDFC0000002',
			bankName: 'HDFC Bank',
			holder: 'Saha Textile',
			number: '50200087654321',
			shortName: 'HDFC current account',
			locationId: store.id,
			locationIds: [store.id],
		}),
		owner,
	);
	const books = new Books(app);
	await books.load();
	return {
		books,
		storeId: store.id,
		bankId: books.ledgerId('HDFC current account'),
		registrationId: registration.id,
	};
}

/** A supplier in Kolkata; `pan` null and `kind` unregistered for one with no GSTIN. */
export function supplierOf(
	app: NestFastifyApplication,
	name: string,
	over: Partial<{ kind: string; gstin: string | null; pan: string | null; stateCode: string }> = {},
) {
	return service(app, SuppliersService).create(
		SupplierWrite.parse({
			legalName: name,
			shortName: name,
			kind: 'unregistered',
			gstin: null,
			stateCode: '19',
			address: { line: 'Jadavpur', city: 'Kolkata', pin: '700032' },
			paymentTermsDays: 15,
			...over,
		}),
		OWNER_ID,
	);
}
