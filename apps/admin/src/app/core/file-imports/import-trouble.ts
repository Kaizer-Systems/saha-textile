import { importKind } from './import-kinds';

import type { BarWords } from './import-bars';
import type { FileImportView } from '@saha-textile/contracts';

/** The reasons whose words have a name of their own. */
const NAMED: Readonly<Record<string, string>> = {
	check_differs: 'import_differs',
	file_breaks_off: 'import_file_ends',
};
/** Nobody who brings a file in can put these right: the file and its rows stay, so that the cause can be found. */
const FOR_THE_DEVELOPER: readonly string[] = ['check_differs', 'file_changed', 'row_fails', 'rows_missing'];

const codeOf = ({ trouble }: Pick<FileImportView, 'trouble'>): string => trouble?.code ?? 'failed';

/** Why an import stopped, in a sentence, with the row where it is about one. */
export function importTrouble(file: Pick<FileImportView, 'trouble'>, { say, count }: BarWords): string {
	const code = codeOf(file);
	const row = file.trouble?.number ?? null;
	const key = `${NAMED[code] ?? `import_stopped_${code}`}${code === 'check_differs' && row === null ? '_whole' : ''}`;
	const sentence = say(key, { row: row === null ? '' : count(row) });
	// A reason this page has no words for: a server newer than the page.
	return sentence === key ? say('import_stopped_failed', {}) : sentence;
}

export const isForDeveloper = (file: Pick<FileImportView, 'trouble'>): boolean =>
	FOR_THE_DEVELOPER.includes(codeOf(file));

/** Why the last step was refused, in a sentence. */
export function importRefusal(file: FileImportView, { say }: BarWords): string {
	return say(importKind(file).refusals[codeOf(file)] ?? 'file_import_problem_failed', {});
}
