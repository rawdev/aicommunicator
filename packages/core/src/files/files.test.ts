// 작업 파일의 형식 가리기, SVG 검사, 줄인 모양, 카드, 합친 크기(rawdev 2026-11-25, 코어가 작업 파일을 맡는다). 파일을 받는 길과 화면, 묶음은
// tests/e2e/work-files.test.ts 와 tests/storage/work-files-transfer.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AicError, FILE_LIMITS } from '../engine/engine.ts';
import { decodesAs, jpegDimensions, kindOf, leadingText, looksLikeSvg, otherEncodings, rasterDimensions, rasterOfFile, scanFile, sniffBinary } from './detect.ts';
import { collectFileIds, checkMergedSize } from './files.ts';
import { dataMediaType, MAX_MERGED_HTML_BYTES, mergeCounts, mergedBytes, mergedStream, splitTokens } from './merge.ts';
import { fileCard, makeReduced } from './reduce.ts';
import { checkSvg } from './svg.ts';
import { encodeGif, encodeJpeg, encodePng, WEBP_1X1 } from '../../../../tests/fixtures/image-encode.ts';
import { decodePng } from '../../../../tests/fixtures/png-decode.ts';
import { stopPngRenderer } from '../render/png.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-files-unit-'));
let n = 0;
const temp = (bytes: Buffer | string) => {
  const f = path.join(dir, `f${(n += 1)}`);
  fs.writeFileSync(f, bytes);
  return f;
};
const svgOk = (inner = '', attrs = 'width="40" height="20"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`;
const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof AicError, String(e));
    return e.reason ?? e.code;
  }
  return 'ok';
};

test.after(() => {
  stopPngRenderer();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('형식은 내용으로 가린다: PNG, JPEG, GIF, WebP, PDF 의 첫 바이트와 그림의 크기', () => {
  const png = encodePng(30, 10);
  assert.equal(sniffBinary(png), 'image/png');
  assert.deepEqual(rasterDimensions('', 'image/png', png), { width: 30, height: 10 });
  const jpg = temp(encodeJpeg(64, 48, 100, { app: 3000 }));
  assert.equal(sniffBinary(fs.readFileSync(jpg)), 'image/jpeg');
  assert.deepEqual(jpegDimensions(jpg), { width: 64, height: 48 }, 'APP 구획을 건너뛰고 프레임 머리를 읽는다');
  const gif = encodeGif(300, 200);
  assert.equal(sniffBinary(gif), 'image/gif');
  assert.deepEqual(rasterDimensions('', 'image/gif', gif), { width: 300, height: 200 });
  assert.equal(sniffBinary(WEBP_1X1), 'image/webp');
  assert.deepEqual(rasterDimensions('', 'image/webp', WEBP_1X1), { width: 1, height: 1 });
  assert.equal(sniffBinary(Buffer.from('%PDF-1.7\n')), 'application/pdf');
  assert.equal(sniffBinary(Buffer.from('그냥 글')), null);
  // PNG 머리지만 IHDR 이 맞지 않으면 크기를 모른다
  const broken = Buffer.from(png);
  broken.write('XXXX', 12, 'latin1');
  assert.equal(rasterDimensions('', 'image/png', broken), null);
  // 파일만 주어도 같다(PNG 저장이 큰 원본을 임시 파일로 쓴 뒤 그리기 전에 다시 본다). 형식은 첫 바이트로 가리고 JPEG 는 구획을 건너뛴다
  assert.deepEqual(rasterOfFile(temp(png)), { mediaType: 'image/png', width: 30, height: 10 });
  assert.deepEqual(rasterOfFile(jpg), { mediaType: 'image/jpeg', width: 64, height: 48 });
  assert.deepEqual(rasterOfFile(temp(gif)), { mediaType: 'image/gif', width: 300, height: 200 });
  assert.equal(rasterOfFile(temp(broken)), null);
  assert.equal(rasterOfFile(temp(fs.readFileSync(jpg).subarray(0, 100))), null, '프레임 머리 앞에서 끊긴 JPEG 는 크기를 모른다');
  assert.equal(rasterOfFile(temp(Buffer.from('%PDF-1.7'))), null);
  assert.equal(rasterOfFile(temp(Buffer.alloc(0))), null, '빈 파일');
  assert.equal(kindOf('image/svg+xml', false), 'image');
  assert.equal(kindOf('application/pdf', false), 'other');
  assert.equal(kindOf('text/csv; charset=utf-8', true), 'text');
});

test('글로 읽기: UTF-8, BOM 이 있는 UTF-16, EUC-KR 의 차례이고 NUL 이나 제어 글자가 많으면 글이 아니다', async () => {
  const utf8 = await scanFile(temp('한글 text\n둘째 줄'));
  assert.equal(utf8.utf8Chars, '한글 text\n둘째 줄'.length);
  const le = temp(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('한국어 UTF-16 글', 'utf16le')]));
  const leScan = await scanFile(le);
  assert.equal(leScan.utf8Chars, null);
  assert.deepEqual(otherEncodings(leScan), ['utf-16le']);
  assert.equal(await decodesAs(le, 'utf-16le'), '한국어 UTF-16 글'.length);
  assert.equal(leadingText(leScan.head, 'utf-16le', 3), '한국어');
  const be = Buffer.from([0xfe, 0xff, 0xd5, 0x5c, 0xae, 0x00]); // "한글" 의 UTF-16BE
  const beScan = await scanFile(temp(be));
  assert.deepEqual(otherEncodings(beScan), ['utf-16be']);
  const euc = temp(Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x20, 0x41, 0xc5, 0xd8, 0xbd, 0xba, 0xc6, 0xae])); // "한글 A텍스트"
  const eucScan = await scanFile(euc);
  assert.equal(eucScan.utf8Chars, null);
  assert.deepEqual(otherEncodings(eucScan), ['euc-kr']);
  assert.equal(await decodesAs(euc, 'euc-kr'), 7);
  assert.equal(leadingText(eucScan.head, 'euc-kr', 100), '한글 A텍스트');
  // 바이트에 0 이 있으면 EUC-KR 은 해 보지 않는다. 제어 글자가 많은 UTF-8 은 글이 아니다
  const bin = await scanFile(temp(Buffer.from([0x41, 0x00, 0x42, 0x01, 0x02])));
  assert.equal(bin.utf8Chars, null);
  assert.deepEqual(otherEncodings(bin), []);
  assert.equal((await scanFile(temp('\u0001\u0002\u0003abc'))).utf8Chars, null);
});

