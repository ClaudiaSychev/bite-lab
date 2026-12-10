import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import Avatar from '../account/Avatar.tsx'
import { useAuth } from '../auth/auth-context.ts'
import {
  displayNameOf,
  getPublicProfile,
  listPublishedRecipes,
  publicRecipePath,
  unpublishRecipe,
  type PublicProfile,
} from '../recipes/api.ts'

type State =
  | { status: 'loading' }
  | { status: 'loaded'; profile: PublicProfile }
  | { status: 'not-found' }
  | { status: 'error'; error: string }

const dateFormat = new Intl.DateTimeFormat('en', { month: 'long', day: 'numeric', year: 'numeric' })

// Public and read-only: works logged out. When the owner views their own profile,
// each recipe also gets Edit/Unpublish (ids come from the owner-only API, not the public one).
function UserProfileView({ username }: { username: string }) {
  const { status: authStatus, user } = useAuth()
  const [state, setState] = useState<State>({ status: 'loading' })
  const [ownIds, setOwnIds] = useState<ReadonlyMap<string, string>>(new Map())
  const [busySlug, setBusySlug] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    getPublicProfile(username).then(
      (profile) => {
        if (!cancelled) setState(profile ? { status: 'loaded', profile } : { status: 'not-found' })
      },
      (err: unknown) => {
        if (!cancelled) setState({ status: 'error', error: err instanceof Error ? err.message : 'Could not load profile' })
      },
    )
    return () => {
      cancelled = true
    }
  }, [username])

  const profileUser = state.status === 'loaded' ? state.profile.user : null
  const profileUsername = profileUser?.username ?? null
  const profileName = profileUser ? displayNameOf(profileUser) : null
  const isOwner = authStatus === 'authenticated' && user !== null && user.username === profileUsername

  useEffect(() => {
    if (!isOwner) return
    let cancelled = false
    listPublishedRecipes().then(
      (own) => {
        if (!cancelled) setOwnIds(new Map(own.map((r) => [r.slug, r.id])))
      },
      () => {
        // No controls if this fails; the public list still shows.
      },
    )
    return () => {
      cancelled = true
    }
  }, [isOwner])

  useEffect(() => {
    if (!profileName) return
    const previous = document.title
    document.title = `${profileName} · Recipe Lab`
    return () => {
      document.title = previous
    }
  }, [profileName])

  async function unpublish(slug: string, recipeId: string) {
    setBusySlug(slug)
    setActionError(null)
    try {
      await unpublishRecipe(recipeId)
      setState((prev) =>
        prev.status === 'loaded'
          ? { ...prev, profile: { ...prev.profile, recipes: prev.profile.recipes.filter((r) => r.slug !== slug) } }
          : prev,
      )
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not unpublish recipe')
    } finally {
      setBusySlug(null)
    }
  }

  return (
    <main className="mx-auto max-w-2xl p-8">
      <div>
        {state.status === 'loading' && <p className="text-gray-500">Loading…</p>}
        {state.status === 'error' && (
          <p role="alert" className="text-red-600">
            {state.error}
          </p>
        )}
        {state.status === 'not-found' && (
          <div role="alert">
            <h1 className="text-2xl font-bold">User not found</h1>
            <p className="mt-2 text-gray-600">There's no cook called “{username}” on Recipe Lab.</p>
          </div>
        )}
        {state.status === 'loaded' && (
          <>
            <div className="flex items-center gap-4">
              <Avatar url={state.profile.user.avatarUrl} name={displayNameOf(state.profile.user)} size="lg" />
              <div className="min-w-0">
                <h1 className="text-3xl font-bold break-words">{displayNameOf(state.profile.user)}</h1>
                {state.profile.user.displayName && <p className="text-gray-500">@{state.profile.user.username}</p>}
              </div>
            </div>
            {state.profile.user.bio && (
              <p className="mt-4 whitespace-pre-line break-words text-gray-800">
                {state.profile.user.bio}
              </p>
            )}
            <p className="mt-1 text-gray-600">
              {state.profile.recipes.length === 1
                ? '1 published recipe'
                : `${state.profile.recipes.length} published recipes`}
            </p>
            {actionError && (
              <p role="alert" className="mt-4 text-sm text-red-600">
                {actionError}
              </p>
            )}
            <section aria-label="Published recipes" className="mt-6">
              {state.profile.recipes.length === 0 ? (
                <p className="text-gray-500">
                  {isOwner
                    ? "You haven't published any recipes yet."
                    : `${displayNameOf(state.profile.user)} hasn't published any recipes yet.`}
                </p>
              ) : (
                <ul className="flex flex-col divide-y divide-gray-200 border-y border-gray-200">
                  {state.profile.recipes.map((recipe) => {
                    const recipeId = isOwner ? ownIds.get(recipe.slug) : undefined
                    return (
                      <li key={recipe.slug} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-3">
                        <div className="min-w-0 flex-1">
                          <Link
                            to={publicRecipePath(state.profile.user.username, recipe.slug)}
                            className="font-semibold underline-offset-2 hover:underline"
                          >
                            {recipe.title}
                          </Link>
                          <p className="text-sm text-gray-600">
                            Published{' '}
                            <time dateTime={recipe.publishedAt}>
                              {dateFormat.format(new Date(recipe.publishedAt))}
                            </time>
                          </p>
                        </div>
                        {recipeId && (
                          <div className="flex items-center gap-3 text-sm">
                            <Link
                              to={`/recipes/${encodeURIComponent(recipeId)}`}
                              aria-label={`Edit ${recipe.title}`}
                              className="underline"
                            >
                              Edit
                            </Link>
                            <button
                              type="button"
                              onClick={() => void unpublish(recipe.slug, recipeId)}
                              disabled={busySlug === recipe.slug}
                              aria-label={`Unpublish ${recipe.title}`}
                              className="text-red-700 underline disabled:opacity-50"
                            >
                              Unpublish
                            </button>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  )
}

// Keyed by username so moving between profiles starts fresh.
function UserProfile() {
  const { username = '' } = useParams()
  return <UserProfileView key={username} username={username} />
}

export default UserProfile
