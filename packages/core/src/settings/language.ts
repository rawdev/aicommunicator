// 화면의 언어(rawdev 2026-11-25 "언어 선택 기능을 두자. 현재는 영어/한국어 2개를 지원하자"). 이 AIC 설치 하나에 값 하나이고, 데이터
// 폴더의 settings.json 에 둔다. 비밀값이 없는 파일이다. 지금은 호스트 화면만 이 값을 따른다(aic 명령의 출력과 코어의 오류 글은 따르지 않는다).
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LANGUAGES = ['ko', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

export const isLanguage = (v: unknown): v is Language => typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);

export const settingsFile = (data: string) => path.join(data, 'settings.json');

/** settings.json 전체. 없거나 읽지 못하면 빈 것이다(켜기를 막지 않는다). */
export function readSettings(data: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(data), 'utf8')) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 사람이 고른 언어. 고른 적이 없으면 null 이다. */
export function readLanguage(data: string): Language | null {
  const v = readSettings(data).language;
  return isLanguage(v) ? v : null;
}

/** 칸을 적는다. 다른 칸은 그대로 두고, 임시 파일에 쓴 뒤 이름을 바꾼다(저장소 목록 파일과 같다). */
export function writeSettings(data: string, values: Record<string, unknown>): void {
  fs.mkdirSync(data, { recursive: true });
  const file = settingsFile(data);
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ ...readSettings(data), ...values }, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

/** 고른 언어를 적는다. */
export function writeLanguage(data: string, language: Language): void {
  if (!isLanguage(language)) throw new Error(`The language is one of ${LANGUAGES.join(', ')}: ${String(language)}`);
  writeSettings(data, { language });
}

/** 이 컴퓨터의 언어. ko 로 시작하면 한국어이고 아니면 영어다. */
export function systemLanguage(locale: string = Intl.DateTimeFormat().resolvedOptions().locale): Language {
  return locale.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

/**
 * 지금 쓰는 언어. 고른 값, 그다음 fallback(켠 쪽이 정한 값, 시험은 ko 로 둔다), 그다음 환경 변수 AIC_LANG, 그다음 이 컴퓨터의 언어 차례다.
 * chosen 은 사람이 고른 값인지다.
 */
export function resolveLanguage(o: { data?: string; fallback?: Language; env?: string | undefined; locale?: string }): { language: Language; chosen: boolean } {
  const saved = o.data ? readLanguage(o.data) : null;
  if (saved) return { language: saved, chosen: true };
  if (o.fallback) return { language: o.fallback, chosen: false };
  const env = (o.env ?? process.env.AIC_LANG)?.trim().toLowerCase();
  if (isLanguage(env)) return { language: env, chosen: false };
  return { language: systemLanguage(o.locale), chosen: false };
}

/**
 * 코어 하나의 언어 설정. data 가 있으면 그 폴더의 settings.json 을 읽고 쓴다. 없으면(데이터 폴더 없이 켠 코어, 시험) 고른 값은 메모리에만
 * 두고, 고른 적이 없으면 fallback 이며 그것도 없으면 한국어다. 시험이 이 컴퓨터의 언어를 따르지 않게 하기 위해서다.
 */
export class LanguageSetting {
  private memory: Language | null = null;

  constructor(private readonly o: { data?: string; fallback?: Language } = {}) {}

  current(): { language: Language; chosen: boolean } {
    if (!this.o.data) {
      if (this.memory) return { language: this.memory, chosen: true };
      return { language: this.o.fallback ?? 'ko', chosen: false };
    }
    return resolveLanguage({ data: this.o.data, fallback: this.o.fallback });
  }

  get language(): Language {
    return this.current().language;
  }

  set(language: Language): void {
    if (this.o.data) writeLanguage(this.o.data, language);
    else if (isLanguage(language)) this.memory = language;
    else throw new Error(`The language is one of ${LANGUAGES.join(', ')}: ${String(language)}`);
  }
}

/** 기본 SQLite 저장소의 보이는 이름(rawdev 2026-11-25 "sqlite 저장을 로컬로"). 화면과 AI 가 같은 말을 쓴다. */
export function localStorageLabel(language: Language): string {
  return language === 'en' ? 'Local' : '로컬';
}
