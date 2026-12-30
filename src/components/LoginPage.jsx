import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../context/AuthContext.jsx'
import {
  requestPasswordReset, resendVerificationCode, resetPassword, verifyEmail,
} from '../lib/api.js'
import { SampleDeckCard, SampleDeckViewer, SlideCanvas } from './SampleDeck.jsx'
import { claimPreviewForAccount, clearPreviewDeck, readPreviewDeck } from '../lib/previewDeck.js'
import './LoginPage.css'

const RESEND_COOLDOWN_SECONDS = 30

/**
 * A visitor's own deck idea, captured before the account exists. App reads and
 * clears this on mount, so the composer opens with their topic already typed.
 */
const QUEUED_PROMPT_KEY = 'slideai:queuedPrompt'

/**
 * Written by the landing page when the visitor pressed a "build" button before
 * having an account. It is only acted on once that visitor actually creates
 * one here, so signing in to an existing account never builds a deck nobody
 * asked for in this session.
 */
const BUILD_INTENT_KEY = 'slideai:buildIntent'
/** Read by App on mount: build this prompt instead of only pre-filling it. */
const AUTO_BUILD_KEY = 'slideai:autoBuild'

/**
 * `/app` with the intent params that matter (a `?remix=` copy) and none of this
 * screen's own, so confirming an email never leaves `?verify=` in the URL.
 */
function appDestination() {
  const params = new URLSearchParams(window.location.search)
  params.delete('verify')
  params.delete('email')
  const query = params.toString()
  return `/app${query ? `?${query}` : ''}`
}

