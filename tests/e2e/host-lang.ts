// host.js 의 언어 칸(t, tIn, fillText, dateLocale). host.js 조각을 vm 으로 돌리는 시험이 컨텍스트에 펼쳐 넣는다. 한국어가 기본이라
// 시험은 이 컴퓨터의 언어와 상관없이 지금처럼 한국어 글을 본다.
import fs from 'node:fs';
import vm from 'node:vm';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
const FROM = HOST.indexOf('// ---- 화면의 언어 ----');
const TO = HOST.indexOf('// ---- 화면의 언어 끝 ----');
if (FROM < 0 || TO < FROM) throw new Error('host.js 에서 화면의 언어 칸을 찾지 못했다');
export const HOST_LANG_CODE = HOST.slice(FROM, TO);

/** 영어 사전(lang-en.js 의 AIC_LANG_EN). */
export function englishDictionary(): Record<string, string> {
  const env = vm.createContext({});
  vm.runInContext(fs.readFileSync(new URL('../../packages/host-ui/src/lang-en.js', import.meta.url), 'utf8'), env);
  return (env as { AIC_LANG_EN: Record<string, string> }).AIC_LANG_EN;
}

/** 그 언어로 정한 t 와 친구들. 영어면 lang-en.js 의 사전을 쓴다. warnings 는 사전에 없어 원문을 쓴 글이다. */
export function hostLang(language: 'ko' | 'en' = 'ko') {
  const warnings: string[] = [];
  const env = vm.createContext({ console: { warn: (line: string) => warnings.push(line) }, ...(language === 'en' ? { AIC_LANG_EN: englishDictionary() } : {}) });
  vm.runInContext(`${HOST_LANG_CODE}\nlang = ${JSON.stringify(language)};\nthis.out = { t, tIn, fillText, dateLocale, LANGUAGE_NAMES };`, env);
  return { ...(env as unknown as { out: Record<string, unknown> }).out, warnings } as {
    t: (text: string, vars?: Record<string, unknown>) => string;
    tIn: (context: string, text: string, vars?: Record<string, unknown>) => string;
    fillText: (text: string, vars?: Record<string, unknown>) => string;
    dateLocale: () => string;
    LANGUAGE_NAMES: Record<string, string>;
    warnings: string[];
  };
}

/** vm.createContext 에 펼쳐 넣는 한국어 t. lang 도 함께 둔다(host.js 조각이 lang 을 읽는다). */
export const koreanHost = () => {
  const { t, tIn, fillText, dateLocale, LANGUAGE_NAMES } = hostLang('ko');
  return { t, tIn, fillText, dateLocale, LANGUAGE_NAMES, lang: 'ko' };
};
