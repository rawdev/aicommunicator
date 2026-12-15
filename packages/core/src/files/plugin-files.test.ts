// 플러그인이 만드는 파일(PlanOk.files)의 검사와 JSON 자리(as: "json")의 합치기(draft_3d_shape_files.md 4.2절, 6.3절). 저장과 내려받기의 끝에서
// 끝까지는 tests/e2e/plugin-files.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkPlanFiles, collectTempNames, PLUGIN_FILE_MAX_BYTES, planFileName, replaceFileNames } from './plugin-files.ts';
import { DATA_OPEN, dataBlocks, jsonAssetProblem, jsonMergeText, jsonSpots, mergeCounts, mergedBytes, mergedStream, splitTokens, type MergeSource } from './merge.ts';

const ok = (files: unknown) => {
  const out = checkPlanFiles(files);
  assert.ok(Array.isArray(out), String(out));
  return out;
};
const bad = (files: unknown, pattern: RegExp) => {
  const out = checkPlanFiles(files);
  assert.equal(typeof out, 'string', Array.isArray(out) ? `accepted ${out.length} files` : String(out));
  assert.match(out as string, pattern);
};

test('파일 검사: 받는 모양은 바이트와 sha256 과 .json 으로 맞춘 이름이 붙는다', () => {
  const [a, b, c] = ok([
    { name: '$f1', text: '{"v":[1,2,3]}', fileName: 'shape' },
    { name: '$모양', text: '"한글"', fileName: 'C:\\폴더\\a.json' },
    { name: '$f3', text: '[]', fileName: '' },
  ]);
  assert.equal(a.fileName, 'shape.json');
  assert.equal(a.digest, createHash('sha256').update('{"v":[1,2,3]}').digest('hex'));
  assert.deepEqual(a.bytes, Buffer.from('{"v":[1,2,3]}'));
  assert.equal(b.fileName, 'a.json');
  assert.equal(b.bytes.length, Buffer.byteLength('"한글"'));
  assert.equal(c.fileName, 'output.json');
  assert.equal(planFileName('../../x.txt'), 'x.txt.json');
  assert.deepEqual(ok([]), []);
});

test('파일 검사: 거절하는 것 하나씩', () => {
  bad({}, /must be a list/);
  bad([null], /files\[0\] must be an object/);
  bad([['$f1']], /files\[0\] must be an object/);
  bad([{ name: '$f1', text: '{}', fileName: 'a', mediaType: 'text/html' }], /does not know: mediaType/);
  bad([{ name: 'f1', text: '{}', fileName: 'a' }], /must be a temporary name/);
  bad([{ name: '$~0.1', text: '{}', fileName: 'a' }], /must be a temporary name/);
  bad([{ name: '$f 1', text: '{}', fileName: 'a' }], /must be a temporary name/);
  bad([{ name: '$', text: '{}', fileName: 'a' }], /must be a temporary name/);
  bad([{ text: '{}', fileName: 'a' }], /"undefined"|undefined/);
  bad(
    [
      { name: '$f1', text: '{}', fileName: 'a' },
      { name: '$f1', text: '[]', fileName: 'b' },
    ],
    /\$f1 appears twice/,
  );
  bad([{ name: '$f1', text: 3, fileName: 'a' }], /text of \$f1 must be a string/);
  bad([{ name: '$f1', text: '{}', fileName: 3 }], /fileName of \$f1 must be a string/);
  bad([{ name: '$f1', text: '{"a":', fileName: 'a' }], /is not JSON/);
  bad([{ name: '$f1', text: '<svg/>', fileName: 'a' }], /is not JSON/);
  bad([{ name: '$f1', text: '"\ud800"', fileName: 'a' }], /lone surrogate/);
  bad([{ name: '$f1', text: '{}', fileName: 'secrets.json' }], /keys or passwords/);
  bad([{ name: '$f1', text: '{}', fileName: 'keys' }], /keys or passwords/);
});

