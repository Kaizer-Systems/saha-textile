import { Injectable } from '@nestjs/common';
import type { COMPANY_DATE_FIELDS, DateFieldId, PermissionCode } from '@saha-textile/contracts';

import type { DateReader } from './date-records';

type CompanyField = Extract<DateFieldId, (typeof COMPANY_DATE_FIELDS)[number]>;

/**
 * The company's own days all stand on Settings › Company, which holds what limits them: the first entry of the books, the
 * deed before, and whether the person is an Administrator. A read here has nothing of its own to add; the save works the
 * limits out again from what is stored (core `booksStartDays`, `companyDaysChanged`). The day a detail changed on is asked
 * in the window over its own form, which knows the day the present one holds from (core `detailsAfter` refuses it again).
 */
@Injectable()
export class CompanyDateRecords {
	readonly readers: Readonly<Record<CompanyField, DateReader>>;

	constructor() {
		const onThePage: DateReader = {
			ask: ['setting.index', 'company.edit'],
			enter: 'company.edit',
			place: null,
			read: async () => ({}),
		};
		const inTheWindow = (...edit: [PermissionCode, ...PermissionCode[]]): DateReader => ({
			...onThePage,
			ask: edit,
			enter: edit[0],
		});
		this.readers = {
			'company.booksStartOn': onThePage,
			'company.deedFrom': onThePage,
			'company.directorSince': onThePage,
			'company.detailsFrom': inTheWindow('company.edit'),
			'location.detailsFrom': inTheWindow('location.edit'),
			'business.detailsFrom': inTheWindow('business.edit', 'supplier.edit'),
			'employee.detailsFrom': inTheWindow('payroll.edit'),
		};
	}
}
