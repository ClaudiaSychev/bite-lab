import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { prisma } from './db.ts'
import { SEARCH_LIMIT } from './public.ts'

const app = createApp()
type Agent = ReturnType<typeof request.agent>

async function signedInAgent(username: string, displayName?: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/signup').send({ username, password: 'password-123' }).expect(201)
  const user = await prisma.user.update({ where: { username }, data: { displayName: displayName ?? null } })
  return { agent, userId: user.id }
}

// Creates a recipe with draft-only content, snapshots v1, publishes it, then edits the draft again.
async function publish(agent: Agent, userId: string, title: string) {
  const recipe = await prisma.recipe.create({ data: { userId, title, notes: `${title} notes` } })
  const version = (await agent.post(`/api/recipes/${recipe.id}/versions`).send({ label: 'DRAFT-ONLY label' })).body
    .version
  const { slug } = (await agent.post(`/api/recipes/${recipe.id}/publish`).send({ versionId: version.id }).expect(200))
    .body.publication
  await agent.patch(`/api/recipes/${recipe.id}`).send({ title: 'DRAFT-ONLY title', notes: 'DRAFT-ONLY notes' })
  return { recipeId: recipe.id, versionId: version.id as string, slug: slug as string }
}

const recipePath = (username: string, slug: string) => `/api/public/users/${username}/recipes/${slug}`
const search = (q: string) => request(app).get('/api/public/users').query({ q })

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

describe('case-insensitive lookup', () => {
  it('finds a profile and a recipe whatever the case of the username and slug', async () => {
    const { agent, userId } = await signedInAgent('chef', 'Chef Ana')
    const { slug } = await publish(agent, userId, 'Shakshuka')

    const profile = await request(app).get('/api/public/users/ChEf/recipes').expect(200)
    expect(profile.body.user).toEqual({ username: 'chef', displayName: 'Chef Ana', bio: null, avatarUrl: null })

    const recipe = await request(app).get(recipePath('CHEF', slug.toUpperCase())).expect(200)
    expect(recipe.body.recipe).toMatchObject({
      title: 'Shakshuka',
      author: { username: 'chef', displayName: 'Chef Ana' },
    })
  })

  it("404s for a recipe requested under someone else's username", async () => {
    const chef = await signedInAgent('chef')
    await signedInAgent('other')
    const { slug } = await publish(chef.agent, chef.userId, 'Shakshuka')
    await request(app).get(recipePath('other', slug)).expect(404)
    await request(app).get(recipePath('nobody', slug)).expect(404)
  })
})

describe('per-user slug uniqueness', () => {
  it('lets two users publish recipes with the same slug, each at their own URL', async () => {
    const chef = await signedInAgent('chef')
    const baker = await signedInAgent('baker')
    const first = await publish(chef.agent, chef.userId, 'Focaccia')
    const second = await publish(baker.agent, baker.userId, 'Not focaccia')
    // Give the second recipe the first one's slug: allowed, because it belongs to another user.
    await prisma.recipe.update({ where: { id: second.recipeId }, data: { slug: first.slug } })

    const a = await request(app).get(recipePath('chef', first.slug)).expect(200)
    const b = await request(app).get(recipePath('baker', first.slug)).expect(200)
    expect(a.body.recipe.title).toBe('Focaccia')
    expect(b.body.recipe.title).toBe('Not focaccia')
  })

  it("rejects a duplicate slug within one user's recipes", async () => {
    const { userId } = await signedInAgent('chef')
    await prisma.recipe.create({ data: { userId, title: 'One', slug: 'same-slug' } })
    await expect(prisma.recipe.create({ data: { userId, title: 'Two', slug: 'same-slug' } })).rejects.toMatchObject({
      code: 'P2002',
    })
  })
})

describe('GET /r/:slug (old links)', () => {
  it('redirects permanently to /u/:username/:slug, logged out', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const { slug } = await publish(agent, userId, 'Shakshuka')

    const res = await request(app).get(`/r/${slug}`)
    expect(res.status).toBe(301)
    expect(res.headers.location).toBe(`/u/chef/${slug}`)
  })

  it('404s for unknown, never-published and unpublished slugs', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const { recipeId, slug } = await publish(agent, userId, 'Shakshuka')
    await prisma.recipe.create({ data: { userId, title: 'Secret', slug: 'secret-abc123' } })
    await agent.delete(`/api/recipes/${recipeId}/publish`).expect(204)

    for (const old of [slug, 'secret-abc123', 'does-not-exist']) {
      const res = await request(app).get(`/r/${old}`)
      expect(res.status, old).toBe(404)
      expect(res.headers.location, old).toBeUndefined()
    }
  })

  it('sends a slug shared by two users to the recipe that had it first', async () => {
    const chef = await signedInAgent('chef')
    const baker = await signedInAgent('baker')
    const original = await publish(chef.agent, chef.userId, 'Focaccia')
    const later = await publish(baker.agent, baker.userId, 'Focaccia')
    await prisma.recipe.update({ where: { id: later.recipeId }, data: { slug: original.slug } })

    const res = await request(app).get(`/r/${original.slug}`).expect(301)
    expect(res.headers.location).toBe(`/u/chef/${original.slug}`)
  })
})

