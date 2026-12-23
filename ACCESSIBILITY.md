# Accessibility

ArkeBraid aims to make its web interface usable with a keyboard, touch, larger
text and assistive technology. Our target is WCAG 2.2 AA. A full conformance
assessment is pending.

## What we have tested

- **Keyboard:** Browser tests cover moving Kanban cards, cancelling a keyboard
  drag with Escape, and keeping and restoring focus in the mobile navigation
  drawer.
- **Moving tasks without dragging:** Open **Move** on a Kanban card to change
  its status or, when manual ordering is enabled, move it above or below a
  sibling. The browser suite verifies that dragging, keyboard dragging and
  explicit move actions update the same task.
- **Browser and layout checks:** Automated Chromium and Playwright WebKit
  tests cover selected accessibility checks with axe, narrow layouts and
  enlarged text. See the [interface verification guide](docs/INTERFACE.md#verification).
- **Physical iPad in Safari:** Manual checks covered editing and saving a task
  with the onscreen keyboard, touch reordering in Kanban, opening a question
  and saving a task with VoiceOver, and reaching navigation, Save and Back at
  200% page zoom.
- **Decisions:** The browser suite checks the decision list, its pagination and
  the task-linked decision view in a narrow window, and navigates from a linked
  decision to the existing task detail. The decision detail exposes its state,
  revision, origin and exact times through native `details`/`summary`
  disclosures, so the same content is reachable by keyboard and touch.

## Gaps in test coverage

Manual checks with VoiceOver covered selected flows. Broader screen reader
coverage, including TalkBack, and manual testing with an external keyboard or
trackpad on iPad are still pending. The iPad checks used Safari in a regular
window.

## Report a barrier

Use the [GitHub bug report form](https://github.com/abbottis/ArkeBraid/issues/new?template=bug.yml)
to tell us what you tried, what happened and what you expected. If available,
include the ArkeBraid version, browser, device and relevant settings or
assistive technology. Screenshots, recordings and disability information are
optional.
