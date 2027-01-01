import { Readable } from 'node:stream';

import type { S3Client } from '@aws-sdk/client-s3';
import { StoredFileChangedError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { SpacesStorageAdapter, SpacesStorageError, type SpacesStorageConfig } from '../src/index.js';

const { signer } = vi.hoisted(() => ({ signer: vi.fn() }));

vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: signer }));

const config: SpacesStorageConfig = {
	key: 'TEST_ACCESS_KEY_ID',
	secret: 'test-secret-key-value-not-real',
	bucket: 'saha-textile-media',
	region: 'sgp1',
	endpoint: 'https://sgp1.digitaloceanspaces.com',
};

const adapterSending = (send: () => Promise<unknown>) =>
	new SpacesStorageAdapter(config, { send: vi.fn(send) } as unknown as S3Client);

const broken = () =>
	adapterSending(async () => {
		throw new Error('socket hang up');
	});

describe('download', () => {
	it('returns the object bytes', async () => {
		const bytes = new Uint8Array([1, 2, 3]);
		const adapter = adapterSending(async () => ({ Body: { transformToByteArray: async () => bytes } }));
		expect(await adapter.download('media/a/original.jpg')).toBe(bytes);
	});

	it('puts an object whose length is known straight into one buffer, piece by piece', async () => {
		const transformToByteArray = vi.fn();
		const body = (...pieces: number[][]) =>
			Object.assign(Readable.from(pieces.map((piece) => Uint8Array.from(piece))), { transformToByteArray });
		const sending = (Body: unknown) => adapterSending(async () => ({ Body, ContentLength: 5 }));
		const read = await sending(body([1, 2], [3], [4, 5])).download('media/a/original.jpg');
		expect(read).toEqual(Uint8Array.from([1, 2, 3, 4, 5]));
		expect(read.buffer.byteLength).toBe(5);
		expect(transformToByteArray).not.toHaveBeenCalled();
		// A line that broke off, and a store that sends more than it said: never a photo with a part missing.
		for (const wrong of [body([1, 2], [3]), body([1, 2, 3], [4, 5, 6])])
			await expect(sending(wrong).download('media/a/original.jpg')).rejects.toBeInstanceOf(SpacesStorageError);
	});

	it('refuses an empty body', async () => {
		await expect(adapterSending(async () => ({})).download('media/a/original.jpg')).rejects.toBeInstanceOf(
			SpacesStorageError,
		);
	});

	it('checks the key first', async () => {
		await expect(adapterSending(async () => ({})).download('../secrets')).rejects.toThrow(/relative path/);
	});
});

/** What S3 answers a request it refuses with. */
const refused = (name: string, httpStatusCode: number) =>
	Object.assign(new Error(name), { name, $metadata: { httpStatusCode } });