test('파일 검사: 한도는 UTF-8 바이트로 2MB 이고 딱 2MB 는 받는다', () => {
  const at = `"${'a'.repeat(PLUGIN_FILE_MAX_BYTES - 2)}"`;
  assert.equal(Buffer.byteLength(at), PLUGIN_FILE_MAX_BYTES);
  assert.equal(ok([{ name: '$f1', text: at, fileName: 'a' }])[0].bytes.length, PLUGIN_FILE_MAX_BYTES);
  bad([{ name: '$f1', text: `"${'a'.repeat(PLUGIN_FILE_MAX_BYTES - 1)}"`, fileName: 'a' }], /over the limit of 2097152 bytes/);
  // 한글은 글자마다 3바이트다. 글자 수가 아니라 바이트로 본다
  bad([{ name: '$f1', text: `"${'가'.repeat(Math.ceil(PLUGIN_FILE_MAX_BYTES / 3))}"`, fileName: 'a' }], /over the limit/);
});

test('이름 바꾸기: 글 값 전체가 이름일 때만 바꾸고 열쇠와 더 긴 글은 그대로다', () => {
  const used = new Set<string>();
  const out = replaceFileNames({ file: '$f1', list: ['$f1', 'x $f1', { $f1: '$f2' }], n: 3, z: null }, new Map([['$f1', 'file-7'], ['$f2', 'file-8']]), used);
  assert.deepEqual(out, { file: 'file-7', list: ['file-7', 'x $f1', { $f1: 'file-8' }], n: 3, z: null });
  assert.deepEqual([...used].sort(), ['$f1', '$f2']);
  const found = new Set<string>();
  collectTempNames({ a: '$f9', b: ['$5', '$~0.1', 'no', '$ x'], $k: 1 }, found);
  assert.deepEqual([...found].sort(), ['$5', '$f9']);
});

const page = (data: string, rest = '') => `<!doctype html><title>t</title>${rest}<body>${DATA_OPEN}${data}</script><div>x</div></body>`;

test('JSON 자리: 데이터 칸 안의 글 값 "asset:키" 만이고 칸 밖, 열쇠, 더 긴 글, JSON 이 아닌 칸은 아니다', () => {
  const keys = new Set(['s1']);
  const good = page('{"shape":"asset:s1","list":["asset:s1"]}');
  assert.equal(jsonSpots(good, keys).size, 2);
  assert.equal(jsonAssetProblem(good, keys), null);
  // 칸 밖(다른 script, 속성, 글)
  assert.equal(jsonAssetProblem(page('{"shape":"asset:s1"}', '<script>var x = "asset:s1";</script>'), keys), 's1');
  assert.equal(jsonAssetProblem(page('{"shape":"asset:s1"}', '<div title="asset:s1"></div>'), keys), 's1');
  assert.equal(jsonAssetProblem(`<p>asset:s1</p>${page('{}')}`, keys), 's1');
  // 열쇠, 더 긴 글, 풀리지 않는 칸
  assert.equal(jsonAssetProblem(page('{"asset:s1":1}'), keys), 's1');
  assert.equal(jsonAssetProblem(page('{"a":"x asset:s1"}'), keys), 's1');
  assert.equal(jsonAssetProblem(page('{"a":"asset:s1",}'), keys), 's1');
  // 여는 태그가 조금이라도 다르면 칸이 아니다(속성이 더 있거나, 다른 script 안이나 주석 안의 여는 태그 모양)
  assert.equal(jsonAssetProblem(`<script type="application/json" data-aic-data id="x">{"a":"asset:s1"}</script>`, keys), 's1');
  assert.equal(jsonAssetProblem(`<script>"${DATA_OPEN}{\\"a\\":\\"asset:s1\\"}"</script>`, keys), 's1');
  assert.equal(jsonAssetProblem(`<!-- ${DATA_OPEN}{"a":"asset:s1"}</script> -->`, keys), 's1');
  assert.equal(jsonAssetProblem(`<textarea>${DATA_OPEN}{"a":"asset:s1"}</script></textarea>`, keys), 's1');
  // 속성 값 안의 > 는 태그를 끝내지 않는다
  assert.equal(dataBlocks(`<div title="a>b">${DATA_OPEN}{"a":1}</script>`).length, 1);
  // JSON 자리가 아닌 키(그림)는 상관없다
  assert.equal(jsonAssetProblem('<img src="asset:img">', keys), null);
});

