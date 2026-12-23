export { SpacesStorageAdapter } from './spaces-storage.adapter.js';
export { SpacesStorageError, type SpacesObjectAcl, type SpacesStorageConfig } from './types.js';
export {
	assertValidStorageKey,
	assertWritableStorageKey,
	encodeStorageKeyForUrl,
	PERMANENT_PREFIXES,
} from './storage-key.js';
