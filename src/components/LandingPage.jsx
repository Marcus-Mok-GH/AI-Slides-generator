import { useEffect, useRef, useState } from 'react'
import { deckCostCents, NEW_USER_CENTS, FREE_DECK_COUNT } from '../lib/pricing.js'
import { SampleDeckCard, SampleDeckViewer, SAMPLE_DECKS } from './SampleDeck.jsx'
import DemoDeckBuild from './DemoDeckBuild.jsx'
import DeckGallery from './DeckGallery.jsx'
import { loadGalleryDecks } from '../lib/api.js'
import useTheme from '../lib/useTheme.js'
import './LandingPage.css'

/**
 * Public front door. Signed-out visitors land here instead of on the sign-in
 * form; every call to action continues into `/login` with whatever they asked
 * for already queued (see QUEUED_PROMPT_KEY in LoginPage/App).
 */

const QUEUED_PROMPT_KEY = 'slideai:queuedPrompt'
// The button said "Build my deck", not "sign up and then press build". This
// marker carries that instruction through account creation, so LoginPage can
// hand App a deck to start on instead of just a filled-in text box.
const BUILD_INTENT_KEY = 'slideai:buildIntent'

const EXAMPLE_IDEAS = [
  'Seed-round pitch for a climate-tech startup',
  'Q3 business review for a 40-person SaaS team',
  'Onboarding deck for new engineers',
  'Workshop on prompt engineering for marketers',
]

const STEPS = [
  {
    n: '01',
    title: 'Describe the deck',
    body: 'One sentence is enough. Add an audience, a length, an angle — or paste the notes you already have.',
  },
  {
    n: '02',
    title: 'Watch it write and design',
    body: 'Slides stream in one by one. Each one is written and laid out as its own HTML and CSS — no shared template.',
  },
  {
    n: '03',
    title: 'Polish, then present',
    body: 'Edit any slide by typing, or ask for a change in words. Export to PDF or PPTX, or send a share link.',
  },
]

const FEATURES = [
  {
    title: 'Slides designed from scratch',
    body: 'Every slide is authored as bespoke HTML and CSS around your content, so no two decks look alike.',
  },
  {
    title: 'Speaker notes included',
    body: 'Each slide carries notes that add substance for delivery instead of repeating the bullets.',
  },
  {
    title: 'Edit by describing the change',
    body: 'Rewrite a single slide in words, or open the HTML and CSS and take the wheel yourself.',
  },
  {
    title: 'Live streaming draft',
    body: 'Read the deck as it is being written, so you can judge the story before the last slide lands.',
  },
  {
    title: 'PDF, PPTX and JSON export',
    body: 'Hand off a file that matches the stage, slide for slide — same layout, same type, same charts.',
  },
  {
    title: 'Share a read-only link',
    body: 'Send a deck to someone without an account. They can page through it and start their own copy.',
  },
]

const LENGTHS = [4, 8, 12, 16]

// Matches DEMO_MIN_PROMPT in server/app.js. A shorter brief is refused by the
// preview endpoint, so the hero checks it before opening the overlay: a refused
// brief used to surface as a modal saying the build failed, with a retry that
// could only fail the same way.
const MIN_PREVIEW_CHARS = 12

const EMPTY_BRIEF_NUDGE = 'Tell us what you are presenting first — or tap an example.'
const SHORT_BRIEF_NUDGE = 'Add a little more — who is it for?'

const FAQS = [
  {
    q: 'Do I need a credit card to try it?',
    a: `No. A new account starts with ${shortMoney(NEW_USER_CENTS)} of credits, which covers your first ${FREE_DECK_COUNT} eight-slide decks. You only top up if you keep going.`,
  },
  {
    q: 'How is this different from a template tool?',
    a: 'Template tools pour your words into fixed layouts. SlideAI writes the layout too — each slide is generated as its own HTML and CSS for the point you are making, whether that is a chart, a quote, a comparison or a numbered process.',
  },
  {
    q: 'Can I edit what the AI wrote?',
    a: 'Everything is editable. Change the copy, edit the HTML and CSS of a slide, regenerate one slide at a time, or describe the change you want and let the model apply it.',
  },
  {
    q: 'What happens when the deck is finished?',
    a: 'It autosaves to your account. Export it to PDF, PPTX or JSON, present it full-screen in the app, or share a read-only link that anyone can open — account or not.',
  },
  {
    q: 'How much does a deck cost?',
    a: 'Decks are priced by length, from $0.25 for four slides to $1.00 for sixteen. The price is shown on the generate button before you commit.',
  },
]

