import type { MediaRoleDefinition } from '@saha-textile/contracts';
import type { MediaRoleRepository } from '@saha-textile/core-domain';

import { MediaRoleModel, type MediaRoleDoc } from '../models/index';
import { sessionFrom } from '../transaction-manager';

const toRole = (doc: MediaRoleDoc): MediaRoleDefinition =>
	({
		key: doc._id,
		label: doc.label,
		seeded: doc.seeded,
		purposes: doc.purposes,
		widths: doc.widths,
		aspect: doc.aspect ?? null,
		fit: doc.fit,
		format: doc.format,
		quality: doc.quality,
		primaryOnly: doc.primaryOnly,
		respectSlotMaxWidth: doc.respectSlotMaxWidth,
		brandStrip: doc.brandStrip === true,
		inset: typeof doc.inset === 'number' ? doc.inset : 0,
		version: doc.version,
		updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : undefined,
	}) as MediaRoleDefinition;

const toDoc = (role: MediaRoleDefinition) => {
	const { key: _key, updatedAt: _updatedAt, ...rest } = role;
	return rest;
};

export class MongoMediaRoleRepository implements MediaRoleRepository {
	async list(): Promise<MediaRoleDefinition[]> {
		const docs = await MediaRoleModel.find()
			.sort({ _id: 1 })
			.session(sessionFrom() ?? null)
			.lean<MediaRoleDoc[]>()
			.exec();
		return docs.map(toRole);
	}

	async findByKey(key: string): Promise<MediaRoleDefinition | null> {
		const doc = await MediaRoleModel.findById(key)
			.session(sessionFrom() ?? null)
			.lean<MediaRoleDoc>()
			.exec();
		return doc ? toRole(doc) : null;
	}

	async save(role: MediaRoleDefinition): Promise<MediaRoleDefinition> {
		const saved = await MediaRoleModel.findOneAndUpdate(
			{ _id: role.key },
			{ $set: toDoc(role) },
			{ upsert: true, returnDocument: 'after', session: sessionFrom() },
		)
			.lean<MediaRoleDoc>()
			.exec();
		return toRole(saved as MediaRoleDoc);
	}

	/** `$setOnInsert` only: an operator's edited widths survive every boot. */
	async insertMissing(roles: readonly MediaRoleDefinition[]): Promise<number> {
		if (roles.length === 0) return 0;
		const result = await MediaRoleModel.bulkWrite(
			roles.map((role) => ({
				updateOne: { filter: { _id: role.key }, update: { $setOnInsert: toDoc(role) }, upsert: true },
			})),
		);
		return result.upsertedCount;
	}
}
