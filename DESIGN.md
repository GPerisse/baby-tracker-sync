# Baby Tracker design

[Private delivery roadmap](APP_PLAN.md) · [Architecture](ARCHITECTURE.md)

## Visual and interaction style

Design for a caregiver reading at arm’s length in a dim room. Put the baby’s name and active timer above everything else. Use the largest type for the answer a parent came to find, such as “Asleep · 42 min.” Pair relative times with exact times in the log.

| Element | Design choice |
| --- | --- |
| Day palette | Paper background `#FAF7F1`, ink text `#302E29`, forest buttons `#385645` with cream text. Use muted lavender, peach, and blue as small activity accents. |
| Night palette | Background `#1B201D`, surface `#252C26`, text `#F1EDE2`, sage action fill `#BCD1B7` with dark text. Follow system theme with a manual override. Carry the theme through forms and confirmation sheets. |
| Type and spacing | Android uses DM Sans Bold for 34-point page titles and 21-point journal headings. iOS uses Instrument Serif at 44 and 28 points. DM Sans carries 16-point body text, controls, and 32-point tabular timer values. Support system font scaling. Start with 16-point margins and an 8-point spacing rhythm. |
| Controls | Give main actions at least 48 × 48 dp on Android. Use a verb and an icon together, such as “Start sleep.” Move an active timer’s stop button to a stable position to prevent accidental taps as content changes. |
| Accessibility | Give each timer a spoken summary on focus. Announce start and stop once. Support screen readers, reduced motion and large text. Directly label chart series and provide a list alternative. Test text contrast in both themes. |

The welcome screen and sleep timer share a bundled nursery still life. The image dims at night and yields its space to the timer at larger text sizes.

On Android, center each 32 dp icon above its label in an 84 dp bottom menu. Allow the menu to grow with text size. Hide the system navigation bar on the three main tabs and let the menu reach the bottom edge. An upward swipe from the bottom reveals the system controls for three seconds. Move the menu up by the height of the controls while they are visible. Show the system controls on forms and detail screens.

On Today, use the space above the menu for the overview ending with the last feed and diaper card. Start recent activity below the first screen. Allow the overview to scroll when extra timers or larger text need more space.

A Today screen with example entries reads in this order.

```text
Mila ▾                                   Settings
Today                                 Tue, 2 Jun
Asleep                                    42:00
Started at 02:28                      Stop sleep

Quick log                          All activities
Log bottle        Nurse        Diaper        Stop sleep

Last feed       02:10 · Nursed · Right side last
Last diaper     01:46 · Wet


Recent activity                           Handoff
02:28  Sleep started
02:24  Nursing ended · 14 min

Today                Timeline            Patterns
```

## Screens and paths

Keep Today, Timeline and Patterns as the three stable bottom tabs. Open the child selector and Settings from the header. Logging and editing use the same sheet, expanding to a full screen when large text or the keyboard needs space. Opening an entry from Patterns and using the Android Back gesture or button should return to the same date and filter.

| Screen | What the caregiver sees and does | Empty, error or completion state |
| --- | --- | --- |
| Welcome | “Set up this phone” and “Restore a backup.” Setup asks for a display name and preferred units. Offer shortcut choices after the first successful entry. | Restore returns to the preview before it changes the household. A new profile opens an empty Today with working actions. |
| Today | Header names the child. Top section shows ongoing sleep or time since the last recorded wake-up. Show a nursing timer alongside sleep when both are active. Last feed and diaper follow. | Without a recorded wake-up, show “No wake-up logged” and a sleep action. Changing children immediately changes the cards and labels on all actions. |
| Log activity | Diaper opens three big choices that save immediately. Bottle and pump open a numeric amount, unit, time and optional note. Nursing opens Left/Right, followed by switch and stop. | Confirm a quick save with “Wet diaper saved · Undo.” For a form error, focus the field and preserve the other values. During a save, keep the action in place and block repeat taps. |
| Timeline and edit | Day heading, activity filter, time-ordered entries with clock time, duration or amount, and caregiver if known. Tap a row to correct it. Keep Delete apart from Save. | On a day with no entries, show the date and “Add entry.” After an edit, return to the original day or offer “View entry” when its corrected date has changed. |
| Handoff | Default to the current day with “Since…” to choose the start of the shift. Lead with current state and last-known feed/diaper, then list shift totals and caregiver notes. | If the last feed predates the shift, label its actual date and time. For an empty shift, show “No entries in this shift” and retain available last-known facts. |
| Patterns | Day/week selector, units beside each value, a seven-bar sleep chart, totals for feeds and diapers, and a readable per-day breakdown. Tap a day to inspect the underlying records. | Mark today “In progress.” Mark days without logs “No entries.” Spoken labels include the date, metric, value and unit. |
| Settings and reminders | Child profiles, shortcuts, units, appearance, reminders, data tools, and build number. Let users preview a reminder and select a generic lock-screen message. | Explain denied notifications where the reminder is configured. Keep the desired schedule available for retry after permission changes. |
| Backup and restore | Separate “Share activity CSV,” “Back up household,” and “Restore household.” Display the selected child and dates for CSV. Backup creation asks for a passphrase and where to save the archive. | Restore preview shows archive date, children and entry counts, plus what is currently on the phone. “Replace household” requires confirmation. A failed passphrase leaves the file selected for retry. |

### Two flows to prototype before coding every screen

**Forgot a bottle yesterday.** Timeline → Yesterday → Add entry → Bottle. Prefill yesterday’s date, show the time explicitly, and focus amount. After Save, return to yesterday with the new row visible. Updating an old entry must leave today’s latest feed intact when a newer feed exists.

**Handing over at 06:00.** Today → See handoff → Since midnight. For the sample night, the first lines could read “Asleep since 05:35,” “Last feed 04:50 · Bottle · 80 mL,” and “Last diaper 05:12 · Wet.” Follow with shift totals and notes. A caregiver can read this screen aloud without interpreting a chart.

### Component and layout handoff

Build shared components for the child selector, active timer, last-activity row, quick action, event row, unit input, and export preview. Each has a spoken label and a visible pressed, focused and disabled state where applicable. Keep the timer’s stop control separate from the shortcut grid. At large font sizes, stack values under labels and let actions wrap onto additional rows. Use locale-aware dates, decimal separators, 12/24-hour time, and singular/plural units. Put labels in translation resources so the friend’s preferred language can be supplied without changing layouts.

Use persistent text for anything the caregiver must act on. A save acknowledgement may fade, but an ongoing timer, failed write or pending restore stays visible until resolved. Returning from the background should immediately display the recalculated elapsed time. Display the child’s name again in an open sheet and tie the draft to that child until it is saved or discarded.

### Design sign-off on the actual phone

Use fictional entries. Try the same tasks in daylight, in a dim room, and at the friend’s preferred text size. Measure the two-tap wet diaper action from Today, ask which side was last used without prompting, and have the friend correct a bottle logged on the previous day. Then enable Android TalkBack and verify that the child, action, result and recovery control can each be identified. Resolve any wrong-child save, inaccessible stop button or ambiguous last-feed time before handoff.
