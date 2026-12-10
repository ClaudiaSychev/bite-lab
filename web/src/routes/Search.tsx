import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { displayNameOf, profilePath, searchUsers, type PublicUser } from '../recipes/api.ts'

type State = { status: 'loading' } | { status: 'loaded'; users: PublicUser[] } | { status: 'error'; error: string }

// Public and read-only: finds cooks with published recipes by username or display name.
function SearchResults({ q }: { q: string }) {
  const [state, setState] = useState<State>({ status: 'loading' })

  useEffect(() => {
    let cancelled = false
    searchUsers(q).then(
      (users) => {
        if (!cancelled) setState({ status: 'loaded', users })
      },
      (err: unknown) => {
        if (!cancelled) setState({ status: 'error', error: err instanceof Error ? err.message : 'Search failed' })
      },
    )
    return () => {
      cancelled = true
    }
  }, [q])

  if (state.status === 'loading') return <p className="text-gray-500">Searching…</p>
  if (state.status === 'error')
    return (
      <p role="alert" className="text-red-600">
        {state.error}
      </p>
    )
  if (state.users.length === 0)
    return (
      <div className="text-gray-500">
        <p>No cooks with published recipes match “{q}”.</p>
        <p className="mt-1 text-sm">Search only lists cooks who have published at least one recipe.</p>
      </div>
    )
  return (
    <ul aria-label="Cooks" className="flex flex-col divide-y divide-gray-200 border-y border-gray-200">
      {state.users.map((user) => (
        <li key={user.username} className="py-3">
          <Link to={profilePath(user.username)} className="font-semibold underline-offset-2 hover:underline">
            {displayNameOf(user)}
          </Link>
          {user.displayName && <span className="ml-2 text-sm text-gray-500">@{user.username}</span>}
        </li>
      ))}
    </ul>
  )
}

function Search() {
  const [params] = useSearchParams()
  const q = (params.get('q') ?? '').trim()

  useEffect(() => {
    const previous = document.title
    document.title = q ? `“${q}” · Search · Recipe Lab` : 'Search · Recipe Lab'
    return () => {
      document.title = previous
    }
  }, [q])

  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-3xl font-bold">{q ? `Cooks matching “${q}”` : 'Search cooks'}</h1>
      <div className="mt-6">
        {q ? (
          // Keyed so a new query starts from a fresh loading state.
          <SearchResults key={q} q={q} />
        ) : (
          <p className="text-gray-500">
            Type a username or display name in the search box to find cooks with published recipes.
          </p>
        )}
      </div>
    </main>
  )
}

export default Search
