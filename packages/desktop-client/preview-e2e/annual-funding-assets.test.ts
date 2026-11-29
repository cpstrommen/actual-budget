import { expect, test } from '@playwright/test';

// Exercise next year's real monthly screen without the legacy 2017 test clock.
test.use({ userAgent: 'Actual CFM financial workflow regression' });

for (const budgetType of ['envelope', 'tracking'] as const) {
  test(
    'annual schedules fund linked months and update sidebar totals (' +
      budgetType +
      ')',
    async ({ page }, testInfo) => {
      const pageErrors: string[] = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.goto('/__cfm-preview');
      await expect(page.getByRole('status')).toContainText('Sample ready', {
        timeout: 60000,
      });
      const app = page.frameLocator('#app');
      const frame = page.frames()[1];
      const sidebar = app.getByTestId('sidebar-primary-buttons');
      if (budgetType === 'tracking') {
        await sidebar
          .getByRole('link', { name: 'Settings', exact: true })
          .click();
        await app
          .getByRole('button', {
            name: 'Switch to tracking budgeting',
            exact: true,
          })
          .click();
        await expect(
          app.getByRole('button', {
            name: 'Switch to envelope budgeting',
            exact: true,
          }),
        ).toBeVisible();
      }

      const year = String(new Date().getFullYear() + 1);
      await sidebar
        .getByRole('link', { name: 'Planning', exact: true })
        .click();
      await app.getByLabel('Year', { exact: true }).selectOption(year);
      await app
        .getByRole('button', { name: 'Add annual plan item', exact: true })
        .click();
      const dialog = app.getByRole('dialog');
      await dialog
        .getByLabel('Category', { exact: true })
        .selectOption('__new__');
      await dialog
        .getByLabel('New category name', { exact: true })
        .fill('Annual funding fixture');
      await dialog.getByLabel('Annual amount', { exact: true }).fill('7890');
      await dialog
        .getByLabel('Distribution', { exact: true })
        .selectOption('monthly');
      const months = [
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
      ];
      for (const [index, month] of months.entries()) {
        await dialog
          .getByLabel(month + ' amount', { exact: true })
          .fill(String((index + 1) * 100));
      }
      await dialog.getByRole('button', { name: 'Add one-off expense' }).click();
      await dialog
        .getByLabel('One-off date 1', { exact: true })
        .fill(year + '-07-15');
      await dialog.getByLabel('One-off amount 1', { exact: true }).fill('90');
      await dialog
        .getByRole('button', { name: 'Save annual plan', exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
      await expect(app.getByTestId('annual-plan-total')).toContainText(
        '7,890.00',
      );
      await expect(
        app.getByTestId('annual-plan-monthly-average'),
      ).toContainText('657.50');
      await page.screenshot({ path: testInfo.outputPath('annual-totals.png') });

      async function openMonth(month: string, amount: string) {
        const row = app
          .getByRole('row')
          .filter({ hasText: 'Annual funding fixture' })
          .first();
        await row.getByText('Monthly funding preview', { exact: true }).click();
        await row
          .getByRole('link', { name: year + '-' + month, exact: true })
          .click();
        await expect(app.getByTestId('selected-budget-month')).toHaveAttribute(
          'data-month',
          year + '-' + month,
        );
        await expect(
          app
            .getByTestId('budget-table')
            .getByTestId('row')
            .filter({ hasText: 'Annual funding fixture' })
            .getByTestId('budget')
            .first(),
        ).toContainText(amount);
      }
      await openMonth('01', '100.00');
      await app.getByTitle('Next month', { exact: true }).click();
      await expect(app.getByTestId('selected-budget-month')).toHaveAttribute(
        'data-month',
        year + '-02',
      );
      await expect(
        app
          .getByTestId('budget-table')
          .getByTestId('row')
          .filter({ hasText: 'Annual funding fixture' })
          .getByTestId('budget')
          .first(),
      ).toContainText('200.00');
      await sidebar
        .getByRole('link', { name: 'Annual budget', exact: true })
        .click();
      await app.getByLabel('Year', { exact: true }).selectOption(year);
      await frame.evaluate(() =>
        window.$send('cfm-export-upstream', {}).then(() => undefined),
      );
      const row = app
        .getByRole('row')
        .filter({ hasText: 'Annual funding fixture' })
        .first();
      await row.getByRole('button', { name: 'Edit', exact: true }).click();
      await dialog.getByLabel('Annual amount', { exact: true }).fill('7900');
      await dialog.getByLabel('July amount', { exact: true }).fill('710');
      await dialog
        .getByRole('button', { name: 'Save changes', exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
      await openMonth('07', '800.00');
      await page.reload();
      await expect(page.getByRole('status')).toContainText('Sample ready', {
        timeout: 60000,
      });
      await sidebar
        .getByRole('link', { name: 'Planning', exact: true })
        .click();
      await sidebar
        .getByRole('link', { name: 'Monthly budget', exact: true })
        .click();
      await expect(app.getByTestId('selected-budget-month')).toHaveAttribute(
        'data-month',
        year + '-07',
      );
      await expect(
        app
          .getByTestId('budget-table')
          .getByTestId('row')
          .filter({ hasText: 'Annual funding fixture' })
          .getByTestId('budget')
          .first(),
      ).toContainText('800.00');

      const parse = (text: string | null) => Number(text?.replaceAll(',', ''));
      const allBefore = parse(
        await app.getByTestId('sidebar-all-accounts-balance').textContent(),
      );
      const offBefore = parse(
        await app.getByTestId('sidebar-off-budget-balance').textContent(),
      );
      await sidebar
        .getByRole('link', { name: 'Balances', exact: true })
        .click();
      await sidebar.getByRole('link', { name: 'Assets', exact: true }).click();
      await app.getByRole('button', { name: 'Add asset', exact: true }).click();
      const acquisition = new Date();
      acquisition.setDate(1);
      acquisition.setMonth(acquisition.getMonth() - 1);
      const date = [
        acquisition.getFullYear(),
        String(acquisition.getMonth() + 1).padStart(2, '0'),
        '01',
      ].join('-');
      await dialog
        .getByLabel('Asset name', { exact: true })
        .fill('Depreciating fixture');
      await dialog.getByLabel('Acquisition date', { exact: true }).fill(date);
      await dialog
        .getByLabel('Acquisition value', { exact: true })
        .fill('1200');
      await dialog
        .getByLabel('Valuation method', { exact: true })
        .selectOption('straight-line');
      await dialog
        .getByLabel('Useful life in months', { exact: true })
        .fill('12');
      await dialog
        .getByRole('button', { name: 'Save asset', exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
      await expect(
        app.getByRole('link').filter({ hasText: 'Depreciating fixture' }),
      ).toContainText('1,100.00');
      await expect
        .poll(async () =>
          parse(
            await app.getByTestId('sidebar-all-accounts-balance').textContent(),
          ),
        )
        .toBe(allBefore + 1100);
      await expect
        .poll(async () =>
          parse(
            await app.getByTestId('sidebar-off-budget-balance').textContent(),
          ),
        )
        .toBe(offBefore + 1100);
      await expect(
        app.getByRole('alert').filter({ hasNotText: 'Welcome to Actual CFM!' }),
      ).toHaveCount(0);
      expect(pageErrors).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath('current-asset-balance.png'),
      });
    },
  );
}
