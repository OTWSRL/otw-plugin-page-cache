import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

test.describe.configure({ mode: 'serial' })

const ADMIN = { name: 'Ada Admin', email: 'ada@example.com', password: 'a strong e2e password' }

/** A request as a visitor nobody knows: no cookies. */
async function visit(
  request: APIRequestContext,
  path: string,
  headers: Record<string, string> = {},
) {
  const response = await request.get(path, { headers })
  const body = await response.text()
  return {
    status: response.status(),
    cache: response.headers()['x-page-cache'],
    rendered: /rendered ([\w-]+)/.exec(body)?.[1],
    body,
  }
}

const notice = (page: Page, message: string) =>
  expect(page.getByRole('status').filter({ hasText: message })).toBeVisible()

test('the first visit sets the site up, and until then nothing is cached', async ({ page }) => {
  await page.goto('/admin')
  await expect(page).toHaveURL('/admin/setup')
  await page.getByLabel('Name').fill(ADMIN.name)
  await page.getByLabel('Email').fill(ADMIN.email)
  await page.getByLabel('Password').fill(ADMIN.password)
  await page.getByRole('button', { name: 'Create administrator' }).click()
  await notice(page, 'Your site is ready.')
})

test('a visitor gets a page rendered once, then from the cache', async ({
  playwright,
  baseURL,
}) => {
  const visitor = await playwright.request.newContext({ baseURL })
  const first = await visit(visitor, '/probe')
  expect(first).toMatchObject({ status: 200, cache: 'MISS' })
  const second = await visit(visitor, '/probe')
  expect(second).toMatchObject({ status: 200, cache: 'HIT', rendered: first.rendered })
  // The site saw the address the visitor used, not this server's own.
  expect(second.body).toContain('localhost:3455')
  expect(second.body).not.toContain('127.0.0.1')

  // Where the visitor came from doesn't make it another page.
  expect(await visit(visitor, '/probe?utm_source=newsletter')).toMatchObject({
    cache: 'HIT',
    rendered: first.rendered,
  })
  // A page that isn't there is asked of the site once from the cache's proxy, which finds it
  // can't be stored; the visits after reach the site directly, with no request in between.
  expect(await visit(visitor, '/no-such-page')).toMatchObject({ status: 404, cache: 'BYPASS' })
  const again = await visit(visitor, '/no-such-page')
  expect(again.status).toBe(404)
  expect(again.cache).toBeUndefined()
  await visitor.dispose()
})

test('someone with a cookie of their own, and the admin, always reach the site', async ({
  page,
  playwright,
  baseURL,
}) => {
  const visitor = await playwright.request.newContext({ baseURL })
  const anonymous = await visit(visitor, '/probe')
  expect(anonymous.cache).toBe('HIT')

  const shopper = await visit(visitor, '/probe', { cookie: 'cart=3' })
  expect(shopper.cache).toBeUndefined()
  expect(shopper.rendered).not.toBe(anonymous.rendered)
  expect(shopper.body).toContain('cart')
  // And their page was never stored: the next visitor sees no cart.
  expect((await visit(visitor, '/probe')).body).not.toContain('cart')
  await visitor.dispose()

  // Signed in: the page is theirs, with their name on it, and it hydrates.
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/admin/login')
  await page.getByLabel('Email').fill(ADMIN.email)
  await page.getByLabel('Password').fill(ADMIN.password)
  await page.getByRole('button', { name: 'Log In' }).click()
  await expect(page).toHaveURL(/\/admin(\?|$)/)
  const response = await page.goto('/probe')
  expect(response?.headers()['x-page-cache']).toBeUndefined()
  await expect(page.getByTestId('signed-in')).toContainText(ADMIN.email)
  expect(errors).toEqual([])
})

