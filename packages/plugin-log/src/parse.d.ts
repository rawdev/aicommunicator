// parse.js 의 타입. 계산은 parse.js 에 있다.

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';
export type LogPreset = 'iso' | 'space-date' | 'syslog' | 'access' | 'json';

/** 저장되는 형식. preset 과 pattern 가운데 하나다. join 은 맞지 않는 줄을 윗줄에 이어 붙인다(스택 트레이스). */
export interface LogFormat {
  preset?: LogPreset;
  pattern?: string;
  levels?: Record<string, LogLevel>;
  join?: boolean;
  ignoreCase?: boolean;
  name?: string;
}

export interface LogLine {
  time: string;
  level: LogLevel | '';
  text: string;
}

export interface LogRow extends LogLine {
  /** 윗줄에 이어 붙은 줄. */
  cont: boolean;
  /** 거르기에 쓰는 수준. 이어 붙은 줄은 그 항목의 수준이다. */
  eff: LogLevel | '';
}

export const LOG_LEVELS: LogLevel[];
export const LOG_MATCH_CHARS: number;
export const LOG_PRESET_NAMES: LogPreset[];
export function logLevelOf(word: unknown, map?: Record<string, LogLevel> | null): LogLevel | '';
export function logEpoch(n: number): string;
export function logPatternProblem(pattern: unknown, ignoreCase?: boolean): string | null;
export function logFormatProblem(f: unknown): string | null;
export function logFormatName(f: LogFormat | null | undefined): string;
export function logCompile(f: LogFormat | null | undefined): { join: boolean; line(raw: string): LogLine | null } | null;
export function logParse(raws: string[], f: LogFormat | null | undefined, budget?: { now(): number; ms: number }): { rows: LogRow[]; stoppedAt: number };