function startWithIdea(text) {
  const trimmed = (text || '').trim()
  try {
    if (trimmed) {
      localStorage.setItem(QUEUED_PROMPT_KEY, trimmed)
      localStorage.setItem(BUILD_INTENT_KEY, trimmed)
    } else {
      // "Start free" with no idea is not a build request — drop any intent an
      // abandoned attempt left behind so nothing builds unannounced.
      localStorage.removeItem(BUILD_INTENT_KEY)
    }
  } catch { /* storage may be unavailable; sign-in still works */ }
  window.location.assign('/login?start=1')
}

function signIn() {
  // `?signin=1` keeps a returning visitor on the sign-in form even if a deck
  // idea is queued from the prompt box above.
  window.location.assign('/login?signin=1')
}

function money(cents) {
  return `$${(cents / 100).toFixed(2)}`
}

/** Whole-dollar amounts read better as "$5" than "$5.00" in prose. */
function shortMoney(cents) {
  const dollars = cents / 100
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`
}

const THEME_ICONS = { light: '☀', dark: '☾', system: '◐' }

// Below this, a count is not proof of anything — showing "2 decks" would cost
// more trust than it buys, so the line stays hidden.
const PROOF_MIN_DECKS = 10

const decimal = new Intl.NumberFormat('en')

/**
 * Live activity, so a first-time visitor can see the studio is not a mock-up.
 * One unauthenticated request; any failure (no database, offline, cold host)
 * simply leaves the line out instead of breaking the page.
 */
function useDeckActivity() {
  const [activity, setActivity] = useState(null)

  useEffect(() => {
    let alive = true
    fetch('/api/stats', { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!alive || !data) return
        const total = Number(data.total) || 0
        const today = Number(data.today) || 0
        if (total < PROOF_MIN_DECKS) return
        setActivity({ total, today })
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  return activity
}

/**
 * Decks their owners published to the gallery. The list also gates the nav
 * entry: a link to a section that isn't rendered would scroll nowhere.
 */
function useGalleryDecks() {
  const [decks, setDecks] = useState([])

  useEffect(() => {
    let alive = true
    loadGalleryDecks()
      .then((list) => {
        if (!alive) return
        // A deck with no slides would render an empty tile.
        setDecks(list.filter((d) => d?.id && d?.cover?.html))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  return decks
}

export default function LandingPage() {
  const { mode, cycle } = useTheme()
  const [idea, setIdea] = useState('')
  // The brief the hero form asked for a preview of. Empty means no overlay.
  const [demoPrompt, setDemoPrompt] = useState('')
  const [showSample, setShowSample] = useState(false)
  // Which example deck the viewer opens on. The landing page offers all of
  // them, because the one deck a visitor needs to see is their own kind.
  const [sampleDeck, setSampleDeck] = useState(0)
  const activity = useDeckActivity()
  const galleryDecks = useGalleryDecks()
  const ideaRef = useRef(null)
  const promptRef = useRef(null)
  // Empty means no nudge; otherwise it holds the sentence shown in the foot.
  const [ideaNudge, setIdeaNudge] = useState('')

  function useExample(text) {
    setIdea(text)
    setIdeaNudge('')
    ideaRef.current?.focus()
  }

  function onSubmit(e) {
    e.preventDefault()
    const brief = idea.trim()
    // An empty submit used to dump the visitor on the sign-up page with a
    // blank box. Keep them here and ask for the one sentence first.
    if (!brief) {
      setIdeaNudge(EMPTY_BRIEF_NUDGE)
      ideaRef.current?.focus()
      return
    }
    // "Q3 review" is a normal thing to type and not yet enough for the
    // generator to work with. Say so in the composer — where the text can be
    // extended — instead of opening the preview just to watch it be refused.
    if (brief.length < MIN_PREVIEW_CHARS) {
      setIdeaNudge(SHORT_BRIEF_NUDGE)
      ideaRef.current?.focus()
      return
    }
    // Build a preview of their own brief before asking for anything. The
    // account comes after they have seen the AI write for their topic, not
    // before; a failed preview falls back to the sign-up handoff inside the
    // overlay.
    setDemoPrompt(brief)
  }

  // The nav's primary action. It used to send a first-time visitor straight to
  // the account form, before they had seen a single slide — the exact wall the
  // free preview exists to remove. Send them to the composer instead, where
  // their own brief buys three free slides with no account. An account is only
  // asked for after their slides are on screen.
  function startFree() {
    const brief = idea.trim()
    if (brief.length >= MIN_PREVIEW_CHARS) {
      setDemoPrompt(brief)
      return
    }
    setIdeaNudge(brief ? SHORT_BRIEF_NUDGE : EMPTY_BRIEF_NUDGE)
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    promptRef.current?.scrollIntoView({
      behavior: reduced ? 'auto' : 'smooth',
      block: 'center',
    })
    ideaRef.current?.focus({ preventScroll: true })
  }

  function openSample(deckIndex = 0) {
    setSampleDeck(deckIndex)
    setShowSample(true)
  }

  // The sample viewer's "Make one like this — free" is the highest-intent
  // click on the page: the visitor has just read a full deck. It used to hand
  // them straight to the account form, so the one moment the promise of a free
  // preview mattered most ended in a sign-up wall. Build the hero's three-slide
  // free preview of the same brief instead; the preview's own CTA creates the
  // account once they have seen their slides.
  function previewFromSample(prompt) {
    setShowSample(false)
    const own = idea.trim()
    const brief = (own.length >= MIN_PREVIEW_CHARS ? own : prompt || '').trim()
    if (brief.length >= MIN_PREVIEW_CHARS) {
      setDemoPrompt(brief)
      return
    }
    // Nothing usable to preview: keep the old handoff.
    startWithIdea(brief)
  }

  return (
    <div className="lp">
      <header className="lp-nav">
        <div className="lp-nav-inner">
          <a className="lp-brand" href="/">
            <span className="lp-brand-mark">S</span>
            <span className="lp-brand-name">slide<b>ai</b></span>
          </a>

          <nav className="lp-links" aria-label="Sections">
            {galleryDecks.length > 0 ? <a href="#gallery">Gallery</a> : null}
            <a href="#how">How it works</a>
            <a href="#features">Features</a>
            <a href="#pricing">Pricing</a>
            <a href="#faq">FAQ</a>
          </nav>

          <div className="lp-nav-actions">
            <button
              type="button"
              className="lp-theme"
              onClick={cycle}
              aria-label={`Theme: ${mode}. Click to switch.`}
              title={`Theme: ${mode}`}
            >
              {THEME_ICONS[mode] || '◐'}
            </button>
            <button type="button" className="lp-btn lp-btn--ghost lp-btn--sm" onClick={signIn}>
              Sign in
            </button>
            <button
              type="button"
              className="lp-btn lp-btn--primary lp-btn--sm"
              onClick={startFree}
            >
              Start free
            </button>
          </div>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="lp-hero">
          <div className="lp-hero-copy">
            <span className="lp-eyebrow">
              <span className="lp-eyebrow-rule" aria-hidden />
              AI deck studio
            </span>
            <h1 className="lp-title">
              A deck that looks
              <br />
              designed, from
              <br />
              one <em>sentence.</em>
            </h1>
            <p className="lp-lede">
              Describe what you need to present. SlideAI writes the story, designs
              every slide as real HTML and CSS, and hands you something you can
              present — or edit down to the last word.
            </p>
            {activity ? (
              <p className="lp-proof" aria-live="polite">
                <span className="lp-proof-dot" aria-hidden />
                <span>
                  <strong>{decimal.format(activity.total)}</strong> decks written
                  here
                  {activity.today > 0 ? (
                    <span className="lp-proof-today"> · {decimal.format(activity.today)} today</span>
                  ) : null}
                </span>
              </p>
            ) : null}
          </div>

          {/* Kept out of the copy block so the stacked hero can put the prompt
              card (the page's one action) directly under the headline, with
              these proof points following it instead of pushing it down. */}
          <div className="lp-hero-proof">
            <ul className="lp-facts">
              <li>{shortMoney(NEW_USER_CENTS)} of credits on us</li>
              <li>No card required</li>
              <li>PDF &amp; PPTX export</li>
            </ul>
            {/* The one real deck on the page is the best argument there is, and
                it used to sit a full screen below this copy. One click from the
                hero opens it without an account or a scroll. */}
            <button
              type="button"
              className="lp-proof-link"
              onClick={() => openSample(0)}
            >
              Watch a real deck first
              <span aria-hidden>→</span>
            </button>
          </div>

          <form className="lp-prompt" ref={promptRef} onSubmit={onSubmit}>
            <div className="lp-prompt-head">
              <span className="lp-prompt-kicker">Start here</span>
              <h2 className="lp-prompt-title">What are you presenting?</h2>
            </div>
            <label className="lp-prompt-field">
              <span className="lp-sr-only">Describe your deck</span>
              <textarea
                ref={ideaRef}
                className="lp-prompt-input"
                rows={3}
                maxLength={300}
                value={idea}
                onChange={(e) => {
                  setIdea(e.target.value)
                  if (e.target.value.trim()) setIdeaNudge('')
                }}
                placeholder="e.g. A 10-slide investor pitch for an AI legal-research startup, leading with traction."
              />
            </label>
            <div className="lp-chips" aria-label="Example ideas">
              {EXAMPLE_IDEAS.map((example) => (
                <button
                  key={example}
                  type="button"
                  className="lp-chip"
                  onClick={() => useExample(example)}
                >
                  {example}
                </button>
              ))}
            </div>
            <div className="lp-prompt-foot">
              <span
                className={`lp-prompt-note${ideaNudge ? ' lp-prompt-note--nudge' : ''}`}
                role="status"
                aria-live="polite"
              >
                {ideaNudge || 'Free preview · no account needed'}
              </span>
              <button type="submit" className="lp-btn lp-btn--primary">
                Build my deck
                <span aria-hidden>→</span>
              </button>
            </div>
          </form>
        </section>

        {/* A real deck, rendered by the app itself */}
        <section className="lp-showcase" aria-labelledby="lp-showcase-title">
          <div className="lp-showcase-copy">
            <span className="lp-kicker">Sample</span>
            <h2 id="lp-showcase-title" className="lp-h2">
              Three prompts, rendered live.
            </h2>
            <p className="lp-body">
              These are not screenshots. They are the real deck documents the app
              produces — a fundraise pitch, a board review and an onboarding
              session — drawn by the same renderer you get after signing in,
              chart, notes and page furniture included.
            </p>
            <div className="lp-showcase-actions">
              <button
                type="button"
                className="lp-btn lp-btn--primary"
                onClick={() => openSample(0)}
              >
                Open the full deck
              </button>
              <button
                type="button"
                className="lp-btn lp-btn--quiet"
                onClick={() => ideaRef.current?.focus()}
              >
                Make one like it
              </button>
            </div>
            <div className="lp-showcase-more">
              <span className="lp-showcase-more-label">Also in the viewer</span>
              {SAMPLE_DECKS.map((deck, i) => (
                <button
                  key={deck.id}
                  type="button"
                  className="lp-topic"
                  onClick={() => openSample(i)}
                >
                  {deck.label}
                </button>
              ))}
            </div>
          </div>
          <div className="lp-showcase-stage">
            <SampleDeckCard onOpen={openSample} />
          </div>
        </section>

        {/* Real decks their owners chose to publish */}
        <DeckGallery decks={galleryDecks} />

        {/* How it works */}
        <section className="lp-section" id="how" aria-labelledby="lp-how-title">
          <div className="lp-section-head">
            <span className="lp-kicker">Process</span>
            <h2 id="lp-how-title" className="lp-h2">
              Three steps, about a minute.
            </h2>
          </div>
          <ol className="lp-steps">
            {STEPS.map((step) => (
              <li key={step.n} className="lp-step">
                <span className="lp-step-n">{step.n}</span>
                <h3 className="lp-step-title">{step.title}</h3>
                <p className="lp-step-body">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* Features */}
        <section className="lp-section" id="features" aria-labelledby="lp-features-title">
          <div className="lp-section-head">
            <span className="lp-kicker">What is in the box</span>
            <h2 id="lp-features-title" className="lp-h2">
              Built for the part after the idea.
            </h2>
            <p className="lp-section-sub">
              Generating the outline is the easy half. SlideAI also handles the
              design, the delivery notes and the handoff.
            </p>
          </div>
          <div className="lp-features">
            {FEATURES.map((feature, i) => (
              <article key={feature.title} className="lp-feature">
                <span className="lp-feature-n">{String(i + 1).padStart(2, '0')}</span>
                <h3 className="lp-feature-title">{feature.title}</h3>
                <p className="lp-feature-body">{feature.body}</p>
              </article>
            ))}
          </div>
        </section>

        {/* Pricing */}
        <section className="lp-section" id="pricing" aria-labelledby="lp-pricing-title">
          <div className="lp-pricing">
            <div className="lp-pricing-copy">
              <span className="lp-kicker">Pricing</span>
              <h2 id="lp-pricing-title" className="lp-h2">
                {shortMoney(NEW_USER_CENTS)} in credits, then pay per deck.
              </h2>
              <p className="lp-body">
                No subscription and no seat maths. A new account starts with{' '}
                {shortMoney(NEW_USER_CENTS)} of credits — enough for {FREE_DECK_COUNT}{' '}
                eight-slide decks — so your first decks are already paid for. After
                that you top up only when you generate.
              </p>
              <button
                type="button"
                className="lp-btn lp-btn--primary"
                onClick={() => startWithIdea('')}
              >
                Start with {shortMoney(NEW_USER_CENTS)} free
              </button>
            </div>
            <table className="lp-price-table">
              <caption className="lp-sr-only">Deck price by slide count</caption>
              <thead>
                <tr>
                  <th scope="col">Deck length</th>
                  <th scope="col">Cost</th>
                </tr>
              </thead>
              <tbody>
                {LENGTHS.map((n) => (
                  <tr key={n}>
                    <th scope="row">{n} slides</th>
                    <td>{money(deckCostCents(`${n} cards`))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* FAQ */}
        <section className="lp-section" id="faq" aria-labelledby="lp-faq-title">
          <div className="lp-section-head">
            <span className="lp-kicker">Questions</span>
            <h2 id="lp-faq-title" className="lp-h2">
              Before you start.
            </h2>
          </div>
          <Faq />
        </section>

        {/* Closing */}
        <section className="lp-close">
          <div className="lp-close-inner">
            <h2 className="lp-close-title">Your next deck starts with a sentence.</h2>
            <p className="lp-close-sub">
              Sign up with an email and a password. The credits are already there.
            </p>
            <button
              type="button"
              className="lp-btn lp-btn--primary lp-btn--lg"
              onClick={() => startWithIdea(idea)}
            >
              {idea.trim() ? 'Start with my idea' : 'Start free'}
              <span aria-hidden>→</span>
            </button>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-foot-inner">
          <a className="lp-brand lp-brand--foot" href="/">
            <span className="lp-brand-mark">S</span>
            <span className="lp-brand-name">slide<b>ai</b></span>
          </a>
          <p className="lp-foot-note">
            Slides as HTML and CSS, written by an AI you can argue with.
          </p>
          <button type="button" className="lp-foot-signin" onClick={signIn}>
            Sign in
          </button>
        </div>
        <div className="lp-foot-legal">
          © {new Date().getFullYear()} SlideAI
        </div>
      </footer>

      {demoPrompt ? (
        <DemoDeckBuild
          prompt={demoPrompt}
          onClose={() => setDemoPrompt('')}
          onSignUp={(prompt) => {
            // The brief is queued for the account form. When the visitor
            // already built a preview, sign-up claims it instead of building
            // again — see previewDeck.js.
            setDemoPrompt('')
            startWithIdea(prompt || demoPrompt)
          }}
        />
      ) : null}

      {showSample ? (
        <SampleDeckViewer
          initialDeck={sampleDeck}
          onClose={() => setShowSample(false)}
          onSignIn={(prompt) => previewFromSample(prompt)}
        />
      ) : null}
    </div>
  )
}

function Faq() {
  const [open, setOpen] = useState(0)
  return (
    <ul className="lp-faq">
      {FAQS.map((item, i) => {
        const isOpen = open === i
        return (
          <li key={item.q} className={`lp-faq-item ${isOpen ? 'is-open' : ''}`}>
            <button
              type="button"
              className="lp-faq-q"
              aria-expanded={isOpen}
              onClick={() => setOpen(isOpen ? -1 : i)}
            >
              <span>{item.q}</span>
              <span className="lp-faq-sign" aria-hidden>{isOpen ? '–' : '+'}</span>
            </button>
            {isOpen ? <p className="lp-faq-a">{item.a}</p> : null}
          </li>
        )
      })}
    </ul>
  )
}
