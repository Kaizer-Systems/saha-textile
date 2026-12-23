#!/usr/bin/env node
/**
 * Stores the order globe's map files in one environment's Spaces bucket, compressed (owner, 2 Dec 2026: "keep
 * files in our spaces and read from there if you're compressed").
 *
 *   node --env-file=apps/api/.env scripts/geo/upload-order-atlas.mjs           upload, then make it current
 *   node --env-file=apps/api/.env scripts/geo/upload-order-atlas.mjs --check   does the bucket hold every file?
 *
 * Every file of `.geo-atlas/out/manifest.json` (from scripts/geo/build-order-atlas.mjs) goes under
 * `maps/order-atlas/<version>/`, gzip-compressed and sent with `Content-Encoding: gzip`, so the browser
 * unpacks it itself. The map files are public (outlines of public data that the admin reads from the CDN);
 * the postal-places file is private (only the loader reads it). A version's files never change, so they are
 * cached for a year. Last, `maps/order-atlas/manifest.json` (cached five minutes) names the new version, and
 * every published one stays under `maps/order-atlas/manifests/<version>.json`.
 *
 * Credentials: SPACES_KEY, SPACES_SECRET, SPACES_BUCKET, SPACES_REGION, SPACES_ENDPOINT, the API's names.
 * Nothing secret is printed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(import.meta.dirname, '..', '..');
const WORK = process.env.ORDER_ATLAS_DIR ? resolve(process.env.ORDER_ATLAS_DIR) : join(ROOT, '.geo-atlas');
const OUT = join(WORK, 'out');
export const PREFIX = 'maps/order-atlas';
const require = createRequire(join(ROOT, 'packages/adapters-storage-spaces/package.json'));
const { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');

/** Where a file of a version is stored, and how. The postal places are already gzip, and private. */
export function objectFor(version, name) {
	if (name === 'postal-places')
		return {
			key: `${PREFIX}/${version}/postal-places.ndjson.gz`,
			file: 'postal-places.ndjson.gz',
			public: false,
			compress: false,
		};
	return { key: `${PREFIX}/${version}/${name}.topo.json`, file: `${name}.topo.json`, public: true, compress: true };
}

/** Refuses a build that looks broken: too few countries or States files, or India without its States. */
export function publishProblems(manifest) {
	const problems = [];
	const names = Object.keys(manifest.files ?? {});
	if (!names.includes('continents') || !names.includes('countries')) problems.push('the world files are missing');
	if (names.filter((name) => name.startsWith('admin1/')).length < 200)
		problems.push('fewer than 200 countries have States');
	if (!names.includes('admin1/IND')) problems.push("India's States are missing");
	if ((manifest.counts?.postalCodes ?? 0) < 100_000) problems.push('fewer than 100,000 postal codes');
	return problems;
}

function client() {
	const { SPACES_KEY, SPACES_SECRET, SPACES_BUCKET } = process.env;
	if (!SPACES_KEY || !SPACES_SECRET || !SPACES_BUCKET)
		throw new Error('SPACES_KEY, SPACES_SECRET and SPACES_BUCKET are needed (one environment at a time)');
	const region = process.env.SPACES_REGION || 'sgp1';
	return {
		bucket: SPACES_BUCKET,
		s3: new S3Client({
			region,
			endpoint: process.env.SPACES_ENDPOINT || `https://${region}.digitaloceanspaces.com`,
			forcePathStyle: false,
			credentials: { accessKeyId: SPACES_KEY, secretAccessKey: SPACES_SECRET },
		}),
	};
}

const notFound = (error) => error?.$metadata?.httpStatusCode === 404 || ['NotFound', 'NoSuchKey'].includes(error?.name);
const said = (key, error) =>
	new Error(`Spaces did not answer for ${key} (${error?.$metadata?.httpStatusCode ?? error?.name ?? 'unknown'})`);

async function exists(s3, bucket, key) {
	try {
		await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
		return true;
	} catch (error) {
		if (notFound(error)) return false;
		throw said(key, error);
	}
}

async function current(s3, bucket) {
	try {
		const answer = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `${PREFIX}/manifest.json` }));
		return JSON.parse(await answer.Body.transformToString('utf8'));
	} catch (error) {
		if (notFound(error)) return null;
		throw said(`${PREFIX}/manifest.json`, error);
	}
}

async function put(s3, bucket, key, body, { isPublic, gzip, cache }) {
	await s3.send(
		new PutObjectCommand({
			Bucket: bucket,
			Key: key,
			Body: body,
			ContentType: key.endsWith('.gz') ? 'application/gzip' : 'application/json',
			...(gzip ? { ContentEncoding: 'gzip' } : {}),
			ACL: isPublic ? 'public-read' : 'private',
			CacheControl: cache,
		}),
	);
}

async function publish() {
	const path = join(OUT, 'manifest.json');
	if (!existsSync(path)) throw new Error(`No ${path}: run scripts/geo/build-order-atlas.mjs first`);
	const manifest = JSON.parse(readFileSync(path, 'utf8'));
	const problems = publishProblems(manifest);
	if (problems.length) throw new Error(`not published, the build looks wrong: ${problems.join('; ')}`);
	const { s3, bucket } = client();
	const entries = Object.keys(manifest.files);
	let uploaded = 0;
	let sent = 0;
	for (let index = 0; index < entries.length; index += 8) {
		await Promise.all(
			entries.slice(index, index + 8).map(async (name) => {
				const object = objectFor(manifest.version, name);
				if (await exists(s3, bucket, object.key)) return;
				const raw = readFileSync(join(OUT, object.file));
				const body = object.compress ? gzipSync(raw, { level: 9 }) : raw;
				await put(s3, bucket, object.key, body, {
					isPublic: object.public,
					gzip: object.compress,
					cache: object.public
						? 'public, max-age=31536000, immutable'
						: 'private, max-age=31536000, immutable',
				});
				uploaded += 1;
				sent += body.length;
			}),
		);
	}
	const was = await current(s3, bucket);
	const text = `${JSON.stringify({ ...manifest, files: Object.fromEntries(Object.entries(manifest.files).map(([name, entry]) => [name, { ...entry, key: objectFor(manifest.version, name).key }])) }, null, '\t')}\n`;
	await put(s3, bucket, `${PREFIX}/manifests/${manifest.version}.json`, text, {
		isPublic: true,
		gzip: false,
		cache: 'public, max-age=31536000, immutable',
	});
	await put(s3, bucket, `${PREFIX}/manifest.json`, text, {
		isPublic: true,
		gzip: false,
		cache: 'public, max-age=300',
	});
	console.log(
		`${bucket}: ${entries.length} files, ${uploaded} uploaded (${(sent / 1e6).toFixed(1)} MB compressed); version ${manifest.version} is current (was ${was?.version ?? 'none'})`,
	);
}

async function check() {
	const { s3, bucket } = client();
	const manifest = await current(s3, bucket);
	if (!manifest) throw new Error(`${bucket}: nothing published yet`);
	const missing = [];
	for (const name of Object.keys(manifest.files))
		if (!(await exists(s3, bucket, objectFor(manifest.version, name).key))) missing.push(name);
	console.log(
		`${bucket}: version ${manifest.version}, ${Object.keys(manifest.files).length} files, ${missing.length} missing`,
	);
	if (missing.length) throw new Error(`missing: ${missing.slice(0, 10).join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	(process.argv.includes('--check') ? check() : publish()).catch((error) => {
		console.error(`order atlas upload failed: ${error.message}`);
		process.exitCode = 1;
	});
}
