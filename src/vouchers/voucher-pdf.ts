import { degrees, PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';
import { LOGO_HEIGHT, LOGO_PATHS, LOGO_WIDTH } from './nyne-logo.js';

// ---------------------------------------------------------------------
// The voucher as a PDF: one A5 landscape page, for email, download and
// print. It follows the campaign's artwork ("A Gift Yet to Unfold"): a cream
// ticket with notched corners and gold borders, holly in two corners, the
// value on a gold ribbon. Drawn with pdf-lib's standard Times fonts, so
// nothing has to be installed on the server; characters they can't draw
// (rare in names) lose their accents or become "?".
// ---------------------------------------------------------------------
export interface VoucherPdfData {
  recipientName: string;
  purchaserName: string;
  message: string | null;
  amount: string; // 'LKR 25,000'
  code: string; // 'NYNE-AB2C-D3EF'
  validUntil: string; // '31 December 2027'
  watermark?: string; // 'PREVIEW' on a draft, 'REDEEMED', 'CANCELLED'
}

const W = 595.28; // A5 landscape, in points
const H = 419.53;
const CX = W / 2;

const ink = rgb(0.17, 0.2, 0.18); // deep green-black, as the form's button
const muted = rgb(0.42, 0.4, 0.36);
const gold = rgb(0.69, 0.55, 0.32);
const paleGold = rgb(0.8, 0.69, 0.48);
const linen = rgb(0.94, 0.91, 0.84);
const cream = rgb(0.985, 0.968, 0.925);
const leaf = rgb(0.36, 0.47, 0.33);
const leafDark = rgb(0.27, 0.37, 0.25);
const berry = rgb(0.6, 0.15, 0.16);

export const VOUCHER_TERMS = 'Please present this voucher when settling your bill. Valid until the date shown.';

export async function renderVoucherPdf(data: VoucherPdfData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Nyne Hotels gift voucher ${data.code}`);
  doc.setAuthor('Nyne Hotels');
  doc.setSubject(`A gift for ${data.recipientName}`);
  doc.setCreator('Nyne Hotels CRM');
  const page = doc.addPage([W, H]);
  const fonts = {
    roman: await doc.embedFont(StandardFonts.TimesRoman),
    italic: await doc.embedFont(StandardFonts.TimesRomanItalic),
    bold: await doc.embedFont(StandardFonts.TimesRomanBold),
    sans: await doc.embedFont(StandardFonts.Helvetica),
    mono: await doc.embedFont(StandardFonts.CourierBold),
  };

  // ---- the ticket ----
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: linen });
  page.drawSvgPath(notchedRect(18, 18, W - 36, H - 36, 24), {
    x: 0,
    y: H,
    color: cream,
    borderColor: gold,
    borderWidth: 1.4,
  });
  page.drawSvgPath(notchedRect(27, 27, W - 54, H - 54, 17), { x: 0, y: H, borderColor: paleGold, borderWidth: 0.6 });
  sprig(page, 52, H - 50, -20);
  sprig(page, W - 52, 50, 160);

  // ---- logo and title ----
  const logoWidth = 74;
  const scale = logoWidth / LOGO_WIDTH;
  for (const d of LOGO_PATHS) {
    page.drawSvgPath(d, { x: CX - logoWidth / 2, y: H - 40, scale, color: ink, borderColor: ink, borderWidth: 0.6 });
  }
  const titleY = H - 40 - LOGO_HEIGHT * scale - 34;
  centred(page, 'A Gift Yet to Unfold', titleY, fonts.italic, 31, ink);
  centred(page, 'Beautifully wrapped. Thoughtfully given.', titleY - 19, fonts.italic, 11, muted);
  ornament(page, titleY - 33);

  // ---- for / from ----
  const namesY = titleY - 58;
  column(page, fonts, 'For', data.recipientName, CX - 128, namesY);
  column(page, fonts, 'From', data.purchaserName, CX + 128, namesY);
  page.drawLine({ start: { x: CX, y: namesY - 22 }, end: { x: CX, y: namesY + 8 }, thickness: 0.5, color: paleGold });

  // ---- the message, up to three lines ----
  if (data.message) {
    const lines = wrap(safe(fonts.italic, `“${data.message.replace(/\s+/g, ' ').trim()}”`), fonts.italic, 11.5, 400).slice(0, 3);
    lines.forEach((line, i) => centred(page, line, namesY - 46 - i * 15, fonts.italic, 11.5, muted));
  }

  // ---- the value ribbon ----
  ribbon(page, CX, 136, 290, 38);
  const amount = safe(fonts.bold, data.amount);
  const amountSize = fit(fonts.bold, amount, 24, 230);
  centred(page, amount, 136 - amountSize * 0.33, fonts.bold, amountSize, cream);

  // ---- code and expiry ----
  spaced(page, 'VOUCHER CODE', CX - 128, 98, fonts.sans, 6.5, 1.8, gold);
  centredAt(page, data.code, CX - 128, 80, fonts.mono, 14, ink);
  spaced(page, 'VALID UNTIL', CX + 128, 98, fonts.sans, 6.5, 1.8, gold);
  centredAt(page, safe(fonts.roman, data.validUntil), CX + 128, 80, fonts.roman, 13.5, ink);
  page.drawLine({ start: { x: CX, y: 76 }, end: { x: CX, y: 104 }, thickness: 0.5, color: paleGold });

  // ---- the small print ----
  centred(page, 'Redeemable against any bill at Nyne Hotels or Table by Nyne', 56, fonts.italic, 9.5, ink);
  centred(page, VOUCHER_TERMS, 44, fonts.sans, 6.3, muted);

  if (data.watermark) {
    const size = 74;
    const width = fonts.bold.widthOfTextAtSize(data.watermark, size);
    page.drawText(data.watermark, {
      x: CX - (width / 2) * Math.cos(Math.PI / 9) + 10,
      y: H / 2 - (width / 2) * Math.sin(Math.PI / 9) - 10,
      size,
      font: fonts.bold,
      color: berry,
      opacity: 0.16,
      rotate: degrees(20),
    });
  }

  return doc.save();
}

// ---------------------------------------------------------------------
// drawing helpers (SVG paths are measured down from the top-left)
// ---------------------------------------------------------------------

// A rectangle whose corners are cut by quarter circles, like a ticket.
function notchedRect(x: number, y: number, w: number, h: number, r: number): string {
  const x2 = x + w;
  const y2 = y + h;
  return [
    `M ${x + r} ${y}`,
    `L ${x2 - r} ${y}`,
    `A ${r} ${r} 0 0 0 ${x2} ${y + r}`,
    `L ${x2} ${y2 - r}`,
    `A ${r} ${r} 0 0 0 ${x2 - r} ${y2}`,
    `L ${x + r} ${y2}`,
    `A ${r} ${r} 0 0 0 ${x} ${y2 - r}`,
    `L ${x} ${y + r}`,
    `A ${r} ${r} 0 0 0 ${x + r} ${y}`,
    'Z',
  ].join(' ');
}

// A gold ribbon with swallow-tail ends, centred on (cx, cy).
function ribbon(page: PDFPage, cx: number, cy: number, w: number, h: number) {
  const notch = 11;
  const left = cx - w / 2;
  const right = cx + w / 2;
  const top = H - (cy + h / 2);
  const bottom = H - (cy - h / 2);
  const mid = H - cy;
  const path = `M ${left} ${top} L ${right} ${top} L ${right - notch} ${mid} L ${right} ${bottom} L ${left} ${bottom} L ${left + notch} ${mid} Z`;
  page.drawSvgPath(path, { x: 0, y: H, color: gold });
  const inset = `M ${left + 16} ${top + 4} L ${right - 16} ${top + 4} M ${left + 16} ${bottom - 4} L ${right - 16} ${bottom - 4}`;
  page.drawSvgPath(inset, { x: 0, y: H, borderColor: paleGold, borderWidth: 0.5 });
}

// A short gold rule with a diamond in the middle.
function ornament(page: PDFPage, y: number) {
  page.drawLine({ start: { x: CX - 70, y }, end: { x: CX - 8, y }, thickness: 0.6, color: gold });
  page.drawLine({ start: { x: CX + 8, y }, end: { x: CX + 70, y }, thickness: 0.6, color: gold });
  page.drawSvgPath('M 0 -3.5 L 3.5 0 L 0 3.5 L -3.5 0 Z', { x: CX, y, color: gold });
}

// Holly: three leaves and three berries, turned by `angle` degrees.
function sprig(page: PDFPage, x: number, y: number, angle: number) {
  const leafPath = 'M 0 0 C 7 -9 22 -10 30 0 C 22 10 7 9 0 0 Z';
  const vein = 'M 2 0 L 27 0';
  for (const [turn, length] of [
    [angle, 1],
    [angle + 55, 0.85],
    [angle - 50, 0.8],
  ]) {
    const opts = { x, y, scale: length, rotate: degrees(turn) };
    page.drawSvgPath(leafPath, { ...opts, color: leaf, borderColor: leafDark, borderWidth: 0.5 });
    page.drawSvgPath(vein, { ...opts, borderColor: leafDark, borderWidth: 0.4 });
  }
  const rad = (angle * Math.PI) / 180;
  for (const [dx, dy] of [
    [-2, 4],
    [4, 6],
    [1, -1],
  ]) {
    const bx = x + dx * Math.cos(rad) - dy * Math.sin(rad);
    const by = y + dx * Math.sin(rad) + dy * Math.cos(rad);
    page.drawCircle({ x: bx, y: by, size: 3.1, color: berry });
  }
}

// A label in spaced capitals over a name, centred on x; long names shrink.
function column(page: PDFPage, fonts: { roman: PDFFont; sans: PDFFont }, label: string, value: string, x: number, y: number) {
  spaced(page, label.toUpperCase(), x, y + 18, fonts.sans, 6.5, 2.2, gold);
  const text = safe(fonts.roman, value);
  centredAt(page, text, x, y - 6, fonts.roman, fit(fonts.roman, text, 17, 215), ink);
}

function centred(page: PDFPage, text: string, y: number, font: PDFFont, size: number, color: RGB) {
  centredAt(page, safe(font, text), CX, y, font, size, color);
}

function centredAt(page: PDFPage, text: string, x: number, y: number, font: PDFFont, size: number, color: RGB) {
  page.drawText(text, { x: x - font.widthOfTextAtSize(text, size) / 2, y, size, font, color });
}

// Capitals with letter-spacing, which pdf-lib doesn't do itself.
function spaced(page: PDFPage, text: string, cx: number, y: number, font: PDFFont, size: number, gap: number, color: RGB) {
  const widths = [...text].map((c) => font.widthOfTextAtSize(c, size));
  const total = widths.reduce((a, b) => a + b, 0) + gap * (text.length - 1);
  let x = cx - total / 2;
  [...text].forEach((c, i) => {
    page.drawText(c, { x, y, size, font, color });
    x += widths[i] + gap;
  });
}

// The largest size up to `size` at which the text fits `width`.
function fit(font: PDFFont, text: string, size: number, width: number): number {
  const at = font.widthOfTextAtSize(text, size);
  return at <= width ? size : Math.max(8, Math.floor(((size * width) / at) * 10) / 10);
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

// Only characters the standard font can draw: others lose their accents
// ("Ő" → "O", "Ł" → "L") or become "?".
const PLAIN: Record<string, string> = { Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', Ħ: 'H', ħ: 'h', ı: 'i', Ŧ: 'T', ŧ: 't' };
const charsets = new WeakMap<PDFFont, Set<number>>();
export function safe(font: PDFFont, text: string): string {
  let set = charsets.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    charsets.set(font, set);
  }
  const drawable = set;
  return [...text]
    .map((c) => {
      if (drawable.has(c.codePointAt(0)!)) return c;
      const plain = PLAIN[c] ?? c.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      return [...plain].every((p) => drawable.has(p.codePointAt(0)!)) && plain ? plain : '?';
    })
    .join('');
}
