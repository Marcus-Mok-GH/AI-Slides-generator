/**
 * Tests for the free preview's cap identity (server/demoLimits.js).
 *
 * The cap used to be counted per IP, which told a first-time visitor behind an
 * office or carrier NAT that they had already used "their" previews. It is now
 * counted against a signed `slideai_preview_visitor` cookie, with the IP kept
 * as a looser backstop. These tests cover that contract:
 *  - a first preview mints the cookie, and the next one is counted against it
 *  - two visitors sharing a network each get their own preview
 *  - a cookie whose signature does not match is not trusted (or counted)
 *  - a client that keeps clearing the cookie still hits the IP ceiling
 *  - a failed build releases its slot
 *
 * The tally is module state, so every test imports a fresh copy with the caps
 * it needs — no cross-test counts.
 */
import { describe, it, expect, vi } from 'vitest'

const CAP_ENV_KEYS = ['DEMO_DAILY_CAP', 'DEMO_PER_VISITOR_CAP', 'DEMO_PER_IP_CAP']

/** A fresh copy of the limits module, configured by env before it is imported. */
async function loadLimits(env = {}) {
  const saved = {}
  for (const key of CAP_ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
  let mod
  try {
    vi.resetModules()
    for (const [key, value] of Object.entries(env)) process.env[key] = String(value)
    mod = await import('../server/demoLimits.js')
  } finally {
    for (const key of CAP_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
  return mod
}

function request({ cookie = '', ip = '203.0.113.10', forwarded = '' } = {}) {
  const headers = {}
  if (cookie) headers.cookie = cookie
  if (forwarded) headers['x-forwarded-for'] = forwarded
  return { headers, ip }
}

/** Collects what the route would have set, without an Express response. */
function response() {
  const cookies = []
  return {
    cookies,
    cookie(name, value, opts) {
      cookies.push({ name, value, opts })
    },
  }
}

function cookieHeader({ name, value }) {
  return `${name}=${encodeURIComponent(value)}`
}

/** The cookie a visitor holds after their first preview. */
function mintCookie(limits, slot) {
  const res = response()
  limits.demoSetVisitorCookie(res, slot.visitorId)
  return cookieHeader(res.cookies[0])
}

describe('free-preview cap identity', () => {
  it('mints a signed visitor cookie and counts the next preview against it', async () => {
    const limits = await loadLimits({ DEMO_PER_VISITOR_CAP: 1 })

    const first = limits.demoReserve(request())
    expect(first).toMatchObject({ ok: true, minted: true })
    expect(first.visitorId).toBeTruthy()

    const cookie = mintCookie(limits, first)
    expect(cookie.startsWith(`${limits.DEMO_VISITOR_COOKIE}=`)).toBe(true)
    expect(limits.demoVisitorIdFromCookie(request({ cookie }))).toBe(first.visitorId)

    // The cookie outlives the session that minted it: a year, httpOnly, lax,
    // on the whole site — so the tally follows the visitor, not the tab.
    const res = response()
    limits.demoSetVisitorCookie(res, first.visitorId)
    expect(res.cookies[0].opts).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    })
    expect(res.cookies[0].opts.maxAge).toBeGreaterThan(300 * 24 * 60 * 60 * 1000)

    const again = limits.demoReserve(request({ cookie }))
    expect(again.ok).toBe(false)
    expect(again.status).toBe(429)
    expect(again.code).toBe('demo_rate_limited')
    expect(again.message).toMatch(/account/i)
  })

  it('leaves a different visitor on the same network its own previews', async () => {
    // The office-NAT case the old per-IP cap got wrong: two people behind one
    // address, each on their own first visit.
    const limits = await loadLimits({ DEMO_PER_VISITOR_CAP: 1, DEMO_PER_IP_CAP: 20 })
    const ip = '198.51.100.9'

    const colleague = limits.demoReserve(request({ ip }))
    const visitor = limits.demoReserve(request({ ip }))

    expect(colleague.ok).toBe(true)
    expect(visitor.ok).toBe(true)
    expect(visitor.visitorId).not.toBe(colleague.visitorId)
  })

  it('does not trust a cookie whose signature does not match', async () => {
    const limits = await loadLimits({ DEMO_PER_VISITOR_CAP: 1 })
    const real = limits.demoReserve(request())
    const realCookie = mintCookie(limits, real)

    const forged = `${real.visitorId}.${'A'.repeat(22)}`
    const forgedRequest = request({
      cookie: `${limits.DEMO_VISITOR_COOKIE}=${encodeURIComponent(forged)}`,
    })

    // The forged id is not adopted, so it cannot spend the real visitor's
    // preview or fill the tally with made-up ids.
    expect(limits.demoVisitorIdFromCookie(forgedRequest)).toBe('')
    const fromForgery = limits.demoReserve(forgedRequest)
    expect(fromForgery).toMatchObject({ ok: true, minted: true })
    expect(fromForgery.visitorId).not.toBe(real.visitorId)

    // …and the real visitor's own tally is untouched.
    expect(limits.demoReserve(request({ cookie: realCookie })).ok).toBe(false)
  })

  it('falls back to the IP ceiling when a client keeps clearing the cookie', async () => {
    const limits = await loadLimits({ DEMO_PER_VISITOR_CAP: 5, DEMO_PER_IP_CAP: 2 })
    const ip = '203.0.113.44'

    // No cookie on any request: every call looks like a new visitor.
    expect(limits.demoReserve(request({ ip })).ok).toBe(true)
    expect(limits.demoReserve(request({ ip })).ok).toBe(true)

    const refused = limits.demoReserve(request({ ip }))
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('demo_rate_limited')
    expect(refused.message).toMatch(/network/i)

    // The ceiling is the caller's network, not everyone's.
    expect(limits.demoReserve(request({ ip: '203.0.113.45' })).ok).toBe(true)
  })

  it('reads the edge header for the address behind a proxy', async () => {
    const limits = await loadLimits({ DEMO_PER_VISITOR_CAP: 5, DEMO_PER_IP_CAP: 1 })
    const first = limits.demoReserve(
      request({ ip: '10.0.0.5', forwarded: '203.0.113.77, 10.0.0.5' }),
    )
    expect(first.ip).toBe('203.0.113.77')

    const second = limits.demoReserve(
      request({ ip: '10.0.0.6', forwarded: '203.0.113.77' }),
    )
    expect(second.ok).toBe(false)
    expect(second.message).toMatch(/network/i)
  })

  it('treats a malformed cookie as an anonymous visitor, not an error', async () => {
    const limits = await loadLimits({ DEMO_PER_VISITOR_CAP: 1 })

    for (const cookie of [
      `${limits.DEMO_VISITOR_COOKIE}=%zz`,
      `${limits.DEMO_VISITOR_COOKIE}=`,
      `${limits.DEMO_VISITOR_COOKIE}=nodothere`,
    ]) {
      const slot = limits.demoReserve(request({ cookie }))
      expect(slot).toMatchObject({ ok: true, minted: true })
    }
  })

  it('gives the slot back when the build fails', async () => {
    const limits = await loadLimits({ DEMO_PER_VISITOR_CAP: 1 })
    const first = limits.demoReserve(request())
    const cookie = mintCookie(limits, first)

    expect(limits.demoReserve(request({ cookie })).ok).toBe(false)

    // A provider failure is not the visitor's fault, so a retry works.
    limits.demoRelease(first)
    expect(limits.demoReserve(request({ cookie })).ok).toBe(true)
  })
})
