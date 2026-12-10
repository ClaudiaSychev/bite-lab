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

// Creates a recipe, snapshots v1 with `title`, and publishes it at a fixed time.
async function publish(agent: Agent, userId: string, title: string, publishedAt: string) {
  const recipe = await prisma.recipe.create({ data: { userId, title, notes: `${title} notes` } })
  const version = (await agent.post(`/api/recipes/${recipe.id}/versions`).send({ label: `${title} label` })).body
    .version
  const { slug } = (await agent.post(`/api/recipes/${recipe.id}/publish`).send({ versionId: version.id }).expect(200))
    .body.publication
  await prisma.recipe.update({ where: { id: recipe.id }, data: { publishedAt: new Date(publishedAt) } })
  return { recipeId: recipe.id, versionId: version.id as string, slug: slug as string }
}

const profilePath = (username: string) => `/api/public/users/${username}/recipes`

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

describe('GET /api/public/users/:username/recipes', () => {
  it('works logged out and lists published recipes newest first', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const older = await publish(agent, userId, 'Focaccia', '2026-03-01T10:00:00Z')
    const newer = await publish(agent, userId, 'Shakshuka', '2026-05-01T10:00:00Z')
    const middle = await publish(agent, userId, 'Dal', '2026-04-01T10:00:00Z')

    const res = await request(app).get(profilePath('chef'))
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      user: { username: 'chef', displayName: null, bio: null, avatarUrl: null },
      recipes: [
        { title: 'Shakshuka', slug: newer.slug, publishedAt: '2026-05-01T10:00:00.000Z' },
        { title: 'Dal', slug: middle.slug, publishedAt: '2026-04-01T10:00:00.000Z' },
        { title: 'Focaccia', slug: older.slug, publishedAt: '2026-03-01T10:00:00.000Z' },
      ],
    })
  })

  it('never lists drafts or unpublished recipes, and shows published titles rather than draft edits', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const shown = await publish(agent, userId, 'Shakshuka', '2026-05-01T10:00:00Z')
    const withdrawn = await publish(agent, userId, 'WITHDRAWN recipe', '2026-04-01T10:00:00Z')
    await agent.delete(`/api/recipes/${withdrawn.recipeId}/publish`).expect(204)
    // A draft with saved versions that was never published.
    const draft = await prisma.recipe.create({ data: { userId, title: 'DRAFT-ONLY recipe' } })
    await agent.post(`/api/recipes/${draft.id}/versions`).send({ label: 'DRAFT-ONLY label' }).expect(201)
    // Editing the published recipe's draft must not change what the profile shows.
    await agent.patch(`/api/recipes/${shown.recipeId}`).send({ title: 'DRAFT-ONLY retitle' }).expect(200)

    const res = await request(app).get(profilePath('chef'))
    expect(res.body.recipes).toEqual([
      { title: 'Shakshuka', slug: shown.slug, publishedAt: '2026-05-01T10:00:00.000Z' },
    ])
    expect(res.text).not.toMatch(/DRAFT-ONLY|WITHDRAWN|label|notes/)
    expect(res.text).not.toContain(withdrawn.slug)
  })

  it('returns no internal data: only username, display name, and title/slug/publish date per recipe', async () => {
    const { agent, userId } = await signedInAgent('chef')
    const ids = await publish(agent, userId, 'Shakshuka', '2026-05-01T10:00:00Z')

    const res = await request(app).get(profilePath('chef'))
    expect(Object.keys(res.body).sort()).toEqual(['recipes', 'user'])
    expect(Object.keys(res.body.user).sort()).toEqual(['avatarUrl', 'bio', 'displayName', 'username'])
    expect(Object.keys(res.body.recipes[0]).sort()).toEqual(['publishedAt', 'slug', 'title'])
    for (const secret of [ids.recipeId, ids.versionId, userId]) expect(res.text).not.toContain(secret)
    expect(res.text).not.toMatch(/"id"|userId|passwordHash|createdAt|ingredients|instructions|version/)
  })

  it("lists only that user's recipes", async () => {
    const chef = await signedInAgent('chef')
    const other = await signedInAgent('other')
    await publish(chef.agent, chef.userId, 'Shakshuka', '2026-05-01T10:00:00Z')
    await publish(other.agent, other.userId, 'Not chef', '2026-06-01T10:00:00Z')

    const res = await request(app).get(profilePath('chef'))
    expect(res.body.recipes.map((r: { title: string }) => r.title)).toEqual(['Shakshuka'])
  })

  it('returns an empty list for a user who has published nothing', async () => {
    const { userId } = await signedInAgent('newcook')
    await prisma.recipe.create({ data: { userId, title: 'Just a draft' } })
    const res = await request(app).get(profilePath('newcook'))
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      user: { username: 'newcook', displayName: null, bio: null, avatarUrl: null },
      recipes: [],
    })
  })

  it('returns 404 for an unknown user', async () => {
    const res = await request(app).get(profilePath('nobody'))
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'User not found' })
  })

  it('matches usernames case-insensitively, like login', async () => {
    const { agent, userId } = await signedInAgent('chef')
    await publish(agent, userId, 'Shakshuka', '2026-05-01T10:00:00Z')
    const res = await request(app).get(profilePath('CHEF'))
    expect(res.status).toBe(200)
    expect(res.body.user.username).toBe('chef')
  })

  it('serves the same data to logged-in users, including the owner', async () => {
    const chef = await signedInAgent('chef')
    const stranger = await signedInAgent('stranger')
    await publish(chef.agent, chef.userId, 'Shakshuka', '2026-05-01T10:00:00Z')
    const anon = await request(app).get(profilePath('chef'))
    expect((await stranger.agent.get(profilePath('chef'))).body).toEqual(anon.body)
    expect((await chef.agent.get(profilePath('chef'))).body).toEqual(anon.body)
  })

  it('accepts no writes', async () => {
    await signedInAgent('chef')
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      expect((await request(app)[method](profilePath('chef')).send({})).status).toBe(404)
    }
  })
})
