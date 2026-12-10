import { describe, expect, it } from 'vitest'
import { displayNameOf, profilePath, publicRecipePath, searchPath } from './api.ts'

describe('public URLs', () => {
  it('builds /u/:username/:slug recipe links', () => {
    expect(publicRecipePath('chef', 'focaccia-abc123')).toBe('/u/chef/focaccia-abc123')
    expect(publicRecipePath('a b', 'x/y')).toBe('/u/a%20b/x%2Fy')
  })

  it('builds profile and search links', () => {
    expect(profilePath('chef')).toBe('/u/chef')
    expect(searchPath('ana & co')).toBe('/search?q=ana+%26+co')
  })
})

describe('displayNameOf', () => {
  it('uses the display name when set and falls back to @username', () => {
    expect(displayNameOf({ username: 'chef', displayName: 'Chef Ana' })).toBe('Chef Ana')
    expect(displayNameOf({ username: 'chef', displayName: null })).toBe('@chef')
    expect(displayNameOf({ username: 'chef', displayName: '   ' })).toBe('@chef')
  })
})
