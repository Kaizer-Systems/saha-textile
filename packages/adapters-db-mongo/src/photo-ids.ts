/**
 * The ids of the photos and files a record names, each once, wherever in it they stand: an id of Media begins with
 * `med_`. For what is stored free-form, where no path can name the place.
 */
export const photoIdsIn = (record: unknown): string[] => [
	...new Set([...JSON.stringify(record).matchAll(/"(med_[^"]+)"/g)].map(([, id]) => id as string)),
];
