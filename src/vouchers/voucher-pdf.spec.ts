import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { renderVoucherPdf } from './voucher-pdf.js';

describe('renderVoucherPdf', () => {
  it('makes the front and the reverse, at the design’s size', async () => {
    const bytes = await renderVoucherPdf({
      recipientName: 'Amara Perera',
      purchaserName: 'Łukasz Żółkiewski',
      message: 'Merry Christmas, Amara.',
      amount: '25,000 LKR',
      code: 'NYNE-AB2C-D3EF',
      validUntil: '30 June 2027',
    });
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBe(2);
    for (const page of pdf.getPages()) expect(page.getSize()).toEqual({ width: 576, height: 384 });
    expect(pdf.getTitle()).toBe('Nyne Hotels gift voucher NYNE-AB2C-D3EF');
  });
});
