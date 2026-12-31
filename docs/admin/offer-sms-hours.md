---
title: Offer SMS hours
wide: true
description: Settings › Offer SMS hours, the dated rows that decide when promotional SMS may reach each country, how a change is made, public holidays, the daily limit a number, and the box that says when offer SMS go to a country on a day.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-26'
search_keywords: offer sms promotional hours country time zone daylight saving public holidays ramadan kosovo daily limit trai dlt sending window
source_of_truth:
    - apps/admin/src/app/features/setting/offer-sms-hours
    - apps/admin/src/app/core/offer-sms-hours/offer-sms-hours.gateway.ts
    - apps/api/src/events/admin-offer-sms-hours.controller.ts
    - apps/api/src/events/offer-sms-hours.service.ts
    - packages/contracts/src/promotional-sms-hours.ts
    - packages/core-domain/src/consent/offer-sms-hours.ts
    - packages/core-domain/src/templates/promotional-hours.ts
    - packages/core-domain/src/templates/promotional-hours-by-country.ts
    - packages/core-domain/src/templates/country-holidays.ts
---

# Offer SMS hours

Settings › Offer SMS hours (`/setting/offer-sms-hours`) shows and changes when offer SMS (sales and new collections) may reach a mobile, by the country of its number. The page works on the rows the send itself reads, so what it shows is what happens. How a send uses them is in [Offer SMS by each country's hours](../business-flows/marketing-consent.md#offer-sms-by-each-countrys-hours).

The page is read with `setting.index` (See Settings pages) and changed with `setting.edit` (Change Settings). India's hours are set by law, so only the Administrator role changes them; everyone else sees a lock.

## The list

India comes first, then **Every other country** (the default), then each country with hours of its own.

| Column          | Meaning                                                                                                                                                                     |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Country         | The country and what its hours rest on: law, regulation, industry code, carrier rule or best practice. A country with several clocks also shows the hours all of them share |
| Its rules allow | The earliest and the latest hour the country's own rules allow on any day                                                                                                   |
| We send         | Those hours cut to the default in force that day. India's are used as written                                                                                               |
| Days            | The weekdays, a break in the day, and whether public holidays are skipped                                                                                                   |
| In force        | Since when the rule holds, or the day it was checked when the source gives no date; and the last day, for a row that ends                                                   |
| Source          | The rule's name, its own date and a link to it                                                                                                                              |

The clock icon opens a country's history: every row it has had, the note on each and who added it. **Show ended rows** lists the ended ones too. A row marked **Uncertain** rests on sources that disagree; the stricter reading is used.

An alert names each country that skips public holidays and has no holiday list for this year or the next.

## Changing hours

Hours are never edited in place. **Add hours for a country**, and the pencil on a row, both add a new dated row:

- The row before it ends the day before the new one starts, and stays in the history.
- The days are picked in one box, **In force**. A country that already has hours changes from today or later. A first row may start on the day the rule took effect.
- With a last day the hours are a season, and with **No end** they are the usual ones. A season is for those dates only; the usual hours go on after them. Seasons of one country cannot overlap, and the default has no end.
- A row that has not started yet is replaced by a change made from it.
- The country list leaves out the [countries we don't offer](./countries-not-offered.md): no SMS goes there.
- The dialog shows what would be sent while the hours are typed, and says why they cannot be saved. Hours are typed by weekday; the plus icon adds a break.
- Every change names its source and writes one line of the [Audit trail](./users-roles-and-audit.md#audit-trail), in the same transaction as the rows.

A change applies to SMS already waiting: the send works the hours out again when the SMS is due.

## Time zones

A country's zones come from the standard time zone table that ships with Node, daylight saving included. A country the table has no zone for (Kosovo) has its zone set on this page, in the box below the list, and no later reload replaces it.

## When offer SMS go to a country

The box below the list answers for one country and one day: the hours on each of its clocks and in India time, whether that day has none and why, when the next ones go, and how far its holiday list reaches. A country with several zones gets offer SMS only while all of them are inside the hours at once.

## Public holidays

`countryHolidays` holds one row per country and date, with its name and source. A date that depends on the moon is marked expected: it is announced shortly before and may move by a day. Holidays are skipped only for countries whose hours say so.

## Daily limit

A row may carry a daily limit: at most that many offer SMS to one number in any 24 hours (Vietnam and Bangladesh: 3). The page shows it beside the basis. The API counts sends in `promotionalSmsCounts`, shared by every API copy, before each SMS; one over the limit waits until the number has room.

## API

| Route                                 | Permission      | What                                                                              |
| ------------------------------------- | --------------- | --------------------------------------------------------------------------------- |
| `GET /admin/offer-sms-hours`          | `setting.index` | Every row with what is sent, its state and who added it; the holiday lists' reach |
| `GET /admin/offer-sms-hours/when`     | `setting.index` | One country and day (`country`, `day`)                                            |
| `POST /admin/offer-sms-hours/preview` | `setting.edit`  | What typed hours would do; nothing is saved                                       |
| `POST /admin/offer-sms-hours`         | `setting.edit`  | Adds a dated row; answers with the page                                           |
| `PUT /admin/offer-sms-hours/zone`     | `setting.edit`  | Sets the zone of a country the standard table has none for                        |

A refused change answers with a code the page says in its own words, such as `same_start`, `starts_in_past`, `season_overlap` or `administrator_only`. The two days are judged by the [date rules](./date-rules.md) (`smsHours.from`, `smsHours.to`), in the preview and again at the save, with the limits the calendar shows.

## Limitations

- Public holidays, daily limits and the removal of a season that has not started are data changes; the page shows them and does not edit them.
- Hours are picked in steps of 15 minutes. The list has no 24:00: an end of midnight is its first row, 12:00 am.
