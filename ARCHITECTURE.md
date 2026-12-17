# Baby Tracker · Architecture plan

[Private delivery roadmap](APP_PLAN.md) · [Screen design](DESIGN.md)

## Architecture and packaged database

Use **React Native with Expo, TypeScript, Expo Router, and expo-sqlite**. Use a native development build for engineering and standalone signed builds for acceptance. All household-edition reads, writes, summaries, and timers run on-device. A backend becomes necessary for the proposed hosted sharing service.

| Boundary | Responsibility |
| --- | --- |
| Routes and screens | Thin routes under `src/app`. Today, Timeline and Patterns are tabs. Settings opens from the header. Screens own selection, draft form state, and accessibility announcements. |
| Care workflows | Feature modules under `src/features` implement commands such as start sleep, switch nursing side, log diaper, correct event and prepare handoff. Validate inputs once here for quick actions and full forms. |
| Persistence | `src/db` owns the connection, serialized writes, transactions, migrations, and indexed queries. Screens refresh affected queries after a committed write. SQLite is the source of truth. |
| Native services | Small adapters schedule local reminders, share an export, or pick a backup. Record reminder intent in SQLite and reconcile scheduled identifiers after edits, restores, or permission changes. |

### What ships inside the Android APK

1. Generate `assets/db/starter.db` from versioned SQL during the build. Include schema, indexes, a schema version, and built-in activity types. Family records begin empty. Ensure Metro recognizes the `.db` extension and embeds this asset in the release bundle.
2. On first launch, initialize `SQLiteProvider` with a stable database name such as `care.db` and an `assetSource` referencing the bundled file. Expo imports it into the app’s writable database directory. The signed package carries the template. Each installation owns its live copy. [Expo SQLite asset import](https://docs.expo.dev/versions/latest/sdk/sqlite/#import-an-existing-database)
3. On subsequent launches, open that same copy. Keep asset overwrite disabled. Apply ordered SQL migrations inside transactions, advancing `PRAGMA user_version` only on success. A failed migration should expose recovery and preserve the original records. Build the seed and upgrade fixtures from the same migration history.
4. Bundle JavaScript, font files, icons, and the seed in the native release. Keep remote updates disabled for this private edition. Exercise the first launch with networking off after completing any platform installation or signing checks. Verify each future build on a copy of the previous schema before giving it to the family.

### Core data model

| Table | Key fields and purpose |
| --- | --- |
| `children`, `caregivers` | UUID, display name, optional birth date on child. A local caregiver label records authorship. Authentication comes with remote sharing. |
| `activity_types`, `child_preferences` | Stable built-in activity codes, per-child visibility and shortcut order. Migrations update defaults without resetting customized shortcuts. |
| `events` | UUID, child ID, optional caregiver ID, activity code, start instant, optional end instant, status, recorded time zone, note, created/updated times. Status differentiates a completed point event from an open timer. |
| `nursing_segments`, `volume_entries`, `diaper_entries` | Segments store side and start/end. Volume rows store a canonical mL amount with the entered unit for display. Diaper flags count a mixed change once. Foreign keys tie details to the parent event. |
| `reminders` | Child, activity, local time, recurrence, enabled state, native schedule ID. Let the caregiver choose the time and pause reminders. |

Index events by child and start time, with a second index by child, activity and start time for “last feed” queries. Enforce one active timer per child per timed activity with a partial unique index. A side switch closes one segment and opens the next in one transaction. Start/stop commands tolerate a repeated tap. A stopped timer can be corrected from Timeline.

Persist timestamps on every transition. Compute elapsed time from those timestamps when the app resumes. Store UTC instants and a reporting time zone per child, with local calendar boundaries for summaries. Split sleep that spans midnight across the two days while retaining one timeline event. Keep nursing duration and bottle volume as separate measures. Mark ongoing or incomplete days visibly.

### Ownership, backup and later sync

**Local data.** Keep the live database in app-private storage. Configure and test OS backup exclusions if offering an on-device-only default. Keep names, notes and event payloads out of logs and crash reports. A parent deleting the app or losing the phone needs a backup saved elsewhere to recover the log.

**Portable backup.** Export a versioned household snapshot from a consistent read transaction, including children, caregivers, events, segments, preferences and reminders. Use a maintained library for passphrase-based authenticated encryption of the backup. On import, validate the version, relationships and row counts in a staging database. Show the incoming profiles and date span, confirm replacement, retain a rollback copy, and switch only after validation succeeds. Recreate reminder schedules on the destination phone. CSV serves a different use case: sharing selected readable records with a caregiver or clinician.

**Optional two-phone extension.** Keep SQLite on every phone. Add household invitations, per-child access, a server-side change log, and a local outbox written in the same transaction as each edit. Use operation IDs for safe retries, revisions for conflict detection, and deletion markers for offline clients. If two caregivers edit the same entry offline, preserve both edits for review. Test simultaneous timer starts, access revocation, and reconnecting after several days offline. Manual backup restore replaces one household snapshot and is unsuitable for merging two active phones.

## Implementation map

| Planned location | Concrete responsibility |
| --- | --- |
| `src/app/` | Onboarding, tabs, child-scoped log and event routes, handoff, settings and restore preview. Route parameters carry IDs. Reload data from SQLite when entering a route. |
| `src/features/logging/` | Typed commands for point events, start/stop, nursing side switch, revision-aware edit and delete. Accept a clock and UUID generator for reproducible tests. |
| `src/features/history/` | Read models for last completed feed, live timers, timeline pages, handoff since a chosen instant, and daily totals. All views share the same event definitions. |
| `src/db/`, `assets/db/` | Numbered migrations, seed generator, connection setup, write queue, repositories and indexes. The seed generator closes and integrity-checks the packaged database before bundling. |
| `src/platform/` | Adapters for expo-notifications, file selection, app-private temporary files, sharing and archive encryption. Remove temporary plaintext exports after sharing or on next startup. |
| `src/ui/` | Theme tokens and shared React Native components. Feature screens own their drafts. Persist family preferences in SQLite. |
| Build configuration | Use a development client for engineering and a locally signed Android release APK for handoff. Pin the Expo SDK and native module versions together. Build from the lockfile. |

### A concrete write path

1. “Switch to right” carries the child ID, nursing event ID, current segment ID and transition time. The form retains this input while saving.
2. The serialized writer opens a transaction on a connection with foreign keys enabled. Verify that the event belongs to this child and the expected segment is still open. Close it, insert the next segment and bump the event revision. Roll back the whole transaction if any step fails.
3. After commit, refresh active timers, day totals and last-feed queries for the affected child. A retry with the old segment ID returns the committed state when it matches the intended switch. A conflicting edit prompts a reload.
4. For an end time before its start, keep the form open and ask for a corrected time. On a failed disk write, retain the draft, display “Couldn’t save this entry,” and allow retry with the same operation ID. Gate the success message and reminder changes on a committed write.

Use a unique event ID per new-entry draft and a unique index on the open nursing segment per event. Store a revision integer on each event for conditional updates. Set foreign-key enforcement on every writing connection and bind user-entered values as parameters. Include event ID as a tie-breaker in timeline ordering and pagination. A reminder failure after commit leaves the event available and the reminder pending reconciliation.

### Recovery and verification

Use a versioned archive manifest with format and schema versions, creation time, and per-table counts. Include logical records and stable IDs. Exclude platform notification IDs and regenerate them on restore. Configure the archive library and test decryption on a clean Android installation before depending on that format. Explain that the archive passphrase is required on the replacement device. Keep the passphrase outside the archive.

Validate and migrate imported records in staging. At cutover, pause the write queue and copy validated records into the live database in a single transaction. An interrupted transaction rolls back. Keep a consistent pre-restore snapshot until the restored household passes its first reopen check. For an unreadable database, retain the original file set and offer import from the last good archive. For an unsupported newer schema, show the required update before accepting writes.

| Verification layer | High-value cases |
| --- | --- |
| Pure domain tests | Opposite-side switch, double stop, running session, mL/fl oz display round-trip, sleep across midnight and daylight-saving changes. |
| SQLite integration | Migrate each previously delivered version. Compare seed schema to migrated schema. Inject failure between two nursing segment writes. Verify active-timer constraints and atomic restore. |
| Screen and device checks | Rapid double taps, large fonts, locked phone, app termination, two child profiles, offline cold start, denied notifications, disk-full retry. |
| Private release rehearsal | Install previous signed build with synthetic records, upgrade in place, verify all totals, save an archive, restore on a clean installation. Verify the upgrade on the friend’s Android phone model. |

### If the household needs two active phones

A small hosted Postgres database with managed authentication is a reasonable next step. Scope every remote read and write to an authorized household and child. Pair the second phone using an expiring single-use invitation. Keep remote credentials in platform secure storage. An authenticated change endpoint accepts an operation ID and base revision, commits a change once, and returns a server sequence number. Pull changes after the last acknowledged sequence, apply a page transactionally, then advance the local cursor. A foreground refresh and reconnect trigger are sufficient for the initial two-phone version.

Give both adults a visible last-sync time and pending change count. A concurrent start creates one canonical active timer and a reviewable record of the competing timestamp. Revocation stops future server access. Previously exported or downloaded records require a separate local deletion decision. The maintainer owns hosting cost, access recovery, server backups and a restore rehearsal for as long as sharing is enabled.
