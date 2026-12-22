# Farm calendar, holidays and birthdays

App version v62 (cache `kenokip-farm-v140`).

## What it does

- **Greeting by priority**, in the farm's time zone (Africa/Nairobi unless changed):
  1. your birthday;
  2. a public holiday;
  3. a farm celebration (for example a farm anniversary);
  4. an awareness day;
  5. New Year's Eve, with a countdown;
  6. the festive season;
  7. the first week of a new season;
  8. good morning, afternoon or evening.

  Everything else happening that day goes in a small row under the greeting, so greetings never compete or repeat. That row includes colleagues' birthdays, holidays in the next week and the current season.
- **Festive look:**
  - Christmas runs 15–30 December: green and gold with a string of lights.
  - New Year runs 31 December to 3 January: gold sparkles. On the 31st Christmas is dropped and it is New Year only.
  - Madaraka, Mashujaa and Jamhuri days show a thin national-colours band.
  - Administrators can turn all decorations off.
- **Birthday celebration:** gold and emerald, with balloons, the person's photo or initials, their name and the birthday message. Wishes received from colleagues that day are shown too. Confetti runs for about six seconds.
  - It plays once per app session on the day; a new session plays it again. Changing pages does not restart it.
  - A "Happy birthday! · Replay" chip stays in the page header and the sidebar profile all day.
  - No confetti or floating balloons when the device asks for reduced motion, or when animations are turned off in Settings.
- **Team birthdays:** the dashboard's Celebrations card shows:
  - "Today we celebrate Sarah!" with a **Send wishes** button (preset messages or your own words; one wish per person per day);
  - upcoming birthdays for people who share theirs;
  - upcoming holidays.
- **Season card:** the current season with three general farm reminders. It says it is a broad local pattern, not a forecast.
- **Farm Calendar page** (Farm Management → Farm Calendar):
  - Month, Week and Upcoming (90 days) views, with category filters.
  - Holidays, awareness days, farm celebrations, season changes, shared birthdays, farm events, approved leave, and animal health and breeding dates.
  - The last three are read from the existing records, not copied.
  - The owner and co-administrators can add, edit and delete farm events, with a reminder 0, 1, 3 or 7 days before.
- **Notifications:** the bell's panel has a Calendar section listing:
  - today's birthdays;
  - tomorrow's shared birthdays;
  - holidays coming up;
  - event reminders;
  - a season change within 3 days.

  Phone notifications for holidays and events come from the daily server job, so they are not stored in anyone's inbox. Each person can switch them off.
- **Settings → Calendar & celebrations** (owner and co-administrators):
  - country and farm time zone;
  - decorations and animations;
  - each public holiday on or off;
  - confirmed Eid dates for this year and next;
  - holiday messages;
  - awareness days on or off;
  - birthday messages (in the app and in Messages);
  - how many days ahead administrators hear about a birthday;
  - the team reminder the day before;
  - holiday notification timing;
  - season names, start dates and descriptions;
  - custom farm celebrations.
- **Settings → Your account → Birthday and calendar preferences** (everyone):
  - Who sees your birthday:
    - the team (day and month shown in advance);
    - announced on the day only (the default, as before);
    - private.
  - What happens on the day:
    - full celebration;
    - quiet banner;
    - nothing.
  - Whether your photo is shown.
  - Calendar phone notifications.

## Holidays and dates

- **Fixed public holidays:** New Year's Day, Labour Day, Madaraka Day, Mazingira Day, Mashujaa Day, Jamhuri Day, Christmas Day and Boxing Day.
- **Sunday rule:** a holiday on a Sunday adds the next free weekday.
- **Good Friday and Easter Monday** are calculated each year.
- **Eid al-Fitr and Eid al-Adha** are estimated from the Umm al-Qura calendar, which is built into the browser and Node. No external service is used.
  - They are labelled "expected" until an administrator enters the gazetted date in Settings; that date then replaces the estimate.
- Showing a holiday never means the farm is closed. The calendar says so.
- **Leap years:** a 29 February birthday is celebrated on 28 February in other years.
- All of this lives in `js/calendar-core.js`. An identical copy at `functions/calendarCore.js` is used by the Cloud Functions, and a test checks the two match.

## Privacy

- Dates of birth stay where they were, in `privateProfiles` (no one can read it directly).
- The new `getTeamCelebrations` function sends only:
  - today's birthdays, without people set to private;
  - day and month for people who chose "the team";
  - your own day and month and preferences.
- Birth years and ages are never sent to colleagues.
- Farm events and calendar settings are saved on the farm record. Only the owner and co-administrators can write there under the current rules, so no rules change was needed.

## Server changes (`functions/privacyGuard.js`)

The owner needs to deploy these; CI does not deploy functions.

- **New** `getTeamCelebrations`, `setBirthdayPrefs` and `sendBirthdayWish`.
- **Updated** daily `birthdayReminder` (07:00 farm time):
  - follows each person's visibility and greeting choice;
  - lead time set in Settings;
  - optional team reminder the day before;
  - your own birthday message;
  - holiday and farm-event phone reminders.

Until they are deployed, the app still works. Your own birthday still comes from the existing `getMyDob`, and colleagues' birthdays simply don't show.

Deploy them with:

```
firebase deploy --only functions:getTeamCelebrations,functions:setBirthdayPrefs,functions:sendBirthdayWish,functions:birthdayReminder,functions:getMyDob
```

## Tests

- `tests/unit/calendar.test.js` (41 checks): Easter, Eid estimates and overrides, the Sunday rule, observances, birthdays, leap years, Nairobi midnight, seasons and the festive dates.
- `tests/rules/birthdays.test.mjs` (28 checks, Firestore emulator): today's list, visibility, no years, preferences, wishes (on the day only, once, not to private, not to self) and the daily job.
- `tests/e2e/calendar.test.js` (90 checks, in the browser, made-up people and fixed dates): the 14 scenarios.
  1. Birthday sign-in.
  2. A normal day.
  3. Two birthdays on one date, plus sending a wish.
  4. A birthday on Madaraka Day.
  5. Just before and after midnight, including a phone set to another time zone.
  6. Visibility.
  7. Greeting preference.
  8. A second sign-in.
  9. Changing pages.
  10. Phone width.
  11. Dark mode.
  12. Reduced motion.
  13. Moving holidays.
  14. The year end and leap years.

  It also covers adding a farm event, saving settings, what an employee can and cannot do, and the app working before the functions are deployed.

Screenshots are in `docs/screenshots/calendar/`.
