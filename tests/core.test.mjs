import test from 'node:test';
import assert from 'node:assert/strict';
import {activeIds, catalog, entryCamera, entrySlot, legacyRegions, listEntries, normalize, parseRegions, position, renameGroup, roi, roiSourceKey, toggleList, visibleLists, zoomKey} from '../site/model.js';
import {freshness, parseStamp, retryAt} from '../site/time.js';
import worker, {allowedSource} from '../worker/index.js';

test('defaults, v3 migration, deduplication, rename and JSON round trip', () => {
  assert.deepEqual(Object.keys(normalize().groups), ['去', '回']);
  assert.equal(normalize().interval, 60);
  const s = normalize({groups: {'去|北': ['camera', 'camera'], 回: ['camera', 'second']}, tab: '去|北', cols: 3, zoom: {'去|北|camera': {z: 3, x: .4, y: -.2}}, custom: {}});
  assert.equal(s.zoom[zoomKey('去|北', 'camera')].z, 3);
  assert.ok(renameGroup(s, '去|北', '北'));
  assert.equal(s.tab, '北');
  toggleList(s, '全部');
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


test('all available sources, multiselect and independently named duplicate entries', () => {
  const copy = {id: 'one', slot: 'copy:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'};
  const settings = normalize({groups: {去: ['one', copy], 回: ['one', 'retired']}, tab: '去', zoom: {}, custom: {}});
  const cameras = new Map([
    ['one', {id: 'one'}], ['new', {id: 'new'}], ['retired', {id: 'retired', unavailable: true}]
  ]);
  assert.deepEqual(listEntries('全部', settings, cameras), ['one','new']);
  assert.deepEqual(listEntries('去', settings, cameras).map(entryCamera), ['one','one']);
  assert.deepEqual(listEntries('去', settings, cameras).map(entrySlot), ['one',copy.slot]);
  toggleList(settings, '回');
  assert.deepEqual(visibleLists(settings), ['去','回']);
  assert.deepEqual(activeIds(settings,cameras), ['one','retired']);
  toggleList(settings, '全部');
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
