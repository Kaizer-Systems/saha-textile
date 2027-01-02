---
title: Attendance and leave
description: Attendance day by day - marking in and out, shifts, weekly offs, holidays, closures and extra working days, leave types, balances and requests, penalties, the biometric report, the month lock, My attendance and the calendars.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: attendance mark in mark out shift grace late half day absent incomplete weekly off holiday closure closed by the company extra working day comp off compensatory leave type balance request approve withdraw notice half day opening leave penalty late marks correction biometric machine report upload lock the month my attendance my calendar organisation calendar week roster payroll sheet
source_of_truth:
    - packages/contracts/src/payroll.ts
    - packages/contracts/src/attendance-calendars.ts
    - packages/contracts/src/leave-requests.ts
    - packages/contracts/src/locations.ts
    - packages/core-domain/src/payroll/attendance-days.ts
    - packages/core-domain/src/payroll/attendance-calendars.ts
    - packages/core-domain/src/payroll/leave.ts
    - packages/core-domain/src/payroll/leave-requests.ts
    - packages/core-domain/src/payroll/penalty-rules.ts
    - packages/core-domain/src/payroll/biometric.ts
    - apps/api/src/payroll/attendance-days.ts
    - apps/api/src/payroll/attendance-calendars.ts
    - apps/api/src/payroll/leave-requests.ts
    - apps/api/src/payroll/penalties.ts
    - apps/api/src/payroll/biometric-report.ts
    - apps/api/src/payroll/payroll.service.ts
    - apps/admin/src/app/features/payroll/attendance-page.html
    - apps/admin/src/app/features/payroll/attendance-page.ts
    - apps/admin/src/app/features/payroll/my-attendance-page.html
    - apps/admin/src/app/features/payroll/attendance-penalties.html
    - apps/admin/src/app/features/payroll/leave
    - apps/admin/src/app/features/payroll/calendars
---

# Attendance and leave

Attendance is kept one day per person. A person marks their own day in and out; their shift turns the two times into present, half day or absent; leave, weekly offs, holidays and days the company closed fill the rest. At the month's end the days are counted into one row per person, and that locked row is what the payroll run pays.

The screens are Payroll › My attendance for each person and Payroll › Attendance and leave for the people in charge of a location. The rules a day is judged by (shifts, holidays, leave types, penalty rules) are dated rule data in [Payroll rules](../accounts/payroll-rules.md).

## Concepts

| Word                | Meaning                                                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Day                 | One person's record for one date (`attendanceDays`, id `<employeeId>_<day>`): a status, a leave type, the in and out times, the minutes late, and a request that waits |
| Status              | `present`, `half`, `absent`, `leave`, `weekly_off`, `holiday` or `incomplete` (marked in, with no mark out)                                                            |
| Set day             | A day someone marked or set. A record that holds only a waiting request is not set                                                                                     |
| Request             | A change or leave asked for, kept on the day as `pending` until someone approves it or turns it down                                                                   |
| The roll            | The days a person is employed: from the joining day to the leaving day, both counted                                                                                   |
| Location's calendar | Its weekly offs, its State's holidays, and the days marked on it: closed by the company, or an extra working day (`attendanceCalendar`)                                |
| The month's row     | A person's month counted from their days: paid days, leave taken, a note, extra days worked. The run reads only this (`payrollAttendance`)                             |
| Locked month        | A month whose rows are counted and frozen for the run. The lock is one for the whole company                                                                           |

## Who may do what

| A person with                            | May                                                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `attendance.use`                         | Mark their own day, see their month and calendar, ask for leave, ask for a change to one of their own past days, withdraw what they asked                                      |
| `attendance.index`                       | Open the month of a location they work at; ask for a change to someone's day, apply leave for someone, ask for a penalty correction                                            |
| `attendance.index` and `attendance.edit` | The same, applied at once with a reason; mark closures and extra days, mark everyone, upload the biometric report, lock the month                                              |
| `attendance.approve`                     | Approve or turn down a waiting request at a location they work at. Not one they asked for (`attendance_own_request`), nor one about their own record (`attendance_own_record`) |
| `attendance.export`                      | Read the month, its calendar and its penalties, and export them. No day opens and nothing changes                                                                              |

