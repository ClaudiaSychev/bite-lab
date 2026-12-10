import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { prisma } from './db.ts'

const app = createApp()
type Agent = ReturnType<typeof request.agent>

async function signedInAgent(username: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/signup').send({ username, password: 'password-123' }).expect(201)
  const user = await prisma.user.findUniqueOrThrow({ where: { username } })
  return { agent, userId: user.id }
}

const published = {
  title: 'Shakshuka',
  ingredients: [{ id: 'ing-tomato', name: 'tomatoes', quantity: { type: 'single', value: 4 }, unit: '', note: '' }],
  instructions: [{ id: 'step-simmer', text: 'Simmer the sauce.' }],
  notes: 'Serve with bread.',
}
// Draft content written after publishing. None of it may ever reach the public endpoint.
const laterDraft = {
  title: 'DRAFT-ONLY title',
  ingredients: [{ id: 'ing-secret', name: 'DRAFT-ONLY harissa', quantity: null, unit: '', note: '' }],
  instructions: [{ id: 'step-secret', text: 'DRAFT-ONLY step' }],
  notes: 'DRAFT-ONLY notes',
}

// Owner "chef" publishes v1, saves an unpublished v2, then keeps editing the draft.
async function publishedRecipe(agent: Agent, userId: string) {
  const recipe = await prisma.recipe.create({ data: { userId, ...published } })
  const v1 = (await agent.post(`/api/recipes/${recipe.id}/versions`).send({ label: 'public' })).body.version
  await agent.patch(`/api/recipes/${recipe.id}`).send({ notes: 'DRAFT-ONLY v2 notes' }).expect(200)
  const v2 = (await agent.post(`/api/recipes/${recipe.id}/versions`).send({ label: 'DRAFT-ONLY label' })).body.version
  const { slug } = (await agent.post(`/api/recipes/${recipe.id}/publish`).send({ versionId: v1.id }).expect(200)).body
    .publication
  await agent.patch(`/api/recipes/${recipe.id}`).send(laterDraft).expect(200)
  return { recipeId: recipe.id, v1Id: v1.id as string, v2Id: v2.id as string, slug: slug as string }
}

// Everything that reads or changes one specific recipe. All must go through requireOwner.
function ownerOnlyRoutes(ids: { recipeId: string; v1Id: string; v2Id: string }) {
  const r = `/api/recipes/${ids.recipeId}`
  return [
    { name: 'read draft', send: (a: Agent) => a.get(r) },
    { name: 'edit draft', send: (a: Agent) => a.patch(r).send({ title: 'Hijacked' }) },
    { name: 'list versions', send: (a: Agent) => a.get(`${r}/versions`) },
    { name: 'read a version', send: (a: Agent) => a.get(`${r}/versions/${ids.v1Id}`) },
    { name: 'save a version', send: (a: Agent) => a.post(`${r}/versions`).send({ label: 'Hijacked' }) },
    { name: 'restore a version', send: (a: Agent) => a.post(`${r}/versions/${ids.v2Id}/restore`) },
    { name: 'publish', send: (a: Agent) => a.post(`${r}/publish`).send({ versionId: ids.v2Id }) },
    { name: 'unpublish', send: (a: Agent) => a.delete(`${r}/publish`) },
    // Last, so the routes above still have a recipe to act on when the owner runs them.
    { name: 'delete', send: (a: Agent) => a.delete(r) },
  ]
}

async function snapshotState(recipeId: string) {
  return {
    recipe: await prisma.recipe.findUnique({ where: { id: recipeId } }),
    versions: await prisma.recipeVersion.findMany({ where: { recipeId }, orderBy: { version: 'asc' } }),
  }
}

beforeEach(async () => {
  await prisma.recipe.updateMany({ data: { publishedVersionId: null } })
  await prisma.recipeVersion.deleteMany()
  await prisma.recipe.deleteMany()
  await prisma.session.deleteMany()
  await prisma.user.deleteMany()
})

afterAll(async () => {
  await prisma.$disconnect()
})

