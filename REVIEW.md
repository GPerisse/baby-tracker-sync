# Baby Tracker review

The project already separates the SQLite schema, logging rules, screens and Android services. Transactions protect nursing side switches, a unique index prevents duplicate active timers per child and activity, and the seed test compares a fresh installation with the migration path. The areas most likely to affect a household are record accuracy, recovery and Android behavior.

## Brazilian Portuguese and Android navigation

The interface uses Brazilian Portuguese on every device. Day-first date fields convert to local ISO date keys before saving. The share screen exports Portuguese CSV headings and activity names. Household backups continue to use the original storage format.

In Expo Go on an Android 16 emulator at 1080 × 2340, the three tab icons were centered at x=180, 540 and 900. The menu reached the bottom edge with system navigation hidden. Swiping up moved the menu above the three-button or gesture bar. After three seconds the bar hid and the menu returned to the bottom. Opening Settings during a reveal kept the system bar visible until returning to Hoje.

At default text size, the last diaper row ended 46 pixels above the menu both before and after recording a diaper. Scrolling revealed Atividades recentes. At 200% text size, the overview scrolled to accommodate the additional lines.

Android headings now use DM Sans. At 115% text size the shortcuts switched to two columns, keeping Mamadeira and Amamentar intact. At 200% all three tab labels remained readable.

[Today](artifacts/previews/android-16-today-overview.png) · [After scrolling](artifacts/previews/android-16-recent-activity.png) · [System buttons after a swipe](artifacts/previews/android-16-today-buttons.png) · [Gesture bar after a swipe](artifacts/previews/android-16-today-gesture.png) · [200% text size](artifacts/previews/android-16-today-large.png)

## Caregiver workflow review

| Finding | Change |
| --- | --- |
| Sleep controls shared an accessibility element with timer text. | The spoken summary and the start, stop, and side-switch buttons have separate focus targets. The sleep image yields its space at larger text sizes. |
| Caregivers had to scroll horizontally to discover all six activities in the log form. | The choices wrap into visible rows. Today groups each child's pinned actions under Quick log. |
| A filtered, empty Timeline repeated Add entry and offered no way to clear the filter in place. | The empty state names the selected activity and date, and offers Show all activities. Opening a day from Patterns resets the activity filter. |
| Restore appeared before routine backup tools. | The data tools lead with backup and CSV. Restore remains directly accessible from first-run setup. |

On an iPhone 16 simulator, the walkthrough exercised the rendered controls with a fictional child. It covered required-name validation, quick diaper logging and undo, bottle logging and editing, sleep start and stop, nursing side switches, handoff, and the path from a chart to a day's entries. Visual checks covered day and night themes and the sleep action at an accessibility text size. Android verification covered TypeScript, all 16 automated tests and the Metro bundle. Physical-device touch, screen-reader navigation and release installation remain device checks.

[Today in daylight](artifacts/previews/today-day.png) · [Today at night](artifacts/previews/today-night.png) · [Night handoff](artifacts/previews/handoff-night.png)

## Corrections in this build

| Area | Finding and change |
| --- | --- |
| Event edits | The editor used to round timestamps to whole minutes and recreate nursing segments on every save. Unchanged fields now preserve precise timestamps and individual switches. Moving a feed shifts its segments by the same interval. |
| Dates | Invalid calendar dates and skipped daylight-saving times could silently change the time of an entry. The app now rejects those inputs. Birth dates use the same calendar check. |
| Backup | Restore now waits for earlier writes and takes its snapshot while holding its place in the queue. The replacement transaction checks relationships, counts and database integrity before committing. A newer database cannot be overwritten by this build. |
| Restore preview | Changing the passphrase clears the previous preview. The preview shows the recorded date range. After replacement, the app clears previous notification schedules before recreating reminders. |
| Archive tests | The tampering test could randomly leave the encrypted file unchanged. It now always changes the first character. Tests also cover failed cutover, queue ordering and incompatible schemas. |
| CSV | The app reads a child's entries by indexed start time across the whole local date range. It rejects reversed ranges, batches large nursing histories, and prefixes formula-like text with an apostrophe for spreadsheets. |
| Android | The Docker build uses the locked dependencies and a separate release signing step. The app excludes overlay and broad legacy storage permissions. |

## Recommended next work

1. **Rehearse recovery and updates on a phone.** With fictional records, start two timers, force-stop, reopen offline, export, and restore onto a clean install. Install a higher version code signed with the same key over the first install. Check child selection, notes, exact side times, and reminder delivery after reboot and permission changes.
2. **Make recovery survive an app restart.** The restore transaction protects against failed writes. The pre-restore snapshot is currently returned in memory and discarded by the screen. Keep an app-private recovery copy through a successful reopen. A severely damaged database may prevent reading that snapshot, so add a separate recovery path that preserves the damaged files and opens a verified replacement.
3. **Exercise failure cases on Android.** Test a full disk, a large encrypted archive, cancellation of the share sheet, and a receiver that reads an attachment late. Verify the saved file by reopening it. Test notification denial, schedule failures and repeated restores for missing or duplicate alerts.
4. **Improve one-handed use.** Test TalkBack, large text and night mode on a small phone. Replace manual date and time fields with accessible pickers, give invalid deep links a useful fallback, and add a distinct launcher icon. Confirm the household's language before translating hard-coded screen text.
5. **Prepare for maintenance.** Put the project under private version control, run verification and the unsigned Android build in CI, and keep release keys outside source control. Extend the seed generator to apply all migrations before adding schema version 2. The current generator extracts only the first migration.
