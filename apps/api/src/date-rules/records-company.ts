import { Injectable } from '@nestjs/common';
import type { COMPANY_DATE_FIELDS, DateFieldId } from '@saha-textile/contracts';

import type { DateReader } from './date-records';

type CompanyField = Extract<DateFieldId, (typeof COMPANY_DATE_FIELDS)[number]>;

/**
 * The company's own days all stand on Settings › Company, which holds what limits them: the first entry of the books, the
 * deed before, and whether the person is an Administrator. A read here has nothing of its own to add; the save works the
 * limits out again from what is stored (core `booksStartDays`, `companyDaysChanged`).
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
		this.readers = {
			'company.booksStartOn': onThePage,
			'company.deedFrom': onThePage,
			'company.directorSince': onThePage,
		};
	}
}
