---
title: Date rules
description: Settings › Date rules, what each of its numbers decides, which rows the law and the books fix, and how every date box and every route that saves a day take their limits from the same rules.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: date rules calendar picker limits keyed late planning horizon months ahead staff claim days back role limit attendance fix youngest age stock count year end law rows locked today India time no end
source_of_truth:
    - packages/contracts/src/date-rules.ts
    - packages/core-domain/src/date-rules
    - packages/adapters-db-mongo/src/repositories/date-rules.repository.ts
    - apps/api/src/date-rules
    - apps/admin/src/app/core/date-rules
    - apps/admin/src/app/features/setting/date-rules
    - apps/admin/src/app/shared/ui/date-box
    - apps/admin/src/app/shared/ui/period-picker
    - apps/admin/src/app/shared/ui/range-box
---

# Date rules

A date in the admin is picked in a calendar, never typed. The calendar offers only the days that can be true, and the API judges the picked day again by the same rules when it is saved. The company's own numbers behind those rules are set on **Settings › Date rules**.

## What the page holds

| Row                                                     | Starts at | What it decides                                                                                                                                     |
| ------------------------------------------------------- | --------: | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shipped and delivered**                               |    2 days | How many days after the day itself an entry of this kind may be keyed before it counts as keyed late                                                |
| **Money in and out**                                    |    7 days | The same                                                                                                                                            |
| **Stock received, moved or counted**                    |    7 days | The same                                                                                                                                            |
| **Supplier bills**                                      |   30 days | The same                                                                                                                                            |
| **Journals**                                            |    7 days | The same                                                                                                                                            |
| **Planning horizon**                                    | 12 months | The furthest day a plan may have. It is counted from today at the moment the plan goes live or is changed                                           |
| **Staff claims may be for a day up to**                 |   90 days | How old a spend a person may still claim. An older one is entered for them by a manager, with why it is late                                        |
| **Staff may date entries back**                         |    7 days | How far back somebody without **Post journals and vouchers** (`accounts.post`) may date an entry. With it, a person goes back to the first open day |
| **Staff may ask to fix attendance back**                |    7 days | How far back a person may ask for their own attendance to be put right                                                                              |
| **Managers may fix attendance back**                    |   30 days | How far back a manager may put attendance right                                                                                                     |
| **Youngest age on the joining day**                     | The law's | The youngest a new employee may be. Never below the law's age, which is read from RS-LABOUR on the day                                              |
| **A full stock count may be worked back or forward by** | The law's | How many days from the year's end a full count may lie. It is the one field the year's close reads (`InventorySettings.yearEndCount.rollDays`)      |

- A day that is keyed late is never refused for it. The record shows the day that was picked; the day it was keyed is in the audit trail. Later than its level, it is listed on [Accounts › Keyed late](../accounts/keyed-late.md) until the accountant has looked at it.
- An emptied **Youngest age** or stock count box, or one that holds the law's own number, keeps nothing of the company's, so a change of the law is followed by itself.
- A number that is changed counts from the next check on. Nothing already saved is changed or refused: a sale published under a longer horizon keeps its end, and an unchanged day passes on every later save.

Opening the page needs `setting.index`, saving it `setting.edit`. A save over a newer one is refused (`stale_revision`), and a youngest age below the law's is refused by the API too (`age_below_law`). Every save writes one record, `date_rules.settings.update`, with each number before and after. The stock count distance is saved in the same transaction.

## What the law and the books fix

Under the numbers stand the rows nobody sets, each with a lock and where it comes from. Values of the law are read from the dated rule sets on the day the page is opened, with the day they are in force on; the law's own words for them show on hover.

| Row                           | Read from                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| The books' start              | **Settings › Company**, or the day the books propose when none is set               |
| Filed GST returns             | The filings: a filed return never reopens                                           |
| Finalised years               | **Accounts › Close the year**                                                       |
| Locked months                 | **Accounts › Periods and locks**: only ended months, oldest first                   |
| Nothing after today           | The rule itself, by India's day on the server                                       |
| Supplier credit, credit notes | RS-GST `itc_claim_deadline` and `credit_note_deadline`                              |
| E-invoice window              | RS-GST `einvoice_report_days`, when the company's turnover brings it in (RS-LIMITS) |
| Youngest working age          | RS-LABOUR `youngest_working_age`                                                    |
| Papers kept                   | RS-GST `records_keep_months`, counted from the due date of the year's annual return |

A row whose entry is not in force says so in general words, with no value.

## How a day is judged

Each date field is one entry in `DATE_FIELDS` (`packages/core-domain/src/date-rules/fields.ts`). Its meaning gives its first and last day:

| Meaning    | Example           | First day                                                             | Last day                    |
| ---------- | ----------------- | --------------------------------------------------------------------- | --------------------------- |
| `event`    | Shipped on        | The books' start, or the day it follows                               | Today                       |
| `ourdoc`   | A journal         | The books' start                                                      | Today                       |
| `theirdoc` | A supplier's bill | As far back as papers are kept                                        | Today                       |
| `plan`     | A sale's start    | Now                                                                   | The planning horizon        |
| `period`   | A month to lock   | The books' start                                                      | The last month that is over |
| `view`     | A report's range  | The day before the books start, or the oldest entry that still stands | Today                       |

`identity`, `validity` and `ruledata` have no limit of their own.

