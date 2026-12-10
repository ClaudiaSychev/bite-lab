import { renderToString } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue, type User } from '../auth/auth-context.ts'
import SiteLayout from '../SiteLayout.tsx'
import { MAX_AVATAR_BYTES, avatarFileError, removeAvatar, updateProfile, uploadAvatar } from './api.ts'
import Avatar from './Avatar.tsx'

const chef: User = { id: '1', username: 'chef', displayName: null, bio: null, avatarUrl: null }

afterEach(() => {
  vi.unstubAllGlobals()
})

function renderHeader(user: User | null) {
  const value: AuthContextValue = {
    user,
    status: user ? 'authenticated' : 'anonymous',
    login: async () => {},
    signup: async () => {},
    logout: async () => {},
    updateUser: () => {},
  }
  return renderToString(
    <AuthContext.Provider value={value}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<SiteLayout />}>
            <Route path="/" element={<p>home</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

describe('header profile button', () => {
  it('links to profile settings when logged in, showing the picture or an initial', () => {
    const withInitial = renderHeader({ ...chef, displayName: 'Ana' })
    expect(withInitial).toMatch(/<a[^>]*aria-label="Profile settings"[^>]*href="\/settings\/profile"/)
    expect(withInitial).toContain('>A</span>')

    const withPicture = renderHeader({ ...chef, avatarUrl: '/api/public/users/chef/avatar?v=1' })
    expect(withPicture).toContain('src="/api/public/users/chef/avatar?v=1"')
  })

  it('is not shown when logged out', () => {
    expect(renderHeader(null)).not.toContain('Profile settings')
  })
})

describe('Avatar', () => {
  it('falls back to the first letter of the name, skipping the @', () => {
    expect(renderToString(<Avatar url={null} name="@chef" size="sm" />)).toContain('>C</span>')
    expect(renderToString(<Avatar url={null} name="élodie" size="sm" />)).toContain('>É</span>')
  })
})

describe('avatarFileError', () => {
  it('accepts PNG, JPEG and WebP up to 8 MB only', () => {
    expect(avatarFileError({ type: 'image/png', size: MAX_AVATAR_BYTES })).toBeNull()
    expect(avatarFileError({ type: 'image/webp', size: 10 })).toBeNull()
    expect(avatarFileError({ type: 'image/png', size: MAX_AVATAR_BYTES + 1 })).toBe('Choose an image of 8 MB or less')
    expect(avatarFileError({ type: 'image/svg+xml', size: 10 })).toBe('Choose a PNG, JPEG or WebP image')
    expect(avatarFileError({ type: 'image/gif', size: 10 })).toBe('Choose a PNG, JPEG or WebP image')
  })
})

describe('account api', () => {
  function respondWith(body: unknown, status = 200) {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('PATCHes name and bio to /api/auth/me', async () => {
    const saved = { ...chef, displayName: 'Ana', bio: 'Bakes.' }
    const fetchMock = respondWith({ user: saved })
    await expect(updateProfile({ displayName: 'Ana', bio: 'Bakes.' })).resolves.toEqual(saved)
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Ana', bio: 'Bakes.' }),
    })
  })

  it('PUTs the picture as the raw body and DELETEs to remove it', async () => {
    const file = new Blob(['png-bytes'], { type: 'image/png' })
    const fetchMock = respondWith({ user: { ...chef, avatarUrl: '/x?v=1' } })
    await uploadAvatar(file)
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/me/avatar', {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: file,
    })
    await removeAvatar()
    expect(fetchMock).toHaveBeenLastCalledWith('/api/auth/me/avatar', { method: 'DELETE' })
  })

  it("rejects with the api's error message", async () => {
    respondWith({ error: 'Bio must be at most 500 characters' }, 400)
    await expect(updateProfile({ displayName: '', bio: 'x' })).rejects.toThrow('Bio must be at most 500 characters')
  })
})
