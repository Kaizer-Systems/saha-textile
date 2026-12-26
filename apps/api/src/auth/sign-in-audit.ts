import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import type { SignInRefusal } from '@saha-textile/contracts';
import type { AuditLogRepository } from '@saha-textile/core-domain';

import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { AUDIT_LOG_REPOSITORY } from '../infra/tokens';
import { labelFromUserAgent } from './device-label';
import { TokenHasher } from './token-hasher';

/** What a sign-in record says happened. */
export type SignInEvent = 'success' | 'failed' | 'locked' | 'signout';

/**
 * Brief 26 N10 (approved 2026-11-27): every admin sign-in, failure, lock-out and sign-out in the audit trail: the
 * method, why a failure failed, the browser and system, a short device mark (a keyed hash of the browser's own
 * user agent) and a network mark (a keyed hash of the address, never the address). Passwords, PINs and what was
 * typed for an unknown login are never kept. Software-usage records carry no business figures.
 */
@Injectable()
export class SignInAuditService {
	private readonly hasher: TokenHasher;

	constructor(
		@Inject(APP_CONFIG) config: AppConfig,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
	) {
		this.hasher = new TokenHasher(config);
	}

	async record(
		event: SignInEvent,
		input: {
			userId: string | null;
			method: 'password' | 'pin' | null;
			reason?: SignInRefusal;
			userAgent: string | undefined;
			ip: string | undefined;
		},
		now = new Date(),
	): Promise<void> {
		if (!this.audit) return;
		const userAgentHash = input.userAgent ? this.hasher.hash(`ua:${input.userAgent}`) : null;
		const ipHash = input.ip ? this.hasher.hash(`ip:${input.ip}`) : null;
		await this.audit.append({
			id: `aud_${randomUUID()}`,
			actorUserId: input.userId,
			targetUserId: input.userId,
			audience: 'admin',
			action: `signin.${event}`,
			entityType: 'adminUser',
			entityId: input.userId,
			severity: event === 'success' || event === 'signout' ? 'info' : 'warn',
			retentionTier: 'financial_security',
			diffs: [],
			metadata: {
				method: input.method,
				...(input.reason ? { reason: input.reason } : {}),
				...(input.userId ? {} : { unknownAccount: true }),
				device: labelFromUserAgent(input.userAgent, userAgentHash),
				deviceMark: userAgentHash?.slice(0, 8) ?? null,
				networkMark: ipHash?.slice(0, 8) ?? null,
			},
			requestId: null,
			ipHash,
			userAgentHash,
			createdAt: now.toISOString(),
		});
	}
}
