import type {
	CountriesNotOfferedResponse,
	CountryNotOfferedRow,
	CountryNotOfferedWrite,
	CountryUse,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export type { CountriesNotOfferedResponse, CountryNotOfferedRow, CountryNotOfferedWrite, CountryUse };

/** Settings › Countries we don't offer (owner, 24 Dec 2026). Each change answers the whole page as stored after it. */
export abstract class CountriesNotOfferedGateway {
	abstract page(): Observable<CountriesNotOfferedResponse>;
	abstract add(write: CountryNotOfferedWrite): Observable<CountriesNotOfferedResponse>;
	/** Changes a row's note, or the country itself (`write.code` other than the row's). */
	abstract change(code: string, write: CountryNotOfferedWrite): Observable<CountriesNotOfferedResponse>;
	abstract remove(code: string): Observable<CountriesNotOfferedResponse>;
}
