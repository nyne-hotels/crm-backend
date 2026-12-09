import fontkit from '@pdf-lib/fontkit';
import { readFileSync } from 'node:fs';
import { degrees, PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';

// ---------------------------------------------------------------------
// The voucher as a PDF, for email, download and print: two pages, 8 × 5⅓ in.
//  1. The front: the "Gift voucher" artwork (dark stone), as designed (assets/voucher-front.pdf).
//  2. The reverse: To / From, the message, the voucher number, expiry and
//     value, laid out as in the design ("02 · Reverse"), in Gelasio (an open
//     font that matches Georgia, which the design uses; licence in assets/).
// Text runs as in the design: top-left anchored, and long names or messages
// shrink to fit rather than run into the next row.
// ---------------------------------------------------------------------
export interface VoucherPdfData {
  recipientName: string;
  purchaserName: string;
  message: string | null;
  amount: string; // '25,000 LKR'
  code: string; // 'NYNE-AB2C-D3EF'
  validUntil: string; // '31 December 2027'
  watermark?: string; // 'PREVIEW' on a draft, 'REDEEMED', 'CANCELLED'
}

export const VOUCHER_TERMS = 'Please present this voucher when settling your bill. Valid until the date shown.';
const REDEEMABLE = 'Redeemable against any bill at Nyne Hotels or Table by Nyne.';
const CONTACT = '+94 777 966252  ·  info@nynehotels.com';

const W = 576; // points: the design's 8 × 5⅓ in
const H = 384;
const LEFT = 42; // the first column
const RIGHT = 300; // the second
const COLUMN = 240; // a column's width
const FULL = W - 2 * LEFT; // the message's width

const cream = rgb(0.98, 0.973, 0.953); // #FAF8F3
const gold = rgb(0.635, 0.482, 0.322); // #A27B52, the border
const maroon = rgb(0.282, 0.11, 0.153); // #481C27, the labels
const green = rgb(0.137, 0.22, 0.184); // #23382F, the text

// read once: the front page and the fonts
const asset = (name: string) => readFileSync(new URL(`./assets/${name}`, import.meta.url));
let assets: { front: Uint8Array; regular: Uint8Array; italic: Uint8Array } | undefined;
const loadAssets = () =>
  (assets ??= {
    front: asset('voucher-front.pdf'),
    regular: asset('Gelasio-Regular.ttf'),
    italic: asset('Gelasio-Italic.ttf'),
  });

export async function renderVoucherPdf(data: VoucherPdfData): Promise<Uint8Array> {
  const files = loadAssets();
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`Nyne Hotels gift voucher ${data.code}`);
  doc.setAuthor('Nyne Hotels');
  doc.setSubject(`A gift for ${data.recipientName}`);
  doc.setCreator('Nyne Hotels CRM');
  const fonts = {
    roman: await doc.embedFont(files.regular, { subset: true }),
    italic: await doc.embedFont(files.italic, { subset: true }),
  };

  // ---- 1. the front, as designed ----
  const [front] = await doc.copyPages(await PDFDocument.load(files.front), [0]);
  doc.addPage(front);

  // ---- 2. the reverse ----
  const page = doc.addPage([W, H]);
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: cream });
  page.drawRectangle({ x: 15, y: 15, width: W - 30, height: H - 30, borderColor: gold, borderWidth: 0.75 });

  label(page, fonts.roman, 'To', LEFT, 37);
  label(page, fonts.roman, 'From', RIGHT, 37);
  name(page, fonts.roman, data.recipientName, LEFT, 54);
  name(page, fonts.roman, data.purchaserName, RIGHT, 54);

  if (data.message) {
    label(page, fonts.roman, 'A message for you', LEFT, 103);
    message(page, fonts.italic, data.message, LEFT, 123);
  }

  label(page, fonts.roman, 'Voucher no.', LEFT, 196);
  label(page, fonts.roman, 'Valid until', RIGHT, 196);
  oneLine(page, fonts.roman, data.code, LEFT, 213, 16, COLUMN);
  oneLine(page, fonts.roman, data.validUntil, RIGHT, 213, 16, COLUMN);
  label(page, fonts.roman, 'Value', LEFT, 250);
  oneLine(page, fonts.roman, data.amount, LEFT, 267, 16, COLUMN);

  oneLine(page, fonts.roman, REDEEMABLE, LEFT, 309, 12, FULL);
  oneLine(page, fonts.roman, CONTACT, LEFT, 335, 11, FULL);

  if (data.watermark) {
    watermark(front, fonts.roman, data.watermark, cream, 0.3);
    watermark(page, fonts.roman, data.watermark, maroon, 0.12);
  }
  return doc.save();
}

