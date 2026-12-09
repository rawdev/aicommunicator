// 로그 줄을 형식으로 읽는다(시각, 수준, 글). 논리(src/logic.ts)와 화면(ui/index.html)이 같은 계산을 쓴다. 이 파일은 타입 없는 보통
// JavaScript 다. 논리는 불러 쓰고, 화면은 build.mjs 가 아래 "parse:begin" 과 "parse:end" 사이를 화면 파일의 같은 표시 사이에 넣어 쓴다
// (트리의 layout.js 와 같다). 그래서 표시 사이의 글은 import 없이 혼자 돌고, 시각, 난수, DOM 을 쓰지 않는다(QuickJS 에는 Date 가 없다).
// 화면의 다른 이름과 겹치지 않게 이름 앞에 log 를 붙인다.
// 형식은 플러그인이 짐작하지 않는다. AI 가 처음 줄들을 읽고 format.set 으로 정한다(rawdev 2026-12-09). 정하지 않으면 줄은 그대로 보인다.

// parse:begin
const LOG_LEVELS = ['error', 'warn', 'info', 'debug'];
const LOG_PRESET_NAMES = ['iso', 'space-date', 'syslog', 'access', 'json'];
// 형식의 정규식에 주는 한 줄의 앞부분. 나머지는 글 뒤에 그대로 붙인다. 정규식이 되짚는 일을 이 길이 안으로 묶는다
const LOG_MATCH_CHARS = 1000;
const LOG_PATTERN_CHARS = 300;
// 정규식의 . 을 * 나 + 로 되풀이하는 곳(.* 같은 것)의 수. 셋부터는 맞지 않는 줄에서 되짚기가 세제곱으로 늘어 화면이 멈춘다
const LOG_MAX_DOTS = 2;
// *, +, {n,} 로 끝없이 되풀이하는 곳의 수
const LOG_MAX_REPEATS = 12;
const LOG_NAME_CHARS = 40;
const LOG_LEVEL_KEYS = 50;
const LOG_LEVEL_KEY_CHARS = 40;
const LOG_FORMAT_KEYS = ['preset', 'pattern', 'levels', 'join', 'ignoreCase', 'name'];
// 표준 수준 낱말(대소문자 무시). 화면의 수준은 error, warn, info, debug 넷뿐이다
const LOG_WORDS = {
  error: 'error', err: 'error', fatal: 'error', critical: 'error', crit: 'error', severe: 'error', emerg: 'error', emergency: 'error', alert: 'error', panic: 'error',
  warn: 'warn', warning: 'warn',
  info: 'info', information: 'info', informational: 'info', notice: 'info',
  debug: 'debug', dbg: 'debug', trace: 'debug', verbose: 'debug', fine: 'debug', finer: 'debug', finest: 'debug',
};
const logHas = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** 수준 낱말 하나를 error, warn, info, debug 가운데 하나로. 모르면 빈 글이다. 형식의 levels 가 먼저이고, 수는 HTTP 상태(100~599)와 pino(10~60)로 읽는다. */
function logLevelOf(word, map) {
  if (word === undefined || word === null) return '';
  const w = String(word).trim();
  if (w === '') return '';
  if (map) {
    if (logHas(map, w)) return map[w];
    const lower = w.toLowerCase();
    for (const k of Object.keys(map)) if (k.toLowerCase() === lower) return map[k];
  }
  const lower = w.toLowerCase();
  if (logHas(LOG_WORDS, lower)) return LOG_WORDS[lower];
  if (/^\d{2,3}$/.test(w)) {
    const n = Number(w);
    if (n >= 100 && n <= 599) return n >= 500 ? 'error' : n >= 400 ? 'warn' : 'info';
    if (n >= 10 && n <= 60) return n >= 50 ? 'error' : n >= 40 ? 'warn' : n >= 30 ? 'info' : 'debug';
  }
  return '';
}

