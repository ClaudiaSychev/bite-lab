import { expect, test, type Browser, type Page } from '@playwright/test'

function uniqueUsername() {
  return `e2e_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

async function signUp(page: Page, username = uniqueUsername()) {
  await page.goto('/signup')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password').fill('e2e-password')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'My recipes' })).toBeVisible()
  return username
}

// Owner creates a recipe, saves v1, publishes it, then keeps editing the draft.
async function publishRecipe(page: Page) {
  await page.getByRole('button', { name: 'New recipe' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Shakshuka')
  await page.getByRole('button', { name: '+ Add step' }).click()
  await page.getByLabel('Step 1', { exact: true }).fill('Simmer the sauce.')
  const history = page.getByRole('complementary')
  await history.getByRole('button', { name: 'Save version' }).click()
  await expect(history).toContainText('Saved v1')
  await history.getByRole('button', { name: 'View v1' }).click()
  await page.getByRole('button', { name: 'Publish this version' }).click()
  const publicLink = page.getByRole('link', { name: /^\/u\/e2e_[a-z0-9_]+\/shakshuka-[a-z0-9]{6}$/ })
  const publicPath = (await publicLink.textContent()) ?? ''
  const editorUrl = page.url().split('?')[0] ?? ''
  await page.getByRole('button', { name: 'Back to draft' }).click()
  await page.getByLabel('Title', { exact: true }).fill('Shakshuka (draft in progress)')
  await expect(page.getByRole('status')).toHaveText('All changes saved')
  return { publicPath, editorUrl }
}

async function expectReadOnlyPublicPage(page: Page, author: string) {
  await expect(page.getByRole('heading', { level: 1, name: 'Shakshuka' })).toBeVisible()
  await expect(page.getByText(`By @${author}`)).toBeVisible()
  await expect(page.getByText('Simmer the sauce.')).toBeVisible()
  await expect(page.getByText('draft in progress')).toHaveCount(0)
  // Let any ownership lookup settle before asserting the controls are absent.
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('region', { name: 'Owner controls' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Unpublish' })).toHaveCount(0)
  await expect(page.getByRole('textbox')).toHaveCount(0)
}

async function newVisitor(browser: Browser) {
  const context = await browser.newContext()
  return { context, page: await context.newPage() }
}

test('a second user sees a published recipe with no edit controls, and cannot open its editor', async ({
  page,
  browser,
}) => {
  const owner = await signUp(page)
  const { publicPath, editorUrl } = await publishRecipe(page)

  const second = await newVisitor(browser)
  await signUp(second.page)
  const ownershipLookups: string[] = []
  second.page.on('request', (req) => {
    if (req.url().includes('/api/recipes/by-slug/')) ownershipLookups.push(req.url())
  })

  await second.page.goto(publicPath)
  await expectReadOnlyPublicPage(second.page, owner)
  expect(ownershipLookups).toEqual([])

  // Going straight to the owner's editor URL gets nothing.
  await second.page.goto(editorUrl)
  await expect(second.page.getByRole('alert')).toHaveText('Recipe not found')
  await expect(second.page.getByLabel('Title', { exact: true })).toHaveCount(0)
  await expect(second.page.getByRole('button', { name: 'Save version' })).toHaveCount(0)
  await second.context.close()

  // Logged out: same read-only page.
  const anonymous = await newVisitor(browser)
  await anonymous.page.goto(publicPath)
  await expectReadOnlyPublicPage(anonymous.page, owner)
  await anonymous.context.close()
})

test('the owner sees Edit and Unpublish on their public page', async ({ page, browser }) => {
  await signUp(page)
  const { publicPath, editorUrl } = await publishRecipe(page)

  await page.goto(publicPath)
  const controls = page.getByRole('region', { name: 'Owner controls' })
  await expect(controls).toBeVisible()
  await expect(controls.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', new URL(editorUrl).pathname)

  await controls.getByRole('button', { name: 'Unpublish' }).click()
  await expect(page.getByRole('heading', { name: 'Unpublished' })).toBeVisible()

  const anonymous = await newVisitor(browser)
  await anonymous.page.goto(publicPath)
  await expect(anonymous.page.getByRole('heading', { name: 'Recipe not found' })).toBeVisible()
  await anonymous.context.close()

  await page.getByRole('link', { name: 'Back to the recipe' }).click()
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Shakshuka (draft in progress)')
})
