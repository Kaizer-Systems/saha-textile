import {
	AbortMultipartUploadCommand,
	CompleteMultipartUploadCommand,
	CreateMultipartUploadCommand,
	DeleteObjectCommand,
	DeleteObjectsCommand,
	GetObjectCommand,
	HeadObjectCommand,
	ListMultipartUploadsCommand,
	ListObjectsV2Command,
	ListPartsCommand,
	PutObjectAclCommand,
	PutObjectCommand,
	S3Client,
	UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
	StoredFileChangedError,
	type ObjectVisibility,
	type SignedUpload,
	type StoragePort,
	type StoredObject,
} from '@saha-textile/core-domain';

import { assertValidStorageKey, assertWritableStorageKey, encodeStorageKeyForUrl } from './storage-key.js';
import { SpacesStorageError, type SpacesObjectAcl, type SpacesStorageConfig } from './types.js';

const DEFAULT_UPLOAD_EXPIRY_SECONDS = 900;
/** S3's DeleteObjects ceiling per request. */
const DELETE_BATCH = 1000;
/** Parts of a streamed upload: at least S3's 5 MB, and 16 MB like the browser's big uploads. */
const STREAM_PART_BYTES = 16 * 1024 * 1024;

const aclFor = (visibility: ObjectVisibility): SpacesObjectAcl => (visibility === 'public' ? 'public-read' : 'private');
/** Spaces rejects presigned lifetimes beyond seven days; fail here rather than at upload. */
const MAX_UPLOAD_EXPIRY_SECONDS = 604_800;

/** What S3 answers with: the name of its refusal, and the HTTP status where a HEAD brings no name. */
const refusalOf = (err: unknown) => {
	const { name, $metadata } = err as { name?: string; $metadata?: { httpStatusCode?: number } };
	return { name, status: $metadata?.httpStatusCode };
};

/** The bytes of an answer's body as they arrive. */
async function* piecesOf(body: unknown, key: string): AsyncIterable<Uint8Array> {
	if (!body || typeof (body as AsyncIterable<unknown>)[Symbol.asyncIterator] !== 'function')
		throw new SpacesStorageError(`Object "${key}" has no readable body`);
	for await (const chunk of body as AsyncIterable<Uint8Array | string>)
		yield typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
}

/** A stream's bytes in one buffer; refused when it is not as long as it was said to be. */
async function wholeOf(pieces: AsyncIterable<Uint8Array>, length: number): Promise<Uint8Array> {
	const whole = new Uint8Array(length);
	let filled = 0;
	for await (const piece of pieces) {
		whole.set(piece, filled);
		filled += piece.byteLength;
	}
	if (filled < length) throw new Error(`cut short: ${filled} of ${length} bytes`);
	return whole;
}

/**
 * DigitalOcean Spaces implementation of `StoragePort`.
 *
 * Spaces speaks the S3 API, so this is the AWS SDK pointed at a DigitalOcean regional
 * endpoint. Two details are DigitalOcean-specific and easy to get wrong:
 *
 * 1. `endpoint` carries the REGION but not the bucket. With virtual-hosted addressing the
 *    SDK prepends the bucket itself, producing `https://<bucket>.<region>...`. Passing an
 *    endpoint that already contains the bucket yields `<bucket>.<bucket>.<region>...`,
 *    which resolves to nothing and reads like a DNS fault.
 * 2. The CDN hostname is a different host from the origin, and it DOES include the bucket.
 *    That asymmetry is why `endpoint` and `cdnUrl` are separate settings rather than one
 *    base URL — see `SpacesStorageConfig`.
 *
 * The API never proxies media bytes: browsers upload straight to Spaces through a
 * presigned URL and read straight from the CDN. This adapter therefore mints URLs and
 * performs housekeeping deletes; the only bytes it moves are ones a server-side job
 * (the derivative worker) hands it directly.
 */