// ---------------------------------------------------------------------
// drawing helpers. `top` is measured down from the top of the page to the
// top of the text, as in the design; pdf-lib draws from the baseline up.
// ---------------------------------------------------------------------
const baseline = (top: number, size: number) => H - top - size * 0.98;

// A label: small capitals, spaced out, in maroon. pdf-lib has no letter-spacing.
function label(page: PDFPage, font: PDFFont, text: string, x: number, top: number) {
  const size = 10;
  const y = baseline(top, size);
  for (const c of text.toUpperCase()) {
    page.drawText(c, { x, y, size, font, color: maroon });
    x += font.widthOfTextAtSize(c, size) + 1.25;
  }
}

// One line of text, shrunk if it's wider than `width`.
function oneLine(page: PDFPage, font: PDFFont, text: string, x: number, top: number, size: number, width: number) {
  const drawable = safe(font, text);
  const fitted = fit(font, drawable, size, width);
  page.drawText(drawable, { x, y: baseline(top, size) + (size - fitted) * 0.4, size: fitted, font, color: green });
}

// A name: one line at the design's size, or a long one over two smaller
// lines (there's room above the message), shrunk only if it still won't fit.
function name(page: PDFPage, font: PDFFont, text: string, x: number, top: number) {
  const drawable = safe(font, text.replace(/\s+/g, ' ').trim());
  if (font.widthOfTextAtSize(drawable, 18) <= COLUMN) return oneLine(page, font, drawable, x, top, 18, COLUMN);
  for (const size of [16, 15, 14]) {
    const lines = wrap(drawable, font, size, COLUMN);
    if (lines.length <= 2 && lines.every((line) => font.widthOfTextAtSize(line, size) <= COLUMN)) {
      lines.forEach((line, i) => page.drawText(line, { x, y: baseline(top + i * size * 1.2, size), size, font, color: green }));
      return;
    }
  }
  oneLine(page, font, drawable, x, top, 18, COLUMN);
}

// The purchaser's message: italic, two lines at the design's size; a longer
// one gets smaller, so it never reaches the voucher number below.
function message(page: PDFPage, font: PDFFont, text: string, x: number, top: number) {
  const words = safe(font, text.replace(/\s+/g, ' ').trim());
  const room = 62; // points down to the voucher number's label
  for (const size of [17, 15, 13.5, 12, 11, 10, 9]) {
    const leading = size * 1.35;
    const lines = wrap(words, font, size, FULL);
    const fits = (lines.length - 1) * leading + size <= room;
    if (fits || size === 9) {
      const kept = fits ? lines : lines.slice(0, Math.floor((room - size) / leading) + 1);
      kept.forEach((line, i) =>
        page.drawText(line, { x, y: baseline(top + i * leading, size), size, font, color: green }),
      );
      return;
    }
  }
}

// PREVIEW, REDEEMED or CANCELLED across the page.
function watermark(page: PDFPage, font: PDFFont, text: string, color: RGB, opacity: number) {
  const size = 84;
  const width = font.widthOfTextAtSize(text, size);
  const angle = Math.PI / 9; // 20°
  page.drawText(text, {
    x: W / 2 - (width / 2) * Math.cos(angle) + size * 0.3 * Math.sin(angle),
    y: H / 2 - (width / 2) * Math.sin(angle) - size * 0.3 * Math.cos(angle),
    size,
    font,
    color,
    opacity,
    rotate: degrees(20),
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

// Only characters the font can draw: others lose their accents ("Ő" → "O",
// "Ł" → "L") or become "?". Gelasio covers most Latin alphabets.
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
      const plain = PLAIN[c] ?? c.normalize('NFKD').replace(/[̀-ͯ]/g, '');
      return [...plain].every((p) => drawable.has(p.codePointAt(0)!)) && plain ? plain : '?';
    })
    .join('');
}
