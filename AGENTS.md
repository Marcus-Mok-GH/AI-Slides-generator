# PROJECT KNOWLEDGE BASE

**Updated:** 2026-11-03
**Repo:** `Marcus-Mok-GH/AI-Slides-generator`, branch `main`

## OVERVIEW
AI Slides Generator - React 18 + Vite 5 frontend with Node 20 + Express 5 backend. Uses email/password auth (bcryptjs + JWT), PostgreSQL for persistence, and integrates with Pollinations AI (openai/gpt-6-luna) for deck generation via server/llm.js.

## STRUCTURE
```
.
├── api/                # Vercel functions: built index.js + health.mjs, diag.mjs
├── server/             # Core Express backend (routes, auth, DB, AI integration)
├── src/               # Frontend (React + Vite)
│   ├── components/    # UI components (SlideViewer, SlideEditor, etc.)
│   ├── lib/           # Shared utilities (api.js, charts.js, useTheme.js)
│   ├── hooks/         # React hooks (useAuth.js)
│   └── App.jsx        # Root component (routing, auth, state machine)
├── vite.config.js      # Frontend build config (proxies /api → backend)
├── package.json        # Project metadata and scripts
└── AGENTS.md          # This file (project knowledge base)
```

## WHERE TO LOOK

| Task | Location | Notes |
|------|----------|-------|
| Frontend entry | `src/App.jsx`, `src/main.jsx` | React root + bootstrap |
| Backend entry | `api/index.js` (built) ← `serverless/entry.js` → `server/app.js` | Vercel function bundle ← entrypoint → Express app |
| Slide generation | `server/generateDeck.js` | Pollinations calls (via `server/llm.js`), prompt engineering |
| Preview caps | `server/demoLimits.js` | Visitor cookie identity + IP backstop for the free preview |
| Real-time updates | `server/streamParser.js` | SSE event parsing |
| Authentication | `server/middleware/auth.js`, `server/routes/auth.js` | Email/password, bcryptjs + JWT stored in localStorage |
| Database | `server/db.js` | Postgres schema, CRUD operations |
| API client | `src/lib/api.js` | Fetch wrappers, SSE handlers |
| Styling | `src/index.css`, `src/*.css` | Standard CSS (no Tailwind) |
| Routing | `src/App.jsx` (lines 54–63, 214–227) | `deckIdFromLocation()`, `PAGE_PATHS`, `pageFromLocation()` |
| Auto-save | `src/App.jsx` (lines 229–251) | Debounced deck persistence |

## CODE MAP

### Core Symbols (from analysis)

| Symbol | Type | Location | Role |
|--------|------|----------|------|
| `App` | Component | `src/App.jsx` | Root React component |
| `streamGenerateDeck` | Function | `src/lib/api.js` | SSE deck generation client |
| `generateDeck` | Function | `server/generateDeck.js` | LLM orchestration (Pollinations) |
| `streamParser` | Function | `server/streamParser.js` | Incremental JSON parser |
| `authMiddleware` | Middleware | `server/middleware/auth.js` | JWT guard for protected routes |
| `generateId` | Function | `server/db.js` | Base64url deck ID generator |
| `HtmlSlide` | Component | `src/components/HtmlSlide.jsx` | Sandboxed slide renderer |
| `SlideViewer` | Component | `src/components/SlideViewer.jsx` | Deck editor UI |
| `SlideEditor` | Component | `src/components/SlideEditor.jsx` | Layout/editing panel |

### Key Exports by Module

- **`src/lib/api.js`**: `streamGenerateDeck()`, `saveDeckApi()`, `fetchCurrentUser()`, `UnauthorizedError`
- **`server/generateDeck.js`**: `generateDeck()`, `LAYOUTS`, `MODE_RULES`, `parseLength()`
- **`server/db.js`**: `getPool()`, `migrate()`, `saveDeck()`, `listDecks()`, `deleteDeck()`, `generateId()`
- **`server/middleware/auth.js`**: `signToken()`, `verifyToken()`, `hashPassword()`, `comparePassword()`, `authMiddleware()`, `optionalAuthMiddleware()`
- **`server/routes/auth.js`**: default-exported Express router (register / login / me)
- **`server/llm.js`**: `llmUrl()`, `llmHeaders()`, `llmError()`, `DECK_MODEL` / `SLIDE_MODEL` / `AGENT_MODEL` (all default `openai/gpt-6-luna`)
- **`server/streamParser.js`**: `streamParser()` (SSE event parser)

