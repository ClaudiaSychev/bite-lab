import express, { Router, type NextFunction, type Request, type Response } from 'express'
import sharp from 'sharp'
import { accountUser } from './account.ts'
import { currentUser, requireAuth } from './auth.ts'
import { prisma } from './db.ts'
import { QueueFullError, RateLimiter, TaskLimiter } from './limits.ts'

export const MAX_DISPLAY_NAME_LENGTH = 50
export const MAX_BIO_LENGTH = 500
export const MAX_AVATAR_BYTES = 8 * 1024 * 1024
// Per user: picture uploads allowed in any rolling hour. Removing a picture isn't counted.
export const AVATAR_UPLOADS_PER_HOUR = 10
// Server-wide: pictures processed at once, and how many more may wait. Processing a large photo
// takes up to ~1s of CPU and ~100 MB of memory, so this bounds the total however many users upload.
export const AVATAR_PROCESSING_CONCURRENCY = 2
export const AVATAR_PROCESSING_QUEUE = 20

export const avatarUploadLimiter = new RateLimiter({ limit: AVATAR_UPLOADS_PER_HOUR, windowMs: 60 * 60 * 1000 })
export const avatarProcessing = new TaskLimiter({
  concurrency: AVATAR_PROCESSING_CONCURRENCY,
  maxQueued: AVATAR_PROCESSING_QUEUE,
})
// Pictures are stored as WebP, at most this many pixels on each side.
export const AVATAR_SIZE = 512
// Refuse images whose header claims more pixels than this before decoding them, so a small
// file describing an enormous image can't use up memory.
export const MAX_AVATAR_PIXELS = 25_000_000

// Display names are one line: no control characters at all.
const NAME_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f]/
// Bios may have line breaks and tabs, but no other control characters.
const BIO_FORBIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/

type FieldResult = { ok: true; value: string | null } | { ok: false; error: string }

// Trimmed; blank or null clears the field.
function parseText(
  raw: unknown,
  { label, max, forbidden }: { label: string; max: number; forbidden: RegExp },
): FieldResult {
  if (raw === null) return { ok: true, value: null }
  if (typeof raw !== 'string') return { ok: false, error: `${label} must be text` }
  const value = raw.replace(/\r\n?/g, '\n').trim()
  if (forbidden.test(value)) return { ok: false, error: `${label} contains invalid characters` }
  // Counted in characters as people see them, so accents and emoji count as one.
  if ([...value].length > max) return { ok: false, error: `${label} must be at most ${max} characters` }
  return { ok: true, value: value === '' ? null : value }
}

type ProfileUpdate = { displayName?: string | null; bio?: string | null }
type ParseResult = { ok: true; value: ProfileUpdate } | { ok: false; error: string }

function parseProfileUpdate(body: unknown): ParseResult {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Nothing to update' }
  const update: ProfileUpdate = {}
  if ('displayName' in body) {
    const parsed = parseText(body.displayName, {
      label: 'Display name',
      max: MAX_DISPLAY_NAME_LENGTH,
      forbidden: NAME_FORBIDDEN,
    })
    if (!parsed.ok) return parsed
    update.displayName = parsed.value
  }
  if ('bio' in body) {
    const parsed = parseText(body.bio, { label: 'Bio', max: MAX_BIO_LENGTH, forbidden: BIO_FORBIDDEN })
    if (!parsed.ok) return parsed
    update.bio = parsed.value
  }
  if (!('displayName' in update) && !('bio' in update)) return { ok: false, error: 'Nothing to update' }
  return { ok: true, value: update }
}

// Identifies the image from its first bytes rather than trusting the upload's Content-Type.
// Only formats browsers display as plain images are accepted (no SVG, which can carry scripts).
export function detectImageType(data: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png'
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  return null
}

type ProcessResult = { ok: true; data: Buffer } | { ok: false; status: number; error: string }

const TOO_MANY_PIXELS: ProcessResult = {
  ok: false,
  status: 422,
  error: `Profile picture is too large: at most ${MAX_AVATAR_PIXELS / 1_000_000} megapixels`,
}

