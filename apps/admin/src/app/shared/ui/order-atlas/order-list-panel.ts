/**
 * The panel that opens beside a number on the order globe and lists that place's orders, latest first, at a
 * fixed height that scrolls (owner, 2 Dec 2026: "a decently sized hover panel" whatever the count). It holds
 * no map code and no words of its own: every word comes from `labels`, every number and date from `format`.
 *
 *   const panel = new OrderListPanel(host, { labels, format, onOpen(row), onOpenAll(place) });
 *   panel.show(anchorRect, place, ordersPromise, { anchorEl, rangeLabel });
 *   panel.hide();
 */

/** One order as a list shows it. */
export interface AtlasOrderRow {
	id: string;
	no: string;
	/** ISO date-time. */
	when: string;
	who: string;
	amount: number;
	status: string;
}

export interface AtlasOrders {
	total: number;
	rows: AtlasOrderRow[];
}

/** The panel's words, with `{placeholders}`. */
export interface PanelLabels {
	ordersIn: string;
	panelSub: string;
	latestOf: string;
	allShown: string;
	openAll: string;
	loading: string;
	empty: string;
	rowAria: string;
}

export interface AtlasFormat {
	count(value: number): string;
	amount(value: number): string;
	when(iso: string): string;
	day(iso: string): string;
}

/** The place a panel shows. */
export interface PanelPlace {
	id: string;
	name: string;
	count: number;
}

export interface PanelOptions {
	labels: PanelLabels;
	format: AtlasFormat;
	onOpen?: (row: AtlasOrderRow) => void;
	onOpenAll?: (place: PanelPlace) => void;
	/** The place is the one shown: the panel closes and Tab leaves only while it is open. */
	onClose?: (place: PanelPlace, how: { returnFocus: boolean }) => void;
	onTabOut?: (direction: 'back' | 'forward', place: PanelPlace) => void;
	maxHeight?: number;
	width?: number;
}

let panelCount = 0;

/** Fills `{placeholders}` in a label. */
export const fill = (text: string, values: Record<string, string | number> = {}): string =>
	text.replace(/\{(\w+)\}/g, (_, key: string) => (values[key] === undefined ? '' : String(values[key])));

/** An element with a class and its text. */
export const el = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = '',
	text?: string,
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
};

export class OrderListPanel {
	readonly el: HTMLDivElement;
	place: PanelPlace | null = null;
	private readonly titleEl: HTMLElement;
	private readonly subEl: HTMLElement;
	private readonly listEl: HTMLUListElement;
	private readonly footNote: HTMLElement;
	readonly allBtn: HTMLButtonElement;
	private readonly maxHeight: number;
	private readonly width: number;
	private anchorEl: Element | null = null;
	private anchorRect: DOMRect | null = null;
	private hideTimer: ReturnType<typeof setTimeout> | undefined;
	private request = 0;
	private readonly onDocKey = (event: KeyboardEvent) => {
		if (event.key === 'Escape' && this.open) this.hide({ returnFocus: this.el.contains(document.activeElement) });
	};

	constructor(
		private readonly host: HTMLElement,
		private readonly options: PanelOptions,
	) {
		this.maxHeight = options.maxHeight ?? 300;
		this.width = options.width ?? 320;
		panelCount += 1;
		const id = `ins-globe-panel-${panelCount}`;
		this.el = el('div', 'ins-globe-tip');
		this.el.id = id;
		this.el.hidden = true;
		this.el.setAttribute('role', 'dialog');
		this.el.setAttribute('aria-modal', 'false');
		this.el.setAttribute('aria-labelledby', `${id}-title`);
		const head = el('div', 'ins-globe-tip-head');
		this.titleEl = el('b');
		this.titleEl.id = `${id}-title`;
		this.subEl = el('span');
		head.append(this.titleEl, this.subEl);
		this.listEl = el('ul', 'ins-globe-tip-list');
		this.listEl.setAttribute('role', 'list');
		const foot = el('div', 'ins-globe-tip-foot');
		this.footNote = el('span');
		this.allBtn = el('button', 'ins-globe-tip-all');
		this.allBtn.type = 'button';
		this.allBtn.addEventListener('click', () => {
			if (this.place) this.options.onOpenAll?.(this.place);
		});
		foot.append(this.footNote, this.allBtn);
		this.el.append(head, this.listEl, foot);
		host.append(this.el);
		this.el.addEventListener('pointerenter', () => this.cancelHide());
		this.el.addEventListener('pointerleave', () => this.scheduleHide());
		this.el.addEventListener('keydown', (event) => this.onKey(event));
		this.el.addEventListener('focusout', (event) => {
			const next = event.relatedTarget as Node | null;
			if (!(next && this.el.contains(next)) && !this.anchorHolds(next)) this.scheduleHide();
		});
		document.addEventListener('keydown', this.onDocKey);
	}

	get open(): boolean {
		return !this.el.hidden;
	}

	/** The element that opened the panel keeps it open while it holds focus. */
	anchorHolds(node: Node | null): boolean {
		return Boolean(node && this.anchorEl && (node === this.anchorEl || this.anchorEl.contains(node)));
	}

