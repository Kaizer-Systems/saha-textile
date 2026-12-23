import type { GhcrImages } from '@saha-textile/release-console-contracts';

import { packagesOf } from '../code/github-code.js';
import { VendorError, arr, num, rec, str } from '../vendors/http.js';

const API = 'https://api.github.com';
const REGISTRY = 'https://ghcr.io';
const MANIFESTS = [
	'application/vnd.oci.image.index.v1+json',
	'application/vnd.oci.image.manifest.v1+json',
	'application/vnd.docker.distribution.manifest.list.v2+json',
	'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

/** A JSON GET; null when it does not answer 200. */
async function json(url: string, headers: Record<string, string>): Promise<Record<string, unknown> | null> {
	const res = await fetch(url, {
		headers: { 'user-agent': 'release-console', ...headers },
		signal: AbortSignal.timeout(15_000),
	});
	if (!res.ok) return null;
	return rec(await res.json().catch(() => null));
}

/** An image's size as GHCR keeps it: its config and layers, compressed (the linux/amd64 one of a multi-platform image). */
export async function imageBytes(owner: string, name: string, digest: string, key: string): Promise<number | null> {
	const token = await json(`${REGISTRY}/token?service=ghcr.io&scope=repository:${owner}/${name}:pull`, {
		authorization: `Basic ${Buffer.from(`release-console:${key}`).toString('base64')}`,
	});
	const bearer = str(token?.['token']);
	if (!bearer) return null;
	const manifest = (ref: string) =>
		json(`${REGISTRY}/v2/${owner}/${name}/manifests/${ref}`, {
			authorization: `Bearer ${bearer}`,
			accept: MANIFESTS,
		});
	let m = await manifest(digest);
	const list = arr(m?.['manifests']).map(rec);
	if (list.length) {
		const pick =
			list.find(
				(x) => str(rec(x['platform'])['os']) === 'linux' && str(rec(x['platform'])['architecture']) === 'amd64',
			) ?? (list[0] as Record<string, unknown>);
		m = await manifest(str(pick['digest']));
	}
	if (!m) return null;
	const layers = arr(m['layers']).map(rec);
	if (!layers.length) return null;
	return num(rec(m['config'])['size']) + layers.reduce((a, l) => a + num(l['size']), 0);
}

/**
 * The repository's container images on GHCR (round of 7 Dec, G-04), with the GitHub sign-in's read:packages right:
 * each package's newest version, its first tag, its digest and its size. Packages the sign-in cannot list say why
 * (packagesOf's words); a size GHCR would not give is null.
 */
export async function ghcrImages(repository: string, key: string): Promise<GhcrImages> {
	const owner = repository.slice(0, repository.indexOf('/'));
	const { packages } = await packagesOf(repository, key);
	const versions = async (pkg: string) => {
		for (const kind of ['orgs', 'users']) {
			const res = await fetch(
				`${API}/${kind}/${owner}/packages/container/${encodeURIComponent(pkg)}/versions?per_page=1`,
				{
					headers: {
						authorization: `Bearer ${key}`,
						accept: 'application/vnd.github+json',
						'user-agent': 'release-console',
					},
					signal: AbortSignal.timeout(15_000),
				},
			);
			if (res.status === 404) continue;
			if (!res.ok) throw new VendorError(`GitHub answered ${res.status} for ${pkg}'s versions.`, res.status);
			return arr(await res.json()).map(rec)[0] ?? null;
		}
		return null;
	};
	const images = await Promise.all(
		packages.map(async (p) => {
			const v = await versions(p.name);
			const digest = str(v?.['name']);
			const tags = arr(rec(rec(v?.['metadata'])['container'])['tags']).map((t) => str(t));
			return {
				name: p.name,
				tag: tags.find((t) => t !== 'latest') ?? tags[0] ?? null,
				digest,
				bytes: digest ? await imageBytes(owner, p.name, digest, key).catch(() => null) : null,
				updatedAt: str(v?.['updated_at']) || p.updatedAt,
				url: str(v?.['html_url']) || p.url,
			};
		}),
	);
	return { images };
}
