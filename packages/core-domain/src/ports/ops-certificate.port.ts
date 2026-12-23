/**
 * The environment's public certificate (droplet brief round 3, F-CERT-ONCE): the edge that renewed it hands it over and
 * every other edge takes this copy, so Let's Encrypt is asked once per environment. Both files in base64; the key is
 * sealed at rest by the store and never logged.
 */
export interface OpsCertificatePair {
	readonly pem: string;
	readonly key: string;
}

export interface StoredOpsCertificate extends OpsCertificatePair {
	/** When it was handed over (ISO time). */
	readonly storedAt: string;
}

export interface OpsCertificateStore {
	/** The stored pair, or null when none was handed over or its key will not open. */
	get(name: string): Promise<StoredOpsCertificate | null>;
	put(name: string, certificate: OpsCertificatePair): Promise<StoredOpsCertificate>;
}
