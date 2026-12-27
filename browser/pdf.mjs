// PDFs: the file is kept once while its tab is open, and read with poppler (pdfinfo, pdftotext, pdftoppm) instead of
// Chrome's viewer. So a book of 400 pages is one request to the archive, and has its text, a search and sharp pictures.

import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const LONG = 1500;   // the longer side of a page's picture, in pixels
const poppler = async (cmd, args, o = {}) => {
  try { return (await run(cmd, args, { timeout: 40_000, maxBuffer: 256 << 20, ...o })).stdout; } catch (e) {
    if (e.code === 'ENOENT') throw new Error('PDFs cannot be read here: poppler-utils is not installed.');
    throw new Error(/password/i.test(e.stderr) ? 'This PDF is locked with a password.' : `The PDF could not be read: ${String(e.stderr || e.message).split('\n')[0]}`);
  }
};

/** How many pages, and its title. */
export async function pdfInfo(file) {
  const out = await poppler('pdfinfo', [file]);
  return { pages: Number(/^Pages:\s+(\d+)/m.exec(out)?.[1]) || 0, title: /^Title:[ \t]+(.+)/m.exec(out)?.[1]?.trim() || '' };
}

/** Does the file begin as a PDF, and stop before the mark that ends one? */
export function isCut(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, some = (at) => { const b = Buffer.alloc(Math.min(2048, size)); fs.readSync(fd, b, 0, b.length, Math.max(0, at)); return b.toString('latin1'); };
    return some(0).includes('%PDF-') && !some(size - 2048).includes('%%EOF');
  } finally { fs.closeSync(fd); }
}

/** The text of each page, in reading order: ['', 'text of page 2', …]. A scan without a text layer has none. */
export async function pdfText(file) {
  const pages = (await poppler('pdftotext', ['-enc', 'UTF-8', file, '-'])).split('\f');
  pages.pop();   // each page ends with a form feed
  return pages.map((p) => p.trim());
}

/** A JPEG of one page, or of an area [x, y, width, height] of that picture, drawn larger. */
export async function pdfPicture(file, page, area = null) {
  const a = ['-jpeg', '-jpegopt', 'quality=85', '-singlefile', '-f', String(page), '-l', String(page)];
  if (area) {
    const k = Math.min(6, LONG / Math.max(area[2], area[3])), [x, y, w, h] = area.map((n) => String(Math.round(n * k)));
    a.push('-scale-to', String(Math.round(LONG * k)), '-x', x, '-y', y, '-W', w, '-H', h);
  } else a.push('-scale-to', String(LONG));
  return poppler('pdftoppm', [...a, file], { encoding: 'buffer' });
}
