#!/usr/bin/env node
/**
 * Frontend smoke test. Loads the three pages from a RUNNING server (so the
 * shared CSS/JS really load and API calls are same-origin, exactly as a user
 * sees them) and fails on any page error, console error, or failed request.
 * It then renders a deliberately hostile project and proves that none of the
 * markup or inline-handler payloads execute.
 *
 *   BASE_URL=http://localhost:3001 node scripts/frontend-smoke.js
 *
 * Needs `puppeteer` (CI) or `puppeteer-core` plus PUPPETEER_EXECUTABLE_PATH
 * pointing at a local Chrome (handy for running it locally).
 */
const BASE_URL = (process.env.BASE_URL || 'http://localhost:3001').replace(/\/$/, '');

function loadPuppeteer() {
  try {
    return require('puppeteer');
  } catch {
    return require('puppeteer-core');
  }
}

const PAGES = [
  { file: 'project-tracker.html', grid: '#projects' },
  { file: 'claude-tracker.html', grid: '#projects' },
  { file: 'git-tracker.html', grid: '#repos, #projects' },
];

// Every string a scan could surface, loaded with payloads for both the HTML
// parser and the inline-handler JS parser. Any one of them executing sets
// window.__xss.
const HOSTILE = {
  name: '<img src=x onerror="window.__xss=\'name\'">',
  path: "C:\\evil&#39;);window.__xss='path';(&#39;\" onmouseover=\"window.__xss='attr'",
  description: '</div><script>window.__xss="desc"</script>',
  status: 'Development',
  technologies: '<svg onload="window.__xss=\'tech\'">',
  category: '"><img src=x onerror="window.__xss=\'cat\'">',
  tags: ["x&#39;);window.__xss='tag';//", '<b onmouseover="window.__xss=\'tag2\'">t</b>'],
  userTags: [],
  hasReadme: true,
  hasClaude: true,
  hasVenv: true,
  isGitHub: true,
  gitHubUrl: "https://github.com/a/b');window.__xss='url';//",
  lastUpdated: '2026',
  isFavorite: false,
  hidden: false,
};

async function main() {
  const puppeteer = loadPuppeteer();
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  const failures = [];
  const fail = (page, msg) => failures.push(`${page}: ${msg}`);

  try {
    for (const { file, grid } of PAGES) {
      const page = await browser.newPage();
      page.on('pageerror', (e) => fail(file, `uncaught error: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error') fail(file, `console.error: ${m.text()}`);
      });
      page.on('requestfailed', (r) => fail(file, `request failed: ${r.url()}`));
      page.on('response', (r) => {
        if (r.url().startsWith(BASE_URL) && r.status() >= 400) {
          fail(file, `HTTP ${r.status()} for ${r.url()}`);
        }
      });
      // A confirm()/alert() would hang a headless run; none is expected.
      page.on('dialog', async (d) => {
        fail(file, `unexpected dialog: ${d.message()}`);
        await d.dismiss();
      });

      const res = await page.goto(`${BASE_URL}/${file}`, { waitUntil: 'networkidle2' });
      if (!res || res.status() !== 200) fail(file, `page returned HTTP ${res && res.status()}`);

      const basics = await page.evaluate((gridSel) => ({
        sharedLoaded: typeof escapeHtml === 'function' && typeof escapeJsStr === 'function',
        apiBase: typeof API_BASE_URL === 'string' ? API_BASE_URL : null,
        hasGrid: !!document.querySelector(gridSel),
        hasSearch: !!document.querySelector('#searchInput'),
        stylesApplied: getComputedStyle(document.body).fontFamily !== '',
        loaderGone: !document.getElementById('initialLoader') ||
          document.getElementById('initialLoader').classList.contains('loader-hidden'),
      }), grid);
      if (!basics.sharedLoaded) fail(file, 'shared/shared.js did not load');
      if (basics.apiBase !== `${BASE_URL}/api`) fail(file, `unexpected API base ${basics.apiBase}`);
      if (!basics.hasGrid) fail(file, `grid ${grid} missing`);
      if (!basics.hasSearch) fail(file, 'search input missing');
      if (!basics.loaderGone) fail(file, 'initial loader never went away');

      // Search + theme toggle must not throw.
      await page.type('#searchInput', 'zzz-no-match');
      await page.evaluate(() => toggleTheme());

      if (file === 'project-tracker.html') {
        const xss = await page.evaluate(async (hostile) => {
          document.getElementById('searchInput').value = '';
          const seen = [];
          const stub = (name) => { window[name] = (p) => seen.push([name, p]); };
          ['openFolder', 'copyPath', 'launchClaude', 'launchClaudeYOLO', 'activateVenv',
            'viewReadme', 'refreshProject', 'ignoreDirectory', 'toggleFavorite', 'openGitHub'].forEach(stub);
          projectsData = [hostile];
          filterProjects();
          const card = document.querySelector('.project-card');
          if (!card) return { error: 'hostile project did not render' };
          card.querySelectorAll('button, .favorite-star').forEach((el) => {
            el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            el.click();
          });
          card.querySelectorAll('*').forEach((el) =>
            el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
          await new Promise((r) => setTimeout(r, 300)); // let any onerror/onload fire
          return {
            xss: window.__xss || null,
            injectedElements: card.querySelectorAll('img, svg, script, b').length,
            handlerCalls: seen.length,
            wrongArgs: seen.filter(([n, p]) =>
              n === 'openGitHub' ? p !== hostile.gitHubUrl : p !== hostile.path),
          };
        }, HOSTILE);
        if (xss.error) fail(file, xss.error);
        if (xss.xss) fail(file, `XSS payload executed via ${xss.xss}`);
        if (xss.injectedElements) fail(file, `${xss.injectedElements} injected element(s) in the card`);
        if (!xss.handlerCalls) fail(file, 'no inline handlers ran for the hostile card');
        if (xss.wrongArgs && xss.wrongArgs.length) {
          fail(file, `handlers received a corrupted value: ${JSON.stringify(xss.wrongArgs[0])}`);
        }
        console.log(`  hostile-project check: ${xss.handlerCalls} handlers ran, payload executed: ${xss.xss || 'no'}`);
      }

      console.log(`${failures.some((f) => f.startsWith(file)) ? 'FAIL' : 'ok  '} ${file}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }

  if (failures.length) {
    console.error(`\n${failures.length} problem(s):`);
    for (const f of failures) console.error(` - ${f}`);
    process.exit(1);
  }
  console.log('\nFrontend smoke test passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
