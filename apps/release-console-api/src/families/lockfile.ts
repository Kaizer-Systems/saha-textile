import type { Behind, Outdated } from '@saha-textile/release-console-contracts';

const SECTIONS = new Set(['dependencies', 'devDependencies', 'optionalDependencies']);
/** A plain version: `1.2.3`, a pre-release after it, then pnpm's peer suffix `(react@19.0.0)` dropped. */
const VERSION = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/;

/**
 * Every package the repository's importers ask for in `pnpm-lock.yaml` (lockfile 9: `importers:` → a workspace →
 * `dependencies:` / `devDependencies:` / `optionalDependencies:` → the name → `version:`), with the versions pinned.
 * The workspace's own packages (`link:`), files and git sources are left out: no registry answers for them. Read by
 * indentation, as pnpm writes it, so no YAML reader is needed.
 */
export function lockedVersions(text: string): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	let inImporters = false;
	let inSection = false;
	let name: string | null = null;
	for (const line of text.split('\n')) {
		if (/^\S/.test(line)) {
			inImporters = line.startsWith('importers:');
			inSection = false;
			continue;
		}
		if (!inImporters) continue;
		const section = /^ {4}(\w+):\s*$/.exec(line);
		if (section) {
			inSection = SECTIONS.has(section[1] as string);
			name = null;
			continue;
		}
		if (/^ {2}\S/.test(line)) {
			inSection = false;
			continue;
		}
		if (!inSection) continue;
		const pkg = /^ {6}'?([^':\s][^']*?)'?:\s*$/.exec(line);
		if (pkg) {
			name = pkg[1] as string;
			continue;
		}
		const version = /^ {8}version:\s*(.+)$/.exec(line);
		if (!version || !name) continue;
		const v = VERSION.exec((version[1] as string).trim());
		if (!v) continue;
		const seen = out.get(name) ?? new Set<string>();
		seen.add(v[0]);
		out.set(name, seen);
	}
	return out;
}

type Parts = [number, number, number, string];
const parts = (v: string): Parts | null => {
	const m = VERSION.exec(v);
	return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ''] : null;
};
/** Negative when a is older than b. A pre-release comes before its release. */
function compare(a: Parts, b: Parts): number {
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] as number) - (b[i] as number);
	if (a[3] === b[3]) return 0;
	if (!a[3]) return 1;
	if (!b[3]) return -1;
	return a[3] < b[3] ? -1 : 1;
}

/** How far `current` is behind `latest`, as pnpm outdated colours it; null when it is not behind. */
export function behind(current: string, latest: string): Behind | null {
	const a = parts(current);
	const b = parts(latest);
	if (!a || !b || compare(a, b) >= 0) return null;
	if (a[0] !== b[0]) return 'major';
	return a[1] !== b[1] ? 'minor' : 'patch';
}

const ORDER: Behind[] = ['major', 'minor', 'patch'];

/**
 * The packages behind the registry: each name once, at its oldest pinned version, the furthest behind first, then by
 * name. A name the registry did not answer for is left out.
 */
export function outdatedOf(
	locked: Map<string, Set<string>>,
	latest: Map<string, string>,
	readAt: string,
	ref: string,
): Outdated {
	const packages: Outdated['packages'] = [];
	for (const [name, versions] of locked) {
		const newest = latest.get(name);
		if (!newest) continue;
		const oldest = [...versions].sort((x, y) => compare(parts(x) as Parts, parts(y) as Parts))[0] as string;
		const b = behind(oldest, newest);
		if (b) packages.push({ name, current: oldest, latest: newest, behind: b });
	}
	packages.sort((x, y) => ORDER.indexOf(x.behind) - ORDER.indexOf(y.behind) || x.name.localeCompare(y.name));
	return { readAt, ref, packages };
}