// 시각 뒤 맨 앞의 수준 낱말: [WARN], <error>, (info), Error:, 대문자 INFO
const LOG_LEAD = /^(?:\[\s*([A-Za-z]+)\s*\]|<([A-Za-z]+)>|\(([A-Za-z]+)\)|([A-Za-z]+):|([A-Z]+)(?=\s|$))\s*/;
const LOG_KEY_VALUE = /(?:^|[\s,{])"?(?:level|lvl|severity)"?\s*[=:]\s*"?([A-Za-z]+|\d+)/i;
const LOG_UPPER_WORD = /(?:^|[^A-Za-z0-9_])(ERROR|ERR|FATAL|CRITICAL|CRIT|SEVERE|WARNING|WARN|INFO|NOTICE|DEBUG|TRACE)(?![A-Za-z0-9_])/;

/**
 * 시각 뒤의 글에서 수준을 찾는다. 맨 앞의 낱말이 수준이면 글에서 뺀다. 아니면 앞 120자 안의 level=..., 또는 대문자로 쓴 수준 낱말을 찾고
 * (log4j 의 "[main] ERROR", 파이썬의 "- name - WARNING -") 글은 그대로 둔다.
 */
function logLeadLevel(rest, map) {
  const m = LOG_LEAD.exec(rest);
  if (m) {
    const level = logLevelOf(m[1] || m[2] || m[3] || m[4] || m[5], map);
    if (level) return { level, text: rest.slice(m[0].length) };
  }
  const head = rest.slice(0, 120);
  const kv = LOG_KEY_VALUE.exec(head);
  if (kv) {
    const level = logLevelOf(kv[1], map);
    if (level) return { level, text: rest };
  }
  const up = LOG_UPPER_WORD.exec(head);
  return { level: up ? LOG_WORDS[up[1].toLowerCase()] : '', text: rest };
}

/** 초나 밀리초의 유닉스 시각을 ISO 8601(UTC)로. Date 를 쓰지 않는다. 1973년보다 앞이거나 9999년보다 뒤면 수 그대로다. */
function logEpoch(n) {
  if (!Number.isFinite(n) || n < 1e8) return String(n);
  const ms = Math.round(n >= 1e11 ? n : n * 1000);
  if (ms > 253402300799999) return String(n);
  const days = Math.floor(ms / 86400000);
  let rem = ms - days * 86400000;
  // 날 수에서 연월일로(Howard Hinnant 의 civil_from_days)
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const mo = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (mo <= 2 ? 1 : 0);
  const hh = Math.floor(rem / 3600000);
  rem -= hh * 3600000;
  const mi = Math.floor(rem / 60000);
  rem -= mi * 60000;
  const ss = Math.floor(rem / 1000);
  const p = (v, k) => String(v).padStart(k, '0');
  return `${p(y, 4)}-${p(mo, 2)}-${p(d, 2)}T${p(hh, 2)}:${p(mi, 2)}:${p(ss, 2)}.${p(rem - ss * 1000, 3)}Z`;
}

/** 시각으로 시작하는 줄. 시각 뒤의 수준 낱말은 logLeadLevel 로 찾는다. */
function logTimeFirst(re) {
  return (raw, map) => {
    const m = re.exec(raw);
    if (!m) return null;
    const lead = logLeadLevel(raw.slice(m[0].length), map);
    return { time: m[1], level: lead.level, text: lead.text };
  };
}

const LOG_SYSLOG = /^(?:<(\d{1,3})>)?([A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2})(?:\s+|$)/;
const LOG_ACCESS = /^(\S+ \S+ \S+ )\[([^\]]+)\] ("[^"]*" (\d{3})(?: .*)?)$/;
const LOG_JSON_TIME = ['time', 'timestamp', 'ts', '@timestamp', '@t', 'datetime', 'date'];
const LOG_JSON_LEVEL = ['level', 'severity', 'lvl', 'levelname', 'loglevel', 'log.level', '@l'];
const LOG_JSON_TEXT = ['msg', 'message', 'text', '@m', '@mt', 'event'];

