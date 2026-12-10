import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useAuth } from '../auth/auth-context.ts'
import {
  displayNameOf,
  findOwnRecipeBySlug,
  getPublicRecipe,
  profilePath,
  unpublishRecipe,
  type PublicRecipe as PublicRecipeData,
} from '../recipes/api.ts'
import RecipeContent from '../recipes/RecipeContent.tsx'

type State = { status: 'loading' } | { status: 'loaded'; recipe: PublicRecipeData } | { status: 'error'; error: string }

const published = new Intl.DateTimeFormat('en', { month: 'long', day: 'numeric', year: 'numeric' })

// Edit/Unpublish for the author. Only rendered once the server has confirmed ownership;
// the server enforces it again on every write regardless of what the page shows.
function OwnerControls({ recipeId, onUnpublished }: { recipeId: string; onUnpublished: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function unpublish() {
    setBusy(true)
    setError(null)
    try {
      await unpublishRecipe(recipeId)
      onUnpublished()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not unpublish recipe')
      setBusy(false)
    }
  }

  return (
    <div
      role="region"
      aria-label="Owner controls"
      className="mt-4 flex flex-wrap items-center gap-3 rounded border border-gray-200 bg-gray-50 px-4 py-2 text-sm"
    >
      <span className="flex-1 text-gray-600">You published this recipe.</span>
      <Link to={`/recipes/${encodeURIComponent(recipeId)}`} className="underline">
        Edit
      </Link>
      <button
        type="button"
        onClick={() => void unpublish()}
        disabled={busy}
        className="text-red-700 underline disabled:opacity-50"
      >
        {busy ? 'Unpublishing…' : 'Unpublish'}
      </button>
      {error && (
        <p role="alert" className="w-full text-red-600">
          {error}
        </p>
      )}
    </div>
  )
}

// Public and read-only: works whether or not anyone is logged in.
function PublicRecipeView({ username, slug }: { username: string; slug: string }) {
  const { status: authStatus, user } = useAuth()
  const [state, setState] = useState<State>({ status: 'loading' })
  const [ownRecipeId, setOwnRecipeId] = useState<string | null>(null)
  const [unpublished, setUnpublished] = useState(false)

  useEffect(() => {
    let cancelled = false
    getPublicRecipe(username, slug).then(
      (recipe) => {
        if (!cancelled) setState({ status: 'loaded', recipe })
      },
      (err: unknown) => {
        if (!cancelled) setState({ status: 'error', error: err instanceof Error ? err.message : 'Could not load recipe' })
      },
    )
    return () => {
      cancelled = true
    }
  }, [username, slug])

  const author = state.status === 'loaded' ? state.recipe.author : null
  // Only the author can own it, so nobody else triggers the ownership lookup.
  const mightOwn = authStatus === 'authenticated' && user !== null && author !== null && user.username === author.username

  useEffect(() => {
    if (!mightOwn) return
    let cancelled = false
    findOwnRecipeBySlug(slug).then(
      (own) => {
        if (!cancelled) setOwnRecipeId(own?.id ?? null)
      },
      () => {
        // No controls if the check fails; the page itself still works.
      },
    )
    return () => {
      cancelled = true
    }
  }, [mightOwn, slug])

  useEffect(() => {
    if (state.status !== 'loaded') return
    const previous = document.title
    document.title = `${state.recipe.title} · Recipe Lab`
    return () => {
      document.title = previous
    }
  }, [state])

  return (
    <main className="mx-auto max-w-2xl p-8">
      <div>
        {state.status === 'loading' && <p className="text-gray-500">Loading…</p>}
        {state.status === 'error' && (
          <div role="alert">
            <h1 className="text-2xl font-bold">Recipe not found</h1>
            <p className="mt-2 text-gray-600">This recipe doesn't exist or is no longer published.</p>
          </div>
        )}
        {state.status === 'loaded' && unpublished && ownRecipeId && (
          <div role="status">
            <h1 className="text-2xl font-bold">Unpublished</h1>
            <p className="mt-2 text-gray-600">
              {state.recipe.title} is no longer public. Its link will work again if you republish it.
            </p>
            <Link to={`/recipes/${encodeURIComponent(ownRecipeId)}`} className="mt-4 inline-block text-sm underline">
              Back to the recipe
            </Link>
          </div>
        )}
        {state.status === 'loaded' && !unpublished && (
          <RecipeContent
            recipe={state.recipe}
            label={state.recipe.title}
            titleLevel={1}
            byline={
              <>
                <p className="mt-1 text-sm text-gray-600">
                  By{' '}
                  <Link to={profilePath(state.recipe.author.username)} className="font-medium underline">
                    {displayNameOf(state.recipe.author)}
                  </Link>{' '}
                  · Published{' '}
                  <time dateTime={state.recipe.publishedAt}>
                    {published.format(new Date(state.recipe.publishedAt))}
                  </time>
                </p>
                {ownRecipeId && mightOwn && (
                  <OwnerControls recipeId={ownRecipeId} onUnpublished={() => setUnpublished(true)} />
                )}
              </>
            }
          />
        )}
      </div>
    </main>
  )
}

// Keyed by URL so following a link to another recipe starts fresh.
function PublicRecipe() {
  const { username = '', slug = '' } = useParams()
  return <PublicRecipeView key={`${username}/${slug}`} username={username} slug={slug} />
}

export default PublicRecipe
