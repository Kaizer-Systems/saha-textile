import { MongoEmployeeRepository } from '@saha-textile/adapters-db-mongo';

import type { AppConfig } from '../config/app-config';

/**
 * The employee store, personal details sealed with the payroll key. Payroll provides it, and so does the ledger, whose
 * year close asks who was employed in March (B13 note 5); both read the same collection.
 */
export function employeeStoreFor(config: Pick<AppConfig, 'payroll'>): MongoEmployeeRepository {
	const key = config.payroll.piiKey;
	return new MongoEmployeeRepository(key ? new Uint8Array(Buffer.from(key, 'base64')) : null);
}