test('JSON 자리에 넣는 글: </script 와 <, >, &, \', U+2028, U+2029 를 바꿔 적어 같은 값으로 풀리고, JSON 이 아니면 까닭이다', () => {
  const raw = JSON.stringify({ s: '</script><b>&\'\u2028\u2029', n: [1, 2] });
  const text = jsonMergeText(Buffer.from(raw));
  assert.ok(Buffer.isBuffer(text));
  const t = text.toString('utf8');
  assert.doesNotMatch(t, /[<>&'\u2028\u2029]/);
  assert.match(t, /\\u003c\/script\\u003e/);
  assert.deepEqual(JSON.parse(t), JSON.parse(raw));
  assert.equal(jsonMergeText(Buffer.from('{"a":')), 'is not JSON (' + (() => { try { JSON.parse('{"a":'); } catch (e) { return (e as Error).message; } return ''; })() + ')');
  assert.equal(jsonMergeText(Buffer.from([0x22, 0xff, 0x22])), 'is not UTF-8 text');
});

const read = async (s: NodeJS.ReadableStream) => {
  const out: Buffer[] = [];
  for await (const c of s) out.push(Buffer.from(c as Buffer));
  return Buffer.concat(out).toString('utf8');
};

test('JSON 자리 합치기: 따옴표까지 바꾸고, 미리 센 크기(바꿔 적어 늘어난 몫 포함)가 흘려 쓴 결과와 같다', async () => {
  const json = jsonMergeText(Buffer.from('{"t":"</script>"}')) as Buffer;
  const shape: MergeSource = { mediaType: 'application/json', reduced: false, bytes: json.length, json: true, read: async () => json };
  const img: MergeSource = { mediaType: 'image/png', reduced: false, bytes: 3, read: async () => Buffer.from([1, 2, 3]) };
  const sources = new Map<string, MergeSource | null>([['s1', shape], ['img', img]]);
  const html = page('{"shape":"asset:s1","pic":"asset:img"}', '<img src="asset:img"><p>asset:s1</p>');
  const merged = await read(mergedStream(html, sources));
  assert.equal(Buffer.byteLength(merged), mergedBytes(html, sources));
  // 칸 안의 자리만 JSON 으로 바뀌고 칸 밖의 asset:s1 은 글로 남는다(저장할 때 jsonAssetProblem 이 막는다)
  assert.ok(merged.includes(`"shape":{"t":"\\u003c/script\\u003e"}`), merged);
  assert.ok(merged.includes('<p>asset:s1</p>'), merged);
  // 그림 키는 칸 안에서도 data: 주소다
  assert.ok(merged.includes('"pic":"data:image/png;base64,AQID"'), merged);
  assert.ok(merged.includes('<img src="data:image/png;base64,AQID">'), merged);
  // 칸 안이 풀리는 JSON 으로 남는다
  const body = merged.slice(merged.indexOf(DATA_OPEN) + DATA_OPEN.length, merged.indexOf('</script>', merged.indexOf(DATA_OPEN)));
  assert.deepEqual(JSON.parse(body), { shape: { t: '</script>' }, pic: 'data:image/png;base64,AQID' });
  assert.deepEqual(mergeCounts(html, sources), { reduced: 0, missing: 0 });
  // JSON 자리가 없는 파일(null)이면 키를 그대로 남기고 빠진 것으로 센다
  const none = new Map<string, MergeSource | null>([['s1', null]]);
  assert.deepEqual(mergeCounts(html, none), { reduced: 0, missing: 1 });
  assert.equal(await read(mergedStream(html, none)), html);
  // splitTokens 의 JSON 자리는 따옴표까지다
  assert.deepEqual(splitTokens('<script type="application/json" data-aic-data>["asset:s1"]</script>', new Set(['s1']), new Set(['s1'])), [
    '<script type="application/json" data-aic-data>[',
    { key: 's1' },
    ']</script>',
  ]);
});
