import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import App from './App.tsx'

describe('App', () => {
  it('renders the home route', () => {
    const html = renderToString(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    )
    expect(html).toContain('Recipe Lab')
  })
  it('serves public recipe pages outside the login wall', () => {
    const html = renderToString(
      <MemoryRouter initialEntries={['/u/chef/pancakes-abc123']}>
        <App />
      </MemoryRouter>,
    )
    // Rendered directly (loading the recipe), not held behind the auth check.
    expect(html).toContain('Loading…')
    expect(html).toContain('href="/"')
  })
  it('serves public profile pages outside the login wall', () => {
    const html = renderToString(
      <MemoryRouter initialEntries={['/u/chef']}>
        <App />
      </MemoryRouter>,
    )
    expect(html).toContain('Loading…')
    expect(html).toContain('href="/"')
  })
  it('serves the search page outside the login wall, with the query in the header search box', () => {
    const html = renderToString(
      <MemoryRouter initialEntries={['/search?q=ana']}>
        <App />
      </MemoryRouter>,
    )
    expect(html).toContain('Cooks matching “ana”')
    expect(html).toContain('Searching…')
    expect(html).toMatch(/<form role="search"/)
    expect(html).toMatch(/<input[^>]*value="ana"/)
  })
  it('no longer has a client-side /r/:slug route (the server redirects those)', () => {
    const html = renderToString(
      <MemoryRouter initialEntries={['/r/pancakes-abc123']}>
        <App />
      </MemoryRouter>,
    )
    expect(html).not.toContain('Loading…')
  })
  it('keeps profile settings behind the login check', () => {
    const html = renderToString(
      <MemoryRouter initialEntries={['/settings/profile']}>
        <App />
      </MemoryRouter>,
    )
    expect(html).not.toContain('Profile settings</h1>')
  })
})
