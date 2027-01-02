import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	DetailChangeQuery,
	DetailChangeView,
	DetailPapersPage,
	DetailPapersQuery,
	DetailSubject,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, RequirePermissions } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { DetailChangesService } from './detail-changes.service';

/** Whoever may save one of these details may ask what its change would do; the service checks the right of its own kind. */
const EDITORS = ['company.edit', 'location.edit', 'business.edit', 'supplier.edit', 'payroll.edit'] as const;

/** What the window shows when a detail that papers carry has been changed ("When a detail changes", approved 31 Dec 2026). */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@NotPlaceBound('numbers and days of the papers that carry a detail the person may change: no money, and nobody’s name')
@Controller('admin/detail-changes')
export class DetailChangesController {
	constructor(private readonly details: DetailChangesService) {}

	@Get(':kind/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions([...EDITORS])
	@Returns(DetailChangeView)
	@ApiOperation({ operationId: 'getDetailChange', summary: 'The papers that carry a name, an address or a number' })
	view(
		@Param(new ZodValidationPipe(DetailSubject)) subject: DetailSubject,
		@Query(new ZodValidationPipe(DetailChangeQuery)) query: DetailChangeQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<DetailChangeView> {
		return this.details.view(subject, query, principal);
	}

	@Get(':kind/:id/papers')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions([...EDITORS])
	@Returns(DetailPapersPage)
	@ApiOperation({ operationId: 'listDetailPapers', summary: 'Those papers, the ones that can be put right first' })
	papers(
		@Param(new ZodValidationPipe(DetailSubject)) subject: DetailSubject,
		@Query(new ZodValidationPipe(DetailPapersQuery)) { page }: DetailPapersQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<DetailPapersPage> {
		return this.details.list(subject, page, principal);
	}
}
