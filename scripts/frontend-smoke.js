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

      if (file === 'git-tracker.html') {
        const git = await page.evaluate(async (hostile) => {
          document.getElementById('searchInput').value = '';
          const seen = [];
          ['openFolder', 'refreshRepo', 'gitFetch', 'gitPush', 'gitPull', 'openGitHub'].forEach((name) => {
            window[name] = (p) => seen.push([name, p]);
          });
          const repo = (over) => ({
            name: 'r', path: '/r', isGitHub: false, remoteUrl: 'git@example.com:a/b.git', gitHubUrl: null,
            currentBranch: 'main', branchStatus: 'Up to date', hasUpstream: true, upstreamGone: false,
            aheadCount: 0, behindCount: 0, workingTreeClean: true, uncommittedChanges: 0, untrackedFiles: 0,
            totalBranches: 1, lastActivity: 'x', lastCommit: null, githubActions: null, gitError: null, ...over,
          });
          const commit = (iso) => ({ hash: 'abcdef12', message: 'm', author: 'a', date: 'd', timestamp: iso });
          reposData = [
            repo({ name: 'clean', path: '/clean', lastCommit: commit('2026-01-01T00:00:00Z') }),
            repo({ name: 'dirty', path: '/dirty', workingTreeClean: false, uncommittedChanges: 3,
              lastCommit: commit('2026-03-01T00:00:00Z') }),
            repo({ name: 'ahead', path: '/ahead', aheadCount: 2, branchStatus: '2 ahead',
              lastCommit: commit('2026-02-01T00:00:00Z') }),
            repo({ name: 'failing', path: '/failing', isGitHub: true, gitHubUrl: 'https://github.com/a/failing',
              githubActions: { status: 'failure', workflowName: 'CI', lastRun: 'Today' } }),
            repo({ name: 'broken', path: '/broken', workingTreeClean: null, hasUpstream: false,
              gitError: 'fatal: detected dubious ownership' }),
            repo({ name: 'local', path: '/local', remoteUrl: null, hasUpstream: false, branchStatus: 'No upstream' }),
            repo({
              name: hostile.name, path: hostile.path, isGitHub: true, gitHubUrl: hostile.gitHubUrl,
              currentBranch: hostile.description, branchStatus: hostile.category, aheadCount: 1, behindCount: 1,
              gitError: null, lastCommit: { hash: hostile.technologies, message: hostile.description,
                author: hostile.name, date: hostile.category, timestamp: 'not-a-date' },
              githubActions: { status: hostile.category, workflowName: hostile.name, lastRun: hostile.technologies },
            }),
          ];
          projectMeta = new Map([[hostile.path, { tags: hostile.tags, technologies: hostile.technologies }]]);
          updateTagOptions();

          const names = () => filteredRepos.map((r) => r.name);
          const pick = (id, value) => { document.getElementById(id).value = value; filterRepos(); return names(); };
          const out = { counts: {}, sorts: {} };
          for (const o of document.getElementById('statusFilter').options) out.counts[o.value] = pick('statusFilter', o.value).length;
          pick('statusFilter', 'all');
          out.local = pick('remoteFilter', 'local');
          pick('remoteFilter', 'all');
          for (const o of document.getElementById('sortSelect').options) out.sorts[o.value] = pick('sortSelect', o.value);
          pick('sortSelect', 'name');
          out.failedShownAsFailed = /Actions Failed/.test(document.getElementById('repos').innerHTML) &&
            !/Actions Passed/.test(document.getElementById('repos').innerHTML);
          out.brokenCard = Array.from(document.querySelectorAll('.repo-card'))
            .find((c) => c.querySelector('.repo-path').textContent === '/broken').textContent;

          document.querySelectorAll('.repo-card button').forEach((el) => el.click());
          document.querySelectorAll('.repo-card *, #stats *, #tagFilter option').forEach((el) =>
            el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
          await new Promise((r) => setTimeout(r, 300));
          out.xss = window.__xss || null;
          out.injected = document.querySelectorAll('#repos img, #repos svg:not(.github-icon), #repos script, #repos b, #tagFilter b').length;
          out.wrongArgs = seen.filter(([n, p]) => n === 'openGitHub'
            ? ![hostile.gitHubUrl, 'https://github.com/a/failing'].includes(p)
            : !['/clean', '/dirty', '/ahead', '/failing', '/broken', '/local', hostile.path].includes(p));
          out.handlerCalls = seen.length;
          resetControls();
          out.afterReset = names().length;
          return out;
        }, HOSTILE);

        const expectCounts = { all: 7, attention: 5, dirty: 1, untracked: 0, ahead: 2, behind: 1, diverged: 1,
          noupstream: 0, synced: 2, actionsfailing: 1, error: 1 };
        for (const [k, n] of Object.entries(expectCounts)) {
          if (git.counts[k] !== n) fail(file, `status filter "${k}" matched ${git.counts[k]}, expected ${n}`);
        }
        if (git.local.join() !== 'local') fail(file, `remote filter "local" matched ${git.local}`);
        const first = (k) => git.sorts[k] && git.sorts[k][0];
        if (first('recent') !== 'dirty') fail(file, `sort "recent" put ${first('recent')} first`);
        if (first('oldest') !== 'clean') fail(file, `sort "oldest" put ${first('oldest')} first`);
        if (first('changes') !== 'dirty') fail(file, `sort "changes" put ${first('changes')} first`);
        if (first('attention') !== 'broken') fail(file, `sort "attention" put ${first('attention')} first`);
        if (!git.failedShownAsFailed) fail(file, 'a failed Actions run is not shown as failed');
        if (!/git failed/.test(git.brokenCard) || /up to date|clean/.test(git.brokenCard)) {
          fail(file, 'a repository git could not read is shown as clean/up to date');
        }
        if (git.xss) fail(file, `XSS payload executed via ${git.xss}`);
        if (git.injected) fail(file, `${git.injected} injected element(s) on the git page`);
        if (!git.handlerCalls) fail(file, 'no inline handlers ran on the git page');
        if (git.wrongArgs.length) fail(file, `handlers received a corrupted value: ${JSON.stringify(git.wrongArgs[0])}`);
        if (git.afterReset !== 7) fail(file, `Clear filters left ${git.afterReset} of 7 repositories showing`);
        console.log(`  git filters/sorts check: ${git.handlerCalls} handlers ran, payload executed: ${git.xss || 'no'}`);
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
