import sharp from 'sharp'
import request from 'supertest'
import { crc32, deflateSync } from 'node:zlib'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { prisma } from './db.ts'
import {
  AVATAR_PROCESSING_CONCURRENCY,
  AVATAR_PROCESSING_QUEUE,
  AVATAR_SIZE,
  AVATAR_UPLOADS_PER_HOUR,
  MAX_AVATAR_BYTES,
  MAX_AVATAR_PIXELS,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  avatarProcessing,
  avatarUploadLimiter,
  detectImageType,
} from './profile.ts'

const app = createApp()

// Just the signatures, for detectImageType. Not decodable images.
const PNG_SIGNATURE = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)])
const JPEG_SIGNATURE = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)])
const WEBP_SIGNATURE = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(32, 3)])
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

// Real images, generated with sharp.
function solid(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } } })
}
const realPng = (w = 64, h = 64) => solid(w, h).png().toBuffer()
const realJpeg = (w = 64, h = 64) => solid(w, h).jpeg().toBuffer()
const realWebp = (w = 64, h = 64) => solid(w, h).webp().toBuffer()

// A valid PNG claiming width x height pixels, with only a few bytes of actual image data.
function pngHeaderClaiming(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.set([8, 2, 0, 0, 0], 8) // 8-bit RGB
  return Buffer.concat([
    PNG_SIGNATURE.subarray(0, 8),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.alloc(16))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// Fetches a URL from the app as raw bytes.
async function fetchBytes(url: string) {
  const res = await request(app)
    .get(url)
    .buffer(true)
    .parse((r, done) => {
      const chunks: Buffer[] = []
      r.on('data', (c: Buffer) => chunks.push(c))
      r.on('end', () => done(null, Buffer.concat(chunks)))
    })
  return { res, bytes: res.body as Buffer }
}

async function signedInAgent(username: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/signup').send({ username, password: 'password-123' }).expect(201)
  return agent
}

const stored = (username: string) =>
  prisma.user.findUniqueOrThrow({ where: { username }, select: { displayName: true, bio: true } })

const uploadAvatar = (agent: ReturnType<typeof request.agent>, data: Buffer, type = 'image/png') =>
  agent.put('/api/auth/me/avatar').set('Content-Type', type).send(data)

beforeEach(async () => {
  avatarUploadLimiter.reset()
  await prisma.recipe.updateMany({ data: { publishedVersionId: null } })
  await prisma.recipeVersion.deleteMany()
  await prisma.recipe.deleteMany()
  await prisma.session.deleteMany()
  await prisma.user.deleteMany()
})

afterAll(async () => {
  await prisma.$disconnect()
})

describe('GET /api/auth/me', () => {
  it('returns the profile fields the settings page edits', async () => {
    const agent = await signedInAgent('chef')
    await agent.patch('/api/auth/me').send({ displayName: 'Chef Ana', bio: 'Bakes bread.' }).expect(200)
    const res = await agent.get('/api/auth/me').expect(200)
    expect(res.body.user).toEqual({
      id: expect.any(String),
      username: 'chef',
      displayName: 'Chef Ana',
      bio: 'Bakes bread.',
      avatarUrl: null,
    })
  })
})

describe('PATCH /api/auth/me (name and bio)', () => {
  it('saves trimmed values and shows them on the public profile', async () => {
    const agent = await signedInAgent('chef')
    const res = await agent.patch('/api/auth/me').send({ displayName: '  Chef Ana ', bio: '\n Bakes bread.\r\nLoves dal. \n' })
    expect(res.status).toBe(200)
    expect(res.body.user).toMatchObject({ displayName: 'Chef Ana', bio: 'Bakes bread.\nLoves dal.' })

    const profile = await request(app).get('/api/public/users/chef/recipes')
    expect(profile.body.user).toEqual({
      username: 'chef',
      displayName: 'Chef Ana',
      bio: 'Bakes bread.\nLoves dal.',
      avatarUrl: null,
    })
  })

  it('updates only the fields sent, and clears a field with null or blank', async () => {
    const agent = await signedInAgent('chef')
    await agent.patch('/api/auth/me').send({ displayName: 'Chef Ana', bio: 'Bakes bread.' }).expect(200)

    await agent.patch('/api/auth/me').send({ bio: 'New bio' }).expect(200)
    expect(await stored('chef')).toEqual({ displayName: 'Chef Ana', bio: 'New bio' })

    await agent.patch('/api/auth/me').send({ displayName: '   ' }).expect(200)
    expect(await stored('chef')).toEqual({ displayName: null, bio: 'New bio' })

    await agent.patch('/api/auth/me').send({ bio: null }).expect(200)
    expect(await stored('chef')).toEqual({ displayName: null, bio: null })
  })

  it('enforces length limits in visible characters', async () => {
    const agent = await signedInAgent('chef')
    const longestName = 'é'.repeat(MAX_DISPLAY_NAME_LENGTH - 1) + '🍞'
    const longestBio = 'x'.repeat(MAX_BIO_LENGTH)
    await agent.patch('/api/auth/me').send({ displayName: longestName, bio: longestBio }).expect(200)

    const name = await agent.patch('/api/auth/me').send({ displayName: 'x'.repeat(MAX_DISPLAY_NAME_LENGTH + 1) })
    expect(name.status).toBe(400)
    expect(name.body.error).toBe(`Display name must be at most ${MAX_DISPLAY_NAME_LENGTH} characters`)
    const bio = await agent.patch('/api/auth/me').send({ bio: 'x'.repeat(MAX_BIO_LENGTH + 1) })
    expect(bio.status).toBe(400)
    expect(bio.body.error).toBe(`Bio must be at most ${MAX_BIO_LENGTH} characters`)
    expect(await stored('chef')).toEqual({ displayName: longestName, bio: longestBio })
  })

  it('rejects invalid values, changing nothing, even when another field in the request is valid', async () => {
    const agent = await signedInAgent('chef')
    await agent.patch('/api/auth/me').send({ displayName: 'Chef Ana', bio: 'Bakes bread.' }).expect(200)

    for (const body of [
      {},
      { displayName: 42 },
      { bio: ['x'] },
      { displayName: 'Chef\nAna' }, // names are one line
      { bio: 'bell\u0007' },
      { displayName: 'Valid', bio: 'x'.repeat(MAX_BIO_LENGTH + 1) },
    ]) {
      const res = await agent.patch('/api/auth/me').send(body)
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    expect(await stored('chef')).toEqual({ displayName: 'Chef Ana', bio: 'Bakes bread.' })
  })

  it('requires login and only ever changes your own profile', async () => {
    await signedInAgent('chef')
    const other = await signedInAgent('other')

    await request(app).patch('/api/auth/me').send({ displayName: 'Hijacked' }).expect(401)
    await other.patch('/api/auth/me').send({ displayName: 'Other', username: 'chef', id: 'x' }).expect(200)

    expect(await stored('chef')).toEqual({ displayName: null, bio: null })
    expect(await stored('other')).toEqual({ displayName: 'Other', bio: null })
  })
})

describe('profile picture', () => {
  it('uploads, serves it publicly with a versioned URL, replaces and removes it', async () => {
    const agent = await signedInAgent('chef')

    const first = await uploadAvatar(agent, await realPng())
    expect(first.status).toBe(200)
    const firstUrl: string = first.body.user.avatarUrl
    expect(firstUrl).toMatch(/^\/api\/public\/users\/chef\/avatar\?v=\d+$/)

    // Logged out, on the profile and at the URL itself.
    expect((await request(app).get('/api/public/users/chef/recipes')).body.user.avatarUrl).toBe(firstUrl)
    const { res, bytes } = await fetchBytes(firstUrl)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('image/webp')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['content-security-policy']).toBe("default-src 'none'")
    expect((await sharp(bytes).metadata()).format).toBe('webp')

    await new Promise((r) => setTimeout(r, 5))
    const second = await uploadAvatar(agent, await realJpeg(), 'image/jpeg')
    expect(second.body.user.avatarUrl).not.toBe(firstUrl)

    const removed = await agent.delete('/api/auth/me/avatar').expect(200)
    expect(removed.body.user.avatarUrl).toBeNull()
    await request(app).get('/api/public/users/chef/avatar').expect(404)
    expect(await prisma.avatar.count()).toBe(0)
  })

  it('re-encodes PNG, JPEG and WebP uploads as WebP, whatever Content-Type they were sent with', async () => {
    const agent = await signedInAgent('chef')
    for (const [make, type] of [
      [realPng, 'image/png'],
      [realJpeg, 'application/octet-stream'],
      [realWebp, 'image/png'],
    ] as const) {
      const original = await make()
      await uploadAvatar(agent, original, type).expect(200)
      const avatar = await prisma.avatar.findFirstOrThrow()
      expect(avatar.mimeType).toBe('image/webp')
      expect((await sharp(Buffer.from(avatar.data)).metadata()).format).toBe('webp')
      // Never the uploaded bytes themselves.
      expect(Buffer.compare(Buffer.from(avatar.data), original)).not.toBe(0)
    }
  })

  it(`crops to a square of at most ${AVATAR_SIZE}px, much smaller than the upload, and never enlarges`, async () => {
    const agent = await signedInAgent('chef')
    // A large, noisy photo-like JPEG (noise doesn't compress, like a real photo).
    const noise = Buffer.alloc(1600 * 1200 * 3)
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24
    const photo = await sharp(noise, { raw: { width: 1600, height: 1200, channels: 3 } }).jpeg({ quality: 80 }).toBuffer()
    expect(photo.length).toBeLessThan(MAX_AVATAR_BYTES)

    await uploadAvatar(agent, photo, 'image/jpeg').expect(200)
    let stored = Buffer.from((await prisma.avatar.findFirstOrThrow()).data)
    expect(await sharp(stored).metadata()).toMatchObject({ width: AVATAR_SIZE, height: AVATAR_SIZE })
    expect(stored.length).toBeLessThan(photo.length / 4)

    // Small pictures stay small.
    await uploadAvatar(agent, await realPng(40, 40)).expect(200)
    stored = Buffer.from((await prisma.avatar.findFirstOrThrow()).data)
    expect(await sharp(stored).metadata()).toMatchObject({ width: 40, height: 40 })
  })

  it('drops EXIF metadata (like GPS location) and applies the photo orientation first', async () => {
    const agent = await signedInAgent('chef')
    // 120x60 landscape, tagged "rotate 90°" (orientation 6) like a phone photo, with location-like EXIF.
    const photo = await solid(120, 60)
      .jpeg()
      .withExif({ IFD0: { Copyright: 'SECRET-LOCATION', ImageDescription: 'SECRET-LOCATION' } })
      .withMetadata({ orientation: 6 })
      .toBuffer()
    expect(photo.includes('SECRET-LOCATION')).toBe(true)

    await uploadAvatar(agent, photo, 'image/jpeg').expect(200)
    const { bytes } = await fetchBytes('/api/public/users/chef/avatar')
    expect(bytes.includes('SECRET-LOCATION')).toBe(false)
    const meta = await sharp(bytes).metadata()
    expect(meta.exif).toBeUndefined()
    expect(meta.orientation).toBeUndefined()
    // Upright: the landscape photo is shown as the portrait it was taken as.
    expect({ width: meta.width, height: meta.height }).toEqual({ width: 60, height: 120 })
  })

  it('rejects SVG and other non-images by their bytes, whatever they claim to be', async () => {
    const agent = await signedInAgent('chef')
    await uploadAvatar(agent, await realPng()).expect(200)
    const before = Buffer.from((await prisma.avatar.findFirstOrThrow()).data)

    for (const [data, type] of [
      [SVG, 'image/svg+xml'],
      [SVG, 'image/png'],
      [Buffer.from('GIF89a'), 'image/gif'],
      [Buffer.from('just text'), 'image/jpeg'],
      [Buffer.alloc(0), 'image/png'],
    ] as const) {
      const res = await uploadAvatar(agent, data, type)
      expect(res.status, type).toBe(415)
      expect(res.body.error).toBe('Profile picture must be a PNG, JPEG or WebP image')
    }
    // The earlier picture is untouched.
    expect(Buffer.compare(Buffer.from((await prisma.avatar.findFirstOrThrow()).data), before)).toBe(0)
  })

  it('rejects files that only look like images: a valid signature followed by junk', async () => {
    const agent = await signedInAgent('chef')
    for (const fake of [PNG_SIGNATURE, JPEG_SIGNATURE, WEBP_SIGNATURE, Buffer.concat([PNG_SIGNATURE, SVG])]) {
      const res = await uploadAvatar(agent, fake)
      expect(res.status).toBe(422)
      expect(res.body.error).toBe("Profile picture couldn't be read as an image")
    }
    // A real image truncated halfway is refused too.
    const png = await realPng(300, 300)
    expect((await uploadAvatar(agent, png.subarray(0, png.length / 2))).status).toBe(422)
    expect(await prisma.avatar.count()).toBe(0)
  })

  it(`refuses images over ${MAX_AVATAR_PIXELS / 1_000_000} megapixels without decoding them`, async () => {
    const agent = await signedInAgent('chef')
    // A tiny file claiming to be 30,000 x 30,000 pixels.
    const bomb = pngHeaderClaiming(30_000, 30_000)
    expect(bomb.length).toBeLessThan(200)
    const res = await uploadAvatar(agent, bomb)
    expect(res.status).toBe(422)
    expect(res.body.error).toBe('Profile picture is too large: at most 25 megapixels')
    expect(await prisma.avatar.count()).toBe(0)
  })

  it(`rejects uploads over ${MAX_AVATAR_BYTES / (1024 * 1024)} MB with a JSON error`, async () => {
    const agent = await signedInAgent('chef')
    const tooBig = Buffer.concat([await realPng(), Buffer.alloc(MAX_AVATAR_BYTES)])
    const res = await uploadAvatar(agent, tooBig)
    expect(res.status).toBe(413)
    expect(res.body.error).toBe('Profile picture must be at most 8 MB')
    expect(await prisma.avatar.count()).toBe(0)
  })

  it('requires login and only ever changes your own picture', async () => {
    const chef = await signedInAgent('chef')
    const other = await signedInAgent('other')
    await uploadAvatar(chef, await realPng()).expect(200)

    await uploadAvatar(request.agent(app), await realJpeg()).expect(401)
    await request(app).delete('/api/auth/me/avatar').expect(401)
    await other.delete('/api/auth/me/avatar').expect(200)
    await request(app).get('/api/public/users/chef/avatar').expect(200)
  })

  it('404s for unknown users and users without a picture', async () => {
    await signedInAgent('chef')
    await request(app).get('/api/public/users/chef/avatar').expect(404)
    await request(app).get('/api/public/users/nobody/avatar').expect(404)
  })
})

describe('upload limits', () => {
  it(`accepts uploads up to 8 MB`, async () => {
    const agent = await signedInAgent('chef')
    // A real PNG padded to just under the limit (PNG decoders ignore trailing bytes after IEND).
    const png = await realPng()
    const nearLimit = Buffer.concat([png, Buffer.alloc(MAX_AVATAR_BYTES - png.length - 1)])
    expect(nearLimit.length).toBeGreaterThan(7 * 1024 * 1024)
    await uploadAvatar(agent, nearLimit).expect(200)
  })

  it(`allows ${AVATAR_UPLOADS_PER_HOUR} uploads per user per hour, then 429 with Retry-After`, async () => {
    const chef = await signedInAgent('chef')
    const other = await signedInAgent('other')
    const png = await realPng(8, 8)

    // Failed attempts count too: they still cost the server work.
    await uploadAvatar(chef, Buffer.from('not an image')).expect(415)
    for (let i = 1; i < AVATAR_UPLOADS_PER_HOUR; i++) await uploadAvatar(chef, png).expect(200)
    // Removing isn't counted.
    await chef.delete('/api/auth/me/avatar').expect(200)

    const limited = await uploadAvatar(chef, png)
    expect(limited.status).toBe(429)
    expect(limited.body.error).toMatch(/^Too many picture uploads\. Try again in (60|59) minutes\.$/)
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(3500)
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(3600)
    expect(await prisma.avatar.count()).toBe(0)

    // Removing still works, and other users aren't affected.
    await chef.delete('/api/auth/me/avatar').expect(200)
    await uploadAvatar(other, png).expect(200)
  })

  it('returns 503 when too many pictures are already being processed server-wide', async () => {
    const agent = await signedInAgent('chef')
    // Fill every processing slot and the whole queue with tasks that wait until released.
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const blockers = Array.from({ length: AVATAR_PROCESSING_CONCURRENCY + AVATAR_PROCESSING_QUEUE }, () =>
      avatarProcessing.run(() => gate),
    )
    try {
      const res = await uploadAvatar(agent, await realPng())
      expect(res.status).toBe(503)
      expect(res.headers['retry-after']).toBe('10')
      expect(res.body.error).toBe('Lots of pictures are being uploaded right now. Try again in a few seconds.')
    } finally {
      release()
      await Promise.all(blockers)
    }
    // Once there's room again, uploads go through.
    await uploadAvatar(agent, await realPng()).expect(200)
  })
})

describe('detectImageType', () => {
  it('recognises PNG, JPEG and WebP signatures only', () => {
    expect(detectImageType(PNG_SIGNATURE)).toBe('image/png')
    expect(detectImageType(JPEG_SIGNATURE)).toBe('image/jpeg')
    expect(detectImageType(WEBP_SIGNATURE)).toBe('image/webp')
    expect(detectImageType(SVG)).toBeNull()
    expect(detectImageType(Buffer.from('GIF89a'))).toBeNull()
    expect(detectImageType(Buffer.alloc(0))).toBeNull()
  })
})
