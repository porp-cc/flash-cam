
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const require = createRequire(import.meta.url);
const {chromium, devices} = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const profile = await mkdtemp(join(tmpdir(), 'checkpoint-test-'));
const primary = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROME_BIN, headless: true, args: ['--no-sandbox'], viewport: {width: 1440, height: 900}, acceptDownloads: true
});
const browser = primary.browser();
const base = process.env.CHECKPOINT_URL || 'http://127.0.0.1:8765/flash-cam/';
const archive = process.env.CCTV_FIXTURES;
const context = primary;
const testBackups = new Map();
const images = ['jb2sgcw', 'sg2jbcw'];
let failure = '';
let requested = 0;

async function registerArchive(ctx) {
  if (!archive) return;
  await ctx.route(/cloudfront\.net\/.*\.jpg|workers\.dev\/\?url=/, async route => {
    let target = new URL(route.request().url());
    // Beat the Jam frames now arrive through the image service; serve the archived photo either way.
    if (target.hostname.endsWith('workers.dev')) target = new URL(target.searchParams.get('url'));
    if (!target.hostname.endsWith('cloudfront.net')) return route.continue();
    const id = target.pathname.slice(1, -4);
    if (images.includes(id)) requested++;
    if (failure && id === 'jb2sgcw') {
      await route.fulfill({status: Number(failure), headers: {'access-control-allow-origin': '*', 'access-control-expose-headers': 'Retry-After', 'retry-after': '240'}});
      return;
    }
    try {
      await route.fulfill({status: 200, headers: {'access-control-allow-origin': '*', 'last-modified': 'Fri, 04 Dec 2026 08:55:19 GMT'}, contentType: 'image/jpeg', body: await readFile(join(archive, id + '.jpg'))});
    } catch {
      await route.fulfill({status: 404});
    }
  });
}
async function connectTestBackup(ctx) {
  const allowed = new URL(base).origin;
  await ctx.route('**/ocr-backup', async route => {
    const req = route.request();
    const method = req.method();
    const token = req.headers().authorization;
    const headers = {'access-control-allow-origin':allowed, 'access-control-allow-headers':'authorization, content-type, if-none-match, if-match',
      'access-control-allow-methods':'GET, PUT, DELETE, OPTIONS','access-control-expose-headers':'etag'};
    if (method === 'OPTIONS') return route.fulfill({status:204,headers});
    const saved = testBackups.get(token);
    if (method === 'GET') return route.fulfill(saved ? {status:200,headers:{...headers,etag:saved.rev},body:saved.body} : {status:404,headers});
    if (method === 'DELETE') { testBackups.delete(token); return route.fulfill({status:204,headers}); }
    const body = req.postData();
    assert.ok(body.includes('"v":1') && !body.includes('jb2sgcw'));
    testBackups.set(token,{rev:'"mock"',body});
    return route.fulfill({status:204,headers:{...headers,etag:'"mock"'}});
  });
}
await registerArchive(context);
const page = await context.newPage();
const unexpected = [];
page.on('pageerror', error => unexpected.push(error.message));
const picture = page.locator('#grid .pic').first();
const img = picture.locator(':scope > img');
const data = tab => tab.evaluate(() => JSON.parse(localStorage.getItem('checkpoint-view')));
const accept = (tab, response) => tab.once('dialog', event => event.accept(response));
const age = page.locator('#grid .age').first();
const transform = () => img.evaluate(element => element.style.transform);
async function pictures(tab, count) {
  await tab.waitForFunction(n => [...document.querySelectorAll('#grid article > .pic > img')].filter(img => img.complete && img.naturalWidth > 0).length === n, count, {timeout: 35000});
}
try {
  await page.goto(base);
  assert.deepEqual(await page.locator('#tabs button').allTextContents(), ['全部', '去', '回']);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await page.waitForFunction(() => document.querySelectorAll('#grid article').length >= 13);
  assert.deepEqual([...new Set(await page.locator('#grid .source-tag').allTextContents())].sort(), ['btj','cp']);
  const bsi = page.locator('#grid article').filter({has:page.getByText('JB → SG · BSI',{exact:true})});
  await bsi.waitFor({state:'visible'});
  assert.notEqual(await bsi.locator('.age').textContent(),'图源已停更');
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:new URL(base).origin});
  const cdp = await context.newCDPSession(page);
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, []);
  assert.ok((await cdp.send('Page.getAppManifest')).url.endsWith('/flash-cam/manifest.json'));
  console.log('PASS Chromium manifest and installability at /flash-cam/');
  try {
    const cdpBrowser = await browser.newBrowserCDPSession();
    await cdpBrowser.send('PWA.install', {manifestId: base, installUrlOrBundleUrl: base});
    const installed = await cdpBrowser.send('PWA.getOsAppState', {manifestId: base});
    console.log('PASS Chromium PWA installation', JSON.stringify(installed));
  } catch (error) { console.log('UNVERIFIED native installation:', error.message); }

  await page.locator('#manage').click();
  accept(page, '周末');
  await page.locator('#add').click();
  await page.getByRole('button', {name: '加入 JB → SG · Causeway', exact: true}).click();
  await page.getByRole('button', {name: '加入 SG → JB · Causeway', exact: true}).click();
  // Added sources leave the catalog and appear in the list with a preview.
  assert.equal(await page.getByRole('button', {name: '加入 JB → SG · Causeway', exact: true}).count(), 0);
  assert.equal(await page.locator('#order .order-thumb').count(), 2);
  await page.getByRole('button', {name: 'SG → JB · Causeway 上移', exact: true}).click();
  assert.deepEqual(await page.locator('#order .order-names > span').allTextContents(), ['SG → JB · Causeway', 'JB → SG · Causeway']);
  await page.locator('#order li').first().dragTo(page.locator('#order li').last());
  assert.deepEqual(await page.locator('#order .order-names > span').allTextContents(), ['JB → SG · Causeway', 'SG → JB · Causeway']);
  await page.locator('#group').selectOption('去');
  await page.getByRole('button', {name: '加入 SG → JB · Causeway', exact: true}).click();
  await page.locator('#close').click();
  await page.getByRole('button', {name: '周末', exact: true}).click();
  await pictures(page, 2);
  await page.getByRole('button', {name: '去', exact: true}).click();
  // Tabs switch rather than stack: only 去 is shown and pressed.
  assert.equal(await page.locator('#grid h2').count(), 0);
  assert.equal(await page.locator('#grid article').count(), 1);
  assert.deepEqual(await page.locator('#tabs [aria-pressed=true]').allTextContents(), ['去']);
  await page.getByRole('button', {name: '全部', exact: true}).click();
  assert.equal(await page.locator('#grid article').count(), 13);
  await page.getByRole('button', {name: '周末', exact: true}).click();
  await pictures(page, 2);
  console.log('PASS groups, actual CCTV photos, deduplication and both ordering controls');

  const idle = await transform();
  await picture.dblclick();
  await picture.hover();
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(150);
  assert.equal(await transform(), idle, 'outside edit mode the photo ignores zoom gestures');
  await page.locator('#grid article').first().getByRole('button',{name:'調整縮放和位置',exact:true}).click();
  await picture.dblclick();
  const bounds = await picture.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 70, bounds.y + bounds.height / 2 + 45, {steps: 7});
  await page.mouse.up();
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(200);
  await page.locator('#grid article').first().getByRole('button',{name:'儲存這次調整',exact:true}).click();
  const view = await transform();
  assert.match(view, /scale\(2\.3\)/);
  assert.doesNotMatch(view, /translate\(0%,0%\)/);
  await page.evaluate(() => {
    window.__img = document.querySelector('#grid article > .pic > img');
    const now = Date.now;
    window.__clockShift = 0;
    Date.now = () => now() + window.__clockShift;
  });
  await page.evaluate(() => { window.__clockShift = 65000; });
  const response = page.waitForResponse(result => result.url().includes('jb2sgcw.jpg'));
  await page.locator('#refresh').click();
  await response;
  await pictures(page, 2);
  assert.equal(await transform(), view);
  assert.ok(await page.evaluate(() => document.querySelector('#grid article > .pic > img') === window.__img));
  if (archive) {
    failure = '429';
    await page.evaluate(() => { window.__clockShift += 65000; });
    await page.locator('#refresh').click();
    await page.waitForFunction(() => document.querySelector('#grid .image-error').textContent.includes('429'));
    const before = requested;
    await page.evaluate(() => { window.__clockShift += 65000; });
    await page.locator('#refresh').click();
    await page.waitForTimeout(400);
    assert.ok(requested - before <= 1);
    failure = '403';
    await page.evaluate(() => { window.__clockShift += 300000; });
    await page.locator('#refresh').click();
    await page.waitForFunction(() => document.querySelector('#grid .image-error').textContent.includes('已停止请求'));
    assert.equal(await transform(), view);
    await pictures(page, 2);
    failure = '';
    console.log('PASS 429 retains old frame; 403 stops and retains old frame');
  }
  await page.locator('#grid article').first().getByRole('button',{name:'調整縮放和位置',exact:true}).click();
  await picture.dblclick();
  assert.match(await transform(), /scale\(1\)/);
  await page.locator('#grid article').first().getByRole('button',{name:'儲存這次調整',exact:true}).click();
  await page.reload();
  await pictures(page, 2);
  await page.locator('#grid article').first().getByRole('button',{name:'調整縮放和位置',exact:true}).click();
  await picture.dblclick();
  await page.locator('#grid article').first().getByRole('button',{name:'儲存這次調整',exact:true}).click();
  assert.equal(await transform(), view);
  // Fullscreen is for looking: it opens at 100% and moving around there keeps the saved framing.
  await page.getByRole('button', {name: '全屏预览'}).first().click();
  assert.match(await page.locator('#full .pic img').evaluate(el => el.style.transform), /scale\(1\)/);
  await page.locator('#full .pic').dblclick();
  await page.locator('#full .pic').hover();
  await page.mouse.wheel(0, -100);
  assert.doesNotMatch(await page.locator('#full .pic img').evaluate(el => el.style.transform), /scale\(1\)/);
  await page.locator('#exit').click();
  assert.equal(await transform(), view);
  // A trackpad pinch (ctrl+wheel) on a main-page card only peeks; 還原 returns to the saved framing.
  const savedZoom = JSON.stringify((await data(page)).zoom);
  await picture.hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  assert.notEqual(await transform(), view);
  assert.equal(JSON.stringify((await data(page)).zoom), savedZoom);
  await page.locator('#grid article').first().getByRole('button',{name:'回到已儲存的畫面',exact:true}).click();
  assert.equal(await transform(), view);
  await page.getByRole('button', {name: '全屏预览'}).first().click();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#full-name').textContent(), 'SG → JB · Causeway');
  await page.keyboard.press('Escape');
  console.log('PASS stable refresh, edit-mode zoom persistence, view-only fullscreen from 100%, peek zoom with 還原, and navigation');

  await page.locator('#manage').click();
  accept(page, '出发');
  await page.locator('#rename').click();
  await page.evaluate(() => { const create = URL.createObjectURL.bind(URL); URL.createObjectURL = blob => { if (blob.type === 'application/json') window.__exportedSettings = blob.text(); return create(blob); }; });
  await page.locator('#export').click();
  await page.locator('#export-copy').click();
  await page.locator('#transfer-status').getByText('完整設定已複製到剪貼簿。',{exact:true}).waitFor({state:'visible'});
  const clipboardSettings = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  assert.deepEqual(clipboardSettings.groups['出发'],images);
  const downloading = page.waitForEvent('download');
  await page.locator('#export-file').click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), 'checkpoint-settings.json');
  const exported = JSON.parse(await page.evaluate(() => window.__exportedSettings));
  assert.deepEqual(exported.groups['出发'], images);
  await page.locator('#transfer-close').click();
  accept(page);
  await page.locator('#remove').click();
  assert.equal((await data(page)).groups['出发'], undefined);
  await page.locator('#import').click();
  accept(page);
  await page.locator('#file').setInputFiles({name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported))});
  await page.locator('#settings-transfer').waitFor({state:'hidden'});
  assert.deepEqual((await data(page)).groups['出发'],images);
  accept(page);
  await page.locator('#remove').click();
  assert.equal((await data(page)).groups['出发'],undefined);
  await page.locator('#import').click();
  await page.locator('#import-paste').click();
  await page.locator('#transfer-status').getByText('已貼上，請按「套用貼上的設定」。',{exact:true}).waitFor({state:'visible'});
  accept(page);
  await page.locator('#import-apply').click();
  await page.locator('#settings-transfer').waitFor({state:'hidden'});
  assert.deepEqual((await data(page)).groups['出发'],images);
  await page.locator('#export').click();
  await page.locator('#export-share').click();
  await page.locator('#transfer-status').getByText(/^分享連結已複製/).waitFor({state:'visible'});
  const shareLink = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(shareLink, /#share=[A-Za-z0-9_-]+$/);
  await page.locator('#transfer-close').click();
  const workerBefore = (await data(page)).worker;
  accept(page);
  await page.locator('#remove').click();
  assert.equal((await data(page)).groups['出发'],undefined);
  await page.goto('about:blank');
  await page.goto(shareLink);
  // A share link opens a summary with merge or replace; nothing changes until one is picked.
  await page.locator('#share-in').waitFor({state:'visible'});
  assert.equal(await page.evaluate(() => location.hash), '');
  assert.ok((await page.locator('#share-in-summary').textContent()).includes('出发：2 張圖'));
  await page.locator('#share-replace').click();
  await page.locator('#share-in').waitFor({state:'hidden'});
  assert.deepEqual((await data(page)).groups['出发'],images);
  assert.equal((await data(page)).worker, workerBefore);
  const listsBefore = Object.keys((await data(page)).groups);
  await page.goto('about:blank');
  await page.goto(shareLink);
  await page.locator('#share-in').waitFor({state:'visible'});
  await page.locator('#share-merge').click();
  await page.locator('#share-in').waitFor({state:'hidden'});
  assert.deepEqual(Object.keys((await data(page)).groups), listsBefore, 'merging an identical share adds nothing');
  // Header share: a plain link by default, so it opens wherever it is pasted.
  await page.locator('#share').click();
  await page.locator('#share-out').waitFor({state:'visible'});
  await page.locator('#share-copy').click();
  await page.locator('#toast').getByText(/^連結已複製/).waitFor({state:'visible'});
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^https?:\/\/[^\s]+#share=[A-Za-z0-9_-]+$/);
  await page.locator('#share').click();
  await page.locator('#share-describe').check();
  await page.locator('#share-copy').click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^Checkpoint View 設定：.+\r?\nhttps?:\/\/\S+#share=[A-Za-z0-9_-]+$/);
  await page.locator('#manage').click();
  assert.match(await page.locator('#app-version').textContent(), /^v\d+\.\d+\.\d+$/);
  await page.locator('#close').click();
  console.log('PASS complete settings file export/import, clipboard copy/paste, share link merge/replace, header share options and version');

  await page.locator('#manage').click();
  await page.getByRole('button', {name: '圖源設定 JB → SG · Causeway', exact: true}).click();
  const roiFrame = page.locator('#roi-stage');
  await roiFrame.waitFor({state:'visible'});
  const rect = await roiFrame.boundingBox();
  await page.mouse.move(rect.x + rect.width * .25, rect.y + rect.height * .15);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * .75, rect.y + rect.height * .45, {steps:6});
  await page.mouse.up();
  assert.equal(await page.locator('#roi-box').isVisible(), true);
  await page.locator('#camera-form button').last().click();
  await page.locator('#editor').waitFor({state:'hidden'});
  assert.equal((await data(page)).overrides.jb2sgcw?.roi, undefined);
  await page.locator('#ocr-sharing summary').click();
  const share = page.locator('#ocr-json');
  await page.waitForFunction(() => document.querySelector('#ocr-json').value.includes('checkpoint-view-ocr'));
  const regionJson = JSON.parse(await share.inputValue());
  const [profileKey, area] = regionJson.regions.find(([key]) => key.includes('jb2sgcw'));
  assert.ok(area.every((value, i) => Math.abs(value - [25,15,50,30][i]) < 2));
  await share.fill(JSON.stringify({...regionJson, regions:[[profileKey, [15,10,25,10]]]}));
  await page.locator('#ocr-paste').click();
  await page.waitForFunction(() => document.querySelector('#ocr-share-status').textContent.includes('已套用 1 個圖源'));
  await page.getByRole('button', {name: '圖源設定 JB → SG · Causeway', exact:true}).click();
  await page.locator('#roi-fields summary').click();
  assert.equal(await page.locator('#roi-x').inputValue(),'15');
  await page.locator('#editor-close').click();
  await page.getByRole('button', {name: '加副本 JB → SG · Causeway', exact: true}).click();
  assert.equal((await data(page)).groups['出发'].length, 3);
  await page.locator('#close').click();
  assert.equal(await page.locator('#grid article').count(), 3);
  assert.notEqual(await page.locator('#grid article > .pic > img').first().evaluate(el=>el.style.transform), await page.locator('#grid article > .pic > img').nth(1).evaluate(el=>el.style.transform));
  const photo = page.locator('#grid article').first();
  const duplicate = page.locator('#grid article').nth(1);
  // Settings is where a copy is framed and named.
  await page.locator('#manage').click();
  await page.getByRole('button',{name:'調整預覽畫面 JB → SG · Causeway · 副本 2',exact:true}).click();
  await page.locator('#adjust').waitFor({state:'visible'});
  await page.locator('#adjust .pic').hover();
  await page.mouse.wheel(0, -100);
  await page.locator('#adjust-save').click();
  assert.equal(await page.locator('#settings').isVisible(), true);
  assert.match(await duplicate.locator('.pic img').evaluate(el => el.style.transform), /scale\(1\.15\)/);
  // 取消 leaves the saved framing alone.
  await page.getByRole('button',{name:'調整預覽畫面 JB → SG · Causeway · 副本 2',exact:true}).click();
  await page.locator('#adjust .pic').hover();
  await page.mouse.wheel(0, -100);
  await page.locator('#adjust-cancel').click();
  assert.match(await duplicate.locator('.pic img').evaluate(el => el.style.transform), /scale\(1\.15\)/);
  await page.getByRole('button',{name:'為這張圖命名 JB → SG · Causeway · 副本 2',exact:true}).click();
  await page.locator('#rename-image-label').fill('局部放大');
  await page.getByRole('button',{name:'儲存名稱',exact:true}).click();
  await page.locator('#close').click();
  assert.equal(await duplicate.locator('.card-name').textContent(),'局部放大');
  assert.equal(await photo.locator('.card-name').textContent(),'JB → SG · Causeway');
  await page.locator('#manage').click();
  await page.getByRole('button', {name: '移除 局部放大 · 副本 2', exact:true}).click();
  await page.locator('#close').click();
  console.log('PASS visual ROI, pasted OCR profile, two independent copies framed (save/cancel) and named from Settings');
  if (archive) {
    await page.locator('#manage').click();
    await page.locator('#interval').selectOption('0');
    await page.locator('#close').click();
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 65000; });
    const before = requested;
    const response = page.waitForResponse(result => result.url().includes('jb2sgcw.jpg'));
    await page.getByRole('button',{name:'刷新 JB → SG · Causeway',exact:true}).click();
    await response;
    await page.waitForTimeout(300);
    assert.equal(requested - before, 1);
    console.log('PASS single-camera refresh only requests its source');
    await connectTestBackup(context);
    await page.locator('#manage').click();
    await page.getByRole('button', {name:'圖源設定 JB → SG · Causeway',exact:true}).click();
    await page.locator('#camera-modified').check();
    await page.locator('#camera-form button').last().click();
    await page.locator('#editor').waitFor({state:'hidden'});
    assert.equal(await page.getByRole('button',{name:'加入 JB → SG · BSI',exact:true}).isEnabled(),true);
    await page.locator('#private-sync summary').click();
    await page.locator('#private-create').click();
    await page.locator('#private-show').click();
    const code = await page.locator('#private-pairing-output').inputValue();
    assert.match(code,/^cv1-/);
    await page.locator('#close').click();
    assert.match(await photo.locator('.age').textContent(),/^來源更新/);
    const secondDevice = await browser.newContext({...devices['Pixel 7']});
    await registerArchive(secondDevice);
    await connectTestBackup(secondDevice);
    const second = await secondDevice.newPage();
    await second.goto(base);
    await second.locator('#manage').click();
    await second.locator('#private-sync summary').click();
    await second.locator('#private-code').fill(code);
    await second.locator('#private-restore').click();
    await second.locator('#private-status').getByText('已從私人備份載入 OCR 設定。',{exact:true}).waitFor({state:'visible'});
    // On a fresh device Causeway is not in a list yet, so it is edited from the catalog.
    await second.getByRole('button',{name:'编辑 JB → SG · Causeway',exact:true}).click();
    assert.equal(await second.locator('#camera-modified').isChecked(),true);
    await secondDevice.close();
    console.log('PASS separate device pairing, encrypted backup payload, source time and BSI catalog');
  }

  if (!archive) {
    await page.locator('#manage').click();
    await page.locator('#group').selectOption('回');
    await page.locator('#worker-enabled').uncheck();
    await page.getByRole('button', {name: '加入 LTA · Woodlands 2701', exact: true}).click();
    await page.locator('#close').click();
    await page.getByRole('button', {name: '出发', exact: true}).click();
    await page.getByRole('button', {name: '回', exact: true}).click();
    await pictures(page, 1);
    assert.match(await age.textContent(), /刚刚|分钟前|超过30分钟|旧图/);
    // Tapping the time tag shows the camera's own clock time, and tapping again goes back.
    await age.click();
    assert.match(await age.textContent(), /\d{2}:\d{2}:\d{2}/);
    await age.click();
    assert.match(await age.textContent(), /刚刚|分钟前|超过30分钟|旧图/);
    assert.equal((await data(page)).worker, '');
    await context.setOffline(true);
    await page.reload();
    await pictures(page, 1);
    await context.setOffline(false);
    console.log('PASS LTA CORS fallback, Worker-unconfigured display and opaque offline frame');
    await page.getByRole('button', {name: '出发', exact: true}).click();
  }
  if (!archive || process.env.TEST_LOCAL_OCR) {
    await page.waitForFunction(() => [...document.querySelectorAll('#grid .age')].some(item => /UTC\+8$/.test(item.title)), null, {timeout: 45000});
    console.log('PASS genuine image browser OCR', await page.locator('#grid .age').evaluateAll(items => items.map(item => [item.textContent, item.title])));
  }

  const phone = await browser.newContext(devices['Pixel 7']);
  await registerArchive(phone);
  const mobile = await phone.newPage();
  await mobile.addInitScript(value => localStorage.setItem('checkpoint-view', JSON.stringify(value)), {...exported, tab: '出发', selectedLists: ['出发']});
  await mobile.goto(base);
  await pictures(mobile, 2);
  for (const cols of [2, 3, 1]) {
    await mobile.locator('#cols').click();
    assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal((await mobile.locator('#grid').evaluate(grid => getComputedStyle(grid).gridTemplateColumns)).split(' ').length, cols);
    // A card's buttons stay on one row, whatever the column count.
    assert.ok(await mobile.evaluate(() => [...document.querySelectorAll('#grid .info')].every(info =>
      new Set([...info.querySelectorAll('button:not([hidden])')].map(b => Math.round(b.getBoundingClientRect().top))).size <= 1)));
  }
  // A card's refresh button must slide under the sticky header, not over it.
  const onTop = await mobile.evaluate(async () => {
    const button = document.querySelector('#grid .refresh-camera');
    const header = document.querySelector('header');
    document.body.style.paddingBottom = '2000px';
    scrollBy(0, button.getBoundingClientRect().top - header.getBoundingClientRect().bottom + 30);
    await new Promise(resolve => requestAnimationFrame(resolve));
    const box = button.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    scrollTo(0, 0);
    document.body.style.paddingBottom = '';
    return header.contains(hit) ? 'header' : hit?.className || hit?.tagName;
  });
  assert.equal(onTop, 'header');
  await mobile.getByRole('button',{name:'重置缩放'}).first().tap();
  const boundsMobile = await mobile.locator('#grid .pic').first().boundingBox();
  const middle = {x: boundsMobile.x + boundsMobile.width / 2, y: boundsMobile.y + boundsMobile.height / 2};
  const cdpMobile = await phone.newCDPSession(mobile);
  const touch = spread => [{id: 1, x: middle.x - spread, y: middle.y}, {id: 2, x: middle.x + spread, y: middle.y}];
  await mobile.locator('#grid article').first().getByRole('button',{name:'調整縮放和位置',exact:true}).tap();
  await cdpMobile.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: touch(8)});
  await cdpMobile.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: touch(25)});
  await cdpMobile.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
  await mobile.waitForFunction(() => document.querySelector('#grid .pic').dataset.zoomed === 'true');
  await mobile.locator('#grid article').first().getByRole('button',{name:'儲存這次調整',exact:true}).tap();
  // Two fingers on a main-page card peek: the photo zooms but the saved framing stays; 還原 undoes it.
  const peekPic = mobile.locator('#grid .pic').nth(1);
  const peekSaved = JSON.stringify((await data(mobile)).zoom);
  const peekBox = await peekPic.boundingBox();
  const peekMiddle = {x: peekBox.x + peekBox.width / 2, y: peekBox.y + peekBox.height / 2};
  const pinch = spread => [{id: 1, x: peekMiddle.x - spread, y: peekMiddle.y}, {id: 2, x: peekMiddle.x + spread, y: peekMiddle.y}];
  await cdpMobile.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: pinch(8)});
  await cdpMobile.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: pinch(25)});
  await cdpMobile.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
  await mobile.waitForFunction(() => document.querySelectorAll('#grid .pic')[1].dataset.zoomed === 'true');
  assert.equal(JSON.stringify((await data(mobile)).zoom), peekSaved);
  await mobile.locator('#grid article').nth(1).getByRole('button',{name:'回到已儲存的畫面',exact:true}).tap();
  await mobile.waitForFunction(() => document.querySelectorAll('#grid .pic')[1].dataset.zoomed === 'false');
  await mobile.getByRole('button', {name:'全部',exact:true}).tap();
  const scrollPic = mobile.locator('#grid .pic').nth(1);
  const scrollCard = mobile.locator('#grid article').nth(1);
  await scrollCard.getByRole('button',{name:'調整縮放和位置',exact:true}).tap();
  await scrollPic.dblclick();
  assert.equal(await scrollPic.getAttribute('data-zoomed'), 'true');
  // In edit mode one finger moves the photo, not the page.
  const editBox = await scrollPic.boundingBox();
  const editStart = await scrollPic.locator('img').evaluate(el => el.style.transform);
  const ex = editBox.x + editBox.width * .5, ey = editBox.y + editBox.height * .6;
  await cdpMobile.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{id:1,x:ex,y:ey}]});
  for (let distance = 10; distance <= 60; distance += 10) {
    await cdpMobile.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{id:1,x:ex,y:ey-distance}]});
    await mobile.waitForTimeout(15);
  }
  await cdpMobile.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  assert.notEqual(await scrollPic.locator('img').evaluate(el => el.style.transform), editStart);
  assert.ok(await mobile.evaluate(() => scrollY < 5), 'edit mode must not scroll the page');
  await scrollCard.getByRole('button',{name:'儲存這次調整',exact:true}).tap();
  const scrollBox = await scrollPic.boundingBox();
  const x = scrollBox.x + scrollBox.width * .5;
  const y = scrollBox.y + scrollBox.height * .8;
  await cdpMobile.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{id:1,x,y}]});
  for (let distance = 15; distance <= 180; distance += 15) {
    await cdpMobile.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{id:1,x,y:y-distance}]});
    await mobile.waitForTimeout(15);
  }
  await cdpMobile.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  await mobile.waitForFunction(() => scrollY > 70);
  // Native fling may keep moving after touchend. Test a new gesture after the page settles.
  await mobile.waitForTimeout(500);
  await mobile.evaluate(() => scrollTo(0,0));
  await mobile.waitForFunction(() => scrollY === 0);
  await mobile.waitForTimeout(100);
  const pullPic = await mobile.locator('#grid .pic').first().boundingBox();
  const px = pullPic.x + pullPic.width / 2;
  const py = pullPic.y + 32;
  await cdpMobile.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{id:1,x:px,y:py}]});
  for (let distance = 12; distance <= 144; distance += 12) {
    await cdpMobile.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{id:1,x:px,y:py+distance}]});
    await mobile.waitForTimeout(15);
  }
  await mobile.waitForFunction(() => document.querySelector('#pull-refresh').textContent === '鬆手刷新');
  await cdpMobile.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  await mobile.locator('#pull-refresh').waitFor({state:'hidden'});
  await phone.close();
  console.log('PASS pull-to-refresh gesture from the top');
  console.log('PASS mobile 1/2/3 columns, edit-mode pinch and drag, two-finger peek with 還原, and native single-finger scrolling outside edit mode');

  if (process.env.TEST_PWA_UPDATE) {
    const path = new URL('../site/sw.js', import.meta.url);
    const original = await readFile(path, 'utf8');
    try {
      await writeFile(path, original.replace("const VERSION = '0.6.15';", "const VERSION = '0.6.16-test';"));
      await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
      await page.waitForFunction(async () => {
        const keys = await caches.keys();
        return keys.some(key => key.includes('checkpoint-shell-0.6.16-test')) && !keys.some(key => key.includes('checkpoint-shell-0.6.15'));
      });
      assert.ok((await data(page)).groups['出发']);
      console.log('PASS service worker updates and clears older shell without erasing lists');
    } finally { await writeFile(path, original); }
  }
  // A preset shortcut opens its own session and loads straight away, with no prompt; the
  // device's own lists stay as they were.
  const own = await page.evaluate(() => localStorage.getItem('checkpoint-view'));
  // An app tab of the same session already open elsewhere takes the preset over instead of
  // saving its old lists back.
  const older = await context.newPage();
  await older.goto(new URL('?profile=commute', base).href);
  await page.goto(new URL('commute/', base).href);
  const sessionKey = 'checkpoint-view@commute';
  await page.waitForFunction(key => location.hash === '' && location.search === '?profile=commute' &&
    JSON.parse(localStorage.getItem(key) || '{}').groups?.['去']?.length === 6, sessionKey);
  assert.equal(await page.locator('#share-in').isVisible(), false);
  assert.deepEqual(await page.locator('#tabs [aria-pressed=true]').allTextContents(), ['去']);
  assert.equal(await page.locator('#profile-tag').textContent(), 'commute');
  assert.equal(await page.evaluate(() => localStorage.getItem('checkpoint-view')), own);
  await older.waitForFunction(() => [...document.querySelectorAll('#tabs button')].some(b => b.textContent === '去'));
  await older.getByRole('button', {name: '回', exact: true}).click();
  assert.equal(JSON.parse(await page.evaluate(key => localStorage.getItem(key), sessionKey)).groups['去'].length, 6);
  await older.close();
  // A later visit keeps the session's own changes; 重設為預設 brings the preset back.
  // (Edited from a page without the app, which would otherwise save its own copy on the way out.)
  await page.goto(new URL('version.js', base).href);
  await page.evaluate(key => { const v = JSON.parse(localStorage.getItem(key)); v.groups['去'] = v.groups['去'].slice(0, 2); localStorage.setItem(key, JSON.stringify(v)); }, sessionKey);
  await page.goto(new URL('commute/', base).href);
  await page.waitForFunction(() => location.hash === '' && location.search === '?profile=commute');
  await page.waitForFunction(() => document.querySelectorAll('#grid article').length > 0);
  assert.equal(JSON.parse(await page.evaluate(key => localStorage.getItem(key), sessionKey)).groups['去'].length, 2);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#manage').click();
  await page.locator('#profile-reset').click();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).groups['去'].length === 6, sessionKey);
  await page.locator('#close').click();
  console.log('PASS /commute opens its own session without a prompt, keeps later changes, resets on request, and leaves the device lists alone');
  assert.deepEqual(unexpected, []);
} finally { await context.close(); }
