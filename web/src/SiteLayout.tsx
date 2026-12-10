import { type FormEvent } from 'react'
import { Link, Outlet, useNavigate, useSearchParams } from 'react-router'
import Avatar from './account/Avatar.tsx'
import { useAuth } from './auth/auth-context.ts'
import { displayNameOf, searchPath } from './recipes/api.ts'

// Shown on every page: home link, a search box for finding cooks, and (when logged in)
// a button to the profile settings page.
function SiteHeader() {
  const { status, user } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const current = params.get('q') ?? ''

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const q = new FormData(event.currentTarget).get('q')
    const query = typeof q === 'string' ? q.trim() : ''
    if (query) void navigate(searchPath(query))
  }

  return (
    <header className="border-b border-gray-200">
      <div className="mx-auto flex max-w-2xl flex-wrap items-center gap-4 px-8 py-3">
        <Link to="/" className="text-sm font-semibold text-gray-500">
          Recipe Lab
        </Link>
        <form role="search" onSubmit={submit} className="ml-auto flex items-center gap-2">
          {/* Keyed by the current query so the box follows back/forward navigation. */}
          <input
            key={current}
            type="search"
            name="q"
            defaultValue={current}
            aria-label="Search cooks"
            placeholder="Search cooks"
            className="w-48 rounded border border-gray-300 px-2 py-1 text-sm"
          />
          <button type="submit" className="rounded border border-gray-300 px-2 py-1 text-sm">
            Search
          </button>
        </form>
        {status === 'authenticated' && user && (
          <Link
            to="/settings/profile"
            aria-label="Profile settings"
            title="Profile settings"
            className="rounded-full focus:outline-2 focus:outline-offset-2"
          >
            <Avatar url={user.avatarUrl} name={displayNameOf(user)} size="sm" />
          </Link>
        )}
      </div>
    </header>
  )
}

export default function SiteLayout() {
  return (
    <>
      <SiteHeader />
      <Outlet />
    </>
  )
}
