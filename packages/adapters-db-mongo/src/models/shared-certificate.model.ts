import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { Sealed } from '../sealing';

/**
 * The environment's public certificate (F-CERT-ONCE, `_id` = `public`): the certificate as handed over (base64, public
 * by nature) and its key sealed with OPS_SEAL_KEY, never stored plain. Machinery, not shop data.
 */
export interface SharedCertificateDoc {
	_id: string;
	pem: string;
	sealedKey: Sealed;
	storedAt: Date;
}

const SharedCertificateSchema = new Schema<SharedCertificateDoc>(
	{
		_id: { type: String, required: true },
		pem: { type: String, required: true },
		sealedKey: {
			iv: { type: String, required: true },
			tag: { type: String, required: true },
			data: { type: String, required: true },
		},
		storedAt: { type: Date, required: true },
	},
	{ collection: COLLECTION_NAMES.SharedCertificate, versionKey: false, timestamps: false },
);

export const SharedCertificateModel: Model<SharedCertificateDoc> =
	(models.SharedCertificate as Model<SharedCertificateDoc>) ??
	model<SharedCertificateDoc>('SharedCertificate', SharedCertificateSchema);
