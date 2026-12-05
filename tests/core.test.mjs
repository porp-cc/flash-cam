import test from 'node:test';
import assert from 'node:assert/strict';
import {activeIds, catalog, entryCamera, entrySlot, legacyRegions, listEntries, normalize, parseRegions, position, renameGroup, roi, roiSourceKey, selectList, visibleLists, zoomKey} from '../site/model.js';
import {freshness, parseStamp, retryAt} from '../site/time.js';
import worker, {allowedSource, OcrBackup} from '../worker/index.js';
import {frameIssue} from '../site/view.js';
import {backupKeys, decryptProfiles, encryptProfiles, mergeProfileChanges, newPairingCode} from '../site/ocr-sync.js';

test('defaults, v3 migration, deduplication, rename and JSON round trip', () => {
  assert.deepEqual(Object.keys(normalize().groups), ['去', '回']);
  assert.equal(normalize().interval, 60);
  const s = normalize({groups: {'去|北': ['camera', 'camera'], 回: ['camera', 'second']}, tab: '去|北', cols: 3, zoom: {'去|北|camera': {z: 3, x: .4, y: -.2}}, custom: {}});
  assert.equal(s.zoom[zoomKey('去|北', 'camera')].z, 3);
  assert.ok(renameGroup(s, '去|北', '北'));
  assert.equal(s.tab, '北');
  selectList(s, '全部');
  assert.deepEqual(activeIds(s, new Map([['camera', {id:'camera'}], ['second', {id:'second'}]])), ['camera', 'second']);
  assert.deepEqual(normalize(JSON.parse(JSON.stringify(s))), s);
  assert.throws(() => normalize({schema: 5, groups: {}}));
  assert.deepEqual(position({z: 10, x: 6, y: -6}), {z: 8, x: 3.5, y: -3.5});
  assert.deepEqual(roi([5, 10, 90, 15]), [5, 10, 90, 15]);
  assert.equal(roi([5, 0, 96, 15]), null);
});

test('embedded dates, real calendar validation and Singapore time', () => {
  const expected = Date.parse('2026-12-04T08:45:00Z');
  for (const value of ['04/12/2026 16:45', '2026-12-04T16:45:00', '04.12.2026 4:45 PM', '12/04/2026', '04-12-2026 Fri 16:45', '04 Dec 2026 16:45', 'Dec 04, 2026 16:45']) {
    assert.equal(parseStamp(value), value === '12/04/2026' ? null : expected, value);
  }
  assert.equal(parseStamp('12/24/2026 19:10'), Date.parse('2026-12-24T11:10:00Z'));
  assert.equal(parseStamp('29/02/2025 16:45'), null);
  assert.equal(parseStamp('31/04/2026 16:45'), null);
  assert.equal(parseStamp('04/12/2026 00:61'), null);
  assert.equal(parseStamp('04/12/2026 16:45:99'), null);
  assert.equal(parseStamp('01/01/2026 00:01'), Date.parse('2025-12-31T16:01:00Z'));
  assert.deepEqual([59, 300, 301, 600, 601].map(seconds => freshness(0, seconds * 1000).level), ['fresh', 'fresh', 'late', 'late', 'old']);
  assert.equal(freshness(0, 59000).label, '刚刚');
  assert.equal(freshness(120000, 0).label, '时间戳异常');
  assert.deepEqual([90, 1800, 1801, 3599, 3600, 90000].map(seconds => freshness(0, seconds * 1000).label), ['1 分钟前', '30 分钟前', '超过30分钟', '超过30分钟', '旧图', '旧图']);
  assert.equal(retryAt('120', 1000), 121000);
  assert.equal(retryAt('Fri, 04 Dec 2026 08:45:00 GMT', 1000), expected);
});

