import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

test('same-date policy corrections save and the balance sheet uses the corrected model', async ({
  page,
}) => {
  await page.goto('/__cfm-preview');
  await expect(page.getByRole('status')).toContainText('Sample ready', {
    timeout: 60000,
  });
  const app = page.frameLocator('#app');
  const sidebar = app.getByTestId('sidebar-primary-buttons');
  await sidebar.getByRole('link', { name: 'Balances', exact: true }).click();
  await sidebar.getByRole('link', { name: 'Assets', exact: true }).click();
  await app.getByRole('button', { name: 'Add asset', exact: true }).click();
  const dialog = app.getByRole('dialog');
  await dialog
    .getByLabel('Asset name', { exact: true })
    .fill('Policy correction fixture');
  await dialog
    .getByLabel('Acquisition date', { exact: true })
    .fill('2026-01-01');
  await dialog.getByLabel('Acquisition value', { exact: true }).fill('1200');
  await dialog
    .getByLabel('Valuation method', { exact: true })
    .selectOption('straight-line');
  await dialog.getByLabel('Useful life in months', { exact: true }).fill('12');
  await dialog.getByRole('button', { name: 'Save asset', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await app
    .getByRole('row')
    .filter({ hasText: 'Policy correction fixture' })
    .getByRole('button', { name: 'Edit policy', exact: true })
    .click();
  await dialog.getByLabel('Useful life in months', { exact: true }).fill('24');
  await dialog
    .getByRole('button', { name: 'Save policy revision', exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await sidebar.getByRole('link', { name: 'Summary', exact: true }).click();
  await expect(
    app.getByRole('row').filter({ hasText: 'Policy correction fixture' }),
  ).toContainText('750.00');
});

test('annual reports archive aggregate and category charts and download a PDF', async ({
  page,
}, testInfo) => {
  await page.goto('/__cfm-preview');
  await expect(page.getByRole('status')).toContainText('Sample ready', {
    timeout: 60000,
  });
  const app = page.frameLocator('#app');
  const frame = page.frames()[1];
  const result = await frame.evaluate(async () => {
    await window.$send('cfm-save-record', {
      record: {
        id: 'pdf-template',
        kind: 'report-template',
        updatedAt: new Date().toISOString(),
        data: {
          name: 'PDF regression',
          revision: 1,
          period: 'annual',
          sections: [
            {
              id: 'annual',
              type: 'annual-plan',
              title: 'Annual category performance',
            },
            {
              id: 'position',
              type: 'balance-sheet',
              title: 'Financial position',
            },
          ],
        },
      },
    });
    const run = await window.$send('cfm-run-report', {
      templateId: 'pdf-template',
      asOf: '2026-10-31',
      requestId: 'pdf-run',
    });
    return run.data.sections[0].charts;
  });
  expect(result[0].title).toBe('All Planned Categories');
  expect(result.length).toBeGreaterThan(1);
  expect(result[0].rows).toHaveLength(12);
  expect(result[0].rows[11].actual).toBeNull();
  const sidebar = app.getByTestId('sidebar-primary-buttons');
  await sidebar.getByRole('link', { name: 'Reports', exact: true }).click();
  await sidebar
    .getByRole('link', { name: 'Report packages', exact: true })
    .click();
  const row = app.getByRole('row').filter({ hasText: 'PDF regression' }).last();
  const download = page.waitForEvent('download');
  await row.getByRole('button', { name: 'PDF', exact: true }).click();
  const file = await download;
  const path = testInfo.outputPath('annual-report.pdf');
  await file.saveAs(path);
  const bytes = await readFile(path);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBeGreaterThan(1);
  await expect(app.locator('main').getByRole('alert')).toHaveCount(0);
});
