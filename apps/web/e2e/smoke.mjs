import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const { PDFDocument, StandardFonts } = require('pdf-lib');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(WEB_DIR, '../..');
const PORT = 3458;
const BASE_URL = `http://localhost:${PORT}`;

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    path.join(os.homedir(), '.cache/puppeteer/chrome/win64-127.0.6533.88/chrome-win64/chrome.exe'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`Could not find Chrome/Chromium binary. Checked: ${candidates.join(', ')}`);
}

async function waitForServer(url) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for Next.js server at ${url}`);
}

const nextBin =
  process.platform === 'win32'
    ? path.join(ROOT_DIR, 'node_modules/.bin/next.cmd')
    : path.join(ROOT_DIR, 'node_modules/.bin/next');

const server =
  process.platform === 'win32'
    ? spawn('cmd.exe', ['/c', `${nextBin} start -p ${PORT}`], {
        cwd: WEB_DIR,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    : spawn(nextBin, ['start', '-p', String(PORT)], {
        cwd: WEB_DIR,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

const tmpPdf = path.join(os.tmpdir(), `purna-e2e-${Date.now()}.pdf`);
const tmpCsv = path.join(os.tmpdir(), `purna-e2e-${Date.now()}.csv`);

try {
  await waitForServer(BASE_URL);

  const rootRes = await fetch(`${BASE_URL}/`);
  if (!rootRes.ok) throw new Error(`GET / returned ${rootRes.status}`);
  const coop = rootRes.headers.get('cross-origin-opener-policy');
  const coep = rootRes.headers.get('cross-origin-embedder-policy');
  const corp = rootRes.headers.get('cross-origin-resource-policy');
  const csp = rootRes.headers.get('content-security-policy') || '';
  const nosniff = rootRes.headers.get('x-content-type-options');
  if (coop !== 'same-origin' || coep !== 'require-corp' || corp !== 'same-origin') {
    throw new Error(`Expected COOP/COEP/CORP headers, got COOP=${coop}, COEP=${coep}, CORP=${corp}`);
  }
  if (!csp.includes("object-src 'none'") || !csp.includes("'wasm-unsafe-eval'") || nosniff !== 'nosniff') {
    throw new Error(`Missing hardened CSP or nosniff header: csp="${csp}", nosniff="${nosniff}"`);
  }

  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const pdfPage = pdfDoc.addPage([600, 800]);
  pdfPage.drawText('1. Graph connectivity check for E2E smoke test.', { x: 50, y: 740, size: 12, font });
  fs.writeFileSync(tmpPdf, await pdfDoc.save());
  fs.writeFileSync(tmpCsv, 'id,city,amount\n1,Pilani,42\n2,Hyderabad,99\n', 'utf8');

  const executablePath = findChromeExecutable();
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(30_000);

    const pageErrors = [];
    const cspViolations = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.exposeFunction('__recordCspViolation', (detail) => cspViolations.push(detail));
    await page.evaluateOnNewDocument(() => {
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__recordCspViolation?.(
          `${e.effectiveDirective} blocked=${e.blockedURI} src=${e.sourceFile}:${e.lineNumber} sample=${(e.sample || '').slice(0, 80)}`,
        );
      });
    });

    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle0' });
    const isolationOk = await page.evaluate(
      () => window.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined',
    );
    if (!isolationOk) {
      throw new Error('Expected window.crossOriginIsolated === true and SharedArrayBuffer support in browser');
    }
    const initialCards = await page.$$eval('a[href^="/tools/"]', (els) => els.length);
    if (initialCards < 20) {
      throw new Error(`Expected tool cards on /, found ${initialCards}`);
    }
    const clickedPdfTab = await page.evaluate(() => {
      const tabs = Array.from(document.querySelectorAll('[role="tablist"][aria-label="Filter by domain"] button[role="tab"]'));
      const pdfTab = tabs.find((b) => b.textContent?.trim() === 'PDF');
      if (!pdfTab) return false;
      pdfTab.click();
      return true;
    });
    if (!clickedPdfTab) throw new Error('Could not find PDF domain filter tab on /');
    const filteredCards = await page.$$eval('a[href^="/tools/"]', (els) => els.length);
    if (filteredCards >= initialCards || filteredCards < 5) {
      throw new Error(`Expected domain filter to narrow cards (${initialCards} -> ${filteredCards})`);
    }
    console.log(`[E2E] Home hydrated cleanly (${initialCards} tools -> ${filteredCards} PDF tools)`);

    const oldViewport = page.viewport();
    await page.setViewport({ width: 375, height: 812 });
    const selectFormat = 'select[aria-label="Target conversion format"]';
    const result = '[data-testid="omnibox-convert-output"]';
    // Build a real PNG without a fixture file or network request.
    const stagePng = (name) => page.evaluate(async (filename) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      canvas.getContext('2d').fillRect(0, 0, 24, 24);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], filename, { type: 'image/png' }));
      const input = document.querySelector('input[aria-label="Choose files to inspect"]');
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, name);
    const longName = `${'example-'.repeat(16)}.png`;
    await stagePng(longName);
    await page.waitForSelector(selectFormat);
    const remove = `button[aria-label="Remove ${longName}"]`;
    if (!await page.$eval(remove, el => el.getBoundingClientRect().right <= window.innerWidth)) {
      throw new Error('Long filename pushed Remove off the phone screen');
    }
    await page.select(selectFormat, 'image/webp');
    await page.click('[data-testid="omnibox-convert-btn"]');
    await page.waitForSelector(result);
    const filename = await page.$eval(result, el => el.textContent || '');
    if (!filename.includes('.webp')) throw new Error('Missing WebP download');
    await page.click('[data-testid="omnibox-convert-panel"] button[aria-pressed="false"]');
    await page.waitForSelector('[data-testid="omnibox-convert-panel"] button[aria-pressed="true"]');
    await page.click(remove);
    await page.waitForSelector(selectFormat, { hidden: true });
    await stagePng('next.png');
    await page.waitForSelector(selectFormat);
    if ((await page.$eval(selectFormat, el => el.value)) !== 'image/webp' || await page.$(result)) {
      throw new Error('Expected the last format and no stale download on a new input');
    }
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('[data-testid="pinned-conversion"]');
    if (await page.$(result) || await page.$(selectFormat)) throw new Error('A pin restored a file');
    await stagePng('return.png');
    await page.waitForSelector(selectFormat);
    if ((await page.$eval(selectFormat, el => el.value)) !== 'image/webp') {
      throw new Error('Pinned format was forgotten after reload');
    }
    await page.click('header input[type="checkbox"]');
    const cloudOptIn = '[data-testid="omnibox-convert-panel"] input[type="checkbox"]';
    await page.waitForSelector(cloudOptIn);
    await page.click(cloudOptIn);
    await stagePng('third.png');
    await page.waitForSelector('button[aria-label="Remove third.png"]');
    if (await page.$eval(cloudOptIn, el => el.checked)) {
      throw new Error('Cloud opt-in persisted across a file change');
    }
    await page.click('header input[type="checkbox"]');
    if (oldViewport) await page.setViewport(oldViewport);
    console.log('[E2E] Mobile WebP conversion, repeat, stale results and cloud opt-in reset verified');

    await page.goto(`${BASE_URL}/tools/data-formatter`, { waitUntil: 'networkidle0' });
    const pasteClicked = await page.evaluate(() => {
      const tabs = Array.from(document.querySelectorAll('[role="tablist"][aria-label="Input mode"] button[role="tab"]'));
      const pasteTab = tabs.find((b) => b.textContent?.includes('Paste'));
      if (!pasteTab) return false;
      pasteTab.click();
      return true;
    });
    if (!pasteClicked) throw new Error('Could not activate Paste text tab on data-formatter');
    const textarea = await page.waitForSelector('textarea[aria-label="Paste input text"]');
    await textarea.type('{"z":2,"a":1}');
    await page.select('#param-targetFormat', 'yaml');
    await page.click('[data-testid="run-tool-button"]');
    await page.waitForSelector('[data-testid="workspace-output"]');
    const yamlOut = await page.$eval('[data-testid="workspace-output"]', (el) => el.textContent || '');
    if (!yamlOut.includes('z:') || !yamlOut.includes('a:')) {
      throw new Error(`Unexpected data-formatter output: ${yamlOut}`);
    }
    console.log('[E2E] data-formatter browser worker JSON->YAML verified');

    await page.goto(`${BASE_URL}/tools/pdf-to-office-pro`, { waitUntil: 'networkidle0' });
    const fileInput = await page.waitForSelector('input[aria-label="Upload input file"]');
    await fileInput.uploadFile(tmpPdf);
    await page.click('[data-testid="run-tool-button"]');
    await Promise.race([
      page.waitForSelector('[data-testid="workspace-output"]'),
      page.waitForSelector('[role="alert"]').then(async (el) => {
        throw new Error(`UI alert on pdf-to-office-pro: ${await el.evaluate((n) => n.textContent)}`);
      }),
    ]);
    const fallbackNotice = await page.$eval('[data-testid="cloud-fallback-notice"]', (el) => el.textContent || '');
    if (!fallbackNotice.includes('browser')) {
      throw new Error(`Expected browser fallback notice, got: ${fallbackNotice}`);
    }
    console.log('[E2E] pdf-to-office-pro browser fallback verified');

    await page.goto(`${BASE_URL}/tools/spreadsheet-convert`, { waitUntil: 'networkidle0' });
    const csvInput = await page.waitForSelector('input[aria-label="Upload input file"]');
    await csvInput.uploadFile(tmpCsv);
    await page.select('#param-targetFormat', 'parquet');
    await page.click('[data-testid="run-tool-button"]');
    await Promise.race([
      page.waitForSelector('[data-testid="workspace-output"]'),
      page.waitForSelector('[role="alert"]').then(async (el) => {
        throw new Error(`UI alert on spreadsheet-convert: ${await el.evaluate((n) => n.textContent)}`);
      }),
    ]);
    const parquetOut = await page.$eval('[data-testid="workspace-output"]', (el) => el.textContent || '');
    if (!parquetOut.includes('.parquet') || !parquetOut.includes('PARQUET') || !parquetOut.includes('Pilani')) {
      throw new Error(`Unexpected spreadsheet-convert Parquet output: ${parquetOut}`);
    }
    console.log('[E2E] spreadsheet-convert DuckDB-WASM CSV->Parquet verified');

    await page.goto(`${BASE_URL}/workflows`, { waitUntil: 'networkidle0' });
    await page.select('select[aria-label="Select tool step to add"]', 'data-formatter');
    await page.click('[data-testid="add-workflow-step-btn"]');
    await page.waitForSelector('button[aria-label^="Configure parameters for step"][aria-expanded="true"]');
    await page.waitForSelector('[id^="step-"][id$="-targetFormat"]');
    console.log('[E2E] /workflows step builder & per-step parameter editor verified');

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors: ${pageErrors.join(' | ')}`);
    }
    if (cspViolations.length > 0) {
      throw new Error(`CSP violations detected: ${cspViolations.join(' | ')}`);
    }
  } finally {
    await browser.close();
  }
} finally {
  if (server.pid) {
    try {
      if (process.platform === 'win32') {
        execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: 'ignore' });
      } else {
        server.kill('SIGTERM');
      }
    } catch {}
  }
  try {
    fs.unlinkSync(tmpPdf);
  } catch {}
  try {
    fs.unlinkSync(tmpCsv);
  } catch {}
}
