/**
 * Caps for the signed-out free preview (`POST /api/demo/deck`).
 *
 * Kept out of `server/app.js` so the identity the cap is counted against can be
 * exercised on its own: the cookie, its signature and the tally are the only
 * interesting logic in the preview's cheapness story, and they are all here.
 *
 * The preview is deliberately cheap:
 *  - three slides, never the requested length, so a preview costs a fraction
 *    of the deck it is advertising;
 *  - an anonymous visitor cookie is what the cap is counted against, with the
 *    caller's IP kept as a looser backstop. Counting by IP alone told a
 *    first-time visitor behind an office or carrier NAT that they had already
 *    used "their" previews — a refusal at the site's only call to action;
 *  - the tally is in-process, so on a serverless host it is a brake rather
 *    than a quota — the hard bound is the slide count itself.
 */
import crypto from 'node:crypto'

export const DEMO_MIN_PROMPT = 12
export const DEMO_MAX_PROMPT = 300
export const DEMO_LENGTH = '3 cards'
export const DEMO_DAILY_CAP = Math.max(0, Number(process.env.DEMO_DAILY_CAP ?? 80) || 0)
export const DEMO_PER_VISITOR_CAP = Math.max(
  1,
  Number(process.env.DEMO_PER_VISITOR_CAP ?? 2) || 2,
)
export const DEMO_PER_IP_CAP = Math.max(1, Number(process.env.DEMO_PER_IP_CAP ?? 20) || 20)

/**
 * Identity for a visitor with no account: a random id in a signed cookie.
 *
 * The signature keeps the tally from being filled with ids a client invented,
 * so the maps stay bounded by real visitors. A visitor who clears the cookie
 * gets a new id — that is what the IP ceiling is for, and why it is looser
 * than the per-visitor one.
 */
export const DEMO_VISITOR_COOKIE = 'slideai_preview_visitor'
const DEMO_VISITOR_SECRET =
  process.env.DEMO_ID_SECRET || process.env.JWT_SECRET || 'slideai-dev-secret-change-me'
const DEMO_VISITOR_COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000
// Stops a scripted client without cookies from growing the maps without bound.
// A memory brake, not a quota: real traffic never reaches it.
const DEMO_TALLY_MAX_KEYS = 5000

let demoTally = { day: '', total: 0, byVisitor: new Map(), byIp: new Map() }

/** Behind a proxy the socket address is the proxy, so read the edge header. */
export function demoClientIp(req) {
  const forwarded = String(req.headers?.['x-forwarded-for'] || '')
    .split(',')[0]
    .trim()
  return forwarded || req.ip || ''
}

function demoRollDay() {
  const day = new Date().toISOString().slice(0, 10)
  if (demoTally.day !== day) {
    demoTally = { day, total: 0, byVisitor: new Map(), byIp: new Map() }
  }
}

export function demoVisitorSignature(id) {
  return crypto
    .createHmac('sha256', DEMO_VISITOR_SECRET)
    .update(String(id))
    .digest('base64url')
    .slice(0, 22)
}

/** The visitor id from the request cookie, or '' when absent or forged. */
export function demoVisitorIdFromCookie(req) {
  const header = String(req.headers?.cookie || '')
  if (!header) return ''
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() !== DEMO_VISITOR_COOKIE) continue
    let raw = ''
    try {
      raw = decodeURIComponent(part.slice(eq + 1).trim())
    } catch {
      // A malformed cookie is an anonymous visitor, not a 500.
      return ''
    }
    const dot = raw.lastIndexOf('.')
    if (dot <= 0) return ''
    const id = raw.slice(0, dot)
    const given = Buffer.from(raw.slice(dot + 1))
    const expected = Buffer.from(demoVisitorSignature(id))
    if (given.length !== expected.length) return ''
    return crypto.timingSafeEqual(given, expected) ? id : ''
  }
  return ''
}

/** The visitor's id, minting one when the request has none. */
function demoVisitor(req) {
  const existing = demoVisitorIdFromCookie(req)
  if (existing) return { id: existing, minted: false }
  return { id: crypto.randomBytes(9).toString('base64url'), minted: true }
}

export function demoSetVisitorCookie(res, id) {
  res.cookie(DEMO_VISITOR_COOKIE, `${id}.${demoVisitorSignature(id)}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: DEMO_VISITOR_COOKIE_MAX_AGE_MS,
    path: '/',
  })
}

function demoDecrement(map, key) {
  if (!key) return
  const used = map.get(key) || 0
  if (used <= 1) map.delete(key)
  else map.set(key, used - 1)
}

/** Reserve one preview before generating; returns a refusal instead of spending. */
export function demoReserve(req) {
  demoRollDay()
  if (DEMO_DAILY_CAP === 0) {
    return {
      ok: false,
      status: 503,
      code: 'demo_unavailable',
      message: 'The free preview is paused right now. Create an account to build your deck.',
    }
  }

  const visitor = demoVisitor(req)
  const ip = demoClientIp(req)

  // The visitor is checked before the network: someone who has not had their
  // own previews is never refused because a colleague used the office IP.
  const visitorUsed = demoTally.byVisitor.get(visitor.id) || 0
  if (visitorUsed >= DEMO_PER_VISITOR_CAP) {
    return {
      ok: false,
      status: 429,
      code: 'demo_rate_limited',
      message:
        'You have used today’s free previews. Create a free account to keep building — the first $5 of credits is on us.',
    }
  }

  const ipUsed = ip ? demoTally.byIp.get(ip) || 0 : 0
  if (ipUsed >= DEMO_PER_IP_CAP) {
    return {
      ok: false,
      status: 429,
      code: 'demo_rate_limited',
      message:
        'The free preview is getting a lot of use from your network right now. Create a free account and we’ll build your whole deck instead — the first $5 of credits is on us.',
    }
  }

  if (demoTally.total >= DEMO_DAILY_CAP) {
    return {
      ok: false,
      status: 429,
      code: 'demo_busy',
      message:
        'The free preview has hit today’s limit. Create a free account to build your deck — the first $5 of credits is on us.',
    }
  }

  demoTally.total += 1
  demoTally.byVisitor.set(visitor.id, visitorUsed + 1)
  if (ip) demoTally.byIp.set(ip, ipUsed + 1)
  if (
    demoTally.byVisitor.size > DEMO_TALLY_MAX_KEYS ||
    demoTally.byIp.size > DEMO_TALLY_MAX_KEYS
  ) {
    demoTally.byVisitor.clear()
    demoTally.byIp.clear()
  }

  return { ok: true, visitorId: visitor.id, minted: visitor.minted, ip }
}

/** A provider failure is not the visitor's fault, so give the slot back. */
export function demoRelease(slot) {
  if (!slot) return
  demoRollDay()
  demoTally.total = Math.max(0, demoTally.total - 1)
  demoDecrement(demoTally.byVisitor, slot.visitorId)
  demoDecrement(demoTally.byIp, slot.ip)
}

/**
 * Empty the in-process tally. The tests import this module fresh and set their
 * own caps, but the tally is module state, so a test that needs a clean slate
 * (the IP backstop, which every test's address could otherwise fill) says so
 * explicitly.
 */
export function resetDemoTally() {
  demoTally = { day: '', total: 0, byVisitor: new Map(), byIp: new Map() }
}
