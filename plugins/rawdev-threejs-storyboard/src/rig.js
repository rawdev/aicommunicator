// GLB(gltf.js)와 BVH(bvh.js)를 쓰는 함수가 함께 쓰는 것. 화면에서만 돈다(docs/ko/history/draft_plugin_3d.md 9절 3번).

/** 파일에 값을 적는 빠르기(초당 장수). 다른 도구에서도 이음(ease, step)이 같게 보이도록 값을 이만큼 촘촘히 구해 적는다. */
export const FPS = 30;

// 파일 이름. 코어의 packages/core/src/store/bundle.ts 의 safeOutputName 을 옮겨 온 것이다(같은 저장소, MIT). 코어는 파일을 받을 때 한 번 더 본다
const UNSAFE_NAME = /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
/** Windows 가 장치 이름으로 막는 이름(점 앞의 부분). */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
const NAME_CHARS = 100;
const NAME_BYTES = 240;
const tidy = (s) => s.replace(/^[\s.]+|[\s.]+$/g, '');
/**
 * 이름에서 파일 이름으로(ext 는 'glb' 처럼 점 없이). 경로를 가르는 글자와 Windows 가 막는 글자와 이름, 제어 글자를 바꾸고, 확장자를 포함해 100자(그리고 240바이트)
 * 안으로 줄인다. 한글 같은 글자는 그대로 둔다.
 */
export function fileName(name, ext) {
  const end = `.${ext}`;
  let base = name.normalize('NFC').replace(UNSAFE_NAME, '_').replace(/\s+/g, ' ');
  if (base.toLowerCase().endsWith(end.toLowerCase())) base = base.slice(0, -end.length);
  base = tidy(base) || 'storyboard';
  if (RESERVED_NAME.test(base.split('.')[0])) base = `_${base}`;
  const size = new TextEncoder();
  let out = '';
  let chars = end.length;
  let bytes = end.length;
  // 글자(code point) 하나씩 더해 반쪽짜리 글자가 남지 않게 한다
  for (const c of base) { chars += 1; bytes += size.encode(c).length; if (chars > NAME_CHARS || bytes > NAME_BYTES) break; out += c; }
  return (tidy(out) || 'storyboard') + end;
}
