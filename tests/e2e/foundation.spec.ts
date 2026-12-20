import { test, expect } from '@playwright/test';
test('web shell renders without hydration errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'A foundation for better workflows.' }),
  ).toBeVisible();
  await expect(page.getByText('Phase 1 · Platform foundation')).toBeVisible();
  expect(errors).toEqual([]);
});
