import { Router } from 'express'
import { currentUser } from './auth.ts'
import { prisma } from './db.ts'
import { Prisma } from './generated/prisma/client.ts'
import { ownedRecipe, requireOwner } from './ownership.ts'
import { makeSlug } from './slug.ts'

const MAX_SLUG_ATTEMPTS = 3

type SlugParams = { slug: string }

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
}

// Owner-side routes, mounted on the recipes router (behind requireAuth).
// Publishing points the recipe at one immutable version; the version itself is never written.
export function addPublishingRoutes(router: Router) {
  // The user's published recipes, as the public sees them (the published version's content).
  router.get('/published', async (_req, res) => {
    const recipes = await prisma.recipe.findMany({
      where: { userId: currentUser(res).id, publishedVersionId: { not: null } },
      orderBy: { publishedAt: 'desc' },
      select: {
        id: true,
        slug: true,
        publishedAt: true,
        publishedVersion: { select: { id: true, version: true, label: true, title: true } },
      },
    })
    res.json({
      recipes: recipes.flatMap(({ publishedVersion, ...recipe }) =>
        publishedVersion ? [{ ...recipe, title: publishedVersion.title, version: publishedVersion }] : [],
      ),
    })
  })

  // Lets the public page find out whether the viewer owns the recipe behind a slug, and its id
  // for Edit/Unpublish. Scoped to the current user: anyone else's slug is a 404.
  router.get<SlugParams>('/by-slug/:slug', async (req, res) => {
    const recipe = await prisma.recipe.findFirst({
      where: { slug: req.params.slug.toLowerCase(), userId: currentUser(res).id },
      select: { id: true, publishedVersionId: true },
    })
    if (!recipe) {
      res.status(404).json({ error: 'Recipe not found' })
      return
    }
    res.json({ recipe })
  })

  router.post('/:id/publish', requireOwner, async (req, res) => {
    const body: unknown = req.body
    const versionId =
      typeof body === 'object' && body !== null && 'versionId' in body ? body.versionId : undefined
    if (typeof versionId !== 'string' || versionId === '') {
      res.status(400).json({ error: 'versionId is required' })
      return
    }
    const recipe = ownedRecipe(res)
    const version = await prisma.recipeVersion.findFirst({
      where: { id: versionId, recipeId: recipe.id },
      select: { id: true, title: true },
    })
    if (!version) {
      res.status(404).json({ error: 'Version not found' })
      return
    }

    for (let attempt = 1; ; attempt++) {
      try {
        const published = await prisma.recipe.update({
          where: { id: recipe.id },
          data: {
            publishedVersionId: version.id,
            publishedAt: new Date(),
            slug: recipe.slug ?? makeSlug(version.title),
            // Publishing isn't an edit to the draft, so "last edited" stays put.
            updatedAt: recipe.updatedAt,
          },
          select: { publishedVersionId: true, slug: true, publishedAt: true },
        })
        res.json({ publication: published })
        return
      } catch (err) {
        if (isUniqueViolation(err) && !recipe.slug && attempt < MAX_SLUG_ATTEMPTS) continue
        throw err
      }
    }
  })

  // Takes the public page down. The slug is kept so republishing restores the same link.
  router.delete('/:id/publish', requireOwner, async (_req, res) => {
    const { id, userId, updatedAt } = ownedRecipe(res)
    await prisma.recipe.updateMany({
      where: { id, userId },
      data: { publishedVersionId: null, publishedAt: null, updatedAt },
    })
    res.status(204).end()
  })
}
