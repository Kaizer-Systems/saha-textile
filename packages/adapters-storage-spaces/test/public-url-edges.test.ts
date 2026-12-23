import type { S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';

import { SpacesStorageAdapter, type SpacesStorageConfig } from '../src/index.js';

/** Public object links: which host they use and how the key is written into the path. */
const config: SpacesStorageConfig = {
	key: 'TEST_ACCESS_KEY_ID',
	secret: 'test-secret-key-value-not-real',
	bucket: 'saha-textile-media',
	region: 'sgp1',
	endpoint: 'https://sgp1.digitaloceanspaces.com',
};

const adapterFor = (overrides: Partial<SpacesStorageConfig>) =>
	new SpacesStorageAdapter({ ...config, ...overrides }, { send: vi.fn() } as unknown as S3Client);

describe('getUrl host and path', () => {
	it('drops every trailing slash of the CDN address', () => {
		expect(adapterFor({ cdnUrl: 'https://cdn.example.test///' }).getUrl('media/a.webp')).toBe(
			'https://cdn.example.test/media/a.webp',
		);
	});

	it('keeps a path prefix on the CDN address', () => {
		expect(adapterFor({ cdnUrl: 'https://cdn.example.test/assets/' }).getUrl('media/a.webp')).toBe(
			'https://cdn.example.test/assets/media/a.webp',
		);
	});

	it('falls back to the bucket subdomain of the origin, keeping its port', () => {
		expect(adapterFor({ endpoint: 'http://localhost:9000' }).getUrl('media/a.webp')).toBe(
			'http://saha-textile-media.localhost:9000/media/a.webp',
		);
	});

	it('treats an empty CDN address as none', () => {
		expect(adapterFor({ cdnUrl: '' }).getUrl('media/a.webp')).toBe(
			'https://saha-textile-media.sgp1.digitaloceanspaces.com/media/a.webp',
		);
	});

	it('encodes each segment of the key but keeps the slashes', () => {
		expect(adapterFor({ cdnUrl: 'https://cdn.example.test' }).getUrl('media/red saree/look#1.webp')).toBe(
			'https://cdn.example.test/media/red%20saree/look%231.webp',
		);
	});

	it('refuses a key that would climb out of the bucket path', () => {
		expect(() => adapterFor({ cdnUrl: 'https://cdn.example.test' }).getUrl('media/../../x.webp')).toThrow(
			/relative path/,
		);
	});
});