	/** Opens the panel beside `anchorRect` (viewport coordinates) and fills it when the orders arrive. */
	show(
		anchorRect: DOMRect,
		place: PanelPlace,
		data: Promise<AtlasOrders>,
		extra: { anchorEl?: Element; rangeLabel?: string } = {},
	): void {
		this.cancelHide();
		this.place = place;
		this.anchorEl = extra.anchorEl ?? null;
		this.anchorRect = anchorRect;
		const request = ++this.request;
		const { labels, format } = this.options;
		this.titleEl.textContent = place.name;
		this.subEl.textContent = fill(labels.panelSub, {
			count: format.count(place.count),
			range: extra.rangeLabel ?? '',
		});
		this.listEl.setAttribute('aria-label', fill(labels.ordersIn, { name: place.name }));
		this.allBtn.textContent = fill(labels.openAll, { total: format.count(place.count) });
		this.footNote.textContent = '';
		this.listEl.replaceChildren(el('li', 'ins-globe-tip-note', labels.loading));
		this.el.hidden = false;
		this.position();
		void data.then(
			(result) => {
				if (request !== this.request || !this.open) return;
				this.fillRows(result);
				this.position();
			},
			() => {
				if (request === this.request && this.open)
					this.listEl.replaceChildren(el('li', 'ins-globe-tip-note', labels.empty));
			},
		);
	}

	private fillRows({ total, rows }: AtlasOrders): void {
		const { labels, format } = this.options;
		this.listEl.replaceChildren();
		if (!rows.length) this.listEl.append(el('li', 'ins-globe-tip-note', labels.empty));
		for (const row of rows) {
			const item = el('li');
			const button = el('button', 'ins-globe-tip-row');
			button.type = 'button';
			const when = format.when(row.when);
			const amount = format.amount(row.amount);
			button.setAttribute(
				'aria-label',
				fill(labels.rowAria, { no: row.no, who: row.who, amount, when, status: row.status }),
			);
			button.append(
				el('span', 'no', row.no),
				el('span', 'amt', amount),
				el('span', 'who', row.who),
				el('span', 'st', `${when} · ${row.status}`),
			);
			button.addEventListener('click', () => this.options.onOpen?.(row));
			item.append(button);
			this.listEl.append(item);
		}
		this.footNote.textContent =
			total > rows.length
				? fill(labels.latestOf, { shown: format.count(rows.length), total: format.count(total) })
				: fill(labels.allShown, { total: format.count(total) });
		this.allBtn.textContent = fill(labels.openAll, { total: format.count(total) });
		this.listEl.scrollTop = 0;
	}

	/** Keeps the panel inside the host: beside the anchor when it fits, else below or above it. */
	position(anchorRect: DOMRect | null = this.anchorRect): void {
		if (!anchorRect || !this.open) return;
		const box = this.host.getBoundingClientRect();
		const gap = 10;
		const margin = 8;
		const width = Math.min(this.width, box.width - margin * 2);
		this.el.style.width = `${width}px`;
		this.el.style.maxHeight = `${Math.min(this.maxHeight, box.height - margin * 2)}px`;
		const a = {
			left: anchorRect.left - box.left,
			right: anchorRect.right - box.left,
			top: anchorRect.top - box.top,
			bottom: anchorRect.bottom - box.top,
		};
		const height = this.el.offsetHeight;
		const middle = (a.top + a.bottom) / 2;
		let left: number;
		let top: number;
		if (a.right + gap + width <= box.width - margin) {
			left = a.right + gap;
			top = middle - height / 2;
		} else if (a.left - gap - width >= margin) {
			left = a.left - gap - width;
			top = middle - height / 2;
		} else {
			left = (a.left + a.right) / 2 - width / 2;
			top = a.bottom + gap + height <= box.height - margin ? a.bottom + gap : a.top - gap - height;
		}
		left = Math.max(margin, Math.min(left, box.width - width - margin));
		top = Math.max(margin, Math.min(top, box.height - height - margin));
		this.el.style.left = `${Math.round(left)}px`;
		this.el.style.top = `${Math.round(top)}px`;
	}

	focusFirst(): void {
		(this.el.querySelector<HTMLElement>('.ins-globe-tip-row') ?? this.allBtn).focus();
	}

	private onKey(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			this.hide({ returnFocus: true });
			return;
		}
		const rows = [...this.el.querySelectorAll<HTMLElement>('.ins-globe-tip-row')];
		const at = rows.indexOf(document.activeElement as HTMLElement);
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			if (!rows.length) return;
			event.preventDefault();
			const step = event.key === 'ArrowDown' ? 1 : -1;
			const next = at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + step));
			(rows[next] as HTMLElement).focus();
			return;
		}
		if (event.key !== 'Tab') return;
		if (event.shiftKey && (at === 0 || (!rows.length && document.activeElement === this.allBtn))) {
			event.preventDefault();
			this.options.onTabOut?.('back', this.place as PanelPlace);
		} else if (!event.shiftKey && document.activeElement === this.allBtn) {
			event.preventDefault();
			this.options.onTabOut?.('forward', this.place as PanelPlace);
		}
	}

	scheduleHide(delay = 220): void {
		clearTimeout(this.hideTimer);
		this.hideTimer = setTimeout(() => {
			const active = document.activeElement;
			if (this.el.matches(':hover') || this.el.contains(active) || this.anchorHolds(active)) return;
			this.hide();
		}, delay);
	}

	cancelHide(): void {
		clearTimeout(this.hideTimer);
	}

	hide({ returnFocus = false }: { returnFocus?: boolean } = {}): void {
		clearTimeout(this.hideTimer);
		if (!this.open) return;
		const place = this.place as PanelPlace;
		this.el.hidden = true;
		this.request += 1;
		this.options.onClose?.(place, { returnFocus });
		this.place = null;
		this.anchorEl = null;
	}

	destroy(): void {
		clearTimeout(this.hideTimer);
		document.removeEventListener('keydown', this.onDocKey);
		this.el.remove();
	}
}
