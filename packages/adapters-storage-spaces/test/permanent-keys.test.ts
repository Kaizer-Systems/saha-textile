import type { S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';

import {
	assertWritableStorageKey,
	PERMANENT_PREFIXES,
	SpacesStorageAdapter,
	type SpacesStorageConfig,
} from '../src/index.js';

/**
 * The `email/` folder holds the logos registered email templates point at (owner, 22 Dec 2026): the app may read
 * them, never write, delete or re-permission them. Every writing call refuses such a key before reaching the bucket.
 */
const { signer } = vi.hoisted(() => ({ signer: vi.fn(async () => 'https://signed.example.test/object') }));

vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: signer }));

const config: SpacesStorageConfig = {
	key: 'TEST_ACCESS_KEY_ID',
	secret: 'test-secret-key-value-not-real',
	bucket: 'saha-textile-media',
	region: 'sgp1',
	endpoint: 'https://sgp1.digitaloceanspaces.com',
};

const LOGO = 'email/saha-textile-logo-960.png';

function adapterWith() {
	const send = vi.fn(async () => ({ UploadId: 'u1', Parts: [] }));
	return { adapter: new SpacesStorageAdapter(config, { send } as unknown as S3Client), send };
}

async function* oneChunk(): AsyncIterable<Uint8Array> {
	yield new Uint8Array([1]);
}

describe('permanent folders', () => {
	it('names email/ as permanent', () => {
		expect(PERMANENT_PREFIXES).toEqual(['email/']);
	});

	it('refuses a key in a permanent folder and accepts any other valid key', () => {
		expect(() => assertWritableStorageKey(LOGO)).toThrow(/permanent folder/);
		expect(() => assertWritableStorageKey('media/med_1/a.webp')).not.toThrow();
		expect(() => assertWritableStorageKey('emails/a.png')).not.toThrow();
	});

	it('still applies the ordinary key checks', () => {
		expect(() => assertWritableStorageKey('/email/a.png')).toThrow(/relative to the bucket root/);
	});

	it.each([
		[
			'upload',
			(a: SpacesStorageAdapter) => a.upload({ key: LOGO, body: new Uint8Array([1]), contentType: 'image/png' }),
		],
		['delete', (a: SpacesStorageAdapter) => a.delete(LOGO)],
		['stopUploads', (a: SpacesStorageAdapter) => a.stopUploads(LOGO)],
		['deleteMany', (a: SpacesStorageAdapter) => a.deleteMany(['media/med_1/a.webp', LOGO])],
		['setVisibility', (a: SpacesStorageAdapter) => a.setVisibility(LOGO, 'private')],
		[
			'createSignedUploadUrl',
			(a: SpacesStorageAdapter) => a.createSignedUploadUrl({ key: LOGO, contentType: 'image/png' }),
		],
		[
			'startMultipartUpload',
			(a: SpacesStorageAdapter) => a.startMultipartUpload({ key: LOGO, contentType: 'image/png' }),
		],
		[
			'createSignedPartUrl',
			(a: SpacesStorageAdapter) =>
				a.createSignedPartUrl({ key: LOGO, uploadId: 'u1', partNumber: 1, expiresInSeconds: 900 }),
		],
		[
			'uploadStream',
			(a: SpacesStorageAdapter) => a.uploadStream({ key: LOGO, contentType: 'image/png', body: oneChunk() }),
		],
		[
			'completeMultipartUpload',
			(a: SpacesStorageAdapter) => a.completeMultipartUpload({ key: LOGO, uploadId: 'u1' }),
		],
		['abortMultipartUpload', (a: SpacesStorageAdapter) => a.abortMultipartUpload({ key: LOGO, uploadId: 'u1' })],
	])('%s refuses a permanent file without touching the bucket', async (_name, call) => {
		const { adapter, send } = adapterWith();
		await expect(call(adapter)).rejects.toThrow(/permanent folder/);
		expect(send).not.toHaveBeenCalled();
		expect(signer).not.toHaveBeenCalled();
	});

	it('still reads a permanent file', () => {
		const { adapter } = adapterWith();
		expect(adapter.getUrl(LOGO)).toMatch(/\/email\/saha-textile-logo-960\.png$/);
	});
});
