import { Module } from '@nestjs/common';
import {
	MongoEDocKeyStore,
	MongoEDocRepository,
	MongoEDocSessionStore,
	UnavailableEDocKeyStore,
} from '@saha-textile/adapters-db-mongo';
import { type JobLeasePort, LeasedEDocSessions } from '@saha-textile/core-domain';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { pause } from '../infra/cluster/cluster-config';
import { CLUSTER_HOLDER, JOB_LEASES } from '../infra/cluster/cluster-tokens';
import { EDOC_KEY_STORE, EDOC_REPOSITORY } from '../infra/tokens';
import { EDOC_SESSIONS, EDocGatewayFactory } from './edoc-gateways';
import { EDocsOrderBridge } from './edocs-order-bridge';
import { EDocsController } from './edocs.controller';
import { EDocsService } from './edocs.service';
import { EWayBillActionsController } from './ewb-actions.controller';
import { EWayBillActionsService } from './ewb-actions.service';

/**
 * Where the automatic paths' keys are kept (AE6): sealed under EDOC_KEYS_KEY (and the previous key while it rotates);
 * without that server key only the by-hand path can be used.
 */
export function edocKeyStoreFor(config: Pick<AppConfig, 'edocs'>): MongoEDocKeyStore | UnavailableEDocKeyStore {
	const key = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));
	const { keysKey, keysKeyPrevious } = config.edocs;
	if (!keysKey) return new UnavailableEDocKeyStore();
	return new MongoEDocKeyStore(key(keysKey), keysKeyPrevious ? key(keysKeyPrevious) : undefined);
}

/** One sign-in of an automatic path may hold its lease this long; a sign-in is one call of at most 30 seconds. */
const SIGN_IN_LEASE_MS = 60_000;
/** A copy waits this long for another copy's sign-in before Generate falls back to the by-hand popup. */
const SIGN_IN_WAIT_MS = 20_000;

/**
 * The sign-ins every API copy shares (A-08): kept sealed under EDOC_KEYS_KEY beside the keys, and made under a lease per
 * path and GSTIN, so one copy signs in and the others use its token. Without the server key there are no automatic
 * paths, so there is nothing to share.
 */
export function edocSessionsFor(
	config: Pick<AppConfig, 'edocs'>,
	leases: JobLeasePort,
	holder: string,
): LeasedEDocSessions | null {
	const key = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));
	const { keysKey, keysKeyPrevious } = config.edocs;
	if (!keysKey) return null;
	const store = new MongoEDocSessionStore(key(keysKey), keysKeyPrevious ? key(keysKeyPrevious) : undefined);
	return new LeasedEDocSessions(store, leases, holder, {
		leaseMs: SIGN_IN_LEASE_MS,
		waitMs: SIGN_IN_WAIT_MS,
		pollMs: 500,
		now: Date.now,
		sleep: pause,
	});
}

/** E-invoice and e-way bill: five paths, one set of buttons (accounts brief addendum 2). */
@Module({
	imports: [AccountsTemplatesModule, DateRulesModule, DocumentsModule],
	controllers: [EDocsController, EWayBillActionsController],
	providers: [
		EDocsService,
		EWayBillActionsService,
		EDocsOrderBridge,
		EDocGatewayFactory,
		{ provide: EDOC_REPOSITORY, useClass: MongoEDocRepository },
		{ provide: EDOC_KEY_STORE, inject: [APP_CONFIG], useFactory: edocKeyStoreFor },
		{ provide: EDOC_SESSIONS, inject: [APP_CONFIG, JOB_LEASES, CLUSTER_HOLDER], useFactory: edocSessionsFor },
	],
	exports: [EDocsService, EDocsOrderBridge, EDOC_REPOSITORY],
})
export class EDocsModule {}