test('SVG 로 가리기: 맨 위 요소가 <svg 이면 이름과 상관없이 SVG 다. 안쪽 선언이 있는 DOCTYPE 도 건너뛰어 SVG 로 본다', () => {
  assert.equal(looksLikeSvg('﻿<?xml version="1.0"?>\n<!-- x -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x">\n<svg xmlns="http://www.w3.org/2000/svg"/>'), true);
  assert.equal(looksLikeSvg('<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg"/>'), true);
  assert.equal(looksLikeSvg('<html><svg></svg></html>'), false);
  assert.equal(looksLikeSvg('svg 이야기'), false);
});

test('SVG 검사: 받는 것(<style>, @keyframes, 보통 속성의 움직임, #id 와 PNG data: 주소)과 크기', () => {
  assert.deepEqual(checkSvg(svgOk('<style>@keyframes spin { from { opacity: 0 } to { opacity: 1 } } .a { fill: url(#g); animation: spin 1s }</style><rect class="a" width="4" height="4"/>')), { width: 40, height: 20 });
  assert.deepEqual(checkSvg(svgOk('<rect width="4" height="4"><animate attributeName="x" from="0" to="10" dur="1s"/><set attributeName="fill" to="red"/></rect>')), { width: 40, height: 20 });
  assert.deepEqual(checkSvg(svgOk('<image href="data:image/png;base64,iVBORw0KGgo=" width="4" height="4"/><use xlink:href="#a"/>', 'width="10" height="5" xmlns:xlink="http://www.w3.org/1999/xlink"')), { width: 10, height: 5 });
  assert.deepEqual(checkSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 150"/>'), { width: 300, height: 150 });
  assert.deepEqual(checkSvg('<svg xmlns="http://www.w3.org/2000/svg" width="200" viewBox="0 0 100 50"/>'), { width: 200, height: 100 });
  assert.deepEqual(checkSvg('<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="72pt"/>'), { width: 96, height: 96 });
  assert.equal(reason(() => checkSvg('<svg xmlns="http://www.w3.org/2000/svg" width="100%"/>')), 'image_size');
  assert.equal(reason(() => checkSvg('<svg width="10" height="10"/>')), 'svg_xml');
});

test('SVG 검사: 거절하는 것 하나씩(대문자, 엔티티, 공백 바꿔 쓰기 포함)', () => {
  const rejected: Array<[string, string]> = [
    [svgOk('<script>alert(1)</script>'), 'svg_forbidden'],
    [svgOk('<SCRIPT>alert(1)</SCRIPT>'), 'svg_forbidden'],
    [svgOk('<svg:script xmlns:svg="http://www.w3.org/2000/svg">x</svg:script>'), 'svg_forbidden'],
    [svgOk('<foreignObject width="1" height="1"/>'), 'svg_forbidden'],
    [svgOk('<iframe src="#a"/>'), 'svg_forbidden'],
    [svgOk('<embed src="#a"/>'), 'svg_forbidden'],
    [svgOk('<object data="#a"/>'), 'svg_forbidden'],
    [svgOk('<rect onclick="x()"/>'), 'svg_event'],
    [svgOk('<rect ONLOAD="x()"/>'), 'svg_event'],
    [svgOk('<rect\nonmouseover\n=\n"x()"/>'), 'svg_event'],
    ['<!DOCTYPE svg [<!ENTITY x "javascript:alert(1)">]>' + svgOk(), 'svg_forbidden'],
    ['<!DOCTYPE svg [ <!ATTLIST svg a CDATA "b"> ]>' + svgOk(), 'svg_doctype'],
    [svgOk('<a href="javascript:alert(1)"><text>x</text></a>'), 'svg_forbidden'],
    [svgOk('<a href="JaVaScRiPt:alert(1)"><text>x</text></a>'), 'svg_forbidden'],
    [svgOk('<a href="java&#x09;script:alert(1)"><text>x</text></a>'), 'svg_forbidden'],
    [svgOk('<a href="&#106;avascript:alert(1)"><text>x</text></a>'), 'svg_forbidden'],
    [svgOk('<a href="  java\nscript:alert(1)"><text>x</text></a>'), 'svg_forbidden'],
    [svgOk('<image href="https://example.com/a.png" width="1" height="1"/>'), 'svg_url'],
    [svgOk('<image xlink:href="secret.png" width="1" height="1"/>', 'width="2" height="2" xmlns:xlink="http://www.w3.org/1999/xlink"'), 'svg_url'],
    [svgOk('<image src="//evil/x.png"/>'), 'svg_url'],
    [svgOk('<image href="data:image/svg+xml;base64,PHN2Zy8+"/>'), 'svg_url'],
    [svgOk('<style>@import url(#x);</style>'), 'svg_forbidden'],
    [svgOk('<style>@IMPORT "x.css";</style>'), 'svg_forbidden'],
    [svgOk('<style>.a { background: url(https://e.com/a.png) }</style>'), 'svg_url'],
    [svgOk('<style>.a { background: u\\72l(https://e.com/a.png) }</style>'), 'svg_url'],
    [svgOk('<rect style="fill: url(  \'http://e.com/x\' )"/>'), 'svg_url'],
    [svgOk('<rect fill="url(http://e.com/p#g)"/>'), 'svg_url'],
    [svgOk('<a href="#x"><set attributeName="href" to="#y"/></a>'), 'svg_animation'],
    [svgOk('<a href="#x"><animate attributeName="xlink:href" values="#a;#b" dur="1s"/></a>'), 'svg_animation'],
    [svgOk('<?xml-stylesheet href="x.css"?>'), 'svg_forbidden'],
    ['<?xml-stylesheet href="x.css"?>' + svgOk(), 'svg_forbidden'],
    [svgOk('<rect xml:base="http://e.com/"/>'), 'svg_url'],
    [svgOk('<text>&unknown;</text>'), 'svg_entity'],
  ];
  for (const [svg, want] of rejected) assert.equal(reason(() => checkSvg(svg)), want, svg);
});

test('줄인 모양: 1024px 을 넘는 그림은 PNG(가장 긴 변 1024), 작은 그림과 SVG 는 없고, 긴 글은 처음 2만 자(한글도 글자 가운데를 자르지 않는다)', async () => {
  const limits = { ...FILE_LIMITS };
  const input = (file: string, mediaType: string, extra: Record<string, unknown> = {}) => ({
    file,
    mediaType,
    kind: 'image' as const,
    encoding: null,
    bytes: fs.statSync(file).size,
    width: null,
    height: null,
    large: false,
    head: fs.readFileSync(file).subarray(0, 128 * 1024),
    textChars: null,
    limits,
    ...extra,
  });
  const big = await makeReduced(input(temp(encodePng(2000, 1000, { color: [0, 200, 0, 255] })), 'image/png', { width: 2000, height: 1000 }));
  assert.equal(big.reduced?.kind, 'image');
  const png = decodePng(big.reduced!.bytes);
  assert.deepEqual([png.width, png.height], [1024, 512]);
  assert.deepEqual(png.rgba(10, 10), [0, 200, 0, 255]);
  const gif = await makeReduced(input(temp(encodeGif(1500, 1500)), 'image/gif', { width: 1500, height: 1500 }));
  assert.deepEqual(decodePng(gif.reduced!.bytes).rgba(5, 5), [0, 128, 255, 255], 'GIF 도 줄인다');
  assert.equal((await makeReduced(input(temp(encodePng(500, 400)), 'image/png', { width: 500, height: 400 }))).reduced, null);
  // 큰 파일이면 변이 짧아도 만든다(원본을 지운 뒤에도 보일 것이 남는다)
  const largeSmall = await makeReduced(input(temp(encodePng(300, 200)), 'image/png', { width: 300, height: 200, large: true }));
  assert.deepEqual([decodePng(largeSmall.reduced!.bytes).width, decodePng(largeSmall.reduced!.bytes).height], [300, 200]);
  assert.equal((await makeReduced(input(temp(svgOk()), 'image/svg+xml', { width: 40, height: 20 }))).reduced, null);
  // WebP 는 이 resvg 가 읽지 못해 만들지 않는다
  assert.equal((await makeReduced(input(temp(WEBP_1X1), 'image/webp', { width: 1, height: 1, large: true }))).reduced, null);
  // 글: 한 글자가 3바이트인 한글 25,000 자. 처음 2만 자
  const text = '가나다라마바사아자차카타파하'.repeat(2000).slice(0, 25_000);
  const file = temp(text);
  const t = await makeReduced(input(file, 'text/plain; charset=utf-8', { kind: 'text', encoding: 'utf-8', textChars: 25_000 }));
  assert.equal(t.reduced?.kind, 'text');
  assert.equal(t.reduced!.bytes.toString('utf8'), text.slice(0, 20_000));
  assert.equal((await makeReduced(input(temp('짧은 글'), 'text/plain; charset=utf-8', { kind: 'text', encoding: 'utf-8', textChars: 4 }))).reduced, null);
  // 모르는 파일은 줄인 모양이 없다(플러그인이 설명한다)
  assert.equal((await makeReduced(input(temp(Buffer.from([1, 2, 3, 0])), 'application/octet-stream', { kind: 'other' }))).reduced, null);
});

test('카드: 파일 이름을 바꿔 적은 320×200 SVG 이고 코어의 SVG 검사를 지난다', () => {
  const card = fileCard({ fileName: '보고서 <초안> & "최종" \'v2\'.pdf', kind: 'other', mediaType: 'application/pdf', bytes: 2_500_000 });
  assert.deepEqual(checkSvg(card), { width: 320, height: 200 });
  assert.ok(card.includes('&lt;초안&gt; &amp; &quot;최종&quot; &apos;v2&apos;'), card);
  assert.ok(!card.includes('<초안>'));
  assert.match(card, /application\/pdf/);
  assert.match(card, /2\.4 MB/);
  const long = fileCard({ fileName: `${'아주 긴 이름'.repeat(20)}.txt`, kind: 'text', mediaType: 'text/plain; charset=utf-8', bytes: 10 });
  assert.match(long, /…/);
  assert.match(long, /\.txt</, '줄여도 확장자가 보인다');
});

test('쓰이는 파일: 글 값이 파일 id 와 똑같을 때만 센다(더 긴 글, 객체의 열쇠는 아니다)', () => {
  const ids = new Set<string>();
  collectFileIds({ a: 'file-3', b: ['x', { c: 'file-12' }], 'file-7': 'see file-9', d: 'file-3x', e: 3 }, ids);
  assert.deepEqual([...ids].sort(), ['file-12', 'file-3']);
});

test('합치기: 키를 끝까지 읽어 견주고, 크기를 미리 세며, 흘려 쓴 결과가 그 크기와 같다', async () => {
  const text = '<img src="asset:k1"><img src="asset:k10"><i>asset:unknown</i>';
  assert.deepEqual(splitTokens(text, new Set(['k1'])), ['<img src="', { key: 'k1' }, '"><img src="asset:k10"><i>asset:unknown</i>']);
  const a = Buffer.from([1, 2, 3, 4, 5, 6, 7]);
  async function* chunks() {
    yield Buffer.from([10, 11]);
    yield Buffer.from([12, 13, 14, 15, 16]);
  }
  const sources = new Map([
    ['k1', { mediaType: 'image/png', bytes: a.length, reduced: false, read: async () => a }],
    ['k10', { mediaType: 'text/plain; charset=utf-8', bytes: 7, reduced: true, read: async () => chunks() }],
  ]);
  const chunksOut: Buffer[] = [];
  for await (const c of mergedStream(text, sources)) chunksOut.push(c as Buffer);
  const merged = Buffer.concat(chunksOut).toString('utf8');
  assert.equal(merged, `<img src="data:image/png;base64,${a.toString('base64')}"><img src="data:text/plain;charset=utf-8;base64,${Buffer.from([10, 11, 12, 13, 14, 15, 16]).toString('base64')}"><i>asset:unknown</i>`);
  assert.equal(mergedBytes(text, sources), Buffer.byteLength(merged));
  assert.deepEqual(mergeCounts(text, sources), { reduced: 1, missing: 0 });
  assert.deepEqual(mergeCounts(text, new Map([['k1', null]])), { reduced: 0, missing: 1 });
});

test('data: 주소의 형식: type/subtype 과 charset 하나만 받고 나머지는 application/octet-stream 이다. 합친 크기의 셈도 같은 것을 쓴다', async () => {
  assert.equal(dataMediaType('image/svg+xml'), 'image/svg+xml');
  assert.equal(dataMediaType('text/csv; charset=euc-kr'), 'text/csv;charset=euc-kr');
  for (const bad of ['text/html"><script>', 'text/html;charset=utf-8;x=1', 'image/<svg', 'nothing', '', 'text/plain; charset="utf-8"']) assert.equal(dataMediaType(bad), 'application/octet-stream', bad);
  const text = '<img src="asset:a">';
  const sources = new Map([['a', { mediaType: 'text/html"><b>', bytes: 4, reduced: false, read: async () => Buffer.from('abcd') }]]);
  const chunks: Buffer[] = [];
  for await (const c of mergedStream(text, sources)) chunks.push(c as Buffer);
  const out = Buffer.concat(chunks);
  assert.equal(out.toString('utf8'), `<img src="data:application/octet-stream;base64,${Buffer.from('abcd').toString('base64')}">`);
  assert.equal(mergedBytes(text, sources), out.length);
});

test('합친 크기의 한도: 넘으면 크기, 한도, 가장 큰 파일을 적어 거절한다', () => {
  const big = (file: string, bytes: number) => ({ file, fileName: `${file}.png`, mediaType: 'image/png', bytes, reduced: false, read: async () => Buffer.alloc(0) });
  const text = '<img src="asset:a"><img src="asset:b">';
  assert.equal(checkMergedSize(text, new Map([['a', big('file-1', 1000)]])) > 0, true);
  try {
    checkMergedSize(text, new Map([['a', big('file-1', 60 * 1024 * 1024)], ['b', big('file-2', 20 * 1024 * 1024)]]));
    assert.fail('거절해야 한다');
  } catch (e) {
    assert.ok(e instanceof AicError);
    assert.equal(e.code, 'RESOURCE_LIMIT');
    assert.equal(e.reason, 'merged_too_large');
    assert.match(e.message, /browsers/);
    assert.match(e.message, /file-1 file-1\.png \(60\.0 MB\), file-2/);
    assert.equal((e.details as { limit: number }).limit, MAX_MERGED_HTML_BYTES);
  }
});
