import type { S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';

import { SpacesStorageAdapter, SpacesStorageError, type SpacesStorageConfig } from '../src/index.js';

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
	const items: T[] = [];
	for await (const item of source) items.push(item);
	return items;
}

const baseConfig: SpacesStorageConfig = {
	key: 'TEST_ACCESS_KEY_ID',
	secret: 'test-secret-key-value-not-real',
	bucket: 'saha-textile-media',
	region: 'sgp1',
	endpoint: 'https://sgp1.digitaloceanspaces.com',
	cdnUrl: 'https://saha-textile-media.sgp1.cdn.digitaloceanspaces.com',
};

/** A stand-in for `S3Client` that records commands instead of performing network calls. */
function fakeClient(send: (command: unknown) => Promise<unknown>): S3Client {
	return { send: vi.fn(send) } as unknown as S3Client;
}

describe('getUrl', () => {
	it('composes against the CDN host when one is configured', () => {
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async () => ({})),
		);
		expect(adapter.getUrl('products/abc/card.webp')).toBe(
			'https://saha-textile-media.sgp1.cdn.digitaloceanspaces.com/products/abc/card.webp',
		);
	});

	it('falls back to the bucket origin when no CDN is configured', () => {
		const adapter = new SpacesStorageAdapter(
			{ ...baseConfig, cdnUrl: undefined },
			fakeClient(async () => ({})),
		);
		expect(adapter.getUrl('products/abc/card.webp')).toBe(
			'https://saha-textile-media.sgp1.digitaloceanspaces.com/products/abc/card.webp',
		);
	});

	it('does not double the separator when the CDN URL carries a trailing slash', () => {
		const adapter = new SpacesStorageAdapter(
			{ ...baseConfig, cdnUrl: 'https://cdn.example.com/' },
			fakeClient(async () => ({})),
		);
		expect(adapter.getUrl('a/b.webp')).toBe('https://cdn.example.com/a/b.webp');
	});

	it('percent-encodes each segment but preserves the path separators', () => {
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async () => ({})),
		);
		const url = adapter.getUrl('products/red & blue/saree #1.webp');
		expect(url).toContain('/products/red%20%26%20blue/saree%20%231.webp');
		expect(url).not.toContain('%2F');
	});
});

describe('storage key validation', () => {
	const adapter = new SpacesStorageAdapter(
		baseConfig,
		fakeClient(async () => ({})),
	);

	it.each([
		['empty', ''],
		['leading slash', '/products/a.webp'],
		['trailing slash', 'products/'],
		['empty segment', 'products//a.webp'],
		['parent traversal', 'products/../../secrets.env'],
		['single dot segment', 'products/./a.webp'],
	])('rejects a key with %s', (_label, key) => {
		expect(() => adapter.getUrl(key)).toThrow();
	});

	it('rejects a key containing a control character', () => {
		expect(() => adapter.getUrl(`products/${String.fromCodePoint(0x07)}a.webp`)).toThrow(/control characters/);
	});

	it('accepts an ordinary nested key', () => {
		expect(() => adapter.getUrl('media/2026/08/asset-1/original.jpg')).not.toThrow();
	});
});