export default function LoginPage() {
  const { login, register, loginWithGoogle } = useAuth()
  // Someone arriving from a shared deck asked for their own copy and almost
  // certainly has no account yet, so open on sign-up rather than "Welcome
  // back". Everyone else still gets the sign-in form.
  const [remixIntent] = useState(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).has('remix'),
  )
  // The account menu sends a signed-in visitor here to confirm an address that
  // is still outstanding. That is a step of its own, not a sign-in form.
  const [verifyIntent] = useState(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).has('verify'),
  )
  // The landing page sends new visitors to `?start=1`; `?signin=1` is the
  // explicit "I already have an account" path and always wins.
  const [startIntent] = useState(() => {
    if (typeof window === 'undefined') return false
    const params = new URLSearchParams(window.location.search)
    if (params.has('signin')) return false
    if (params.has('start')) return true
    try {
      return Boolean(localStorage.getItem(QUEUED_PROMPT_KEY))
    } catch {
      return false
    }
  })
  // 'login' | 'register' | 'verify' | 'forgot' | 'reset'
  const [mode, setMode] = useState(() => {
    if (verifyIntent) return 'verify'
    return remixIntent || startIntent ? 'register' : 'login'
  })
  // The confirmation link carries the address, so it is never retyped.
  const [email, setEmail] = useState(() => {
    if (typeof window === 'undefined') return ''
    return new URLSearchParams(window.location.search).get('email') || ''
  })
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [resetEnabled, setResetEnabled] = useState(false)
  const [loading, setLoading] = useState(false)
  const [resending, setResending] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  // Visitors can page through real example decks before creating an account.
  const [showSample, setShowSample] = useState(false)
  const [sampleDeck, setSampleDeck] = useState(0)
  // The three slides this visitor just built on the landing page. This screen
  // arrives as a full page load, so without it the moment that asks for an
  // email replaces the visitor's own preview with somebody else's sample deck.
  const [previewDeck] = useState(() => readPreviewDeck())
  const [showPreviewDeck, setShowPreviewDeck] = useState(false)
  // Optional deck idea, restored so a reload does not lose what they typed.
  const [idea, setIdea] = useState(() => {
    try {
      return localStorage.getItem(QUEUED_PROMPT_KEY) || ''
    } catch {
      return ''
    }
  })
  // Arrived from a landing-page build button rather than "Start free".
  const [buildIntent] = useState(() => {
    try {
      return Boolean(localStorage.getItem(BUILD_INTENT_KEY))
    } catch {
      return false
    }
  })
  const emailRef = useRef(null)
  const ideaRef = useRef(null)
  const codeRef = useRef(null)

  // Grow the idea box to fit its content so a long queued idea is never
  // clipped — the visitor must be able to read back what they committed.
  useEffect(() => {
    const el = ideaRef.current
    if (!el) return
    el.style.height = 'auto'
    // +2 covers the box's own borders, which scrollHeight excludes.
    el.style.height = `${el.scrollHeight + 2}px`
  }, [idea])

  function updateIdea(value) {
    setIdea(value)
    try {
      if (value.trim()) localStorage.setItem(QUEUED_PROMPT_KEY, value.trim())
      else localStorage.removeItem(QUEUED_PROMPT_KEY)
    } catch { /* storage can be unavailable; the field still works */ }
  }
  // Auto-focusing on touch devices pops the keyboard instantly and hides the
  // page behind it — only pre-focus on pointer-precise devices.
  const canAutoFocus =
    typeof window !== 'undefined' &&
    window.matchMedia('(pointer: fine)').matches &&
    window.matchMedia('(min-width: 721px)').matches

  // Google sign-in: fetch the public client id, then load Google Identity
  // Services only when the server is configured for it.
  const [googleClientId, setGoogleClientId] = useState(null)
  const googleBtnRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg) => {
        if (cancelled) return
        setGoogleClientId(cfg?.googleClientId || null)
        setResetEnabled(Boolean(cfg?.passwordResetEnabled))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  // Resend cooldown ticks down one second at a time.
  useEffect(() => {
    if (cooldown <= 0) return undefined
    const id = window.setTimeout(() => setCooldown((s) => s - 1), 1000)
    return () => window.clearTimeout(id)
  }, [cooldown])

  useEffect(() => {
    if (!googleClientId || !googleBtnRef.current) return
    let cancelled = false

    function renderGoogleButton() {
      if (cancelled || !window.google?.accounts?.id || !googleBtnRef.current) return
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async ({ credential }) => {
          if (!credential) return
          setError('')
          setLoading(true)
          try {
            const data = await loginWithGoogle(credential)
            // Google is a sign-up path too, not only a sign-in. Keep the same
            // hand-off the email form makes, or the preview the visitor just
            // watched gets thrown away at the moment this form promised to
            // save it. A new account with a queued idea still builds it.
            if (previewDeck) {
              claimPreviewForAccount()
            } else {
              clearPreviewDeck()
              if (data?.newAccount) armFirstBuild()
            }
            window.location.replace(appDestination())
          } catch (err) {
            setError(err?.message || 'Google sign-in failed')
            setLoading(false)
          }
        },
      })
      googleBtnRef.current.innerHTML = ''
      window.google.accounts.id.renderButton(googleBtnRef.current, {
        type: 'standard',
        theme:
          document.documentElement.getAttribute('data-theme') === 'dark'
            ? 'filled_black'
            : 'outline',
        size: 'large',
        shape: 'pill',
        text: 'continue_with',
        logo_alignment: 'left',
        width: Math.min(googleBtnRef.current.offsetWidth || 320, 400),
      })
    }

    if (window.google?.accounts?.id) {
      renderGoogleButton()
    } else {
      const script = document.createElement('script')
      script.src = 'https://accounts.google.com/gsi/client'
      script.async = true
      script.defer = true
      script.onload = renderGoogleButton
      document.head.appendChild(script)
    }
    return () => {
      cancelled = true
    }
  }, [googleClientId])

  /**
   * A brand-new account whose visitor already asked for a deck gets that deck
   * started, rather than a composer with their sentence in it and a second
   * Generate click in front of the thing they just asked for.
   */
  function armFirstBuild() {
    if (!buildIntent) return
    try {
      // Storage first: the Google callback captures an earlier render, and
      // updateIdea writes every edit there, so this is always the latest text.
      const prompt = localStorage.getItem(QUEUED_PROMPT_KEY) || idea.trim() || ''
      if (!prompt) return
      localStorage.setItem(QUEUED_PROMPT_KEY, prompt)
      localStorage.setItem(AUTO_BUILD_KEY, prompt)
    } catch { /* storage unavailable; the composer still opens */ }
  }

  /** Park the visitor on the code screen with a fresh cooldown. */
  function goToVerify(emailValue, message) {
    setEmail(emailValue)
    setMode('verify')
    setCode('')
    setPassword('')
    setConfirmPassword('')
    setError('')
    setNotice(message)
    setCooldown(RESEND_COOLDOWN_SECONDS)
    window.setTimeout(() => codeRef.current?.focus(), 80)
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    setNotice('')
    setLoading(true)

    try {
      if (mode === 'login') {
        await login({ email, password })
        // The brief now lives in the account; a leftover preview would show up
        // on this screen the next time this tab visits it.
        clearPreviewDeck()
      } else {
        // Names are optional on the server and nothing needs them — asking for
        // them just adds two fields before anyone has seen the product.
        const data = await register({ email, password })
        // The account is usable straight away, so the deck they came to build
        // opens now; the emailed code becomes a confirmation step in the
        // account menu instead of a wall in front of their first slide. Keep
        // the query string so a ?remix= copy still goes through.
        if (data?.token) {
          // The visitor already watched their three slides being written, so a
          // new account keeps them: App saves the preview as the account's
          // first deck and opens it (`claimPreviewForAccount`). Rebuilding the
          // deck from the brief here would throw that work away for a second
          // wait. A visitor with no preview still gets the queued build.
          if (previewDeck) {
            claimPreviewForAccount()
          } else {
            clearPreviewDeck()
            armFirstBuild()
          }
          window.location.replace(appDestination())
          return
        }
        // An older server still withholds the session until the code lands.
        if (data?.verificationRequired) {
          const address = data.email || email
          goToVerify(
            address,
            data.emailSent === false
              ? 'We could not send the code just now — use resend to try again.'
              : `We sent a 6-digit code to ${address}.`,
          )
        }
      }
    } catch (err) {
      if (err?.code === 'email_unverified') {
        goToVerify(email, err.message || 'Confirm your email to continue.')
      } else {
        setError(err?.message || 'Something went wrong')
      }
    } finally {
      setLoading(false)
    }
  }

  async function handleVerify(e) {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      await verifyEmail({ email, code })
      // The response signs us in; a reload hands the session to AuthProvider.
      // Keep an intended deck copy, drop this screen's own params.
      window.location.replace(appDestination())
    } catch (err) {
      setError(err?.message || 'Could not verify that code')
      setLoading(false)
    }
  }

  async function handleResend() {
    if (cooldown > 0 || resending) return
    setError('')
    setResending(true)
    try {
      await resendVerificationCode(email)
      setNotice(`New code sent to ${email}.`)
      setCooldown(RESEND_COOLDOWN_SECONDS)
    } catch (err) {
      setError(err?.message || 'Could not send a new code')
    } finally {
      setResending(false)
    }
  }

  async function sendResetCode() {
    setError('')
    setNotice('')
    setLoading(true)
    try {
      await requestPasswordReset(email)
      setMode('reset')
      setCode('')
      setNotice(`If ${email} has an account, a 6-digit code is on its way.`)
    } catch (err) {
      setError(err?.message || 'Could not send the reset code')
    } finally {
      setLoading(false)
    }
  }

  function handleForgot(e) {
    e.preventDefault()
    sendResetCode()
  }

  async function handleReset(e) {
    e.preventDefault()
    setError('')
    if (password !== confirmPassword) {
      setError('Those passwords do not match.')
      return
    }
    setLoading(true)
    try {
      const data = await resetPassword({ email, code, password })
      if (data?.verificationRequired) {
        goToVerify(data.email || email, 'Password updated. Confirm your email to finish.')
      } else {
        window.location.replace(appDestination())
      }
    } catch (err) {
      setError(err?.message || 'Could not reset your password')
      setLoading(false)
    }
  }

  function backToLogin() {
    setMode('login')
    setError('')
    setNotice('')
    setCode('')
    setPassword('')
    setConfirmPassword('')
  }

  const copy = {
    login: {
      title: 'Welcome back',
      sub: remixIntent
        ? 'Sign in to open your own copy of this deck.'
        : 'Sign in to continue building decks.',
    },
    register: {
      title: 'Create your account',
      sub: remixIntent
        ? 'One email and a password, then the deck opens as your own copy.'
        : 'Just an email and a password — no credit card.',
    },
    verify: {
      title: verifyIntent ? 'Confirm your email' : 'Check your email',
      sub: verifyIntent
        ? 'Enter the 6-digit code we emailed you. Your account keeps working in the meantime — this only confirms the address.'
        : 'Enter the 6-digit code we sent you to finish setting up your account.',
    },
    forgot: {
      title: 'Reset your password',
      sub: 'We’ll email you a 6-digit code to confirm it’s you.',
    },
    reset: {
      title: 'Choose a new password',
      sub: 'Enter the code from your email, then pick a new password.',
    },
  }[mode]

  // The brief field belongs to a visitor who has not built anything yet. With
  // a preview in hand the slides are what the account saves, so the field is
  // left out on the sign-up form rather than taking text nothing will build.
  const showIdeaField = !previewDeck && (mode === 'login' || mode === 'register')

  // The visitor's own preview, in place of the generic sample: the same three
  // slides they watched being written, with a way back into the full viewer for
  // anyone who wants another look before creating the account.
  const previewPanel = previewDeck ? (
    <div className="login-preview">
      <div className="login-preview-stage">
        <SlideCanvas deck={previewDeck} index={0} />
      </div>
      <div className="login-preview-meta">
        <span className="login-preview-label">Your preview</span>
        <span className="login-preview-count">
          {previewDeck.slides.length} slides
        </span>
      </div>
      {previewDeck.title ? (
        <p className="login-preview-title">{previewDeck.title}</p>
      ) : null}
      <p className="login-preview-note">
        Built from your brief a moment ago. Creating your account saves these
        three slides to your deck library — no rebuild, no second wait.
      </p>
      <button
        type="button"
        className="login-preview-open"
        onClick={() => setShowPreviewDeck(true)}
      >
        Open my preview
      </button>
    </div>
  ) : null

  return (
    <div className="login-page">
      <aside className="login-aside">
        <div className="login-aside-inner">
          <div className="login-aside-brand">
            <span className="login-aside-mark">S</span>
            slideai
          </div>
          <h2 className="login-aside-title">
            From one prompt to a deck that looks designed.
          </h2>
          <p className="login-aside-lede">
            SlideAI writes, designs and lays out every slide as custom HTML —
            no templates, no blank-canvas paralysis.
          </p>
          <div className="login-aside-sample">
            {previewPanel || (
              <SampleDeckCard
                onOpen={(deckIndex) => {
                  setSampleDeck(deckIndex || 0)
                  setShowSample(true)
                }}
              />
            )}
          </div>
          <ul className="login-aside-list">
            <li><span className="login-aside-check">✓</span> Export to PDF, PPTX or JSON</li>
            <li><span className="login-aside-check">✓</span> Edit any slide by describing the change</li>
            <li><span className="login-aside-check">✓</span> Every deck saved to your account</li>
          </ul>
        </div>
        <div className="login-aside-foot">© {new Date().getFullYear()} SlideAI</div>
      </aside>

      <div className="login-main">
      <div className="login-card">
        <a className="login-home-link" href="/">
          <span aria-hidden>←</span> Back to home
        </a>
        <div className="login-brand">
          <span className="login-brand-mark">S</span>
          <span className="login-brand-name">slide<b>ai</b></span>
        </div>

        <h1 className="login-title">{copy.title}</h1>
        <p className="login-subtitle">{copy.sub}</p>

        {/* A visitor who already built a preview has settled their brief: the
            account keeps those three slides exactly as they are, so an editable
            brief here would collect an edit that sign-up never uses. Ask only
            for the email and the password, and let the preview panel beside the
            form carry the reassurance. */}
        {showIdeaField ? (
          <div className="login-idea">
            <label className="login-field">
              <span className="login-label">What are you presenting?</span>
              {/* A textarea, not a single-line input: a long queued idea must be
                  readable in full, or the visitor cannot trust it was saved. */}
              <textarea
                ref={ideaRef}
                rows={2}
                maxLength={300}
                autoComplete="off"
                value={idea}
                onChange={(e) => updateIdea(e.target.value)}
                placeholder="e.g. Q3 review for a 40-person SaaS team"
                aria-describedby="login-idea-hint"
              />
            </label>
            <span className="login-hint" id="login-idea-hint">
              {idea.trim()
                ? mode === 'register' && buildIntent && !previewDeck
                  ? 'Saved — creating your account starts building it.'
                  : 'Saved — sign up and this is one click from being built.'
                : 'Optional. We’ll have it ready for you after you sign in.'}
            </span>
          </div>
        ) : null}

        {(mode === 'login' || mode === 'register') && googleClientId ? (
          <>
            <div className="login-google" ref={googleBtnRef} />
            <div className="login-divider">
              <span>or continue with email</span>
            </div>
          </>
        ) : null}

        {notice ? <div className="login-notice">{notice}</div> : null}
        {error ? <div className="login-error">{error}</div> : null}

        {mode === 'verify' ? (
          <form className="login-form" onSubmit={handleVerify}>
            <label className="login-field">
              <span className="login-label">6-digit code</span>
              <input
                ref={codeRef}
                className="login-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                required
                autoFocus={canAutoFocus}
              />
            </label>
            <p className="login-code-hint">
              Sent to <strong>{email}</strong> · the code expires in 10 minutes
            </p>

            <button
              type="submit"
              className="login-submit"
              disabled={loading || code.length < 6}
            >
              {loading ? 'Checking…' : 'Verify and continue'}
            </button>

            <div className="login-resend">
              {cooldown > 0 ? (
                <span>Didn’t get it? Resend in {cooldown}s</span>
              ) : (
                <button
                  type="button"
                  className="login-link"
                  onClick={handleResend}
                  disabled={resending}
                >
                  {resending ? 'Sending…' : 'Didn’t get it? Resend code'}
                </button>
              )}
            </div>
          </form>
        ) : mode === 'forgot' ? (
          <form className="login-form" onSubmit={handleForgot}>
            <label className="login-field">
              <span className="login-label">Email</span>
              <input
                ref={emailRef}
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="send"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
                autoFocus={canAutoFocus}
              />
            </label>

            <button type="submit" className="login-submit" disabled={loading}>
              {loading ? 'Sending…' : 'Send reset code'}
            </button>
          </form>
        ) : mode === 'reset' ? (
          <form className="login-form" onSubmit={handleReset}>
            <label className="login-field">
              <span className="login-label">6-digit code</span>
              <input
                className="login-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                required
                autoFocus={canAutoFocus}
              />
            </label>

            <label className="login-field">
              <span className="login-label">New password</span>
              <input
                type="password"
                autoComplete="new-password"
                enterKeyHint="next"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                minLength={6}
              />
              <span className="login-hint">At least 6 characters</span>
            </label>

            <label className="login-field">
              <span className="login-label">Confirm new password</span>
              <input
                type="password"
                autoComplete="new-password"
                enterKeyHint="go"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                required
                minLength={6}
              />
            </label>

            <button
              type="submit"
              className="login-submit"
              disabled={loading || code.length < 6}
            >
              {loading ? 'Saving…' : 'Update password'}
            </button>

            <div className="login-resend">
              <button
                type="button"
                className="login-link"
                onClick={sendResetCode}
                disabled={loading}
              >
                Send a new code
              </button>
            </div>
          </form>
        ) : (
          <form className="login-form" onSubmit={handleSubmit}>
            <label className="login-field">
              <span className="login-label">Email</span>
              <input
                ref={emailRef}
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="next"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
                autoFocus={canAutoFocus}
              />
            </label>

            <label className="login-field">
              <span className="login-label-row">
                <span className="login-label">Password</span>
                {mode === 'login' && resetEnabled ? (
                  <button
                    type="button"
                    className="login-forgot"
                    onClick={() => {
                      setMode('forgot')
                      setError('')
                      setNotice('')
                      setPassword('')
                      setConfirmPassword('')
                    }}
                  >
                    Forgot password?
                  </button>
                ) : null}
              </span>
              <input
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                enterKeyHint="go"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                minLength={6}
              />
              {mode === 'register' && (
                <span className="login-hint">At least 6 characters</span>
              )}
            </label>

            <button type="submit" className="login-submit" disabled={loading}>
              {loading
                ? 'Please wait…'
                : mode === 'login'
                  ? 'Sign in'
                  : 'Create account'}
            </button>
          </form>
        )}

        <div className="login-toggle">
          {mode === 'login' ? (
            <>
              Don&apos;t have an account?{' '}
              <button type="button" className="login-link" onClick={() => { setMode('register'); setError(''); setNotice('') }}>
                Sign up
              </button>
            </>
          ) : mode === 'register' ? (
            <>
              Already have an account?{' '}
              <button type="button" className="login-link" onClick={() => { setMode('login'); setError(''); setNotice('') }}>
                Sign in
              </button>
            </>
          ) : verifyIntent ? (
            <button
              type="button"
              className="login-link"
              onClick={() => window.location.assign('/app')}
            >
              Back to my decks
            </button>
          ) : (
            <button type="button" className="login-link" onClick={backToLogin}>
              Back to sign in
            </button>
          )}
        </div>
      </div>

        <div className="login-sample">
          <p className="login-sample-eyebrow">
            {previewDeck
              ? 'Your preview is saved'
              : 'New here? This is what a deck looks like'}
          </p>
          {previewPanel || (
            <SampleDeckCard
              onOpen={(deckIndex) => {
                setSampleDeck(deckIndex || 0)
                setShowSample(true)
              }}
            />
          )}
        </div>
      </div>

      {showPreviewDeck && previewDeck ? (
        <SampleDeckViewer
          decks={[previewDeck]}
          tag="Your preview"
          ctaLabel="Keep these slides — free"
          note="Three slides from your brief. Creating your account saves them exactly as they are — ready to edit, export and share."
          initialDeck={0}
          onClose={() => setShowPreviewDeck(false)}
          onSignIn={() => {
            setShowPreviewDeck(false)
            // Back to the form they were about to finish.
            window.requestAnimationFrame(() => emailRef.current?.focus())
          }}
        />
      ) : null}

      {showSample ? (
        <SampleDeckViewer
          initialDeck={sampleDeck}
          onClose={() => setShowSample(false)}
          onSignIn={(prompt) => {
            setShowSample(false)
            // The visitor just liked a specific deck, so put that deck's
            // prompt in the field they are about to submit — their own idea
            // still wins if they already wrote one.
            if (prompt && !idea.trim()) updateIdea(prompt)
            // The visitor just liked a deck; their own idea is the natural next
            // field, not an email address.
            window.requestAnimationFrame(() => {
              (ideaRef.current || emailRef.current)?.focus()
            })
          }}
        />
      ) : null}
    </div>
  )
}
