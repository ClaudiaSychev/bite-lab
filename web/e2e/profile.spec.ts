import { expect, test, type Browser, type Page } from '@playwright/test'

function uniqueUsername() {
  return `e2e_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

async function signUp(page: Page) {
  const username = uniqueUsername()
  await page.goto('/signup')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password').fill('e2e-password')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'My recipes' })).toBeVisible()
  return username
}

// From My recipes: create a recipe with one step, save v1, and optionally publish it.
async function createRecipe(page: Page, title: string, { publish }: { publish: boolean }) {
  await page.goto('/recipes')
  await page.getByRole('button', { name: 'New recipe' }).click()
  await page.getByLabel('Title', { exact: true }).fill(title)
  await page.getByRole('button', { name: '+ Add step' }).click()
  await page.getByLabel('Step 1', { exact: true }).fill(`Make the ${title}.`)
  const history = page.getByRole('complementary')
  await history.getByRole('button', { name: 'Save version' }).click()
  await expect(history).toContainText('Saved v1')
  if (publish) {
    await history.getByRole('button', { name: 'View v1' }).click()
    await page.getByRole('button', { name: 'Publish this version' }).click()
    await expect(page.getByRole('button', { name: 'Unpublish' })).toBeVisible()
  }
}

async function loggedOutPage(browser: Browser) {
  const context = await browser.newContext()
  return { context, page: await context.newPage() }
}

async function expectNoEditControls(page: Page) {
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('region', { name: 'Owner controls' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /^Edit/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Unpublish/ })).toHaveCount(0)
  await expect(page.getByRole('textbox')).toHaveCount(0)
}

test('a logged-out visitor browses a profile and opens a recipe with no edit controls', async ({ page, browser }) => {
  const owner = await signUp(page)
  await createRecipe(page, 'Focaccia', { publish: true })
  await createRecipe(page, 'Shakshuka', { publish: true })
  await createRecipe(page, 'Secret stew', { publish: false })

  const visitor = await loggedOutPage(browser)
  await visitor.page.goto(`/u/${owner}`)
  await expect(visitor.page.getByRole('heading', { level: 1, name: `@${owner}` })).toBeVisible()
  await expect(visitor.page.getByText('2 published recipes')).toBeVisible()
  const items = visitor.page.getByRole('region', { name: 'Published recipes' }).getByRole('listitem')
  // Newest first; the unpublished draft never appears.
  await expect(items).toHaveCount(2)
  await expect(items.nth(0).getByRole('link')).toHaveText('Shakshuka')
  await expect(items.nth(1).getByRole('link')).toHaveText('Focaccia')
  await expect(items.nth(0)).toContainText(/Published \w+ \d+, \d{4}/)
  await expect(visitor.page.getByText('Secret stew')).toHaveCount(0)
  await expectNoEditControls(visitor.page)

  // Open a recipe from the profile.
  await items.nth(1).getByRole('link', { name: 'Focaccia' }).click()
  await expect(visitor.page).toHaveURL(new RegExp(`/u/${owner}/focaccia-[a-z0-9]{6}$`))
  await expect(visitor.page.getByRole('heading', { level: 1, name: 'Focaccia' })).toBeVisible()
  await expect(visitor.page.getByText('Make the Focaccia.')).toBeVisible()
  await expectNoEditControls(visitor.page)

  // The author's name links back to the profile.
  await visitor.page.getByRole('link', { name: `@${owner}`, exact: true }).click()
  await expect(visitor.page).toHaveURL(`/u/${owner}`)
  await expect(items).toHaveCount(2)
  await visitor.context.close()
})

test('unknown usernames show a not-found page, and users with nothing published show an empty state', async ({
  page,
  browser,
}) => {
  const newcomer = await signUp(page)
  const visitor = await loggedOutPage(browser)

  await visitor.page.goto('/u/no_such_cook_here')
  await expect(visitor.page.getByRole('heading', { name: 'User not found' })).toBeVisible()

  await visitor.page.goto(`/u/${newcomer}`)
  await expect(visitor.page.getByRole('heading', { level: 1, name: `@${newcomer}` })).toBeVisible()
  await expect(visitor.page.getByText(`@${newcomer} hasn't published any recipes yet.`)).toBeVisible()
  await visitor.context.close()
})

