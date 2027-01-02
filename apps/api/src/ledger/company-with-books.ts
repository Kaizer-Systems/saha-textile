import { Body, Controller, Inject, Injectable, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { type CompanyProfile, CompanyProfileSave } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { canEdit } from '../company/company.controller';
import { CompanyService } from '../company/company.service';
import { EveryPlaceOnly } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { LedgerService } from './ledger.service';

/** "Save and set up the books" on Settings › Company (AT1): the company and its books in one step, or neither. */
@Injectable()
export class CompanyWithBooksService {
	constructor(
		@Inject(CompanyService) private readonly company: Pick<CompanyService, 'profileToSave'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'saveWithBooks'>,
	) {}

	/** Saved only over the copy the form was filled from, so the same form sent twice is saved once. */
	save(write: CompanyProfileSave, principal: AuthenticatedPrincipal | undefined): Promise<CompanyProfile> {
		const by = principal?.userId ?? null;
		return this.ledger.saveWithBooks(
			() =>
				this.company.profileToSave(
					write.profile,
					by,
					canEdit(principal),
					write.expectedUpdatedAt,
					write.change,
				),
			by,
		);
	}
}

/** It sits with the ledger, which sets the books up; the address is the company's. */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@Controller('admin/company')
export class CompanyWithBooksController {
	constructor(private readonly company: CompanyWithBooksService) {}

	// The rights of both: to open Settings and to set the books up; the service asks for company.edit.
	@EveryPlaceOnly('act')
	@Put('with-books')
	@RequirePermissions('setting.index', 'accounts_template.edit')
	@ApiOperation({
		operationId: 'saveCompanyWithBooks',
		summary: 'Save the company profile over the copy read and set up its books, in one step',
	})
	save(
		@Body(new ZodValidationPipe(CompanyProfileSave)) body: CompanyProfileSave,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.company.save(body, principal);
	}
}
