import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Controller,
	Delete,
	HttpCode,
	Inject,
	Injectable,
	NotFoundException,
	Param,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Id } from '@saha-textile/contracts';
import type { AuditLogRepository, BankStatementRepository, TransactionManagerPort } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AUDIT_LOG_REPOSITORY, BANK_STATEMENT_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { AtPlace } from '../locations/place.decorator';

/**
 * Taking out a statement line imported by mistake (FY 2025-26 audit V-15): a line from the wrong account's file, or a
 * day imported twice under another description, would otherwise stay unmatched for ever and hold the year close up.
 * The books never held the line, so nothing is posted; a line accepted against entries is unmatched first. What was
 * taken out is kept in the edit log.
 */
@Injectable()
export class StatementLineRemovalService {
	constructor(
		@Inject(BANK_STATEMENT_REPOSITORY)
		private readonly statements: Pick<BankStatementRepository, 'line' | 'removeLine'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
	) {}

	async remove(
		bankAccountId: string,
		lineId: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<void> {
		const line = await this.statements.line(lineId);
		if (!line || line.bankAccountId !== bankAccountId)
			throw new NotFoundException(accountsRefusal('bank_line_not_found'));
		if (line.status === 'accepted') throw new BadRequestException(accountsRefusal('bank_line_accepted'));
		// What the bank said is kept nowhere but in the line of the edit log: the two are one step.
		await this.transactions.withTransaction(async (context) => {
			// Matched by somebody since it was read, or taken out by a second press: nothing is taken out and nothing logged.
			if (!(await this.statements.removeLine(lineId, context))) {
				if (await this.statements.line(lineId, context))
					throw new BadRequestException(accountsRefusal('bank_line_accepted'));
				throw new NotFoundException(accountsRefusal('bank_line_not_found'));
			}
			await this.audit.append(
				{
					id: `aud_${randomUUID()}`,
					actorUserId: principal?.userId ?? null,
					targetUserId: null,
					audience: 'admin',
					action: 'accounts.bank_line.remove',
					entityType: 'bankLine',
					entityId: lineId,
					severity: 'info',
					// The books' edit log is kept 8 years (owner, 2026-11-23).
					retentionTier: 'books',
					diffs: [],
					metadata: {
						bankAccountId,
						importId: line.importId,
						date: line.date,
						description: line.description,
						reference: line.reference,
						outPaise: line.outPaise,
						inPaise: line.inPaise,
					},
					requestId: null,
					ipHash: null,
					createdAt: now.toISOString(),
				} as never,
				context,
			);
		});
	}
}

/** Accounts › Banks › a statement line taken out (V-15). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/banks')
export class StatementLineRemovalController {
	constructor(private readonly removal: StatementLineRemovalService) {}

	@AtPlace('bankAccount', 'act')
	@Delete(':id/lines/:lineId')
	@HttpCode(204)
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'bankLineRemove', summary: 'Take out a statement line imported by mistake (V-15)' })
	async remove(
		@Param('id', new ZodValidationPipe(Id)) id: string,
		@Param('lineId', new ZodValidationPipe(Id)) lineId: string,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<void> {
		await this.removal.remove(id, lineId, principal);
	}
}
