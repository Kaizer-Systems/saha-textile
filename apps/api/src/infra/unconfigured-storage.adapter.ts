import { Logger } from '@nestjs/common';
import type { SignedUpload, StoragePort, StoredObject } from '@saha-textile/core-domain';

/** Object storage is not set up here: for the few callers that can do without it. Every other one fails with its words. */
export class StorageNotConfiguredError extends Error {
	constructor() {
		super(
			'Object storage is not configured. Set SPACES_KEY, SPACES_SECRET and SPACES_BUCKET to enable media uploads.',
		);
		this.name = 'StorageNotConfiguredError';
	}
}

/**
 * Stands in for object storage when no Spaces credentials are configured.
 *
 * A developer or CI job without bucket access must still be able to boot the API and run
 * everything that has nothing to do with media. What that must NOT mean is media code
 * silently half-working: a no-op that returned a plausible URL would let an admin "upload"
 * an image, persist a `mediaAssets` row, and leave a product pointing at an object that
 * was never written — a broken record that only surfaces on the storefront.
 *
 * So every method throws, and says why. Failing at the first media call is the honest
 * outcome; the same reasoning is applied to unconfigured OAuth providers.
 */
export class UnconfiguredStorageAdapter implements StoragePort {
	private readonly logger = new Logger(UnconfiguredStorageAdapter.name);

	constructor() {
		this.logger.warn(new StorageNotConfiguredError().message);
	}

	upload(): Promise<StoredObject> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	getUrl(): string {
		throw new StorageNotConfiguredError();
	}

	delete(): Promise<void> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	download(): Promise<Uint8Array> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	deleteMany(): Promise<void> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	setVisibility(): Promise<void> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	createSignedDownloadUrl(): Promise<string> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	createSignedUploadUrl(): Promise<SignedUpload> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	startMultipartUpload(): Promise<{ uploadId: string }> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	createSignedPartUrl(): Promise<string> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	listUploadedParts(): Promise<{ partNumber: number; etag: string; size: number }[]> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	completeMultipartUpload(): Promise<void> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	abortMultipartUpload(): Promise<void> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	stopUploads(): Promise<void> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	// eslint-disable-next-line require-yield -- nothing is stored, so nothing is listed
	async *listKeys(): AsyncIterable<{ key: string; bytes: number }> {
		throw new StorageNotConfiguredError();
	}

	readStream(): AsyncIterable<Uint8Array> {
		throw new StorageNotConfiguredError();
	}

	look(): Promise<{ bytes: number; etag: string } | null> {
		return Promise.reject(new StorageNotConfiguredError());
	}

	readFrom(): AsyncIterable<Uint8Array> {
		throw new StorageNotConfiguredError();
	}

	uploadStream(): Promise<{ bytes: number }> {
		return Promise.reject(new StorageNotConfiguredError());
	}
}
