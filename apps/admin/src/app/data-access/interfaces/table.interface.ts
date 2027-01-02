/**
 * What a column holds: its `holds-*` class in assets/scss/components/_table.scss gives it its least and its most width,
 * and whether it may take a second line.
 */
export type TableColumnKind =
	| 'pick'
	| 'picture'
	| 'actions'
	| 'count'
	| 'entry'
	| 'date'
	| 'moment'
	| 'money'
	| 'number'
	| 'pill'
	| 'label'
	| 'name'
	| 'person'
	| 'text'
	| 'choice';

export interface ITableConfig<T extends IBaseRow = IBaseRow> {
	columns?: ITableColumn[];
	rowActions?: ITableAction[];
	data?: T[];
	total?: number;
	permission?: string | string[];
	/** Extra buttons beside Delete while rows are ticked; each asks through the confirmation modal. */
	bulkActions?: ITableBulkAction[];
	/** How a ticked row shows in the chips and the picked list. Left out: its name or title. */
	pickView?: (row: T) => ITablePickView;
	/** The most rows one bulk action takes; past it the bar asks to act in two goes. */
	maxPicks?: number;
	/** False hides the table's own bulk Delete, for a page whose own bulk actions include it. */
	bulkDelete?: boolean;
	/**
	 * Narrower gaps between the columns (Bootstrap's `table-sm`), for a list of many short columns that would otherwise
	 * scroll sideways on a desktop screen.
	 */
	compact?: boolean;
}

/** A ticked row as the selection chips and the picked list show it. */
export interface ITablePickView {
	title: string;
	image?: string | null;
	/** A short line under the title in the list, e.g. "ST-SEM-3001 · ₹2,500". */
	detail?: string;
	/** A translation key, shown as a status pill. */
	status?: string;
	/** The pill's class: one of the admin's `status-*` pills. */
	statusClass?: string;
}

/** A button that acts on every ticked row. It is emitted with the ticked ids as `data`. */
export interface ITableBulkAction {
	/** A translation key. */
	label: string;
	actionToPerform: string;
	icon: string;
	permission?: string;
	/** Listed under "More" instead of in the bar. */
	more?: boolean;
	/** Drawn in the danger colour in a menu. */
	danger?: boolean;
	/** Emitted at once: the page asks its own question instead of the table's confirmation. */
	direct?: boolean;
}
export interface IBaseRow {
	id: number | string;
	/** `danger`: the row is drawn red (Bootstrap `table-danger`), e.g. an order waiting for its invoice address. */
	rowTone?: 'danger';
	/** `'1'` on the theme's built-in rows, which cannot be ticked or deleted. */
	system_reserve?: string | number;
	/** Set by the table while the row's box is ticked. */
	isChecked?: boolean;
}

export interface ITableColumn {
	title?: string | undefined;
	dataField?: string;
	key?: string;
	sortable?: boolean;
	sort_direction?: string;
	type?: string;
	canAllow?: string[];
	date_format?: string;
	class?: string;
	placeholder?: string;
	/** Numbers sit right-aligned on one line (quantities, money). */
	align?: 'end';
	/** What the column holds, which decides its width. */
	holds: TableColumnKind;
	/**
	 * The page builds this column's cells as markup (`pill`, `nameLines`, a line under a number) from words it has escaped;
	 * the table cleans them before it shows them. Left out, the cell's words show exactly as they were typed.
	 */
	html?: true;
	/** The cell is a link that emits this action with the row, instead of opening the row ("6 products" on a tag). */
	action?: string;
	/** A `switch` column: the row field holding a translation key shown as a pill beside it. */
	labelField?: string;
	/** A `switch` column: the row field holding that pill's `status-*` class. */
	labelClassField?: string;
	/** A `switch` column: the row field that, when true, locks the switch. */
	lockField?: string;
}

export interface ITableAction {
	label: string;
	actionToPerform: string;
	icon: string;
	permission?: string | string[];
	/**
	 * Shown ONLY on rows whose `status` is `deleted` (a recycle-bin action such as Restore).
	 * Every other action keeps its old behaviour of being hidden on deleted rows.
	 */
	deletedRows?: boolean;
	/** Asks through the table's existing confirmation modal before the action is emitted. */
	confirm?: boolean;
	/** Shown only on rows whose `status` is one of these, for example Delete on drafts only. */
	rowStatuses?: string[];
}

/**
 * A table or modal action as a screen receives it. What `data` holds depends on the action: the row for a row button,
 * the ticked ids for a bulk action, or what the screen passed when it opened the modal; the screen that named the
 * action knows which, and says so where it reads it.
 */
export interface ITableClickedAction {
	actionToPerform?: string;
	data?: unknown;
	/** The new value of a switch or a field changed in the row. */
	value?: unknown;
}