## CONVENTIONS

### Project-Specific (deviations from standard)

- **Single backend source + build step**: all Express code lives in `server/`. `serverless/entry.js` imports it for local dev, and `npm run api:build` bundles that entrypoint into the committed `api/index.js` (CommonJS) for Vercel. Re-run the build after touching `server/`.
- **Lazy schema setup**: `server/app.js` never awaits `migrate()` at module scope. `ensureSchema()` runs on the first request, so a slow or broken database degrades DB routes instead of killing the function at import time. Do not reintroduce top-level await.
- **No Redux/Zustand**: Uses React `useState` + callbacks with explicit prop drilling. State flows down, callbacks up.
- **Debounced auto-save**: 700ms delay after last edit, skips if `deck.streaming === true`.
- **URL routing**: Decks at `/app/slide/{id}` (canonical, session required), legacy `?deck={id}`, full-page views at `/app/decks` and `/app/templates` (`PAGE_PATHS` / `pageFromLocation()` in `src/App.jsx`).
- **Public share links**: `/share/{id}` renders `SharedDeckPage` from `main.jsx` before the auth guard, and `AuthGuard` shows the same read-only page for a signed-out visitor on a legacy `/app/slide/{id}` link. It reads `GET /api/shared/decks/:id` (registered before `app.use('/api', authMiddleware)` in `server/app.js`, resolved by `getDeckById()` in `server/db.js`). Deck ids are random 72-bit tokens, so the link is the permission. The same page downloads PDF/PPTX by calling `src/lib/exportDeck.js` in the visitor's own browser — no auth and no `/api/export` round trip,   and the file matches the stage because it is the same slide document. The
  page also has a full-screen **Present** mode (`Presentation` in
  `SharedDeckPage.jsx`, `F` to open): it requests fullscreen where the browser
  allows it, falls back to a viewport overlay where it does not (iOS), shares
  the page's slide index, navigates by arrows/space/click zones/swipe, closes on
  Escape, on leaving fullscreen, or from the HUD, pads the HUD with
  `env(safe-area-inset-*)`, and shows a rotate hint on portrait phones.
- **Public gallery**: `decks.is_public` (default `false`) is opt-in from My Decks →
  "Show in gallery". `GET /api/gallery` (public, before the auth guard, 60 s cache)
  returns the six newest published decks with their first slide as `cover`;
  Tiles are credited with the author's first name and last initial (a
  `LEFT JOIN users`; never the surname or email) — accounts with no name get no
  byline, and the row is still reserved so tiles stay the same height.
  `LandingPage` fetches the list (it also gates the header's "Gallery" nav
  entry on it) and `DeckGallery.jsx` renders each tile with `HtmlSlide`, linking
  to `/share/{id}`. `POST /api/decks/:id/publish` flips the flag, owner-scoped.
  A share link alone never lists a deck, and both the section and the nav link
  disappear when the list is empty or the database is unavailable.
- **Signed-out preview**: the landing hero's "Build my deck" builds three real slides of the
  visitor's own brief *before* any account exists (`POST /api/demo/deck`, registered
  before the auth guard, no DB write, no credits,   three slides regardless of the
  requested length, caps via `DEMO_PER_VISITOR_CAP` / `DEMO_PER_IP_CAP` /
  `DEMO_DAILY_CAP` in `server/demoLimits.js` (tested by `tests/demo-limits.test.js`),
  `DEMO_DAILY_CAP=0` pauses it). The cap is counted against an
  anonymous visitor id in a signed `slideai_preview_visitor` cookie (HMAC key:
  `DEMO_ID_SECRET`, falling back to `JWT_SECRET`), minted on the first preview;
  the IP ceiling is a looser backstop for a client that clears it. Never count by IP alone again — an office or carrier NAT shares
  one address, and the old per-IP cap told first-time visitors they had used
  "their" previews. A refusal (`demo_rate_limited` / `demo_busy` /
  `demo_unavailable`) is not a failed build: `DemoDeckBuild.jsx` opens the sample
  decks with the brief carried into sign-up instead of an error card that can
  only be retried. `DemoDeckBuild.jsx` owns the loading/error overlay and hands
  the finished deck to `SampleDeckViewer` (`decks` / `tag` / `ctaLabel` / `note`
  props). Every failure falls back to the old handoff: the brief stays queued and
  sign-up auto-builds the full deck. Nothing is saved, so a preview has no id.
