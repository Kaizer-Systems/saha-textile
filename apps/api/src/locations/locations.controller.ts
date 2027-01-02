import {
	Body,
	Controller,
	Get,
	Header,
	HttpCode,
	Param,
	Post,
	Put,
	Query,
	Req,
	UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AdminUserLocationsUpdate,
	LocationActiveWrite,
	LocationChipWrite,
	LocationStockHereQuery,
	LocationUpdate,
	LocationWrite,
	LocationPage,
	LocationStockHere,
	Location,
	AdminUserLocations,
	LocationChip,
} from '@saha-textile/contracts';

import type { FastifyRequest } from 'fastify';

import { PeoplePlacesService } from '../access/people-places.service';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Returns } from '../common/returns.decorator';
import { API_TAGS } from '../openapi-tags';
import { LocationsService } from './locations.service';
import { NotPlaceBound, PlaceNamed, WithinReach } from './place.decorator';
import { AddsOnce } from '../common/once/adds-once.decorator';

const by = (principal: AuthenticatedPrincipal | undefined): string | null => principal?.userId ?? null;

/** Settings › Locations and who works where (accounts brief K1–K3, L1). */
@ApiTags(API_TAGS.stock)
@Audience('admin')
@Controller('admin/locations')
export class LocationsController {
	constructor(
		readonly locations: LocationsService,
		private readonly places: PeoplePlacesService,
	) {}

	@NotPlaceBound('the list of the company’s locations, for Settings and for the forms that name a location')
	@Get()
	@Header('Cache-Control', 'no-store')
	// Settings › Locations reads it, and so does every form that names a location on a page of the books, of
	// payroll or of the cash boxes (a voucher, an asset, a bank account, an employee, a payroll run, a cash box):
	// any one of those pages' own permissions is enough. Each reader still gets only the locations of their reach.
	@RequirePermissions(['setting.index', 'accounts.index', 'payroll.index', 'cash.settings'])
	@ApiOperation({
		operationId: 'listLocations',
		summary: 'Locations with their kinds, GSTIN and people (staff see only theirs)',
	})
	list(@Principal() principal?: AuthenticatedPrincipal) {
		return this.locations.list(principal);
	}

	@PlaceNamed('see', 'params', 'id')
	@Get(':id/page')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@Returns(LocationPage)
	@ApiOperation({
		operationId: 'locationPage',
		summary: "A location's page: its figures, people, open orders and transfers",
	})
	page(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.locations.page(id, principal);
	}

	@PlaceNamed('see', 'params', 'id')
	@Get(':id/stock')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@Returns(LocationStockHere)
	@ApiOperation({ operationId: 'locationStockHere', summary: 'The items held at a location, with their cost' })
	stock(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(LocationStockHereQuery)) query: LocationStockHereQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.locations.stockHere(id, query, principal);
	}

	// Adding a location is a setting of the whole company, behind Edit locations. The bank accounts ticked with it are turned
	// only by someone who works there, so the service needs the person's reach.
	@WithinReach('see')
	@Post()
	@AddsOnce<LocationsController>('location', ({ locations }, { id }) => locations.added(id))
	@RequirePermissions('location.edit')
	@Returns(Location, 201)
	@ApiOperation({
		operationId: 'createLocation',
		summary: 'Add a warehouse, store or office, with the bank accounts ticked',
	})
	create(
		@Body(new ZodValidationPipe(LocationWrite)) body: LocationWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.locations.create(body, by(principal), principal);
	}

	// As for a new one: its own details are a setting of the whole company, its bank accounts are not.
	@WithinReach('see')
	@Put(':id')
	@RequirePermissions('location.edit')
	@Returns(Location)
	@ApiOperation({
		operationId: 'saveLocation',
		summary: 'Save a location over the copy read, with the bank accounts turned',
	})
	save(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(LocationUpdate)) body: LocationUpdate,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.locations.update(id, body, by(principal), principal);
	}

	@NotPlaceBound('switching a location on or off is a setting of the whole company, behind Edit locations')
	@Post(':id/active')
	@HttpCode(200)
	@RequirePermissions('location.edit')
	@Returns(Location)
	@ApiOperation({
		operationId: 'setLocationActive',
		summary: 'Switch a location off or on (never deleted once used)',
	})
	setActive(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(LocationActiveWrite)) body: LocationActiveWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.locations.setActive(id, body.active, by(principal));
	}

	@NotPlaceBound('where a person works: reading it is behind See Settings pages')
	@Get('users/:userId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@Returns(AdminUserLocations)
	@ApiOperation({ operationId: 'userLocations', summary: 'Where an admin user works' })
	adminUserLocations(@Param('userId') userId: string) {
		return this.locations.adminUserLocations(userId);
	}

	/**
	 * Setting a person's places is a grant (Users and Roles round 3): the service holds it to the grant rules (only
	 * locations the giver has; "works at every location" by an Administrator only; never on a person who holds more)
	 * and writes the audit row in the same transaction.
	 */
	@NotPlaceBound('setting where a person works is a grant, judged by the grant rules (only locations the giver has)')
	@Put('users/:userId')
	@RequirePermissions('location.edit')
	@Returns(AdminUserLocations)
	@ApiOperation({
		operationId: 'saveUserLocations',
		summary:
			'Set where an admin user works and where they can only look, their home, and "every location" (grant rules; audited)',
	})
	saveAdminUserLocations(
		@Param('userId') userId: string,
		@Body(new ZodValidationPipe(AdminUserLocationsUpdate)) body: AdminUserLocationsUpdate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	) {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.places.save(principal.userId, userId, body, typeof request.id === 'string' ? request.id : null);
	}
}

/** The header's location chip for the signed-in user (L2, L3): open to every admin user. */
@ApiTags(API_TAGS.stock)
@Audience('admin')
@NotPlaceBound('the reader’s own header pill: it narrows what the screens show and decides nothing on the server')
@Controller('admin/me/location')
export class MyLocationController {
	constructor(private readonly locations: LocationsService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@Returns(LocationChip)
	@ApiOperation({
		operationId: 'myLocation',
		summary: 'The location chip: current location, choices, may switch, may see all',
	})
	chip(@Principal() principal?: AuthenticatedPrincipal) {
		return this.locations.chip(principal);
	}

	@Put()
	@Returns(LocationChip)
	@ApiOperation({
		operationId: 'switchMyLocation',
		summary: 'Move the chip to one location, or all (null) when allowed',
	})
	switch(
		@Body(new ZodValidationPipe(LocationChipWrite)) body: LocationChipWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.locations.setChip(principal, body.locationId);
	}
}
