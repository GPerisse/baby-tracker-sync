# Baby Tracker · Product and implementation plan

Build a React Native app that answers three questions from the first screen: When did the baby last eat? How long have they been asleep or awake? What does the next caregiver need to know? A parent should be able to install it, turn on airplane mode, and use it for an entire night.

This edition is a gift for one household. Deliver a signed release APK on your friend’s Android phone, along with an encrypted backup they can restore and an update you have rehearsed over their installed version. Assume one shared phone until the family identifies a second phone where logging is essential. A caregiver handoff works on that same phone from day one.

Use the [architecture plan](ARCHITECTURE.md) for data contracts, storage and recovery, and the [design plan](DESIGN.md) for screen flows, interaction states and acceptance criteria. The roadmap below covers the work from the first conversation through maintaining the installed app.

## What to take from the two apps

| Reference functionality | What to build | Why it earns its place |
| --- | --- | --- |
| Nara’s configurable activity log and caregiver handoff | Let parents pin their frequent actions. Show the last feed, diaper, and sleep together with a short shift summary. | A caregiver can take over without scrolling through a night of entries. [Nara Baby feature listing](https://apps.apple.com/us/app/nara-baby-pregnancy-tracker/id1444639029) |
| Huckleberry’s two-sided nursing timer and broad one-touch tracking | Start sleep or nursing from Today. Remember the last nursing side. Log a bottle, pumping session, or diaper retrospectively. | Parents can record what is happening with one hand and fill in missed details later. [Huckleberry feature listing](https://apps.apple.com/us/app/huckleberry-baby-tracker/id1169136078) |
| Huckleberry’s sleep summaries and nap timing | Include elapsed awake time and a seven-day sleep chart first. Later, show a typical nap window derived from the child’s own recorded history. | The elapsed timer works on day one. A historical range earns screen space once there is enough data to explain it. [Huckleberry sleep reports](https://huckleberrycare.com/blog/how-to-access-enhanced-sleep-reports-on-huckleberry) |
| Both apps’ multi-child and caregiver support | Give every event a child and an optional caregiver. Make the selected child visible on every logging screen. Add invitations and cross-device updates in the sharing release. | Families with twins can switch children safely, and the same log can later serve two phones. [Nara Baby FAQ](https://nara.com/pages/nara-baby-app-faqs) · [Huckleberry feature listing](https://apps.apple.com/us/app/huckleberry-baby-tracker/id1169136078) |
| Nara’s parent journal and routines, Huckleberry’s solids tracking | Offer optional modules after launch. Start with growth measurements, first foods and custom routines. Give a parent journal its own private space and sharing controls. | A newborn’s home screen stays short while the product can grow with the family. [Nara Baby feature listing](https://apps.apple.com/us/app/nara-baby-pregnancy-tracker/id1444639029) · [Huckleberry feature listing](https://apps.apple.com/us/app/huckleberry-baby-tracker/id1169136078) |

Defer coaching, chat, clinical interpretation, and watch apps. The household can use the recording and handoff tools independently of these features. Watch support makes sense once the phone’s start, stop, edit, and recovery flows are stable.

## First release experience

**Onboarding.** Ask for a child’s display name, offer unit preferences, and open Today. Birth date and caregiver labels are optional. Request notification permission when the parent creates their first reminder.

| Surface | Main interaction | Details that matter |
| --- | --- | --- |
| Today | Child selector, active timers, last feed and diaper, pinned actions | One tap starts sleep. Tapping Diaper then Wet saves a change and exposes Undo. Bottle entry opens a numeric field with the unit visible. An empty card offers the first logging action. |
| Log sheet | Record now or enter an earlier time | Nursing supports left/right segments and switching sides. Bottle and pumping entries record volume separately. Diapers support wet, dirty, or both. Notes are optional. Save and correction controls remain within thumb reach. |
| Timeline | Browse and filter a child’s events by day and activity, open one to edit or delete | The handoff view starts at a caregiver-selected time, such as the start of a shift. It includes last feed amount or side, last diaper, ongoing sleep, and notes from that period. A late entry appears at the time it happened. |
| Patterns | Switch between a day and the last seven days | Show sleep duration, bottle volume, nursing time, and diaper count with units. Each day has a text summary. Distinguish “no entries” from a measured zero. Tapping a bar opens the underlying day. |
| Settings | Manage children, activity shortcuts, units, reminders, backup and export | Offer a child- and date-scoped CSV for sharing and a full household backup for moving phones. Explain which data will leave the device before opening the share sheet. |

**Example night shift.** At 02:10 a parent taps “Nurse left,” switches sides at 02:18, and stops at 02:24. The timeline shows one 14-minute feed with 8 minutes left and 6 right. At handoff, the next caregiver can see the last side and time even if the phone was locked between taps.

## Delivery roadmap for one household

Plan for roughly **four to six focused developer-weeks** for one experienced React Native developer, Android, and one shared phone, followed by a week of ordinary use with the family. This is a planning estimate. Simultaneous logging from two phones also adds a service to operate. Decide that scope before estimating it.

| Stage | Work in dependency order | Evidence to finish the stage |
| --- | --- | --- |
| 1 · Understand the household | Spend 30 minutes with your friend. Record phone model and OS, preferred language and units, which adults log care, whether they use separate phones overnight, what they currently write down, and where they can keep a backup. Use English sample copy until their language is known. | A sample night shift in their words, their three most frequent actions, and a primary device. If separate phones are essential, include the sync extension in the delivery scope here. |
| 2 · Prove private installation | Create the Expo TypeScript project, pin compatible dependencies and the package manager lockfile, choose a permanent Android application ID, configure release signing, bundle the SQLite seed, and build one working diaper action. Install build 1, log a change, then install build 2 over it. | On Android the app works disconnected from the development machine, including after reboot. An in-place upgrade preserves the entry. Resolve signing access before building the remaining screens. |
| 3 · Test the design | Walk through Today, nursing side switch, yesterday’s bottle correction, and a handoff with sample entries. Try the compact layout at night and with the phone held in one hand. | Your friend can find the last nursing side unaided and record a wet diaper in two taps. Adjust shortcut order and labels before filling out all forms. |
| 4 · Build daily logging | Implement child setup, persistent sleep and nursing sessions, bottle and pumping volumes, diapers and notes. Add backdating, editing, undo and child switching. | Replay the example shift. Lock the phone mid-feed, reopen, switch sides, and check the duration. Repeat with two child profiles to catch accidental cross-child writes. |
| 5 · Build recall and handoff | Add filtered history, shift summaries, day/week totals, preferences, and user-set local reminders. | A correction updates Today, Timeline, Handoff and Patterns. An overnight sleep divides correctly at midnight. Denying notifications leaves logging usable. |
| 6 · Prove recovery | Add scoped CSV export and encrypted household backup/import. Use synthetic family records to test migration, low storage, interrupted restore, wrong passphrase, and an archive from a newer version. | Restore a known backup on a clean installation. Counts, nursing segments, running timers and settings match. A failed import preserves the current household. |
| 7 · Deliver the private build | Rehearse the update on a test installation. Give the friend the installer or private install link, build number, short installation/backup instructions, and a way to contact you. Help them make the first off-device backup. | They can install, record, correct and export unaided. The maintainer can reproduce the build and deliver an in-place update. |
| 8 · Settle into everyday use | After one night ask what was hard to record. After seven days ask which totals or shortcuts they used. Fix lost entries, timer errors, recovery and accessibility issues first. | Confirm that the family wants to keep using it, that the backup is reachable, and who will provide the next update. This is the completion point for the private edition. |

## Getting it onto the phone

**Build locally on the Mac.** Generate the Expo Android project with `npx expo prebuild --platform android`. Open its `android` folder in Android Studio and choose **Build → Generate Signed Bundle / APK → APK**. Select the release keystore and release variant. Back up the keystore and its password separately. Use the same application ID and signing key for every update, and increment the Android version code. [Android signing](https://developer.android.com/studio/publish/app-signing)

**Install privately.** Give your friend the signed APK, open it on their Android phone, and approve installation from that file source if prompted. Rehearse this during stage 2. Where developer registration applies, Google offers a free limited-distribution path for up to 50 devices. [Android developer verification](https://developer.android.com/developer-verification)

**Updates and support.** For each handoff, keep the tagged source revision, lockfile, build number, database version, and signed artifact together in private storage. Keep credentials in a password manager. Before an update, have the family save a fresh encrypted backup somewhere they control. Install over the existing app and check the child profile, last event and active timer. If a migration fails, preserve the data, stop new writes and deliver a corrected newer build. Use an earlier backup for recovery only after preview and confirmation. For support, start with the OS version, app build number and steps to reproduce using fictional records.

**Changing phones or retiring the app.** Export a fresh household backup, transfer it privately, install on the replacement phone, and preview and restore the household. Check a recent entry, older history, reminders and any running timer before retiring the old phone. If maintenance ends, leave the family a readable CSV per child, the encrypted archive, and instructions for retrieving both.

## Extensions the family can choose

| When it becomes useful | Increment and completion check |
| --- | --- |
| Two adults need to record on separate phones | Build the household sync extension in the architecture plan. Prove that two offline edits survive reconnection and both phones agree on the active timer before the family relies on it. |
| They start recording measurements, foods or routines elsewhere | Add optional growth entries with dated weight/length/head circumference, solids with food and observation, or named routines. Add the new records to Timeline, export, backup, and upgrade tests in the same increment. |
| They ask when naps usually happen | Show a descriptive range from this child’s completed log entries. Display the sample size and date range, suppress sparse data, and check estimates against held-out days before offering the feature. |
| A parent wants their own journal | Define who can open, export, restore and share it before implementation. On a shared phone, private parent entries need a separate access boundary. |

