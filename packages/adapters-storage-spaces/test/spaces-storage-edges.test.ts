import type { S3Client } from '@aws-sdk/client-s3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SpacesStorageAdapter, SpacesStorageError, type SpacesStorageConfig } from '../src/index.js';

/**
 * Boundaries of the presign expiry and of batched deletes. The S3 client and the presigner are
 * replaced, so no bucket or credential is needed.
 */
const { signer } = vi.hoisted(() => ({ signer: vi.fn() }));

vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: signer }));

const config: SpacesStorageConfig = {
	key: 'TEST_ACCESS_KEY_ID',
	secret: 'test-secret-key-value-not-real',
	bucket: 'saha-textile-media',
	region: 'sgp1',
	endpoint: 'https://sgp1.digitaloceanspaces.com',
};

const SEVEN_DAYS = 604_800;

function adapterWith(send: (command: unknown, options?: { abortSignal?: AbortSignal }) => Promise<unknown>) {
	const sendSpy = vi.fn(send);
	return { adapter: new SpacesStorageAdapter(config, { send: sendSpy } as unknown as S3Client), sendSpy };
}

describe('presign expiry boundaries', () => {
	beforeEach(() => {
		signer.mockReset();
		signer.mockResolvedValue('https://signed.example.test/object');
	});

	it('accepts exactly seven days for a signed download and refuses one second more', async () => {
		const { adapter } = adapterWith(async () => ({}));

		await expect(
			adapter.createSignedDownloadUrl({ key: 'media/a/b.pdf', expiresInSeconds: SEVEN_DAYS }),
		).resolves.toBe('https://signed.example.test/object');
		await expect(
			adapter.createSignedDownloadUrl({ key: 'media/a/b.pdf', expiresInSeconds: SEVEN_DAYS + 1 }),
		).rejects.toThrow(/at most 604800 seconds/);
	});

	it('accepts exactly seven days for a signed upload and refuses one second more', async () => {
		const { adapter } = adapterWith(async () => ({}));

		await expect(
			adapter.createSignedUploadUrl({
				key: 'media/a/b.jpg',
				contentType: 'image/jpeg',
				expiresInSeconds: SEVEN_DAYS,
			}),
		).resolves.toMatchObject({ url: 'https://signed.example.test/object' });
		await expect(
			adapter.createSignedUploadUrl({
				key: 'media/a/b.jpg',
				contentType: 'image/jpeg',
				expiresInSeconds: SEVEN_DAYS + 1,
			}),
		).rejects.toBeInstanceOf(SpacesStorageError);
	});

	it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses an expiry of %s seconds', async (seconds) => {
		const { adapter } = adapterWith(async () => ({}));

		await expect(
			adapter.createSignedDownloadUrl({ key: 'media/a/b.pdf', expiresInSeconds: seconds }),
		).rejects.toThrow(/positive whole number/);
		expect(signer).not.toHaveBeenCalled();
	});

	it('accepts a one-second expiry', async () => {
		const { adapter } = adapterWith(async () => ({}));

		await adapter.createSignedDownloadUrl({ key: 'media/a/b.pdf', expiresInSeconds: 1 });

		expect(signer).toHaveBeenCalledWith(expect.anything(), expect.anything(), { expiresIn: 1 });
	});

	it('validates the key before the expiry, so a bad key never reaches the signer', async () => {
		const { adapter } = adapterWith(async () => ({}));

		await expect(adapter.createSignedDownloadUrl({ key: '../b.pdf', expiresInSeconds: 60 })).rejects.toThrow(
			/relative path/,
		);
		expect(signer).not.toHaveBeenCalled();
	});

	it('presigns an upload as private when no visibility is given', async () => {
		const { adapter } = adapterWith(async () => ({}));

		const upload = await adapter.createSignedUploadUrl({ key: 'media/a/b.jpg', contentType: 'image/jpeg' });

		expect(upload.headers).toEqual({ 'Content-Type': 'image/jpeg', 'x-amz-acl': 'private' });
	});
});

describe('deleteMany boundaries', () => {
	const keys = (count: number) => Array.from({ length: count }, (_, index) => `media/a/${index}.webp`);

	it('sends nothing for an empty list', async () => {
		const { adapter, sendSpy } = adapterWith(async () => ({}));

		await expect(adapter.deleteMany([])).resolves.toBeUndefined();
		expect(sendSpy).not.toHaveBeenCalled();
	});

	it('sends one request for exactly 1000 keys and two for 1001', async () => {
		const first = adapterWith(async () => ({}));
		await first.adapter.deleteMany(keys(1000));
		expect(first.sendSpy).toHaveBeenCalledTimes(1);

		const second = adapterWith(async () => ({}));
		await second.adapter.deleteMany(keys(1001));
		expect(second.sendSpy).toHaveBeenCalledTimes(2);
	});

	it('checks every key before deleting any, so one bad key deletes nothing', async () => {
		const { adapter, sendSpy } = adapterWith(async () => ({}));

		await expect(adapter.deleteMany([...keys(1500), '/root.webp'])).rejects.toThrow(/leading/);
		expect(sendSpy).not.toHaveBeenCalled();
	});

	it('names the size of the batch that failed, after earlier batches went through', async () => {
		let call = 0;
		const { adapter, sendSpy } = adapterWith(async () => {
			call += 1;
			if (call === 2) return { Errors: [{ Key: 'media/a/1200.webp', Code: 'AccessDenied' }] };
			return {};
		});

		await expect(adapter.deleteMany(keys(1200))).rejects.toThrow('Failed to delete 200 objects');
		expect(sendSpy).toHaveBeenCalledTimes(2);
	});

	it('fails a batch when one error is real even if others are NoSuchKey', async () => {
		const { adapter } = adapterWith(async () => ({
			Errors: [
				{ Key: 'media/a/0.webp', Code: 'NoSuchKey' },
				{ Key: 'media/a/1.webp', Code: 'InternalError' },
			],
		}));

		await expect(adapter.deleteMany(keys(2))).rejects.toBeInstanceOf(SpacesStorageError);
	});

	it('gives up a deletion storage has not answered in the time it was given, and waits on without one', async () => {
		const limits: unknown[] = [];
		const silent = (_command: unknown, options?: { abortSignal?: AbortSignal }) => {
			const limit = options?.abortSignal;
			limits.push(limit);
			return limit
				? new Promise((_done, fail) => limit.addEventListener('abort', () => fail(limit.reason as Error)))
				: Promise.resolve({});
		};
		const { adapter } = adapterWith(silent);

		await expect(adapter.deleteMany(keys(1), { withinMs: 20 })).rejects.toThrow('Failed to delete 1 objects');
		await expect(adapter.deleteMany(keys(1))).resolves.toBeUndefined();
		expect(limits).toEqual([expect.any(AbortSignal), undefined]);
	});
});
