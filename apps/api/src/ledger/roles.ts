import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	ForbiddenException,
	Get,
	Header,
	Inject,
	Injectable,
	Param,
	Put,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RolePoint, type AuditLog, type Ledger, type RoleRow } from '@saha-textile/contracts';
import {
	ROLE_REGISTRY,
	rolesOf,
	StaleRevisionError,
	withRole,
	withoutRole,
	type AuditLogRepository,
	type GeneralLedgerRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AUDIT_LOG_REPOSITORY, GENERAL_LEDGER_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { accountsRefusal } from './accounts-refusal';
import { LedgerService } from './ledger.service';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * Roles in this company's books (accounts templates AT4): every role the engine posts to, which ledger or group plays
 * it, and the installed template that set it. The list of roles is the engine's; which ledger plays one is data, and a
 * super admin may point a ledger role at another ledger (the old one stops playing it).
 */
@Injectable()
export class RolesService {
	constructor(
		private readonly ledger: LedgerService,
		private readonly templates: AccountsTemplatesService,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly books: Pick<GeneralLedgerRepository, 'changeLedger'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	async rows(): Promise<RoleRow[]> {
		const [chart, charts] = await Promise.all([this.ledger.chart(), this.templates.installedCharts()]);
		return ROLE_REGISTRY.map((role) => {
			const pool: readonly {
				id: string;
				name: string;
				systemKey: string | null;
				roles: string[];
				active?: boolean;
			}[] = role.target === 'ledger' ? chart.ledgers : chart.groups;
			const holders = pool.filter((h) => h.active !== false && rolesOf(h).includes(role.key));
			const only = holders.length === 1 ? holders[0] : undefined;
			return {
				key: role.key,
				target: role.target,
				usedBy: [...role.neededBy],
				holderId: only?.id ?? null,
				holderName: only?.name ?? null,
				// A ledger a person pointed the role at, or made by hand, came from no template.
				fromTemplate: (only && charts.find((c) => c.keys.has(String(only.systemKey)))?.label) ?? null,
				problem: holders.length === 0 ? 'missing' : holders.length > 1 ? 'ambiguous' : null,
			};
		});
	}

	/**
	 * The role leaves the ledgers that had it and goes to the one named, with the line that says so, in one step: at no
	 * moment is there no ledger to post to, and a ledger somebody saved since it was read refuses all of it. Who plays the
	 * role is read in its turn: given to two ledgers at the same moment, the one pressed last has it. A ledger that plays it
	 * alone already stays as it is, with no second line.
	 */
	async point(key: string, write: RolePoint, principal: AuthenticatedPrincipal | undefined): Promise<RoleRow[]> {
		if (!(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('roles_super_admin_only'));
		if (!ROLE_REGISTRY.some((role) => role.key === key && role.target === 'ledger'))
			throw new BadRequestException(accountsRefusal('role_unknown'));
		const by = principal?.userId ?? null;
		const now = new Date().toISOString();
		const save = (ledger: Ledger, roles: string[], context: TransactionContext) =>
			this.books.changeLedger({ ...ledger, roles, updatedAt: now, updatedBy: by }, ledger.updatedAt, context);
		const line = (target: Ledger, before: readonly Ledger[]): AuditLog => ({
			id: `aud_${randomUUID()}`,
			actorUserId: by,
			targetUserId: null,
			audience: 'admin',
			action: 'accounts.role.point',
			entityType: 'ledger',
			entityId: target.id,
			severity: 'info',
			retentionTier: 'books',
			diffs: [{ field: key, before: before.map((l) => l.name).join(', ') || null, after: target.name }],
			metadata: { role: key },
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: now,
		});
		try {
			await this.transactions.withTransaction(async (context) => {
				await this.ledger.takeRoles([key], context);
				const { ledgers } = await this.ledger.chart();
				const target = ledgers.find((l) => l.id === write.ledgerId && l.active);
				if (!target) throw new BadRequestException(accountsRefusal('role_ledger_unknown'));
				const before = ledgers.filter((l) => l.id !== target.id && rolesOf(l).includes(key));
				if (!before.length && rolesOf(target).includes(key)) return;
				for (const ledger of before) await save(ledger, withoutRole(ledger, key), context);
				await save(target, withRole(target, key), context);
				await this.audit.append(line(target, before), context);
			});
		} catch (error) {
			if (error instanceof StaleRevisionError) throw new ConflictException(accountsRefusal('ledger_changed'));
			throw error;
		}
		return this.rows();
	}
}

@ApiTags(API_TAGS.accounts)
@Audience('admin')
@NotPlaceBound('which ledger plays which part in the books is one setting for the whole company')
@Controller('admin/accounts/roles')
export class RolesController {
	constructor(private readonly roles: RolesService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'accountsRoles', summary: "Roles in this company's books (AT4)" })
	rows() {
		return this.roles.rows();
	}

	@Put(':key')
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({ operationId: 'pointAccountsRole', summary: 'Point a role at another ledger (super admin)' })
	point(
		@Param('key') key: string,
		@Body(new ZodValidationPipe(RolePoint)) body: RolePoint,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.roles.point(key, body, principal);
	}
}