describe('public read: GET /api/public/users/:username/recipes/:slug', () => {
  it('works logged out and returns the published snapshot', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const { slug } = await publishedRecipe(agent, userId)

    const res = await request(app).get(`/api/public/users/chef/recipes/${slug}`)
    expect(res.status).toBe(200)
    expect(res.body.recipe).toMatchObject({
      title: 'Shakshuka',
      ingredients: [{ name: 'tomatoes', quantity: { type: 'single', value: 4 }, unit: '', note: '' }],
      instructions: [{ text: 'Simmer the sauce.' }],
      notes: 'Serve with bread.',
      author: { username: 'chef', displayName: null },
    })
  })

  it('returns only the snapshot, author and publish date: no draft, history or internal ids', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const ids = await publishedRecipe(agent, userId)

    const res = await request(app).get(`/api/public/users/chef/recipes/${ids.slug}`)
    expect(Object.keys(res.body)).toEqual(['recipe'])
    expect(Object.keys(res.body.recipe).sort()).toEqual(
      ['author', 'ingredients', 'instructions', 'notes', 'publishedAt', 'title'].sort(),
    )
    expect(Object.keys(res.body.recipe.ingredients[0]).sort()).toEqual(['name', 'note', 'quantity', 'unit'])
    expect(Object.keys(res.body.recipe.instructions[0])).toEqual(['text'])

    const raw = res.text
    expect(raw).not.toContain('DRAFT-ONLY') // draft content and the unpublished v2
    expect(raw).not.toContain('public') // v1's label: version metadata stays private
    for (const secret of [ids.recipeId, ids.v1Id, ids.v2Id, userId, 'ing-tomato', 'step-simmer']) {
      expect(raw).not.toContain(secret)
    }
    expect(raw).not.toMatch(/passwordHash|userId|versionId|"version"|"versions"|"id"/)
  })

  it('also serves the same public data to a logged-in stranger', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const stranger = await signedInAgent('stranger')
    const { slug } = await publishedRecipe(agent, userId)
    const anon = await request(app).get(`/api/public/users/chef/recipes/${slug}`)
    const theirs = await stranger.agent.get(`/api/public/users/chef/recipes/${slug}`)
    expect(theirs.status).toBe(200)
    expect(theirs.body).toEqual(anon.body)
  })

  it('404s for a recipe that was never published, an unpublished one, and an unknown slug', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const { recipeId, slug } = await publishedRecipe(agent, userId)

    await agent.delete(`/api/recipes/${recipeId}/publish`).expect(204)
    const gone = await request(app).get(`/api/public/users/chef/recipes/${slug}`)
    expect(gone.status).toBe(404)
    expect(gone.text).not.toContain('Shakshuka')

    const neverPublished = await prisma.recipe.create({ data: { userId, title: 'Secret', slug: 'secret-abc123' } })
    await request(app).get(`/api/public/users/chef/recipes/${neverPublished.slug}`).expect(404)
    await request(app).get('/api/public/users/chef/recipes/does-not-exist').expect(404)
  })

  it('accepts no writes', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const { slug } = await publishedRecipe(agent, userId)
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await request(app)[method](`/api/public/users/chef/recipes/${slug}`).send({ title: 'Hijacked' })
      expect(res.status).toBe(404)
    }
    expect((await request(app).get(`/api/public/users/chef/recipes/${slug}`)).body.recipe.title).toBe('Shakshuka')
  })
})

describe('requireOwner on every per-recipe route', () => {
  it('returns 401 for logged-out requests and changes nothing', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const ids = await publishedRecipe(agent, userId)
    const before = await snapshotState(ids.recipeId)

    for (const route of ownerOnlyRoutes(ids)) {
      const res = await route.send(request.agent(app))
      expect(res.status, route.name).toBe(401)
    }
    expect(await snapshotState(ids.recipeId)).toEqual(before)
  })

  it("returns 404 to another user, who can't edit, unpublish, delete or read versions", async () => {
    const { agent, userId } = await signedInAgent('chef')
    const other = await signedInAgent('other')
    const ids = await publishedRecipe(agent, userId)
    const before = await snapshotState(ids.recipeId)

    for (const route of ownerOnlyRoutes(ids)) {
      const res = await route.send(other.agent)
      expect(res.status, route.name).toBe(404)
      expect(res.body, route.name).toEqual({ error: 'Recipe not found' })
    }
    expect(await snapshotState(ids.recipeId)).toEqual(before)
    // Still published, unchanged.
    expect((await request(app).get(`/api/public/users/chef/recipes/${ids.slug}`)).body.recipe.title).toBe('Shakshuka')
  })

  it("can't be sidestepped by pairing your own recipe with someone else's version", async () => {
    const { agent, userId } = await signedInAgent('chef')
    const other = await signedInAgent('other')
    const ids = await publishedRecipe(agent, userId)
    const mine = (await other.agent.post('/api/recipes').send({ title: 'Mine' })).body.recipe.id as string

    await other.agent.get(`/api/recipes/${mine}/versions/${ids.v1Id}`).expect(404)
    await other.agent.post(`/api/recipes/${mine}/versions/${ids.v1Id}/restore`).expect(404)
    await other.agent.post(`/api/recipes/${mine}/publish`).send({ versionId: ids.v1Id }).expect(404)
    const own = await prisma.recipe.findUniqueOrThrow({ where: { id: mine } })
    expect(own).toMatchObject({ title: 'Mine', publishedVersionId: null })
  })

  it('gives the owner the same 404 for a recipe id that does not exist', async () => {
    const { agent } = await signedInAgent('chef')
    const res = await agent.get('/api/recipes/no-such-recipe/versions')
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Recipe not found' })
  })

  it('lets the owner through on every route', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const ids = await publishedRecipe(agent, userId)
    const statuses = []
    for (const route of ownerOnlyRoutes(ids)) statuses.push([route.name, (await route.send(agent)).status])
    expect(statuses).toEqual([
      ['read draft', 200],
      ['edit draft', 200],
      ['list versions', 200],
      ['read a version', 200],
      ['save a version', 201],
      ['restore a version', 200],
      ['publish', 200],
      ['unpublish', 204],
      ['delete', 204],
    ])
  })
})

describe('GET /api/recipes/by-slug/:slug', () => {
  it("gives the owner the recipe id, 404s for anyone else's slug, and 401s logged out", async () => {
    const { agent, userId } = await signedInAgent('chef')
    const other = await signedInAgent('other')
    const ids = await publishedRecipe(agent, userId)

    const mine = await agent.get(`/api/recipes/by-slug/${ids.slug}`)
    expect(mine.status).toBe(200)
    expect(mine.body.recipe).toEqual({ id: ids.recipeId, publishedVersionId: ids.v1Id })

    await other.agent.get(`/api/recipes/by-slug/${ids.slug}`).expect(404)
    await request(app).get(`/api/recipes/by-slug/${ids.slug}`).expect(401)
  })
})