describe('GET /api/public/users?q= (search)', () => {
  it('matches usernames and display names by case-insensitive prefix, logged out', async () => {
    const ana = await signedInAgent('anabaker', 'Chef Ana')
    const bob = await signedInAgent('bob', 'Anaïs Bob')
    const carl = await signedInAgent('carl', 'Carl')
    for (const u of [ana, bob, carl]) await publish(u.agent, u.userId, 'Bread')

    expect((await search('ANA')).body.users).toEqual([
      { username: 'anabaker', displayName: 'Chef Ana' },
      { username: 'bob', displayName: 'Anaïs Bob' },
    ])
    expect((await search('chef')).body.users).toEqual([{ username: 'anabaker', displayName: 'Chef Ana' }])
    // Prefix only: "baker" is inside "anabaker" but doesn't start it.
    expect((await search('baker')).body.users).toEqual([])
  })

  it('excludes users with no published recipes', async () => {
    const published = await signedInAgent('ana_published')
    await publish(published.agent, published.userId, 'Bread')
    const drafter = await signedInAgent('ana_drafts')
    await prisma.recipe.create({ data: { userId: drafter.userId, title: 'Draft' } })
    const withdrawn = await signedInAgent('ana_withdrawn')
    const gone = await publish(withdrawn.agent, withdrawn.userId, 'Bread')
    await withdrawn.agent.delete(`/api/recipes/${gone.recipeId}/publish`).expect(204)
    await signedInAgent('ana_nothing')

    expect((await search('ana')).body.users).toEqual([{ username: 'ana_published', displayName: null }])
  })

  it(`returns at most ${SEARCH_LIMIT} users`, async () => {
    for (let i = 0; i < SEARCH_LIMIT + 3; i++) {
      const username = `cook${String(i).padStart(2, '0')}`
      const user = await prisma.user.create({ data: { username, passwordHash: 'x' } })
      const recipe = await prisma.recipe.create({ data: { userId: user.id, title: 'Bread', slug: `bread-${i}` } })
      const version = await prisma.recipeVersion.create({
        data: { recipeId: recipe.id, version: 1, title: 'Bread', ingredients: [], instructions: [] },
      })
      await prisma.recipe.update({
        where: { id: recipe.id },
        data: { publishedVersionId: version.id, publishedAt: new Date() },
      })
    }
    const res = await search('cook')
    expect(res.body.users).toHaveLength(SEARCH_LIMIT)
    expect(res.body.users[0]).toEqual({ username: 'cook00', displayName: null })
  })

  it('treats LIKE wildcards literally and returns nothing for a blank query', async () => {
    const { agent, userId } = await signedInAgent('chef')
    await publish(agent, userId, 'Bread')
    expect((await search('%')).body.users).toEqual([])
    expect((await search('_hef')).body.users).toEqual([])
    expect((await search('   ')).body.users).toEqual([])
    expect((await request(app).get('/api/public/users')).body.users).toEqual([])
  })
})

describe('no draft or internal data in public responses', () => {
  it('leaks nothing from drafts, versions or ids across search, profile and recipe', async () => {
    const { agent, userId } = await signedInAgent('chef', 'Chef Ana')
    const ids = await publish(agent, userId, 'Shakshuka')
    // An unpublished recipe with its own saved version.
    const draft = await prisma.recipe.create({ data: { userId, title: 'DRAFT-ONLY recipe' } })
    await agent.post(`/api/recipes/${draft.id}/versions`).send({ label: 'DRAFT-ONLY v1' }).expect(201)

    const responses = {
      search: await search('chef'),
      profile: await request(app).get('/api/public/users/chef/recipes'),
      recipe: await request(app).get(recipePath('chef', ids.slug)),
    }
    for (const [name, res] of Object.entries(responses)) {
      expect(res.status, name).toBe(200)
      expect(res.text, name).not.toContain('DRAFT-ONLY')
      for (const secret of [ids.recipeId, ids.versionId, draft.id, userId]) {
        expect(res.text, name).not.toContain(secret)
      }
      expect(res.text, name).not.toMatch(/"id"|userId|passwordHash|createdAt|versionId|"version"|label/)
    }
    expect(responses.search.body).toEqual({ users: [{ username: 'chef', displayName: 'Chef Ana' }] })
  })
})