describe('a file read from a byte on', () => {
	const key = 'imports/imp_1/abc';
	const etag = '"etag_1"';
	const bytes = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
	const body = (from: number, pieces = 3) => {
		const cut: Uint8Array[] = [];
		for (let at = from; at < bytes.byteLength; at += pieces) cut.push(bytes.slice(at, at + pieces));
		return Readable.from(cut);
	};
	const read = async (answer: () => Promise<unknown>, from: number) => {
		const send = vi.fn(answer);
		const adapter = new SpacesStorageAdapter(config, { send } as unknown as S3Client);
		const all: number[] = [];
		for await (const piece of adapter.readFrom({ key, from, etag })) all.push(...piece);
		return { all, input: (send.mock.calls[0] as unknown as [{ input: unknown }])[0].input };
	};

	it('asks for the rest of the file it began with', async () => {
		const answer = async () => ({ Body: body(4), ETag: etag, ContentRange: 'bytes 4-9/10' });
		const { all, input } = await read(answer, 4);
		expect(all).toEqual([4, 5, 6, 7, 8, 9]);
		expect(input).toEqual({ Bucket: config.bucket, Key: key, IfMatch: etag, Range: 'bytes=4-' });
		const whole = await read(async () => ({ Body: body(0), ETag: etag }), 0);
		expect(whole.all).toEqual([...bytes]);
		expect(whole.input).toEqual({ Bucket: config.bucket, Key: key, IfMatch: etag });
	});

	it('passes over what it had already when the store sends the file from its start, or from an earlier byte', async () => {
		for (const from of [1, 3, 4, 9])
			expect((await read(async () => ({ Body: body(0), ETag: etag }), from)).all).toEqual([...bytes.slice(from)]);
		const earlier = async () => ({ Body: body(2), ETag: etag, ContentRange: 'bytes 2-9/10' });
		expect((await read(earlier, 4)).all).toEqual([4, 5, 6, 7, 8, 9]);
	});

	it('refuses bytes from a later place, and a body that can’t be read', async () => {
		const later = async () => ({ Body: body(5), ETag: etag, ContentRange: 'bytes 5-9/10' });
		await expect(read(later, 4)).rejects.toThrow('came from byte 5, not 4');
		await expect(read(async () => ({ ETag: etag }), 4)).rejects.toThrow('no readable body');
	});

	it('says that the file is another one, or gone', async () => {
		for (const answer of [
			async () => {
				throw refused('PreconditionFailed', 412);
			},
			async () => {
				throw refused('NoSuchKey', 404);
			},
			// A store that passes over the condition sends the other file with its own ETag.
			async () => ({ Body: body(0), ETag: '"etag_2"' }),
		])
			await expect(read(answer, 4)).rejects.toBeInstanceOf(StoredFileChangedError);
	});

	it('gives nothing from the end of the file on, and wraps any other failure', async () => {
		const atTheEnd = async () => {
			throw refused('InvalidRange', 416);
		};
		expect((await read(atTheEnd, 10)).all).toEqual([]);
		const hangUp = async () => {
			throw new Error('socket hang up');
		};
		await expect(read(hangUp, 4)).rejects.toThrow(`Failed to read object "${key}"`);
	});

	it('looks at a file without its bytes: its size and its mark, or that there is none', async () => {
		const looking = (answer: () => Promise<unknown>) => adapterSending(answer).look(key);
		expect(await looking(async () => ({ ContentLength: 10, ETag: etag }))).toEqual({ bytes: 10, etag });
		expect(await looking(async () => ({ ETag: etag }))).toEqual({ bytes: 0, etag });
		const none = async () => {
			throw refused('NotFound', 404);
		};
		expect(await looking(none)).toBeNull();
		await expect(looking(async () => ({ ContentLength: 10 }))).rejects.toThrow(`Failed to look at object "${key}"`);
		await expect(broken().look(key)).rejects.toThrow(`Failed to look at object "${key}"`);
	});

	it('takes an upload that is gone already as stopped', async () => {
		const gone = adapterSending(async () => {
			throw refused('NoSuchUpload', 404);
		});
		await expect(gone.abortMultipartUpload({ key, uploadId: 'up_1' })).resolves.toBeUndefined();
	});
});

describe('transport failures are wrapped', () => {
	it('on upload', async () => {
		await expect(
			broken().upload({ key: 'media/a/b.webp', body: new Uint8Array([1]), contentType: 'image/webp' }),
		).rejects.toThrow('Failed to upload object "media/a/b.webp"');
	});

	it('on a batch delete', async () => {
		await expect(broken().deleteMany(['media/a/b.webp'])).rejects.toThrow('Failed to delete 1 objects');
	});

	it('on a visibility change', async () => {
		await expect(broken().setVisibility('media/a/b.webp', 'private')).rejects.toThrow(
			'Failed to set visibility of "media/a/b.webp"',
		);
	});

	it('on presigning a download', async () => {
		signer.mockRejectedValueOnce(new Error('clock skew'));
		await expect(broken().createSignedDownloadUrl({ key: 'media/a/b.webp', expiresInSeconds: 60 })).rejects.toThrow(
			'Failed to presign download',
		);
	});

	it('on presigning an upload', async () => {
		signer.mockRejectedValueOnce(new Error('clock skew'));
		await expect(
			broken().createSignedUploadUrl({ key: 'media/a/b.webp', contentType: 'image/webp' }),
		).rejects.toThrow('Failed to presign upload');
	});
});

describe('deleteMany', () => {
	it('reports a real failure in the batch', async () => {
		const adapter = adapterSending(async () => ({ Errors: [{ Key: 'media/a/b.webp', Code: 'AccessDenied' }] }));
		await expect(adapter.deleteMany(['media/a/b.webp'])).rejects.toBeInstanceOf(SpacesStorageError);
	});

	it('accepts a reply with no errors list', async () => {
		await expect(adapterSending(async () => ({})).deleteMany(['media/a/b.webp'])).resolves.toBeUndefined();
	});
});

describe('storage key limits', () => {
	it('refuses a key over 1024 characters', () => {
		expect(() => adapterSending(async () => ({})).getUrl('a'.repeat(1025))).toThrow(/at most 1024/);
	});

	it('refuses the delete character', () => {
		expect(() => adapterSending(async () => ({})).getUrl(`a${String.fromCodePoint(0x7f)}b`)).toThrow(/control/);
	});
});

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
	const items: T[] = [];
	for await (const item of source) items.push(item);
	return items;
}