test('Worker rejects unmatched origins, hosts, URLs, and rate limited requests', async () => {
  const source = 'https://images.data.gov.sg/api/traffic-images/2026/12/frame.jpg';
  const origins = 'https://porp-cc.github.io';
  const allowed = {'images.data.gov.sg': ['/api/traffic-images/']};
  assert.equal(allowedSource(source, allowed).href, source);
  for (const value of [source + '?a=b', source.replace('https:', 'http:'), source.replace('images.data.gov.sg', 'images.data.gov.sg.example'), source.replace('/2026/', '/%2F2026/'), source.replace('://', '://person:password@'), source.replace('/api/traffic-images/', '/other/')]) {
    assert.equal(allowedSource(value, allowed), null);
  }
  const env = {ALLOWED_ORIGINS: origins, ALLOWED_SOURCES: JSON.stringify(allowed), RATE_LIMITER: {limit: async () => ({success: false})}};
  const url = 'https://test.workers.dev/?url=' + encodeURIComponent(source);
  assert.equal((await worker.fetch(new Request(url), env, {})).status, 403);
  assert.equal((await worker.fetch(new Request(url + 'x', {headers: {Origin: origins}}), env, {})).status, 403);
  const limited = await worker.fetch(new Request(url, {headers: {Origin: origins}}), env, {});
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  assert.equal(limited.headers.get('Access-Control-Allow-Origin'), origins);
  env.RATE_LIMITER.limit = async () => ({success: true});
  const preflight = await worker.fetch(new Request(url, {method: 'OPTIONS', headers: {Origin: origins, 'Access-Control-Request-Method': 'GET'}}), env, {});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'GET, OPTIONS');
});


test('all available sources, single-list tabs and independently named duplicate entries', () => {
  const copy = {id: 'one', slot: 'copy:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'};
  const settings = normalize({groups: {去: ['one', copy], 回: ['one', 'retired']}, tab: '去', zoom: {}, custom: {}});
  const cameras = new Map([
    ['one', {id: 'one'}], ['new', {id: 'new'}], ['retired', {id: 'retired', unavailable: true}]
  ]);
  assert.deepEqual(listEntries('全部', settings, cameras), ['one','new']);
  assert.deepEqual(listEntries('去', settings, cameras).map(entryCamera), ['one','one']);
  assert.deepEqual(listEntries('去', settings, cameras).map(entrySlot), ['one',copy.slot]);
  selectList(settings, '回');
  assert.deepEqual(visibleLists(settings), ['回']);
  assert.deepEqual(normalize({...settings, selectedLists: ['去', '回'], tab: '去'}).selectedLists, ['去']);
  assert.deepEqual(activeIds(settings,cameras), ['one','retired']);
  selectList(settings, '全部');
  assert.deepEqual(activeIds(settings,cameras), ['one','new']);
  settings.zoom[zoomKey('去', copy.slot)] = {z: 3, x: .5, y: 0};
  assert.equal(renameGroup(settings, '去', '新'), true);
  assert.equal(settings.zoom[zoomKey('新', copy.slot)].z, 3);
});

test('OCR profiles follow a camera source, migrate and survive sharing JSON', () => {
  const camera = {id:'cam', name:'Camera', url:'https://images.example/old.jpg', roi:[0,0,45,10]};
  const options = normalize({groups:{去:['cam'],回:['cam']}, overrides:{cam:{name:'Edited',roi:[10,15,40,20]}}});
  const profiles = new Map();
  const migrated = legacyRegions([camera],options,profiles);
  assert.equal(migrated.length,1);
  delete migrated[0].roi;
  const imported = parseRegions(JSON.parse(JSON.stringify([...profiles])));
  assert.deepEqual(imported.get(roiSourceKey(camera)),[10,15,40,20]);
  assert.deepEqual(catalog([camera],options,imported).get('cam').roi,[10,15,40,20]);
  const updated = {...camera,url:'https://images.example/new.jpg'};
  assert.deepEqual(catalog([updated],options,imported).get('cam').roi,[0,0,45,10]);
});