export class SpacesStorageAdapter implements StoragePort {
	private readonly client: S3Client;
	private readonly bucket: string;
	private readonly defaultExpirySeconds: number;
	private readonly publicBaseUrl: string;

	constructor(config: SpacesStorageConfig, client?: S3Client) {
		this.bucket = config.bucket;
		this.defaultExpirySeconds = config.defaultUploadExpirySeconds ?? DEFAULT_UPLOAD_EXPIRY_SECONDS;
		this.publicBaseUrl = resolvePublicBaseUrl(config);
		this.client =
			client ??
			new S3Client({
				region: config.region,
				endpoint: config.endpoint,
				// Virtual-hosted addressing: `https://<bucket>.<region>.digitaloceanspaces.com/<key>`,
				// which is what the CDN also serves. Path style would work for the origin but
				// would make origin and CDN URLs disagree in shape for no benefit.
				forcePathStyle: false,
				credentials: {
					accessKeyId: config.key,
					secretAccessKey: config.secret,
				},
			});
	}

	/**
	 * Server-side write. Not the normal upload path — browsers use
	 * `createSignedUploadUrl` — this exists for worker-produced objects such as image
	 * derivatives, which are generated in-process and never touch a client. Derivative keys
	 * are content-hashed, so the worker passes a one-year immutable `cacheControl`.
	 */
	async upload(input: {
		key: string;
		body: Uint8Array;
		contentType: string;
		visibility?: ObjectVisibility;
		cacheControl?: string;
	}): Promise<StoredObject> {
		assertWritableStorageKey(input.key);
		try {
			await this.client.send(
				new PutObjectCommand({
					Bucket: this.bucket,
					Key: input.key,
					Body: input.body,
					ContentType: input.contentType,
					ACL: aclFor(input.visibility ?? 'public'),
					...(input.cacheControl ? { CacheControl: input.cacheControl } : {}),
				}),
			);
		} catch (err) {
			throw new SpacesStorageError(`Failed to upload object "${input.key}"`, err);
		}
		return { key: input.key, url: this.getUrl(input.key) };
	}

	/**
	 * Reads an object's bytes; the worker fetching an original to derive from. They go straight into one buffer of the length the
	 * store names: collected in pieces and joined, an original of 100 MB would take twice that.
	 */
	async download(key: string): Promise<Uint8Array> {
		assertValidStorageKey(key);
		try {
			const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
			if (!result.Body) throw new Error('empty body');
			if (!result.ContentLength) return await result.Body.transformToByteArray();
			return await wholeOf(result.Body as unknown as AsyncIterable<Uint8Array>, result.ContentLength);
		} catch (err) {
			throw new SpacesStorageError(`Failed to download object "${key}"`, err);
		}
	}

	/**
	 * The public read URL for a key.
	 *
	 * Synchronous and pure by design: everything that persists media stores KEYS, never
	 * URLs, and composes the URL at read time through here. That is what makes moving to a
	 * different bucket, region or CDN a configuration change rather than a data migration.
	 */
	getUrl(key: string): string {
		assertValidStorageKey(key);
		return `${this.publicBaseUrl}/${encodeStorageKeyForUrl(key)}`;
	}

	async delete(key: string): Promise<void> {
		assertWritableStorageKey(key);
		try {
			await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
		} catch (err) {
			throw new SpacesStorageError(`Failed to delete object "${key}"`, err);
		}
	}

	/** Batched delete; deleting a key that is already gone is not an error (idempotent jobs). */
	async deleteMany(keys: readonly string[], { withinMs }: { withinMs?: number } = {}): Promise<void> {
		keys.forEach(assertWritableStorageKey);
		const limit = withinMs === undefined ? {} : { abortSignal: AbortSignal.timeout(withinMs) };
		for (let start = 0; start < keys.length; start += DELETE_BATCH) {
			const batch = keys.slice(start, start + DELETE_BATCH);
			try {
				const result = await this.client.send(
					new DeleteObjectsCommand({
						Bucket: this.bucket,
						Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
					}),
					limit,
				);
				const failed = (result.Errors ?? []).filter((error) => error.Code !== 'NoSuchKey');
				if (failed.length > 0) throw new Error(failed.map((error) => `${error.Key}: ${error.Code}`).join(', '));
			} catch (err) {
				throw new SpacesStorageError(`Failed to delete ${batch.length} objects`, err);
			}
		}
	}

