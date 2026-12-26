import { Body, Controller, Get, Header, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PaperBookWrite, PaperLeafCancel, PaperLeavesQuery } from '@saha-textile/contracts';
import type { PlaceReach } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AtPlace, PlaceNamed, Reach, WithinReach } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { PaperBooksService } from './paper-books.service';

/**
 * Paper invoice books (date rules, version 2, approved 26 Dec 2026). The list and the leaves are read by whoever reads
 * the settings or the accounts, or sells at the counter; the Administrator role sets a book up; a leaf is cancelled with
 * the permissions it is entered with.
 */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@Controller('admin/paper-books')
export class PaperBooksController {
	constructor(private readonly books: PaperBooksService) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['setting.index', 'accounts.index', 'cash.count'])
	@ApiOperation({
		operationId: 'listPaperBooks',
		summary: 'The paper invoice books, with how many leaves of each are used, cancelled, missing and not used yet',
	})
	list(@Principal() principal: AuthenticatedPrincipal | undefined, @Reach() reach: PlaceReach) {
		return this.books.view(principal, reach);
	}

	@PlaceNamed('act', 'body', 'locationId')
	@Post()
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'addPaperBook',
		summary:
			'Set up a paper invoice book for a shop: its prefix and its first and last leaf, by the Administrator role',
	})
	add(
		@Body(new ZodValidationPipe(PaperBookWrite)) body: PaperBookWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.books.save(null, body, principal);
	}

	@AtPlace('paperBook', 'act')
	@PlaceNamed('act', 'body', 'locationId')
	@Post(':id')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'changePaperBook',
		summary: 'Change a paper invoice book, by the Administrator role; its numbers only until a leaf is entered',
	})
	change(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaperBookWrite)) body: PaperBookWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.books.save(id, body, principal);
	}

	@AtPlace('paperBook', 'see')
	@Get(':id/leaves')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['setting.index', 'accounts.index', 'cash.count'])
	@ApiOperation({
		operationId: 'listPaperLeaves',
		summary: 'The leaves of a paper invoice book, newest first: used, cancelled, missing or reported later',
	})
	leaves(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(PaperLeavesQuery)) query: PaperLeavesQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Reach() reach: PlaceReach,
	) {
		return this.books.leaves(id, query, principal, reach);
	}

	@AtPlace('paperBook', 'act')
	@Post(':id/leaves/:leaf/cancel')
	@HttpCode(204)
	@RequirePermissions('order.create', 'cash.count')
	@ApiOperation({
		operationId: 'cancelPaperLeaf',
		summary:
			'Mark a leaf of a paper invoice book cancelled, with the reason; once, and never a leaf already entered',
	})
	cancel(
		@Param('id') id: string,
		@Param('leaf', ParseIntPipe) leaf: number,
		@Body(new ZodValidationPipe(PaperLeafCancel)) body: PaperLeafCancel,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.books.cancel(id, leaf, body.reason, principal);
	}
}
