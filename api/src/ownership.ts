import type { NextFunction, Request, Response } from 'express'
import { prisma } from './db.ts'

export interface OwnedRecipe {
  id: string
  userId: string
  slug: string | null
  updatedAt: Date
}

// Typed side channel instead of res.locals (which is untyped).
const owned = new WeakMap<Response, OwnedRecipe>()

// The one authorization check for every route that reads or changes a specific recipe
// (draft, versions, publishing, delete). Expects the recipe id in req.params.id.
// - 401 when nobody is logged in.
// - 404 when the recipe doesn't exist OR belongs to someone else, so other users'
//   recipe ids can't be probed.
export async function requireOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  const user: unknown = res.locals.user
  if (typeof user !== 'object' || user === null || !('id' in user) || typeof user.id !== 'string') {
    res.status(401).json({ error: 'Not authenticated' })
    return
  }
  const id = req.params.id
  const recipe =
    typeof id === 'string'
      ? await prisma.recipe.findUnique({
          where: { id },
          select: { id: true, userId: true, slug: true, updatedAt: true },
        })
      : null
  if (!recipe || recipe.userId !== user.id) {
    res.status(404).json({ error: 'Recipe not found' })
    return
  }
  owned.set(res, recipe)
  next()
}

// The recipe requireOwner loaded for this request.
export function ownedRecipe(res: Response): OwnedRecipe {
  const recipe = owned.get(res)
  if (!recipe) throw new Error('requireOwner must run before this handler')
  return recipe
}
