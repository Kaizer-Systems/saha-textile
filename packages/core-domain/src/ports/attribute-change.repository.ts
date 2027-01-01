import type { ValueCorrection } from '../catalog/attribute-values';
import type { TransactionContext } from './transaction-manager.port';

/** A saved change of an attribute that its products have yet to follow. */
export interface AttributeChange {
	id: string;
	/** What was corrected besides the names, which are always taken from the attribute as it is now. */
	corrections: readonly ValueCorrection[];
	/** The last product that has followed, in id order; '' before the first. */
	after: string;
}

/**
 * The changes of attributes that products have yet to follow (`attributeChanges`). Each is written in the step that saves
 * the attribute, so it is there exactly when the save is. Those of one attribute are followed one after the other, in
 * the order they were saved.
 */
export interface AttributeChangeRepository {
	/** Writes a change down behind those of the same attribute that still wait. */
	ask(code: string, corrections: readonly ValueCorrection[], at: Date, context?: TransactionContext): Promise<void>;
	/** The attributes with a change waiting, the longest waiting first. */
	waiting(): Promise<string[]>;
	/** The change of this attribute to follow now, as stored in the running step; null when none waits. */
	first(code: string, context?: TransactionContext): Promise<AttributeChange | null>;
	/** Notes how far the products have come, in the step that wrote them. */
	moveOn(id: string, after: string, context?: TransactionContext): Promise<void>;
	/** Takes a change away that every product has followed. */
	end(id: string, context?: TransactionContext): Promise<void>;
	/** Takes away every change of an attribute that is being deleted. */
	endAll(code: string, context?: TransactionContext): Promise<void>;
}