	/** Flips an object's ACL — a moderator approving (or withdrawing) a review photo. */
	async setVisibility(key: string, visibility: ObjectVisibility): Promise<void> {
		assertWritableStorageKey(key);
		try {
			await this.client.send(new PutObjectAclCommand({ Bucket: this.bucket, Key: key, ACL: aclFor(visibility) }));
		} catch (err) {
			throw new SpacesStorageError(`Failed to set visibility of "${key}"`, err);
		}
	}

	/**
	 * A short-lived GET for a private object. Signed against the ORIGIN, never the CDN: a
	 * private object must not be cached at an edge, and the CDN cannot verify a signature.
	 */
	async createSignedDownloadUrl(input: {
		key: string;
		expiresInSeconds: number;
		fileName?: string;
		disposition?: 'inline' | 'attachment';
	}): Promise<string> {
		assertValidStorageKey(input.key);
		this.assertExpiry(input.expiresInSeconds);
		try {
			return await getSignedUrl(
				this.client,
				new GetObjectCommand({
					Bucket: this.bucket,
					Key: input.key,
					// Opens in the browser where it can (a PDF, a picture) and saves under its own name.
					...(input.fileName
						? { ResponseContentDisposition: contentDisposition(input.fileName, input.disposition) }
						: {}),
				}),
				{ expiresIn: input.expiresInSeconds },
			);
		} catch (err) {
			throw new SpacesStorageError(`Failed to presign download for "${input.key}"`, err);
		}
	}

	/**
	 * Mints a presigned PUT so the browser uploads directly to Spaces.
	 *
	 * The returned `headers` are not advisory. `Content-Type` and `x-amz-acl` are covered
	 * by the signature, so a client that omits either — or sends a different content type
	 * than the one presigned — gets a signature mismatch that surfaces as a 403 and looks
	 * exactly like bad credentials. Replay them verbatim.
	 */
	async createSignedUploadUrl(input: {
		key: string;
		contentType: string;
		expiresInSeconds?: number;
		visibility?: ObjectVisibility;
	}): Promise<SignedUpload> {
		assertWritableStorageKey(input.key);
		const expiresIn = input.expiresInSeconds ?? this.defaultExpirySeconds;
		this.assertExpiry(expiresIn);
		// Originals are regeneration masters, never linked from a page: private unless asked.
		const acl = aclFor(input.visibility ?? 'private');

		const command = new PutObjectCommand({
			Bucket: this.bucket,
			Key: input.key,
			ContentType: input.contentType,
			ACL: acl,
		});

		try {
			const url = await getSignedUrl(this.client, command, { expiresIn });
			return {
				url,
				headers: {
					'Content-Type': input.contentType,
					'x-amz-acl': acl,
				},
			};
		} catch (err) {
			throw new SpacesStorageError(`Failed to presign upload for "${input.key}"`, err);
		}
	}

	private assertExpiry(expiresIn: number): void {
		if (!Number.isInteger(expiresIn) || expiresIn <= 0) {
			throw new SpacesStorageError('presigned expiry must be a positive whole number of seconds');
		}
		if (expiresIn > MAX_UPLOAD_EXPIRY_SECONDS) {
			throw new SpacesStorageError(
				`presigned expiry must be at most ${MAX_UPLOAD_EXPIRY_SECONDS} seconds (seven days)`,
			);
		}
	}