describe('createSignedUploadUrl', () => {
	it('signs a PUT and states the headers the browser must replay', async () => {
		const adapter = new SpacesStorageAdapter(baseConfig);
		const signed = await adapter.createSignedUploadUrl({
			key: 'media/asset-1/original.jpg',
			contentType: 'image/jpeg',
		});

		expect(signed.url).toContain('saha-textile-media');
		expect(signed.url).toContain('media/asset-1/original.jpg');
		expect(signed.url).toContain('X-Amz-Signature=');
		expect(signed.url).toContain('X-Amz-Expires=900');
		expect(signed.headers).toEqual({
			'Content-Type': 'image/jpeg',
			'x-amz-acl': 'private',
		});
		// A presigned PUT carries its signature in the URL, never in POST-policy form fields.
		expect(signed.fields).toBeUndefined();
	});

	it('signs against the ORIGIN host, not the CDN', async () => {
		const adapter = new SpacesStorageAdapter(baseConfig);
		const signed = await adapter.createSignedUploadUrl({
			key: 'media/asset-1/original.jpg',
			contentType: 'image/jpeg',
		});
		// Uploads must reach the bucket; the CDN is a read-through cache and cannot accept a PUT.
		expect(signed.url).toContain('sgp1.digitaloceanspaces.com');
		expect(signed.url).not.toContain('cdn.digitaloceanspaces.com');
	});

	it('honours an explicit expiry', async () => {
		const adapter = new SpacesStorageAdapter(baseConfig);
		const signed = await adapter.createSignedUploadUrl({
			key: 'media/asset-1/original.jpg',
			contentType: 'image/jpeg',
			expiresInSeconds: 60,
		});
		expect(signed.url).toContain('X-Amz-Expires=60');
	});

	it.each([
		['zero', 0],
		['negative', -1],
		['fractional', 1.5],
		['beyond seven days', 604_801],
	])('rejects a %s expiry', async (_label, expiresInSeconds) => {
		const adapter = new SpacesStorageAdapter(baseConfig);
		await expect(
			adapter.createSignedUploadUrl({
				key: 'media/asset-1/original.jpg',
				contentType: 'image/jpeg',
				expiresInSeconds,
			}),
		).rejects.toBeInstanceOf(SpacesStorageError);
	});
});

describe('upload and delete', () => {
	it('returns the public URL of the object it wrote', async () => {
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async () => ({})),
		);
		const stored = await adapter.upload({
			key: 'media/asset-1/card.webp',
			body: new Uint8Array([1, 2, 3]),
			contentType: 'image/webp',
		});
		expect(stored).toEqual({
			key: 'media/asset-1/card.webp',
			url: 'https://saha-textile-media.sgp1.cdn.digitaloceanspaces.com/media/asset-1/card.webp',
		});
	});

	it('wraps a transport failure rather than leaking the SDK error', async () => {
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async () => {
				throw new Error('socket hang up');
			}),
		);
		await expect(adapter.delete('media/asset-1/card.webp')).rejects.toBeInstanceOf(SpacesStorageError);
	});

	it('validates the key before issuing a delete', async () => {
		const send = vi.fn(async () => ({}));
		const adapter = new SpacesStorageAdapter(baseConfig, fakeClient(send));
		await expect(adapter.delete('../other-bucket-object')).rejects.toThrow();
		expect(send).not.toHaveBeenCalled();
	});
});