test('end-to-end encryption and revision-checked private backup on the Worker', async () => {
  const code = newPairingCode();
  const first = await backupKeys(code);
  const second = await backupKeys(code);
  const other = await backupKeys(newPairingCode());
  const old = new Map([['private-camera-profile',[14,26,30,18]]]);
  const payload = await encryptProfiles(first.key, old);
  assert.ok(!JSON.stringify(payload).includes('private-camera-profile'));
  assert.notEqual(first.token, code);
  assert.deepEqual(await decryptProfiles(second.key, payload),old);
  await assert.rejects(() => decryptProfiles(other.key, payload));
  const storage = new Map();
  const env = {
    ALLOWED_ORIGINS:'https://porp-cc.github.io',
    OCR_LIMITER:{limit:async () => ({success:true})},
    OCR_BACKUPS:{
      idFromName:name => name,
      get:name => ({fetch:async (url,options) => {
        if (!storage.has(name)) storage.set(name,new Map());
        const record = storage.get(name);
        const db = {get:key => record.get(key), put:(key,value) => record.set(key,value), delete:key => record.delete(key), transaction:fn => fn()};
        return new OcrBackup({storage:db}).fetch(new Request(url, options));
      }})
    }
  };
  const end = 'https://test.workers.dev/ocr-backup';
  const origin = env.ALLOWED_ORIGINS;
  const call = (method, access = first.token, extra = {}, body, requestOrigin = origin) => worker.fetch(new Request(end, {method,
    headers:{Origin:requestOrigin,...(access ? {Authorization:'Bearer ' + access} : {}),...extra},body}),env,{});
  assert.equal((await call('GET','','')).status,401);
  assert.equal((await call('GET',first.token,{},undefined,'https://invalid.example')).status,403);
  const preflight = await call('OPTIONS','','');
  assert.equal(preflight.status,400);
  const cors = await call('OPTIONS','',{'Access-Control-Request-Method':'PUT','Access-Control-Request-Headers':'authorization, content-type, if-match'});
  assert.equal(cors.status,204);
  assert.equal(cors.headers.get('Access-Control-Allow-Origin'),origin);
  const headers = {'Content-Type':'application/json','If-None-Match':'*'};
  const created = await call('PUT',first.token,headers,JSON.stringify(payload));
  assert.equal(created.status,204);
  const rev = created.headers.get('ETag');
  assert.equal((await call('GET',other.token)).status,404);
  const loaded = await call('GET',second.token);
  assert.equal(loaded.status,200);
  assert.match(loaded.headers.get('Cache-Control'),/no-store/);
  assert.deepEqual(await decryptProfiles(second.key,await loaded.json()),old);
  assert.equal((await call('PUT',first.token,headers,JSON.stringify(payload))).status,412);
  const merged = mergeProfileChanges(new Map([['another-camera',null],...old]),old,new Map([['private-camera-profile',{mode:'last-modified',roi:null}]]));
  const updated = await encryptProfiles(first.key,merged);
  assert.equal((await call('PUT',first.token,{'Content-Type':'application/json','If-Match':rev},JSON.stringify(updated))).status,204);
  assert.equal((await call('PUT',first.token,{'Content-Type':'application/json','If-Match':rev},JSON.stringify(payload))).status,412);
  assert.equal((await call('DELETE',first.token)).status,204);
  assert.equal((await call('GET',second.token)).status,404);
});

test('a marked camera uses upstream metadata and preserves its visual OCR region', () => {
  const camera = {id:'cam',name:'Camera',url:'https://images.example/frame.jpg'};
  const profile = {mode:'last-modified',roi:[0,0,65,10]};
  const parsed = parseRegions([[roiSourceKey(camera),profile]]);
  const adjusted = catalog([camera],normalize(),parsed).get('cam');
  assert.equal(adjusted.useLastModified,true);
  assert.deepEqual(adjusted.roi,[0,0,65,10]);
});

