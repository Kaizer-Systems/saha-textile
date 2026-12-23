import {
	Body,
	Controller,
	Delete,
	Get,
	Header,
	Param,
	Patch,
	Post,
	Put,
	Query,
	Req,
	UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	type AdminGivableResponse,
	type AdminUser,
	type AdminUserAuthorityResponse,
	type AdminUserListResponse,
	type AdminUserRolesAboveTierResponse,
	AdminUserListQuery,
	AdminUserNameRequest,
	AdminUserStatusRequest,
	AssignRoleRequest,
	GiveExtraPermissionsRequest,
	PermissionCode,
	SetAdminUserRoleRequest,
} from '@saha-textile/contracts';
import type { FastifyRequest } from 'fastify';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { AdminUsersService } from './admin-users.service';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * Operator administration — directory, authority, and offboarding.
 *
 * Deny-by-default like `/admin/roles`, but the permissions are split more finely on purpose.
 * Granting authority and removing it are separate codes, and each change is also held to the
 * grant rules in the service: only what you hold, never above your level, and never on a
 * person who holds more than you. Reading the directory or an
 * account's authority is gated by `admin_user.index` rather than by either, since seeing who holds
 * what is not itself a privileged mutation.
 *
 * This surface administers operators only (`DEC-ACCOUNT-SEPARATION` D3).
 */
@ApiTags(API_TAGS.staff)
@Audience('admin')
@NotPlaceBound('people and their access: who may change whom follows the grant rules, not a location')
@Controller('admin/users')
export class AdminUsersController {
	constructor(private readonly users: AdminUsersService) {}

	@Get()
	@RequirePermissions('admin_user.index')
	@ApiOperation({ operationId: 'listAdminUsers', summary: 'Paginated operator directory' })
	list(@Query(new ZodValidationPipe(AdminUserListQuery)) query: AdminUserListQuery): Promise<AdminUserListResponse> {
		return this.users.list(query);
	}

	@Get('givable')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('admin_user_role.assign')
	@ApiOperation({
		operationId: 'listGivableRolesAndExtras',
		summary: 'The roles and extra permissions the signed-in person may give, by the grant rules',
	})
	givable(@Principal() principal: AuthenticatedPrincipal): Promise<AdminGivableResponse> {
		return this.users.givable(principal.userId);
	}

	@Get('roles-above-tier')
	@RequirePermissions('admin_user.index')
	@ApiOperation({
		operationId: 'listRolesAboveTier',
		summary: 'Roles held above the person’s own tier, which grant nothing (F-02, read-only)',
	})
	rolesAboveTier(): Promise<AdminUserRolesAboveTierResponse> {
		return this.users.rolesAboveTier();
	}

	@Get('without-staff-id')
	@RequirePermissions('admin_user.index')
	@ApiOperation({
		operationId: 'listAdminUsersWithoutStaffId',
		summary: 'Accounts still waiting for a first name and surname, so for their staff ID',
	})
	withoutStaffId(): Promise<AdminUser[]> {
		return this.users.withoutStaffId();
	}

	@Get(':userId/authority')
	@RequirePermissions('admin_user.index')
	@ApiOperation({
		operationId: 'getUserAuthority',
		summary: 'The role, extras, places and the resolved permission set of one person',
	})
	authority(@Param('userId') userId: string): Promise<AdminUserAuthorityResponse> {
		return this.users.authority(userId);
	}

	@Put(':userId/role')
	@RequirePermissions('admin_user_role.assign')
	@ApiOperation({
		operationId: 'setAdminUserRole',
		summary: 'Give a person their one role; the level follows it, in one step (audited)',
	})
	setRole(
		@Param('userId') userId: string,
		@Body(new ZodValidationPipe(SetAdminUserRoleRequest)) body: SetAdminUserRoleRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<AdminUserAuthorityResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.users.setRole(principal.userId, userId, body.roleId, requestIdOf(request));
	}

	/**
	 * The route the Edit user screen drawn before the build calls. A person holds one role now, so it does what
	 * `PUT :userId/role` does: the role given replaces the one held.
	 */
	@Post(':userId/roles')
	@RequirePermissions('admin_user_role.assign')
	@ApiOperation({
		operationId: 'assignAdminUserRole',
		summary: 'Give a role, replacing the one held; refused above the actor’s own authority (audited)',
	})
	assign(
		@Param('userId') userId: string,
		@Body(new ZodValidationPipe(AssignRoleRequest)) body: AssignRoleRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<AdminUserAuthorityResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.users.setRole(principal.userId, userId, body.roleId, requestIdOf(request));
	}

	@Delete(':userId/roles/:roleId')
	@RequirePermissions('admin_user_role.revoke')
	@ApiOperation({
		operationId: 'revokeAdminUserRole',
		summary: 'Take a role away; refused for the last Administrator (audited)',
	})
	revoke(
		@Param('userId') userId: string,
		@Param('roleId') roleId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<AdminUserAuthorityResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.users.revokeRole(principal.userId, userId, roleId, requestIdOf(request));
	}

	@Post(':userId/extras')
	@RequirePermissions('admin_user_role.assign')
	@ApiOperation({
		operationId: 'giveAdminUserExtras',
		summary: 'Give extra permissions; only ones the giver holds and that are in use (audited)',
	})
	giveExtras(
		@Param('userId') userId: string,
		@Body(new ZodValidationPipe(GiveExtraPermissionsRequest)) body: GiveExtraPermissionsRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<AdminUserAuthorityResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.users.giveExtras(principal.userId, userId, body.codes, requestIdOf(request));
	}

	@Delete(':userId/extras/:code')
	@RequirePermissions('admin_user_role.revoke')
	@ApiOperation({ operationId: 'takeAdminUserExtraAway', summary: 'Take one extra permission away (audited)' })
	takeExtraAway(
		@Param('userId') userId: string,
		@Param('code', new ZodValidationPipe(PermissionCode)) code: PermissionCode,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<AdminUserAuthorityResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.users.takeExtraAway(principal.userId, userId, code, requestIdOf(request));
	}

	@Patch(':userId/name')
	@RequirePermissions('admin_user.update')
	@ApiOperation({
		operationId: 'setAdminUserName',
		summary: 'Set a person’s first name and surname; an account with no staff ID gets one (audited)',
	})
	setName(
		@Param('userId') userId: string,
		@Body(new ZodValidationPipe(AdminUserNameRequest)) body: AdminUserNameRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<AdminUserAuthorityResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.users.setName(principal.userId, userId, body, requestIdOf(request));
	}

	@Patch(':userId/status')
	@RequirePermissions('admin_user.update')
	@ApiOperation({
		operationId: 'setUserStatus',
		summary: 'Enable or disable an account; disabling revokes every session (audited)',
	})
	setStatus(
		@Param('userId') userId: string,
		@Body(new ZodValidationPipe(AdminUserStatusRequest)) body: AdminUserStatusRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<AdminUserAuthorityResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.users.setStatus(principal.userId, userId, body.status, body.reason ?? null, requestIdOf(request));
	}
}

const requestIdOf = (request: FastifyRequest): string | null => (typeof request.id === 'string' ? request.id : null);