- **Sample viewer CTA previews too**: the landing page's sample-deck viewer
  (`Make one like this — free`) used to hand the visitor straight to `/login`
  and the account form. `LandingPage`'s `previewFromSample` now launches the
  same free three-slide preview the hero uses, with the sample deck's brief
  (or the visitor's own typed idea when it is long enough). The preview's own
  `Keep these slides — free` CTA is what creates the account; a visitor with
  no usable brief still falls back to `startWithIdea`.
- **Streaming preview**: the overlay spends the preview on
  `POST /api/demo/deck/stream` (same caps, same three slides, JSON refusals still
  sent before the stream opens) so `streamGenerateDeck` writes each slide out the
  moment the parser closes it. `buildDemoDeck(prompt, { onMeta, onSlide, onPartial })`
  in `src/lib/api.js` reads the SSE frames and renders each slide in
  `SlideCanvas` while the rest are still being designed; `onPartial` carries the
  title of the slide being written, which the overlay draws in the deck's own
  colours so the first seconds of a build show work instead of an empty frame.
  A dropped stream still resolves with the slides that arrived. Never make the
  preview wait for all three again — the first slide is the product's only
  proof, and it is not worth a full build's wait. `POST /api/demo/deck` remains
  the non-streaming endpoint.
- **Queued deck idea**: `LoginPage` stores the visitor's optional "What are you presenting?" text in
  `localStorage` under `slideai:queuedPrompt`; the mount effect in `src/App.jsx` hands it to
  `HomePage`'s imperative `applyPrompt` and only clears the key once the composer has taken the text. Do not clear it before applying — that effect runs twice under StrictMode.
- **Building the queued idea**: a landing-page build button (`startWithIdea` with text) also
  writes `slideai:buildIntent`. Only a successful `POST /api/auth/register` turns that into
  `slideai:autoBuild` (LoginPage `armFirstBuild`), so signing in to an
  existing account never spends credits on a stored idea. `src/App.jsx` then calls
  `handleGenerate` with `DEFAULT_DECK_OPTIONS` once per page load (`autoBuildHandled` ref)
  instead of only pre-filling the composer; the queue keys are cleared before the call.
- **Preview carried into sign-up**: `DemoDeckBuild` writes the finished preview to
  `slideai:previewDeck` in sessionStorage (`src/lib/previewDeck.js`; same tab only, never
  sent to the server) and `LoginPage` renders it in place of the generic sample deck,
  with "Open my preview" reopening it in `SampleDeckViewer`. The account form is a full
  page load, so without this the visitor's own three slides are replaced by a stranger's
  sample at the moment they decide whether to create the account. Registration claims it
  (`claimPreviewForAccount`), so once `<App />` mounts it saves those exact slides as the
  account's first deck (`takePreviewForAccount` → one `POST /api/decks`) and opens them.
  Never rebuild the preview from the brief on sign-up: the visitor already waited for
  those slides, and throwing them away for a second, longer build is the friction the
  preview exists to remove. A visitor with no preview keeps the old path
  (`armFirstBuild` → queued build); `clearPreviewDeck()` runs on a successful sign-in.
  The adopted preview keeps its brief (`deck.prompt`), and `App` hands
  `SlideViewer` a `previewOffer` (`{ id, prompt, options, slides, costCents }`)
  for that deck only: a dismissible strip under the bar offers the full-length
  deck from the same brief in one click (`onBuildFromPreview` → `handleGenerate`
  with `deckOptionsFor(prompt)`), priced by `deckCostCents`. It never charges on
  its own, and is skipped when the brief asks for three slides or fewer.
- **Failed build recovery**: a generation error keeps the visitor's request
  (`failedBuild` in `src/App.jsx`) so `HomePage`'s composer reopens with the
  brief already in it, their options intact and a one-click **Try again**
  that re-runs the same payload. Never clear the brief on failure — the error
  copy tells them to generate again, so it has to be possible without retyping.
- **"Start from this deck" handoff**: the shared page's CTA links to `/app?remix={deckId}`; `LoginPage` then opens on sign-up with remix copy, and once `AuthGuard` mounts `<App />` the mount effect in `src/App.jsx` strips the param, `POST`s `/api/shared/decks/:id/copy` (auth required, fresh deck id, no credits spent) and opens the copy in the viewer. OTP verify/reset keep `window.location.search` so the intent survives a full reload.
- **Auth lifecycle**: Single `fetchCurrentUser()` on mount, global `slideai:unauthorized` event listener.
- **Deferred email verification**: `POST /api/auth/register` still sends the
  6-digit code when email is configured, but returns the session too, so a new
  account can build its first deck before confirming the address. Sign-in does
  not block unverified accounts either. Confirmation lives in the product: the
  top bar's avatar menu shows "Confirm your email" (accent dot on the avatar)
  and links to `/login?verify=1&email=…`, which `AuthGuard` renders for a
  signed-in unverified account. `GET /api/auth/me` returns the real
  `emailVerified` from the DB row. Password reset still requires the code.
- **SSE streaming**: Custom `streamParser.js` for incremental JSON parsing (no off-the-shelf library).
- **Image generation**: deck generation no longer produces images. Only
  Agent Five's image tool calls a legacy Fireworks proxy
  (`server/agentFive.js`); that proxy is offline, so the tool fails on its own
  without affecting deck generation.
- **Design tokens**: light and dark palettes both live in `src/index.css`
  (`:root` and `[data-theme="dark"]`). Component CSS must reference tokens, not
  raw hex. Headings use `var(--font-display)`; `var(--font-mono)` is reserved
  for the ⌘K hint.
- **"Studio Ink" identity**: warm paper/ink neutrals, a single vermilion accent
  (`--accent`), ink primary actions (`--brand` / `--brand-ink` — they invert in
  dark mode) and Fraunces as `--font-display`. Home, landing and auth all use
  it; the deck stage keeps whatever theme the deck itself carries.
- **Public landing page**: `LandingPage.jsx` renders for signed-out visitors on
  `/`, while `/login`, `/app/*` and `/agentfive` go straight to `LoginPage`
  (`wantsSignIn()` in `AuthGuard.jsx`). Landing CTAs navigate with a full page
  load (`/login?start=1`, `/login?signin=1`) because routing lives outside App.- **Share-link unfurl**: `GET /share/:id` (server/app.js) answers with the built
  shell plus a deck-specific social card — crawlers do not run the React app, so
  the meta tags must be static HTML. `server/shareMeta.js` builds the card and
  splices it into the shell between the `<!-- social:card -->` …
  `<!-- /social:card -->` markers that wrap the generic card in `index.html`;
  keep those markers intact when editing the shell. The shell reaches the
  production bundle as a build-time constant (`globalThis.__SHELL_HTML__`,
  injected by `scripts/build-api.mjs` from `dist/index.html`); dev falls back to
  reading it from disk. The route must never 5xx: unknown id, missing deck or
  database outage all answer with the generic card, and a missing id is
  indistinguishable from an outage. `vercel.json` routes `/share/:id` to the
  function before the SPA catch-all. `public/og-card.png` (1200×630) is the
  card image; the static block ships a relative `og:image`, the dynamic block an
  absolute one built from proxy headers.
- **Viewer rail**: rail + mobile strip share one `RailItem` in `SlideViewer.jsx`
  rendering live 16:9 iframe thumbnails (`ThumbPreview.jsx`). Thumbs mount lazily
  (IntersectionObserver) and scale the 1280×720 canvas to the box width
  (ResizeObserver). Editing a slide repaints its thumb live.
- **Viewer layout**: `SlideViewer.css` puts the desktop grid in its base rules
- **Viewer layout**: `SlideViewer.css` puts the desktop grid in its base rules
  and keeps the trailing media queries for mobile/touch overrides only.
- **Viewer rail**: desktop rail items are live 16:9 thumbnails (`ThumbPreview.jsx`,
  lazily-mounted scaled iframes shared with the mobile strip via `RailItem`),
  with a number chip overlay and one-line title. The slide position lives in a
  `stage-footer` bar (progress line left, `n / total` right) under the stage —
  there is no floating counter pill any more.
- **Mobile viewer**: under 900px the stage area hugs the slide's 16:9 box
- **Mobile viewer**: under 900px the stage area hugs the slide's 16:9 box
  (`aspect-ratio`, no desktop gutters) and the prev/next arrows plus counter
  sit *below* that box (`bottom: -58px`) instead of on top of the slide.
  Landscape switches to `height: 100%` with side gutters because height, not
  width, is the binding constraint. `.viewer` uses `100dvh` so browser chrome
  never pushes the controls below the fold. The stage supports swipe nav.
- **Mobile editing**: the editor is a bottom sheet, not a full-height drawer.
  Its height lives in `--editor-sheet-h` (`SlideViewer.css`, used by
  `SlideEditor.css`); the stage reserves the same height via
  `padding-bottom` so the slide stays visible *and live* above the sheet while
  you type. Landscape docks the sheet to the right instead (`padding-right`).
- **Viewer layout**: desktop grid in base rules, mobile/touch overrides in
  trailing media queries only.
- **Stage footer**: slide position + progress live in `.stage-footer` under the
  slide (the old floating counter pill is gone).
- **Touch + notch**: `index.html` sets `viewport-fit=cover`; anything pinned to
  an edge (mobile nav, present HUD, editor sheet, viewer bar) must pad with
  `env(safe-area-inset-*)`.
- **Slide charts**: Hand-rolled SVG in `lib/charts.js` (no Chart.js/Recharts dependency).

### Anti-Patterns (THIS PROJECT)

From code comments and architecture:

- **NEVER save a deck with `streaming: true`** → corrupts incomplete JSON
- **NEVER restate bullets in speaker notes** → always add depth/substance
- **NEVER hardcode hex values in CSS** → always reference theme CSS variables
- **NEVER truncate meaningful quotes** → preserve full context
- **NEVER repeat same layout 3x consecutively** → enforce diversity
- **DO NOT invent different hex values** → use canonical theme block
- **DO NOT add custom footer/page numbers** → auto-generated
- **Avoid "two-column" layout** → max once per deck
- **Avoid "content" layout** → max once per deck
- **Do NOT use paragraphs** → one idea per slide, bullets/steps only

## UNIQUE STYLES

- **Telegraphic documentation**: Short, imperative phrases. No fluff.
- **Repo-relative paths in docs**: file references are relative to the repo root.
- **Code blocks with line numbers**: References like `(line 152–226)` for precise navigation.
- **Anti-pattern callouts**: Explicit "NEVER"/"DO NOT" in comments and docs.
- **Gotcha sections**: "Non-Obvious Gotchas" with numbered warnings.
- **Important Files Map**: Table of critical files with one-line purpose.

## COMMANDS

```bash
# Install dependencies
npm install

# Start dev servers (frontend + backend in parallel)
npm run dev

# Run the test suite
npm test

# Build for production (Vite + esbuild API bundle)
npm run build

# Rebuild the Vercel function bundle only
npm run api:build

# Create schema in a fresh database
npm run db:init

# Start production server
npm start

# Test deck generation (requires running server)
curl -X POST http://localhost:3001/api/generate-deck/stream \
  -H "Content-Type: application/json" \
  -d '{"prompt":"AI trends","length":"5 cards"}'

# Inspect SSE stream
curl -X POST http://localhost:3001/api/generate-deck/stream \
  -H "Content-Type: application/json" \
  -d '{"prompt":"Test","length":"3"}' | jq .

# Database inspection (Postgres)
SELECT * FROM decks WHERE user_id = '<id>' ORDER BY updated_at DESC;
SELECT id, email, created_at FROM users ORDER BY created_at DESC;
```

## NOTES (Gotchas & Warnings)

1. **Streaming state**: NEVER save a deck with `streaming: true` → wait for `streaming: false`
2. **Regeneration context**: Single-slide regen sends full deck to backend for narrative consistency
3. **Image decoupling**: Image failures don’t block slide completion (shimmer → optional image)
4. **Partial events**: Outdated partials are ignored if full slide arrives first
5. **Auth token**: JWT in `localStorage` under `slideai:token`; `src/lib/api.js` attaches it to every request and clears it on a 401
6. **Schema bootstrap**: migrations run lazily on first request — the first request after a cold start may be slower
7. **Deck IDs**: Base64url (9 bytes crypto) → `encodeURIComponent()` for URLs
8. **Layout images**: "steps" and "comparison" excluded from auto-imagery (no space)
9. **Mode budgets**: "concise" vs "detailed" changes layouts, bullets, speaker notes
10. **HTML parser**: `decodeEntities()` is regex-based → handles well-formed HTML only
11. **Vite proxy**: `/api` → `localhost:3001` with `changeOrigin: true` (CORS-safe)
12. **External APIs**: Pollinations key comes from `POLLINATIONS_API_KEY`; base URL and models are overridable, but there is no fallback provider
13. **Charts**: Dependency-free SVG in `lib/charts.js` (bar/line/pie only)
14. **Google sign-in**: `GOOGLE_CLIENT_ID` (server env) enables it; `/api/config` exposes the ID to the login page, which hides the Google button when unset. ID tokens are verified against Google's tokeninfo endpoint in `server/routes/auth.js` (`/api/auth/google`); accounts link by verified email and have `password_hash = NULL` (no password login). The route reports `newAccount`, and the LoginPage Google callback makes the same hand-off as the email form: claim a built preview (`claimPreviewForAccount`), auto-build a new account's queued idea (`armFirstBuild`), then `window.location.replace(appDestination())`. Do not let a Google callback only set the session — that discards the visitor's preview and leaves them on `/login`.

## ARCHITECTURE DECISIONS

- **Single backend source + build step**: all Express code lives in `server/`; `serverless/entry.js` serves local dev and `npm run api:build` bundles it into `api/index.js` (CommonJS) for Vercel. Tradeoff: a build step to remember after backend edits.
- **No TypeScript**: JavaScript/JSX only. Simplifies build, but loses type safety.
- **No Redux**: Local state + callbacks. Easier to reason about, but prop drilling at scale.
- **SSE over WebSockets**: Simpler for unidirectional streaming, but no bidirectional comms.
- **Base64 images**: Embedded in JSON. Larger payloads, but simpler rendering.
- **Hand-rolled charts**: No dependency, but limited features.
- **Self-hosted auth**: bcryptjs + JWT. No vendor lock-in, but no SSO / OAuth providers.

## PERFORMANCE OPTIMIZATIONS

- Streaming SSE: Partial slides render immediately (better perceived speed)
- Parallel image generation: Non-blocking, shimmer → swap (no UI hang)
- Debounced auto-save: 700ms delay reduces DB writes
- Stateless JWT auth: no session lookup or session table on the request path
- Incremental parsing: `streamParser.js` processes chunks (no full-buffer wait)

## KNOWN LIMITATIONS

- No real-time collaboration (single-user decks)
- Templates are preset prompts, not true slide templates (decks are still generated from scratch)
- No custom fonts (system fonts + CSS only)
- No batch operations (one deck at a time)
- No version history (auto-save overwrites)
- PDF/PPTX export prefers server-side headless Chrome (Puppeteer). Without a browser binary the server returns `X-Export-Mode: text` and the viewer rasterizes the same slide document in the browser instead, so a host without Chrome still produces a deck-accurate file
- Mobile editing is a bottom sheet that stops part-way up the screen; the live
  slide preview above it is small on short phones (~300px wide) and the edit
  prompt box is correspondingly short
- No live image provider: Agent Five's image tool points at an offline proxy
- No error boundary: a render-time throw blanks the app instead of showing a fallback

## EXTERNAL DEPENDENCIES

| Service | Endpoint | Purpose | Fallback |
|---------|----------|---------|----------|
| Pollinations | `gen.pollinations.ai/v1` (`POLLINATIONS_API_KEY`) | GPT-6 Luna deck/agent calls | **None** (generation breaks) |
| Fireworks (legacy proxy) | `fireworks-endpoint--57crestcrepe.replit.app` (offline) | Agent Five image + web-search tools only | Agent tools fail; deck generation unaffected |
| Postgres | `POSTGRES_URL` (Neon only, no fallbacks) | Users + decks | No-op mock pool (DB routes 503, data loss) |

---

**Generated**: 2026-04-30
**Version**: 2.0 (init-deep update)
**Scope**: Root project knowledge base