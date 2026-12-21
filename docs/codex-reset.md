# Codex Reset public data integration

This is auxiliary information on the existing ChatGPT / Codex account details screen and the
usage overview. Personal meters, reset times, provider registration, authentication and
`UsageSnapshot` stay unchanged. No backend, new native module, dependency or database migration
is required.

## Contract verified on 2026-12-21

The source is <https://codex.lunarwerx.com/> and the only request is
<https://codex.lunarwerx.com/api/v1/forecast>. A reduced, genuine response sample lives in
`src/data/codex-reset/__tests__/fixtures/forecast.json`; it is a test input, never a runtime
fallback.

| Fields used | Interpretation |
| --- | --- |
| `nearTerm.hours`, `nearTerm.probability` | The near-term window (6 hours) and its probability fraction in `[0, 1]`. |
| `next24Hours.probability` | The next 24-hour probability fraction in `[0, 1]`. |
| `generatedAt` | Source update timestamp (`updated_at` in the normalized model). |
| `lastResetAt` | Exact ISO timestamp of the latest confirmed global reset, nullable. |

Probabilities are converted with `Math.round(probability * 100)` to integer percentages from 0
to 100; missing or invalid values become `null` and display as unknown. A forecast is not a
promise. `forecastSchema` validates fractions in `0..1`, timestamps and `nearTerm.hours`, strips
every other field (`apiVersion`, `refreshIntervalSeconds`, low/high bounds, etc.) and is
idempotent on both fresh network JSON and the normalized shape stored in SQLite. `recentGlobalReset`
returns the confirmed reset only when `lastResetAt` parses to a finite epoch and is within the
24-hour window (`RECENT_RESET_WINDOW_MS`), allowing at most 60 seconds of clock skew in the
future.

## Requests, cache and isolation

- Public data is **off by default**. The Codex detail screen asks for explicit consent to
  `codex.lunarwerx.com` before enabling an app-wide switch for the odds and recent global reset
  status. The bilingual dialog identifies this independent service, explains 6-hour / 24-hour
  probabilities and the possible one-time local notification for a reset within the last 24
  hours, and states that API keys, ChatGPT access tokens, account IDs and personal usage are
  never sent. Canceling leaves the switch off. Every re-enable asks again; no personal provider
  configuration is changed.
- Versioned consent (`codex-reset:consent:v2`) is saved in existing local settings, with source
  and acceptance time. Missing, invalid or unreadable consent fails closed. Foreground query,
  manual refresh and background service all check it before public HTTP. Disabling hides all
  public sections, cancels their queries and aborts in-flight fetches; late responses are
  discarded. Already sent requests cannot be recalled. Persistent response cache and rate-limit
  gates remain on-device so re-enabling cannot bypass request limits. Failed settings writes are
  reported to the user; failed opt-in never enables requests. The previous `codex-reset.com`
  consent and v1 cache prefix are not reused.
- `CodexResetService` reuses `requestJson` and native React Native fetch. Requests contain only
  `Accept: application/json` and `User-Agent: AIUsage/1.0 (+https://github.com/nextroad-dev/AIUsage)`.
  It never receives credentials or account identifiers. User-Agent is explicitly set for native
  iOS/Android readers; the actual header on devices must be checked on a development build.
- Successful requests and retries are at least five minutes apart. Language/account changes share
  the same requests.
- TanStack Query shares foreground data. The app-wide service deduplicates in-flight requests
  and shares the network gate with manual refresh and headless background refresh. Query retries
  are disabled; periodic loads retry through the service's persistent exponential backoff (using
  the existing helper, up to 30 minutes). Non-rate-limit HTTP 4xx back off for an hour.
- HTTP 429 respects both forms of `Retry-After` (seconds and HTTP date), with an origin-wide
  persistent gate. Manual refresh does not bypass that gate. Concurrent requests already in
  flight when a 429 arrives can finish; new loads wait.
- Fetch aborts after eight seconds. A failure preserves the last valid response. Attempt gates
  are reserved before network I/O so interrupted tasks do not immediately retry after a restart.
  Persistence failure still leaves the in-process cache usable. `refresh()` returns the loaded
  `CachedData<Forecast>` entry so global reset alerting can inspect the fresh result without an
  extra HTTP request.
- Versioned cache envelopes are stored in existing SQLite settings keys (`codex-reset:v2:*`;
  only `forecast` and the origin retry gate are written). Both stored envelopes and external JSON
  are checked with Zod. No personal snapshot/health rows are written. Old copies are marked when
  the last request failed, the source/fetch timestamp is missing or at least 15 minutes old, or
  the published expiry has passed. Old odds are never silently presented as fresh. Successful
  fetch time never substitutes for an old source update time.