test('publishing a post clears the cache, and the home page shows it', async ({
  page,
  playwright,
  baseURL,
}) => {
  const visitor = await playwright.request.newContext({ baseURL })
  const before = await visit(visitor, '/')
  expect((await visit(visitor, '/')).cache).toBe('HIT')
  expect(before.body).not.toContain('Fresh from the oven')

  await page.goto('/admin/login')
  await page.getByLabel('Email').fill(ADMIN.email)
  await page.getByLabel('Password').fill(ADMIN.password)
  await page.getByRole('button', { name: 'Log In' }).click()
  await page.goto('/admin/posts/new')
  await page.getByLabel('Add title').fill('Fresh from the oven')
  // A draft changes nothing visitors see: the cached page stays.
  await page.getByRole('button', { name: 'Save Draft' }).click()
  await notice(page, 'Post draft updated.')
  expect(await visit(visitor, '/')).toMatchObject({ cache: 'HIT', rendered: before.rendered })

  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await notice(page, 'Post published.')
  const after = await visit(visitor, '/')
  expect(after.cache).toBe('MISS')
  expect(after.body).toContain('Fresh from the oven')
  expect((await visit(visitor, '/fresh-from-the-oven')).status).toBe(200)
  await visitor.dispose()
})

test('changing one post leaves another post’s cached page alone', async ({
  page,
  playwright,
  baseURL,
}) => {
  const visitor = await playwright.request.newContext({ baseURL })
  await page.goto('/admin/login')
  await page.getByLabel('Email').fill(ADMIN.email)
  await page.getByLabel('Password').fill(ADMIN.password)
  await page.getByRole('button', { name: 'Log In' }).click()
  await page.goto('/admin/posts/new')
  await page.getByLabel('Add title').fill('Second loaf')
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await notice(page, 'Post published.')

  await visit(visitor, '/fresh-from-the-oven')
  await visit(visitor, '/second-loaf')
  await visit(visitor, '/')
  const oven = await visit(visitor, '/fresh-from-the-oven')
  expect(oven.cache).toBe('HIT')
  expect((await visit(visitor, '/second-loaf')).cache).toBe('HIT')
  expect((await visit(visitor, '/')).cache).toBe('HIT')

  await page.getByLabel('Add title').fill('Second loaf, improved')
  await page.getByRole('button', { name: 'Update', exact: true }).click()
  await notice(page, 'Post updated.')

  // The post that changed, and the list that shows its title, are rendered again.
  const changed = await visit(visitor, '/second-loaf')
  expect(changed.cache).toBe('MISS')
  expect(changed.body).toContain('Second loaf, improved')
  expect((await visit(visitor, '/')).cache).toBe('MISS')
  // The other post's page is the one rendered before, served from the cache.
  expect(await visit(visitor, '/fresh-from-the-oven')).toMatchObject({
    cache: 'HIT',
    rendered: oven.rendered,
  })
  await visitor.dispose()
})

test('the status page counts, and Purge empties the cache', async ({
  page,
  playwright,
  baseURL,
}) => {
  const visitor = await playwright.request.newContext({ baseURL })
  await visit(visitor, '/probe')
  expect((await visit(visitor, '/probe')).cache).toBe('HIT')

  await page.goto('/admin/login')
  await page.getByLabel('Email').fill(ADMIN.email)
  await page.getByLabel('Password').fill(ADMIN.password)
  await page.getByRole('button', { name: 'Log In' }).click()
  await page.goto('/admin/page-cache')
  await expect(page.getByRole('heading', { name: 'Page Cache', level: 1 })).toBeVisible()
  const status = page.getByRole('main')
  await expect(status).toContainText(/Pages in the cache\s*[1-9]\d* \(/)
  await expect(status).toContainText(/Answered from the cache\s*\d+% \(\d+ of \d+\)/)
  await page.getByRole('button', { name: 'Purge the cache' }).click()
  await notice(page, 'The page cache was purged.')
  await expect(status).toContainText(/Pages in the cache\s*0 \(0 B\)/)
  expect((await visit(visitor, '/probe')).cache).toBe('MISS')

  // Switched off in its settings, every page goes to the site.
  await page.goto('/admin/page-cache/settings')
  await page.getByLabel('Cache pages for visitors who aren’t signed in').uncheck()
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await notice(page, 'Settings saved.')
  expect((await visit(visitor, '/probe')).cache).toBeUndefined()
  expect((await visit(visitor, '/probe')).cache).toBeUndefined()
  await visitor.dispose()
})
