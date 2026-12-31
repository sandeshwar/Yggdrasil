// The toolbar keeps less used views in a menu until one is in use.
export async function openTab(page, name) {
  const tab = page.locator('.tabs').getByText(name, { exact: true });
  await tab.waitFor({ state: 'attached' });
  if (!(await tab.isVisible())) await page.locator('.more-views summary').click();
  await tab.click();
}
