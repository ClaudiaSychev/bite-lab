import { expect, test, type Page } from '@playwright/test'

async function signUp(page: Page) {
  const username = `e2e_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  await page.goto('/signup')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password').fill('e2e-password')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'My recipes' })).toBeVisible()
  return username
}

// Creates a recipe with one step, saves v1 and publishes it. Returns its public path.
async function publishRecipe(page: Page, title: string) {
  await page.goto('/recipes')
  await page.getByRole('button', { name: 'New recipe' }).click()
  await page.getByLabel('Title', { exact: true }).fill(title)
  await page.getByRole('button', { name: '+ Add step' }).click()
  await page.getByLabel('Step 1', { exact: true }).fill(`Make the ${title}.`)
  const history = page.getByRole('complementary')
  await history.getByRole('button', { name: 'Save version' }).click()
  await expect(history).toContainText('Saved v1')
  await history.getByRole('button', { name: 'View v1' }).click()
  await page.getByRole('button', { name: 'Publish this version' }).click()
  const publicLink = page.getByRole('link', { name: /^\/u\/e2e_[a-z0-9_]+\/[a-z0-9-]+$/ })
  await expect(publicLink).toBeVisible()
  return (await publicLink.textContent()) ?? ''
}

test('a logged-out visitor searches a username, opens the profile, opens a recipe, and sees no edit controls', async ({
  page,
  browser,
}) => {
  const owner = await signUp(page)
  const publicPath = await publishRecipe(page, 'Focaccia')
  expect(publicPath).toMatch(new RegExp(`^/u/${owner}/focaccia-[a-z0-9]{6}$`))
  // A cook with nothing published never shows up in search.
  const drafterContext = await browser.newContext()
  const drafter = await signUp(await drafterContext.newPage())
  await drafterContext.close()

  const visitorContext = await browser.newContext()
  const visitor = await visitorContext.newPage()
  await visitor.goto('/')
  await expect(visitor.getByRole('link', { name: 'Log in' })).toBeVisible()

  // Search from the header, in upper case: matching ignores case.
  await visitor.getByRole('searchbox', { name: 'Search cooks' }).fill(owner.toUpperCase())
  await visitor.getByRole('button', { name: 'Search' }).click()
  await expect(visitor).toHaveURL(`/search?q=${owner.toUpperCase()}`)
  const results = visitor.getByRole('list', { name: 'Cooks' }).getByRole('listitem')
  await expect(results).toHaveCount(1)
  await results.getByRole('link', { name: `@${owner}` }).click()

  // Profile.
  await expect(visitor).toHaveURL(`/u/${owner}`)
  await expect(visitor.getByRole('heading', { level: 1, name: `@${owner}` })).toBeVisible()
  await visitor.getByRole('link', { name: 'Focaccia' }).click()

  // Recipe, at its username-based URL, read-only.
  await expect(visitor).toHaveURL(publicPath)
  await expect(visitor.getByRole('heading', { level: 1, name: 'Focaccia' })).toBeVisible()
  await expect(visitor.getByText('Make the Focaccia.')).toBeVisible()
  await visitor.waitForLoadState('networkidle')
  await expect(visitor.getByRole('region', { name: 'Owner controls' })).toHaveCount(0)
  await expect(visitor.getByRole('link', { name: /^Edit/ })).toHaveCount(0)
  await expect(visitor.getByRole('button', { name: /^Unpublish/ })).toHaveCount(0)

  // The cook with no published recipes isn't found.
  await visitor.getByRole('searchbox', { name: 'Search cooks' }).fill(drafter)
  await visitor.getByRole('button', { name: 'Search' }).click()
  await expect(visitor.getByText(`No cooks with published recipes match “${drafter}”.`)).toBeVisible()
  await visitorContext.close()
})

test('old /r/:slug links redirect to /u/:username/:slug', async ({ page, browser }) => {
  const owner = await signUp(page)
  const publicPath = await publishRecipe(page, 'Shakshuka')
  const slug = publicPath.split('/').pop() ?? ''

  const visitorContext = await browser.newContext()
  const visitor = await visitorContext.newPage()
  await visitor.goto(`/r/${slug}`)
  await expect(visitor).toHaveURL(`/u/${owner}/${slug}`)
  await expect(visitor.getByRole('heading', { level: 1, name: 'Shakshuka' })).toBeVisible()
  await visitorContext.close()
})
