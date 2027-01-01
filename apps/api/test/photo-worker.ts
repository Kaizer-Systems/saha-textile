import type { MongoMediaAssetRepository } from '@saha-textile/adapters-db-mongo';
import {
	type MediaJob,
	type ProcessMediaAssetDeps,
	SEEDED_MEDIA_PROFILES,
	SEEDED_MEDIA_ROLES,
} from '@saha-textile/core-domain';

/**
 * What one run of the image worker has: the real photo records, with stand-ins for Spaces, the image library and the
 * queue. `meanwhile` happens while it is making the sizes.
 */
export const photoWorker = (
	assets: MongoMediaAssetRepository,
	queue: { enqueue: (job: MediaJob) => Promise<void> },
	meanwhile: () => Promise<unknown> = async () => undefined,
) =>
	({
		assets,
		roles: { list: async () => [...SEEDED_MEDIA_ROLES] },
		profiles: { list: async () => [...SEEDED_MEDIA_PROFILES] },
		storage: {
			listKeys: async function* (key: string) {
				yield { key, bytes: 5 };
			},
			download: async () => new Uint8Array(5),
			upload: async () => undefined,
			getUrl: (key: string) => `https://cdn.example.test/${key}`,
		},
		codec: {
			probe: async () => ({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false }),
			placeholder: async () => {
				await meanwhile();
				return { thumbHash: 'AAAA', dominantColor: '#aa3322' };
			},
			render: async (_bytes: Uint8Array, spec: { width: number; height: number | null }) => ({
				bytes: new Uint8Array(10),
				width: spec.width,
				height: spec.height ?? spec.width,
				sha256: `${spec.width}`.padEnd(8, 'a'),
			}),
		},
		queue,
		now: () => new Date('2026-11-16T10:00:00.000Z'),
	}) as unknown as ProcessMediaAssetDeps;
