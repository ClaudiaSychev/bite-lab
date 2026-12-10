import { Router } from 'express'
import { avatarUrl } from './account.ts'
import { prisma } from './db.ts'
import type { Prisma } from './generated/prisma/client.ts'

// Ingredient and step ids are editor bookkeeping; the public copy leaves them out.
function withoutIds(list: Prisma.JsonValue): Prisma.JsonValue[] {
  if (!Array.isArray(list)) return []
  return list.map((item) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'id'))
      : item,
  )
}

export const SEARCH_LIMIT = 20
const MAX_QUERY_LENGTH = 64

// Recipes that are currently live on a public page.
const isPublished = { publishedVersionId: { not: null }, slug: { not: null }, publishedAt: { not: null } }

type UsernameParams = { username: string }
type RecipeParams = { username: string; slug: string }

// Usernames are stored lowercased and slugs are generated lowercase, so lookups ignore case.
const normalize = (value: string) => value.trim().toLowerCase()

export function publicRecipeUrl(username: string, slug: string): string {
  return `/u/${encodeURIComponent(username)}/${encodeURIComponent(slug)}`
}

// Public, unauthenticated, read-only routes. They only ever expose published versions,
// usernames, display names, slugs and publish dates — never drafts, other versions, or internal ids.
export const publicRouter = Router()

// Cooks whose username or display name starts with q (case-insensitive) and who have
// published at least one recipe.
publicRouter.get('/users', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, MAX_QUERY_LENGTH) : ''
  if (q === '') {
    res.json({ users: [] })
    return
  }
  // Prisma's startsWith doesn't escape % and _ on SQLite, so this is raw (still parameterized) SQL.
  // SQLite's LIKE is case-insensitive for ASCII letters.
  const pattern = `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const users = await prisma.$queryRaw<Array<{ username: string; displayName: string | null }>>`
    SELECT u."username", u."displayName"
    FROM "User" u
    WHERE (u."username" LIKE ${pattern} ESCAPE '\\' OR u."displayName" LIKE ${pattern} ESCAPE '\\')
      AND EXISTS (
        SELECT 1 FROM "Recipe" r
        WHERE r."userId" = u."id"
          AND r."publishedVersionId" IS NOT NULL
          AND r."slug" IS NOT NULL
          AND r."publishedAt" IS NOT NULL
      )
    ORDER BY u."username"
    LIMIT ${SEARCH_LIMIT}`
  res.json({ users })
})

// A user's public profile: their published recipes, newest first.
publicRouter.get<UsernameParams>('/users/:username/recipes', async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { username: normalize(req.params.username) },
    select: {
      username: true,
      displayName: true,
      bio: true,
      avatar: { select: { updatedAt: true } },
      recipes: {
        where: isPublished,
        orderBy: { publishedAt: 'desc' },
        select: { slug: true, publishedAt: true, publishedVersion: { select: { title: true } } },
      },
    },
  })
  if (!user) {
    res.status(404).json({ error: 'User not found' })
    return
  }
  res.json({
    user: {
      username: user.username,
      displayName: user.displayName,
      bio: user.bio,
      avatarUrl: avatarUrl(user.username, user.avatar),
    },
    recipes: user.recipes.flatMap(({ slug, publishedAt, publishedVersion }) =>
      slug && publishedAt && publishedVersion ? [{ title: publishedVersion.title, slug, publishedAt }] : [],
    ),
  })
})

// A user's profile picture. Served with the type detected at upload, and locked down so the
// browser only ever treats it as an image.
publicRouter.get<UsernameParams>('/users/:username/avatar', async (req, res) => {
  const avatar = await prisma.avatar.findFirst({
    where: { user: { username: normalize(req.params.username) } },
    select: { mimeType: true, data: true },
  })
  if (!avatar) {
    res.status(404).json({ error: 'No profile picture' })
    return
  }
  res.set({
    'Content-Type': avatar.mimeType,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'",
    // The URL carries a version that changes on upload, so a day of caching is safe.
    'Cache-Control': 'public, max-age=86400',
  })
  res.send(Buffer.from(avatar.data))
})

// One published recipe: the published version's snapshot plus author and publish date.
publicRouter.get<RecipeParams>('/users/:username/recipes/:slug', async (req, res) => {
  const recipe = await prisma.recipe.findFirst({
    where: { ...isPublished, slug: normalize(req.params.slug), user: { username: normalize(req.params.username) } },
    select: {
      publishedAt: true,
      user: { select: { username: true, displayName: true } },
      publishedVersion: { select: { title: true, ingredients: true, instructions: true, notes: true } },
    },
  })
  if (!recipe?.publishedVersion || !recipe.publishedAt) {
    res.status(404).json({ error: 'Recipe not found' })
    return
  }
  const { title, ingredients, instructions, notes } = recipe.publishedVersion
  res.json({
    recipe: {
      title,
      ingredients: withoutIds(ingredients),
      instructions: withoutIds(instructions),
      notes,
      author: { username: recipe.user.username, displayName: recipe.user.displayName },
      publishedAt: recipe.publishedAt,
    },
  })
})

// Old links were /r/:slug, when slugs were globally unique. Sends them on to /u/:username/:slug.
// If a slug is now shared by several users, the recipe that had it first is the old link's target.
export const legacyRecipeRouter = Router()

legacyRecipeRouter.get<{ slug: string }>('/r/:slug', async (req, res) => {
  const recipe = await prisma.recipe.findFirst({
    where: { ...isPublished, slug: normalize(req.params.slug) },
    orderBy: { createdAt: 'asc' },
    select: { slug: true, user: { select: { username: true } } },
  })
  if (!recipe?.slug) {
    res.status(404).type('text').send('Recipe not found')
    return
  }
  res.redirect(301, publicRecipeUrl(recipe.user.username, recipe.slug))
})
