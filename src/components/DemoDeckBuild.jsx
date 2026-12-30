import { useEffect, useRef, useState } from 'react'
import { buildDemoDeck } from '../lib/api.js'
import { clearPreviewDeck, savePreviewDeck } from '../lib/previewDeck.js'
import { SAMPLE_DECKS, SampleDeckViewer, SlideCanvas } from './SampleDeck.jsx'
import './DemoDeckBuild.css'

/**
 * The signed-out preview.
 *
 * A visitor's first ask is never "let me make an account" — it is "will this
 * write something good for MY topic?". This overlay answers that with three
 * real slides of their own brief before any account exists, using the same
 * generator and the same renderer as the studio. Nothing is saved and no
 * credits are spent; the deck lives in this tab.
 *
 * Every failure path falls back to the funnel that existed before: the CTA
 * carries the same brief into sign-up, which still auto-builds the full deck.
 */

const STAGES = [
  'Reading your brief…',
  'Writing slide by slide…',
  'Choosing a layout for each point…',
  'Setting type and colour…',
]

// Matches DEMO_LENGTH in server/app.js. The preview is always this many slides.
const DEMO_SLIDES = 3

// A refusal is the caps or the pause switch answering, not the model failing.
// Retrying cannot help, and an error card is a dead end on the site's only
// call to action — so these open the sample decks instead.
const REFUSAL_CODES = ['demo_rate_limited', 'demo_busy', 'demo_unavailable']
const REFUSAL_NOTE =
  'The free preview is busy right now, so here are three real decks written by the same generator. Create a free account and your brief builds the full deck — the first $5 of credits is on us.'

/**
 * Deck themes are usually dark, but the model picks the background, so the
 * writing card's ink comes from the colour it actually chose instead of being
 * assumed white.
 */