	async startMultipartUpload(input: { key: string; contentType: string }): Promise<{ uploadId: string }> {
		assertWritableStorageKey(input.key);
		try {
			const answer = await this.client.send(
				new CreateMultipartUploadCommand({
					Bucket: this.bucket,
					Key: input.key,
					ContentType: input.contentType,
					ACL: aclFor('private'),
				}),
			);
			if (!answer.UploadId) throw new Error('no upload id');
			return { uploadId: answer.UploadId };
		} catch (err) {
			throw new SpacesStorageError(`Failed to start a multipart upload for "${input.key}"`, err);
		}
	}

	async createSignedPartUrl(input: {
		key: string;
		uploadId: string;
		partNumber: number;
		expiresInSeconds: number;
	}): Promise<string> {
		assertWritableStorageKey(input.key);
		this.assertExpiry(input.expiresInSeconds);
		if (!Number.isInteger(input.partNumber) || input.partNumber < 1 || input.partNumber > 10_000)
			throw new SpacesStorageError(`Part number ${input.partNumber} is outside 1–10000`);
		try {
			return await getSignedUrl(
				this.client,
				new UploadPartCommand({
					Bucket: this.bucket,
					Key: input.key,
					UploadId: input.uploadId,
					PartNumber: input.partNumber,
				}),
				{ expiresIn: input.expiresInSeconds },
			);
		} catch (err) {
			throw new SpacesStorageError(`Failed to presign part ${input.partNumber} of "${input.key}"`, err);
		}
	}

