import type { Provider } from '@angular/core';

import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';

import { TdsGateway } from '@core/accounts/tds.gateway';

import type { TdsSectionFromUs } from '@saha-textile/contracts';

/** The day section 393 takes the place of every older section. */
export const NEW_ACT_FROM = '2026-04-01'; // law-values:allow what the API answers in these specs
const PAID_FOR = [
	{ key: 'purchase_of_goods', name: 'Purchase of goods', code: '194Q' },
	{ key: 'contractor_other_payment', name: 'Contractor, others', code: '194C' },
	{ key: 'professional_fees', name: 'Fees for professional services', code: '194J' },
];

/** The sections a day has, as the API answers them: the older Act's numbers to 31 March 2026, and 393 after. */
export const sectionsOn = (day: string): TdsSectionFromUs[] =>
	PAID_FOR.map((section) => (day < NEW_ACT_FROM ? section : { ...section, code: '393' }));

/** For the specs of a receipt and of a set-off: the sections "Customer deducted TDS" offers on its day. */
export function customerTdsSections(fromUs: unknown = (day: string) => of(sectionsOn(day))): Provider[] {
	return [
		provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
		{ provide: TdsGateway, useValue: { fromUs } },
	];
}