[The place guard](../backend/security-and-identity.md#locations-what-a-person-may-see-and-change) answers first: an employee at a location outside the person's reach is not found, and a change at a location the person can only look at is refused with `location_out_of_scope` (403). The service checks the location again and refuses with `attendance_not_your_store` (403). Anyone without `attendance.index` or `attendance.export` who opens Payroll › Attendance sees one line saying they have no access, and the page asks the API for nothing.

**One's own record.** What a person changes in their own attendance always waits for somebody else, even with `attendance.edit`: a day, leave applied from Payroll › Attendance and leave, a penalty correction. In a locked month it is refused (`attendance_locked`). A record is a person's own when the employee's login (`userId`) is theirs. An Administrator's own changes apply at once: nobody stands above them to ask. Leave asked for on My attendance waits for everyone.

## Shifts and the location's calendar

### Which shift a person works

The first of these that exists is the person's shift:

1. Their **own times** on the employee form: start, end, hours for a full day, grace minutes and weekly offs.
2. The **named shift** of their location picked on the employee form (Settings › Locations › **Shifts here**; see [Locations](../admin/locations.md)).
3. The location's first named shift.
4. The **store shift** of the payroll rules version in force (Settings › Payroll rules › **Store shifts**).
5. The default: 10:00 to 19:00, 8 hours for a full day, no grace, Sunday off.

Weekly offs come from the person's own times when they have them. Otherwise they are the location's closed days once its opening hours are set, else the store shift's weekly offs, else Sunday.

A shift may cross midnight (22:00 to 06:00); only a shift whose start equals its end is refused (`shift_ends_before_start`). All clock times are India's.

One function gives this answer everywhere (`personShift` in `packages/core-domain/src/payroll/attendance-days.ts`): marking a day, counting the month, the calendars and the [penalty rules](#penalties) all read it, so a person is late, out early and short of hours by the same clock.

### What a marked day becomes

| In and out                                          | Status       |
| --------------------------------------------------- | ------------ |
| No mark in                                          | `absent`     |
| In, no out                                          | `incomplete` |
| Hours between in and out reach the full day's hours | `present`    |
| At least half of them                               | `half`       |
| Less                                                | `absent`     |

Minutes late are the minutes after the shift's start and its grace. Minutes early are the minutes a mark out came before the shift's end. For a shift that crosses midnight, a mark in after midnight is late by the minutes since the start the evening before. A change to a day counts its lateness again from the times it now has.

**On a day with leave** the leave stands beside the marks:

| Leave on the day | Hours worked                 | The day becomes                                                        |
| ---------------- | ---------------------------- | ---------------------------------------------------------------------- |
| Half a day       | At least half the full day's | `half`: half worked, half of the leave type                            |
| Half a day       | Less                         | `half` with `halfAbsent`: the leave stands, the other half is not paid |
| A whole day      | At least half the full day's | `half`: half worked, half of the leave type                            |
| A whole day      | Less                         | `leave`                                                                |
| Either           | The full day's               | `present`: the leave is not used                                       |

On half a day of leave the person is due for the other half only: a 10:00 to 19:00 shift with its first half on leave runs from 14:30 to 19:00, with half the hours. Late, early and short of hours are against that half. The half on leave is the one asked for; when the request did not say, it is the one the mark in leaves over. Half a day of leave applied for, or approved, on a day already marked keeps the marks.

### Days nobody works

- **Weekly off.** The shift's days of the week.
- **Holiday.** The State's list in the payroll rules, each for every location in the State or for one. A holiday is paid and never uses leave.
- **Closed by the company.** A day marked closed at one or more locations, with a reason: **Paid, as a holiday** or **Unpaid**. Nobody's attendance is needed that day.
- **Extra working day.** A day off opened at one location, with a reason and one to ten pay rules. People marked present that day earn it (half a day earns half); for everyone else it stays their day off, never an absence.

An extra day's pay rule says what working it gives and to whom:

| Pay (`pay.kind`) | Gives                                                                |
| ---------------- | -------------------------------------------------------------------- |
| `multiple`       | 0.5 to 10 times a day's pay                                          |
| `percent`        | A percentage of a day's pay                                          |
| `fixed`          | An amount in rupees                                                  |
| `comp_off`       | 0.5 to 3 compensatory days off of a leave type, credited at the lock |

A rule is for everyone at the location (`all`), only the people named (`only`) or everyone except them (`except`). A day's pay is the month's salary over the month's days. Each money rule is its own line on the payslip.

Marking and unmarking a calendar day asks `attendance.edit` (`POST /admin/attendance/calendar/:day`, `DELETE /admin/attendance/calendar/:locationId/:day`).

## Marking a day

### My attendance

Payroll › My attendance is the person's own page, made for a phone. It shows today (the shift, **Mark in** or **Mark out**, the time in and the minutes late), this month so far (days present, leave taken by type), the leave left by type, the penalties the rules gave this month, **My days** and My calendar. **Ask for leave** opens the leave form.

- **Mark in** (`POST /admin/attendance/me/in`) once a day, at the server's time. The day becomes `incomplete` with its minutes late. A second press is refused with `attendance_already_in`.
- **Mark out** (`POST /admin/attendance/me/out`) after marking in (`attendance_not_in` otherwise). The status follows the hours. After midnight, for a shift that crosses it, Mark out closes the day begun the evening before while it is still open.
- A login that is not linked to an employee still on the roll gets `attendance_no_employee` (404).
- Nothing is marked in a locked month (`attendance_locked`). Leave is refused the same way when any month it runs through is locked.

### Changing someone's day

On Payroll › Attendance and leave, a click on a day opens its pop-up: **Make it** (Present, Half day, Absent, Leave, Weekly off, Holiday), the **Leave type** for a leave day, **In** and **Out**, and **Why** (at least three characters). A day still to come offers only what can be planned: Leave, Half day, Weekly off or Holiday, with no times.

- With `attendance.edit` the day changes at once, unless it is one's own. The old and new values and the reason go to the audit trail (`attendance.day.change`).
- Otherwise the change is a request (`attendance.day.ask`). The day shows **?** until someone with `attendance.approve` answers it on the worklist or on the day.
- The save names the `version` of the day as it was opened (null for a day not kept yet). When somebody else has saved that day since, it is refused (`attendance_day_changed`) and the pop-up keeps what was typed.

A person asks for a change to one of their **own past days** from My calendar (`POST /admin/attendance/me/days/:day/ask`). The day must be before today and on their roll (`attendance_change_not_past`), in an unlocked month, with nothing already waiting on it (`attendance_already_asked`). They withdraw it while it waits (`DELETE` on the same address).

**Mark everyone present** on a day (`POST /admin/attendance/everyone/:locationId/:day`, `attendance.edit`) gives the status, present or absent, to everyone at the location who is on the roll that day, has no answer for it and had to give one: a person on their weekly off, a holiday or a closure is skipped. The day of the person who presses it is asked for instead, in the same step; it stays as it was when something already waits on it or the month is locked. The count in the answer (`marked`) is of the others.

### Which days may be entered

Settings › Date rules says how many days back attendance and leave may be entered. The server works the limits out from its own clock, in India's day, each time it is asked, and refuses every other day whoever sends it.

| Who enters                                     | How far back                              |
| ---------------------------------------------- | ----------------------------------------- |
| A person, for themselves                       | `attendanceStaffBackDays` (7 at first)    |
| Someone else, for the people of their location | `attendanceManagerBackDays` (30 at first) |
| Whoever holds `accounts.post`                  | No limit                                  |

- No day lies before the person joined or after their last working day (`date_before_event`, `date_after_event`).
- Work, an absence and **Mark everyone present** are for days that have come (`date_after_today`). Leave, a weekly off and a holiday go ahead as far as the planning horizon (`date_beyond_horizon`), as does a day marked for a whole location, which has no limit back.
- **In** is on the day itself (`attendance_times_other_day`), an **Out** earlier than the In is the next morning's, and neither is later than now (`attendance_time_to_come`).
- A day further back than the reader may change shows as it is and says from which day on days can be changed. The month's grid sends that day as `changeFrom`, a person's calendar as `askFrom`, and the leave form its first and last day as `open`.

A month's lock stands beside these limits: a day recent enough is still refused in a locked month to whoever may not change it.

### Approving and turning down

`POST /admin/attendance/days/:employeeId/:day/approve` applies the waiting change; `…/reject` clears it and leaves the day as it was. Both ask `attendance.approve` at a location the person works at, and both are refused for the person who asked (`attendance_own_request`) and for the person whose day it is (`attendance_own_record`). `GET /admin/attendance/pending` lists what waits in the person's locations; the [worklist](../admin/worklist.md) shows the same as `attendance_change` and `leave_asked` rows.

## The location's month

The page's title row holds the month's state (**Open: days can still change** or **Locked for the payroll run**) and, for someone who may edit, **Upload from the biometric machine** and **Lock the month**. The toolbar holds the month, the location, the report, the view (**Days**, **Calendar**, **Penalties**), **Export** and **Apply leave**.

### Days

The grid has a row per person on the roll and a column per day. Each day reads as a letter:

| Letter       | Day                                                         |
| ------------ | ----------------------------------------------------------- |
| P            | Present                                                     |
| ½            | Half day                                                    |
| A            | Absent                                                      |
| CL, SL, EL … | Leave, by its type's code                                   |
| WO           | Weekly off, or an extra working day the person did not work |
| H            | Holiday                                                     |
| C            | Closed by the company                                       |
| ?            | A request waits, or the day is incomplete                   |
| ·            | A past day nobody marked                                    |
| blank        | A day still to come                                         |
| —            | Before the person joined or after they left                 |

A month still running is counted so far: days after today are upcoming, never unmarked, and today stays open until someone marks it. Each row ends with what the lock will count: **Paid days**, **Leave by type**, **Without pay**, **Late marks** and **Not marked**.

How a person's month is counted (`monthFromDays`):

| Day                                     | Paid                                                    | Without pay |
| --------------------------------------- | ------------------------------------------------------- | ----------- |
| Present, weekly off, holiday            | 1                                                       | 0           |
| Half day                                | 0.5                                                     | 0.5         |
| Leave of a type paid in full            | 1                                                       | 0           |
| Leave of a type at half pay             | 0.5                                                     | 0.5         |
| Leave of an unpaid type                 | 0                                                       | 1           |
| Half a day of leave, the rest worked    | 0.5 for the half worked, and half of what the type pays | The rest    |
| Absent, or closed by the company unpaid | 0                                                       | 1           |

A person in a 30-day month with 22 days present, one half day, one day of casual leave paid in full, one day absent, four Sundays off and one holiday is paid 28.5 days (22 + 0.5 + 1 + 4 + 1), with 1.5 days without pay.

A day with no record is settled by the calendar, in this order: a holiday; a closure (a holiday when paid, without pay when not); a weekly off or an extra working day not worked; otherwise not marked, which counts as absent and is listed so the lock can name it.

### Reports and exports

The report list offers **Month grid**, **Late marks**, **Absences** and **Totals and leave by type**. **Export** writes the report picked as CSV, Excel or PDF ([Exports](../admin/exports.md)).

### Calendar

The Calendar view is the organisation calendar, described under [Calendars](#calendars).

## The biometric report

A location that has a biometric machine uploads the machine's month report instead of marking by hand.

1. On Payroll › Attendance and leave, pick the month and the location and press **Upload from the biometric machine** (`attendance.edit`).
2. Choose the machine's Excel (`.xlsx`) or CSV report, at most about 700 KB.
3. The first time, match the report's columns: the machine ID, the day, the first in, the last out, and how dates are written (day first, year first or month first). Press **Read the report**.
4. Read the preview: each person's days and late days, the problems, the machine IDs no employee has, and the rows outside the month.
5. For days already marked by hand, choose **Keep the hand mark** or **Replace with the machine's**.
6. Press **Mark n days**.

What the server does (`POST /admin/attendance/biometric`):

- Reads the first sheet's first row as headings. A column named in the match that the report lacks is refused with `biometric_column_missing:<name>`; any other file kind with `biometric_file_kind`.
- Matches rows to the employees of the location who have a **Biometric machine ID**, from the day they joined to their last day. A number nobody had on that day is listed as unknown and skipped; a row outside the month, or for a day still to come, is counted and skipped.
- Takes each person's day once: the earliest in and the latest out of its rows. An out earlier than the in is the next morning; an out equal to the in is no out at all.
- Marks each day against the person's own shift, exactly as a mark in and out would: status and minutes late. An out with no in is `incomplete`, as is an in with no out.
- Marks nothing until `confirm` is sent. On confirm, each day is saved with `via: biometric`, and the matched columns are kept on the location for the next month.
- Keeps a day marked by hand unless told to replace it. A later upload replaces days that came from the machine.
- Leaves a change or leave request that waits on a day as it is, beside the machine's marks, until somebody answers it.
- Refuses a month still to come (`date_after_today`), a locked month (`attendance_locked`) and a person without `attendance.edit` (`attendance_biometric_needs_edit`).

## Leave

### Types and rules

Each State's set in the payroll rules holds its leave types: a short code (EL, CL, SL), a name, paid in full, at half pay or unpaid, and ordered rules. The first rule whose condition (designation, department) matches the person applies. What a rule holds is described in [Payroll rules](../accounts/payroll-rules.md#leave). A type is one of four kinds for the balance:

| Given (`given`) | Rule                                                      | Balance                                         |
| --------------- | --------------------------------------------------------- | ----------------------------------------------- |
| `kept`          | Credited at the year's start, monthly, or per days worked | Kept; shown as Taken · Waiting · Left           |
| `earned`        | No credit of its own                                      | Kept; only compensatory days off add to it      |
| `on_request`    | A number of days on request (maternity)                   | None kept; a request is held to the rule's days |
| `unpaid`        | Leave without pay                                         | None kept; nothing limits it                    |

### The balance

A kept type's leave left on a day is worked out, never stored (`leaveLeft`):

1. Start from the person's opening leave of the type, or from their joining day when they have none.
2. For each of the type's years up to today: the credit the rule gives (the current year up to today), plus what was carried in, less the leave taken in that year. Leave already approved for later in the year counts as taken.
3. At each year's end, what is left carries forward up to the rule's cap; a type whose credits never lapse carries all of it.

**Days worked.** A type credited per days worked, and a type that waits for a number of days worked, count the person's days from the attendance: a day marked present is one, a half day is half; leave, holidays, weekly offs and absences are none. The count starts on the first day the attendance holds for the person. The days of the leave year before that day, and every day of a person for whom no attendance is kept, are counted by the calendar: six days worked of every seven. An opening balance was worked out by the calendar up to its day, so with one the count starts on the day after it, and the credit added since is what the attendance earned.

Leave taken is the person's set days of the type (a whole day 1, a half day 0.5), plus leave the month locks took for penalties, less compensatory days off credited on extra working days. A month's penalties and days off earned count on the month's last day, so they stand in the one leave year that holds it, also for a type whose year starts on the joining day. Leave asked for and still waiting is counted apart as **Waiting**; what may still be asked is what is left less what waits.

### Opening leave

A person added part-way through a leave year carries their leave as on the day they were added. The employee form shows, per active leave type of the work location's State: **Carried forward from before this leave year** (shut for someone who joined in this leave year, and absent for a type that lapses at its year's end), **Credited this year so far** (worked out by the rule, and editable; a typed figure shows what it was changed from), **Taken this year so far**, and the balance. Credit earned after that day is added on top of a typed figure.

Carried leave above the type's cap puts an `opening_leave_over_cap` row on the worklist of people with `payroll.edit`: a tick accepts it as it is, kept on the person and in the audit trail.

### Asking for leave

One form serves both cases: **Ask for leave** on My attendance (`/payroll/my-attendance/leave`) and **Apply leave** on Payroll › Attendance and leave (`/payroll/attendance/leave`). The second starts with an employee picker that offers only the people of the locations in the person's charge.

1. Pick the **Leave type**. Each card says what may still be asked ("4 left", "none left", "on request", "no balance") and how it is taken ("half days · no notice", "whole days · 7 days' notice"). A type with nothing left is off.
2. Pick the **Days** on the month, one by one or by dragging across a range, together or apart. Each is **Full**, **First half** or **Second half**. Half a day is the smallest part.
3. Read the line before the button. It shows every check the server makes: what the request counts, what it skips, what is left after, and what stops it.
4. Type **Why** (optional) and press the button.

What the button does is known before it is pressed (`outcome`):

| Case                                           | Button                                                                 | Effect                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------- |
| For yourself (`self`)                          | Ask for leave; Ask for this leave when it is opened by **Apply leave** | Each day waits for the people who answer requests |
| For someone, with `attendance.edit` (`direct`) | Apply leave                                                            | Each day is set at once                           |
| For someone, without it (`worklist`)           | Ask for this leave                                                     | Each day waits on the worklist                    |

**Who answers** is named on the form: the people who hold `attendance.approve` and work at the location; when there is none, Administrators and people who work at every location. The person asking is never among them, nor the person whose leave it is unless they are an Administrator.

The server checks the request again with the same function the form uses (`checkLeave`). The first problem found refuses it:

| Code                    | The request…                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `leave_type_unknown`    | names a type that is not in force for the person                                   |
| `leave_not_employed`    | holds a day outside the person's days on the roll                                  |
| `leave_too_far_back`    | holds a day further back than the one who asks may enter                           |
| `leave_too_far_ahead`   | holds a day beyond the planning horizon                                            |
| `attendance_locked`     | holds a day in a locked month                                                      |
| `leave_overlap`         | holds a day on which a request already waits                                       |
| `leave_notice`          | starts before today plus the type's notice days                                    |
| `leave_no_half_days`    | asks for a half day of a type taken in whole days                                  |
| `leave_no_working_days` | holds only weekly offs, holidays and closures, for a type that does not count them |
| `leave_not_enough`      | asks for more than may still be asked                                              |
| `leave_days_repeated`   | names a day twice                                                                  |

Weekly offs, holidays and closures inside the days picked are skipped, unless the type counts them (maternity). A type without a balance, or one that may go below nothing, has no limit; a type on request is held to its days less what already waits.

Each day counted is saved as its own record, a half day with its half (`halfOf`), all with the same asker and moment, so the worklist and the form show them as one request. A request is at most 92 days.

**Two requests at the same moment.** Requests for one person take turns (`CashRepository.takeTurns`, one small row a person). Each reads the balance and the days in its own turn, takes the turn of every month it runs through, as the [month's lock](#locking-the-month) does, and saves every day of the request in the same transaction, with its line in the edit log. Of two requests that are too many together, the second is refused (`leave_not_enough`), from whichever form and person they come.

**Withdrawing.** A waiting request is withdrawn whole, by whoever asked for it and nobody else (`DELETE /admin/attendance/me/leave/requests/:day`, or `…/leave/:employeeId/requests/:day`). Any of its days names it.

From the calendars the same form opens in a panel with the days filled in: from days picked on a person's calendar, and from a drag along a person's row on the week roster.

The API also keeps a range request (`POST /admin/attendance/me/leave` and `POST /admin/attendance/leave/:employeeId`, body `LeaveAsk`): a type, a first and last day, and a half day for a single day (`leave_dates_backwards`, `leave_half_one_day`). It is held to the same rules, and it leaves out the same days as the leave form unless the type counts them: the person's weekly offs, holidays and the days their location is closed.

## Penalties

A penalty rule counts working days that break the shift and, when enough of them come together, takes leave or pay. The rule sets are per State in the payroll rules; a person follows the set chosen on their form, the State's default set, or none.

**What a rule counts.** Any of: late in, early out, short hours (each by more than the rule's minutes), a day left incomplete, absent without leave. Early outs and short hours are measured against [the shift the person works](#which-shift-a-person-works), the same one their days are marked by. Days off, holidays and leave days are not working days, so they neither count nor break a run. A rule may be limited to locations, designations, departments or days of the week.

**When it fires.** Its steps are read in order, If then Else if. A step fires when its count of counted days is reached within its window: in a row, in the month, in any n days, or in the year (the financial year, from April or from joining). The first step that fires on a day wins.

| Action          | Effect                                                                             |
| --------------- | ---------------------------------------------------------------------------------- |
| **A warning**   | Nothing is taken. It is given once, on the day its count is reached                |
| **Leave**       | Days of a leave type are taken; when none is left, without pay if the rule says so |
| **Without pay** | Days are taken off the paid days                                                   |

After a penalty the count starts again when the rule says so; otherwise each further counted day adds the penalty again.

**The Penalties view** lists each person at the location with what the rules gave this month (the rule, the days counted, the penalty), the corrections made, and what is taken. A correction always carries a reason:

- **Reduce**: take other days instead (`reduce`, with the days).
- **Cancel it** (`cancel`).
- **Add a penalty** by hand (`add`): days of a leave type, or without pay. It goes into a month the person worked in, the running one at the latest (`date_after_today`, `date_before_event`, `date_after_event`); the view sends the last month that takes one as `addUntil`, and offers the button up to it.

With `attendance.edit` a correction applies at once. Without it, or in one's own month, the correction waits (`waiting`) on the worklist as a `penalty_correction` row, and someone with `attendance.approve` who did not ask for it and whose month it is not approves it or turns it down. A warning cannot be corrected (`penalty_not_found`).

**At the lock** the month's penalties, with the applied corrections, are settled against the leave each person has left at the month's end: a type's leave is taken while it lasts, and what is short goes without pay when the rule says so (a penalty added by hand always does). The lock keeps what it took (`attendancePenalties.taken`), takes the days without pay off the person's paid days and adds the leave taken to their row. My attendance shows the person the month's penalties, warnings included.

## Locking the month

The lock counts every person's month into the rows the run reads. It is one lock for the whole company, so every location must be clear.

`POST /admin/attendance/lock/:month` (`attendance.edit`) refuses while anything is open:

| Code                          | What still holds the lock                             |
| ----------------------------- | ----------------------------------------------------- |
| `attendance_locked`           | The month is already locked                           |
| `date_after_today`            | The month is still to come                            |
| `attendance_requests_waiting` | A change or leave request waits on a day of the month |
| `attendance_days_incomplete`  | A day has a mark in and no mark out                   |
| `attendance_days_unmarked`    | A day on someone's roll has no answer                 |

A day with no answer is never guessed. Every open day is marked, given leave, or covered by a closure first. Days still to come need an answer too, so a running month is locked before its last day only when the days left are off, holidays, closed or leave already given.

The grid returns what holds the lock at every location (`lockBlockers`: past days nobody answered, days still to come with no answer, requests waiting and incomplete days). The page offers **Lock the month** only when every location is clear. Otherwise it lists this location's open days with **Mark everyone present**, **Closed by the company** and **Open the day**, and names the other locations still holding the lock, each with a link to its month. A location outside the person's charge is counted without its name.

When it is taken, the lock writes, for each person on the roll:

| Field of the row | Value                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `paidDays`       | The paid days counted, less the days without pay the penalties took                              |
| `leaveTaken`     | The leave days, with the leave the penalties took                                                |
| `note`           | The leave by type, for example `CL 1 · SL 0.5 · EL 1 penalty`                                    |
| `extraDays`      | A line per extra working day worked and money rule: the day, the reason, the pay rule, the share |

The days are read, counted and locked in one transaction. Of the lock and a mark, a change or a request on one of the month's days at the same moment, one runs after the other ([turns](../maintenance/any-number-of-copies.md#turns)): the day is in the rows, or it finds the month locked.

The lock keeps the month in `payrollAttendance` with who locked it and when, keeps each person's penalty record and compensatory days off, and writes `attendance.month.lock` to the audit trail.

### After the lock

A locked month changes only by someone with `attendance.edit`, and only while the month has no run or its run is a draft (`attendance_locked`, `attendance_run_not_draft`). A day changed, a request approved, a penalty corrected or a calendar day marked in a locked month counts the affected people's rows again; the month stays locked and the audit entry says the change came after the lock. The day, the penalties, the rows counted again and the audit entry are saved in one transaction, so a day is never changed in a locked month whose rows still count the old one, and two people's days changed at the same moment are both counted. Preparing the draft again then picks the rows up.

## The month's payroll sheet

`payrollAttendance` is also readable directly, and a month already locked can be put right through it.

- `GET /admin/payroll/attendance/:month` (`payroll.index`) returns the saved month. With nothing saved it answers a starting sheet: each person on the roll with their days employed that month, less leave without pay and days set absent, with paid leave shown as leave. A day nobody marked counts as worked here, since the sheet is only a starting figure; the daily lock still refuses it.
- `PUT /admin/payroll/attendance/:month` (`payroll.edit`) saves the rows. It never takes the first lock: a month is locked on Payroll › Attendance and leave, where the lock refuses unmarked days and waiting requests and works out the penalties, and `lock: true` on a month that is not locked is refused with `attendance_lock_on_days`. A company that marks no days one by one uses **Mark everyone present** there, then locks. Paid days above the days in the month are refused (`attendance_days_over`), as are paid days above the days the person was employed, or an extra day outside them (`attendance_days_outside_employment`, naming the row). A sheet is saved for the running month at the latest, and an extra day lies in the sheet's own month, up to today (`date_after_today`, `date_before_event`, `date_after_event`); a day the saved row already holds is not judged again. Saving a locked month answers `leaveDifferences`: each row whose paid days or leave differ from what the leave record gives, for a check before the run.

A locked sheet is put right under the same rule as a locked day.

## Calendars

Two calendars read the same days the grid reads. One function decides what a day is on both (`calendarDayOf`): not employed outside the roll; the person's own record (late by its minutes, left early when they marked out more than the grace before the shift's end, a half day, leave by type, in without a mark out still at work today); else a closure, a holiday or a weekly off; else still to come, or no answer.

**The organisation calendar** (Payroll › Attendance and leave › **Calendar**) counts each day across the locations picked: the people expected, those who came in (late and half days among them), leave by type, absences and days with no answer. Its views are Day, Week, Month, Quarter, Year and Custom.

- **Month** shows each day's people in of those expected, leave by type, holidays, closures and extra days, and a side panel for the month: the present rate, leave days by type, days not marked, extra days, closures, holidays, and the lock with the run's state. A day opens its panel with every location's people, and the buttons to mark, apply leave or change.
- **Week** is each location's roster: a row per person, a column per day, with in and out times. Dragging along a row picks days for **Apply leave for** that person.
- **Day** is a timeline of shifts with each mark in, the time worked so far and the minutes late.
- **Quarter** and **Year** (the financial year) show small months, a dot per day coloured by the share who came in or, in Year, the share on leave.

The festival seasons of Settings › Insights › Seasons can be laid over it. `GET /admin/attendance/calendars/org` takes `from`, `to`, `locationIds` and `department`; a range is at most 400 days (`calendar_range_too_long`) and a location outside the person's reach is refused.

**A person's calendar** is My calendar on My attendance and the **Calendar** of Payroll › Employees. Month shows every kind of day with its times, leave type and what waits on it; Year shows twelve small months. The side panel has the leave of this leave year as Taken · Waiting · Left by type, the month's summary (present, late marks, left early, half days, unpaid days), the holidays ahead and who answers the person's requests. The month's payslip and the pay revisions show only to the person themself and to readers who hold `payroll.index`.

## API

Routes are under `/admin/attendance`, admin audience. The last column is the route's place mark ([the place guard](../backend/security-and-identity.md#locations-what-a-person-may-see-and-change)).

| Method       | Path                                                              | Permission                                | Place                              |
| ------------ | ----------------------------------------------------------------- | ----------------------------------------- | ---------------------------------- |
| GET          | `/me`, `/me/:month`, `/me/calendar`, `/me/leave/form`             | `attendance.use`                          | Not tied to a location             |
| POST         | `/me/in`, `/me/out`                                               | `attendance.use`                          | Not tied to a location             |
| POST         | `/me/leave`, `/me/leave/requests`                                 | `attendance.use`                          | Not tied to a location             |
| DELETE       | `/me/leave/requests/:day`                                         | `attendance.use`                          | Not tied to a location             |
| POST, DELETE | `/me/days/:day/ask`                                               | `attendance.use`                          | Not tied to a location             |
| GET          | `/stores`, `/grid`, `/calendar`, `/penalties`, `/calendars/org`   | `attendance.index` or `attendance.export` | The person's reach                 |
| GET          | `/calendars/person/:employeeId`                                   | `attendance.index` or `attendance.export` | The employee's location, to see    |
| GET          | `/leave/:employeeId`, `/leave/:employeeId/form`                   | `attendance.index`                        | The employee's location, to see    |
| PUT          | `/days/:employeeId/:day`                                          | `attendance.index`                        | The employee's location, to change |
| POST         | `/leave/:employeeId`, `/leave/:employeeId/requests`               | `attendance.index`                        | The employee's location, to change |
| DELETE       | `/leave/:employeeId/requests/:day`                                | `attendance.index`                        | The employee's location, to change |
| POST         | `/penalties/:employeeId/:month`                                   | `attendance.index`                        | The employee's location, to change |
| GET          | `/pending`                                                        | `attendance.approve`                      | The person's reach                 |
| POST         | `/days/:employeeId/:day/approve`, `…/reject`                      | `attendance.approve`                      | The employee's location, to change |
| POST         | `/penalties/:employeeId/:month/:correctionId/approve`, `…/reject` | `attendance.approve`                      | The employee's location, to change |
| POST         | `/calendar/:day`, `/biometric`, `/lock/:month`                    | `attendance.edit`                         | The person's reach                 |
| DELETE       | `/calendar/:locationId/:day`                                      | `attendance.edit`                         | The location named                 |
| POST         | `/everyone/:locationId/:day`                                      | `attendance.edit`                         | The location named                 |

The payroll sheet's two routes are `GET` and `PUT /admin/payroll/attendance/:month`.

Other refusals: `employee_not_found` (404), `attendance_nothing_waiting` (404), `attendance_day_changed`, `attendance_changed`, `penalty_month_changed` and `calendar_day_changed` (409, someone saved meanwhile), `calendar_day_not_found` (404), `penalty_nothing_waiting` (404), `location_unknown`, `calendar_dates_backwards`.

## How to extend it

- **A status of a day**: add it to `DayStatus` in the contract and in `attendance-days.ts`, then say how it is paid in `monthFromDays`, how it reads in `dayLetter` and `calendarDayOf`, and whether a penalty rule sees it as a working day in `penaltyDay`.
- **A leave rule's setting**: add it to `LeaveRule` in the contract and in `leave.ts`; `checkLeave` and `leaveLeft` are the two functions that read a rule, on the form and on the server alike.
- **A penalty event or window**: add it to `PenaltyEvent` or `PenaltyWindow`, then to `counted` or `inWindow` in `penalty-rules.ts`.
- **A route**: give it a permission and a place mark. A route that works on one employee takes `@AtPlace('employee', …)`, which reads the employee's location; `apps/api/test/place-marks.test.ts` fails when a route has none.
- **A check before the lock**: add it to `AttendanceDaysService.lock` and to `lockBlockers`, so the page names it before the button is pressed.

## Limitations

- A credit's own validity in days or months is applied at the leave year's end. Leave above the carry-forward cap is neither paid as encashment nor recorded as lapsed; it stops counting.
- The payroll sheet has no admin screen.

## Related pages

- [Payroll and attendance](./overview.md)
- [Payroll rules](../accounts/payroll-rules.md): store shifts, holidays, leave types and penalty rule sets
- [Payroll runs and payslips](./payroll-runs-and-payslips.md): what the run does with the locked rows
- [Locations](../admin/locations.md): a location's State, opening hours and named shifts, and who works there
- [Run a month's payroll](../guides/run-a-months-payroll.md): answering every day and locking attendance, as a task
- [Worklist](../admin/worklist.md)
