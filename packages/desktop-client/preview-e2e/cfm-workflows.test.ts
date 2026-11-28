import { expect, test } from '@playwright/test';

test('account rows, asset creation, AR setup, annual revisions and a report widget work together', async ({
  page,
}, testInfo) => {
  await page.goto('/__cfm-preview');
  await expect(page.getByRole('status')).toContainText('Sample ready', {
    timeout: 60000,
  });
  const app = page.frameLocator('#app');
  const sidebar = app.getByTestId('sidebar-primary-buttons');
  const frame = page.frames()[1];
  await sidebar.getByRole('link', { name: 'Balances', exact: true }).click();
  await app.getByLabel('Checking: Restricted funds', { exact: true }).check();
  await app
    .getByRole('button', { name: 'Save all classifications', exact: true })
    .first()
    .click();
  await expect(app.getByRole('alert')).toHaveCount(0);
  await app.getByLabel('Checking: Payment day', { exact: true }).fill('32');
  await app
    .getByRole('button', { name: 'Save all classifications', exact: true })
    .first()
    .click();
  await expect(app.getByRole('alert')).toContainText(
    'Payment and statement days must be between 1 and 31',
  );
  await app.getByLabel('Checking: Payment day', { exact: true }).fill('');
  await app
    .getByRole('button', { name: 'Save all classifications', exact: true })
    .first()
    .click();
  await expect(app.getByRole('alert')).toHaveCount(0);
  expect(
    await frame.evaluate(async () => {
      const state = await window.$send('cfm-get-state');
      const checking = state.accounts.find(
        account => account.name === 'Checking',
      )!;
      return state.records.some(
        record =>
          record.kind === 'classification' &&
          record.data.accountId === checking.id &&
          record.data.restricted === true,
      );
    }),
  ).toBe(true);
  const headings = await app
    .locator('[data-cfm-workspace] h2')
    .allTextContents();
  expect(headings.at(-1)).toBe('Account classification');
  await sidebar.getByRole('link', { name: 'Assets', exact: true }).click();
  await app.getByRole('button', { name: 'Add asset', exact: true }).click();
  const assetDialog = app.getByRole('dialog', {
    name: 'Add asset',
    exact: true,
  });
  await assetDialog
    .getByLabel('Asset name', { exact: true })
    .fill('Browser home');
  await assetDialog
    .getByLabel('Acquisition value', { exact: true })
    .fill('250000');
  await assetDialog
    .getByRole('button', { name: 'Save asset', exact: true })
    .click();
  await expect(assetDialog).toHaveCount(0);
  await expect(
    app.getByRole('row').filter({ hasText: 'Browser home' }).first(),
  ).toContainText('250,000.00');
  await sidebar
    .getByRole('link', { name: 'Accounts receivable', exact: true })
    .click();
  await app
    .getByLabel('Counterparty', { exact: true })
    .fill('Browser borrower');
  await app.getByLabel('Original amount', { exact: true }).fill('20');
  await app
    .getByRole('button', { name: 'Create obligation', exact: true })
    .click();
  const arDialog = app.getByRole('dialog', {
    name: 'Set up accounts receivable',
    exact: true,
  });
  await arDialog
    .getByLabel('Control account name', { exact: true })
    .fill('Browser AR');
  await arDialog
    .getByRole('button', { name: 'Use this control account', exact: true })
    .click();
  await expect(arDialog).toHaveCount(0);
  await expect(
    app.getByLabel('Control account', { exact: true }),
  ).not.toHaveValue('');
  await app
    .getByRole('button', { name: 'Create obligation', exact: true })
    .click();
  await expect(
    app.getByRole('row').filter({ hasText: 'Browser borrower' }).first(),
  ).toBeVisible();
  await sidebar.getByRole('link', { name: 'Planning', exact: true }).click();
  // The native report test clock is January 2017.
  await app.getByLabel('Year', { exact: true }).selectOption('2017');
  await app
    .getByRole('button', { name: 'Add annual plan item', exact: true })
    .click();
  await app.getByLabel('Category', { exact: true }).selectOption('__new__');
  await app
    .getByLabel('New category name', { exact: true })
    .fill('Browser year only');
  await app.getByLabel('Annual amount', { exact: true }).fill('1200');
  await app
    .getByRole('button', { name: 'Save annual plan', exact: true })
    .click();
  const planRow = app.getByRole('row').filter({ hasText: 'Browser year only' });
  await expect(planRow).toContainText('1,200.00');
  await planRow.getByRole('button', { name: 'Edit', exact: true }).click();
  await app.getByLabel('Annual amount', { exact: true }).fill('2400');
  await app.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(planRow).toContainText('2,400.00');
  expect(
    await frame.evaluate(async () => {
      const budget = await window
        .$send('api/budget-month', { month: '2017-01' })
        .catch(error => {
          throw new Error(JSON.stringify(error));
        });
      return budget.categoryGroups
        .flatMap(group => group.categories)
        .find(category => category.name === 'Browser year only')?.budgeted;
    }),
  ).toBe(20000);
  await planRow
    .getByRole('button', { name: 'View revision history', exact: true })
    .click();
  const history = app.getByRole('dialog', {
    name: 'Annual plan revision history',
    exact: true,
  });
  await expect(history).toContainText('1,200.00');
  await expect(history).toContainText('2,400.00');
  await history.getByRole('button', { name: 'Close', exact: true }).click();
  await app
    .getByLabel('Chart category', { exact: true })
    .selectOption({ label: 'Browser year only' });
  await expect(
    app.getByRole('img', {
      name: 'Cumulative expected versus actual annual spending',
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('annual-planning.png') });
  await app.getByLabel('Year', { exact: true }).selectOption('2018');
  await app
    .getByRole('button', { name: 'Add annual plan item', exact: true })
    .click();
  await expect(
    app
      .getByLabel('Category', { exact: true })
      .getByRole('option', { name: 'Browser year only', exact: true }),
  ).toHaveCount(0);
  await app
    .getByRole('dialog', { name: 'Add annual plan item', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await app.getByLabel('Year', { exact: true }).selectOption('2017');
  await sidebar.getByRole('link', { name: 'Reports', exact: true }).click();
  const widgets = app
    .getByTestId('reports-overview')
    .locator('.react-grid-item');
  await expect(widgets.first()).toBeVisible({ timeout: 20000 });
  const beforeCount = await widgets.count();
  await app
    .getByRole('button', { name: 'Add new widget', exact: true })
    .click();
  await app
    .getByRole('menu')
    .getByRole('button', { name: 'Annual plan vs actual', exact: true })
    .click();
  await expect(widgets).toHaveCount(beforeCount + 1);
  await widgets.last().scrollIntoViewIfNeeded();
  const chartYear = app.getByLabel('Chart year', { exact: true });
  await chartYear.fill('2017');
  await expect(app.getByLabel('Chart category', { exact: true })).toBeVisible();
  await app
    .getByLabel('Chart category', { exact: true })
    .selectOption({ label: 'Browser year only' });
  await expect(
    app.getByRole('img', {
      name: 'Cumulative expected versus actual annual spending',
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath('annual-report-widget.png'),
  });
  for (const theme of ['light', 'dark', 'midnight']) {
    await page.getByLabel('Theme', { exact: true }).selectOption(theme);
    const colors = await frame.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return [
        '--color-upcomingText',
        '--color-formInputTextHighlight',
        '--color-pageText',
      ].map(name => style.getPropertyValue(name).trim());
    });
    expect(colors[0]).not.toBe(colors[2]);
    expect(colors[1]).not.toBe(colors[2]);
  }
});