describe('visibility and server-side operations', () => {
	it('writes derivatives public with the cache header it is given', async () => {
		const sent: unknown[] = [];
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async (command) => {
				sent.push(command);
				return {};
			}),
		);
		await adapter.upload({
			key: 'media/a/x-card-400w-12345678.webp',
			body: new Uint8Array([1]),
			contentType: 'image/webp',
			cacheControl: 'public, max-age=31536000, immutable',
		});
		await adapter.upload({
			key: 'media/a/y.webp',
			body: new Uint8Array([1]),
			contentType: 'image/webp',
			visibility: 'private',
		});
		const inputs = sent.map((command) => (command as { input: Record<string, unknown> }).input);
		expect(inputs[0]).toMatchObject({ ACL: 'public-read', CacheControl: 'public, max-age=31536000, immutable' });
		expect(inputs[1]).toMatchObject({ ACL: 'private' });
		expect(inputs[1]).not.toHaveProperty('CacheControl');
	});

	it('presigns a public upload only when asked', async () => {
		const adapter = new SpacesStorageAdapter(baseConfig);
		const signed = await adapter.createSignedUploadUrl({
			key: 'media/a/b.jpg',
			contentType: 'image/jpeg',
			visibility: 'public',
		});
		expect(signed.headers?.['x-amz-acl']).toBe('public-read');
	});

	it('flips an ACL for moderation', async () => {
		const sent: unknown[] = [];
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async (command) => {
				sent.push(command);
				return {};
			}),
		);
		await adapter.setVisibility('media/a/b.webp', 'public');
		expect((sent[0] as { input: Record<string, unknown> }).input).toMatchObject({
			Key: 'media/a/b.webp',
			ACL: 'public-read',
		});
	});

	it('batches deletes and tolerates keys that are already gone', async () => {
		const batches: number[] = [];
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async (command) => {
				const input = (command as { input: { Delete: { Objects: unknown[] } } }).input;
				batches.push(input.Delete.Objects.length);
				return { Errors: [{ Key: 'gone', Code: 'NoSuchKey' }] };
			}),
		);
		await adapter.deleteMany(Array.from({ length: 1500 }, (_, index) => `media/a/${index}.webp`));
		expect(batches).toEqual([1000, 500]);
	});

	it('signs private reads against the origin', async () => {
		const adapter = new SpacesStorageAdapter(baseConfig);
		const url = await adapter.createSignedDownloadUrl({ key: 'media/a/review.webp', expiresInSeconds: 600 });
		expect(url).toContain('sgp1.digitaloceanspaces.com');
		expect(url).toContain('X-Amz-Expires=600');
		expect(url).not.toContain('response-content-disposition');
	});

	it('names a shared file in the download, in any script, with nothing that breaks the header', async () => {
		const adapter = new SpacesStorageAdapter(baseConfig);
		const url = await adapter.createSignedDownloadUrl({
			key: 'media/a/original.pdf',
			expiresInSeconds: 300,
			fileName: 'শাড়ির "তালিকা"\r\n (2026).pdf',
		});
		const disposition = new URL(url).searchParams.get('response-content-disposition');
		expect(disposition).toBe(
			`inline; filename="______ ______ (2026).pdf"; filename*=UTF-8''${encodeURIComponent('শাড়ির তালিকা (2026).pdf').replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
		);
	});

	it('signs each part of a big upload, and refuses part numbers S3 does not take (S11)', async () => {
		const adapter = new SpacesStorageAdapter(baseConfig);
		const url = await adapter.createSignedPartUrl({
			key: 'media/a/original.mp4',
			uploadId: 'up_1',
			partNumber: 3,
			expiresInSeconds: 3600,
		});
		const signed = new URL(url);
		expect(signed.searchParams.get('partNumber')).toBe('3');
		expect(signed.searchParams.get('uploadId')).toBe('up_1');
		expect(signed.searchParams.get('X-Amz-Expires')).toBe('3600');
		await expect(
			adapter.createSignedPartUrl({
				key: 'media/a/original.mp4',
				uploadId: 'up_1',
				partNumber: 0,
				expiresInSeconds: 60,
			}),
		).rejects.toThrow(/outside/);
		await expect(
			adapter.createSignedPartUrl({
				key: 'media/a/original.mp4',
				uploadId: 'up_1',
				partNumber: 10_001,
				expiresInSeconds: 60,
			}),
		).rejects.toThrow(/outside/);
	});

	it('saves the file instead of showing it when asked to (the Media page’s Download)', async () => {
		const adapter = new SpacesStorageAdapter(baseConfig);
		const url = await adapter.createSignedDownloadUrl({
			key: 'media/a/original.pdf',
			expiresInSeconds: 300,
			fileName: 'size-chart.pdf',
			disposition: 'attachment',
		});
		expect(new URL(url).searchParams.get('response-content-disposition')).toBe(
			`attachment; filename="size-chart.pdf"; filename*=UTF-8''size-chart.pdf`,
		);
	});

	it('uses the configured expiry and quotes special characters in the extended filename', async () => {
		const adapter = new SpacesStorageAdapter({ ...baseConfig, defaultUploadExpirySeconds: 120 });
		const key = 'media/a/original.pdf';
		const upload = await adapter.createSignedUploadUrl({ key, contentType: 'application/pdf' });
		expect(new URL(upload.url).searchParams.get('X-Amz-Expires')).toBe('120');
		const download = await adapter.createSignedDownloadUrl({
			key,
			expiresInSeconds: 120,
			fileName: "my*file!'s.pdf",
		});
		expect(new URL(download).searchParams.get('response-content-disposition')).toBe(
			`inline; filename="my*file!'s.pdf"; filename*=UTF-8''my%2Afile!%27s.pdf`,
		);
		const empty = await adapter.createSignedDownloadUrl({ key, expiresInSeconds: 120, fileName: '\r\n"\\' });
		expect(new URL(empty).searchParams.get('response-content-disposition')).toBe(
			`inline; filename="file"; filename*=UTF-8''file`,
		);
	});
});

describe('listKeys (the nightly Spaces check, media step 5)', () => {
	it('lists every file under a prefix, page by page, with when it was stored', async () => {
		const asked: unknown[] = [];
		const storedAt = new Date('2027-01-01T04:00:00.000Z');
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async (command) => {
				const input = (command as { input: { Prefix: string; ContinuationToken?: string } }).input;
				asked.push(input);
				return input.ContinuationToken
					? {
							Contents: [{ Key: 'media/med_2/b.webp', Size: 20, LastModified: storedAt }],
							IsTruncated: false,
						}
					: {
							Contents: [{ Key: 'media/med_1/a.webp', Size: 10 }, { Size: 5 }],
							IsTruncated: true,
							NextContinuationToken: 'next',
						};
			}),
		);
		const keys: { key: string; bytes: number }[] = [];
		for await (const item of adapter.listKeys('media/')) keys.push(item);
		expect(keys).toEqual([
			{ key: 'media/med_1/a.webp', bytes: 10 },
			{ key: 'media/med_2/b.webp', bytes: 20, storedAt },
		]);
		expect(asked).toEqual([
			{ Bucket: baseConfig.bucket, Prefix: 'media/' },
			{ Bucket: baseConfig.bucket, Prefix: 'media/', ContinuationToken: 'next' },
		]);
	});

	it('tolerates an empty page and missing object sizes', async () => {
		const send = vi
			.fn()
			.mockResolvedValueOnce({ IsTruncated: true, NextContinuationToken: 'next' })
			.mockResolvedValueOnce({ Contents: [{ Key: 'media/pending' }] });
		const adapter = new SpacesStorageAdapter(baseConfig, fakeClient(send));
		await expect(collect(adapter.listKeys('media/'))).resolves.toEqual([{ key: 'media/pending', bytes: 0 }]);
	});
});

describe('readStream and uploadStream (the .zip job, media step 5)', () => {
	it('reads an object chunk by chunk', async () => {
		async function* body() {
			yield new Uint8Array([1, 2]);
			yield 'a';
		}
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async () => ({ Body: body() })),
		);
		const chunks: number[][] = [];
		for await (const chunk of adapter.readStream('media/med_1/original.jpg')) chunks.push([...chunk]);
		expect(chunks).toEqual([[1, 2], [97]]);
	});

	it('stores bytes in parts as they come, private, and completes with every part in order', async () => {
		const sent: { name: string; input: Record<string, unknown> }[] = [];
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async (command) => {
				const name = (command as object).constructor.name;
				const input = (command as { input: Record<string, unknown> }).input;
				sent.push({ name, input });
				if (name === 'CreateMultipartUploadCommand') return { UploadId: 'up_1' };
				if (name === 'UploadPartCommand') return { ETag: `"e${String(input['PartNumber'])}"` };
				return {};
			}),
		);
		async function* zipBytes() {
			yield new Uint8Array(10 * 1024 * 1024);
			yield new Uint8Array(10 * 1024 * 1024);
			yield new Uint8Array(3);
		}
		await expect(
			adapter.uploadStream({ key: 'zips/zip_1.zip', contentType: 'application/zip', body: zipBytes() }),
		).resolves.toEqual({ bytes: 20 * 1024 * 1024 + 3 });
		expect(sent.map((entry) => entry.name)).toEqual([
			'CreateMultipartUploadCommand',
			'UploadPartCommand',
			'UploadPartCommand',
			'CompleteMultipartUploadCommand',
		]);
		expect(sent[0]?.input).toMatchObject({ Key: 'zips/zip_1.zip', ACL: 'private', ContentType: 'application/zip' });
		expect(sent[3]?.input).toMatchObject({
			MultipartUpload: {
				Parts: [
					{ ETag: '"e1"', PartNumber: 1 },
					{ ETag: '"e2"', PartNumber: 2 },
				],
			},
		});
	});

	it('a failure or a stop ends the upload, so nothing is left stored', async () => {
		const names: string[] = [];
		const adapter = new SpacesStorageAdapter(
			baseConfig,
			fakeClient(async (command) => {
				names.push((command as object).constructor.name);
				return { UploadId: 'up_2' };
			}),
		);
		async function* broken() {
			yield new Uint8Array(4);
			throw new Error('the file could not be read');
		}
		await expect(
			adapter.uploadStream({ key: 'zips/zip_2.zip', contentType: 'application/zip', body: broken() }),
		).rejects.toBeInstanceOf(SpacesStorageError);
		expect(names).toEqual(['CreateMultipartUploadCommand', 'AbortMultipartUploadCommand']);
		names.length = 0;
		async function* one() {
			yield new Uint8Array(4);
		}
		await expect(
			adapter.uploadStream({
				key: 'zips/zip_3.zip',
				contentType: 'application/zip',
				body: one(),
				signal: { aborted: true },
			}),
		).rejects.toThrow('stopped');
		expect(names).toEqual(['CreateMultipartUploadCommand', 'AbortMultipartUploadCommand']);
	});

	it.each([0, 16 * 1024 * 1024])('writes precisely one part for a stream of %i bytes', async (bytes) => {
		const send = vi
			.fn()
			.mockResolvedValueOnce({ UploadId: 'up_1' })
			.mockResolvedValueOnce({ ETag: 'part-1' })
			.mockResolvedValueOnce({});
		const adapter = new SpacesStorageAdapter(baseConfig, fakeClient(send));
		async function* contents() {
			if (bytes) yield new Uint8Array(bytes);
		}
		const key = 'zips/zip_4.zip';
		await expect(
			adapter.uploadStream({ key, contentType: 'application/zip', body: contents(), signal: { aborted: false } }),
		).resolves.toEqual({ bytes });
		expect(send).toHaveBeenCalledTimes(3);
		const part = send.mock.calls[1]?.[0] as { input: { Body: Uint8Array } };
		expect(part.input.Body.byteLength).toBe(bytes);
	});
});

describe('browser multipart lifecycle', () => {
	const request = { key: 'media/asset-1/original.mp4', uploadId: 'up_1' };

	it('starts private, collects valid parts in order, and completes with their ETags', async () => {
		const send = vi
			.fn()
			.mockResolvedValueOnce({ UploadId: request.uploadId })
			.mockResolvedValueOnce({
				Parts: [{ PartNumber: 3, ETag: 'c', Size: 3 }, { PartNumber: 4 }, { ETag: 'unknown' }],
				IsTruncated: true,
				NextPartNumberMarker: '4',
			})
			.mockResolvedValueOnce({ Parts: [{ PartNumber: 2, ETag: 'b' }] })
			.mockResolvedValueOnce({});
		const adapter = new SpacesStorageAdapter(baseConfig, fakeClient(send));
		await expect(adapter.startMultipartUpload({ key: request.key, contentType: 'video/mp4' })).resolves.toEqual({
			uploadId: request.uploadId,
		});
		expect(send).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				input: {
					Bucket: baseConfig.bucket,
					Key: request.key,
					ContentType: 'video/mp4',
					ACL: 'private',
				},
			}),
		);
		await adapter.completeMultipartUpload(request);
		expect(send).toHaveBeenNthCalledWith(
			3,
			expect.objectContaining({ input: expect.objectContaining({ PartNumberMarker: '4' }) }),
		);
		expect(send).toHaveBeenNthCalledWith(
			4,
			expect.objectContaining({
				input: expect.objectContaining({
					MultipartUpload: {
						Parts: [
							{ PartNumber: 2, ETag: 'b' },
							{ PartNumber: 3, ETag: 'c' },
						],
					},
				}),
			}),
		);
	});

	it('returns no parts for an empty upload and aborts it explicitly', async () => {
		const send = vi.fn(async (_command: unknown) => ({}));
		const adapter = new SpacesStorageAdapter(baseConfig, fakeClient(send));
		await expect(adapter.listUploadedParts(request)).resolves.toEqual([]);
		await expect(adapter.abortMultipartUpload(request)).resolves.toBeUndefined();
		expect(send.mock.calls[1]?.[0]).toMatchObject({
			input: { Bucket: baseConfig.bucket, Key: request.key, UploadId: request.uploadId },
		});
	});
});
