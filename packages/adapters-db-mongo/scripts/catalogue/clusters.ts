/**
 * C2: the catalogue's map uses the Schema Nebula's clusters (`docs/_data/instruments/schema-nebula.json`), so the two
 * maps group collections the same way. The Nebula leaves a few runtime collections off its map on purpose; the
 * catalogue lists every collection, so those are placed here, next to their nearest neighbours.
 */
export const RUNTIME_CLUSTERS: Readonly<Record<string, string>> = {
	authRateLimits: 'identity-access',
	pendingSignups: 'identity-access',
	pendingContactChanges: 'identity-access',
	pendingAccountMessages: 'identity-access',
	waitingMessages: 'governance-messaging',
	releaseMigrations: 'platform-sequencing',
	releaseMarkers: 'platform-sequencing',
	searchChecks: 'search-discovery',
	searchRequestLists: 'search-discovery',
	attributeChanges: 'catalog-taxonomy',
	storageReservations: 'content-seo-media',
	mailboxOutbox: 'governance-messaging',
	giftCardWrongCodes: 'commerce-fulfilment',
	insightOrderChanges: 'analytics-reporting',
	cashTurns: 'banking-cash',
	onceKeys: 'platform-sequencing',
	supplierBillKeys: 'inventory-procurement',
	supplierReturnNotes: 'inventory-procurement',
};

export type NebulaCluster = { id: string; label: string; summary: string };
export type NebulaCollection = { id: string; cluster: string; references?: string[] };
export type Nebula = { clusters: NebulaCluster[]; collections: NebulaCollection[] };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the parts of the Nebula file the catalogue uses, and says plainly when the file has a different shape. */
export function readNebula(raw: unknown): Nebula {
	if (!isRecord(raw) || !Array.isArray(raw.clusters) || !Array.isArray(raw.collections)) {
		throw new Error('schema-nebula.json has no clusters or collections list.');
	}
	const clusters = raw.clusters.filter(isRecord).map((cluster) => ({
		id: String(cluster.id),
		label: String(cluster.label),
		summary: String(cluster.summary ?? ''),
	}));
	const collections = raw.collections.filter(isRecord).map((collection) => ({
		id: String(collection.id),
		cluster: String(collection.cluster),
		references: Array.isArray(collection.references) ? collection.references.map(String) : [],
	}));
	return { clusters, collections };
}

/** The map cluster of each collection: the Nebula's first, then the runtime placements above. */
export function clusterLookup(nebula: Nebula): (collection: string) => string | undefined {
	const known = new Set(nebula.clusters.map((cluster) => cluster.id));
	const byCollection = new Map(nebula.collections.map((collection) => [collection.id, collection.cluster]));
	return (collection) => {
		const cluster = byCollection.get(collection) ?? RUNTIME_CLUSTERS[collection];
		return cluster && known.has(cluster) ? cluster : undefined;
	};
}