// Every upload is decoded and re-encoded, so what's stored is always an image this server
// produced: turned upright per its EXIF orientation, cropped to a square of at most
// AVATAR_SIZE pixels, saved as WebP, with all metadata (EXIF, GPS, ICC, XMP) dropped.
export async function processAvatar(data: Buffer): Promise<ProcessResult> {
  // Cheap first check on the signature; the decode below is the real test.
  const signature = detectImageType(data)
  if (!signature) return { ok: false, status: 415, error: 'Profile picture must be a PNG, JPEG or WebP image' }
  try {
    const image = sharp(data, { limitInputPixels: MAX_AVATAR_PIXELS, failOn: 'error' })
    // Reads only the header: format and dimensions, without decoding the pixels.
    const { format, width, height } = await image.metadata()
    // The decoder must agree with the signature check.
    if (format !== 'png' && format !== 'jpeg' && format !== 'webp') {
      return { ok: false, status: 415, error: 'Profile picture must be a PNG, JPEG or WebP image' }
    }
    if (width * height > MAX_AVATAR_PIXELS) return TOO_MANY_PIXELS
    const output = await image
      .rotate()
      .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer()
    return { ok: true, data: output }
  } catch (err) {
    // limitInputPixels above is a backstop in case the header check is ever bypassed.
    if (err instanceof Error && /pixel limit/i.test(err.message)) return TOO_MANY_PIXELS
    return { ok: false, status: 422, error: "Profile picture couldn't be read as an image" }
  }
}

// The logged-in user's own profile settings. Mounted at /api/auth/me; every route acts only on
// the current user, so there's no way to name someone else.
export const profileRouter = Router()
profileRouter.use(requireAuth)

profileRouter.patch('/', async (req, res) => {
  const parsed = parseProfileUpdate(req.body as unknown)
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error })
    return
  }
  const { id } = currentUser(res)
  await prisma.user.update({ where: { id }, data: parsed.value })
  res.json({ user: await accountUser(id) })
})

// The image is the raw request body (Content-Type is ignored; the bytes decide the type).
// It's stored only after processAvatar has re-encoded it.
// Counted before the body is read, so a limited user can't make the server read 8 MB again.
// Every attempt counts, including ones refused for being too big or not an image.
function limitAvatarUploads(_req: Request, res: Response, next: NextFunction): void {
  const taken = avatarUploadLimiter.take(currentUser(res).id)
  if (!taken.ok) {
    const minutes = Math.max(1, Math.ceil(taken.retryAfterMs / 60_000))
    res.set('Retry-After', String(Math.ceil(taken.retryAfterMs / 1000)))
    res.status(429).json({
      error: `Too many picture uploads. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    })
    return
  }
  next()
}

profileRouter.put(
  '/avatar',
  limitAvatarUploads,
  express.raw({ type: () => true, limit: MAX_AVATAR_BYTES }),
  async (req, res) => {
    const body: unknown = req.body
    let processed: ProcessResult
    try {
      processed = await avatarProcessing.run(() => processAvatar(Buffer.isBuffer(body) ? body : Buffer.alloc(0)))
    } catch (err) {
      if (!(err instanceof QueueFullError)) throw err
      res.set('Retry-After', '10')
      res.status(503).json({ error: 'Lots of pictures are being uploaded right now. Try again in a few seconds.' })
      return
    }
    if (!processed.ok) {
      res.status(processed.status).json({ error: processed.error })
      return
    }
    const { id: userId } = currentUser(res)
    const mimeType = 'image/webp'
    const bytes = new Uint8Array(processed.data)
    await prisma.avatar.upsert({
      where: { userId },
      create: { userId, mimeType, data: bytes },
      update: { mimeType, data: bytes },
    })
    res.json({ user: await accountUser(userId) })
  },
)

profileRouter.delete('/avatar', async (_req, res) => {
  const { id: userId } = currentUser(res)
  await prisma.avatar.deleteMany({ where: { userId } })
  res.json({ user: await accountUser(userId) })
})

// Oversized uploads get a JSON error like every other api failure.
profileRouter.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (typeof err === 'object' && err !== null && 'type' in err && err.type === 'entity.too.large') {
    res.status(413).json({ error: `Profile picture must be at most ${MAX_AVATAR_BYTES / (1024 * 1024)} MB` })
    return
  }
  next(err)
})
