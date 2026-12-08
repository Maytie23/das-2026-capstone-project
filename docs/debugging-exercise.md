# Build 8 Debugging Exercise: Cross-Tier Waitlist Advancement

## Context

This is a self-authored debugging exercise based on a real Build 8 Stage 4
development defect. The instructor's separate debugging exercise handout was
not available; this write-up is not instructor-supplied or instructor-approved.

## Observed symptoms

When timed offers on more than one ticket tier expired in the same maintenance
run, FIFO advancement did not reliably proceed for every affected tier.
Attendees waiting behind expired offers could therefore remain waiting even
though the offers' reserved seats had been released. Seat releases and offer
expiry both need to trigger advancement for the tier whose inventory became
available.

This historical symptom is recorded in the Stage 4 development notes in
`docs/ai-log.md`. The original defective implementation could not be recovered
from the available Git history: the relevant Stage 4 work is part of the
current uncommitted Build 8 worktree, and the visible commits predate it.
Accordingly, the reproduction below exercises the current regression test; it
does not recreate or claim to run the historical defective code.

## Expected behaviour

Each ticket tier has its own FIFO queue and inventory. When seats become
available for a tier, that tier's first eligible waiting entry should receive
an offer, subject to available quantity. When offers for multiple tiers expire
together, each affected tier should independently release its offered
inventory and advance its own queue. Work on one tier must not prevent or
substitute for advancement on another tier.

## Reproduction scenario

The current-code regression is
`advances FIFO independently for multiple tiers expiring in one maintenance run`
in `test/waitlist.test.js`. The test is parameterized over both the memory and
SQLite repositories.

Its verified setup and steps are:

1. Create a published event with two ticket tiers, each with capacity one.
2. Sell out both tiers, then add two FIFO waitlist entries to each tier.
3. Cancel one booking on each tier. The first attendee in each queue receives
   an offer for that tier.
4. Advance the injected clock to the offer expiry and run maintenance.
5. Check that the first attendee behind each expired offer now has an active
   offer for the corresponding tier.

This current regression scenario checks the expected outcome after the
correction. It is not evidence that the old defective version was executed.

## Root cause

The verified defect was in batch expiry handling: advancement had to be
performed for every tier affected by the expired offers, not treated as a
single global or single-tier advancement. The available development note
confirms the correction as advancing every affected tier independently in
both repositories. Since the earlier broken source is unavailable, this
description does not claim a more specific historical code shape than the
evidence supports.

## Investigation process

The investigation checked:

- `src/repositories/memory.js` for offer creation, expiration, and
  `offerNextForTier`.
- `src/repositories/sqlite.js` for `expireOffersLocked`,
  `offerNextForTierLocked`, and the transaction used by
  `expireWaitlistOffersAndAdvance`.
- `src/services/waitlistService.js` and the maintenance invocation path.
- `test/waitlist.test.js` for per-tier FIFO, expiry, and multi-tier regression
  coverage.
- `docs/ai-log.md` for the recorded Stage 4 independent-review correction.
- Available Git history and current worktree status to determine whether the
  original defective implementation could be recovered.

The development note documents the cross-tier correction; current repository
code and the regression test verify the corrected behaviour. The history does
not contain the original defect for an old-versus-new source comparison.

## Correction

The memory repository records the tier IDs whose active offers expire, releases
each offer's reserved quantity, marks its offer and waitlist entry expired,
then calls `offerNextForTier` for every recorded tier.

The SQLite repository performs expiry and advancement in a transaction. Its
expiry helper returns the set of affected tier IDs after conditional offer
expiry and offered-inventory release. The caller invokes
`offerNextForTierLocked` for each affected tier before committing. Other
single-tier seat-release paths invoke the advancement helper for the tier
whose seats they released. This keeps FIFO progression and inventory changes
tier-scoped while preserving the SQLite transaction boundary.

## Regression coverage

`test/waitlist.test.js` runs the waitlist/timed-offer cases for both
repositories. Relevant existing test names include:

- `advances FIFO independently for multiple tiers expiring in one maintenance run`
- `expires offers at 10 minutes, releases exactly once, and advances FIFO`
- `creates offers after seat release, strictly FIFO, reserves offered seats, and accepts once`
- `concurrent maintenance executions cannot create duplicate offers`
- `concurrent seat releases create only one offer for the same inventory`

The multi-tier test verifies independent FIFO advancement for two tiers after
the same maintenance run. The seat-release test verifies the immediate
single-tier path.

## Verification

The focused regression suite was rerun against the current code:

```text
node --disable-warning=ExperimentalWarning --test --test-reporter=spec test/waitlist.test.js
ℹ tests 28
ℹ suites 2
ℹ pass 28
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

The two suites are the memory and SQLite repository variants. This is focused
test evidence, not a new full-suite result. The Stage 4 development note in
`docs/ai-log.md` separately records a full-suite result of 413/413 across 70
suites at that earlier development point.

## Lessons learned

- Keep waitlist state and inventory tier-scoped; an event may have several
  independent ticket-tier queues.
- When a batch operation changes multiple tiers, collect all affected tier IDs
  and advance each queue independently.
- In SQLite, expiry state changes, reserved-seat release, and FIFO advancement
  belong within the same transaction so a failure cannot leave only part of
  the transition committed.
- Keep memory and SQLite implementations aligned and run the same behavioural
  regression against both.
- A current passing regression verifies the corrected behaviour; it does not
  by itself reproduce an unavailable historical defect.