- Polling runs only while the details route is focused and the native AppState is active. Global
  personal refresh starts auxiliary work without awaiting it; public failures or a slow source
  cannot delay personal snapshots or alerts. The background task joins that public work after the
  personal cycle. Background execution is controlled by iOS/Android and can be interrupted.
- Public 401/403 is a data-source failure, never a rejected ChatGPT credential. Public data
  failure is never evidence of an OpenAI outage. Old odds are explicitly labelled as old data.

The details card displays **Data: codex.lunarwerx.com** once, linked to
<https://codex.lunarwerx.com/>, next to the source update time. README and this document carry the
credit too. Do not replace the on-screen credit with an About-page link. No data is republished
via an API.

## UI and alerts

One "Reset chance" section on the Codex details screen, built from `Section`, `Button`, `Notice`
and theme colors. Off, the section is a single "Turn on" button that opens the consent dialog;
there is no disabled-state intro paragraph. On, it shows a green `Notice` at the top when the
latest confirmed global reset is within 24 hours ("Global reset occurred {ago}"), then the two
odds side by side: "Next 6 hours" and "Next 24 hours", each a large accent percentage with a word
band (`chanceBand`: under 15% low, 15-39% possible, 40% and up high). Below them sits fetch error,
stale warning, source updated time using `generatedAt`, the clickable credit and a "Turn off"
button. No static footer paragraph.

The usage overview adds a compact `ResetChanceLine` after opt-in: the same green recent-reset
`Notice` appears above bounded rows "6H reset chance" and "24H reset chance" with accent bars and
bands that match the quota-row grid. It never changes an account's status.

All interface copy is English and Chinese; `Intl.DateTimeFormat` follows the app language and
device timezone for the source time.

Global reset notifications are one-time local notices driven by the same public forecast:

- `evaluateGlobalResetAlert` in `src/alerts/early-reset.ts` fires only when alerts are enabled,
  `earlyReset` is on, an automatic Codex account exists, and `recentGlobalReset` finds a confirmed
  `lastResetAt` within 24 hours. The event uses `ruleId: codex|global-reset` and
  `cycleKey: codex:global-reset:<lastResetAt>` so `alert_state` deduplicates it once per reset
  across restarts. Title and body include the `codex.lunarwerx.com` source credit.
- `refreshPublicData` in `src/data/services.ts` checks consent and an automatic Codex account,
  calls `codexReset.refresh()` once, evaluates the alert and dispatches it through
  `dispatchOneOffAlert`. That helper checks `alert_state`, notification permission and OS
  acceptance before marking fired, and never calls the scheduled-notice withdrawal used by
  per-meter alerts, so existing `|window-reset` notifications are left untouched.

## Verification

Unit tests cover real LunarWerx response parsing, idempotent cached parsing, malformed/missing
fields, fraction-to-percent rounding, 24-hour recent reset boundaries, probability bands, the
single endpoint, native request headers, both 429 forms, timeout, persistent offline cache,
freshness flags, errors isolated from personal Codex/other provider refresh, explicit consent
and v2 keys, default-off/manual/background gating, persistence, multi-screen revocation,
in-flight abort and discarded late results, recent-reset banners (shown at 3h, hidden at 25h) in
both UI surfaces, one-time global reset alert evaluation, `alert_state` deduplication and
preservation of scheduled `window-reset` notices.

Run the project's typecheck, lint, Jest and probe tests. Device checks still required:

1. Open a Codex account in iOS/Android development builds. Confirm there are no public requests
   before agreeing, cancellation leaves the switch off, and disabling stops foreground/background
   reads after restart. Enable and inspect actual outgoing User-Agent
   and confirm no auth or account headers appear on the public request.
2. Verify local event times in a non-UTC zone and change English/Chinese plus theme/accent.
3. Check small-screen wrapping, large accessibility font sizes, the source link,
   VoiceOver/TalkBack and reduced motion.
4. Go offline/restart after a successful fetch; verify old public data stays visible with warnings
   while personal refresh remains independent. Test 429 using a controlled mock, not by hammering
   the public service.
5. Background/foreground repeatedly within five minutes; inspect request counts. Verify a recent
   global reset banner and notification, and confirm a scheduled window-reset notification is not
   withdrawn. Background work is best effort, never a guarantee of timely reset detection.
