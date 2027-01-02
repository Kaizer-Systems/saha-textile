import { IPaginateModel } from './core.interface';

export type FaqScope = 'global' | 'category' | 'product' | 'mixed';

export interface IFaqModel extends IPaginateModel {
	data: IFaq[];
}

export interface IFaq {
	id: string;
	title: string;
	description: string;
	titleBn?: string;
	descriptionBn?: string;
	created_by_id: boolean;
	status: boolean;
	scope?: FaqScope;
	categoryIds?: string[];
	productIds?: string[];
	/** When it was last saved: a save of it names this copy. */
	updatedAt?: string;
	created_at?: string;
	updated_at?: string;
	deleted_at?: string;
}