test('timestamp warnings explain a future stamp, with silence for a marked source', () => {
  const future = {stamp: Date.now() + 120000, camera:{}};
  assert.equal(frameIssue(future).label,'時間戳異常');
  assert.match(frameIssue(future).detail,/快超過 1 分鐘/);
  assert.equal(frameIssue({ocrError:'时间戳解析失败',camera:{useLastModified:true}}),null);
});

test('camera clocks survive common OCR misreads', async () => {
  const {parseStamp} = await import('../site/time.js');
  const at = (y, mo, d, h, mi, se = 0) => Date.UTC(y, mo - 1, d, h, mi, se) - 8 * 3600000;
  assert.equal(parseStamp('04-12-2026 Fri 20:21:20 Toe'), at(2026, 12, 4, 20, 21, 20));
  assert.equal(parseStamp('04-12-2026Tri 20:21:20 - 7 el'), at(2026, 12, 4, 20, 21, 20));
  assert.equal(parseStamp('04-12-2026 Fr1 20:10:55'), at(2026, 12, 4, 20, 10, 55));
  assert.equal(parseStamp('oll 04/12/2026 20:21'), at(2026, 12, 4, 20, 21));
  assert.equal(parseStamp('04 12 2026 Fri 20 14 22'), at(2026, 12, 4, 20, 14, 22));
  for (const noise of ['fl, je RD Cal ae', 'So', '12-2085 Fr 20:19:20']) assert.equal(parseStamp(noise), null);
});

test('a shared layout merges in without replacing the user\'s lists', async () => {
  const {mergeShared, shareSummary, normalize, zoomKey} = await import('../site/model.js');
  const copy = {id: 'b', slot: 'copy:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'};
  const mine = normalize({schema: 4, groups: {去: ['a'], 回: ['c']}, labels: {[zoomKey('去', 'a')]: '我的'}, zoom: {}, custom: {}});
  const shared = normalize({schema: 4, groups: {去: ['b', copy], 週末: ['a']}, labels: {[zoomKey('去', copy.slot)]: '局部', [zoomKey('週末', 'a')]: '橋'},
    zoom: {[zoomKey('去', 'b')]: {z: 2, x: .1, y: 0}}, custom: {}});
  const merged = mergeShared(mine, shared);
  assert.deepEqual(Object.keys(merged.groups), ['去', '回', '去（分享）', '週末']);
  assert.deepEqual(merged.groups['去'], ['a']);
  assert.deepEqual(merged.groups['去（分享）'], ['b', copy]);
  assert.equal(merged.labels[zoomKey('去', 'a')], '我的');
  assert.equal(merged.labels[zoomKey('去（分享）', copy.slot)], '局部');
  assert.equal(merged.labels[zoomKey('週末', 'a')], '橋');
  assert.equal(merged.zoom[zoomKey('去（分享）', 'b')].z, 2);
  // Merging the same share twice does not create another copy of an identical list.
  assert.deepEqual(Object.keys(mergeShared(merged, shared).groups), ['去', '回', '去（分享）', '週末', '去（分享 2）']);
  assert.deepEqual(Object.keys(mergeShared(mine, mine).groups), ['去', '回']);
  assert.deepEqual(shareSummary(shared), {lists: [{name: '去', count: 2}, {name: '週末', count: 1}], copies: 1, names: 2, sources: 0});
});

test('a full clock time near now stands in for a garbled date', async () => {
  const {parseClockNear} = await import('../site/time.js');
  const now = Date.UTC(2026, 11, 5, 5, 45, 0); // 13:45 in Singapore
  assert.equal(parseClockNear('0-51252026 Sat 13:41:13 F', now), Date.UTC(2026, 11, 5, 5, 41, 13));
  assert.equal(parseClockNear('2 626 Sat 3:25:14', now), null);
  assert.equal(parseClockNear('xx 12:41:13', now), null);
  assert.equal(parseClockNear('xx 23:58:00', Date.UTC(2026, 11, 5, 16, 1, 0)), Date.UTC(2026, 11, 5, 15, 58, 0));
});