	/** An object's bytes as they arrive (the .zip job): a file of any size, never held whole. */
	async *readStream(key: string): AsyncIterable<Uint8Array> {
		assertValidStorageKey(key);
		let body: unknown;
		try {
			body = (await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))).Body;
		} catch (err) {
			throw new SpacesStorageError(`Failed to read object "${key}"`, err);
		}
		yield* piecesOf(body, key);
	}

	/** An object's size and ETag, without its bytes; null when there is none. */
	async look(key: string): Promise<{ bytes: number; etag: string } | null> {
		assertValidStorageKey(key);
		try {
			const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
			if (!head.ETag) throw new Error('no ETag');
			return { bytes: head.ContentLength ?? 0, etag: head.ETag };
		} catch (err) {
			if (refusalOf(err).status === 404) return null;
			throw new SpacesStorageError(`Failed to look at object "${key}"`, err);
		}
	}

	/**
	 * An object's bytes from one on, while it is still the one with this ETag (`If-Match`). The answer's own ETag and its range
	 * are looked at as well: a store that passes over either header never gives the bytes of another file, or from elsewhere.
	 */
	async *readFrom({ key, from, etag }: { key: string; from: number; etag: string }): AsyncIterable<Uint8Array> {
		assertValidStorageKey(key);
		const range = from > 0 ? { Range: `bytes=${from}-` } : {};
		let answer;
		try {
			answer = await this.client.send(
				new GetObjectCommand({ Bucket: this.bucket, Key: key, IfMatch: etag, ...range }),
			);
		} catch (err) {
			const { status } = refusalOf(err);
			if (status === 412 || status === 404) throw new StoredFileChangedError(key);
			// Nothing stands from that byte on: the file ends there.
			if (status === 416) return;
			throw new SpacesStorageError(`Failed to read object "${key}"`, err);
		}
		if (answer.ETag !== etag) throw new StoredFileChangedError(key);
		const begins = Number(/^bytes (\d+)-/.exec(answer.ContentRange ?? '')?.[1] ?? 0);
		if (begins > from) throw new SpacesStorageError(`Object "${key}" came from byte ${begins}, not ${from}`);
		let passOver = from - begins;
		for await (const piece of piecesOf(answer.Body, key)) {
			const rest = piece.subarray(Math.min(passOver, piece.byteLength));
			passOver -= piece.byteLength - rest.byteLength;
			if (rest.byteLength) yield rest;
		}
	}

	/**
	 * Stores bytes as they are made, private, in parts of `STREAM_PART_BYTES` (the .zip job): S3 takes at most 10,000
	 * parts, so up to about 160 GB. A failure or an abort ends the upload and leaves nothing stored.
	 */
	async uploadStream(input: {
		key: string;
		contentType: string;
		body: AsyncIterable<Uint8Array>;
		signal?: { readonly aborted: boolean };
	}): Promise<{ bytes: number }> {
		assertWritableStorageKey(input.key);
		const started = await this.client.send(
			new CreateMultipartUploadCommand({
				Bucket: this.bucket,
				Key: input.key,
				ContentType: input.contentType,
				ACL: aclFor('private'),
			}),
		);
		const uploadId = started.UploadId;
		if (!uploadId) throw new SpacesStorageError(`No upload id for "${input.key}"`);
		const parts: { ETag: string; PartNumber: number }[] = [];
		let pending: Uint8Array[] = [];
		let pendingBytes = 0;
		let total = 0;
		const send = async () => {
			const body = new Uint8Array(pendingBytes);
			let at = 0;
			for (const chunk of pending) {
				body.set(chunk, at);
				at += chunk.byteLength;
			}
			pending = [];
			pendingBytes = 0;
			const partNumber = parts.length + 1;
			const answer = await this.client.send(
				new UploadPartCommand({
					Bucket: this.bucket,
					Key: input.key,
					UploadId: uploadId,
					PartNumber: partNumber,
					Body: body,
				}),
			);
			if (!answer.ETag) throw new SpacesStorageError(`No ETag for part ${partNumber} of "${input.key}"`);
			parts.push({ ETag: answer.ETag, PartNumber: partNumber });
		};
		try {
			for await (const chunk of input.body) {
				if (input.signal?.aborted) throw new SpacesStorageError(`Upload of "${input.key}" was stopped`);
				pending.push(chunk);
				pendingBytes += chunk.byteLength;
				total += chunk.byteLength;
				if (pendingBytes >= STREAM_PART_BYTES) await send();
			}
			if (pendingBytes > 0 || parts.length === 0) await send();
			await this.client.send(
				new CompleteMultipartUploadCommand({
					Bucket: this.bucket,
					Key: input.key,
					UploadId: uploadId,
					MultipartUpload: { Parts: parts },
				}),
			);
			return { bytes: total };
		} catch (err) {
			await this.client
				.send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: input.key, UploadId: uploadId }))
				.catch(() => undefined);
			throw err instanceof SpacesStorageError
				? err
				: new SpacesStorageError(`Failed to store "${input.key}"`, err);
		}
	}

	/** Every stored file under a prefix, a thousand at a time (ListObjectsV2). */
	async *listKeys(prefix: string): AsyncIterable<{ key: string; bytes: number; storedAt?: Date }> {
		let token: string | undefined;
		do {
			const page = await this.client.send(
				new ListObjectsV2Command({
					Bucket: this.bucket,
					Prefix: prefix,
					...(token ? { ContinuationToken: token } : {}),
				}),
			);
			for (const { Key: key, Size: bytes = 0, LastModified: storedAt } of page.Contents ?? [])
				if (key) yield { key, bytes, ...(storedAt && { storedAt }) };
			token = page.IsTruncated ? page.NextContinuationToken : undefined;
		} while (token);
	}

	async listUploadedParts(input: {
		key: string;
		uploadId: string;
	}): Promise<{ partNumber: number; etag: string; size: number }[]> {
		assertValidStorageKey(input.key);
		const parts: { partNumber: number; etag: string; size: number }[] = [];
		let marker: string | undefined;
		try {
			do {
				const page = await this.client.send(
					new ListPartsCommand({
						Bucket: this.bucket,
						Key: input.key,
						UploadId: input.uploadId,
						...(marker ? { PartNumberMarker: marker } : {}),
					}),
				);
				for (const part of page.Parts ?? [])
					if (part.PartNumber && part.ETag)
						parts.push({ partNumber: part.PartNumber, etag: part.ETag, size: part.Size ?? 0 });
				marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
			} while (marker);
			return parts.sort((a, b) => a.partNumber - b.partNumber);
		} catch (err) {
			throw new SpacesStorageError(`Failed to list the parts of "${input.key}"`, err);
		}
	}

	/** Joins the stored parts, as storage lists them, into the object. */
	async completeMultipartUpload(input: { key: string; uploadId: string }): Promise<void> {
		assertWritableStorageKey(input.key);
		const parts = await this.listUploadedParts(input);
		try {
			await this.client.send(
				new CompleteMultipartUploadCommand({
					Bucket: this.bucket,
					Key: input.key,
					UploadId: input.uploadId,
					MultipartUpload: { Parts: parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })) },
				}),
			);
		} catch (err) {
			throw new SpacesStorageError(`Failed to finish the multipart upload of "${input.key}"`, err);
		}
	}

	/** Stops an upload, its parts included; one that is gone already, or was put together, is as good as stopped. */
	async abortMultipartUpload(input: { key: string; uploadId: string }): Promise<void> {
		assertWritableStorageKey(input.key);
		try {
			await this.client.send(
				new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: input.key, UploadId: input.uploadId }),
			);
		} catch (err) {
			if (refusalOf(err).name === 'NoSuchUpload') return;
			throw new SpacesStorageError(`Failed to stop the multipart upload of "${input.key}"`, err);
		}
	}

	async stopUploads(key: string): Promise<void> {
		assertWritableStorageKey(key);
		for (;;) {
			let begun;
			try {
				begun = await this.client.send(new ListMultipartUploadsCommand({ Bucket: this.bucket, Prefix: key }));
			} catch (err) {
				throw new SpacesStorageError(`Failed to list the multipart uploads of "${key}"`, err);
			}
			// The prefix also finds keys that only begin like this one.
			const own = (begun.Uploads ?? []).filter((upload) => upload.Key === key);
			for (const { UploadId } of own) await this.abortMultipartUpload({ key, uploadId: String(UploadId) });
			if (!own.length || !begun.IsTruncated) return;
		}
	}
}

