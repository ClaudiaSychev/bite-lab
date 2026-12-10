import { Router } from 'express'
import { prisma } from './db.ts'
import { parseLabel } from './draft.ts'
import { Prisma } from './generated/prisma/client.ts'
import { ownedRecipe } from './ownership.ts'

// Mounted under /api/recipes/:id/versions, behind requireOwner: every handler here
// acts on ownedRecipe(res), which is guaranteed to belong to the current user.
// Versions are immutable snapshots: there is deliberately no route that updates or deletes one.
export const versionsRouter = Router({ mergeParams: true })

type VersionParams = { versionId: string }

const SUMMARY = { id: true, version: true, label: true, createdAt: true } as const
const SNAPSHOT = { ...SUMMARY, title: true, ingredients: true, instructions: true, notes: true } as const
const MAX_NUMBERING_ATTEMPTS = 3

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
}

// Copies the saved draft into the next version number. Two saves racing for the same
// number hit the (recipeId, version) unique index; the loser retries with a fresh number.
async function snapshotDraft(recipeId: string, label: string | null) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        // Re-read inside the transaction: the snapshot must match the draft at this instant.
        const recipe = await tx.recipe.findUnique({ where: { id: recipeId } })
        if (!recipe) return null
        const latest = await tx.recipeVersion.aggregate({
          where: { recipeId },
          _max: { version: true },
        })
        return tx.recipeVersion.create({
          data: {
            recipeId,
            version: (latest._max.version ?? 0) + 1,
            label,
            title: recipe.title,
            ingredients: recipe.ingredients ?? [],
            instructions: recipe.instructions ?? [],
            notes: recipe.notes,
          },
          select: SUMMARY,
        })
      })
    } catch (err) {
      if (isUniqueViolation(err) && attempt < MAX_NUMBERING_ATTEMPTS) continue
      throw err
    }
  }
}

versionsRouter.get('/', async (_req, res) => {
  const versions = await prisma.recipeVersion.findMany({
    where: { recipeId: ownedRecipe(res).id },
    orderBy: { version: 'desc' },
    select: SUMMARY,
  })
  res.json({ versions })
})

// Snapshots the draft as last saved, so the client should flush pending autosaves first.
versionsRouter.post('/', async (req, res) => {
  const body: unknown = req.body
  const label = parseLabel(typeof body === 'object' && body !== null && 'label' in body ? body.label : undefined)
  if (!label.ok) {
    res.status(400).json({ error: label.error })
    return
  }
  const version = await snapshotDraft(ownedRecipe(res).id, label.value)
  if (!version) {
    res.status(404).json({ error: 'Recipe not found' })
    return
  }
  res.status(201).json({ version })
})

// Only versions of the owned recipe: another recipe's version id is a 404 here.
function findVersion(recipeId: string, versionId: string) {
  return prisma.recipeVersion.findFirst({ where: { id: versionId, recipeId }, select: SNAPSHOT })
}

versionsRouter.get<VersionParams>('/:versionId', async (req, res) => {
  const version = await findVersion(ownedRecipe(res).id, req.params.versionId)
  if (!version) {
    res.status(404).json({ error: 'Version not found' })
    return
  }
  res.json({ version })
})

// Copies a version back into the draft. Only the Recipe row changes; the version is read, never written.
versionsRouter.post<VersionParams>('/:versionId/restore', async (req, res) => {
  const { id: recipeId } = ownedRecipe(res)
  const version = await findVersion(recipeId, req.params.versionId)
  if (!version) {
    res.status(404).json({ error: 'Version not found' })
    return
  }
  const { _count, ...recipe } = await prisma.recipe.update({
    where: { id: recipeId },
    data: {
      title: version.title,
      ingredients: version.ingredients ?? [],
      instructions: version.instructions ?? [],
      notes: version.notes,
    },
    include: { _count: { select: { versions: true } } },
  })
  res.json({ recipe: { ...recipe, versionCount: _count.versions } })
})
