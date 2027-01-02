import { importRefusal } from './import-trouble';

import type { BarWords } from './import-bars';
import type { FileImportView } from '@saha-textile/contracts';

/** What an import that waits for somebody, has stopped or has ended says of itself, in the bell and in the tray. */
export function importTells(file: FileImportView, words: BarWords): string {
	const { say, count, size } = words;
	const tell = (key: string, figures: Readonly<Record<string, string>> = {}) => say(`import_tell_${key}`, figures);
	const counted = (key: string, rows: number) => tell(rows === 1 ? `${key}_one` : key, { n: count(rows) });
	if (file.waiting?.for === 'room') return tell('disk', { size: size(file.waiting.missingBytes ?? 0) });
	switch (file.state) {
		case 'columns':
			return tell('columns');
		case 'placing':
			return file.open ? counted('answer', file.open) : tell('ready');
		case 'needs_you':
			return tell('refused', { reason: importRefusal(file, words) });
		case 'stopped':
			return say('import_stopped_failed', {});
		case 'brought_in':
			return counted('done', file.rows ?? 0);
		default:
			// Nobody went on with its upload for a day.
			return tell('left');
	}
}