/** JSON 한 줄. 시각, 수준, 글의 칸을 빼고 남은 칸은 글 뒤에 JSON 으로 붙인다. */
function logJsonLine(raw, map) {
  const t = raw.trim();
  if (t[0] !== '{') return null;
  let o;
  try {
    o = JSON.parse(t);
  } catch {
    return null;
  }
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return null;
  const take = (keys) => {
    for (const k of keys) {
      if (logHas(o, k) && o[k] !== null && typeof o[k] !== 'object') {
        const v = o[k];
        delete o[k];
        return v;
      }
    }
    return undefined;
  };
  const time = take(LOG_JSON_TIME);
  const level = take(LOG_JSON_LEVEL);
  const msg = take(LOG_JSON_TEXT);
  const rest = Object.keys(o).length ? JSON.stringify(o) : '';
  const head = msg === undefined ? '' : String(msg);
  return {
    time: time === undefined ? '' : typeof time === 'number' ? logEpoch(time) : String(time),
    level: logLevelOf(level, map),
    text: head && rest ? `${head} ${rest}` : head || rest,
  };
}

const LOG_PRESETS = {
  // 2026-12-09T10:00:00Z INFO text, 2026-12-09T10:00:00.123+09:00 [WARN] text
  iso: logTimeFirst(/^\[?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)\]?(?:\s+|$)/),
  // 2026-12-09 10:00:00,123 [WARN] text (파이썬 logging, log4j)
  'space-date': logTimeFirst(/^\[?(\d{4}[-/]\d{2}[-/]\d{2} \d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?)\]?(?:\s+|$)/),
  // Dec  9 10:00:00 host app[123]: text. <PRI> 가 있으면 그 심각도로, 없으면 메시지 앞의 수준 낱말로
  syslog: (raw, map) => {
    const m = LOG_SYSLOG.exec(raw);
    if (!m) return null;
    const text = raw.slice(m[0].length);
    let level;
    if (m[1] !== undefined) {
      const sev = Number(m[1]) % 8;
      level = sev <= 3 ? 'error' : sev === 4 ? 'warn' : sev <= 6 ? 'info' : 'debug';
    } else {
      const at = text.indexOf(': ');
      level = logLeadLevel(at >= 0 ? text.slice(at + 2) : text, map).level;
    }
    return { time: m[2], level, text };
  },
  // Apache 와 nginx 의 combined(와 common) 접근 로그. 5xx 는 error, 4xx 는 warn. 글은 시각을 뺀 줄이다
  access: (raw) => {
    const m = LOG_ACCESS.exec(raw);
    if (!m) return null;
    const status = Number(m[4]);
    return { time: m[2], level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', text: m[1] + m[3] };
  },
  json: logJsonLine,
};

/**
 * 정규식이 쓸 수 있는지와 안전한지. 길이, 문법, 이름 붙은 묶음(time, level, text 만, text 는 꼭), 역참조, 묶음의 되풀이, . 의 되풀이 수를 본다.
 * 묶음을 되풀이하지 않고 역참조가 없으면 되짚기는 거듭제곱으로만 늘고, 그 차수는 끝없는 되풀이의 수로 묶인다. 한 줄은 앞 1000자만 준다.
 */
