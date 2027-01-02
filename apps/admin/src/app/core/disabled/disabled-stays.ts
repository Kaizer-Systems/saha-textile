import {
	DestroyRef,
	DOCUMENT,
	type EnvironmentProviders,
	inject,
	NgZone,
	provideEnvironmentInitializer,
	type Renderer2,
	RendererFactory2,
} from '@angular/core';

/** The two ways a field is closed, as its element names them: nothing to use, or only to read. */
type Closed = 'disabled' | 'readOnly';

/** Each of them by the name a template writes: a binding sets the element's property, plain HTML its attribute. */
const WRITTEN: ReadonlyMap<string, Closed> = new Map([
	['disabled', 'disabled'],
	['readOnly', 'readOnly'],
	['readonly', 'readOnly'],
]);

/**
 * A field the admin disabled, or shows only to read, stays so when somebody takes that out of the page with the
 * browser's tools.
 *
 * Angular writes `disabled` once and doesn't look again, so a field opened in that way could be typed in, and its form
 * took the value and sent it. Every element is drawn by a renderer, and here each renderer notes which elements the
 * admin itself closed. One that is opened by anything else is closed again before anybody can type in it, and a value
 * that a script sends to it in the same breath never reaches the form. The admin opens a field through the same
 * renderer, so that works at once, also in a pop-up or a list drawn later; no form has to do anything for it.
 *
 * It is a convenience, no protection: anybody can write a request by hand. What may be saved is the API's to decide, for
 * every field (docs/governance/engineering-standards.md).
 */
class DisabledStays {
	/** What the admin closed and has not opened since. */
	private readonly kept: Record<Closed, WeakSet<Element>> = { disabled: new WeakSet(), readOnly: new WeakSet() };
	private readonly watched = new WeakSet<Renderer2>();

	/** The renderer, telling what it closes and opens; one that is asked for again is the same one. */
	watch(renderer: Renderer2): Renderer2 {
		if (this.watched.has(renderer)) return renderer;
		this.watched.add(renderer);
		const { setProperty, setAttribute, removeAttribute } = renderer;
		const note = (element: Element, name: string, closed: boolean) => {
			const how = WRITTEN.get(name);
			if (!how) return;
			// A link has no such state: `disabled` on one only changes how it looks.
			if (closed && how in element) this.kept[how].add(element);
			else this.kept[how].delete(element);
		};
		// The note comes first: whoever hears of the change already finds what the admin wants.
		renderer.setProperty = (element, name, value) => {
			note(element, name, !!value);
			setProperty.call(renderer, element, name, value);
		};
		renderer.setAttribute = (element, name, value, namespace) => {
			note(element, name, true);
			setAttribute.call(renderer, element, name, value, namespace);
		};
		renderer.removeAttribute = (element, name, namespace) => {
			note(element, name, false);
			removeAttribute.call(renderer, element, name, namespace);
		};
		return renderer;
	}

	/** Closes again whatever was opened by anything but the admin. */
	readonly closeAgain = (changes: readonly Pick<MutationRecord, 'target' | 'attributeName'>[]): void => {
		for (const { target, attributeName } of changes) {
			const how = WRITTEN.get(`${attributeName}`) as Closed;
			const field = target as HTMLInputElement;
			if (!field[how] && this.kept[how].has(field)) field[how] = true;
		}
	};

	/**
	 * Stops what a script sends to a disabled field, to one in a disabled group of fields, or for a disabled row; and a
	 * value for a field that is only to read. Such a field is still clicked: a date box opens its calendar with it.
	 */
	readonly stop = (event: Event): void => {
		const at = event.target instanceof Element ? event.target.closest('button, input, select, textarea') : null;
		if (at && event.type !== 'click' && this.kept.readOnly.has(at)) return refuse(event);
		// In a list also the row that was chosen: it stands in the list, so the way up begins with it.
		const row = at instanceof HTMLSelectElement ? at.selectedOptions[0] : null;
		for (let held = row ?? at; held; held = held.parentElement)
			if (this.kept.disabled.has(held)) return refuse(event);
	};
}

const refuse = (event: Event): void => {
	event.preventDefault();
	event.stopImmediatePropagation();
};

/** One line in the app's providers, for every field of every screen (`DisabledStays`). */
export function provideDisabledStays(): EnvironmentProviders {
	return provideEnvironmentInitializer(() => {
		const stays = new DisabledStays();
		const factory = inject(RendererFactory2);
		const draw = factory.createRenderer;
		factory.createRenderer = (host, type) => stays.watch(draw.call(factory, host, type));

		const doc = inject(DOCUMENT);
		const end = new AbortController();
		const changes = new MutationObserver(stays.closeAgain);
		// Outside Angular: none of it changes what a screen shows, so no screen is checked again for it.
		inject(NgZone).runOutsideAngular(() => {
			changes.observe(doc, { subtree: true, attributeFilter: ['disabled', 'readonly'] });
			for (const type of ['input', 'change', 'click'])
				doc.addEventListener(type, stays.stop, { capture: true, signal: end.signal });
		});
		inject(DestroyRef).onDestroy(() => {
			changes.disconnect();
			end.abort();
		});
	});
}
