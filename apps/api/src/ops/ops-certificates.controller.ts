import { createHash, randomUUID } from 'node:crypto';

import {
	Body,
	Controller,
	Get,
	Header,
	HttpCode,
	HttpStatus,
	Inject,
	NotFoundException,
	Optional,
	Put,
	UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { MongoOpsCertificateStore } from '@saha-textile/adapters-db-mongo';
import { OpsCertificate, OpsCertificateStored } from '@saha-textile/contracts';
import type { AuditLogRepository, OpsCertificateStore, TransactionManagerPort } from '@saha-textile/core-domain';

import { OpsCaller, OpsTokenGuard } from './ops-token.guard';
import { Public } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import type { AppConfig } from '../config/app-config';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { AUDIT_LOG_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';

export const OPS_CERTIFICATE_STORE = Symbol('OpsCertificateStore');

/** The store, sealing the key with OPS_SEAL_KEY; none without that key, when the edges each renew their own. */
export function opsCertificateStoreFor(config: Pick<AppConfig, 'ops'>): MongoOpsCertificateStore | null {
	const key = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));
	const { sealKey, sealKeyPrevious } = config.ops;
	if (!sealKey) return null;
	return new MongoOpsCertificateStore(key(sealKey), sealKeyPrevious ? key(sealKeyPrevious) : undefined);
}

/** The one certificate kept: the environment's public one. */
const PUBLIC = 'public';

/**
 * One public certificate renewal per environment (F-CERT-ONCE): the edge that renewed the certificate under the
 * `certificate` lock hands it over here, and every other edge takes this copy while it has more than 30 days left.
 * The servers' own key (`OPS_TOKEN`) only, on the private network only (the edge answers 404 for it). The key is sealed at rest with OPS_SEAL_KEY and never
 * logged; without OPS_SEAL_KEY (or before a first hand-over) the address answers 404 and each edge renews its own.
 */
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(OpsTokenGuard)
@OpsCaller('servers')
@Controller('ops/certificates')
export class OpsCertificatesController {
	constructor(
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Optional() @Inject(OPS_CERTIFICATE_STORE) private readonly store: OpsCertificateStore | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	@Get('public')
	@Header('Cache-Control', 'no-store')
	@Returns(OpsCertificateStored)
	@ApiResponse({ status: 404, description: 'None handed over yet, or no OPS_SEAL_KEY on this server' })
	@ApiOperation({ operationId: 'opsCertificateRead', summary: "The environment's public certificate, for the edges" })
	async read(): Promise<OpsCertificateStored> {
		const stored = await this.store?.get(PUBLIC);
		if (!stored) throw new NotFoundException();
		return stored;
	}

	@Put('public')
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiResponse({ status: 404, description: 'No OPS_SEAL_KEY on this server: the edges each renew their own' })
	@ApiOperation({
		operationId: 'opsCertificateStore',
		summary: "Hand over the environment's renewed public certificate",
	})
	async hand(@Body(new ZodValidationPipe(OpsCertificate)) body: OpsCertificate): Promise<void> {
		const store = this.store;
		if (!store) throw new NotFoundException();
		await this.transactions.withTransaction(async (context) => {
			const { storedAt } = await store.put(PUBLIC, body);
			await this.audit.append(
				{
					id: `aud_${randomUUID()}`,
					actorUserId: null,
					targetUserId: null,
					audience: 'system',
					action: 'ops.certificate.store',
					entityType: 'ops_certificate',
					entityId: PUBLIC,
					severity: 'info',
					retentionTier: 'catalog_admin',
					diffs: [],
					// The certificate's fingerprint names it; the key never leaves the sealed row.
					metadata: { storedAt, sha256: createHash('sha256').update(body.pem).digest('hex') },
					requestId: null,
					ipHash: null,
					userAgentHash: null,
					createdAt: storedAt,
				},
				context,
			);
		});
	}
}
