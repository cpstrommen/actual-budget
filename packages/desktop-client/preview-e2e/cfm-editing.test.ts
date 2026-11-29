import { expect, test } from '@playwright/test';

test('bulk classifications and modal annual/asset editors remain writable after repeated exports', async ({
  page,
}, testInfo) => {
  await page.goto('/__cfm-preview');
  await expect(page.getByRole('status')).toContainText('Sample ready', {
    timeout: 60000,
  });
  const app = page.frameLocator('#app');
  const sidebar = app.getByTestId('sidebar-primary-buttons');
  const frame = page.frames()[1];
  const exportSnapshot = () =>
    frame.evaluate(() =>
      window.$send('cfm-export-upstream', {}).then(() => undefined),
    );
  await sidebar.getByRole('link', { name: 'Balances', exact: true }).click();
  const saveAll = app.getByRole('button', {
    name: 'Save all classifications',
    exact: true,
  });
  await expect(saveAll).toHaveCount(2);
  await app.getByLabel('Checking: Restricted funds', { exact: true }).check();
  await app.getByLabel('Savings: Restricted funds', { exact: true }).check();
  await exportSnapshot();
  await expect(
    app.getByLabel('Checking: Restricted funds', { exact: true }),
  ).toBeChecked();
  await expect(
    app.getByLabel('Savings: Restricted funds', { exact: true }),
  ).toBeChecked();
  await saveAll.last().click();
  await expect(
    app.getByText('Unsaved account changes: 2', { exact: true }),
  ).toHaveCount(0);
  await expect(app.getByRole('alert')).toHaveCount(0);
  expect(
    await frame.evaluate(async () => {
      const state = await window.$send('cfm-get-state');
      return ['Checking', 'Savings'].every(name =>
        state.records.some(
          record =>
            record.kind === 'classification' &&
            record.data.accountId ===
              state.accounts.find(account => account.name === name)?.id &&
            record.data.restricted,
        ),
      );
    }),
  ).toBe(true);
  await exportSnapshot();
  await app.getByLabel('Checking: Restricted funds', { exact: true }).uncheck();
  await app.getByLabel('Savings: Restricted funds', { exact: true }).uncheck();
  await saveAll.first().click();
  await expect(
    app.getByText('Unsaved account changes: 2', { exact: true }),
  ).toHaveCount(0);
  await expect(app.getByRole('alert')).toHaveCount(0);
  await sidebar.getByRole('link', { name: 'Assets', exact: true }).click();
  await app.getByRole('button', { name: 'Add asset', exact: true }).click();
  const asset = app.getByRole('dialog', { name: 'Add asset', exact: true });
  await asset
    .getByLabel('Asset name', { exact: true })
    .fill('Office equipment');
  await asset.getByLabel('Tracking account name').fill('Equipment tracking');
  await asset.getByLabel('Acquisition value', { exact: true }).fill('2000');
  await asset
    .getByLabel('Valuation method', { exact: true })
    .selectOption('straight-line');
  await asset.getByLabel('Residual value', { exact: true }).fill('200');
  await asset.getByLabel('Useful life in months', { exact: true }).fill('36');
  await asset
    .getByLabel('Valuation posting frequency', { exact: true })
    .selectOption('annually');
  await asset.getByRole('button', { name: 'Save asset', exact: true }).click();
  await expect(asset).toHaveCount(0);
  expect(
    await frame.evaluate(async () => {
      const state = await window.$send('cfm-get-state');
      const asset = state.records.find(
        record =>
          record.kind === 'asset' && record.data.name === 'Office equipment',
      );
      return {
        policy: asset?.data.policy,
        offbudget: Boolean(
          state.accounts.find(account => account.id === asset?.data.accountId)
            ?.offbudget,
        ),
      };
    }),
  ).toMatchObject({
    offbudget: true,
    policy: {
      method: 'straight-line',
      usefulLifeMonths: 36,
      residualValue: 20000,
      postingFrequency: 'annually',
    },
  });
  await exportSnapshot();
  await sidebar.getByRole('link', { name: 'Planning', exact: true }).click();
  await app.getByLabel('Year', { exact: true }).selectOption('2017');
  await app
    .getByRole('button', { name: 'Add annual plan item', exact: true })
    .click();
  const create = app.getByRole('dialog', {
    name: 'Add annual plan item',
    exact: true,
  });
  await create.getByLabel('Category', { exact: true }).selectOption('__new__');
  await create
    .getByLabel('New category name', { exact: true })
    .fill('Office maintenance');
  await create.getByLabel('Annual amount', { exact: true }).fill('1300');
  await create
    .getByLabel('Distribution', { exact: true })
    .selectOption('monthly');
  for (const month of [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ]) {
    await create.getByLabel(month + ' amount', { exact: true }).fill('100');
  }
  await create
    .getByRole('button', { name: 'Add one-off expense', exact: true })
    .click();
  await create.getByLabel('One-off date 1', { exact: true }).fill('2017-01-15');
  await expect(
    create.getByLabel('One-off date 1', { exact: true }),
  ).toHaveAttribute('type', 'date');
  await create.getByLabel('One-off amount 1', { exact: true }).fill('100');
  await create
    .getByLabel('One-off note 1', { exact: true })
    .fill('Annual equipment service');
  await create
    .getByRole('button', { name: 'Save annual plan', exact: true })
    .click();
  await expect(create).toHaveCount(0);
  const row = app.getByRole('row').filter({ hasText: 'Office maintenance' });
  await expect(row).toContainText('1,300.00');
  await exportSnapshot();
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = app.getByRole('dialog', {
    name: 'Edit annual plan item',
    exact: true,
  });
  await expect(edit.getByLabel('One-off note 1', { exact: true })).toHaveValue(
    'Annual equipment service',
  );
  await edit.getByLabel('January amount', { exact: true }).fill('200');
  await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(edit.getByRole('alert')).toContainText(
    'must sum to the annual amount',
  );
  await expect(edit.getByLabel('January amount', { exact: true })).toHaveValue(
    '200',
  );
  await edit.getByLabel('Annual amount', { exact: true }).fill('1400');
  await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(edit).toHaveCount(0);
  await expect(row).toContainText('1,400.00');
  expect(
    await frame.evaluate(async () => {
      const budget = await window.$send('api/budget-month', {
        month: '2017-01',
      });
      return budget.categoryGroups
        .flatMap(group => group.categories)
        .find(category => category.name === 'Office maintenance')?.budgeted;
    }),
  ).toBe(30000);
  await exportSnapshot();
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  await edit
    .getByLabel('Plan notes', { exact: true })
    .fill('Saved after another export');
  await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(edit).toHaveCount(0);
  await app.getByRole('button', { name: 'Next year', exact: true }).click();
  await expect(app.getByLabel('Year', { exact: true })).toHaveValue('2018');
  await app.getByRole('button', { name: 'Previous year', exact: true }).click();
  await expect(app.getByLabel('Year', { exact: true })).toHaveValue('2017');
  await page.screenshot({
    path: testInfo.outputPath('annual-item-editing.png'),
  });
  await expect(app.getByRole('alert')).toHaveCount(0);
});