const upload = { key: 'media/asset-1/original.zip', uploadId: 'upload-1' };
const start = { key: upload.key, contentType: 'application/zip' };

describe('multipart errors', () => {
	it('cannot start an upload if storage returns no id', async () => {
		await expect(adapterSending(async () => ({})).startMultipartUpload(start)).rejects.toMatchObject({
			message: `Failed to start a multipart upload for "${upload.key}"`,
			cause: new Error('no upload id'),
		});
	});

	it('wraps failure to sign a valid part', async () => {
		const error = new Error('clock skew');
		signer.mockRejectedValueOnce(error);
		await expect(
			broken().createSignedPartUrl({ ...upload, partNumber: 1, expiresInSeconds: 60 }),
		).rejects.toMatchObject({
			message: `Failed to presign part 1 of "${upload.key}"`,
			cause: error,
		});
	});

	it('reports both listing and abort errors with the object key', async () => {
		await expect(broken().listUploadedParts(upload)).rejects.toThrow(`Failed to list the parts of "${upload.key}"`);
		await expect(broken().abortMultipartUpload(upload)).rejects.toThrow(
			`Failed to stop the multipart upload of "${upload.key}"`,
		);
	});

	it('stops every upload begun for a key and for no other, page by page', async () => {
		const begun = (id: string, key = upload.key) => ({ Key: key, UploadId: id });
		const send = vi
			.fn()
			.mockResolvedValueOnce({ Uploads: [begun('1'), begun('2', `${upload.key}2`)], IsTruncated: true })
			.mockResolvedValueOnce({})
			.mockResolvedValueOnce({ Uploads: [begun('3')] })
			.mockResolvedValueOnce({});
		await adapterSending(send).stopUploads(upload.key);
		const sent = send.mock.calls.map(([command]) => (command as { input: Record<string, unknown> }).input);
		const listed = { Bucket: config.bucket, Prefix: upload.key };
		const stopped = (UploadId: string) => ({ Bucket: config.bucket, Key: upload.key, UploadId });
		expect(sent).toEqual([listed, stopped('1'), listed, stopped('3')]);

		// None of its own on a full page: there are none.
		const others = vi.fn().mockResolvedValue({ Uploads: [begun('2', `${upload.key}2`)], IsTruncated: true });
		await adapterSending(others).stopUploads(upload.key);
		expect(others).toHaveBeenCalledTimes(1);
		const none = vi.fn().mockResolvedValue({});
		await adapterSending(none).stopUploads(upload.key);
		expect(none).toHaveBeenCalledTimes(1);
		await expect(broken().stopUploads(upload.key)).rejects.toThrow(
			`Failed to list the multipart uploads of "${upload.key}"`,
		);
	});

	it('reports a failed completion after listing the parts', async () => {
		const refused = new Error('storage refused to join parts');
		const send = vi
			.fn()
			.mockResolvedValueOnce({ Parts: [{ PartNumber: 1, ETag: 'etag' }] })
			.mockRejectedValueOnce(refused);
		await expect(adapterSending(send).completeMultipartUpload(upload)).rejects.toMatchObject({
			message: `Failed to finish the multipart upload of "${upload.key}"`,
			cause: refused,
		});
	});

	it('still reports the missing ETag if the cleanup also fails', async () => {
		const send = vi
			.fn()
			.mockResolvedValueOnce({ UploadId: upload.uploadId })
			.mockResolvedValueOnce({})
			.mockRejectedValueOnce(new Error('abort failed'));
		await expect(adapterSending(send).uploadStream({ ...start, body: ReadableBytes.empty() })).rejects.toThrow(
			`No ETag for part 1 of "${upload.key}"`,
		);
		expect(send).toHaveBeenNthCalledWith(
			3,
			expect.objectContaining({ input: expect.objectContaining({ UploadId: upload.uploadId }) }),
		);
	});

	it('cannot upload bytes if storage returns no upload id', async () => {
		await expect(
			adapterSending(async () => ({})).uploadStream({ ...start, body: ReadableBytes.empty() }),
		).rejects.toThrow(`No upload id for "${upload.key}"`);
	});
});

const ReadableBytes = { empty: async function* (): AsyncIterable<Uint8Array> {} };

describe('streaming read errors', () => {
	it.each([undefined, { transformToByteArray: () => Uint8Array.of(1) }])(
		'requires a stream in the response',
		async (Body) => {
			await expect(collect(adapterSending(async () => ({ Body })).readStream(upload.key))).rejects.toThrow(
				'no readable body',
			);
		},
	);

	it('wraps transport failure while opening the object', async () => {
		await expect(collect(broken().readStream(upload.key))).rejects.toThrow(`Failed to read object "${upload.key}"`);
	});
});
