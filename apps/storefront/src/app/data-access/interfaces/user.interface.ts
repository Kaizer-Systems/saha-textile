import { IAttachment } from './attachment.interface';
import { ICountry } from './country.interface';
import { ICustomerAddress } from './customer.interface';
import { IPaymentDetails } from './payment-details.interface';
import { IPoint } from './point.interface';
import { IRole } from './role.interface';
import { IStates } from './state.interface';
import { IWallet } from './wallet.interface';

export interface IUser {
	id: number;
	name: string;
	email: string;
	phone: string;
	country_code: string;
	profile_image?: IAttachment;
	profile_image_id?: number;
	status: boolean;
	email_verified_at: string;
	payment_account: IPaymentDetails;
	role_id: number;
	role_name?: string;
	role?: IRole;
	address?: IUserAddress[];
	point?: IPoint;
	wallet?: IWallet;
	orders_count: number;
	is_approved: boolean;
	created_at?: string;
	updated_at?: string;
	deleted_at?: string;
}

export interface IUserAddress {
	id: number;
	/**
	 * The REAL server id (`adr_…`).
	 *
	 * `id` above is a numeric hash, because the ported templates and their `track` expressions
	 * type it as a number. That hash is display-only and must never be sent back — every write
	 * goes out with this one.
	 */
	address_id?: string;
	user_id: number;
	title: string;
	street: string;
	type: string;
	city: string;
	pincode: string | number;
	state_id: number;
	state: IStates;
	country: ICountry;
	country_code: number;
	phone: number;
	country_id: number;
	is_default: boolean;
	/**
	 * The address as the server answered it, part by part: what Edit fills its form from. The fields above are for
	 * drawing only (the street is two lines in one, the phone a number). Both are read from the same answer, and every
	 * write's answer replaces both.
	 */
	saved?: ICustomerAddress;
}