/**
 * Prefers the CDN hostname when one is configured and falls back to the bucket origin.
 *
 * Both are valid public URLs, so an absent `cdnUrl` degrades to slower delivery rather
 * than to broken links. In every deployed environment `cdnUrl` is the Cloudflare-fronted
 * CDN hostname (owner lock, 2026-08-23).
 */
function resolvePublicBaseUrl(config: SpacesStorageConfig): string {
	const trimTrailingSlash = (value: string) => value.replace(/\/+$/, '');
	if (config.cdnUrl) {
		return trimTrailingSlash(config.cdnUrl);
	}
	const endpoint = new URL(config.endpoint);
	return `${endpoint.protocol}//${config.bucket}.${endpoint.host}`;
}

/**
 * `inline` (or `attachment`, to always save) with the name twice: a plain ASCII fallback for old
 * clients and the exact UTF-8 name (RFC 6266), so a বাংলা file name survives. Quotes, backslashes
 * and line breaks never reach the header.
 */
export function contentDisposition(fileName: string, disposition: 'inline' | 'attachment' = 'inline'): string {
	// Cut at 200 characters as people count them (code points), never through an emoji's surrogate pair: half a pair
	// makes encodeURIComponent throw, and the download link would not be made at all.
	const clean =
		Array.from(fileName.replace(/[\r\n"\\]/g, ''))
			.slice(0, 200)
			.join('') || 'file';
	const ascii = clean.replace(/[^\x20-\x7e]/g, '_');
	// RFC 5987 leaves ' ( ) * out of a value, and encodeURIComponent keeps them, so encode them too.
	const utf8 = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
	return `${disposition}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
