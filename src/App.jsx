import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Sidebar from './components/Sidebar.jsx'
import TopBar from './components/TopBar.jsx'
import HomePage from './components/HomePage.jsx'
import OptionsPage from './components/OptionsPage.jsx'
import PlanPage from './components/PlanPage.jsx'
import TemplatesPage from './components/TemplatesPage.jsx'
import MyDecksPage from './components/MyDecksPage.jsx'
import SlideViewer from './components/SlideViewer.jsx'
import AgentFive from './components/AgentFive.jsx'
import {
  startBackgroundDeck,
  connectToJob,
  copySharedDeck,
  saveDeck as saveDeckApi,
  setDeckPublic as setDeckPublicApi,
  loadDeck,
  deleteDeck as deleteDeckApi,
  renameDeck as renameDeckApi,
  loadDecks,
} from './lib/api.js'
import useTheme from './lib/useTheme.js'
import { deckCostCents, lengthFromPrompt, parseLength } from './lib/pricing.js'
import { deckOptionsFor } from './lib/deckDefaults.js'
import useCredits from './hooks/useCredits.js'
import { takePreviewForAccount } from './lib/previewDeck.js'
import { useAuth } from './context/AuthContext.jsx'
import MobileNav from './components/MobileNav.jsx'
import './App.css'

const DEFAULT_THEME = {
  name: 'Aurora',
  primary: '#7c5cff',
  accent: '#ff6ea0',
  background: '#0f0f1a',
}

/**
 * Set by the sign-up screen when the visitor pressed a landing-page "Build my
 * deck" button before creating an account. The deck they asked for is built as
 * soon as the app opens, instead of waiting for a second click.
 */
const AUTO_BUILD_KEY = 'slideai:autoBuild'

/**
 * Read the current location and decide which deck (if any) the URL is asking
 * for. We support `/app/slide/{id}` (canonical) and `?deck={id}` (legacy share
 * links). Returns the id or null.
 */
