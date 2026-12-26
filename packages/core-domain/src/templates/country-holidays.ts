import type { CountryHoliday } from '@saha-textile/contracts';

/** One country's list: its source, and each date with its name; `expected`: it depends on the moon and may move a day. */
interface HolidayList {
	country: string;
	source: string;
	dates: readonly (readonly [date: string, name: string, expected?: 'expected'])[];
}

/**
 * The public holidays of the countries whose offer SMS hours allow nothing on them, from 25 Dec 2026 to the end of 2027
 * (owner, 24 Dec 2026, "SMS countries and offer hours" approved: "from a standard holiday list for each country,
 * refreshed every year as data"). Read on 24 Dec 2026 from each list's source; no date is worked out by the code. The
 * dates of Eid, Arafat Day, the Islamic New Year and the Prophet's birthday are announced after the moon is sighted, so
 * they are marked as expected.
 *
 * Dated rule data, part of the starting set copied into `countryHolidays` (a country's year with any date stored is left
 * alone). The lists of 2028 are entered as data when they are published; Settings › Offer SMS hours says which country
 * has none for a coming year.
 */
const HOLIDAY_LISTS: readonly HolidayList[] = [
	{
		country: 'US',
		source: 'U.S. Office of Personnel Management, Federal Holidays, lists for 2026, 2027 and 2028 (undated page; read 2026-12-24) https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/; the holiday itself, where it falls on a weekend, by 5 U.S.C. 6103(a) https://www.law.cornell.edu/uscode/text/5/6103',
		dates: [
			['2026-12-25', 'Christmas Day'],
			['2027-01-01', "New Year's Day"],
			['2027-01-18', 'Birthday of Martin Luther King, Jr.'],
			['2027-02-15', "Washington's Birthday (Presidents' Day)"],
			['2027-05-31', 'Memorial Day'],
			['2027-06-18', 'Juneteenth National Independence Day (observed)'],
			['2027-06-19', 'Juneteenth National Independence Day'],
			['2027-07-04', 'Independence Day'],
			['2027-07-05', 'Independence Day (observed)'],
			['2027-09-06', 'Labor Day'],
			['2027-10-11', 'Columbus Day'],
			['2027-11-11', 'Veterans Day'],
			['2027-11-25', 'Thanksgiving Day'],
			['2027-12-24', 'Christmas Day (observed)'],
			['2027-12-25', 'Christmas Day'],
			['2027-12-31', "New Year's Day 2028 (observed)"],
		],
	},
	{
		country: 'FR',
		source: 'Service-Public.fr (French government), sheet F2405, public holidays of 2026 and 2027 (read 2026-12-24) https://www.service-public.gouv.fr/particuliers/vosdroits/F2405; Public holidays in 2027, updated 2026-09-21 https://www.service-public.gouv.fr/particuliers/actualites/A19019. Metropolitan France, without the two extra days of Alsace-Moselle.',
		dates: [
			['2026-12-25', 'Christmas Day'],
			['2027-01-01', "New Year's Day"],
			['2027-03-29', 'Easter Monday'],
			['2027-05-01', 'Labour Day'],
			['2027-05-06', 'Ascension Day'],
			['2027-05-08', 'Victory in Europe Day 1945'],
			['2027-05-17', 'Whit Monday'],
			['2027-07-14', 'Bastille Day (National Day)'],
			['2027-08-15', 'Assumption Day'],
			['2027-11-01', "All Saints' Day"],
			['2027-11-11', 'Armistice Day 1918'],
			['2027-12-25', 'Christmas Day'],
		],
	},
	{
		country: 'BR',
		source: 'Portaria MGI 11.460 of 29 December 2025 (Diário Oficial da União, 30 December 2025), the national holidays of 2026, applied to 2027 by the holiday laws (Lei 662/1949, Lei 6.802/1980, Lei 14.759/2023; Good Friday from Easter, 28 March 2027); read 2026-12-24 https://files.cercomp.ufg.br/weby/up/67/o/Portaria_MGI_N%C2%BA_11.460_2025.pdf. The Portaria for 2027 was not published yet on 21 December 2026.',
		dates: [
			['2026-12-25', 'Christmas Day'],
			['2027-01-01', "New Year's Day (Universal Fraternization)"],
			['2027-03-26', 'Good Friday'],
			['2027-04-21', 'Tiradentes Day'],
			['2027-05-01', 'Labour Day'],
			['2027-09-07', 'Independence Day'],
			['2027-10-12', 'Our Lady of Aparecida'],
			['2027-11-02', "All Souls' Day"],
			['2027-11-15', 'Proclamation of the Republic'],
			['2027-11-20', 'Zumbi and Black Consciousness Day'],
			['2027-12-25', 'Christmas Day'],
		],
	},
	{
		country: 'CO',
		source: 'Ley 51 de 1983 (Ley Emiliani) on the Cancillería de Colombia site, dates worked out by its next-Monday rule and Easter (28 March 2027); read 2026-12-24 https://cancilleria.gov.co/sites/default/files/Normograma/docs/ley_0051_1983.htm. 12 July 2027: Ley 2578 of 2026, read in the press; a court challenge was open in July 2026.',
		dates: [
			['2026-12-25', 'Christmas Day'],
			['2027-01-01', "New Year's Day"],
			['2027-01-11', 'Epiphany (moved to Monday)'],
			['2027-03-22', "Saint Joseph's Day (moved to Monday)"],
			['2027-03-25', 'Maundy Thursday'],
			['2027-03-26', 'Good Friday'],
			['2027-05-01', 'Labour Day'],
			['2027-05-10', 'Ascension Day (moved to Monday)'],
			['2027-05-31', 'Corpus Christi (moved to Monday)'],
			['2027-06-07', 'Sacred Heart of Jesus (moved to Monday)'],
			['2027-07-05', 'Saint Peter and Saint Paul (moved to Monday)'],
			['2027-07-12', 'Our Lady of the Rosary of Chiquinquirá (moved to Monday)'],
			['2027-07-20', 'Independence Day'],
			['2027-08-07', 'Battle of Boyacá'],
			['2027-08-16', 'Assumption Day (moved to Monday)'],
			['2027-10-18', 'Ethnic and Cultural Diversity Day (moved to Monday)'],
			['2027-11-01', "All Saints' Day"],
			['2027-11-15', 'Independence of Cartagena (moved to Monday)'],
			['2027-12-08', 'Immaculate Conception'],
			['2027-12-25', 'Christmas Day'],
		],
	},
	{
		country: 'ZA',
		source: 'South African Government, Public holidays, lists for 2026 and 2027 (undated page; read 2026-12-24) https://www.gov.za/about-sa/public-holidays; 27 December 2027 by section 2(1) of the Public Holidays Act 36 of 1994, because the 26th is a Sunday.',
		dates: [
			['2026-12-25', 'Christmas Day'],
			['2026-12-26', 'Day of Goodwill'],
			['2027-01-01', "New Year's Day"],
			['2027-03-21', 'Human Rights Day'],
			['2027-03-22', 'Human Rights Day (observed)'],
			['2027-03-26', 'Good Friday'],
			['2027-03-29', 'Family Day'],
			['2027-04-27', 'Freedom Day'],
			['2027-05-01', "Workers' Day"],
			['2027-06-16', 'Youth Day'],
			['2027-08-09', "National Women's Day"],
			['2027-09-24', 'Heritage Day'],
			['2027-12-16', 'Day of Reconciliation'],
			['2027-12-25', 'Christmas Day'],
			['2027-12-26', 'Day of Goodwill'],
			['2027-12-27', 'Day of Goodwill (observed)'],
		],
	},
	{
		country: 'EG',
		source: "Prime Minister's Decision 1193 of 2018, as printed by Mubasher (2018-07-02; read 2026-12-24; no government page opened) https://www.mubasher.info/news/3307532/%D9%82%D8%B1%D8%A7%D8%B1-%D9%85%D9%86-%D8%A7%D9%84%D9%88%D8%B2%D8%B1%D8%A7%D8%A1-%D8%A7%D9%84%D9%85%D8%B5%D8%B1%D9%8A-%D8%A8%D9%85%D9%88%D8%A7%D8%B9%D9%8A%D8%AF-%D8%A7%D9%84%D8%A5%D8%AC%D8%A7%D8%B2%D8%A7%D8%AA-%D9%88%D8%A7%D9%84%D8%B9%D8%B7%D9%84%D8%A7%D8%AA-%D8%A7%D9%84%D8%B1%D8%B3%D9%85%D9%8A%D8%A9-%D9%88%D8%A7%D9%84%D8%A3%D8%B6%D8%AD%D9%89-3%D8%A3%D9%8A%D8%A7%D9%85-%D9%81%D9%82%D8%B7/; moon dates: Umm al-Qura calendar",
		dates: [
			['2027-01-07', 'Coptic Christmas'],
			['2027-01-25', '25 January Revolution and Police Day'],
			['2027-03-08', 'Eve of Eid al-Fitr', 'expected'],
			['2027-03-09', 'Eid al-Fitr, day 1', 'expected'],
			['2027-03-10', 'Eid al-Fitr, day 2', 'expected'],
			['2027-03-11', 'Eid al-Fitr, day 3', 'expected'],
			['2027-04-25', 'Sinai Liberation Day'],
			['2027-05-01', 'Labour Day'],
			['2027-05-03', 'Sham El-Nessim (Spring Festival)'],
			['2027-05-15', 'Arafat Day', 'expected'],
			['2027-05-16', 'Eid al-Adha, day 1', 'expected'],
			['2027-05-17', 'Eid al-Adha, day 2', 'expected'],
			['2027-05-18', 'Eid al-Adha, day 3', 'expected'],
			['2027-05-19', 'Eid al-Adha, day 4', 'expected'],
			['2027-06-06', 'Islamic New Year 1449', 'expected'],
			['2027-06-30', '30 June Revolution'],
			['2027-07-23', '23 July Revolution'],
			['2027-08-14', "Prophet Muhammad's Birthday", 'expected'],
			['2027-10-06', 'Armed Forces Day'],
		],
	},
	{
		country: 'QA',
		source: 'Amiri Decision 57 of 2025 as printed in Al Raya (2025-12-18; read 2026-12-24; the Official Gazette pages did not open) https://epaper.raya.com/article?article=78523&date=2025-12-18&page=48; Eid dates of 2027 by the Umm al-Qura calendar. The Amiri Diwan announces each Eid a few days before.',
		dates: [
			['2027-02-09', 'National Sports Day'],
			['2027-03-07', 'Eid al-Fitr holiday (28 Ramadan)', 'expected'],
			['2027-03-08', 'Eid al-Fitr holiday (29 Ramadan)', 'expected'],
			['2027-03-09', 'Eid al-Fitr (1 Shawwal)', 'expected'],
			['2027-03-10', 'Eid al-Fitr holiday (2 Shawwal)', 'expected'],
			['2027-03-11', 'Eid al-Fitr holiday (3 Shawwal)', 'expected'],
			['2027-03-12', 'Eid al-Fitr holiday (4 Shawwal)', 'expected'],
			['2027-05-15', 'Arafat Day (9 Dhu al-Hijjah)', 'expected'],
			['2027-05-16', 'Eid al-Adha (10 Dhu al-Hijjah)', 'expected'],
			['2027-05-17', 'Eid al-Adha holiday (11 Dhu al-Hijjah)', 'expected'],
			['2027-05-18', 'Eid al-Adha holiday (12 Dhu al-Hijjah)', 'expected'],
			['2027-05-19', 'Eid al-Adha holiday (13 Dhu al-Hijjah)', 'expected'],
			['2027-12-18', 'Qatar National Day'],
		],
	},
	{
		country: 'JO',
		source: 'Amman Stock Exchange, official holidays of 2026 and 2027 (Arabic page; read 2026-12-24) https://www.exchange.jo/ar/print/pdf/node/43. The Prime Minister confirms each holiday by a communiqué shortly before it.',
		dates: [
			['2026-12-25', 'Christmas Day'],
			['2027-01-01', "New Year's Day"],
			['2027-03-09', 'Eid al-Fitr, day 1', 'expected'],
			['2027-03-10', 'Eid al-Fitr, day 2', 'expected'],
			['2027-03-11', 'Eid al-Fitr, day 3', 'expected'],
			['2027-03-12', 'Eid al-Fitr, day 4', 'expected'],
			['2027-05-01', 'Labour Day'],
			['2027-05-15', 'Arafat Day', 'expected'],
			['2027-05-16', 'Eid al-Adha, day 1', 'expected'],
			['2027-05-17', 'Eid al-Adha, day 2', 'expected'],
			['2027-05-18', 'Eid al-Adha, day 3', 'expected'],
			['2027-05-19', 'Eid al-Adha, day 4', 'expected'],
			['2027-05-25', 'Independence Day'],
			['2027-06-06', 'Islamic New Year 1449', 'expected'],
			['2027-08-14', "Prophet Muhammad's Birthday", 'expected'],
			['2027-12-25', 'Christmas Day'],
		],
	},
];

export const COUNTRY_HOLIDAYS: readonly CountryHoliday[] = HOLIDAY_LISTS.flatMap((list) =>
	list.dates.map(([date, name, expected]) => ({
		country: list.country,
		date,
		name,
		source: list.source,
		expected: expected === 'expected',
	})),
);