function readableInk(hex) {
  const match = String(hex || '').match(/^#?([0-9a-f]{6})$/i)
  if (!match) return '#ffffff'
  const n = parseInt(match[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.62 ? '#14110f' : '#ffffff'
}

/**
 * The slide the model is writing right now, drawn in the deck's own theme.
 *
 * The title is the first field it emits for a slide, so this card appears
 * seconds into the build and the sentence grows as the tokens arrive. It is
 * the difference between "a spinner" and "an AI writing my deck."
 */
function WritingCard({ title, index, theme }) {
  const background = theme?.background || '#0f0f1a'
  return (
    <div
      className="demo-writing"
      style={{
        '--dw-bg': background,
        '--dw-ink': readableInk(background),
        '--dw-accent': theme?.accent || '#ff6ea0',
      }}
    >
      <span className="demo-writing-eyebrow">
        Slide {index + 1} <span aria-hidden>·</span> writing
      </span>
      <p className="demo-writing-title">
        {title}
        <span className="demo-writing-caret" aria-hidden />
      </p>
    </div>
  )
}

export default function DemoDeckBuild({ prompt, onClose, onSignUp }) {
  const [brief, setBrief] = useState(prompt)
  const [state, setState] = useState('building') // building | error | refused | ready
  const [error, setError] = useState('')
  // The server's explanation when the preview was refused rather than broken.
  const [refusal, setRefusal] = useState('')
  const [deck, setDeck] = useState(null)
  const [stage, setStage] = useState(0)
  const [attempt, setAttempt] = useState(0)
  // Slides as the generator finishes them, so the overlay can show the
  // visitor's own deck being designed instead of a shimmer for the whole wait.
  const [slides, setSlides] = useState([])
  const [meta, setMeta] = useState(null)
  // The slide being written, as `{ index, title }`. Its title arrives before
  // the slide's HTML does, so the overlay has something real to show for the
  // first slide instead of a placeholder for the whole wait.
  const [writing, setWriting] = useState(null)
  // `onClose` is an inline callback in the landing page, so it changes identity
  // whenever that screen re-renders (gallery, activity line). Keeping it in a
  // ref means the scroll lock below is not torn down and re-taken mid-preview,
  // which would capture "hidden" as the value to restore and leave the landing
  // page unscrollable after closing.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    setBrief(prompt)
  }, [prompt])

  // The overlay owns the page while it is up; once the deck is ready the
  // viewer swaps in and takes the same lock over.
  useEffect(() => {
    // The sample viewer below takes the same lock over for a refused preview.
    if (state === 'ready' || state === 'refused') return undefined
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    function onKey(e) {
      if (e.key === 'Escape') onCloseRef.current?.()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKey)
    }
  }, [state])

  // A three-slide build has no progress events of its own, so the copy moves
  // through the phases the generator actually goes through instead of showing
  // a frozen spinner for half a minute.
  useEffect(() => {
    if (state !== 'building') return undefined
    setStage(0)
    const timers = [
      window.setTimeout(() => setStage(1), 4500),
      window.setTimeout(() => setStage(2), 13000),
      window.setTimeout(() => setStage(3), 24000),
    ]
    return () => timers.forEach((id) => window.clearTimeout(id))
  }, [state, brief, attempt])

  useEffect(() => {
    let alive = true
    // Every attempt starts from a clean slate: a deck stored by an earlier
    // attempt (or an earlier visit) must never survive to the account form as
    // "Your preview" — if this build is refused or fails, the sign-up page
    // falls back to the queued brief instead of presenting slides the visitor
    // did not just watch being written.
    clearPreviewDeck()
    setState('building')
    setError('')
    setDeck(null)
    setSlides([])
    setMeta(null)
    setWriting(null)
    setRefusal('')

    ;(async () => {
      try {
        const built = await buildDemoDeck(brief, {
          onMeta: (nextMeta) => {
            if (alive) setMeta(nextMeta)
          },
          onPartial: ({ index, title } = {}) => {
            if (!alive) return
            setWriting({
              index: Number.isInteger(index) ? index : 0,
              title: String(title || ''),
            })
          },
          onSlide: ({ slide, index }) => {
            if (!alive) return
            // Keyed by the server's index so a re-sent slide replaces rather
            // than duplicates, and the stage always shows the newest one.
            setSlides((prev) => {
              const next = prev.slice()
              next[index] = slide
              return next.filter(Boolean)
            })
            // The finished slide replaces its own in-progress title; a write
            // for the next slide keeps running.
            setWriting((prev) => (prev && prev.index === index ? null : prev))
          },
        })
        if (!alive) return
        if (!built?.slides?.length) throw new Error('The preview came back empty.')
        // Carry the brief onto the deck so the viewer's CTA can hand it to
        // sign-up unchanged.
        const preview = { ...built, prompt: brief }
        // The account form is a full page load away. Keep their own slides in
        // the tab so that screen shows the deck they just watched instead of
        // falling back to a stranger's sample deck.
        savePreviewDeck(preview)
        setDeck(preview)
        setState('ready')
      } catch (err) {
        if (!alive) return
        if (REFUSAL_CODES.includes(err?.code)) {
          setRefusal(err?.message || '')
          setState('refused')
          return
        }
        setError(err?.message || 'We could not build that preview.')
        setState('error')
      }
    })()

    return () => {
      alive = false
    }
  }, [brief, attempt])

  // A partial can arrive for a field the model has opened but not yet filled,
  // so an empty title must never replace the shimmer with a blank card.
  const writingTitle = (writing?.title || '').trim()

  // The status follows the real work: the first slide is readable while the
  // rest are still being written, so it must not sit on a timer's guess.
  const statusLine =
    slides.length === 0
      ? writingTitle
        ? `Writing slide 1 of ${DEMO_SLIDES}…`
        : STAGES[stage]
      : slides.length < DEMO_SLIDES
        ? writingTitle
          ? `Slide ${slides.length} of ${DEMO_SLIDES} done — writing the next…`
          : `Slide ${slides.length} of ${DEMO_SLIDES} written — designing the next…`
        : 'Three slides written — setting the finishing touches…'

  // Caps answered instead of the model. Show real decks, keep the visitor's
  // brief, and point the CTA at sign-up — the brief still builds the full deck
  // once they have an account, so nothing they typed is wasted.
  if (state === 'refused') {
    return (
      <SampleDeckViewer
        decks={SAMPLE_DECKS}
        tag="Sample deck"
        ctaLabel="Build mine — free"
        banner={refusal || REFUSAL_NOTE}
        initialDeck={0}
        onClose={onClose}
        onSignIn={() => onSignUp?.(brief)}
      />
    )
  }

  if (state === 'ready' && deck) {
    return (
      <SampleDeckViewer
        decks={[deck]}
        brief={brief}
        onRebuild={(next) => {
          setBrief(next)
          // A visitor can want another take without changing the brief.
          if (next === brief) setAttempt((n) => n + 1)
        }}
        tag="Your preview"
        ctaLabel="Keep these slides — free"
        note="These three slides are yours. Creating an account saves them to your deck library exactly as they are — no rebuild, no second wait."
        initialDeck={0}
        onClose={onClose}
        onSignIn={(next = brief) => onSignUp?.(next)}
      />
    )
  }

  return (
    <div
      className="demo"
      role="dialog"
      aria-modal="true"
      aria-label={state === 'error' ? 'Preview unavailable' : 'Building your preview'}
    >
      <div className="demo-card">
        <div className="demo-head">
          <span className="demo-brand">
            <span className="demo-mark">S</span>
            <span className="demo-brand-name">
              slide<b>ai</b>
            </span>
          </span>
          <button
            type="button"
            className="demo-close"
            onClick={onClose}
            aria-label="Close preview"
          >
            ✕
          </button>
        </div>

        <p className="demo-kicker">Free preview · no account</p>
        <h2 className="demo-title">
          {state === 'error' ? 'That preview didn’t build.' : 'Building your first three slides.'}
        </h2>
        <blockquote className="demo-brief">{brief}</blockquote>

        {state === 'error' ? (
          <>
            <p className="demo-error">{error}</p>
            <div className="demo-actions">
              <button
                type="button"
                className="demo-btn demo-btn--primary"
                onClick={() => setAttempt((n) => n + 1)}
              >
                Try again
              </button>
              <button
                type="button"
                className="demo-btn"
                onClick={() => onSignUp?.(brief)}
              >
                Create a free account
              </button>
            </div>
            <p className="demo-fine">
              New accounts start with $5 of credits — no card, and your brief is already saved.
            </p>
          </>
        ) : (
          <>
            {slides.length > 0 ? (
              <div className="demo-stage">
                <SlideCanvas
                  deck={{ slides, theme: meta?.theme, title: meta?.title || '' }}
                  index={slides.length - 1}
                  total={DEMO_SLIDES}
                />
              </div>
            ) : writingTitle ? (
              // The deck being written, in its own colours, before any slide is
              // finished. The frames below are the last resort: they only ever
              // show for the few seconds before the first title arrives.
              <WritingCard
                title={writingTitle}
                index={writing?.index || 0}
                theme={meta?.theme}
              />
            ) : (
              <div className="demo-frames" aria-hidden>
                {[0, 1, 2].map((i) => (
                  <span
                    key={i}
                    className="demo-frame"
                    style={{ animationDelay: `${i * 0.22}s` }}
                  />
                ))}
              </div>
            )}

            <p className="demo-status" role="status" aria-live="polite">
              <span className="demo-spinner" aria-hidden />
              {statusLine}
            </p>

            <div className="demo-actions">
              <button
                type="button"
                className="demo-btn demo-btn--quiet"
                onClick={() => onSignUp?.(brief)}
              >
                Skip the wait — create a free account
              </button>
            </div>
            <p className="demo-fine">
              This preview usually takes about a minute. Nothing is charged, and if
              you skip ahead your brief comes with you.
            </p>
          </>
        )}
      </div>
    </div>
  )
}
