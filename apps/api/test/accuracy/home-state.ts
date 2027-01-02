import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { type GstRegistration, GstRegistrationWrite } from '@saha-textile/contracts';

import { CompanyService } from '../../src/company/company.service';
import { gstin, OWNER_ID, service } from './boot';
import { ONE_STORE_GSTIN, ONE_STORE_PAN } from './one-store';

/** The registration in Maharashtra, beside the one store's own in West Bengal. */
const BESIDE = 'gst_beside';

/**
 * Moves the home State of the company `oneStore` makes, as a business that moves does: its registration in West Bengal is
 * switched off, or on again, beside one in Maharashtra.
 */
export async function homeStateTo(app: NestFastifyApplication, state: '19' | '27'): Promise<void> {
	const company = service(app, CompanyService);
	const rows = await company.registrations();
	const home = rows.find((row) => row.gstin === ONE_STORE_GSTIN) as GstRegistration;
	const write = (over: object) => GstRegistrationWrite.parse({ ...home, terms: home.terms[0], ...over });
	if (!rows.some(({ id }) => id === BESIDE))
		await company.saveRegistration(
			null,
			write({ gstin: gstin('27', ONE_STORE_PAN) }),
			true,
			() => BESIDE,
			OWNER_ID,
		);
	await company.saveRegistration(
		home.id,
		write({ active: state === '19' }),
		true,
		() => home.id,
		OWNER_ID,
		home.updatedAt,
	);
}
