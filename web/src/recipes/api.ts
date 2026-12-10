import type { DraftPayload, Ingredient, Instruction } from './draft.ts'

export interface RecipeSummary {
  id: string
  title: string
  updatedAt: string
  versionCount: number
}

export interface Recipe extends RecipeSummary {
  ingredients: Ingredient[]
  instructions: Instruction[]
  notes: string
  createdAt: string
  publishedVersionId: string | null
  slug: string | null
  publishedAt: string | null
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init)
  if (res.status === 204) return undefined as T
  const body = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) throw new Error(body.error ?? 'Something went wrong')
  return body as T
}

export async function listInProgressRecipes(): Promise<RecipeSummary[]> {
  const { recipes } = await request<{ recipes: RecipeSummary[] }>('/api/recipes')
  return recipes
}

export async function getRecipe(id: string): Promise<Recipe> {
  const { recipe } = await request<{ recipe: Recipe }>(`/api/recipes/${encodeURIComponent(id)}`)
  return recipe
}

export async function createRecipe(): Promise<{ id: string }> {
  const { recipe } = await request<{ recipe: { id: string } }>('/api/recipes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  return recipe
}

export function deleteRecipe(id: string): Promise<void> {
  return request<void>(`/api/recipes/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function updateRecipe(id: string, draft: DraftPayload): Promise<{ updatedAt: string }> {
  const { recipe } = await request<{ recipe: { updatedAt: string } }>(
    `/api/recipes/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft),
    },
  )
  return recipe
}

export interface VersionSummary {
  id: string
  version: number
  label: string | null
  createdAt: string
}

export interface RecipeVersion extends VersionSummary {
  title: string
  ingredients: Ingredient[]
  instructions: Instruction[]
  notes: string
}

function versionsPath(recipeId: string, versionId?: string): string {
  const base = `/api/recipes/${encodeURIComponent(recipeId)}/versions`
  return versionId === undefined ? base : `${base}/${encodeURIComponent(versionId)}`
}

export async function listVersions(recipeId: string): Promise<VersionSummary[]> {
  const { versions } = await request<{ versions: VersionSummary[] }>(versionsPath(recipeId))
  return versions
}

// Snapshots the draft as last saved on the server; flush pending autosaves first.
export async function createVersion(recipeId: string, label: string): Promise<VersionSummary> {
  const { version } = await request<{ version: VersionSummary }>(versionsPath(recipeId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label }),
  })
  return version
}

export async function getVersion(recipeId: string, versionId: string): Promise<RecipeVersion> {
  const { version } = await request<{ version: RecipeVersion }>(versionsPath(recipeId, versionId))
  return version
}

export async function restoreVersion(recipeId: string, versionId: string): Promise<Recipe> {
  const { recipe } = await request<{ recipe: Recipe }>(`${versionsPath(recipeId, versionId)}/restore`, {
    method: 'POST',
  })
  return recipe
}

export interface Publication {
  publishedVersionId: string
  slug: string
  publishedAt: string
}

export interface PublishedRecipeSummary {
  id: string
  slug: string
  publishedAt: string
  // Title of the published version, which may differ from the draft's.
  title: string
  version: { id: string; version: number; label: string | null }
}

export interface PublicUser {
  username: string
  displayName: string | null
}

// Display name when set, otherwise @username.
export function displayNameOf(user: PublicUser): string {
  return user.displayName?.trim() || `@${user.username}`
}

// Public payload: the published snapshot without any internal ids, plus author and date.
export interface PublicRecipe {
  title: string
  author: PublicUser
  publishedAt: string
  ingredients: Omit<Ingredient, 'id'>[]
  instructions: Omit<Instruction, 'id'>[]
  notes: string
}

export function publicRecipePath(username: string, slug: string): string {
  return `/u/${encodeURIComponent(username)}/${encodeURIComponent(slug)}`
}

export async function publishVersion(recipeId: string, versionId: string): Promise<Publication> {
  const { publication } = await request<{ publication: Publication }>(
    `/api/recipes/${encodeURIComponent(recipeId)}/publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ versionId }),
    },
  )
  return publication
}

export function unpublishRecipe(recipeId: string): Promise<void> {
  return request<void>(`/api/recipes/${encodeURIComponent(recipeId)}/publish`, { method: 'DELETE' })
}

export async function listPublishedRecipes(): Promise<PublishedRecipeSummary[]> {
  const { recipes } = await request<{ recipes: PublishedRecipeSummary[] }>('/api/recipes/published')
  return recipes
}

// The current user's recipe behind a public slug, or null if it isn't theirs.
export async function findOwnRecipeBySlug(slug: string): Promise<{ id: string } | null> {
  const res = await fetch(`/api/recipes/by-slug/${encodeURIComponent(slug)}`)
  if (res.status === 404 || res.status === 401) return null
  if (!res.ok) throw new Error('Something went wrong')
  const { recipe } = (await res.json()) as { recipe: { id: string } }
  return recipe
}

export async function getPublicRecipe(username: string, slug: string): Promise<PublicRecipe> {
  const { recipe } = await request<{ recipe: PublicRecipe }>(
    `/api/public/users/${encodeURIComponent(username)}/recipes/${encodeURIComponent(slug)}`,
  )
  return recipe
}

export interface PublicProfile {
  user: PublicUser & { bio: string | null; avatarUrl: string | null }
  // Published recipes only, newest first.
  recipes: Array<{ title: string; slug: string; publishedAt: string }>
}

export function profilePath(username: string): string {
  return `/u/${encodeURIComponent(username)}`
}

// Resolves null when there's no such user.
export async function getPublicProfile(username: string): Promise<PublicProfile | null> {
  const res = await fetch(`/api/public/users/${encodeURIComponent(username)}/recipes`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error('Could not load this profile')
  return (await res.json()) as PublicProfile
}

export function searchPath(q: string): string {
  return `/search?${new URLSearchParams({ q }).toString()}`
}

// Cooks with at least one published recipe whose username or display name starts with q.
export async function searchUsers(q: string): Promise<PublicUser[]> {
  const { users } = await request<{ users: PublicUser[] }>(
    `/api/public/users?${new URLSearchParams({ q }).toString()}`,
  )
  return users
}
