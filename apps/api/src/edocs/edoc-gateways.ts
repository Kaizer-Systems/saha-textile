import { Inject, Injectable, Optional } from '@nestjs/common';
import { MongoSandboxStore } from '@saha-textile/adapters-db-mongo';
import {
	EwbDirectGateway,
	IrpDirectEInvoiceGateway,
	MastersIndiaEInvoiceGateway,
	MastersIndiaEWayBillGateway,
} from '@saha-textile/adapters-gst-edocs';
import type { AutomaticEDocPath, EDocKeysView } from '@saha-textile/contracts';
import type { EDocSecrets, EDocSessionShare, EInvoiceGateway, EWayBillGateway } from '@saha-textile/core-domain';

import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { SandboxEInvoiceOutbox, SandboxEWayBillOutbox } from '../sandbox/sandbox-outbox.adapters';

/** The sign-in every API copy shares (A-08); absent without EDOC_KEYS_KEY, when no automatic path can be set up. */
export const EDOC_SESSIONS = Symbol('EDocSessionShare');

export type AnyEDocGateway =
	{ kind: 'eInvoice'; gateway: EInvoiceGateway } | { kind: 'eWayBill'; gateway: EWayBillGateway };

/**
 * Builds the adapter for an automatic path from its stored keys (accounts brief addendum 2, AE2/AE3). The
 * provider decides the adapter; the path decides which document it serves. Returns null when a secret is missing.
 */
@Injectable()
export class EDocGatewayFactory {
	constructor(
		@Optional() @Inject(APP_CONFIG) private readonly config: AppConfig | null = null,
		@Optional() @Inject(EDOC_SESSIONS) private readonly sessions: EDocSessionShare | null = null,
	) {}

	build(path: AutomaticEDocPath, view: EDocKeysView, secrets: EDocSecrets): AnyEDocGateway | null {
		// The sandbox never reaches the IRP or the e-way bill portal: an automatic path goes to its outbox.
		if (this.config?.sandbox.enabled) {
			const store = new MongoSandboxStore();
			return path === 'irpDirect' || path === 'irpProvider'
				? { kind: 'eInvoice', gateway: new SandboxEInvoiceOutbox(store) }
				: { kind: 'eWayBill', gateway: new SandboxEWayBillOutbox(store) };
		}
		const { password, clientId, clientSecret, publicKeyPem } = secrets;
		if (!password || !clientId || !clientSecret) return null;
		const common = {
			baseUrl: view.baseUrl,
			clientId,
			clientSecret,
			userName: view.userName,
			password,
			...(this.sessions ? { sessions: this.sessions } : {}),
		};
		switch (path) {
			case 'irpDirect':
				if (!publicKeyPem || (view.provider !== 'irisIrp' && view.provider !== 'nicIrp')) return null;
				return { kind: 'eInvoice', gateway: new IrpDirectEInvoiceGateway({ ...common, publicKeyPem }) };
			case 'ewbDirect':
				if (!publicKeyPem || view.provider !== 'nicEwb') return null;
				return { kind: 'eWayBill', gateway: new EwbDirectGateway({ ...common, publicKeyPem }) };
			case 'irpProvider':
				return view.provider === 'mastersIndia'
					? { kind: 'eInvoice', gateway: new MastersIndiaEInvoiceGateway(common) }
					: null;
			case 'ewbProvider':
				return view.provider === 'mastersIndia'
					? { kind: 'eWayBill', gateway: new MastersIndiaEWayBillGateway(common) }
					: null;
		}
	}
}