function logPatternProblem(pattern, ignoreCase) {
  if (typeof pattern !== 'string' || pattern === '') return 'pattern must be a regular expression as text';
  if (pattern.length > LOG_PATTERN_CHARS) return `pattern is ${pattern.length} characters. The limit is ${LOG_PATTERN_CHARS}`;
  try {
    new RegExp(pattern, ignoreCase ? 'iy' : 'y');
  } catch (e) {
    return `pattern is not a valid regular expression: ${e && e.message ? e.message : String(e)}`;
  }
  const names = [];
  for (const m of pattern.matchAll(/\(\?<([A-Za-z_$][\w$]*)>/g)) names.push(m[1]);
  const other = names.filter((n) => n !== 'time' && n !== 'level' && n !== 'text');
  if (other.length) return `pattern has a named group ${other[0]}. Named groups can only be time, level and text. Use (?: ) for other groups`;
  if (!names.includes('text')) return 'pattern needs a named group text, such as (?<text>.*)';
  let dots = 0;
  let repeats = 0;
  let inClass = false;
  let last = null; // 앞의 것: 'dot', 'group', 'atom' 이거나 없음
  for (let i = 0; i < pattern.length; ) {
    const c = pattern[i];
    if (c === '\\') {
      const n = pattern[i + 1];
      if (!inClass && ((n >= '1' && n <= '9') || n === 'k')) return 'pattern cannot use back references such as \\1 or \\k<name>';
      i += 2;
      if (!inClass) last = 'atom';
      continue;
    }
    if (inClass) {
      if (c === ']') {
        inClass = false;
        last = 'atom';
      }
      i += 1;
      continue;
    }
    if (c === '[') {
      inClass = true;
      i += 1;
      if (pattern[i] === '^') i += 1;
      if (pattern[i] === ']') i += 1;
      continue;
    }
    if (c === '(') {
      i += 1;
      if (pattern[i] === '?') {
        if (pattern[i + 1] === '<' && pattern[i + 2] !== '=' && pattern[i + 2] !== '!') i = pattern.indexOf('>', i) + 1;
        else i += pattern[i + 1] === '<' ? 3 : 2;
      }
      last = null;
      continue;
    }
    if (c === ')') {
      i += 1;
      last = 'group';
      continue;
    }
    if (c === '*' || c === '+' || c === '?' || c === '{') {
      let len = 1;
      let many = c !== '?';
      let endless = c !== '?';
      if (c === '{') {
        const q = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
        if (!q) {
          i += 1;
          last = 'atom';
          continue;
        }
        len = q[0].length;
        endless = q[2] !== undefined && q[3] === '';
        many = endless || Number(q[2] !== undefined ? q[3] : q[1]) > 1;
      }
      if (last === 'group' && many) return 'pattern cannot repeat a group with *, + or {n,m}. Only ? may follow a group. Repeat a single part instead, such as \\S+ or [^\\]]*';
      if (endless) {
        repeats += 1;
        if (last === 'dot') dots += 1;
      }
      i += len;
      if (pattern[i] === '?') i += 1;
      last = null;
      continue;
    }
    last = c === '.' ? 'dot' : 'atom';
    i += 1;
  }
  if (dots > LOG_MAX_DOTS) return `pattern repeats . with * or + ${dots} times. At most ${LOG_MAX_DOTS} are allowed. Use a narrower part such as \\S+ or [^\\]]+`;
  if (repeats > LOG_MAX_REPEATS) return `pattern has ${repeats} parts repeated with *, + or {n,}. At most ${LOG_MAX_REPEATS} are allowed`;
  return null;
}

/** 형식이 맞는지. 맞으면 null, 틀리면 고칠 것을 적은 영어 글이다. 논리의 format.set 과 화면이 같은 검사를 쓴다. */
function logFormatProblem(f) {
  if (f === null || typeof f !== 'object' || Array.isArray(f)) return 'The format must be an object such as { "preset": "iso" } or { "pattern": "^(?<time>\\\\S+) (?<text>.*)$" }';
  for (const k of Object.keys(f)) if (!LOG_FORMAT_KEYS.includes(k)) return `The format has an unknown field ${k}. The fields are ${LOG_FORMAT_KEYS.join(', ')}`;
  if ((f.preset === undefined) === (f.pattern === undefined)) return 'Give either preset or pattern (one of them)';
  if (f.preset !== undefined && !LOG_PRESET_NAMES.includes(f.preset)) return `Unknown preset ${JSON.stringify(f.preset)}. The presets are ${LOG_PRESET_NAMES.join(', ')}`;
  if (f.ignoreCase !== undefined && (typeof f.ignoreCase !== 'boolean' || f.pattern === undefined)) return 'ignoreCase is true or false, and goes only with pattern';
  if (f.pattern !== undefined) {
    const p = logPatternProblem(f.pattern, f.ignoreCase === true);
    if (p) return p;
  }
  if (f.join !== undefined && typeof f.join !== 'boolean') return 'join must be true or false';
  if (f.name !== undefined && (typeof f.name !== 'string' || f.name.trim() === '' || f.name.length > LOG_NAME_CHARS)) return `name must be text of 1 to ${LOG_NAME_CHARS} characters`;
  if (f.levels !== undefined) {
    if (f.levels === null || typeof f.levels !== 'object' || Array.isArray(f.levels)) return 'levels must be an object from a word to a level, such as { "E": "error", "W": "warn" }';
    const keys = Object.keys(f.levels);
    if (keys.length === 0 || keys.length > LOG_LEVEL_KEYS) return `levels must have 1 to ${LOG_LEVEL_KEYS} words`;
    for (const k of keys) {
      if (k.trim() === '' || k.length > LOG_LEVEL_KEY_CHARS) return `Each word in levels must be 1 to ${LOG_LEVEL_KEY_CHARS} characters`;
      if (!LOG_LEVELS.includes(f.levels[k])) return `levels.${k} must be one of ${LOG_LEVELS.join(', ')}`;
    }
  }
  return null;
}

/** 화면과 읽기 글에 보이는 형식의 이름. */
function logFormatName(f) {
  if (!f) return '';
  return f.preset !== undefined ? f.preset : f.name !== undefined ? f.name : 'custom pattern';
}

/** 형식으로 한 줄을 읽는 함수. 형식이 없거나 틀렸으면 null 이다. line 은 맞지 않는 줄에 null 을 돌려준다. */
function logCompile(f) {
  if (!f || logFormatProblem(f) !== null) return null;
  const map = f.levels || null;
  const join = f.join === true;
  if (f.preset !== undefined) {
    const read = LOG_PRESETS[f.preset];
    return { join, line: (raw) => read(raw, map) };
  }
  const re = new RegExp(f.pattern, f.ignoreCase === true ? 'iy' : 'y');
  return {
    join,
    line: (raw) => {
      const head = raw.length > LOG_MATCH_CHARS ? raw.slice(0, LOG_MATCH_CHARS) : raw;
      re.lastIndex = 0;
      const m = re.exec(head);
      if (!m) return null;
      const g = m.groups || {};
      // 정규식에 주지 않은 뒷부분은 글 뒤에 그대로 붙인다
      const text = (g.text === undefined ? '' : g.text) + (head.length < raw.length ? raw.slice(head.length) : '');
      return { time: g.time === undefined ? '' : g.time, level: logLevelOf(g.level, map), text };
    },
  };
}

/**
 * 줄들을 차례대로 읽는다. 줄마다 { time, level, text, cont, eff } 이고, cont 는 윗줄에 이어 붙은 줄(형식의 join, 스택 트레이스),
 * eff 는 거르기에 쓰는 수준이다(이어 붙은 줄은 그 항목의 수준). 형식이 없으면 모든 줄이 그대로다.
 * budget 을 주면({ now, ms }) 256 줄마다 흐른 시간을 보고, 넘으면 나머지 줄은 읽지 않고 그대로 둔다. 그때 stoppedAt 이 그 줄의 차례다.
 */
function logParse(raws, f, budget) {
  const p = logCompile(f);
  const rows = new Array(raws.length);
  let eff = '';
  let stoppedAt = -1;
  const start = budget ? budget.now() : 0;
  for (let i = 0; i < raws.length; i += 1) {
    const raw = raws[i];
    if (p && stoppedAt < 0 && budget && i % 256 === 255 && budget.now() - start > budget.ms) stoppedAt = i;
    const m = p && stoppedAt < 0 ? p.line(raw) : null;
    if (m) {
      eff = m.level;
      rows[i] = { time: m.time, level: m.level, text: m.text, cont: false, eff };
    } else if (p && stoppedAt < 0 && p.join && i > 0) {
      rows[i] = { time: '', level: '', text: raw, cont: true, eff };
    } else {
      eff = '';
      rows[i] = { time: '', level: '', text: raw, cont: false, eff: '' };
    }
  }
  return { rows, stoppedAt };
}
// parse:end

export { LOG_LEVELS, LOG_MATCH_CHARS, LOG_PRESET_NAMES, logCompile, logEpoch, logFormatName, logFormatProblem, logLevelOf, logParse, logPatternProblem };
