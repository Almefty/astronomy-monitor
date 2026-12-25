# Astronomy Monitor — rules for working on this project

> Instructions for AI coding agents (this file is read by [Claude Code](https://claude.com/claude-code)).
> Human contributors: the same rules apply; start with `README.md`.

Astronomy dashboard: one Cloudflare Worker (`worker/`) serves `/api/*` and a static
TypeScript + D3 frontend (`src/`). Live at https://astronomy-monitor.almefty.workers.dev.
Code: public repository https://github.com/Almefty/astronomy-monitor (MIT; the old private history is
archived as `Almefty/astronomy-monitor-archive` — don't push there). Read `README.md` (architecture,
commands) and `TASKS.md` (state, known issues, lessons) first.

## Hard constraints
- **Cloudflare free plan only.** No paid services, no databases (D1/KV/R2/Durable Objects), no cron
  triggers or background jobs. Data is fetched only when the visitor presses a refresh button — the one
  approved exception is **Live mode** (v2): opt-in, off on every visit, only while the tab is visible,
  per-feed intervals within upstream limits (see `src/core/live.ts`).
- **Workers Cache + rate limit (2026-10-14):** `/api/*` enters the front Worker (`worker/index.ts`: per-client
  rate limit, canonical URL), which forwards to the cached `Api` entrypoint. Caching is enabled for `Api`
  only, never for `default`, or every static-asset request would count toward the 100k/day quota. Every
  `/api` response must send an explicit `Cache-Control`: `maxAge` per source (≤ its live-mode interval),
  `no-store` for errors, sample data and partial failures (`noCache()` / failed upstream call / warning).
  **One deliberate exception:** a source may declare `failureMaxAge` to cache its failed and partial answers
  briefly instead — only for upstreams whose usage policy says to stop querying after errors (CelesTrak: 600 s,
  see `worker/sources/satellites.ts`). Don't add it elsewhere.
  A new query parameter must be declared in the source's `params` spec, or it is dropped from the URL.
- Keep the Worker within the free plan's **10 ms CPU per request**: stream large payloads through
  unparsed (see the exoplanet catalog), and stop parsing once you have what you need. Heavier parsing is split into
  internal requests (`/api/internal/...`, `worker/lib/internal.ts`), each with its own CPU budget and cache entry:
  GCN circular texts, the STScI reports and MAST. Never forward these paths from the front Worker, and keep
  upstream + internal requests per visit under 50. Check CPU in the Worker's logs, cold: benchmarks run warm.
- **Failed calls and caching:** an answer with a failed upstream call isn't cached, except when another server gave the
  same answer (`UpstreamCall.recovered`, the Sesame mirrors): then nothing is missing and it is cached normally.
- **`NASA_API_KEY` is a Worker secret.** Never put it in frontend code, Git, logs, commit messages or
  chat, and never ask the maintainer to paste it. Locally it lives in `.dev.vars` (gitignored); without it
  the app falls back to `DEMO_KEY` and shows a notice. Upstream URLs are redacted (`api_key=***`).
- **Pushing to `main` deploys to production automatically** (Cloudflare Workers Builds). Only push
  when the maintainer asks, and confirm the change on the live site afterwards. GitHub shows the build
  result as a check run ("Workers Builds: astronomy-monitor") on each commit.
- No GitHub/Cloudflare settings changes without asking.

## Working with the maintainer
- The maintainer rarely uses the CLI: give **exact step-by-step instructions**, preferring the Cloudflare
  and GitHub web dashboards; when a command is unavoidable, give one command per code block.
- System-wide installs (Node, Homebrew packages, gh): tell the maintainer what to run; don't install them.
- Verify every source against its live API before relying on it — NASA endpoints have moved before.
- UI language is English. No brand name/logo: the header label is plain "Astronomy Monitor".

## Before calling UI work done
- Check **light and dark mode**, **desktop and phone width** (375 px and 360 px; no horizontal scroll).
- Check the **production build**, not just dev: the CSS minifier has changed output before
  (see TASKS.md lessons). Confirm on the deployed site after pushing.
- One failing data source must never break other panels (each panel isolates its errors).
- APOD credit & copyright must always be visible (per entry, plus the rights note under the filmstrip).
- Links and embeds built from upstream data go through `safeUrl` (http/https only); the APOD player
  iframe stays sandboxed.
- Design: no cream/off-white backgrounds, no italic accent words in headings, no "01/02/03"
  section labels, no pill-shaped buttons. Chart colours follow the validated palette in
  `src/styles/tokens.css` (orange→red is reserved for severity).

## 3D Solar System (v3)
- **three.js stays out of the main bundle.** Only `src/viz/orrery3d.ts` may import `three`; the panel
  loads it with `import()` when the view scrolls on screen. Shared numbers (positions, distances,
  closest approaches) live in `shared/orbit.ts` and `src/viz/orrery-model.ts` (no three.js), so the
  list, details and the no-WebGL fallback work without the 3D chunk.
- **Positions are computed in the browser** from published elements: planets from JPL's Table 1
  (valid 1800–2050; the panel allows 1900–2049), Moon from Meeus' main terms, asteroids as two-body
  orbits from SBDB. The Worker only fetches elements (`/api/sources/orbits`). Keep the accuracy labels:
  official CNEOS time/distance next to the model's own, the agreement tag, the epoch warning, and the
  "distances to scale, dots not" note. `test/orbit.test.ts` checks against JPL Horizons; rerun it after
  touching the math.
- **Rendering is on demand** (no frame unless time, camera, selection or theme changes) and stops
  when the view is off-screen or the tab is hidden. Respect `prefers-reduced-motion` (no damping or
  camera flights). Test frames in the Claude desktop app's in-app browser only advance while a screenshot is taken.
- JPL's SBDB Query API: spaces aren't allowed in `EQ` (use anchored `RE`), the filter must stay
  under ~1,000 characters (502 otherwise), and `sb-group=neo` makes it ~15× faster.

## Sky tonight (v4)
- **satellite.js stays out of the main bundle.** Only `src/viz/passes.ts` may import it (a test checks);
  the panel loads that file with `import()`. Location never leaves the browser (see `docs/plans/sky-tonight.md`).
- satellite.js 7 re-exports optional WebAssembly builds; `vite.config.ts` aliases `#wasm-single-thread` /
  `#wasm-multi-thread` to `src/viz/satellite-no-wasm.ts`. Without that the production build fails (its
  multi-thread build starts a Web Worker with top-level await). Only `npm run build` shows this, not the tests.
- The panel computes the Sun, Moon and planets without a refresh (`PanelDefinition.initial()`); only
  `/api/sources/satellites` waits for a press, and its failure stays inside the passes section (`PanelResult.failed`).
- **CelesTrak's usage policy:** GP data updates every 2 hours; keep `maxAge` ≥ 7,200 s, one call per object
  (`CATNR` takes one number), never retry. The three calls run **in parallel**, each with a 12 s timeout
  (`REQUEST_TIMEOUT_MS`): healthy answers take ~1 s, but from Cloudflare CelesTrak often fails with HTTP 522
  after ~20 s. Any non-200 (except its "No GP data found" 404, an answer about one object), timeout or network
  error makes the answer a failure or partial one, cached for 600 s (`failureMaxAge`, the exception above): that
  is how the Worker "stops after a non-200": no further request from that data centre for 10 minutes. Don't
  fetch whole groups.
- **Saved elements (fallback for CelesTrak failures):** each object goes through its own internal route
  `/api/internal/celestrak/<id>`, called back through the cached `Api` entrypoint (`SourceContext.internal`;
  the front Worker never forwards `/api/internal/*`). A good answer is cached `public, max-age=7200,
  stale-if-error=259200`, so when the Worker fails on revalidation Workers Cache serves the old copy for up to
  3 days; failures are `no-store` so they never replace it. Never add `s-maxage` there (it disables
  `stale-if-error`). The aggregate flags such objects `saved: true` (with `fetchedAt`) and caches that answer
  600 s. Best effort (eviction, per data centre, reset per code deploy). The browser keeps its own copy too
  (`src/viz/sky-elements.ts`, key `sky:elements` via `core/storage.ts`). Both use a copy for at most 3 days
  from the elements' epoch. The passes section says it in one neutral line (`orbitsLine()`; the header says "Using
  saved orbits"); the red error box is only for when no spacecraft can be predicted, and raw upstream errors stay in
  the "Details" request log. Don't use the Cache API for this:
  it doesn't work on workers.dev.

## Commands
- `npm run dev` — local dashboard at http://localhost:5173 (uses `scripts/dev.mjs`, see TASKS.md)
- `npm test`, `npm run typecheck`, `npm run build`, `npm run check` (all three)
- Commit messages end with the attribution line the harness provides.
- Commits made by Claude in cloud sessions (author "Claude") also end with
  `Co-authored-by: Almefty <179997323+Almefty@users.noreply.github.com>`, so they count in the
  maintainer's GitHub contributions once merged into `main`. Never use the maintainer's private email.
