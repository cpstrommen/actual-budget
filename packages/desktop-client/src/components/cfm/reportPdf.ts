import { formatCell, renderChart } from '@actual-app/core/shared/cfm-reports';
import type {
  CfmReportRun,
  CfmReportSection,
} from '@actual-app/core/shared/cfm-reports';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

/** Render the archived snapshot locally; financial data never leaves the browser. */
export async function renderReportPdf(run: CfmReportRun): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.TimesRoman);
  const bold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const supported = new Set(regular.getCharacterSet());
  const safe = (text: string) =>
    Array.from(text)
      .map(char =>
        supported.has(char.codePointAt(0)!)
          ? char
          : `[U+${char.codePointAt(0)!.toString(16).toUpperCase()}]`,
      )
      .join('');
  let page = pdf.addPage([842, 595]);
  let y = 550;
  const width = 752;
  function newPage() {
    page = pdf.addPage([842, 595]);
    y = 550;
    page.drawText(safe(run.name + ' | ' + run.asOf), {
      x: 45,
      y,
      size: 10,
      font: bold,
    });
    y -= 24;
  }
  function lines(text: string, maxWidth: number, size = 10) {
    const result: string[] = [];
    let line = '';
    for (const char of safe(text)) {
      if (
        char === '\n' ||
        regular.widthOfTextAtSize(line + char, size) > maxWidth
      ) {
        result.push(line);
        line = char === '\n' ? '' : char;
      } else {
        line += char;
      }
    }
    result.push(line);
    return result;
  }
  function text(value: string, size = 10, heading = false) {
    for (const line of lines(value, width, size)) {
      if (y < 50) newPage();
      page.drawText(line, { x: 45, y, size, font: heading ? bold : regular });
      y -= size + 5;
    }
  }
  text(run.name, 20, true);
  text(
    `${run.startDate} through ${run.endDate} | As of ${run.asOf} | ${run.currency}`,
  );
  text(
    `Generated ${run.createdAt} | ${run.timeZone} | Calculation ${run.calculationVersion}`,
  );
  if (run.template.notes) text(run.template.notes);
  for (const warning of run.warnings) text(warning);
  async function chart(section: CfmReportSection) {
    const markup = renderChart(section, run.currency);
    if (!markup) return;
    if (y < 350) newPage();
    text(section.title, 13, true);
    const svg = new DOMParser()
      .parseFromString(markup, 'text/html')
      .querySelector('svg')!;
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svg.setAttribute('width', '1200');
    svg.setAttribute('height', '640');
    svg.setAttribute('font-family', 'Times New Roman,serif');
    const url = URL.createObjectURL(
      new Blob([new XMLSerializer().serializeToString(svg)], {
        type: 'image/svg+xml',
      }),
    );
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 640;
      const context = canvas.getContext('2d')!;
      context.fillStyle = 'white';
      context.fillRect(0, 0, 1200, 640);
      context.drawImage(image, 0, 0);
      const png = await pdf.embedPng(canvas.toDataURL('image/png'));
      page.drawImage(png, { x: 45, y: y - 280, width: 525, height: 280 });
      y -= 290;
      text(
        section
          .chart!.valueKeys.map(
            key =>
              section.columns.find(column => column.key === key)?.label ?? key,
          )
          .join(' / '),
      );
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  for (const section of run.sections) {
    y -= 14;
    if (y < 100) newPage();
    text(section.title, 14, true);
    const colWidth = width / section.columns.length;
    function row(values: string[], heading = false) {
      const cells = values.map(value => lines(value, colWidth - 12));
      if (cells.some(cell => cell.length > 28)) {
        const count = Math.max(...cells.map(cell => cell.length));
        for (let offset = 0; offset < count; offset += 28) {
          row(
            cells.map(cell => cell.slice(offset, offset + 28).join('\n')),
            heading,
          );
        }
        return;
      }
      const height = Math.max(...cells.map(cell => cell.length)) * 14 + 8;
      if (y - height < 45) {
        newPage();
        if (!heading) {
          row(
            section.columns.map(column => column.label),
            true,
          );
        }
      }
      cells.forEach((cell, index) =>
        cell.forEach((line, offset) => {
          const numeric =
            !heading &&
            ['money', 'number', 'percent'].includes(
              section.columns[index].format,
            );
          const font = heading ? bold : regular;
          page.drawText(line, {
            x: numeric
              ? 45 +
                (index + 1) * colWidth -
                8 -
                font.widthOfTextAtSize(line, 10)
              : 45 + index * colWidth,
            y: y - offset * 14,
            size: 10,
            font,
          });
        }),
      );
      y -= height;
      page.drawLine({
        start: { x: 45, y: y + 5 },
        end: { x: 797, y: y + 5 },
        thickness: heading ? 1 : 0.25,
        color: rgb(0.3, 0.3, 0.3),
      });
    }
    row(
      section.columns.map(column => column.label),
      true,
    );
    for (const record of [
      ...section.rows,
      ...(section.totals ? [section.totals] : []),
    ]) {
      row(
        section.columns.map(column =>
          formatCell(record[column.key], column, run.currency),
        ),
      );
    }
    for (const note of section.notes ?? []) text(note);
    await chart(section);
    for (const item of section.charts ?? []) await chart(item);
  }
  for (const assumption of run.assumptions) text(assumption);
  text('Archived report ' + run.id);
  pdf.getPages().forEach((sheet, index) =>
    sheet.drawText(`${index + 1} / ${pdf.getPageCount()}`, {
      x: 760,
      y: 25,
      size: 9,
      font: regular,
    }),
  );
  return pdf.save();
}
