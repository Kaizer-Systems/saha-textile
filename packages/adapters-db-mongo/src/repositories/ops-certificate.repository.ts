import type { OpsCertificatePair, OpsCertificateStore, StoredOpsCertificate } from '@saha-textile/core-domain';

import { SharedCertificateModel, type SharedCertificateDoc } from '../models/shared-certificate.model';
import { open, seal, sealingKeys } from '../sealing';
import { sessionFrom } from '../transaction-manager';

/**
 * The environment's public certificate (F-CERT-ONCE): the key sealed with OPS_SEAL_KEY (AES-256-GCM, the same sealing
 * as the e-document keys). A key sealed with OPS_SEAL_KEY_PREVIOUS during a planned change is sealed again under the
 * new one when read; a key neither opens reads as no certificate, so the edges renew their own.
 */
export class MongoOpsCertificateStore implements OpsCertificateStore {
	private readonly key: Buffer;
	private readonly previousKey: Buffer | null;

	constructor(key: Uint8Array, previousKey?: Uint8Array) {
		const keys = sealingKeys('OPS_SEAL_KEY', key, previousKey);
		this.key = keys.key;
		this.previousKey = keys.previous;
	}

	async get(name: string): Promise<StoredOpsCertificate | null> {
		const doc = await SharedCertificateModel.findById(name).lean<SharedCertificateDoc>().exec();
		if (!doc) return null;
		const current = open(this.key, doc.sealedKey);
		const key = current ?? (this.previousKey ? open(this.previousKey, doc.sealedKey) : null);
		if (key === null) return null;
		if (current === null) await this.write(name, { pem: doc.pem, key }, doc.storedAt);
		return { pem: doc.pem, key, storedAt: doc.storedAt.toISOString() };
	}

	async put(name: string, certificate: OpsCertificatePair): Promise<StoredOpsCertificate> {
		const storedAt = new Date();
		await this.write(name, certificate, storedAt);
		return { ...certificate, storedAt: storedAt.toISOString() };
	}

	private async write(name: string, certificate: OpsCertificatePair, storedAt: Date): Promise<void> {
		await SharedCertificateModel.updateOne(
			{ _id: name },
			{ $set: { pem: certificate.pem, sealedKey: seal(this.key, certificate.key), storedAt } },
			{ upsert: true, session: sessionFrom() },
		).exec();
	}
}