function deckIdFromLocation() {
  if (typeof window === 'undefined') return null
  const pathMatch = window.location.pathname.match(
    /^\/(?:app\/)?slide\/([^/?#]+)$/,
  )
  if (pathMatch) {
    try {
      return decodeURIComponent(pathMatch[1])
    } catch {
      return pathMatch[1]
    }
  }
  const legacy = new URLSearchParams(window.location.search).get('deck')
  return legacy || null
}

// Full-page views own a URL → survive refresh, linkable, back-button safe.
const PAGE_PATHS = { 'my-deck': '/app/decks', templates: '/app/templates' }

/** Nav id for the URL's full-page view, or null on the create page. */
function pageFromLocation() {
  if (typeof window === 'undefined') return null
  const match = window.location.pathname.match(/^\/(?:app\/)?(decks|templates)\/?$/)
  if (!match) return null
  return match[1] === 'decks' ? 'my-deck' : 'templates'
}

export default function App() {
  const [deck, setDeck] = useState(null)
  const [status, setStatus] = useState('idle') // idle | streaming | error
  const [error, setError] = useState('')
  // The request that failed. Generation errors used to drop the visitor on an
  // empty composer, so a failed build silently threw away the brief they had
  // just written (and any options they had chosen). Keeping the payload lets
  // the composer reopen with all of it intact and one click away from a retry.
  const [failedBuild, setFailedBuild] = useState(null)
  const [savedDecks, setSavedDecks] = useState([])
  const [savingState, setSavingState] = useState('idle') // idle | saving | saved | error
  const [searchQuery, setSearchQuery] = useState('')
  const [activeNav, setActiveNav] = useState(() => pageFromLocation() || 'new')
  const [createStep, setCreateStep] = useState('prompt') // 'prompt' | 'options'
  const [promptPayload, setPromptPayload] = useState(null) // { prompt }
  // True on first paint if the URL points at a specific deck — keeps us from
  // flashing the create page while we fetch it.
  const [routeLoading, setRouteLoading] = useState(
    () => deckIdFromLocation() !== null,
  )
  // Tracks the current pathname so navigating between /app and /agentfive
  // re-renders. window.history.pushState alone doesn't trigger React updates.
  const [currentPath, setCurrentPath] = useState(() =>
    typeof window === 'undefined' ? '/' : window.location.pathname,
  )
  const { user, credits: authCredits, isAuthenticated, setCredits: setAuthCredits } = useAuth()
  const credits = useCredits(isAuthenticated)
  const { mode: themeMode, setMode: setThemeMode, cycle: cycleTheme } = useTheme()
  const saveTimer = useRef(null)
  const heroRef = useRef(null)
  const remixHandled = useRef(false)
  // Cleared per page load: the queued-prompt effect below re-runs whenever the
  // open deck changes, and only one build may come out of one sign-up.
  const autoBuildHandled = useRef(false)
  // Same rule for the preview a new account inherits: save it once.
  const previewClaimHandled = useRef(false)
  // The free preview is three slides by design. Its brief is still known, so a
  // new account gets offered the full-length deck from that same brief while
  // it is looking at its preview — `{ id, prompt, options, slides, costCents }`.
  const [previewOffer, setPreviewOffer] = useState(null)

  const refreshDecks = useCallback(async () => {
    try {
      const decks = await loadDecks()
      setSavedDecks(decks)
    } catch (e) {
      console.warn('Failed to load decks:', e)
    }
  }, [])

  // Load decks on mount.
  useEffect(() => {
    refreshDecks()
  }, [refreshDecks])

  // A visitor who asked for their own copy of a shared deck arrives with
  // ?remix={deckId}. AuthGuard shows the login page first, so by the time
  // <App /> mounts they have an account: hand them an editable copy and open
  // it, rather than dropping them on an empty create screen.
  useEffect(() => {
    if (typeof window === 'undefined' || remixHandled.current) return
    const params = new URLSearchParams(window.location.search)
    const remixId = params.get('remix')
    if (!remixId) return
    remixHandled.current = true

    // Strip the intent before copying: a refresh must not copy twice.
    params.delete('remix')
    const query = params.toString()
    window.history.replaceState(
      { deckId: null },
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}`,
    )

    copySharedDeck(remixId)
      .then((copied) => {
        if (copied) setDeck({ ...copied, streaming: false })
      })
      .catch((e) => {
        console.warn('Failed to copy shared deck:', e)
      })
  }, [])

  // A visitor who has just watched their free preview get written creates an
  // account and should open those exact slides, not a fresh build of the same
  // brief. Sign-up claims the preview (`claimPreviewForAccount`); this saves it
  // as their first deck and puts it on the stage — no credits, no second wait.
  // If anything here fails, the old path still stands: the brief is queued and
  // the composer can build the full deck.
  useEffect(() => {
    if (typeof window === 'undefined' || previewClaimHandled.current) return
    // A deck named by the URL is a more specific request than the preview.
    if (deck || routeLoading) return
    const preview = takePreviewForAccount()
    if (!preview) return
    previewClaimHandled.current = true
    // `cleanDeck` gives the teaser a placeholder id and label for the viewer;
    // neither may reach the server as the saved deck's id.
    const adoptable = { ...preview, id: undefined, label: undefined }

    // No cleanup guard: StrictMode runs this effect twice in development, and
    // cancelling the first save would leave the deck in the account without
    // ever showing it. The (once-only) claim above is what prevents a second
    // save, not the effect's lifetime.
    saveDeckApi(adoptable)
      .then(({ id }) => {
        if (!id) return
        setDeck({ ...preview, id, streaming: false })
        // The brief asked for a whole deck; the preview answered with three
        // slides. Keep the brief on this deck so the viewer can offer the
        // rest in one click, at the price the composer would charge.
        const brief = (preview.prompt || '').trim()
        const options = brief ? deckOptionsFor(brief) : null
        const slides = options ? parseLength(options.length) : 0
        if (brief && slides > 3) {
          setPreviewOffer({
            id,
            prompt: brief,
            options,
            slides,
            costCents: deckCostCents(options.length),
          })
        }
        refreshDecks()
      })
      .catch((e) => {
        // The slides in front of the visitor are real either way; without a
        // saved id the debounced auto-save retries once the database answers.
        console.warn('Failed to save the preview deck:', e)
        setDeck({ ...adoptable, streaming: false })
      })
  }, [deck, routeLoading, refreshDecks])

  // A visitor can type their deck idea on the sign-in screen. It is queued in
  // localStorage (see LoginPage) so that the first thing they meet after
  // signing in is their own topic in the composer, not an empty box.
  //
  // The queue is only cleared once the composer has actually taken the text:
  // this effect runs twice under StrictMode, and an effect that cleared it up
  // front would drop the idea when the first timer got cleaned up.
  //
  // A visitor who pressed "Build my deck" before signing up gets that deck
  // started rather than a filled-in box: their click was the instruction, and
  // making them press Generate again is where a first session goes quiet.
  useEffect(() => {
    if (typeof window === 'undefined') return
    // Wait for a URL-addressed deck to settle — that request wins.
    if (deck || routeLoading) return
    let queued = ''
    let autoBuild = ''
    try {
      queued = localStorage.getItem('slideai:queuedPrompt') || ''
      autoBuild = localStorage.getItem(AUTO_BUILD_KEY) || ''
    } catch {}
    if (!queued.trim()) return

    let cancelled = false
    let attempts = 0
    function clearQueue() {
      try {
        localStorage.removeItem('slideai:queuedPrompt')
        localStorage.removeItem(AUTO_BUILD_KEY)
      } catch {}
    }
    function applyQueued() {
      if (cancelled) return
      if (!heroRef.current) {
        if (attempts++ < 10) window.setTimeout(applyQueued, 60)
        return
      }
      const prompt = autoBuild.trim()
      if (prompt && !autoBuildHandled.current) {
        autoBuildHandled.current = true
        clearQueue()
        handleGenerate({ prompt, ...deckOptionsFor(prompt) })
        return
      }
      heroRef.current.applyPrompt(queued)
      clearQueue()
    }
    applyQueued()
    return () => { cancelled = true }
    // `handleGenerate` is recreated every render; depending on it would re-run
    // this effect on every state change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck, routeLoading])

  // Resume any background generation job that was running when the tab
  // was closed. We check localStorage on mount, but only act when we're
  // not already streaming something.
  useEffect(() => {
    if (status === 'streaming') return
    let saved = null
    try { saved = JSON.parse(localStorage.getItem('slideai:activeJob') || 'null') } catch {}
    if (!saved?.jobId) return

    const { jobId, deckId, expectedCount, userTheme, prompt } = saved

    // Show the viewer with a stub so the user isn't left on a blank screen.
    setDeck({
      id: deckId || jobId,
      title: 'Resuming…',
      subtitle: prompt?.slice(0, 120) || '',
      theme: userTheme ? { ...DEFAULT_THEME, ...userTheme } : DEFAULT_THEME,
      slides: [],
      streaming: true,
      expectedCount: expectedCount || 8,
    })
    setStatus('streaming')

    connectToJob(jobId, buildJobHandlers(userTheme || null, deckId || jobId, expectedCount || 8))
      .catch((e) => {
        console.warn('[resume] failed to reconnect to job:', e?.message)
        try { localStorage.removeItem('slideai:activeJob') } catch {}
        setStatus('idle')
        setDeck(null)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Keep `currentPath` in sync with browser back/forward and any
  // pushState navigations (which we accompany with a `popstate` event).
  useEffect(() => {
    if (typeof window === 'undefined') return
    const sync = () => {
      setCurrentPath(window.location.pathname)
      // Back/forward follows the URL, sidebar included.
      const page = pageFromLocation()
      setActiveNav((prev) => page || (PAGE_PATHS[prev] ? 'new' : prev))
    }
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])

  // ---------- URL routing ----------
  // Each deck lives at /app/slide/{id}. Loading that URL directly opens the
  // deck; closing the deck returns the URL to "/app". Browser back/forward
  // also work.

  // Honor the URL on first paint and whenever the user hits back/forward.
  useEffect(() => {
    let cancelled = false

    const syncFromUrl = async () => {
      const id = deckIdFromLocation()
      if (!id) {
        setDeck((prev) => (prev ? null : prev))
        setRouteLoading(false)
        return
      }
      // If the same deck is already open, do nothing.
      if (deck?.id === id) {
        setRouteLoading(false)
        return
      }
      setRouteLoading(true)
      try {
        const loaded = await loadDeck(id)
        if (cancelled) return
        if (loaded) {
          setDeck(loaded)
          // Normalize legacy `?deck=` and old `/slide/:id` URLs.
          if (
            window.location.pathname !==
            `/app/slide/${encodeURIComponent(id)}`
          ) {
            window.history.replaceState(
              { deckId: id },
              '',
              `/app/slide/${encodeURIComponent(id)}`,
            )
          }
        } else {
          // ID in URL but no such deck — clear the path so the user lands on
          // the create page instead of a phantom "loading" state.
          window.history.replaceState({}, '', '/app')
        }
      } catch (e) {
        console.warn('Failed to load deck from URL:', e)
      } finally {
        if (!cancelled) setRouteLoading(false)
      }
    }

    syncFromUrl()
    const onPop = () => syncFromUrl()
    window.addEventListener('popstate', onPop)
    return () => {
      cancelled = true
      window.removeEventListener('popstate', onPop)
    }
    // We intentionally read the freshest `deck.id` inside the effect, so this
    // doesn't need to re-run on every deck change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Whenever the open deck's id changes (newly generated, opened from gallery,
  // or closed), reflect that in the URL bar. We hold off while routeLoading is
  // true so the initial `/app/slide/{id}` URL isn't briefly overwritten.
  // before syncFromUrl has had a chance to load the deck.
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (routeLoading) return
    // No deck open → URL follows the active page, full-page views included.
    const targetPath = deck?.id
      ? `/app/slide/${encodeURIComponent(deck.id)}`
      : PAGE_PATHS[activeNav] || '/app'
    if (window.location.pathname === targetPath) return
    window.history.pushState({ deckId: deck?.id || null }, '', targetPath)
  }, [deck?.id, routeLoading, activeNav])

  // Debounced auto-save whenever an open deck changes — but skip while the
  // deck is still streaming (the server persists it on stream completion).
  useEffect(() => {
    if (!deck || deck.streaming) return
    if (saveTimer.current) clearTimeout(saveTimer.current)
    setSavingState('saving')
    saveTimer.current = setTimeout(async () => {
      try {
        const { id } = await saveDeckApi(deck)
        if (!deck.id || deck.id !== id) {
          setDeck((prev) => (prev ? { ...prev, id } : prev))
        }
        setSavingState('saved')
        refreshDecks()
      } catch (e) {
        console.warn('Failed to save deck:', e)
        setSavingState('error')
      }
    }, 700)
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
    }
  }, [deck, refreshDecks])

  // Shared SSE event handlers for both fresh generation and job resume.
  // Returns a handlers object compatible with connectToJob().
  function buildJobHandlers(userTheme, deckId, expectedCount, payload = null) {
    const clearJob = () => {
      try { localStorage.removeItem('slideai:activeJob') } catch {}
    }
    return {
      onThinking: ({ text }) => {
        // Keep only the tail of the reasoning stream. The panel shows a few
        // lines at a time, and unbounded growth makes every render expensive.
        setDeck((prev) => {
          if (!prev || !text) return prev
          const next = (prev.thinkingText || '') + text
          return {
            ...prev,
            thinkingText: next.length > 2400 ? next.slice(-2400) : next,
          }
        })
      },
      onMeta: ({ title, subtitle, theme }) => {
        setDeck((prev) => {
          if (!prev) return prev
          const merged = { ...prev.theme, ...(theme || {}) }
          return {
            ...prev,
            title: title || prev.title,
            subtitle: subtitle || prev.subtitle,
            theme: userTheme ? { ...merged, ...userTheme } : merged,
          }
        })
      },
      onPartial: ({ index, partial }) => {
        setDeck((prev) => {
          if (!prev) return prev
          const slides = prev.slides.slice()
          const existing = slides[index] || {}
          if (existing && !existing.partial && existing.title) return prev
          slides[index] = {
            partial: true,
            title: partial.title || existing.title || '',
            layout: partial.layout || existing.layout || '',
            body: partial.body || existing.body || '',
            bullets: partial.bullets || existing.bullets || [],
            sectionLabel: partial.sectionLabel || existing.sectionLabel || '',
          }
          return { ...prev, slides }
        })
      },
      onSlide: ({ slide, index }) => {
        setDeck((prev) => {
          if (!prev) return prev
          const slides = prev.slides.slice()
          slides[index] = slide
          return { ...prev, slides }
        })
      },
      onCredits: ({ balanceCents }) => {
        credits.setBalanceCents(balanceCents)
        setAuthCredits((prev) => ({
          ...(prev || {}),
          balanceCents,
          deckCostCents: prev?.deckCostCents ?? credits.deckCostCents,
        }))
      },
      onDone: (finalDeck) => {
        setFailedBuild(null)
        setDeck({
          ...finalDeck,
          id: finalDeck.id || deckId,
          streaming: false,
          theme: userTheme ? { ...finalDeck.theme, ...userTheme } : finalDeck.theme,
        })
        setStatus('idle')
        credits.refresh()
        refreshDecks()
        clearJob()
      },
      onError: (msg, parsed) => {
        if (parsed?.code === 'insufficient_credits') {
          setError("You're out of credits — top up to keep generating decks.")
        } else {
          setError(msg || 'Failed to generate')
        }
        setStatus('error')
        setDeck(null)
        setFailedBuild(payload)
        clearJob()
      },
    }
  }

  async function handleGenerate(payload) {
    setError('')
    setFailedBuild(null)
    setStatus('streaming')
    setCreateStep('prompt')
    const expectedCount = parseLength(payload.length)
    const userTheme = payload.userTheme || null

    const newDeckId =
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`

    setDeck({
      id: newDeckId,
      title: 'Generating…',
      subtitle: payload.prompt.slice(0, 120),
      theme: userTheme ? { ...DEFAULT_THEME, ...userTheme } : DEFAULT_THEME,
      slides: [],
      meta: {
        prompt: payload.prompt,
        length: payload.length,
        tone: payload.tone,
        language: payload.language,
        mode: payload.mode || 'default',
        plan: payload.plan || null,
        generatedAt: new Date().toISOString(),
      },
      streaming: true,
      expectedCount,
    })

    try {
      // Start job on the server — returns a jobId immediately.
      // Generation continues server-side even if the tab is closed.
      const jobId = await startBackgroundDeck({ ...payload, deckId: newDeckId })

      // Persist enough info to resume if the user navigates away.
      try {
        localStorage.setItem('slideai:activeJob', JSON.stringify({
          jobId,
          deckId: newDeckId,
          expectedCount,
          userTheme: userTheme || null,
          prompt: payload.prompt,
        }))
      } catch {}

      // Connect to the live SSE stream and replay any events already stored.
      await connectToJob(jobId, buildJobHandlers(userTheme, newDeckId, expectedCount, payload))
    } catch (e) {
      if (e.code === 'insufficient_credits') {
        setError("You're out of credits — top up to keep generating decks.")
      } else {
        setError(e.message || 'Something went wrong')
      }
      setStatus('error')
      setDeck(null)
      setFailedBuild(payload)
      try { localStorage.removeItem('slideai:activeJob') } catch {}
    }
  }

  // Plan mode: the composer's "Plan first" button (and the Customize page's
  // toggle) lands here instead of spending credits straight away. Any options
  // already chosen ride along so the planning step starts from them.
  function handlePlan({ prompt, ...options }) {
    setError('')
    // An explicit choice from the Customize page wins; without one, the count
    // the prompt asks for is the outline length to plan around.
    setPromptPayload({ prompt, ...deckOptionsFor(prompt), ...options })
    setCreateStep('plan')
  }

  async function handleOpenDeck(id) {
    try {
      const loaded = await loadDeck(id)
      if (loaded) setDeck(loaded)
    } catch (e) {
      setError(e.message || 'Failed to open deck')
    }
  }

  async function handleDeleteDeck(id) {
    try {
      await deleteDeckApi(id)
      refreshDecks()
    } catch (e) {
      console.warn('Failed to delete deck:', e)
    }
  }

  // Gallery publishing is opt-in per deck; flip it locally first so the menu
  // reflects the change immediately, then reconcile with the server.
  async function handleTogglePublicDeck(id, isPublic) {
    setSavedDecks((prev) =>
      prev.map((d) => (d.id === id ? { ...d, isPublic } : d)),
    )
    try {
      await setDeckPublicApi(id, isPublic)
    } catch (e) {
      console.warn('Failed to update gallery listing:', e)
      refreshDecks() // revert
    }
  }

  async function handleRenameDeck(id, newTitle) {
    // Optimistically update the local list so the UI responds instantly.
    setSavedDecks((prev) =>
      prev.map((d) => (d.id === id ? { ...d, title: newTitle } : d)),
    )
    try {
      await renameDeckApi(id, newTitle)
    } catch (e) {
      console.warn('Failed to rename deck:', e)
      refreshDecks() // revert on failure
    }
  }

  // Sidebar nav: 'templates' and 'my-deck' are full pages; others scroll to section.
  const handleNavigate = useCallback((id) => {
    if (id === 'agentfive') {
      window.history.pushState({}, '', '/agentfive')
      window.dispatchEvent(new PopStateEvent('popstate'))
      return
    }
    setActiveNav(id)
    setCreateStep('prompt') // always reset to prompt step when navigating
    // Full-page views own a URL → refresh and back button work, not just nav state.
    const targetPath = PAGE_PATHS[id] || '/app'
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ nav: id }, '', targetPath)
    }
    if (id === 'templates' || id === 'my-deck') return // full-page views
    if (id === 'home') {
      const el = document.getElementById('create-hero')
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      setTimeout(() => heroRef.current?.focusPrompt?.(), 80)
    }
    if (id === 'new') {
      setTimeout(() => heroRef.current?.focusPrompt?.(), 80)
    }
  }, [])

  // Called from TemplatesPage when user picks a template card.
  const handleUseTemplate = useCallback((name, promptText) => {
    setActiveNav('new')
    // Give React a tick to swap views, then fill the prompt.
    setTimeout(() => {
      heroRef.current?.applyPrompt?.(promptText)
    }, 60)
  }, [])

  // Filter saved decks by the topbar search query.
  const filteredDecks = useMemo(() => {
    if (!searchQuery.trim()) return savedDecks
    const q = searchQuery.trim().toLowerCase()
    return savedDecks.filter((d) =>
      [d.title, d.subtitle, d.theme?.name]
        .filter(Boolean)
        .some((s) => String(s).toLowerCase().includes(q)),
    )
  }, [savedDecks, searchQuery])

  // Agent Five lives at /agentfive and /agentfive/[chatId]
  if (currentPath.startsWith('/agentfive')) {
    const chatIdMatch = currentPath.match(/^\/agentfive\/([^/?#]+)/)
    const chatId = chatIdMatch ? decodeURIComponent(chatIdMatch[1]) : null
    return <AgentFive chatId={chatId} />
  }

  if (deck) {
    return (
      <SlideViewer
        deck={deck}
        savingState={savingState}
        onDeckChange={setDeck}
        onBack={() => {
          setDeck(null)
          setPreviewOffer(null)
          refreshDecks()
        }}
        previewOffer={previewOffer && deck.id === previewOffer.id ? previewOffer : null}
        onBuildFromPreview={(offer) => {
          setPreviewOffer(null)
          handleGenerate({ prompt: offer.prompt, ...offer.options })
        }}
      />
    )
  }

  if (routeLoading) {
    return (
      <div className="route-loading">
        <div className="route-loading-spinner" aria-hidden />
        <div className="route-loading-text">Loading deck…</div>
      </div>
    )
  }

  return (
    <div className="layout">
      <Sidebar
        activeNav={activeNav}
        onNavigate={handleNavigate}
        themeMode={themeMode}
        onSetThemeMode={setThemeMode}
      />
      <div className="main">
        <TopBar
          search={searchQuery}
          onSearchChange={setSearchQuery}
          themeMode={themeMode}
          onCycleTheme={cycleTheme}
          user={user}
          creditsCents={credits.balanceCents ?? authCredits?.balanceCents ?? null}
          deckCostCents={credits.deckCostCents ?? authCredits?.deckCostCents ?? 50}
        />
        {activeNav === 'templates' ? (
          <div className="content">
            <TemplatesPage onUseTemplate={handleUseTemplate} />
          </div>
        ) : activeNav === 'my-deck' ? (
          <div className="content">
            <MyDecksPage
              decks={savedDecks}
              query={searchQuery}
              onOpen={handleOpenDeck}
              onDelete={handleDeleteDeck}
              onRename={handleRenameDeck}
              onTogglePublic={handleTogglePublicDeck}
              onCreateNew={() => handleNavigate('new')}
            />
          </div>
        ) : createStep === 'options' && promptPayload ? (
          <div className="content">
            <OptionsPage
              defaults={promptPayload}
              onBack={() => setCreateStep('prompt')}
              onGenerate={(opts) =>
                handleGenerate({ ...promptPayload, ...opts })
              }
              onPlan={(opts) =>
                handlePlan({ prompt: promptPayload.prompt, ...opts })
              }
              status={status}
              error={error}
            />
          </div>
        ) : createStep === 'plan' && promptPayload ? (
          <div className="content">
            <PlanPage
              prompt={promptPayload.prompt}
              defaults={promptPayload}
              onBack={() => setCreateStep('prompt')}
              onBuild={(opts) =>
                handleGenerate({ ...promptPayload, ...opts })
              }
              status={status}
              error={error}
            />
          </div>
        ) : (
          <div className="content">
            <HomePage
              ref={heroRef}
              status={status}
              error={error}
              recovery={
                status === 'error' && failedBuild?.prompt
                  ? { message: error, attempt: failedBuild }
                  : null
              }
              onRetry={() => handleGenerate(failedBuild)}
              decks={filteredDecks}
              totalCount={savedDecks.length}
              query={searchQuery}
              onContinue={({ prompt }) => {
                // Carry the count the brief asks for into the Customize page as
                // its starting point, so opening the panel does not quietly
                // drop back to the remembered length. Any pick made there still
                // wins, because it arrives as an explicit option.
                const requested = lengthFromPrompt(prompt)
                setPromptPayload({ prompt, ...(requested ? { length: requested } : {}) })
                setCreateStep('options')
              }}
              onGenerate={({ prompt }) =>
                handleGenerate({ prompt, ...deckOptionsFor(prompt) })
              }
              onPlan={handlePlan}
              onOpen={handleOpenDeck}
              onDelete={handleDeleteDeck}
              onRename={handleRenameDeck}
              onBrowseTemplates={() => handleNavigate('templates')}
              onBrowseDecks={() => handleNavigate('my-deck')}
            />
          </div>
        )}
      </div>

      <MobileNav activeNav={activeNav} onNavigate={handleNavigate} />
    </div>
  )
}