test('only the owner gets Edit and Unpublish on their profile', async ({ page, browser }) => {
  const owner = await signUp(page)
  await createRecipe(page, 'Dal', { publish: true })

  // Another logged-in user sees the list but no controls.
  const otherContext = await browser.newContext()
  const other = await otherContext.newPage()
  await signUp(other)
  await other.goto(`/u/${owner}`)
  await expect(other.getByRole('link', { name: 'Dal' })).toBeVisible()
  await expectNoEditControls(other)
  await otherContext.close()

  await page.goto(`/u/${owner}`)
  await expect(page.getByRole('link', { name: 'Edit Dal' })).toBeVisible()
  await page.getByRole('button', { name: 'Unpublish Dal' }).click()
  await expect(page.getByText("You haven't published any recipes yet.")).toBeVisible()

  const visitor = await loggedOutPage(browser)
  await visitor.page.goto(`/u/${owner}`)
  await expect(visitor.page.getByText(`@${owner} hasn't published any recipes yet.`)).toBeVisible()
  await visitor.context.close()
})

// A real 1x1 PNG, so the browser can actually display it.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
)

test('profile settings: set name, bio and picture from the header button, and see them on the public profile', async ({
  page,
  browser,
}) => {
  const owner = await signUp(page)
  // Unique per run: e2e.db keeps users from earlier runs, and search must find just this one.
  const name = `Chef ${owner.slice(-6)}`
  await createRecipe(page, 'Dal', { publish: true })

  // The header button sits next to the search box on the home page.
  await page.goto('/')
  const header = page.getByRole('banner')
  await expect(header.getByRole('searchbox', { name: 'Search cooks' })).toBeVisible()
  await header.getByRole('link', { name: 'Profile settings' }).click()
  await expect(page).toHaveURL('/settings/profile')
  await expect(page.getByRole('heading', { level: 1, name: 'Profile settings' })).toBeVisible()

  await page.getByLabel('Public profile name').fill(`  ${name}  `)
  await page.getByLabel('Bio').fill('Bakes bread on Sundays.\nLoves a good dal.')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('status')).toHaveText('Profile saved')
  await expect(page.getByLabel('Public profile name')).toHaveValue(name)

  await page.getByLabel('Upload picture').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG_1X1 })
  await expect(page.getByText('Change picture')).toBeVisible()
  // The header button now shows the picture.
  await expect(header.getByRole('link', { name: 'Profile settings' }).locator('img')).toHaveAttribute(
    'src',
    new RegExp(`/api/public/users/${owner}/avatar\\?v=\\d+$`),
  )

  // A file that isn't an allowed image is refused before upload.
  await page.getByLabel('Change picture').setInputFiles({ name: 'x.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') })
  await expect(page.getByRole('alert')).toHaveText('Choose a PNG, JPEG or WebP image')

  // Logged-out visitors see it all on the public profile, and no settings button.
  const visitor = await loggedOutPage(browser)
  await visitor.page.goto(`/u/${owner}`)
  await expect(visitor.page.getByRole('heading', { level: 1, name })).toBeVisible()
  await expect(visitor.page.getByText(`@${owner}`, { exact: true })).toBeVisible()
  await expect(visitor.page.getByText('Bakes bread on Sundays.')).toBeVisible()
  await expect(visitor.page.getByText('Loves a good dal.')).toBeVisible()
  const picture = visitor.page.getByRole('main').locator('img')
  await expect(picture).toHaveAttribute('src', new RegExp(`/api/public/users/${owner}/avatar\\?v=\\d+$`))
  await expect.poll(() => picture.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)).toBe(1)
  await expect(visitor.page.getByRole('link', { name: 'Profile settings' })).toHaveCount(0)
  await expect(visitor.page.getByRole('button', { name: /display name/i })).toHaveCount(0)
  await visitor.page.getByRole('link', { name: 'Dal' }).click()
  await expect(visitor.page.getByText(`By ${name}`)).toBeVisible()

  // Removing the picture and clearing the name fall back to the initial and @username.
  await page.getByRole('button', { name: 'Remove picture' }).click()
  await expect(page.getByText('Upload picture')).toBeVisible()
  await page.getByLabel('Public profile name').fill('')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('status')).toHaveText('Profile saved')
  await visitor.page.goto(`/u/${owner}`)
  await expect(visitor.page.getByRole('heading', { level: 1, name: `@${owner}` })).toBeVisible()
  await expect(visitor.page.getByRole('main').locator('img')).toHaveCount(0)
  await visitor.context.close()
})

test('profile settings require login', async ({ browser }) => {
  const visitor = await loggedOutPage(browser)
  await visitor.page.goto('/settings/profile')
  await expect(visitor.page).toHaveURL(/\/login$/)
  await visitor.context.close()
})