Two fields also have a furthest day of their own (`ownLimit`, the numbers in `packages/core-domain/src/date-rules/own-limits.ts`). They are rules of the business, not of the law, and nobody sets them. The sooner of that day and the last day in the table holds, and the calendar's line says how far ahead it is.

| Field                                   | Furthest day                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| The day a bought gift card goes         | 90 days from today                                                                        |
| The last day of a promotional gift card | 36 months from today: the longest of the validities a sold card can have, read from there |

A report's range has the same rule at both ends, and its last day is never before its first. `BooksViewDays.checkRange` judges the books' reports (`booksView.asAt` by day, `booksView.month` by month). Bills that differ (`purchaseDifference.billedOn`) and the stock movements (`stockReport.asOn`) have no first day, since a bill or a piece can be older than the books. A page opens on what `injectOpeningRange` (`apps/admin/src/app/core/date-rules/opening-range.ts`) gives it: its own usual range for the server's today, kept within the days that work.

A shut month acts by what the day does (`shut` in `DATE_FIELDS`):

- **It refuses** a voucher of the company's own, whose day is its day in the books.
- **It lets through** what truly happened and another party's paper. The entry keeps its day, and a note says where the books take it.
- **Books closed up to** takes only a month's last day (`monthEnds`), since what is closed is closed a whole month at a time. The other days of each month are shut with that reason.
- **An order's own day** posts nothing, so a locked or filed month takes it. Only a closed or finalised year is shut for it, and its payment and its invoice follow their own days.

1. A calendar asks `GET /admin/date-rules/bounds` when it opens. The answer holds the first and the last day with one reason each, the days between that can't be chosen, and where the books take a day whose month is shut. "Today" is India's day on the server, never the computer's. The calendar's own today is India's as well (`IndiaCalendar`, set once in `app.config.ts`): a calendar that holds no day yet opens on India's month, on a computer whose zone is still on the day before too.
2. The box is its own validator: a day outside the limits keeps the form from being sent. When the limits can't be read, the calendar still works and the API alone judges.
3. The route that saves the day calls `DateRulesService.check`, or `checkRange` for a start and an end, with the same facts. A refusal carries the field, the day sent, the day it crossed and the days that work, and the admin says it in the reader's language (`apps/admin/src/app/core/date-rules/date-refusal.ts`).

The shop has no calendar of the admin's. A gift card's page gets the last moment its card can go with the page itself (`sendUntil`, and the days ahead in `sendWithinDays`, from `DateRulesService.limits`), and the route that takes the card judges it as step 3 says ([Gift cards](../business-flows/gift-cards.md)).

A draft keeps the day its goods truly came, however long ago; posting judges it. So the calendar of **Goods received on** and the two lines under it leave out how far back staff may date an entry (`draft` among the record's facts), and **Post to stock** keeps it. Its refusal names the people who may post an older day: those with both `purchase.post` and `accounts.post`.

An unchanged day on an edit passes, whatever the limits say now. A new field is one entry in `DATE_FIELDS`, the facts of its record in `apps/api/src/date-rules`, and `app-date-box` with the field's name on the page, or `app-range-box` with both names; [Engineering standards](../governance/engineering-standards.md) has the rules for the screen side.

## The calendars

- `app-date-box` picks a day, a day with its time, a month or a financial year. Its text can't be typed into. In a box too narrow for all of it the weekday is left out and shown on hover, so the day, the year and the time are always whole. Where the day still doesn't fit beside the cross, the calendar's button goes too: a click on the box opens the calendar. A day needs a column of about 165 px; `expectWhole` in `e2e/date-box.ts` checks a box. The calendar lies on the page itself and keeps its own presses and Esc: a menu or a pop-up the box stands in stays open while a day is picked, and hears of the next Esc. Times come every 15 minutes, with the saved time and the end of the day in the list too. A field marked `exact`, one that copies a real minute from another party's paper such as an e-way bill's end, has an hour and a minute in two lists instead.
- A form's button asks the box whether its day stands (`invalid()`), and a day the API refused marks its box (`[refused]`), with the reason under it. `[filled]` starts a new entry on the day its calendar opens on.
- `app-range-box` is a form's one box for a from and an until that belong together (a coupon's days, a set's sale, a season): the first click is the first day, the second the last, and a cross empties it. It takes the field of each end (`fromField`, `toField`), so each has its own limits and its own reasons. With `[noEnd]` it offers **No end**. Where the two are moments, two time lists stand beside it, or both under it where the page has no room: until a time is picked, the range counts from its first day's first minute to 11:59 pm on its last day. A saved day that can't be picked again stays, and the next click is then the end. `[fixedStart]` locks the start alone, as for a sale that is running. The form gets both ends at once (`changed`), and asks `invalid()` before it is sent. An end nobody changed keeps the moment it was saved with, to the second (`istInputKept`).
- `app-period-picker` is the calendar of `app-range-box`, and by itself the period of a list or a report. With `[noEnd]` an open range is `{ from, to: null }`.
- All of them write days in words in the reader's language ("8 May 2026"), and shut days are grey with their reason on hover. When the first days are shut, the line of limits starts at the first day that can be picked and says why: "1 Apr – 8 May 2026: from the first open day (2025-26 is closed) to today."
- An end is measured from its start, and the reason says "the start". Where the start is something that happened the field names it (`startIs` in `DATE_FIELDS`), and the calendar and the refusal say that instead: "the limit is the day the e-way bill was made."
