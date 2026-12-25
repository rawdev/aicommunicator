// 두 저장 구현(SQLite, PostgreSQL)이 함께 쓰는 SQL 한 벌(032 2.2절). 표의 정의, 마이그레이션 번호, 작업 하나의 저장 작업(DocTx)과
// 작업 밖의 읽기와 쓰기가 여기에 있다. SQL 은 SQLite 문법으로 적고, PostgreSQL 구현이 작은 방언 층으로 옮긴다(postgres.ts 의 pgSql, pgDdl).
// 넣은 차례(SQLite 의 rowid)로 읽는 표는 PostgreSQL 에 차례 칸(ROW_ORDER)을 더하고 그 칸으로 읽는다.
// 저장 구현은 받은 글을 그대로 넣고 그대로 돌려준다. JSON 칸은 두 DB 모두 글(TEXT)이고 blob 은 바이트(BLOB, BYTEA)다.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ContentRef, RecordId, RevisionId, Notice, Conflict } from '@aic/protocol';
import { compareVersions } from '../../../manifest/src/index.ts';
import { readStoredPlace, siteReplacesFile } from '../registry/place.ts';
import { listBytes as rowsBytes, MARK_ROWS_MAX_BYTES, MARK_ROWS_ONE_MAX_BYTES, markRowsBytes, type StorageCache, type VersionMark } from './cache.ts';
import {
  COMMON,
  currentContent,
  currentPlugin,
  instancePlugin,
  pairKey,
  type ArtifactRow,
  type BranchRow,
  type ChangeRow,
  type DocTx,
  type DocumentRow,
  type GenerationRow,
  type LinkDescriptionRow,
  type LinkMappingRow,
  type LinkPieceRow,
  type ObservationRow,
  type OverlayRow,
  type ParticipantRow,
  type ReportRow,
  type ReportSettlementRow,
  type RepresentationRow,
  type RevisionInfo,
  type RevisionOutline,
  type RevisionRow,
  type RevisionWithChanges,
  type SelectionRow,
  type ConceptSelectionRow,
  type OutputCopy,
  type OutputFileAsset,
  type OutputRemake,
  type OutputRow,
  type WorkFileRow,
  type StoredRecord,
  type StoragePluginRow,
  type SwitchProposalEvent,
  type SwitchProposalEventRow,
  type SwitchProposalRow,
  type TransmissionEvent,
  type TransmissionEventRow,
  type TransmissionRow,
  type TransmissionStatus,
} from './store.ts';

/** 첫 스키마. 029, 030 에서 열 때마다 더하던 칸도 여기에 든다. */
const SCHEMA_1 = `
CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS participants (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS access_keys (hash TEXT PRIMARY KEY, participant TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
CREATE TABLE IF NOT EXISTS counters (document TEXT NOT NULL, prefix TEXT NOT NULL, next INTEGER NOT NULL, PRIMARY KEY (document, prefix));
CREATE TABLE IF NOT EXISTS branches (
  document TEXT NOT NULL, participant TEXT NOT NULL, forked_from TEXT NOT NULL,
  end_rev TEXT NOT NULL, last_applied TEXT NOT NULL, PRIMARY KEY (document, participant));
CREATE TABLE IF NOT EXISTS revisions (
  document TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, branch TEXT NOT NULL, kind TEXT NOT NULL,
  parents TEXT NOT NULL, participant TEXT, tool TEXT, request_id TEXT, cause TEXT, summary TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY (document, id));
CREATE INDEX IF NOT EXISTS revisions_branch ON revisions (document, branch, seq);
CREATE TABLE IF NOT EXISTS changes (
  document TEXT NOT NULL, revision TEXT NOT NULL, idx INTEGER NOT NULL, record TEXT NOT NULL, type TEXT NOT NULL,
  owner TEXT, before TEXT, after TEXT, position TEXT, source_revision TEXT, PRIMARY KEY (document, revision, idx));
CREATE INDEX IF NOT EXISTS changes_record ON changes (document, record);
CREATE TABLE IF NOT EXISTS ref_index (
  document TEXT NOT NULL, revision TEXT NOT NULL, record TEXT NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL,
  extractor_version TEXT NOT NULL, soft INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (document, revision, record, target, kind));
CREATE INDEX IF NOT EXISTS ref_index_target ON ref_index (document, target);
CREATE TABLE IF NOT EXISTS merges (
  document TEXT NOT NULL, merge_revision TEXT NOT NULL, participant_revision TEXT NOT NULL, mode TEXT NOT NULL,
  PRIMARY KEY (document, merge_revision, participant_revision));
CREATE TABLE IF NOT EXISTS records (
  document TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, owner TEXT, content TEXT NOT NULL, rev TEXT NOT NULL,
  PRIMARY KEY (document, id));
CREATE TABLE IF NOT EXISTS overlays (
  document TEXT NOT NULL, participant TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, owner TEXT, content TEXT, rev TEXT NOT NULL,
  PRIMARY KEY (document, participant, id));
CREATE TABLE IF NOT EXISTS conflicts (
  document TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL, reason TEXT NOT NULL, sides TEXT NOT NULL,
  resolved_by TEXT, PRIMARY KEY (document, id));
CREATE TABLE IF NOT EXISTS requests (
  document TEXT NOT NULL, participant TEXT NOT NULL, request_id TEXT NOT NULL, hash TEXT NOT NULL, response TEXT NOT NULL,
  merge_base TEXT NOT NULL, PRIMARY KEY (document, participant, request_id));
CREATE TABLE IF NOT EXISTS notices (
  document TEXT NOT NULL, seq INTEGER NOT NULL, idx INTEGER NOT NULL, participant TEXT NOT NULL, notice TEXT NOT NULL,
  PRIMARY KEY (document, seq, idx, participant));
CREATE TABLE IF NOT EXISTS generations (
  document TEXT NOT NULL, id TEXT NOT NULL, common_rev TEXT NOT NULL, participant_rev TEXT NOT NULL, unconfirmed INTEGER NOT NULL,
  scope TEXT, status TEXT NOT NULL, participant TEXT, request_id TEXT, medium TEXT, material TEXT, material_key TEXT, sections TEXT,
  body_digest TEXT, artifact TEXT, created_at TEXT, PRIMARY KEY (document, id));
CREATE TABLE IF NOT EXISTS artifacts (
  document TEXT NOT NULL, id TEXT NOT NULL, medium TEXT NOT NULL, digest TEXT NOT NULL, generation TEXT NOT NULL,
  scope TEXT, mapping TEXT, created_by TEXT, created_at TEXT, missing TEXT, PRIMARY KEY (document, id));
CREATE TABLE IF NOT EXISTS blobs (digest TEXT PRIMARY KEY, content BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS selections (
  document TEXT NOT NULL, id TEXT NOT NULL, participant TEXT NOT NULL, artifact TEXT NOT NULL, position TEXT,
  target TEXT, words TEXT, created_at TEXT NOT NULL, current INTEGER NOT NULL, text TEXT, PRIMARY KEY (document, id));
`;

/**
 * 마이그레이션 앞의 코드가 열 때마다 더하던 칸. 그때 만든 DB 에는 표가 이미 있어 CREATE 가 아무것도 하지 않으므로,
 * 빠진 칸을 같은 순서로 더해 새 DB 와 같은 스키마로 맞춘다. 그때의 DB 는 SQLite 뿐이므로 SQLite 구현만 쓴다.
 */
const ADDED_BEFORE_MIGRATIONS: Array<[string, string[]]> = [
  ['ref_index', ['soft INTEGER NOT NULL DEFAULT 0']], // 029
  ['generations', ['participant TEXT', 'request_id TEXT', 'medium TEXT', 'material TEXT', 'material_key TEXT', 'sections TEXT', 'body_digest TEXT', 'artifact TEXT', 'created_at TEXT']], // 030
  ['artifacts', ['created_by TEXT', 'created_at TEXT', 'missing TEXT']], // 030
  ['selections', ['text TEXT']], // 030
];

/** 옮기기 제안(032 5절)과 생성의 출발 인스턴스(032 3.3절). B 단계에서 더했다. */
const SCHEMA_2 = `
CREATE TABLE IF NOT EXISTS switch_proposals (
  document TEXT NOT NULL, id TEXT NOT NULL, from_instance TEXT NOT NULL, to_instance TEXT NOT NULL, proposed_by TEXT NOT NULL,
  reason TEXT, base TEXT NOT NULL, switch_revision TEXT, status TEXT NOT NULL, ai_answer TEXT, human_answer TEXT, held_mode TEXT,
  commit_revision TEXT, created_at TEXT NOT NULL, closed_at TEXT, PRIMARY KEY (document, id));
CREATE INDEX IF NOT EXISTS switch_proposals_status ON switch_proposals (document, status);
`;

/** 옮기기 제안의 과정(032 5절, Sol B 구현 리뷰). 제안 줄을 고칠 때마다 한 줄을 더한다. */
const SCHEMA_3 = `
CREATE TABLE IF NOT EXISTS switch_proposal_events (
  document TEXT NOT NULL, proposal TEXT NOT NULL, seq INTEGER NOT NULL, action TEXT NOT NULL, participant TEXT NOT NULL,
  status TEXT NOT NULL, ai_answer TEXT, human_answer TEXT, held_mode TEXT, commit_revision TEXT, unseen TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (document, proposal, seq));
`;

/**
 * 외부 연결의 기록(032 5절, C 단계). 개념이 아니라 revision 을 만들지 않는다. 실행 기록은 지금 상태의 줄과 쌓기만 하는 과정 표로
 * 나눈다. ord 는 작업 안의 외부 연결 기록의 차례로, 같은 버전 글자를 언제 알았는지 견줄 때 쓴다(보고의 기준 실행 기록).
 */
const SCHEMA_4 = `
CREATE TABLE IF NOT EXISTS link_descriptions (
  document TEXT NOT NULL, id TEXT NOT NULL, instance TEXT NOT NULL, protocol TEXT, tool_name TEXT, tool_version TEXT,
  raw TEXT NOT NULL, received_at TEXT NOT NULL, PRIMARY KEY (document, id));
CREATE INDEX IF NOT EXISTS link_descriptions_instance ON link_descriptions (document, instance);
CREATE TABLE IF NOT EXISTS representations (
  document TEXT NOT NULL, id TEXT NOT NULL, instance TEXT NOT NULL, external_id TEXT NOT NULL, link TEXT, label TEXT,
  transmission TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (document, id));
CREATE UNIQUE INDEX IF NOT EXISTS representations_external ON representations (document, instance, external_id);
CREATE TABLE IF NOT EXISTS transmissions (
  document TEXT NOT NULL, id TEXT NOT NULL, instance TEXT NOT NULL, representation TEXT, kind TEXT NOT NULL, artifact TEXT NOT NULL,
  generation TEXT NOT NULL, bundle TEXT NOT NULL, format TEXT NOT NULL, include_material INTEGER NOT NULL, instructions TEXT, label TEXT,
  unconfirmed INTEGER NOT NULL, participant TEXT NOT NULL, ai_request_id TEXT NOT NULL, ai_request_hash TEXT NOT NULL,
  vendor_request_id TEXT NOT NULL, vendor_request TEXT NOT NULL, protocol TEXT NOT NULL, apply TEXT, remove TEXT, expected_version TEXT,
  conditional INTEGER, status TEXT NOT NULL, reason TEXT, result_version TEXT, job TEXT, response TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, PRIMARY KEY (document, id));
CREATE UNIQUE INDEX IF NOT EXISTS transmissions_request ON transmissions (document, participant, ai_request_id);
CREATE INDEX IF NOT EXISTS transmissions_status ON transmissions (document, status);
CREATE TABLE IF NOT EXISTS transmission_events (
  document TEXT NOT NULL, transmission TEXT NOT NULL, seq INTEGER NOT NULL, status TEXT NOT NULL, reason TEXT, results TEXT,
  version TEXT, ord INTEGER NOT NULL, at TEXT NOT NULL, detail TEXT, PRIMARY KEY (document, transmission, seq));
CREATE TABLE IF NOT EXISTS observations (
  document TEXT NOT NULL, id TEXT NOT NULL, representation TEXT NOT NULL, protocol TEXT NOT NULL, version TEXT, created INTEGER,
  checked_at TEXT, coverage TEXT, job TEXT, job_status TEXT, invalid TEXT, response TEXT NOT NULL, ord INTEGER NOT NULL,
  observed_at TEXT NOT NULL, PRIMARY KEY (document, id));
CREATE INDEX IF NOT EXISTS observations_representation ON observations (document, representation);
CREATE TABLE IF NOT EXISTS link_mappings (
  document TEXT NOT NULL, source TEXT NOT NULL, seq INTEGER NOT NULL, keys TEXT NOT NULL, pieces TEXT NOT NULL, kind TEXT NOT NULL,
  PRIMARY KEY (document, source, seq));
CREATE TABLE IF NOT EXISTS link_pieces (
  document TEXT NOT NULL, source TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, piece TEXT, key_name TEXT, label TEXT, link TEXT,
  PRIMARY KEY (document, source, seq));
CREATE TABLE IF NOT EXISTS reports (
  document TEXT NOT NULL, id TEXT NOT NULL, representation TEXT NOT NULL, vendor_id TEXT NOT NULL, first_source TEXT NOT NULL,
  kind TEXT NOT NULL, pieces TEXT NOT NULL, keys TEXT NOT NULL, based_on TEXT, after TEXT, basis TEXT, source TEXT NOT NULL, by_name TEXT,
  reported_at TEXT, summary TEXT NOT NULL, content TEXT, raw TEXT NOT NULL, conflicting TEXT NOT NULL, ord INTEGER NOT NULL,
  received_at TEXT NOT NULL, PRIMARY KEY (document, id));
CREATE UNIQUE INDEX IF NOT EXISTS reports_vendor ON reports (document, representation, vendor_id);
`;

/**
 * 보고의 처리(032 5절 report_settlements, D 단계). 쌓기만 하고 그 보고의 마지막 줄(seq)이 지금 처리다. 같은 참여자의 같은 요청 id 는
 * 보고마다 한 줄이다. 다시 온 요청은 그 줄들로 응답을 다시 만든다.
 */
const SCHEMA_6 = `
CREATE TABLE IF NOT EXISTS report_settlements (
  document TEXT NOT NULL, report TEXT NOT NULL, seq INTEGER NOT NULL, outcome TEXT NOT NULL, reason TEXT NOT NULL, revisions TEXT NOT NULL,
  generation TEXT, participant TEXT NOT NULL, request_id TEXT NOT NULL, request_hash TEXT NOT NULL, ord INTEGER NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (document, report, seq));
CREATE UNIQUE INDEX IF NOT EXISTS report_settlements_request ON report_settlements (document, participant, request_id, report);
`;

/**
 * 개념 화면 선택과 플러그인 출력 파일(032 30절). 선택은 글 결과물의 선택(selections)과 같은 id 계열이고 지금 선택은 두 표를 합쳐
 * 하나다. 출력은 생성으로 만든 글 결과물(artifacts)과 따로 둔다. 글 결과물의 길은 모두 생성을 전제로 하기 때문이다.
 */
const SCHEMA_7 = `
CREATE TABLE IF NOT EXISTS concept_selections (
  document TEXT NOT NULL, id TEXT NOT NULL, participant TEXT NOT NULL, instance TEXT NOT NULL, base TEXT NOT NULL, role TEXT NOT NULL,
  said TEXT, records TEXT NOT NULL, payload TEXT NOT NULL, redrawn TEXT, redrawn_at TEXT, created_at TEXT NOT NULL, current INTEGER NOT NULL,
  PRIMARY KEY (document, id));
CREATE INDEX IF NOT EXISTS concept_selections_current ON concept_selections (document, participant, current);
CREATE TABLE IF NOT EXISTS outputs (
  document TEXT NOT NULL, id TEXT NOT NULL, instance TEXT NOT NULL, base TEXT NOT NULL, format TEXT NOT NULL, media_type TEXT NOT NULL,
  file_name TEXT NOT NULL, digest TEXT NOT NULL, bytes INTEGER NOT NULL, basis TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (document, id));
`;

/**
 * 저장소의 플러그인 목록(032 2.4절 10번). 그 저장소의 작업이 쓰는 플러그인 id 와 쓴 가장 높은 버전이다. 코어가 저장소를 열 때 이 목록으로
 * 없거나 낮은 플러그인을 받아 설치한다. 작업에 매이지 않는 표다.
 */
const SCHEMA_8 = `
CREATE TABLE IF NOT EXISTS storage_plugins (plugin TEXT PRIMARY KEY, version TEXT NOT NULL, updated_at TEXT NOT NULL);
`;

/**
 * 작업의 파일(rawdev 2026-11-25 "그림뿐만 아니라 모든 파일에 대해서 가능해야해"). 사람이 화면에서 올린 파일 하나가 한 줄이다. kind 는 image,
 * text, other 이고 encoding 은 글 파일을 읽은 문자 인코딩이다. 원본의 바이트는 작으면(10MB 까지) blobs 에 들고, 크면 history 밖의 큰 원본
 * 보관소(SQLite 는 파일마다 옆에 두는 large-files 폴더, PostgreSQL 은 large_files 표)에 둔다. reduced 는 줄인 모양(AI 가 읽고 화면이 보이는 것)의 blob
 * digest 이고 reduced_kind 는 그 종류(image 는 축소한 PNG, text 는 글)다. original_removed_at 은 사람이 큰 원본을 완전히 지운 때다. 줄과 줄인
 * 모양은 남는다. 이 저장소에 원본이 없는 큰 파일(가져오기에 원본이 실려 오지 않은 것)도 가져온 때를 original_removed_at 에 적는다. 그래서
 * "원본이 없다" 는 언제나 이 칸 하나로 안다. kept_unused_at 은 쓰이지 않게 된 큰 파일을 사람이 [남기기] 로 둔 때다. 다시 쓰이면 지운다.
 * 출력(outputs)의 assets 는 출력 글의 asset:<키> 가 가리키는 파일 id 와 원본 digest 의 목록(JSON)이다. 글에는 파일 바이트를 넣지 않고,
 * 출력 파일을 읽을 때 코어가 합친다.
 */
const SCHEMA_9 = `
CREATE TABLE IF NOT EXISTS files (
  document TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, media_type TEXT NOT NULL, kind TEXT NOT NULL, encoding TEXT, bytes INTEGER NOT NULL,
  file_name TEXT NOT NULL, width INTEGER, height INTEGER, reduced_kind TEXT, reduced TEXT, large INTEGER NOT NULL, original_removed_at TEXT,
  kept_unused_at TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (document, id));
CREATE INDEX IF NOT EXISTS files_digest ON files (digest);
`;

/**
 * PostgreSQL 의 큰 원본 보관소. 원본 하나를 몇 MB 의 줄(seq 차례)로 나눠 둔다. 작업에 매이지 않고(같은 바이트는 한 벌), 마이그레이션의 표
 * 목록(TABLES)에 들지 않는다. 그래서 표 옮기기와 전체 내보내기에 실리지 않는다. SQLite 의 large-files 폴더가 파일에 실리지 않는 것과 같다.
 * 저장소 옮기기(aic copy-db)는 원본을 표와 따로 옮긴다(copy.ts 의 copyLargeFiles).
 * 줄은 지울 수 있다.
 */
const PG_LARGE_FILES = `
CREATE TABLE IF NOT EXISTS large_files (digest TEXT NOT NULL, seq INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY (digest, seq));
`;

/**
 * 작업 폴더(work-folder.md 4절 4번, rawdev 2026-12-03). 작업마다 컴퓨터마다 한 줄이고 computer 는 그 컴퓨터의 data 폴더에 처음 한 번 만드는 무작위
 * id(folder.ts 의 computerId)다. 경로에 사람의 폴더 이름이 들어 있으므로 어떤 내보내기에도 넣지 않고 가져오기도 받지 않는다(transfer.ts). 네 DB
 * 종류의 저장소가 모두 쓴다(2절 17번, 15절 8번). 서버 DB 저장소의 작업도 그 사람의 코어가 도는 컴퓨터마다 한 줄이다.
 */
const SCHEMA_12 = `
CREATE TABLE IF NOT EXISTS work_folders (
  document TEXT NOT NULL, computer TEXT NOT NULL, path TEXT NOT NULL, set_at TEXT NOT NULL, PRIMARY KEY (document, computer));
`;

/**
 * 작업마다 들어올 수 있는 원격 참여자(cursor.md 13절 10번, rawdev 2026-12-17). 작업마다 참여자마다 한 줄이고 줄이 있으면 그 작업에 들어온다.
 * 기본 참여자(human-1, ai-1)는 넣지 않는다(늘 들어온다). 보관 작업은 줄을 두지 않고 원래 작업의 줄을 따른다. 다른 코어의 remote-<n> 은 다른
 * 사람이므로 어떤 내보내기에도 넣지 않고 가져오기도 받지 않는다(transfer.ts). 저장소를 통째로 옮기면(aic copy-db) 참여자 표와 함께 옮겨진다.
 */
const SCHEMA_17 = `
CREATE TABLE IF NOT EXISTS work_access (
  document TEXT NOT NULL, participant TEXT NOT NULL, allowed_at TEXT NOT NULL, PRIMARY KEY (document, participant));
`;

export const SCHEMA_MIGRATIONS = 'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)';

export interface Migration {
  version: number;
  ddl?: string;
  /** 더할 칸. 이미 있으면 그대로 둔다. */
  columns?: Array<[string, string[]]>;
  /** 마이그레이션 앞의 SQLite DB 에만 빠져 있을 수 있는 칸(ADDED_BEFORE_MIGRATIONS). 새 DB 는 ddl 에 이미 있다. */
  legacyColumns?: Array<[string, string[]]>;
  /** 표를 만든 뒤 같은 transaction 에서 한 번 채운다. 두 구현이 같은 함수를 부른다. */
  fill?: (c: SqlConn) => Promise<void>;
  /** PostgreSQL 만 만드는 표(큰 파일의 원본 보관소). TABLES 에 들지 않는다. */
  pgDdl?: string;
}

/**
 * 그 플러그인의 줄을 넣거나, 적힌 버전보다 높을 때만 바꾼다. place 는 그 버전을 받은 곳과 묶음의 sha256 을 담은 JSON 이다(plugin-source-updates
 * 4절, registry/place.ts 의 storedPlaceText). 버전을 올리면 place 도 바꾸고(모르면 null), 같은 버전이면 적힌 곳이 없거나 읽지 못할 때만 채운다.
 * 먼저 적은 컴퓨터의 곳을 다른 컴퓨터가 덮지 않는다. 파일에서 설치한 곳만 등록 사이트의 곳으로 바꾼다(siteReplacesFile).
 */
export async function notePlugin(c: SqlConn, plugin: string, version: string, at: string, place: string | null = null): Promise<void> {
  const row = await c.get('SELECT version, place FROM storage_plugins WHERE plugin = ?', plugin);
  if (!row) await c.run('INSERT INTO storage_plugins (plugin, version, updated_at, place) VALUES (?, ?, ?, ?)', plugin, version, at, place);
  else if (compareVersions(version, row.version as string) > 0) await c.run('UPDATE storage_plugins SET version = ?, updated_at = ?, place = ? WHERE plugin = ?', version, at, place, plugin);
  // 적힌 곳이 없거나 읽지 못하거나 다른 버전의 것(옛 AIC 가 버전만 올렸다)이면 채운다
  else if (place !== null && version === row.version) {
    const stored = readStoredPlace(row.place);
    if (stored?.version !== version || siteReplacesFile(stored, readStoredPlace(place))) await c.run('UPDATE storage_plugins SET place = ? WHERE plugin = ?', place, plugin);
  }
}

/** 마이그레이션 8 의 채우기가 쓴다. place 칸(마이그레이션 14) 앞이므로 그 칸을 부르지 않는다. */
async function notePluginVersion(c: SqlConn, plugin: string, version: string, at: string): Promise<void> {
  const row = await c.get('SELECT version FROM storage_plugins WHERE plugin = ?', plugin);
  if (!row) await c.run('INSERT INTO storage_plugins (plugin, version, updated_at) VALUES (?, ?, ?)', plugin, version, at);
  else if (compareVersions(version, row.version as string) > 0) await c.run('UPDATE storage_plugins SET version = ?, updated_at = ? WHERE plugin = ?', version, at, plugin);
}

/** 마이그레이션 8 앞에 있던 저장소를 한 번 채운다. 모든 작업의 공통 인스턴스 record 에서 패키지마다 가장 높은 버전이다. */
async function fillStoragePlugins(c: SqlConn): Promise<void> {
  const at = new Date().toISOString();
  for (const r of await c.all("SELECT content FROM records WHERE type = 'instance' ORDER BY document, id")) {
    const p = instancePlugin(parse(r.content as string));
    if (p) await notePluginVersion(c, p.plugin, p.version, at);
  }
}

/** 번호는 두 DB 에 같다(032 2.2절). 적용한 번호는 schema_migrations 에 남는다. */
export const MIGRATIONS: Migration[] = [
  { version: 1, ddl: SCHEMA_1, legacyColumns: ADDED_BEFORE_MIGRATIONS },
  { version: 2, ddl: SCHEMA_2, columns: [['generations', ['instance TEXT']]] },
  { version: 3, ddl: SCHEMA_3 },
  { version: 4, ddl: SCHEMA_4 },
  {
    // 외부 연결의 지문(032 19절, Sol C 리뷰 F2). 옛 줄은 null 이고 다시 보내기와 관찰을 하지 않는 쪽으로 다룬다.
    version: 5,
    columns: [
      ['link_descriptions', ['binding TEXT']],
      ['representations', ['binding TEXT']],
      ['transmissions', ['binding TEXT']],
    ],
  },
  { version: 6, ddl: SCHEMA_6 },
  { version: 7, ddl: SCHEMA_7 },
  { version: 8, ddl: SCHEMA_8, fill: fillStoragePlugins },
  // 작업의 파일과 출력이 가리키는 파일 목록. 옛 출력은 assets 가 null 이고 지금처럼 저장한 글 그대로 내려받는다
  { version: 9, ddl: SCHEMA_9, columns: [['outputs', ['assets TEXT']]], pgDdl: PG_LARGE_FILES },
  // 파일에서 가져온 작업의 표시(rawdev 2026-11-25 "aic는 ai와 소통할때 항상 보안을 조심하라고 경고해주는 수 밖에 없겠네"). 가져오기(transfer.ts)가
  // 가져온 때를 적고 한 번 적으면 지우지 않는다. 여기서 만든 작업과 옛 작업은 null 이다. 내보낸 파일의 값은 믿지 않고 가져오는 쪽이 다시 적는다
  { version: 10, columns: [['documents', ['imported_at TEXT']]] },
  // 보관 작업의 원래 작업(032 43.3절 1번). 보관 작업을 처음 만들 때 적고 바꾸지 않는다. 보통의 작업과 옛 작업은 null 이다. 원래 작업이 같은
  // 저장소에 있으면 그 저장소 안의 id 이고, 다른 저장소면 그 저장소를 가리키는 모양이다(routing.ts 의 storedArchiveRef)
  { version: 11, columns: [['documents', ['archive_of TEXT']]] },
  // 작업 폴더(work-folder.md 4절, rawdev 2026-12-03). files 의 location(db 나 folder, 옛 줄은 null 이고 db 로 본다), path(폴더 안의 상대 경로),
  // vcs_commit(넣거나 받아들일 때의 git 커밋 id). outputs 의 path(폴더에 쓴 결과 파일), remake(다시 만들 글의 blob 과 png 크기, JSON), vcs_commit
  {
    version: 12,
    ddl: SCHEMA_12,
    columns: [
      ['files', ['location TEXT', 'path TEXT', 'vcs_commit TEXT']],
      ['outputs', ['path TEXT', 'remake TEXT', 'vcs_commit TEXT']],
    ],
  },
  // 결과물의 사본(work-folder.md 15절 4번, 5번, rawdev 2026-12-03 "사용자가 ai 결과물을 저장하고 싶으면 작업 폴더에 저장해"). DB 의 결과물을 작업 폴더에
  // 쓴 사본의 목록(JSON, 컴퓨터마다 하나)이다. 옛 줄과 사본이 없는 줄은 null 이다
  { version: 13, columns: [['outputs', ['copies TEXT']]] },
  // 플러그인을 받은 곳과 묶음의 sha256(plugin-source-updates 4절, rawdev 2026-12-08). 작업이 쓰는 버전의 것이고 JSON 이다(registry/place.ts).
  // 다른 컴퓨터가 이 저장소를 열 때 어디서 받을지와 같은 묶음인지를 안다. 옛 줄과 곳을 모르는 줄은 null 이고, 지금처럼 이 컴퓨터의 등록 사이트에서 받는다
  { version: 14, columns: [['storage_plugins', ['place TEXT']]] },
  // 휴지통(rawdev 2026-12-11 "작업 지우기는 휴지통으로"). deleted_at 은 사람이 작업을 휴지통으로 옮긴 때다. 줄과 그 작업의 다른 표는 그대로 두고,
  // 되살리면 다시 null 로 둔다. purged_at 은 영구 삭제한 때다. 영구 삭제는 그 작업의 다른 모든 표의 줄을 지우고 이 줄은 제목을 비운 채 남긴다.
  // 남은 줄이 그 id 를 쥐어 새 작업이 같은 id 를 받지 않는다(documentCount, trash/trash.ts). 보통의 작업과 옛 작업은 둘 다 null 이다
  { version: 15, columns: [['documents', ['deleted_at TEXT', 'purged_at TEXT']]] },
  // 플러그인이 만든 파일(draft_3d_shape_files.md 4.2절, rawdev 2026-12-16 10절의 추천을 모두 받음). plan 의 답(PlanOk.files)으로 넣은 파일의 줄에
  // 그 플러그인의 패키지 id 를 적는다. 사람과 AI 가 넣은 파일과 옛 줄은 null 이다. 플러그인에 건네는 사실에 글을 싣지 않는 파일을 가린다(6.4절)
  { version: 16, columns: [['files', ['plugin TEXT']]] },
  // 작업마다 들어올 수 있는 원격 참여자(cursor.md 13절 10번, rawdev 2026-12-17). 빈 표로 시작한다. 이 마이그레이션 앞의 원격 참여자는 갈래가 있어도
  // 어느 작업에도 들어오지 못하고, 사람이 작업마다 다시 켠다(032 47.2절 3번). 갈래와 기록은 그대로 둔다
  { version: 17, ddl: SCHEMA_17 },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

/** 마이그레이션이 만드는 표(schema_migrations 는 빼고). 저장소를 옮길 때 이 표들만 다룬다. 같은 DB 에 다른 프로그램의 표가 있어도 건드리지 않는다. */
export const TABLES: string[] = MIGRATIONS.flatMap((m) => [...(m.ddl ?? '').matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((x) => x[1]));

/**
 * 작업에 매인 표. documents 와 저장소 전체의 표(참여자, 접속 키, blobs, 저장소의 플러그인, transfer.ts 의 SHARED)를 뺀 모두이고, 모두 document 칸이
 * 있다(tests/storage/trash.test.ts 가 본다). 작업을 영구 삭제할 때 이 표에서 그 작업의 줄을 지운다(SqlDocTx.purgeDocument). 새 표를 더하면 저장소 전체의
 * 표가 아닌 한 document 칸을 둔다.
 */
export const WORK_TABLES: string[] = TABLES.filter((t) => !['documents', 'participants', 'access_keys', 'blobs', 'storage_plugins'].includes(t));

/** 표와 칸 이름을 SQL 에 넣기 전에 본다. 이름은 카탈로그에서 오지만 따옴표 없이 넣으므로 모양을 확인한다. */
export function identifier(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Not a table or column name: ${name}`);
  return name;
}

/**
 * 넣은 차례로 읽는 표. SQLite 는 rowid 로 읽고, PostgreSQL 에는 rowid 가 없으므로 이 표들에 차례 칸(ROW_ORDER)을 두고 그 칸으로
 * 읽는다. 아래 SQL 의 rowid 는 모두 이 표들에만 쓴다. 저장소를 옮길 때(copy.ts)도 이 표들은 넣은 차례를 지킨다.
 */
export const ROW_ORDER_TABLES = [
  'participants',
  'changes',
  'ref_index',
  'conflicts',
  'artifacts',
  'switch_proposals',
  'link_descriptions',
  'representations',
  'transmissions',
  'report_settlements',
  'outputs',
  'files',
] as const;

/** PostgreSQL 의 차례 칸 이름. report_settlements 와 몇 표에 이미 ord 칸이 있어 다른 이름이다. */
export const ROW_ORDER = 'row_order';

export type Row = Record<string, unknown>;

/**
 * 구현이 주는 연결. SQL 은 SQLite 문법(값 표시 ?)으로 받는다. run 은 바뀐 줄 수를 돌려준다.
 * 같은 저장 작업 안에서는 하나씩 부른다. 지금 부르는 쪽은 모두 앞 호출을 기다린 뒤 다음을 부른다.
 */
export interface SqlConn {
  get(sql: string, ...args: unknown[]): Promise<Row | undefined>;
  all(sql: string, ...args: unknown[]): Promise<Row[]>;
  run(sql: string, ...args: unknown[]): Promise<number>;
}

const parse = (s: string | null | undefined): unknown => (s === null || s === undefined ? null : JSON.parse(s));
/** 결과물의 사본 하나(OutputCopy)의 모양인가. */
const isOutputCopy = (v: unknown): v is OutputCopy => {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return typeof c.computer === 'string' && typeof c.path === 'string' && typeof c.digest === 'string' && typeof c.bytes === 'number' && typeof c.at === 'string' && (c.commit === undefined || typeof c.commit === 'string');
};
/** 색인 한 줄을 참조로. 무른 참조만 soft 를 단다. */
const refOf = (r: Row): ContentRef => ({
  from: r.record as string,
  to: r.target as string,
  kind: r.kind as string,
  ...(Number(r.soft) === 1 ? { soft: true } : {}),
});
const text = (v: unknown): string | null => (v === null || v === undefined ? null : JSON.stringify(v));

/**
 * 여러 값을 IN (?, ?, ...) 으로 한 번에 읽을 때 한 문장의 값 수. 문장의 글이 늘 같도록 모자란 칸은 마지막 값을 되풀이해 채운다.
 * PostgreSQL 방언 층(postgres.ts 의 pgSql)은 문장의 글마다 바꾼 글을 두므로, 값 수에 따라 글이 달라지면 그 목록이 끝없이 는다.
 */
const IN_LIST = 100;
const IN_MARKS = Array.from({ length: IN_LIST }, () => '?').join(', ');
/** (revision, record) 쌍을 OR 로 이어 한 번에 읽을 때 한 문장의 쌍 수. 채우는 방법은 IN_LIST 와 같다. */
const PAIR_LIST = 50;
const PAIR_MARKS = Array.from({ length: PAIR_LIST }, () => '(revision = ? AND record = ?)').join(' OR ');

/** 겹치지 않는 값을 size 개씩 나누고, 마지막 묶음은 마지막 값을 되풀이해 size 개로 채운다. */
function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    const part = items.slice(i, i + size);
    while (part.length < size) part.push(part[part.length - 1]);
    out.push(part);
  }
  return out;
}

/**
 * 여러 줄을 INSERT 하나로 넣을 때 한 문장의 줄 수. 원격 DB 는 문장마다 왕복하므로 줄마다 넣지 않는다. IN_LIST 처럼 마지막 줄을 되풀이해
 * 채우면 기본 키가 겹치므로, 꽉 찬 묶음 뒤의 나머지는 2의 거듭제곱 줄 수로 나눈다. 그래서 문장의 글은 줄 수 1, 2, 4, ..., 128 의 여덟 가지뿐이다
 * (pgSql 이 글마다 바꾼 글을 둔다). 칸이 7개면 값 표시가 896개로 SQLite(32766)와 PostgreSQL(65535)의 한도보다 훨씬 적다.
 */
const INSERT_ROWS = 128;

/** 줄을 INSERT_ROWS 개씩, 나머지는 큰 2의 거듭제곱부터 나눈다. 차례는 그대로다. */
function insertParts<T>(items: T[]): T[][] {
  const out: T[][] = [];
  let at = 0;
  for (; items.length - at >= INSERT_ROWS; at += INSERT_ROWS) out.push(items.slice(at, at + INSERT_ROWS));
  // 나머지는 INSERT_ROWS 보다 적으므로 2의 거듭제곱마다 많아야 한 번이다
  for (let size = INSERT_ROWS / 2; size >= 1; size /= 2) {
    if (items.length - at < size) continue;
    out.push(items.slice(at, at + size));
    at += size;
  }
  return out;
}

/**
 * 여러 줄을 한 문장으로 넣을 때 한 문장에 싣는 값의 대략의 바이트 한도. 변경의 before, after 와 record 의 content 는 큰 글일 수 있으므로
 * 줄 수(INSERT_ROWS)와 함께 이 크기로도 나눈다. 줄 하나가 이보다 크면 그 줄 혼자 한 문장이다.
 */
const INSERT_BYTES = 4 * 1024 * 1024;

/** 차례대로 놓인 것을 size 의 합이 max 를 넘지 않게 나눈다. 차례는 그대로다. */
function byteGroups<T>(items: T[], size: (t: T) => number, max = INSERT_BYTES): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let bytes = 0;
  for (const t of items) {
    const n = size(t);
    if (cur.length > 0 && bytes + n > max) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(t);
    bytes += n;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

/** 줄을 byteGroups 로 나눈 뒤 묶음마다 insertParts 로 나눈다. 차례는 그대로다. */
function insertBatches<T>(items: T[], size: (t: T) => number): T[][] {
  return byteGroups(items, size).flatMap((g) => insertParts(g));
}

/** 글 칸 값들의 대략의 바이트. byteGroups 의 크기로 쓴다. */
const textBytes = (...values: Array<string | null | undefined>): number => values.reduce((n, v) => n + (v ? v.length * 2 : 0), 64);

/** head(INSERT INTO 표 (칸, ...)) 에 width 칸짜리 줄 rows 개의 값 표시를 붙인다. */
function insertRowsSql(head: string, width: number, rows: number): string {
  const row = `(${Array.from({ length: width }, () => '?').join(', ')})`;
  return `${head} VALUES ${Array.from({ length: rows }, () => row).join(', ')}`;
}

/**
 * 두 DB 의 글 칸 ORDER BY 차례. SQLite 의 BINARY 와 PostgreSQL 의 COLLATE "C" 는 모두 UTF-8 바이트로 견준다. JS 의 < 는 UTF-16 으로 견주어
 * U+E000 뒤의 글자와 BMP 밖의 글자(이모지 같은 것)에서 차례가 다르다.
 */
export function byteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** id 차례(바이트 차례)로 놓인 줄에서 그 id 의 자리. 없으면 들어갈 자리다. */
export function sortedIndex(rows: Row[], id: string): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (byteOrder(rows[mid].id as string, id) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 줄을 글 칸 몇 개의 바이트 차례로 견준다. 캐시에서 ORDER BY 를 흉내 낼 때 쓴다. */
function byColumns(...columns: string[]): (a: Row, b: Row) => number {
  return (a, b) => {
    for (const k of columns) {
      const d = byteOrder(a[k] as string, b[k] as string);
      if (d !== 0) return d;
    }
    return 0;
  };
}

/**
 * 작업의 마지막 revision(버전 표시, cache.ts). 저장 작업마다 시작에서 한 번 읽는다(032 2.2절의 시작 묶음). SQLite 는 BEGIN IMMEDIATE 뒤에 이
 * 문장으로 읽고, PostgreSQL 은 같은 글의 ? 에 작업 id 를 글로 넣어 BEGIN, 설정, 작업 잠금과 한 번의 왕복으로 보낸다.
 */
export const MARK_SQL = 'SELECT id, seq, created_at FROM revisions WHERE document = ? ORDER BY seq DESC LIMIT 1';

export function markOf(row: Row | undefined): VersionMark | null {
  return row ? { id: row.id as string, seq: Number(row.seq), at: row.created_at as string } : null;
}

export async function readMark(c: SqlConn, documentId: string): Promise<VersionMark | null> {
  return markOf(await c.get(MARK_SQL, documentId));
}

/** 저장 구현이 저장 작업을 만들 때 준다. */
export interface TxStart {
  /** 시작 묶음에서 읽은 버전 표시. 그 작업에 revision 이 없으면 null 이다. */
  mark: VersionMark | null;
  /** 저장소의 캐시. 껐으면 null 이다. */
  cache: StorageCache | null;
  /** 시작 묶음에서 함께 읽은 것(PREFETCH). 주지 않으면 메서드가 처음 부를 때 묻는다. */
  prefetched?: Prefetched | null;
}

// 거의 모든 읽기 요청이 묻는 작은 읽기. PostgreSQL 구현은 시작 묶음(BEGIN, 잠금, 버전 표시)에 이 문장들을 값을 글로 넣어 함께 보내고, 결과를
// 저장 작업에 넘긴다(TxStart.prefetched). 잠금을 얻은 뒤(읽기 전용은 같은 시점 안에서) 읽으므로 저장 작업 안에서 처음 물었을 때와 같은 줄이다.
// 저장 작업이 그 표에 쓰면 SqlDocTx 가 받은 것을 버린다(forget). 값 표시 ? 는 작업 id 하나다.
export const OPEN_CONFLICTS_SQL = 'SELECT * FROM conflicts WHERE document = ? AND resolved_by IS NULL ORDER BY rowid';
export const OPEN_PROPOSAL_SQL = "SELECT * FROM switch_proposals WHERE document = ? AND status IN ('waiting_human', 'waiting_ai', 'needs_resolution') ORDER BY rowid DESC LIMIT 1";
export const PARTICIPANTS_SQL = 'SELECT id, kind, name FROM participants ORDER BY rowid';
/** 참여자마다 지금 선택은 두 표를 합쳐 많아야 하나다(insertSelection 과 insertConceptSelection 이 앞의 것을 먼저 내린다). */
export const CURRENT_CONCEPT_SELECTIONS_SQL = 'SELECT * FROM concept_selections WHERE document = ? AND current = 1';
export const CURRENT_SELECTIONS_SQL = 'SELECT * FROM selections WHERE document = ? AND current = 1';

/** 시작 묶음에서 함께 읽은 것. 차례는 PREFETCH 와 같다. */
export interface Prefetched {
  conflicts: Row[];
  proposal: Row | undefined;
  participants: Row[];
  conceptSelections: Row[];
  selections: Row[];
}

/** 시작 묶음에 붙이는 문장. participants 는 값을 받지 않고, 나머지는 작업 id 하나를 받는다. */
export const PREFETCH: ReadonlyArray<{ sql: string; byDocument: boolean }> = [
  { sql: OPEN_CONFLICTS_SQL, byDocument: true },
  { sql: OPEN_PROPOSAL_SQL, byDocument: true },
  { sql: PARTICIPANTS_SQL, byDocument: false },
  { sql: CURRENT_CONCEPT_SELECTIONS_SQL, byDocument: true },
  { sql: CURRENT_SELECTIONS_SQL, byDocument: true },
];

/** PREFETCH 의 결과(차례대로 줄 목록)를 Prefetched 로. */
export function prefetchedOf(results: Row[][]): Prefetched {
  const [conflicts, proposal, people, concept, text] = results;
  return { conflicts, proposal: proposal[0], participants: people, conceptSelections: concept, selections: text };
}

/** 참조 색인의 열쇠(ref_index 의 PRIMARY KEY 에서 document 를 뺀 것). INSERT OR IGNORE 를 흉내 낼 때 쓴다. */
const refRowKey = (r: Row) => `${r.revision as string}\u0000${r.record as string}\u0000${r.target as string}\u0000${r.kind as string}`;
const REF_COLUMNS = 'revision, record, target, kind, extractor_version, soft';
const CHANGE_COLUMNS = 'revision, record, idx, type, source_revision';

function uniquePairs(pairs: Array<{ revision: RevisionId; record: RecordId }>): Array<{ revision: RevisionId; record: RecordId }> {
  return [...new Map(pairs.map((p) => [pairKey(p.revision, p.record), p])).values()];
}

/**
 * 전체 가져오기(TableAppend.select)의 읽기. 값 목록은 IN_LIST 씩 나눠 읽고, 넣은 차례로 읽는 표는 묶음을 합친 뒤 그 차례로 맞춘다.
 * 표와 칸의 이름은 identifier 로 본다.
 */
export async function selectRows(c: SqlConn, table: string, columns: string[], where?: { column: string; values: unknown[] }): Promise<unknown[][]> {
  const ordered = (ROW_ORDER_TABLES as readonly string[]).includes(table);
  const head = `SELECT ${columns.map(identifier).join(', ')}${ordered ? ', rowid AS aic_order' : ''} FROM ${identifier(table)}`;
  let rows: Row[] = [];
  if (!where) rows = await c.all(head);
  else for (const part of chunks([...new Set(where.values)], IN_LIST)) rows.push(...(await c.all(`${head} WHERE ${identifier(where.column)} IN (${IN_MARKS})`, ...part)));
  if (ordered) rows.sort((a, b) => Number(a.aic_order) - Number(b.aic_order));
  return rows.map((r) => columns.map((k) => r[k] ?? null));
}

// 작업에 매이지 않는 것: 작업 목록, 참여자, 접속 키의 해시. 잠금과 transaction 은 부르는 구현이 맡는다.
/** 휴지통에 없고 영구 삭제하지 않은 작업. 작업 목록, AI 의 list_documents, 작업 찾기가 쓰는 "살아 있는 작업" 이다. */
export async function listDocuments(c: SqlConn): Promise<DocumentRow[]> {
  const rows = await c.all('SELECT id, title, created_at, imported_at, archive_of FROM documents WHERE deleted_at IS NULL AND purged_at IS NULL ORDER BY created_at, id');
  return rows.map(documentOf);
}

/** 휴지통의 작업(옮긴 때가 앞선 것이 앞). 영구 삭제한 작업은 들지 않는다. 줄마다 deletedAt 이 있다. */
export async function trashedDocuments(c: SqlConn): Promise<DocumentRow[]> {
  const rows = await c.all('SELECT id, title, created_at, imported_at, archive_of, deleted_at FROM documents WHERE deleted_at IS NOT NULL AND purged_at IS NULL ORDER BY deleted_at, id');
  return rows.map(documentOf);
}

/**
 * 휴지통의 작업과 영구 삭제한 작업(옮긴 때가 앞선 것이 앞). 영구 삭제한 줄에는 purgedAt 이 있고 제목은 비어 있다. 작업에 매인 요청을 거절하는 메모리의
 * 휴지통(trash/marks.ts)과 처음 화면의 휴지통이 문장 하나로 읽는다.
 */
export async function removedDocuments(c: SqlConn): Promise<DocumentRow[]> {
  const rows = await c.all('SELECT id, title, created_at, imported_at, archive_of, deleted_at, purged_at FROM documents WHERE deleted_at IS NOT NULL OR purged_at IS NOT NULL ORDER BY deleted_at, id');
  return rows.map(documentOf);
}

/**
 * documents 의 줄. 가져온 때는 가져온 작업에만 있고, 원래 작업은 보관 작업에만 있고, 휴지통으로 옮긴 때는 휴지통의 작업에만 있고, 영구 삭제한 때는
 * 영구 삭제한 작업에만 있다.
 */
function documentOf(r: Row): DocumentRow {
  return {
    id: r.id as string,
    title: r.title as string,
    createdAt: r.created_at as string,
    ...(typeof r.imported_at === 'string' ? { importedAt: r.imported_at } : {}),
    ...(typeof r.archive_of === 'string' ? { archiveOf: r.archive_of } : {}),
    ...(typeof r.deleted_at === 'string' ? { deletedAt: r.deleted_at } : {}),
    ...(typeof r.purged_at === 'string' ? { purgedAt: r.purged_at } : {}),
  };
}

/**
 * documents 의 줄 수. 휴지통의 작업과 영구 삭제한 작업도 든다. 새 작업의 id(doc-N)를 이 수로 고르므로, 영구 삭제한 작업의 id 도 다시 쓰지 않는다
 * (그 id 를 기억하는 AI 대화나 다른 컴퓨터가 새 작업을 옛 작업으로 알지 않게). 작업 수를 보일 때는 removedDocuments 를 뺀다.
 */
export async function documentCount(c: SqlConn): Promise<number> {
  return Number((await c.get('SELECT count(*) AS n FROM documents'))!.n);
}

/** 없는 참여자만 넣고 새로 넣은 것을 돌려준다. 부르는 쪽이 한 transaction 으로 감싼다. */
export async function insertParticipants(c: SqlConn, rows: ParticipantRow[]): Promise<ParticipantRow[]> {
  const out: ParticipantRow[] = [];
  for (const p of rows) if ((await c.run('INSERT OR IGNORE INTO participants (id, kind, name) VALUES (?, ?, ?)', p.id, p.kind, p.name)) > 0) out.push(p);
  return out;
}

// PostgreSQL 에는 차례 칸이 더 있으므로 SELECT * 대신 칸을 적는다.
export async function participants(c: SqlConn): Promise<ParticipantRow[]> {
  return (await c.all('SELECT id, kind, name FROM participants ORDER BY rowid')) as unknown as ParticipantRow[];
}

export async function participant(c: SqlConn, id: string): Promise<ParticipantRow | null> {
  return ((await c.get('SELECT id, kind, name FROM participants WHERE id = ?', id)) as ParticipantRow | undefined) ?? null;
}

export async function insertKey(c: SqlConn, hash: string, participant: string, createdAt: string): Promise<void> {
  await c.run('INSERT INTO access_keys (hash, participant, created_at) VALUES (?, ?, ?)', hash, participant, createdAt);
}

/** 접속 키 찾기. PostgreSQL 구현은 같은 글의 ? 에 해시를 글로 넣어 BEGIN, 설정, COMMIT 과 한 번의 왕복으로 보낸다(postgres.ts 의 findKey). */
export const FIND_KEY_SQL = 'SELECT participant, revoked_at FROM access_keys WHERE hash = ?';

export function keyOf(row: Row | undefined): { participant: string; revokedAt: string | null } | null {
  const r = row as { participant: string; revoked_at: string | null } | undefined;
  return r ? { participant: r.participant, revokedAt: r.revoked_at } : null;
}

export async function findKey(c: SqlConn, hash: string): Promise<{ participant: string; revokedAt: string | null } | null> {
  return keyOf(await c.get(FIND_KEY_SQL, hash));
}

export async function revokeKey(c: SqlConn, hash: string, at: string): Promise<void> {
  await c.run('UPDATE access_keys SET revoked_at = ? WHERE hash = ?', at, hash);
}

/** 그 참여자의 거두지 않은 키를 모두 거두고 거둔 수를 돌려준다(032 47절의 [새 키] 와 [빼기]). */
export async function revokeKeysOf(c: SqlConn, participant: string, at: string): Promise<number> {
  return c.run('UPDATE access_keys SET revoked_at = ? WHERE participant = ? AND revoked_at IS NULL', at, participant);
}

/** 거두지 않은 키가 하나라도 있는 참여자 id(032 47절). 원격 참여자를 뺐는지 이것으로 안다. id 차례다. */
export async function keyedParticipants(c: SqlConn): Promise<string[]> {
  const ids = (await c.all('SELECT DISTINCT participant FROM access_keys WHERE revoked_at IS NULL')).map((r) => r.participant as string);
  return ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** 작업마다 들어올 수 있는 원격 참여자의 줄 전체(cursor.md 13절 10번). 설정의 참여자 줄이 들어올 수 있는 작업 수를 셀 때 쓴다. 작업, 참여자 차례다. */
export async function workAccessRows(c: SqlConn): Promise<Array<{ document: string; participant: string }>> {
  const rows = (await c.all('SELECT document, participant FROM work_access')).map((r) => ({ document: r.document as string, participant: r.participant as string }));
  return rows.sort((a, b) => byteOrder(a.document, b.document) || byteOrder(a.participant, b.participant));
}

/** 저장소의 플러그인 목록. 받은 곳은 읽을 수 있는 것만 place 에 담는다(저장소를 함께 쓰는 사람이 적은 값이라 registry/place.ts 가 검사한다). */
export async function storagePlugins(c: SqlConn): Promise<StoragePluginRow[]> {
  const rows = new Map<string, StoragePluginRow>();
  for (const r of await c.all('SELECT plugin, version, place FROM storage_plugins ORDER BY plugin')) {
    const [plugin, version] = [currentPlugin(r.plugin as string), r.version as string];
    // 곳은 그 줄의 버전의 것만 쓴다. 옛 AIC 가 버전만 올렸으면 곳은 옛 버전의 것이라 버린다. 옛 id 의 곳은 옛 플러그인의 것이라 버린다
    const place = plugin === r.plugin ? readStoredPlace(r.place) : null;
    const row = { plugin, version, ...(place && place.version === version ? { place } : {}) };
    // 옛 id 와 새 id 의 줄이 모두 있으면 높은 버전 하나만 준다. 같으면 새 id 의 줄이다
    const have = rows.get(plugin);
    const order = have ? compareVersions(version, have.version) : 1;
    if (order > 0 || (order === 0 && plugin === r.plugin)) rows.set(plugin, row);
  }
  return [...rows.values()].sort((a, b) => (a.plugin < b.plugin ? -1 : a.plugin > b.plugin ? 1 : 0));
}

/**
 * 저장소의 작업에 남은 화면이 쓰는 플러그인 id(id 차례). 작업 목록(documents)에 있고 휴지통에 없는(영구 삭제하지도 않은) 작업의 공통 상태(records)에서 인스턴스 record
 * 를 읽고, 지운 화면(active false)과 보관 작업으로 옮긴 화면(movedTo, 032 43.4절 2번)은 뺀다. storage_plugins 는 늘기만 하므로 켤 때 받기와
 * 알림은 이것에 든 플러그인만 한다(start.ts 의 pluginsInUse). 인스턴스 record 는 작아서 작업이 많아도 문장 하나로 읽는다.
 */
export async function screenPlugins(c: SqlConn): Promise<string[]> {
  const ids = new Set<string>();
  for (const r of await c.all("SELECT content FROM records WHERE type = 'instance' AND owner IS NULL AND document IN (SELECT id FROM documents WHERE deleted_at IS NULL AND purged_at IS NULL)")) {
    const content = parse(r.content as string) as { active?: unknown; movedTo?: unknown } | null;
    if (!content || content.active === false || content.movedTo) continue;
    const p = instancePlugin(content);
    if (p) ids.add(p.plugin);
  }
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * 저장소의 어느 작업이든 그 digest 의 큰 원본을 아직 쓰는가(원본을 지우지 않은 큰 파일 줄이 있는가). 큰 원본은 작업에 매이지 않고 digest
 * 하나에 하나이므로, 한 작업에서 지워도 다른 작업이 쓰면 남긴다.
 */
export async function largeFileInUse(c: SqlConn, digest: string): Promise<boolean> {
  return (await c.get(`SELECT 1 AS x FROM files WHERE digest = ? AND large = 1 AND original_removed_at IS NULL AND ${IN_DB} LIMIT 1`, digest)) !== undefined;
}

/** 원본이 DB 쪽(blobs, 큰 원본 보관소)에 있는 파일 줄. 작업 폴더의 파일(location folder)은 큰 원본 보관소를 쓰지 않는다(마이그레이션 12). */
const IN_DB = "(location IS NULL OR location = 'db')";

/**
 * 원본을 지우지 않은 큰 파일 줄의 digest 마다 바이트 수와 media type(digest 차례). 같은 digest 의 줄이 여럿이면 하나로 친다. 보관소에 원본이
 * 있는지는 보지 않는다. 저장소 옮기기(Storage.largeFileRows)와 작업 묶음 가져오기(sqlite.ts 의 sqliteLargeFiles)가 함께 쓴다. 작업 폴더의 파일은
 * 들지 않는다.
 */
export const LARGE_FILE_ROWS_SQL = `SELECT digest, max(bytes) AS bytes, min(media_type) AS media_type FROM files WHERE large = 1 AND original_removed_at IS NULL AND ${IN_DB} GROUP BY digest ORDER BY digest`;
/** 마이그레이션 12 앞의 파일(location 칸이 없다)에서 읽는 LARGE_FILE_ROWS_SQL. 그때의 줄은 모두 DB 쪽이다. */
export const LEGACY_LARGE_FILE_ROWS_SQL = 'SELECT digest, max(bytes) AS bytes, min(media_type) AS media_type FROM files WHERE large = 1 AND original_removed_at IS NULL GROUP BY digest ORDER BY digest';

export async function largeFileRows(c: SqlConn): Promise<Array<{ digest: string; bytes: number; mediaType: string }>> {
  return (await c.all(LARGE_FILE_ROWS_SQL)).map((r) => ({ digest: r.digest as string, bytes: Number(r.bytes), mediaType: r.media_type as string }));
}

/** 알려진 표(TABLES)마다 줄 수. 표 이름은 코드의 것만 쓴다. */
export async function tableRowCounts(c: SqlConn): Promise<Array<{ table: string; rows: number }>> {
  const out: Array<{ table: string; rows: number }> = [];
  for (const table of TABLES) out.push({ table, rows: Number((await c.get(`SELECT count(*) AS n FROM ${table}`))?.n ?? 0) });
  return out;
}

export async function lastChangedAt(c: SqlConn): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const r of await c.all('SELECT document, max(created_at) AS at FROM revisions GROUP BY document ORDER BY document')) out[r.document as string] = r.at as string;
  return out;
}

/**
 * 작업 하나의 저장 작업. 두 구현이 같은 클래스를 쓰고 연결만 다르다. 부르는 순서와 SQL 이 같으므로 두 DB 의 결과가 같다.
 * 여러 줄을 돌려주는 읽기는 모두 차례를 적는다. SQLite 가 색인 차례로 주던 것도 같은 차례를 ORDER BY 로 적었다.
 *
 * 코어 캐시(032 2.5절, cache.ts)를 켜면 이 저장 작업 안의 기억을 저장 작업 사이로 넓힌다. 시작할 때(begin) 버전 표시가 같은 캐시를 받고, 캐시하는
 * 것(공통 records, overlays, 갈래, revision 요약, 참조 색인, 변경의 짧은 모양, 작업이 있는지)을 처음 읽을 때 작업 전체를 한 번 읽어 둔다. 쓰기는
 * 이 저장 작업의 사본에만 반영하고(받은 배열과 맵은 고치기 전에 베낀다), COMMIT 이 성공한 뒤 저장 구현이 committed 를 불러 캐시로 넣는다.
 * 캐시한 메서드는 "그 버전에서 그 SQL 이 돌려줄 값과 같은 값" 을 돌려준다. SQL 의 차례(ORDER BY)와 뜻(INSERT OR IGNORE)을 흉내 내고, 캐시 확인
 * (CacheOptions.check)을 켜면 DB 에서도 읽어 견준다. 캐시를 끄면 지금까지와 같이 이 저장 작업 안에서만 기억한다.
 */
export class SqlDocTx implements DocTx {
  private open = true;
  // 이 저장 작업 안에서 이미 읽은 것. 서버 DB 는 문장마다 왕복하고 그동안 작업의 잠금을 쥐므로 같은 것을 다시 묻지 않는다(032 2.2절).
  // 작업의 잠금(SQLite 는 쓰기 잠금) 때문에 다른 프로세스는 그동안 이 작업의 줄을 바꾸지 못한다. 잠금 없는 읽기 전용 저장 작업(서버 DB)은
  // 처음부터 끝까지 한 시점의 상태를 읽으므로 역시 바뀐 줄을 보지 않는다. revision 과 참여자의 줄은 넣은 뒤
  // 바뀌지 않으므로 그대로 두고, records 전체는 이 저장 작업이 쓰면 쓴 줄로 고치고(합친 뒤에 1MB 가 넘는 전체를 다시 읽지 않기 위해서다),
  // 종류마다 읽은 records 는 버리고, 갈래는 이 저장 작업이 바꾸면 함께 바꾼다. 돌려줄 때는 늘 새 객체로 만들어 부르는 쪽이 고쳐도 남지 않는다.
  // 아래의 기억은 null 이 아니면 언제나 이 저장 작업이 보는 DB 의 상태(자기 쓰기 포함)와 같다. 모를 때 쓰면 모르는 채로 둔다.
  private readonly infos = new Map<RevisionId, RevisionInfo>();
  /** 이 저장 작업이 읽은 revision 의 줄(원인과 요약 포함). revisionRows 가 이것은 다시 묻지 않는다. */
  private readonly revisionRowsRead = new Map<RevisionId, Row>();
  private readonly participantRows = new Map<string, ParticipantRow>();
  private recordRows: Row[] | null = null;
  /** 종류마다 읽은 records(commonRecordsOfType). records 와 함께 쓰면 버린다. */
  private readonly typedRows = new Map<string, Row[]>();
  private branchRows: Map<string, BranchRow> | null = null;
  // 캐시를 쓰는 저장 작업만 채우는 것
  /** 캐시를 쓰고 채우는 저장 작업이면 그 캐시. begin 이 정한다. 캐시를 껐거나 캐시보다 앞선 시점을 읽는 읽기 전용 저장 작업이면 null 이다. */
  private cache: StorageCache | null = null;
  /** 캐시에서 받은 배열과 맵. 캐시는 고치지 않으므로 이 저장 작업이 고치기 전에 베낀다. */
  private readonly borrowed = new Set<object>();
  /** 이 저장 작업이 넣은 revision 가운데 차례가 가장 큰 것. latestRevision 과 새 버전 표시가 쓴다. */
  private inserted: VersionMark | null = null;
  private exists = false;
  /** infos 에 작업의 모든 revision 이 있다. */
  private allInfos = false;
  /** 참조 색인 전체(넣은 차례). */
  private refRows: Row[] | null = null;
  /** refRows 의 열쇠. 참조를 넣을 때만 만든다. */
  private refKeys: Set<string> | null = null;
  /** 변경의 짧은 모양 전체(넣은 차례). */
  private changeRows: Row[] | null = null;
  /** 참여자마다의 overlay 줄(content 는 글). */
  private readonly overlayRows = new Map<string, Row[]>();
  /** 버전 표시가 정하는 읽기(revisions, changes, merges 표)의 결과(byMark). 캐시에서 받은 맵이면 더하기 전에 베낀다. */
  private markRows: Map<string, Row[]> = new Map();
  /** markRows 가 쥔 글의 대략의 크기. MARK_ROWS_MAX_BYTES 를 넘으면 더 넣지 않는다. */
  private markRowsBytes = 0;
  /** 캐시하는 표(documents, records, overlays, branches, revisions, changes, ref_index)에 썼다. */
  private wrote = false;
  /** begin 뒤에 DB 에서 읽어 새로 알게 된 것이 있다. */
  private learned = false;
  /** 이 저장 작업이 작업을 영구 삭제했다(purgeDocument). COMMIT 뒤에 캐시를 넣지 않고 그 작업의 캐시를 버린다. */
  private purged = false;

  constructor(
    private readonly c: SqlConn,
    readonly documentId: string,
    /** 읽기 전용 저장 작업(TransactionOptions.readOnly). 쓰기 문장을 보내기 전에 거절한다. */
    private readonly readOnly = false,
    /** 시작 묶음의 버전 표시와 캐시. 없으면(저장 구현 밖에서 만든 것) latestRevision 도 DB 에 묻는다. */
    private readonly start: TxStart | null = null,
  ) {
    // 시작 묶음에서 함께 읽은 것은 처음 물은 것처럼 기억에 둔다. 그 표에 쓰면 forget 이 버린다
    const p = start?.prefetched;
    if (p) {
      this.asked.set('conflicts:open', Promise.resolve(p.conflicts));
      this.asked.set('switch_proposals:open', Promise.resolve(p.proposal));
      this.asked.set('participants:all', Promise.resolve(p.participants));
      this.asked.set('selections:concept', Promise.resolve(p.conceptSelections));
      this.asked.set('selections:text', Promise.resolve(p.selections));
    }
  }

  /**
   * 저장 구현이 work 앞에 한 번 부른다. 버전 표시가 같은 캐시를 받고, 캐시가 뒤처졌으면 따라잡는다(cache.ts 의 StorageCache.begin). 받은 것은
   * 이 저장 작업의 기억이 된다. infos 와 overlay 의 맵은 저장 작업이 고치므로 베끼고, 배열과 갈래는 고칠 때 베낀다.
   */
  async begin(): Promise<void> {
    const cache = this.start?.cache;
    if (!cache) return;
    const { entry, fill } = await cache.begin(this.conn(), this.documentId, this.start!.mark, this.readOnly);
    if (!fill) return;
    this.cache = cache;
    if (!entry) return;
    this.exists = entry.exists;
    if (entry.records) this.recordRows = this.borrow(entry.records);
    if (entry.branches) this.branchRows = this.borrow(entry.branches as Map<string, BranchRow>);
    for (const [p, rows] of entry.overlays) this.overlayRows.set(p, rows);
    if (entry.infos) {
      for (const [id, info] of entry.infos) this.infos.set(id, info);
      this.allInfos = true;
    }
    if (entry.refs) this.refRows = this.borrow(entry.refs);
    if (entry.changes) this.changeRows = this.borrow(entry.changes);
    if (entry.markRows.size > 0) {
      this.markRows = this.borrow(entry.markRows as Map<string, Row[]>);
      this.markRowsBytes = markRowsBytes(entry.markRows);
    }
  }

  /** 저장 작업이 끝난 뒤의 호출은 그 작업 밖에서 도는 것이므로 거절한다. */
  end() {
    this.open = false;
  }

  /**
   * COMMIT 이 성공한 뒤에만 저장 구현이 부른다. 이 저장 작업이 정확히 아는 것을 새 버전 표시(넣은 revision 가운데 마지막, 없으면 시작의 버전
   * 표시)의 캐시로 넣는다. 캐시가 맞지 않았던 저장 작업은 그 안에서 DB 에서 읽은 것만 안다(draft 3.4절). 받은 캐시에서 바꾸거나 새로 안 것이
   * 없으면 넣지 않는다(없는 작업을 물은 저장 작업이 빈 캐시를 남기지 않는다).
   */
  committed(): void {
    if (this.purged) {
      this.start?.cache?.drop(this.documentId);
      return;
    }
    const cache = this.cache;
    if (!cache) return;
    cache.noteParticipants(this.participantRows.values());
    if (!this.wrote && !this.learned) return;
    cache.install(
      this.documentId,
      {
        mark: this.mark(),
        exists: this.exists,
        records: this.recordRows,
        branches: this.branchRows,
        overlays: new Map(this.overlayRows),
        infos: this.allInfos ? new Map(this.infos) : null,
        refs: this.refRows,
        changes: this.changeRows,
        markRows: this.markRows,
      },
      this.wrote,
    );
  }

  private borrow<T extends object>(v: T): T {
    this.borrowed.add(v);
    return v;
  }

  /** 캐시에서 받은 배열이면 베낀 것을 돌려준다. 부르는 쪽이 받은 것을 제 칸에 다시 넣는다. */
  private writable(rows: Row[]): Row[] {
    return this.borrowed.has(rows) ? rows.slice() : rows;
  }

  /** 갈래를 고치기 전에 부른다. 캐시에서 받은 맵이면 줄까지 베낀다. */
  private writableBranches(): Map<string, BranchRow> | null {
    if (this.branchRows && this.borrowed.has(this.branchRows)) this.branchRows = new Map([...this.branchRows].map(([p, b]) => [p, { ...b }]));
    return this.branchRows;
  }

  /** 시작의 버전 표시와 이 저장 작업이 넣은 revision 가운데 차례가 가장 큰 것. latestRevision 의 SQL(ORDER BY seq DESC LIMIT 1)과 같다. */
  private mark(): VersionMark | null {
    const from = this.start?.mark ?? null;
    return this.inserted && (!from || this.inserted.seq > from.seq) ? this.inserted : from;
  }

  /** 캐시 확인(CacheOptions.check). 메모리에서 답한 값을 DB 에서 다시 읽은 값과 견주고 다르면 던진다. 맵은 차례를 보지 않는다. */
  private async shadow<T>(what: string, got: T, fromDb: () => Promise<T>): Promise<void> {
    if (!this.start?.cache?.check) return;
    const want = await fromDb();
    if (isDeepStrictEqual(got, want)) return;
    const show = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => (x instanceof Map ? [...x] : x))?.slice(0, 300);
    throw new Error(`The cache differs from the DB (${what}, work ${this.documentId}): cache ${show(got)}, DB ${show(want)}`);
  }

  /**
   * 이 저장 작업 안에서 같은 읽기를 되풀이하지 않는다(옮기기 한 번에 마지막 switch 를 네 번, 열린 부딪힘을 네 번, 갈래의 남은 revision 을
   * 여섯 번 읽었다. 원격 DB 는 문장마다 왕복한다). DB 가 준 줄을 기억하고, 돌려줄 때마다 새 객체로 만든다. 그 표에 쓰면 그 표의 기억을 버린다.
   */
  private readonly asked = new Map<string, Promise<unknown>>();

  private remember<T>(key: string, read: () => Promise<T>): Promise<T> {
    let p = this.asked.get(key) as Promise<T> | undefined;
    if (!p) {
      p = read();
      this.asked.set(key, p);
      p.catch(() => this.asked.delete(key));
    }
    return p;
  }

  private forget(table: 'revisions' | 'conflicts' | 'switch_proposals' | 'selections' | 'files'): void {
    for (const k of this.asked.keys()) if (k.startsWith(`${table}:`)) this.asked.delete(k);
  }

  /**
   * 버전 표시가 정하는 읽기. revisions, changes, merges 표는 쌓이기만 하고 revision 을 넣는 저장 작업에서만 바뀌므로, 같은 버전 표시에서 같은
   * 문장은 같은 줄을 돌려준다. 캐시를 쓰면 그 줄을 캐시의 markRows 에 두고 다음 저장 작업도 버전 표시가 같으면 묻지 않는다(cache.ts). 버전
   * 표시가 바뀌면 따라잡은 캐시는 빈 markRows 로 시작한다. 이 저장 작업이 그 표에 쓰면 지금까지 둔 것을 버린다(markRowsWritten). 그 뒤에 읽은
   * 줄은 마지막에 넣은 revision 의 상태이고, 그것이 COMMIT 뒤의 버전 표시다. 돌려받은 줄은 고치지 않는다(부르는 쪽은 새 객체로 옮긴다).
   * 결과 하나가 MARK_ROWS_ONE_MAX_BYTES 를 넘거나 모두 MARK_ROWS_MAX_BYTES 를 넘으면 두지 않는다(공통 history 전체의 변경 같은 것).
   */
  private async byMark(key: string, read: () => Promise<Row[]>): Promise<Row[]> {
    this.conn();
    if (!this.cache) return read();
    const kept = this.markRows.get(key);
    if (kept) {
      await this.shadow(`markRows ${key}`, kept, read);
      return kept;
    }
    const rows = await read();
    const bytes = rowsBytes(rows);
    if (bytes <= MARK_ROWS_ONE_MAX_BYTES && this.markRowsBytes + bytes <= MARK_ROWS_MAX_BYTES) {
      if (this.borrowed.has(this.markRows)) this.markRows = new Map(this.markRows);
      this.markRows.set(key, rows);
      this.markRowsBytes += bytes;
      this.learned = true;
    }
    return rows;
  }

  /** revisions, changes, merges 표에 썼다. 버전 표시가 정하는 읽기의 결과는 이 저장 작업의 새 상태와 다르므로 버린다. */
  private markRowsWritten(): void {
    this.markRows = new Map();
    this.markRowsBytes = 0;
  }

  private conn(): SqlConn {
    if (!this.open) throw new Error(`The storage transaction of work ${this.documentId} has already ended. Do not use tx outside the storage transaction`);
    return this.c;
  }

  private get(sql: string, ...args: unknown[]): Promise<Row | undefined> {
    return this.conn().get(sql, ...args);
  }

  private all(sql: string, ...args: unknown[]): Promise<Row[]> {
    return this.conn().all(sql, ...args);
  }

  private run(sql: string, ...args: unknown[]): Promise<number> {
    const c = this.conn();
    if (this.readOnly) throw new Error(`A read-only storage transaction of work ${this.documentId} does not write`);
    return c.run(sql, ...args);
  }

  async nextId(prefix: string): Promise<RecordId> {
    return `${prefix}${await this.nextSeq(prefix)}`;
  }

  async nextSeq(name: string): Promise<number> {
    // 읽고 올리는 것을 한 문장으로 한다(원격 DB 는 문장마다 왕복한다). 돌려받는 next 는 다음에 줄 번호이므로 하나 앞이 이번 번호다
    const c = this.conn();
    if (this.readOnly) throw new Error(`A read-only storage transaction of work ${this.documentId} does not write`);
    const row = (await c.get(
      'INSERT INTO counters (document, prefix, next) VALUES (?, ?, 2) ON CONFLICT (document, prefix) DO UPDATE SET next = counters.next + 1 RETURNING next',
      this.documentId,
      name,
    )) as { next: number };
    return Number(row.next) - 1;
  }

  async nextRevisionId(): Promise<RevisionId> {
    return this.nextId('h');
  }

  /** 시작 묶음의 버전 표시와 이 저장 작업이 넣은 revision 으로 답한다(032 2.2절). 묻지 않는다. */
  async latestRevision(): Promise<RevisionId | null> {
    if (!this.start) return this.dbLatestRevision();
    this.conn();
    const out = this.mark()?.id ?? null;
    await this.shadow('latestRevision', out, () => this.dbLatestRevision());
    return out;
  }

  private async dbLatestRevision(): Promise<RevisionId | null> {
    const row = (await this.get('SELECT id FROM revisions WHERE document = ? ORDER BY seq DESC LIMIT 1', this.documentId)) as { id: string } | undefined;
    return row?.id ?? null;
  }

  // documents, participants
  async insertDocument(title: string, createdAt: string, opts: { archiveOf?: string } = {}): Promise<void> {
    await this.run('INSERT INTO documents (id, title, created_at, archive_of) VALUES (?, ?, ?, ?)', this.documentId, title, createdAt, opts.archiveOf ?? null);
    this.wrote = true;
    if (this.cache) this.exists = true;
  }

  /**
   * 있다고 안 것만 기억한다. 휴지통의 작업은 데이터가 그대로라 참이다(그 요청은 엔진이 먼저 거절한다, Engine.refuseTrashed). 영구 삭제한 작업은
   * documents 의 줄이 id 를 쥐려고 남아 있어도 거짓이다. 그래서 그 사실을 아직 모르는 코어(같은 서버 DB 를 쓰는 다른 컴퓨터)의 요청도 "찾지 못함" 으로
   * 거절되고, 빈 작업에 갈래(joinWork)나 기록을 넣지 않는다. 새 작업의 id 가 비었는지는 document() 로 본다. 영구 삭제한 저장 작업은 캐시에 넣지
   * 않고 버리며(committed), 다른 프로세스의 캐시는 그 작업의 revision 이 없어져 버전 표시가 달라지므로 버린다(cache.ts 의 begin).
   */
  async documentExists(): Promise<boolean> {
    this.conn();
    if (this.exists) {
      await this.shadow('documentExists', true, () => this.dbDocumentExists());
      return true;
    }
    const out = await this.dbDocumentExists();
    if (out && this.cache) {
      this.exists = true;
      this.learned = true;
    }
    return out;
  }

  private async dbDocumentExists(): Promise<boolean> {
    return (await this.get('SELECT 1 FROM documents WHERE id = ? AND purged_at IS NULL', this.documentId)) !== undefined;
  }

  async document(): Promise<DocumentRow | null> {
    const r = await this.get('SELECT id, title, created_at, imported_at, archive_of, deleted_at, purged_at FROM documents WHERE id = ?', this.documentId);
    return r ? documentOf(r) : null;
  }

  /** 휴지통의 표시는 캐시하지 않는다(documents 의 이 칸은 캐시에 없다). 그래서 wrote 를 두지 않는다. 영구 삭제한 작업은 바꾸지 않는다. */
  async setDocumentDeleted(at: string | null): Promise<boolean> {
    return (await this.run('UPDATE documents SET deleted_at = ? WHERE id = ? AND purged_at IS NULL', at, this.documentId)) > 0;
  }

  async purgeDocument(at: string): Promise<{ rows: number; largeDigests: string[] }> {
    // 원본이 DB 쪽에 있는 큰 파일의 digest 는 줄을 지우기 전에 읽는다. 원본을 지우지 않은 줄만이다(지운 줄의 원본은 이미 없다)
    const largeDigests = (await this.all(`SELECT DISTINCT digest FROM files WHERE document = ? AND large = 1 AND original_removed_at IS NULL AND ${IN_DB} ORDER BY digest`, this.documentId)).map(
      (r) => r.digest as string,
    );
    let rows = 0;
    for (const table of WORK_TABLES) rows += await this.run(`DELETE FROM ${identifier(table)} WHERE document = ?`, this.documentId);
    // documents 의 줄은 남겨 id 를 쥔다. 제목은 사람이 쓴 내용이라 비운다. 만든 때, 가져온 때, 원래 작업(보관 작업), 휴지통으로 옮긴 때는 id 와 때만이라 둔다
    await this.run("UPDATE documents SET title = '', purged_at = ? WHERE id = ?", at, this.documentId);
    this.purged = true;
    return { rows, largeDigests };
  }

  /** 참여자의 줄은 넣기만 하므로 이 저장 작업 안에서는 한 번만 읽는다(시작 묶음에서 함께 읽었으면 묻지 않는다). */
  async participants(): Promise<ParticipantRow[]> {
    const rows = (await this.remember('participants:all', () => this.all(PARTICIPANTS_SQL))) as unknown as ParticipantRow[];
    for (const p of rows) this.participantRows.set(p.id, { id: p.id, kind: p.kind, name: p.name });
    return rows.map((p) => ({ id: p.id, kind: p.kind, name: p.name }));
  }

  /**
   * 이름을 붙일 때마다 부르므로 한 번 읽은 참여자는 다시 묻지 않는다. 없는 참여자는 기억하지 않는다(다른 프로세스가 넣을 수 있다). 캐시를 쓰면
   * 저장 작업 사이에도 기억한다(참여자의 줄은 넣은 뒤 바뀌지 않는다).
   */
  async participant(id: string): Promise<ParticipantRow | null> {
    const c = this.conn();
    const known = this.participantRows.get(id);
    if (known) return { ...known };
    const kept = this.cache?.participants.get(id);
    if (kept) {
      this.participantRows.set(id, kept);
      await this.shadow('participant', { ...kept }, () => participant(c, id));
      return { ...kept };
    }
    const p = await participant(c, id);
    if (p) this.participantRows.set(id, { id: p.id, kind: p.kind, name: p.name });
    return p;
  }

  // branches. 한 요청이 갈래의 끝과 반영 기록을 여러 번 보므로 이 저장 작업 안에서는 작업의 갈래를 한 번에 읽어 두고, 바꾸면 함께 바꾼다
  async insertBranch(participant: string, forkedFrom: RevisionId): Promise<void> {
    // 새 갈래는 participant 차례의 자리에 들어가야 하므로 다음 읽기에서 다시 읽는다
    this.branchRows = null;
    this.wrote = true;
    await this.run(
      'INSERT INTO branches (document, participant, forked_from, end_rev, last_applied) VALUES (?, ?, ?, ?, ?)',
      this.documentId,
      participant,
      forkedFrom,
      forkedFrom,
      forkedFrom,
    );
  }

  /** 작업의 모든 갈래. participant 차례다. */
  private async branchMap(): Promise<Map<string, BranchRow>> {
    this.conn();
    if (!this.branchRows) {
      this.branchRows = await this.dbBranches();
      if (this.cache) this.learned = true;
    } else await this.shadow('branches', [...this.branchRows.values()], async () => [...(await this.dbBranches()).values()]);
    return this.branchRows;
  }

  private async dbBranches(): Promise<Map<string, BranchRow>> {
    const rows = (await this.all('SELECT * FROM branches WHERE document = ? ORDER BY participant', this.documentId)) as Array<{
      participant: string;
      forked_from: string;
      end_rev: string;
      last_applied: string;
    }>;
    return new Map(rows.map((r) => [r.participant, { participant: r.participant, forkedFrom: r.forked_from, end: r.end_rev, lastApplied: r.last_applied }]));
  }

  async branch(participant: string): Promise<BranchRow | null> {
    const b = (await this.branchMap()).get(participant);
    return b ? { ...b } : null;
  }

  async branches(): Promise<BranchRow[]> {
    return [...(await this.branchMap()).values()].map((b) => ({ ...b }));
  }

  async setBranchEnd(participant: string, end: RevisionId): Promise<void> {
    await this.run('UPDATE branches SET end_rev = ? WHERE document = ? AND participant = ?', end, this.documentId, participant);
    this.wrote = true;
    const b = this.writableBranches()?.get(participant);
    if (b) b.end = end;
  }

  async setLastApplied(participant: string, rev: RevisionId): Promise<void> {
    await this.run('UPDATE branches SET last_applied = ? WHERE document = ? AND participant = ?', rev, this.documentId, participant);
    this.wrote = true;
    const b = this.writableBranches()?.get(participant);
    if (b) b.lastApplied = rev;
  }

  // revisions, changes
  async insertRevision(r: RevisionRow, changes: ChangeRow[]): Promise<void> {
    this.forget('revisions');
    this.markRowsWritten();
    await this.run(
      `INSERT INTO revisions (document, id, seq, branch, kind, parents, participant, tool, request_id, cause, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.documentId,
      r.id,
      r.seq,
      r.branch,
      r.kind,
      JSON.stringify(r.parents),
      r.participant,
      text(r.tool),
      r.requestId,
      text(r.cause),
      r.summary,
      r.createdAt,
    );
    // 합치기 revision 은 변경이 수백 개일 수 있다. 줄마다 왕복하지 않게 여러 줄을 한 문장으로 넣는다(INSERT_ROWS, INSERT_BYTES). 넣는 차례는 idx 차례 그대로다
    const rows = changes.map((c, idx) => [this.documentId, r.id, idx, c.record, c.type, c.owner, text(c.before), text(c.after), text(c.position ?? null), c.sourceRevision ?? null]);
    for (const part of insertBatches(rows, (v) => textBytes(v[6] as string | null, v[7] as string | null, v[8] as string | null))) {
      await this.run(insertRowsSql('INSERT INTO changes (document, revision, idx, record, type, owner, before, after, position, source_revision)', 10, part.length), ...part.flat());
    }
    this.infos.set(r.id, { id: r.id, seq: r.seq, branch: r.branch, kind: r.kind, participant: r.participant });
    this.wrote = true;
    if (!this.inserted || r.seq > this.inserted.seq) this.inserted = { id: r.id, seq: r.seq, at: r.createdAt };
    if (this.changeRows) {
      this.changeRows = this.writable(this.changeRows);
      for (const [idx, c] of changes.entries()) this.changeRows.push({ revision: r.id, record: c.record, idx, type: c.type, source_revision: c.sourceRevision ?? null });
    }
  }

  /** revision 의 줄을 옮기면서 그 줄과 차례, 갈래, 종류, 참여자를 기억한다. 다음 revisionInfo 와 revisionRows 는 묻지 않는다. */
  private toRevision(row: Row): RevisionRow {
    const info = this.toInfo(row);
    this.infos.set(info.id, info);
    this.revisionRowsRead.set(info.id, row);
    return {
      ...info,
      parents: JSON.parse(row.parents as string),
      tool: parse(row.tool as string | null),
      requestId: (row.request_id as string | null) ?? null,
      cause: parse(row.cause as string | null),
      summary: row.summary as string,
      createdAt: row.created_at as string,
    };
  }

  private toInfo(row: Row): RevisionInfo {
    return {
      id: row.id as string,
      seq: row.seq as number,
      branch: row.branch as string,
      kind: row.kind as RevisionRow['kind'],
      participant: (row.participant as string | null) ?? null,
    };
  }

  async revision(id: RevisionId): Promise<RevisionRow | null> {
    const [row] = await this.byMark(`revision:${id}`, () => this.all('SELECT * FROM revisions WHERE document = ? AND id = ?', this.documentId, id));
    return row ? this.toRevision(row) : null;
  }

  async revisionInfo(id: RevisionId): Promise<RevisionInfo | null> {
    return (await this.revisionInfos([id])).get(id) ?? null;
  }

  /**
   * 캐시를 쓰면 작업의 모든 revision 의 요약을 한 번 읽어 둔다(큰 소설 작업의 171개가 수 KB). 그 뒤에는 묻지 않는다. 캐시를 쓰지 않으면 없는 것만
   * 100개씩 묻는다.
   */
  async revisionInfos(ids: RevisionId[]): Promise<Map<RevisionId, RevisionInfo>> {
    const c = this.conn();
    if (this.cache && !this.allInfos) {
      for (const r of await this.all('SELECT id, seq, branch, kind, participant FROM revisions WHERE document = ? ORDER BY seq', this.documentId)) this.infos.set(r.id as string, this.toInfo(r));
      this.allInfos = true;
      this.learned = true;
    }
    if (this.allInfos) {
      const out = new Map<RevisionId, RevisionInfo>();
      for (const id of ids) {
        const info = this.infos.get(id);
        if (info) out.set(id, { ...info });
      }
      await this.shadow('revisionInfos', out, () => this.dbRevisionInfos(ids));
      return out;
    }
    const missing = [...new Set(ids)].filter((id) => !this.infos.has(id));
    for (const part of chunks(missing, IN_LIST)) {
      const rows = await c.all(`SELECT id, seq, branch, kind, participant FROM revisions WHERE document = ? AND id IN (${IN_MARKS})`, this.documentId, ...part);
      for (const r of rows) this.infos.set(r.id as string, this.toInfo(r));
    }
    const out = new Map<RevisionId, RevisionInfo>();
    for (const id of ids) {
      const info = this.infos.get(id);
      if (info) out.set(id, { ...info });
    }
    return out;
  }

  /** 캐시 확인이 쓰는 revisionInfos 의 SQL. 기억을 고치지 않는다. */
  private async dbRevisionInfos(ids: RevisionId[]): Promise<Map<RevisionId, RevisionInfo>> {
    const found = new Map<RevisionId, RevisionInfo>();
    for (const part of chunks([...new Set(ids)], IN_LIST)) {
      for (const r of await this.all(`SELECT id, seq, branch, kind, participant FROM revisions WHERE document = ? AND id IN (${IN_MARKS})`, this.documentId, ...part)) found.set(r.id as string, this.toInfo(r));
    }
    const out = new Map<RevisionId, RevisionInfo>();
    for (const id of ids) {
      const info = found.get(id);
      if (info) out.set(id, info);
    }
    return out;
  }

  /**
   * 여러 revision 의 줄(원인과 요약 포함). 없는 id 는 결과에 없다. revision 마다 묻지 않고 100개씩 한 문장으로 묻는다(032 2.2절). 중개기의 바깥
   * 표시(link/relay-marks.ts)가 record 를 마지막으로 바꾼 revision 의 원인을 볼 때 쓴다. revision 의 줄은 넣은 뒤 바뀌지 않으므로 이 저장 작업이
   * 이미 읽은 줄(allRevisions, revisionsOf 같은 것)은 묻지 않는다. read_changes 는 보여 줄 revision 을 allRevisions 로 읽은 뒤 그 원인을 다시
   * 보므로, 캐시가 맞으면 왕복이 없다(tests/storage/round-trips.test.ts).
   */
  async revisionRows(ids: RevisionId[]): Promise<Map<RevisionId, RevisionRow>> {
    this.conn();
    const out = new Map<RevisionId, RevisionRow>();
    const missing: RevisionId[] = [];
    for (const id of new Set(ids)) {
      const row = this.revisionRowsRead.get(id);
      if (row) out.set(id, this.toRevision(row));
      else missing.push(id);
    }
    for (const part of chunks(missing, IN_LIST)) {
      for (const r of await this.all(`SELECT * FROM revisions WHERE document = ? AND id IN (${IN_MARKS})`, this.documentId, ...part)) out.set(r.id as string, this.toRevision(r));
    }
    return out;
  }

  async revisionsOf(branch: string, afterSeq = 0, upToSeq = Number.MAX_SAFE_INTEGER): Promise<RevisionRow[]> {
    const key = `revisions:of:${afterSeq}:${upToSeq}:${branch}`;
    const rows = await this.remember(key, () =>
      this.byMark(key, () => this.all('SELECT * FROM revisions WHERE document = ? AND branch = ? AND seq > ? AND seq <= ? ORDER BY seq', this.documentId, branch, afterSeq, upToSeq)),
    );
    return rows.map((r) => this.toRevision(r));
  }

  async allRevisions(afterSeq = 0, upToSeq = Number.MAX_SAFE_INTEGER): Promise<RevisionRow[]> {
    const key = `revisions:all:${afterSeq}:${upToSeq}`;
    const rows = await this.remember(key, () =>
      this.byMark(key, () => this.all('SELECT * FROM revisions WHERE document = ? AND seq > ? AND seq <= ? ORDER BY seq', this.documentId, afterSeq, upToSeq)),
    );
    return rows.map((r) => this.toRevision(r));
  }

  async revisionsWithChanges(branch: string | null, afterSeq = 0, upToSeq = Number.MAX_SAFE_INTEGER): Promise<RevisionWithChanges[]> {
    const revisions = branch === null ? await this.allRevisions(afterSeq, upToSeq) : await this.revisionsOf(branch, afterSeq, upToSeq);
    if (revisions.length === 0) return [];
    const from = 'SELECT c.* FROM changes c JOIN revisions r ON r.document = c.document AND r.id = c.revision WHERE c.document = ?';
    const rows =
      branch === null
        ? await this.byMark(`changes:all:${afterSeq}:${upToSeq}`, () => this.all(`${from} AND r.seq > ? AND r.seq <= ? ORDER BY r.seq, c.idx`, this.documentId, afterSeq, upToSeq))
        : await this.byMark(`changes:of:${afterSeq}:${upToSeq}:${branch}`, () =>
            this.all(`${from} AND r.branch = ? AND r.seq > ? AND r.seq <= ? ORDER BY r.seq, c.idx`, this.documentId, branch, afterSeq, upToSeq),
          );
    const byRevision = new Map<RevisionId, ChangeRow[]>(revisions.map((r) => [r.id, []]));
    for (const c of rows) byRevision.get(c.revision as string)?.push(this.toChange(c));
    return revisions.map((r) => ({ ...r, changes: byRevision.get(r.id)! }));
  }

  async branchOutline(branch: string): Promise<RevisionOutline[]> {
    // 변경마다 한 줄이고 칸은 작다. 원인은 되돌리기의 종류만 받는다(조작의 원인에는 조작 전체가 든다)
    const rows = await this.byMark(`outline:${branch}`, () =>
      this.all(
        `SELECT r.id, r.seq, r.kind, CASE WHEN r.kind IN ('undo', 'redo', 'withdraw', 'reinstate') THEN r.cause END AS cause, c.idx, c.owner
       FROM revisions r LEFT JOIN changes c ON c.document = r.document AND c.revision = r.id
       WHERE r.document = ? AND r.branch = ? ORDER BY r.seq, c.idx`,
        this.documentId,
        branch,
      ),
    );
    const out: RevisionOutline[] = [];
    for (const row of rows) {
      let last = out[out.length - 1];
      if (!last || last.id !== row.id) {
        last = { id: row.id as string, seq: Number(row.seq), kind: row.kind as RevisionRow['kind'], cause: parse(row.cause as string | null), owners: [] };
        out.push(last);
      }
      // 변경이 없는 revision(표시)은 idx 가 빈 줄 하나다. owner 가 null 인 것은 코어 record 의 변경이다
      if (row.idx === null || row.idx === undefined) continue;
      const owner = (row.owner as string | null) ?? null;
      if (!last.owners.includes(owner)) last.owners.push(owner);
    }
    return out;
  }

  async lastCommonRevision(kind: RevisionRow['kind']): Promise<RevisionRow | null> {
    const key = `revisions:last:${kind}`;
    const [row] = await this.remember(key, () =>
      this.byMark(key, () => this.all('SELECT * FROM revisions WHERE document = ? AND branch = ? AND kind = ? ORDER BY seq DESC LIMIT 1', this.documentId, COMMON, kind)),
    );
    return row ? this.toRevision(row) : null;
  }

  async changesOf(revision: RevisionId): Promise<ChangeRow[]> {
    const rows = await this.byMark(`changes:revision:${revision}`, () => this.all('SELECT * FROM changes WHERE document = ? AND revision = ? ORDER BY idx', this.documentId, revision));
    return rows.map((c) => this.toChange(c));
  }

  async changesOfRevisions(ids: RevisionId[]): Promise<Map<RevisionId, ChangeRow[]>> {
    const unique = [...new Set(ids)];
    const out = new Map<RevisionId, ChangeRow[]>(unique.map((id) => [id, []]));
    for (const part of chunks(unique, IN_LIST)) {
      const rows = await this.byMark(`changes:revisions:${part.join(',')}`, () =>
        this.all(`SELECT * FROM changes WHERE document = ? AND revision IN (${IN_MARKS}) ORDER BY revision, idx`, this.documentId, ...part),
      );
      for (const c of rows) out.get(c.revision as string)!.push(this.toChange(c));
    }
    return out;
  }

  async changeOfRecord(revision: RevisionId, record: RecordId): Promise<ChangeRow | null> {
    const row = await this.get('SELECT * FROM changes WHERE document = ? AND revision = ? AND record = ? ORDER BY idx LIMIT 1', this.documentId, revision, record);
    return row ? this.toChange(row) : null;
  }

  /** 캐시를 쓰면 작업의 변경의 짧은 모양(revision, record, idx, type, source_revision) 전체를 넣은 차례로 한 번 읽어 둔다. 아니면 null 이다. */
  private async changeList(): Promise<Row[] | null> {
    this.conn();
    if (!this.cache) return null;
    if (!this.changeRows) {
      this.changeRows = await this.all(`SELECT ${CHANGE_COLUMNS} FROM changes WHERE document = ? ORDER BY rowid`, this.documentId);
      this.learned = true;
    }
    return this.changeRows;
  }

  async changeSources(pairs: Array<{ revision: RevisionId; record: RecordId }>): Promise<Map<string, RevisionId | null>> {
    const list = await this.changeList();
    if (!list) return this.dbChangeSources(pairs);
    // changeOfRecord 처럼 idx 가 가장 앞선 변경의 것이다
    const wanted = new Set(pairs.map((p) => pairKey(p.revision, p.record)));
    const first = new Map<string, Row>();
    for (const c of list) {
      const key = pairKey(c.revision as string, c.record as string);
      if (!wanted.has(key)) continue;
      const cur = first.get(key);
      if (!cur || Number(c.idx) < Number(cur.idx)) first.set(key, c);
    }
    const out = new Map([...first].map(([key, c]) => [key, (c.source_revision as string | null) ?? null]));
    await this.shadow('changeSources', out, () => this.dbChangeSources(pairs));
    return out;
  }

  private async dbChangeSources(pairs: Array<{ revision: RevisionId; record: RecordId }>): Promise<Map<string, RevisionId | null>> {
    const out = new Map<string, RevisionId | null>();
    for (const part of chunks(uniquePairs(pairs), PAIR_LIST)) {
      const rows = await this.all(
        `SELECT revision, record, idx, source_revision FROM changes WHERE document = ? AND (${PAIR_MARKS}) ORDER BY revision, record, idx`,
        this.documentId,
        ...part.flatMap((p) => [p.revision, p.record]),
      );
      // changeOfRecord 처럼 idx 가 가장 앞선 변경의 것이다
      for (const r of rows) {
        const key = pairKey(r.revision as string, r.record as string);
        if (!out.has(key)) out.set(key, (r.source_revision as string | null) ?? null);
      }
    }
    return out;
  }

  async changesOfType(type: string): Promise<ChangeRow[]> {
    const rows = await this.byMark(`changes:type:${type}`, () => this.all('SELECT * FROM changes WHERE document = ? AND type = ? ORDER BY rowid', this.documentId, type));
    return rows.map((c) => this.toChange(c));
  }

  private toChange(c: Row): ChangeRow {
    return {
      record: c.record as string,
      type: c.type as string,
      owner: (c.owner as string | null) ?? null,
      before: currentContent(c.type as string, parse(c.before as string | null)),
      after: currentContent(c.type as string, parse(c.after as string | null)),
      position: parse(c.position as string | null) as ChangeRow['position'],
      sourceRevision: (c.source_revision as string | null) ?? null,
    };
  }

  /**
   * 변경을 만든 참여자는 합침 revision 이면 원래 revision 의 참여자이고, 원래 revision 이 없거나 참여자가 없으면 그 revision 의 참여자다.
   * 원래 revision 을 변경마다 묻지 않고 한 문장으로 잇는다.
   */
  async commonChangesAfter(seq: number, records?: RecordId[]): Promise<Array<ChangeRow & { revision: RevisionId; seq: number; author: string | null }>> {
    const select = `SELECT c.*, r.seq AS revision_seq, COALESCE(s.participant, r.participant) AS author FROM changes c
       JOIN revisions r ON r.document = c.document AND r.id = c.revision
       LEFT JOIN revisions s ON s.document = c.document AND s.id = c.source_revision
       WHERE c.document = ? AND r.branch = ? AND r.seq > ?`;
    let rows: Row[];
    if (records === undefined) rows = await this.all(`${select} ORDER BY r.seq, c.idx`, this.documentId, COMMON, seq);
    else {
      rows = [];
      for (const part of chunks([...new Set(records)], IN_LIST)) rows.push(...(await this.all(`${select} AND c.record IN (${IN_MARKS}) ORDER BY r.seq, c.idx`, this.documentId, COMMON, seq, ...part)));
      // 묶음이 여럿이면 묶음마다의 차례를 합쳐 다시 맞춘다
      rows.sort((a, b) => Number(a.revision_seq) - Number(b.revision_seq) || Number(a.idx) - Number(b.idx));
    }
    return rows.map((c) => ({ ...this.toChange(c), revision: c.revision as string, seq: Number(c.revision_seq), author: (c.author as string | null) ?? null }));
  }

  // records, overlays
  /** 한 요청이 여러 번 부르므로(인스턴스, 편집 인스턴스, 상태) 이 저장 작업 안에서는 한 번만 읽는다. 쓰면 다시 읽지 않고 쓴 줄로 고친다. */
  async commonRecords(): Promise<StoredRecord[]> {
    this.conn();
    if (this.recordRows) {
      const out = this.recordRows.map((r) => this.toRecord(r));
      await this.shadow('commonRecords', out, async () => (await this.dbRecords()).map((r) => this.toRecord(r)));
      return out;
    }
    this.recordRows = await this.dbRecords();
    if (this.cache) this.learned = true;
    return this.recordRows.map((r) => this.toRecord(r));
  }

  private dbRecords(): Promise<Row[]> {
    return this.all('SELECT * FROM records WHERE document = ? ORDER BY id', this.documentId);
  }

  /** 그 종류의 공통 record. 전체를 이미 읽었으면 그것에서 거르고, 아니면 그 종류만 한 번 묻는다. 전체의 기억은 채우지 않는다. */
  async commonRecordsOfType(type: string): Promise<StoredRecord[]> {
    this.conn();
    if (this.recordRows) {
      const out = this.recordRows.filter((r) => r.type === type).map((r) => this.toRecord(r));
      await this.shadow('commonRecordsOfType', out, async () => (await this.all('SELECT * FROM records WHERE document = ? AND type = ? ORDER BY id', this.documentId, type)).map((r) => this.toRecord(r)));
      return out;
    }
    let rows = this.typedRows.get(type);
    if (!rows) {
      rows = await this.all('SELECT * FROM records WHERE document = ? AND type = ? ORDER BY id', this.documentId, type);
      this.typedRows.set(type, rows);
    }
    return rows.map((r) => this.toRecord(r));
  }

  /** 그 id 의 공통 record. 전체를 이미 읽었으면 그것에서 거르고, 아니면 그 id 만 묻는다. 전체의 기억은 채우지 않는다. */
  async commonRecordsByIds(ids: RecordId[]): Promise<StoredRecord[]> {
    this.conn();
    const wanted = [...new Set(ids)];
    if (this.recordRows) {
      const set = new Set(wanted);
      const out = this.recordRows.filter((r) => set.has(r.id as string)).map((r) => this.toRecord(r));
      await this.shadow('commonRecordsByIds', out, async () => (await this.dbRecordsByIds(wanted)).map((r) => this.toRecord(r)));
      return out;
    }
    return (await this.dbRecordsByIds(wanted)).map((r) => this.toRecord(r));
  }

  private async dbRecordsByIds(wanted: RecordId[]): Promise<Row[]> {
    const rows: Row[] = [];
    for (const part of chunks(wanted, IN_LIST)) rows.push(...(await this.all(`SELECT * FROM records WHERE document = ? AND id IN (${IN_MARKS}) ORDER BY id`, this.documentId, ...part)));
    // 묶음이 여럿이면 묶음마다의 차례를 합쳐 다시 맞춘다
    if (wanted.length > IN_LIST) rows.sort((a, b) => byteOrder(a.id as string, b.id as string));
    return rows;
  }

  private toRecord(r: Row): StoredRecord {
    return {
      id: r.id as string,
      type: r.type as string,
      owner: (r.owner as string | null) ?? null,
      content: currentContent(r.type as string, JSON.parse(r.content as string)),
      rev: r.rev as string,
    };
  }

  async putCommonRecord(rec: StoredRecord): Promise<void> {
    this.typedRows.clear();
    const content = JSON.stringify(rec.content);
    await this.run(
      `INSERT INTO records (document, id, type, owner, content, rev) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (document, id) DO UPDATE SET type = excluded.type, owner = excluded.owner, content = excluded.content, rev = excluded.rev`,
      this.documentId,
      rec.id,
      rec.type,
      rec.owner,
      content,
      rec.rev,
    );
    this.wrote = true;
    // 기억한 전체는 넣은 글 그대로의 줄로 고친다. 다시 읽은 줄과 같고 차례도 ORDER BY id 와 같다
    if (this.recordRows) {
      const rows = (this.recordRows = this.writable(this.recordRows));
      const row: Row = { document: this.documentId, id: rec.id, type: rec.type, owner: rec.owner, content, rev: rec.rev };
      const at = sortedIndex(rows, rec.id);
      if (rows[at]?.id === rec.id) rows[at] = row;
      else rows.splice(at, 0, row);
    }
  }

  async deleteCommonRecord(id: RecordId): Promise<void> {
    this.typedRows.clear();
    await this.run('DELETE FROM records WHERE document = ? AND id = ?', this.documentId, id);
    this.wrote = true;
    if (this.recordRows) {
      const rows = (this.recordRows = this.writable(this.recordRows));
      const at = sortedIndex(rows, id);
      if (rows[at]?.id === id) rows.splice(at, 1);
    }
  }

  /**
   * 공통 record 여러 개를 차례대로 넣거나(record) 지운다(null). putCommonRecord 와 deleteCommonRecord 를 차례대로 부른 것과 끝 상태가 같다.
   * 넣기와 지우기는 그 줄 전체를 정하므로 같은 id 는 마지막 것만 쓴다. 넣을 것은 여러 줄을 한 문장으로, 지울 것은 IN 으로 보낸다(합치기
   * revision 은 record 수백 개를 바꾼다. 원격 DB 는 문장마다 왕복한다).
   */
  async applyCommonRecords(items: Array<{ id: RecordId; record: StoredRecord | null }>): Promise<void> {
    if (items.length === 0) return;
    this.typedRows.clear();
    const last = new Map<RecordId, StoredRecord | null>();
    for (const it of items) last.set(it.id, it.record);
    const rows: Row[] = [];
    const removed: RecordId[] = [];
    for (const [id, rec] of last) {
      if (rec) rows.push({ document: this.documentId, id, type: rec.type, owner: rec.owner, content: JSON.stringify(rec.content), rev: rec.rev });
      else removed.push(id);
    }
    for (const part of insertBatches(rows, (r) => textBytes(r.content as string))) {
      await this.run(
        `${insertRowsSql('INSERT INTO records (document, id, type, owner, content, rev)', 6, part.length)}
       ON CONFLICT (document, id) DO UPDATE SET type = excluded.type, owner = excluded.owner, content = excluded.content, rev = excluded.rev`,
        ...part.flatMap((r) => [r.document, r.id, r.type, r.owner, r.content, r.rev]),
      );
    }
    for (const part of chunks(removed, IN_LIST)) await this.run(`DELETE FROM records WHERE document = ? AND id IN (${IN_MARKS})`, this.documentId, ...part);
    this.wrote = true;
    // 기억한 전체는 putCommonRecord, deleteCommonRecord 처럼 넣은 글 그대로의 줄로 고친다
    if (this.recordRows) {
      const kept = (this.recordRows = this.writable(this.recordRows));
      for (const r of rows) {
        const at = sortedIndex(kept, r.id as string);
        if (kept[at]?.id === r.id) kept[at] = r;
        else kept.splice(at, 0, r);
      }
      for (const id of removed) {
        const at = sortedIndex(kept, id);
        if (kept[at]?.id === id) kept.splice(at, 1);
      }
    }
  }

  /** 캐시를 쓰면 참여자마다 읽은 줄을 기억하고, 다시 만들면(replaceOverlay) 만든 줄로 바꾼다. */
  async overlay(participant: string): Promise<OverlayRow[]> {
    this.conn();
    const kept = this.overlayRows.get(participant);
    if (kept) {
      const out = kept.map((r) => this.toOverlay(r));
      await this.shadow('overlay', out, async () => (await this.dbOverlay(participant)).map((r) => this.toOverlay(r)));
      return out;
    }
    const rows = await this.dbOverlay(participant);
    if (this.cache) {
      this.overlayRows.set(participant, rows);
      this.learned = true;
    }
    return rows.map((r) => this.toOverlay(r));
  }

  private dbOverlay(participant: string): Promise<Row[]> {
    return this.all('SELECT * FROM overlays WHERE document = ? AND participant = ? ORDER BY id', this.documentId, participant);
  }

  private toOverlay(r: Row): OverlayRow {
    return {
      id: r.id as string,
      type: r.type as string,
      owner: (r.owner as string | null) ?? null,
      content: currentContent(r.type as string, parse(r.content as string | null)),
      rev: r.rev as string,
    };
  }

  async replaceOverlay(participant: string, rows: OverlayRow[]): Promise<void> {
    await this.run('DELETE FROM overlays WHERE document = ? AND participant = ?', this.documentId, participant);
    // 남은 revision 이 수백 개면 줄도 수백 개다. 줄마다 왕복하지 않게 여러 줄을 한 문장으로 넣는다(INSERT_ROWS)
    for (const part of insertParts(rows)) {
      await this.run(
        insertRowsSql('INSERT INTO overlays (document, participant, id, type, owner, content, rev)', 7, part.length),
        ...part.flatMap((r) => [this.documentId, participant, r.id, r.type, r.owner, text(r.content), r.rev]),
      );
    }
    this.wrote = true;
    // 지운 뒤 넣은 줄이 그 참여자의 overlay 전부다. 넣은 글 그대로의 줄을 ORDER BY id 의 차례로 둔다
    if (this.cache) {
      const kept = rows.map((r): Row => ({ document: this.documentId, participant, id: r.id, type: r.type, owner: r.owner ?? null, content: text(r.content), rev: r.rev }));
      this.overlayRows.set(participant, kept.sort((a, b) => byteOrder(a.id as string, b.id as string)));
    }
  }

  // ref_index. 캐시를 쓰면 작업의 색인 전체를 넣은 차례로 한 번 읽어 두고(큰 소설 작업에서 11,760줄), 넣은 줄을 뒤에 붙인다
  async insertRefs(revision: RevisionId, refs: ContentRef[], extractorVersion: string): Promise<void> {
    await this.insertRefsMany([{ revision, refs, extractorVersion }]);
  }

  /**
   * 여러 revision 의 참조를 차례대로 넣는다. insertRefs 를 차례대로 부른 것과 같고, 줄마다 왕복하지 않게 여러 줄을 한 문장으로 넣는다(합치기
   * revision 은 record 수백 개의 참조를 옮겨 적는다). INSERT OR IGNORE 이므로 열쇠가 이미 있거나 앞 줄과 겹치는 줄은 넣지 않는다.
   */
  async insertRefsMany(items: Array<{ revision: RevisionId; refs: ContentRef[]; extractorVersion: string }>): Promise<void> {
    const rows = items.flatMap(({ revision, refs, extractorVersion }) => refs.map((r) => [this.documentId, revision, r.from, r.to, r.kind, extractorVersion, r.soft ? 1 : 0]));
    for (const part of insertParts(rows)) {
      await this.run(insertRowsSql('INSERT OR IGNORE INTO ref_index (document, revision, record, target, kind, extractor_version, soft)', 7, part.length), ...part.flat());
    }
    this.wrote = true;
    if (this.refRows) {
      // INSERT OR IGNORE 처럼 열쇠가 이미 있는 줄은 넣지 않는다
      const kept = (this.refRows = this.writable(this.refRows));
      const keys = (this.refKeys ??= new Set(kept.map(refRowKey)));
      for (const v of rows) {
        const row: Row = { revision: v[1], record: v[2], target: v[3], kind: v[4], extractor_version: v[5], soft: v[6] };
        const key = refRowKey(row);
        if (keys.has(key)) continue;
        keys.add(key);
        kept.push(row);
      }
    }
  }

  /** 캐시를 쓰면 작업의 참조 색인 전체(넣은 차례)를 한 번 읽어 둔다. 아니면 null 이다. */
  private async refList(): Promise<Row[] | null> {
    this.conn();
    if (!this.cache) return null;
    if (!this.refRows) {
      this.refRows = await this.all(`SELECT ${REF_COLUMNS} FROM ref_index WHERE document = ? ORDER BY rowid`, this.documentId);
      this.refKeys = null;
      this.learned = true;
    }
    return this.refRows;
  }

  async refsOfRevision(revision: RevisionId): Promise<Array<ContentRef & { extractorVersion: string }>> {
    const list = await this.refList();
    if (!list) return this.dbRefsOfRevision(revision);
    const out = list
      .filter((r) => r.revision === revision)
      .sort(byColumns('record', 'target', 'kind'))
      .map((r) => ({ ...refOf(r), extractorVersion: r.extractor_version as string }));
    await this.shadow('refsOfRevision', out, () => this.dbRefsOfRevision(revision));
    return out;
  }

  private async dbRefsOfRevision(revision: RevisionId): Promise<Array<ContentRef & { extractorVersion: string }>> {
    const rows = await this.all('SELECT * FROM ref_index WHERE document = ? AND revision = ? ORDER BY record, target, kind', this.documentId, revision);
    return rows.map((r) => ({ ...refOf(r), extractorVersion: r.extractor_version as string }));
  }

  async refsFromRecordAt(revision: RevisionId, record: RecordId): Promise<ContentRef[]> {
    const list = await this.refList();
    if (!list) return this.dbRefsFromRecordAt(revision, record);
    const out = list
      .filter((r) => r.revision === revision && r.record === record)
      .sort(byColumns('target', 'kind'))
      .map(refOf);
    await this.shadow('refsFromRecordAt', out, () => this.dbRefsFromRecordAt(revision, record));
    return out;
  }

  private async dbRefsFromRecordAt(revision: RevisionId, record: RecordId): Promise<ContentRef[]> {
    const rows = await this.all('SELECT * FROM ref_index WHERE document = ? AND revision = ? AND record = ? ORDER BY target, kind', this.documentId, revision, record);
    return rows.map(refOf);
  }

  async refsToTarget(target: RecordId): Promise<Array<ContentRef & { revision: RevisionId }>> {
    const list = await this.refList();
    if (!list) return this.dbRefsToTarget(target);
    const out = list.filter((r) => r.target === target).map((r) => ({ ...refOf(r), revision: r.revision as string }));
    await this.shadow('refsToTarget', out, () => this.dbRefsToTarget(target));
    return out;
  }

  private async dbRefsToTarget(target: RecordId): Promise<Array<ContentRef & { revision: RevisionId }>> {
    const rows = await this.all('SELECT * FROM ref_index WHERE document = ? AND target = ? ORDER BY rowid', this.documentId, target);
    return rows.map((r) => ({ ...refOf(r), revision: r.revision as string }));
  }

  async refsToTargets(targets: RecordId[]): Promise<Map<RecordId, Array<ContentRef & { revision: RevisionId }>>> {
    const list = await this.refList();
    if (!list) return this.dbRefsToTargets(targets);
    const out = new Map<RecordId, Array<ContentRef & { revision: RevisionId }>>([...new Set(targets)].map((t) => [t, []]));
    for (const r of list) out.get(r.target as string)?.push({ ...refOf(r), revision: r.revision as string });
    await this.shadow('refsToTargets', out, () => this.dbRefsToTargets(targets));
    return out;
  }

  private async dbRefsToTargets(targets: RecordId[]): Promise<Map<RecordId, Array<ContentRef & { revision: RevisionId }>>> {
    const unique = [...new Set(targets)];
    const out = new Map<RecordId, Array<ContentRef & { revision: RevisionId }>>(unique.map((t) => [t, []]));
    for (const part of chunks(unique, IN_LIST)) {
      const rows = await this.all(`SELECT * FROM ref_index WHERE document = ? AND target IN (${IN_MARKS}) ORDER BY rowid`, this.documentId, ...part);
      for (const r of rows) out.get(r.target as string)!.push({ ...refOf(r), revision: r.revision as string });
    }
    return out;
  }

  async refsFromRecordsAt(pairs: Array<{ revision: RevisionId; record: RecordId }>): Promise<Map<string, ContentRef[]>> {
    const list = await this.refList();
    if (!list) return this.dbRefsFromRecordsAt(pairs);
    const found = new Map<string, Row[]>(uniquePairs(pairs).map((p) => [pairKey(p.revision, p.record), []]));
    for (const r of list) found.get(pairKey(r.revision as string, r.record as string))?.push(r);
    const out = new Map([...found].map(([key, rows]) => [key, rows.sort(byColumns('target', 'kind')).map(refOf)]));
    await this.shadow('refsFromRecordsAt', out, () => this.dbRefsFromRecordsAt(pairs));
    return out;
  }

  private async dbRefsFromRecordsAt(pairs: Array<{ revision: RevisionId; record: RecordId }>): Promise<Map<string, ContentRef[]>> {
    const unique = uniquePairs(pairs);
    const out = new Map<string, ContentRef[]>(unique.map((p) => [pairKey(p.revision, p.record), []]));
    for (const part of chunks(unique, PAIR_LIST)) {
      const rows = await this.all(
        `SELECT * FROM ref_index WHERE document = ? AND (${PAIR_MARKS}) ORDER BY revision, record, target, kind`,
        this.documentId,
        ...part.flatMap((p) => [p.revision, p.record]),
      );
      for (const r of rows) out.get(pairKey(r.revision as string, r.record as string))!.push(refOf(r));
    }
    return out;
  }

  async lastTypeOf(record: RecordId): Promise<string | null> {
    if (await this.changeList()) return (await this.lastTypesOf([record])).get(record) ?? null;
    const r = (await this.get('SELECT type FROM changes WHERE document = ? AND record = ? ORDER BY rowid DESC LIMIT 1', this.documentId, record)) as { type: string } | undefined;
    return r?.type ?? null;
  }

  async lastTypesOf(records: RecordId[]): Promise<Map<RecordId, string>> {
    const list = await this.changeList();
    if (!list) return this.dbLastTypesOf(records);
    // 넣은 차례로 보아 record 마다 마지막 줄의 type 이 남게 한다
    const wanted = new Set(records);
    const out = new Map<RecordId, string>();
    for (const c of list) if (wanted.has(c.record as string)) out.set(c.record as string, c.type as string);
    await this.shadow('lastTypesOf', out, () => this.dbLastTypesOf(records));
    return out;
  }

  private async dbLastTypesOf(records: RecordId[]): Promise<Map<RecordId, string>> {
    const out = new Map<RecordId, string>();
    for (const part of chunks([...new Set(records)], IN_LIST)) {
      // 넣은 차례로 읽어 record 마다 마지막 줄의 type 이 남게 한다
      for (const r of await this.all(`SELECT record, type FROM changes WHERE document = ? AND record IN (${IN_MARKS}) ORDER BY rowid`, this.documentId, ...part)) out.set(r.record as string, r.type as string);
    }
    return out;
  }

  async deleteRefsOfRevision(revision: RevisionId): Promise<void> {
    await this.run('DELETE FROM ref_index WHERE document = ? AND revision = ?', this.documentId, revision);
    this.wrote = true;
    if (this.refRows) {
      this.refRows = this.refRows.filter((r) => r.revision !== revision);
      this.refKeys = null;
    }
  }

  // merges
  async insertMerge(mergeRevision: RevisionId, participantRevision: RevisionId, mode: 'original' | 'correction'): Promise<void> {
    await this.insertMerges(mergeRevision, [{ participantRevision, mode }]);
  }

  /** 합치기 revision 하나에 든 참여자 revision 들. insertMerge 를 차례대로 부른 것과 같고 여러 줄을 한 문장으로 넣는다. */
  async insertMerges(mergeRevision: RevisionId, entries: Array<{ participantRevision: RevisionId; mode: 'original' | 'correction' }>): Promise<void> {
    this.markRowsWritten();
    for (const part of insertParts(entries)) {
      await this.run(
        insertRowsSql('INSERT INTO merges (document, merge_revision, participant_revision, mode)', 4, part.length),
        ...part.flatMap((e) => [this.documentId, mergeRevision, e.participantRevision, e.mode]),
      );
    }
  }

  async mergesUpTo(seq: number): Promise<Array<{ mergeRevision: RevisionId; participantRevision: RevisionId; mode: string }>> {
    const rows = (await this.byMark(`merges:${seq}`, () =>
      this.all(
        `SELECT m.merge_revision, m.participant_revision, m.mode FROM merges m
       JOIN revisions r ON r.document = m.document AND r.id = m.merge_revision
       WHERE m.document = ? AND r.seq <= ? ORDER BY r.seq, m.participant_revision`,
        this.documentId,
        seq,
      ),
    )) as Array<Record<string, string>>;
    return rows.map((r) => ({ mergeRevision: r.merge_revision, participantRevision: r.participant_revision, mode: r.mode }));
  }

  // conflicts
  async insertConflict(c: Conflict): Promise<void> {
    this.forget('conflicts');
    await this.run('INSERT INTO conflicts (document, id, record, reason, sides, resolved_by) VALUES (?, ?, ?, ?, ?, NULL)', this.documentId, c.id, c.record, c.reason, JSON.stringify(c.sides));
  }

  private toConflict(r: Row): Conflict {
    return {
      id: r.id as string,
      record: r.record as string,
      reason: r.reason as Conflict['reason'],
      sides: JSON.parse(r.sides as string),
      resolvedBy: (r.resolved_by as string | null) ?? null,
    };
  }

  async openConflicts(): Promise<Conflict[]> {
    const rows = await this.remember('conflicts:open', () => this.all(OPEN_CONFLICTS_SQL, this.documentId));
    return rows.map((r) => this.toConflict(r));
  }

  async conflict(id: string): Promise<Conflict | null> {
    const r = await this.get('SELECT * FROM conflicts WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toConflict(r) : null;
  }

  async resolveConflict(id: string, by: RevisionId): Promise<void> {
    this.forget('conflicts');
    await this.run('UPDATE conflicts SET resolved_by = ? WHERE document = ? AND id = ?', by, this.documentId, id);
  }

  async updateConflictSides(id: string, sides: Conflict['sides']): Promise<void> {
    this.forget('conflicts');
    await this.run('UPDATE conflicts SET sides = ? WHERE document = ? AND id = ?', JSON.stringify(sides), this.documentId, id);
  }

  // requests
  async findRequest(participant: string, requestId: string): Promise<{ hash: string; response: unknown } | null> {
    const r = (await this.get('SELECT hash, response FROM requests WHERE document = ? AND participant = ? AND request_id = ?', this.documentId, participant, requestId)) as
      | { hash: string; response: string }
      | undefined;
    return r ? { hash: r.hash, response: JSON.parse(r.response) } : null;
  }

  async saveRequest(participant: string, requestId: string, hash: string, response: unknown, mergeBase: RevisionId): Promise<void> {
    await this.run(
      'INSERT INTO requests (document, participant, request_id, hash, response, merge_base) VALUES (?, ?, ?, ?, ?, ?)',
      this.documentId,
      participant,
      requestId,
      hash,
      JSON.stringify(response),
      mergeBase,
    );
  }

  async lastMergeBaseSeq(participant: string): Promise<number> {
    const rows = (await this.all('SELECT merge_base FROM requests WHERE document = ? AND participant = ?', this.documentId, participant)) as Array<{ merge_base: string }>;
    return rows.reduce((max, r) => Math.max(max, Number(r.merge_base.slice(1))), 0);
  }

  // notices
  async insertNotice(seq: number, idx: number, participant: string, notice: Notice): Promise<void> {
    await this.run('INSERT INTO notices (document, seq, idx, participant, notice) VALUES (?, ?, ?, ?, ?)', this.documentId, seq, idx, participant, JSON.stringify(notice));
  }

  async noticesFor(participant: string, afterSeq: number): Promise<Notice[]> {
    const rows = (await this.all('SELECT notice FROM notices WHERE document = ? AND participant = ? AND seq > ? ORDER BY seq, idx', this.documentId, participant, afterSeq)) as Array<{
      notice: string;
    }>;
    return rows.map((r) => JSON.parse(r.notice));
  }

  // blobs. 이 저장 작업과 함께 저장되고 함께 버려진다.
  async putBlob(content: string): Promise<string> {
    const digest = createHash('sha256').update(content, 'utf8').digest('hex');
    await this.run('INSERT OR IGNORE INTO blobs (digest, content) VALUES (?, ?)', digest, Buffer.from(content, 'utf8'));
    return digest;
  }

  async blob(digest: string): Promise<string | null> {
    const r = (await this.get('SELECT content FROM blobs WHERE digest = ?', digest)) as { content: Buffer } | undefined;
    return r ? Buffer.from(r.content).toString('utf8') : null;
  }

  async putBlobBytes(bytes: Uint8Array): Promise<string> {
    const digest = createHash('sha256').update(bytes).digest('hex');
    await this.run('INSERT OR IGNORE INTO blobs (digest, content) VALUES (?, ?)', digest, Buffer.from(bytes));
    return digest;
  }

  async blobBytes(digest: string): Promise<Buffer | null> {
    const r = (await this.get('SELECT content FROM blobs WHERE digest = ?', digest)) as { content: Buffer } | undefined;
    return r ? Buffer.from(r.content) : null;
  }

  // generations, artifacts, selections. 모두 이 작업 안에서만 찾는다(030 2.1절).
  async insertGeneration(g: GenerationRow): Promise<void> {
    await this.run(
      `INSERT INTO generations (document, id, common_rev, participant_rev, unconfirmed, scope, status, participant, request_id, medium, material, material_key, sections, body_digest, artifact, created_at, instance)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.documentId,
      g.id,
      g.commonRev,
      g.participantRev,
      g.unconfirmed ? 1 : 0,
      text(g.scope),
      g.status,
      g.participant,
      g.requestId,
      g.medium,
      g.material,
      g.materialKey,
      JSON.stringify(g.sections),
      g.bodyDigest,
      g.artifact,
      g.createdAt,
      g.instance,
    );
  }

  async generation(id: string): Promise<GenerationRow | null> {
    const r = await this.get('SELECT * FROM generations WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toGeneration(r) : null;
  }

  async openGenerations(): Promise<GenerationRow[]> {
    // generations 는 넣은 차례 칸이 없는 표라 시작한 때와 id 로 차례를 정한다
    const rows = await this.all("SELECT * FROM generations WHERE document = ? AND status = 'open' ORDER BY created_at, id", this.documentId);
    return rows.map((r) => this.toGeneration(r));
  }

  private toGeneration(r: Row): GenerationRow {
    return {
      id: r.id as string,
      commonRev: r.common_rev as string,
      participantRev: r.participant_rev as string,
      unconfirmed: Number(r.unconfirmed) === 1,
      scope: parse(r.scope as string | null) as string[] | null,
      status: r.status as GenerationRow['status'],
      participant: r.participant as string,
      requestId: r.request_id as string,
      medium: r.medium as string,
      material: r.material as string,
      materialKey: (r.material_key as string | null) ?? null,
      sections: JSON.parse((r.sections as string | null) ?? '[]'),
      bodyDigest: (r.body_digest as string | null) ?? null,
      artifact: (r.artifact as string | null) ?? null,
      createdAt: r.created_at as string,
      instance: (r.instance as string | null) ?? null,
    };
  }

  async finishGeneration(id: string, bodyDigest: string, artifact: string): Promise<void> {
    await this.run("UPDATE generations SET status = 'done', body_digest = ?, artifact = ? WHERE document = ? AND id = ?", bodyDigest, artifact, this.documentId, id);
  }

  async closeGenerations(ids: string[]): Promise<void> {
    for (const id of ids) await this.run("UPDATE generations SET status = 'closed' WHERE document = ? AND id = ? AND status = 'open'", this.documentId, id);
  }

  async insertArtifact(a: ArtifactRow): Promise<void> {
    await this.run(
      'INSERT INTO artifacts (document, id, medium, digest, generation, scope, mapping, missing, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      this.documentId,
      a.id,
      a.medium,
      a.digest,
      a.generation,
      text(a.scope),
      JSON.stringify(a.mapping),
      JSON.stringify(a.missing),
      a.createdBy,
      a.createdAt,
    );
  }

  private toArtifact(r: Row): ArtifactRow {
    return {
      id: r.id as string,
      medium: r.medium as string,
      digest: r.digest as string,
      generation: r.generation as string,
      scope: parse(r.scope as string | null) as string[] | null,
      mapping: JSON.parse((r.mapping as string | null) ?? '[]'),
      missing: JSON.parse((r.missing as string | null) ?? '[]'),
      createdBy: r.created_by as string,
      createdAt: r.created_at as string,
    };
  }

  async artifact(id: string): Promise<ArtifactRow | null> {
    const r = await this.get('SELECT * FROM artifacts WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toArtifact(r) : null;
  }

  async artifacts(): Promise<ArtifactRow[]> {
    const rows = await this.all('SELECT * FROM artifacts WHERE document = ? ORDER BY rowid DESC', this.documentId);
    return rows.map((r) => this.toArtifact(r));
  }

  async insertSelection(sel: Omit<SelectionRow, 'current'>): Promise<void> {
    await this.clearCurrentSelection(sel.participant);
    this.forget('selections');
    await this.run(
      'INSERT INTO selections (document, id, participant, artifact, position, target, words, text, created_at, current) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)',
      this.documentId,
      sel.id,
      sel.participant,
      sel.artifact,
      JSON.stringify(sel.position),
      JSON.stringify(sel.targets),
      sel.words,
      sel.text,
      sel.createdAt,
    );
  }

  async clearCurrentSelection(participant: string): Promise<boolean> {
    this.forget('selections');
    const text = await this.run('UPDATE selections SET current = 0 WHERE document = ? AND participant = ? AND current = 1', this.documentId, participant);
    const concept = await this.run('UPDATE concept_selections SET current = 0 WHERE document = ? AND participant = ? AND current = 1', this.documentId, participant);
    return text + concept > 0;
  }

  async insertConceptSelection(sel: Omit<ConceptSelectionRow, 'current' | 'redrawn' | 'redrawnAt'>): Promise<void> {
    await this.clearCurrentSelection(sel.participant);
    this.forget('selections');
    await this.run(
      'INSERT INTO concept_selections (document, id, participant, instance, base, role, said, records, payload, redrawn, redrawn_at, created_at, current) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 1)',
      this.documentId,
      sel.id,
      sel.participant,
      sel.instance,
      sel.base,
      sel.role,
      sel.said,
      JSON.stringify(sel.records),
      JSON.stringify(sel.payload),
      sel.createdAt,
    );
  }

  private toConceptSelection(r: Row): ConceptSelectionRow {
    return {
      id: r.id as string,
      participant: r.participant as string,
      instance: r.instance as string,
      base: r.base as string,
      role: r.role as 'change' | 'reference',
      said: (r.said as string | null) ?? null,
      records: JSON.parse(r.records as string),
      payload: JSON.parse(r.payload as string),
      redrawn: parse(r.redrawn as string | null),
      redrawnAt: (r.redrawn_at as string | null) ?? null,
      createdAt: r.created_at as string,
      current: Number(r.current) === 1,
    };
  }

  async conceptSelection(id: string): Promise<ConceptSelectionRow | null> {
    const r = await this.get('SELECT * FROM concept_selections WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toConceptSelection(r) : null;
  }

  /** 시작 묶음에서 작업의 지금 선택을 함께 읽었으면 그것에서 고른다. 참여자마다 많아야 하나다. */
  async currentConceptSelection(participant: string): Promise<ConceptSelectionRow | null> {
    const all = this.asked.get('selections:concept') as Promise<Row[]> | undefined;
    const r = all
      ? (await all).find((x) => x.participant === participant)
      : await this.get('SELECT * FROM concept_selections WHERE document = ? AND participant = ? AND current = 1', this.documentId, participant);
    return r ? this.toConceptSelection(r) : null;
  }

  async setConceptMeasurement(id: string, redrawn: unknown, at: string): Promise<void> {
    this.forget('selections');
    await this.run('UPDATE concept_selections SET redrawn = ?, redrawn_at = ? WHERE document = ? AND id = ?', JSON.stringify(redrawn), at, this.documentId, id);
  }

  async insertOutput(o: OutputRow): Promise<void> {
    await this.run(
      'INSERT INTO outputs (document, id, instance, base, format, media_type, file_name, digest, bytes, basis, created_by, created_at, assets, path, remake, vcs_commit, copies) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      this.documentId,
      o.id,
      o.instance,
      o.base,
      o.format,
      o.mediaType,
      o.fileName,
      o.digest,
      o.bytes,
      JSON.stringify(o.basis ?? null),
      o.createdBy,
      o.createdAt,
      o.assets?.length ? JSON.stringify(o.assets) : null,
      o.path ?? null,
      o.remake ? JSON.stringify(o.remake) : null,
      o.vcsCommit ?? null,
      o.copies?.length ? JSON.stringify(o.copies) : null,
    );
  }

  private toOutput(r: Row): OutputRow {
    const assets = parse(r.assets as string | null) as OutputFileAsset[] | null;
    const remake = parse((r.remake as string | null) ?? null) as OutputRemake | null;
    // 사본의 목록은 모양이 맞는 것만 읽는다(가져온 파일의 줄은 무엇이든 적을 수 있다)
    const listed = parse((r.copies as string | null) ?? null);
    const copies = Array.isArray(listed) ? listed.filter(isOutputCopy) : [];
    return {
      id: r.id as string,
      instance: r.instance as string,
      base: r.base as string,
      format: r.format as string,
      mediaType: r.media_type as string,
      fileName: r.file_name as string,
      digest: r.digest as string,
      bytes: Number(r.bytes),
      basis: parse(r.basis as string | null),
      createdBy: r.created_by as string,
      createdAt: r.created_at as string,
      ...(assets?.length ? { assets } : {}),
      ...(typeof r.path === 'string' ? { path: r.path } : {}),
      ...(remake && typeof remake.text === 'string' ? { remake } : {}),
      ...(typeof r.vcs_commit === 'string' ? { vcsCommit: r.vcs_commit } : {}),
      ...(copies.length ? { copies } : {}),
    };
  }

  async setOutputFile(id: string, digest: string, bytes: number): Promise<void> {
    await this.run('UPDATE outputs SET digest = ?, bytes = ? WHERE document = ? AND id = ?', digest, bytes, this.documentId, id);
  }

  async setOutputCopies(id: string, copies: OutputCopy[]): Promise<void> {
    await this.run('UPDATE outputs SET copies = ? WHERE document = ? AND id = ?', copies.length ? JSON.stringify(copies) : null, this.documentId, id);
  }

  async workFolder(computer: string): Promise<{ path: string; setAt: string } | null> {
    const r = await this.get('SELECT path, set_at FROM work_folders WHERE document = ? AND computer = ?', this.documentId, computer);
    return r ? { path: r.path as string, setAt: r.set_at as string } : null;
  }

  async setWorkFolder(computer: string, path: string, at: string): Promise<void> {
    if ((await this.run('UPDATE work_folders SET path = ?, set_at = ? WHERE document = ? AND computer = ?', path, at, this.documentId, computer)) > 0) return;
    await this.run('INSERT INTO work_folders (document, computer, path, set_at) VALUES (?, ?, ?, ?)', this.documentId, computer, path, at);
  }

  async workAccess(): Promise<string[]> {
    const ids = (await this.all('SELECT participant FROM work_access WHERE document = ?', this.documentId)).map((r) => r.participant as string);
    return ids.sort(byteOrder);
  }

  async setWorkAccess(participant: string, allowed: boolean, at: string): Promise<boolean> {
    if (!allowed) return (await this.run('DELETE FROM work_access WHERE document = ? AND participant = ?', this.documentId, participant)) > 0;
    if (await this.get('SELECT participant FROM work_access WHERE document = ? AND participant = ?', this.documentId, participant)) return false;
    await this.run('INSERT INTO work_access (document, participant, allowed_at) VALUES (?, ?, ?)', this.documentId, participant, at);
    return true;
  }

  async output(id: string): Promise<OutputRow | null> {
    const r = await this.get('SELECT * FROM outputs WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toOutput(r) : null;
  }

  async outputs(): Promise<OutputRow[]> {
    const rows = await this.all('SELECT * FROM outputs WHERE document = ? ORDER BY rowid DESC', this.documentId);
    return rows.map((r) => this.toOutput(r));
  }

  // 작업의 파일(files). 모두 이 작업 안에서만 찾는다
  async insertWorkFile(f: WorkFileRow): Promise<void> {
    this.forget('files');
    await this.run(
      `INSERT INTO files (document, id, digest, media_type, kind, encoding, bytes, file_name, width, height, reduced_kind, reduced, large, original_removed_at, kept_unused_at, created_by, created_at, location, path, vcs_commit, plugin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.documentId,
      f.id,
      f.digest,
      f.mediaType,
      f.kind,
      f.encoding,
      f.bytes,
      f.fileName,
      f.width,
      f.height,
      f.reducedKind,
      f.reduced,
      f.large ? 1 : 0,
      f.originalRemovedAt,
      f.keptUnusedAt,
      f.createdBy,
      f.createdAt,
      f.location ?? 'db',
      f.path ?? null,
      f.vcsCommit ?? null,
      f.plugin ?? null,
    );
  }

  async updateWorkFileContent(f: WorkFileRow): Promise<void> {
    this.forget('files');
    await this.run(
      `UPDATE files SET digest = ?, media_type = ?, kind = ?, encoding = ?, bytes = ?, width = ?, height = ?, reduced_kind = ?, reduced = ?, large = ?, vcs_commit = ?
       WHERE document = ? AND id = ?`,
      f.digest,
      f.mediaType,
      f.kind,
      f.encoding,
      f.bytes,
      f.width,
      f.height,
      f.reducedKind,
      f.reduced,
      f.large ? 1 : 0,
      f.vcsCommit ?? null,
      this.documentId,
      f.id,
    );
  }

  private toWorkFile(r: Row): WorkFileRow {
    return {
      id: r.id as string,
      digest: r.digest as string,
      mediaType: r.media_type as string,
      kind: r.kind as WorkFileRow['kind'],
      encoding: (r.encoding as string | null) ?? null,
      bytes: Number(r.bytes),
      fileName: r.file_name as string,
      width: r.width === null || r.width === undefined ? null : Number(r.width),
      height: r.height === null || r.height === undefined ? null : Number(r.height),
      reducedKind: (r.reduced_kind as WorkFileRow['reducedKind']) ?? null,
      reduced: (r.reduced as string | null) ?? null,
      large: Number(r.large) === 1,
      originalRemovedAt: (r.original_removed_at as string | null) ?? null,
      keptUnusedAt: (r.kept_unused_at as string | null) ?? null,
      createdBy: r.created_by as string,
      createdAt: r.created_at as string,
      // 옛 줄(마이그레이션 12 앞)은 location 이 null 이고 DB 쪽이다
      location: r.location === 'folder' ? 'folder' : 'db',
      path: (r.path as string | null) ?? null,
      vcsCommit: (r.vcs_commit as string | null) ?? null,
      // 플러그인이 만든 파일(마이그레이션 16). 옛 줄과 사람, AI 가 넣은 파일은 null 이다
      plugin: typeof r.plugin === 'string' && r.plugin !== '' ? r.plugin : null,
    };
  }

  /** 이 저장 작업이 작업의 파일 목록을 이미 읽었으면 그것에서 찾는다. */
  async workFile(id: string): Promise<WorkFileRow | null> {
    const all = this.asked.get('files:all') as Promise<Row[]> | undefined;
    const r = all ? (await all).find((x) => x.id === id) : await this.get('SELECT * FROM files WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toWorkFile(r) : null;
  }

  async workFileByDigest(digest: string): Promise<WorkFileRow | null> {
    const r = await this.get('SELECT * FROM files WHERE document = ? AND digest = ? ORDER BY rowid LIMIT 1', this.documentId, digest);
    return r ? this.toWorkFile(r) : null;
  }

  /** 한 요청이 여러 번 부르므로(개념 읽기의 파일 사실) 이 저장 작업 안에서는 한 번만 읽는다. 파일 줄에 쓰면 다시 읽는다. */
  async workFiles(): Promise<WorkFileRow[]> {
    const rows = await this.remember('files:all', () => this.all('SELECT * FROM files WHERE document = ? ORDER BY rowid', this.documentId));
    return rows.map((r) => this.toWorkFile(r));
  }

  async setWorkFileOriginalRemoved(id: string, at: string | null): Promise<void> {
    this.forget('files');
    await this.run('UPDATE files SET original_removed_at = ? WHERE document = ? AND id = ?', at, this.documentId, id);
  }

  async setWorkFileKeptUnused(id: string, at: string | null): Promise<void> {
    this.forget('files');
    await this.run('UPDATE files SET kept_unused_at = ? WHERE document = ? AND id = ?', at, this.documentId, id);
  }

  private toSelection(r: Row): SelectionRow {
    return {
      id: r.id as string,
      participant: r.participant as string,
      artifact: r.artifact as string,
      position: JSON.parse(r.position as string),
      targets: JSON.parse((r.target as string | null) ?? '[]'),
      words: (r.words as string | null) ?? null,
      text: (r.text as string | null) ?? '',
      createdAt: r.created_at as string,
      current: Number(r.current) === 1,
    };
  }

  async selection(id: string): Promise<SelectionRow | null> {
    const r = await this.get('SELECT * FROM selections WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toSelection(r) : null;
  }

  async currentSelection(participant: string): Promise<SelectionRow | null> {
    const all = this.asked.get('selections:text') as Promise<Row[]> | undefined;
    const r = all
      ? (await all).find((x) => x.participant === participant)
      : await this.get('SELECT * FROM selections WHERE document = ? AND participant = ? AND current = 1', this.documentId, participant);
    return r ? this.toSelection(r) : null;
  }

  // switch_proposals. 이 작업 안에서만 찾는다.
  async insertSwitchProposal(p: SwitchProposalRow, ev: SwitchProposalEvent): Promise<void> {
    this.forget('switch_proposals');
    await this.run(
      `INSERT INTO switch_proposals (document, id, from_instance, to_instance, proposed_by, reason, base, switch_revision, status, ai_answer, human_answer, held_mode, commit_revision, created_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.documentId,
      p.id,
      p.from,
      p.to,
      p.proposedBy,
      p.reason,
      p.base,
      p.switchRevision,
      p.status,
      text(p.aiAnswer),
      text(p.humanAnswer),
      p.heldMode,
      p.commitRevision,
      p.createdAt,
      p.closedAt,
    );
    await this.appendSwitchProposalEvent(p, ev, true);
  }

  async updateSwitchProposal(p: SwitchProposalRow, ev: SwitchProposalEvent): Promise<void> {
    this.forget('switch_proposals');
    await this.run(
      'UPDATE switch_proposals SET status = ?, ai_answer = ?, human_answer = ?, held_mode = ?, commit_revision = ?, closed_at = ? WHERE document = ? AND id = ?',
      p.status,
      text(p.aiAnswer),
      text(p.humanAnswer),
      p.heldMode,
      p.commitRevision,
      p.closedAt,
      this.documentId,
      p.id,
    );
    await this.appendSwitchProposalEvent(p, ev);
  }

  /** first 는 방금 넣은 제안의 첫 줄이다. 앞 줄이 없으므로 마지막 차례를 묻지 않는다. */
  private async appendSwitchProposalEvent(p: SwitchProposalRow, ev: SwitchProposalEvent, first = false): Promise<void> {
    const last = first
      ? { s: 0 }
      : ((await this.get('SELECT max(seq) AS s FROM switch_proposal_events WHERE document = ? AND proposal = ?', this.documentId, p.id)) as { s: number | null });
    await this.run(
      `INSERT INTO switch_proposal_events (document, proposal, seq, action, participant, status, ai_answer, human_answer, held_mode, commit_revision, unseen, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.documentId,
      p.id,
      (last.s ?? 0) + 1,
      ev.action,
      ev.participant,
      p.status,
      text(p.aiAnswer),
      text(p.humanAnswer),
      p.heldMode,
      p.commitRevision,
      JSON.stringify(ev.unseen ?? []),
      ev.at,
    );
  }

  async switchProposalEvents(id: string): Promise<SwitchProposalEventRow[]> {
    const rows = await this.all('SELECT * FROM switch_proposal_events WHERE document = ? AND proposal = ? ORDER BY seq', this.documentId, id);
    return rows.map((r) => ({
      proposal: r.proposal as string,
      seq: r.seq as number,
      action: r.action as SwitchProposalEventRow['action'],
      participant: r.participant as string,
      status: r.status as SwitchProposalEventRow['status'],
      aiAnswer: parse(r.ai_answer as string | null) as SwitchProposalEventRow['aiAnswer'],
      humanAnswer: parse(r.human_answer as string | null) as SwitchProposalEventRow['humanAnswer'],
      heldMode: (r.held_mode as SwitchProposalEventRow['heldMode']) ?? null,
      commitRevision: (r.commit_revision as string | null) ?? null,
      unseen: JSON.parse(r.unseen as string) as string[],
      at: r.at as string,
    }));
  }

  private toSwitchProposal(r: Row): SwitchProposalRow {
    return {
      id: r.id as string,
      from: r.from_instance as string,
      to: r.to_instance as string,
      proposedBy: r.proposed_by as string,
      reason: (r.reason as string | null) ?? null,
      base: r.base as string,
      switchRevision: (r.switch_revision as string | null) ?? null,
      status: r.status as SwitchProposalRow['status'],
      aiAnswer: parse(r.ai_answer as string | null) as SwitchProposalRow['aiAnswer'],
      humanAnswer: parse(r.human_answer as string | null) as SwitchProposalRow['humanAnswer'],
      heldMode: (r.held_mode as SwitchProposalRow['heldMode']) ?? null,
      commitRevision: (r.commit_revision as string | null) ?? null,
      createdAt: r.created_at as string,
      closedAt: (r.closed_at as string | null) ?? null,
    };
  }

  async switchProposal(id: string): Promise<SwitchProposalRow | null> {
    const r = await this.get('SELECT * FROM switch_proposals WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toSwitchProposal(r) : null;
  }

  async openSwitchProposal(): Promise<SwitchProposalRow | null> {
    const r = await this.remember('switch_proposals:open', () => this.get(OPEN_PROPOSAL_SQL, this.documentId));
    return r ? this.toSwitchProposal(r) : null;
  }

  // 외부 연결의 기록. 이 작업 안에서만 찾는다.
  async insertLinkDescription(d: LinkDescriptionRow): Promise<void> {
    await this.run(
      'INSERT INTO link_descriptions (document, id, instance, protocol, tool_name, tool_version, raw, received_at, binding) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      this.documentId,
      d.id,
      d.instance,
      d.protocol,
      d.toolName,
      d.toolVersion,
      d.raw,
      d.receivedAt,
      d.binding,
    );
  }

  async linkDescriptions(instance: RecordId): Promise<LinkDescriptionRow[]> {
    const rows = await this.all('SELECT * FROM link_descriptions WHERE document = ? AND instance = ? ORDER BY rowid', this.documentId, instance);
    return rows.map((r) => ({
      id: r.id as string,
      instance: r.instance as string,
      protocol: (r.protocol as string | null) ?? null,
      toolName: (r.tool_name as string | null) ?? null,
      toolVersion: (r.tool_version as string | null) ?? null,
      raw: r.raw as string,
      receivedAt: r.received_at as string,
      binding: (r.binding as string | null) ?? null,
    }));
  }

  async insertRepresentation(r: RepresentationRow): Promise<void> {
    await this.run(
      'INSERT INTO representations (document, id, instance, external_id, link, label, transmission, created_at, binding) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      this.documentId,
      r.id,
      r.instance,
      r.externalId,
      r.link,
      r.label,
      r.transmission,
      r.createdAt,
      r.binding,
    );
  }

  private toRepresentation(r: Row): RepresentationRow {
    return {
      id: r.id as string,
      instance: r.instance as string,
      externalId: r.external_id as string,
      link: (r.link as string | null) ?? null,
      label: (r.label as string | null) ?? null,
      transmission: r.transmission as string,
      createdAt: r.created_at as string,
      binding: (r.binding as string | null) ?? null,
    };
  }

  async representation(id: string): Promise<RepresentationRow | null> {
    const r = await this.get('SELECT * FROM representations WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toRepresentation(r) : null;
  }

  async representations(instance?: RecordId): Promise<RepresentationRow[]> {
    const rows =
      instance === undefined
        ? await this.all('SELECT * FROM representations WHERE document = ? ORDER BY rowid', this.documentId)
        : await this.all('SELECT * FROM representations WHERE document = ? AND instance = ? ORDER BY rowid', this.documentId, instance);
    return rows.map((r) => this.toRepresentation(r));
  }

  async insertTransmission(t: TransmissionRow, ev: TransmissionEvent): Promise<void> {
    await this.run(
      `INSERT INTO transmissions (document, id, instance, representation, kind, artifact, generation, bundle, format, include_material, instructions, label,
         unconfirmed, participant, ai_request_id, ai_request_hash, vendor_request_id, vendor_request, protocol, apply, remove, expected_version, conditional,
         status, reason, result_version, job, response, created_at, updated_at, binding)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.documentId,
      t.id,
      t.instance,
      t.representation,
      t.kind,
      t.artifact,
      t.generation,
      t.bundle,
      t.format,
      t.includeMaterial ? 1 : 0,
      t.instructions,
      t.label,
      t.unconfirmed ? 1 : 0,
      t.participant,
      t.aiRequestId,
      t.aiRequestHash,
      t.vendorRequestId,
      t.vendorRequest,
      t.protocol,
      text(t.apply),
      text(t.remove),
      t.expectedVersion,
      t.conditional === null ? null : t.conditional ? 1 : 0,
      t.status,
      t.reason,
      t.resultVersion,
      t.job,
      t.response,
      t.createdAt,
      t.updatedAt,
      t.binding,
    );
    await this.appendTransmissionEvent(t, ev);
  }

  async updateTransmission(t: TransmissionRow, ev: TransmissionEvent): Promise<void> {
    await this.run(
      'UPDATE transmissions SET representation = ?, status = ?, reason = ?, result_version = ?, job = ?, response = ?, updated_at = ? WHERE document = ? AND id = ?',
      t.representation,
      t.status,
      t.reason,
      t.resultVersion,
      t.job,
      t.response,
      t.updatedAt,
      this.documentId,
      t.id,
    );
    await this.appendTransmissionEvent(t, ev);
  }

  private async appendTransmissionEvent(t: TransmissionRow, ev: TransmissionEvent): Promise<void> {
    const last = (await this.get('SELECT max(seq) AS s FROM transmission_events WHERE document = ? AND transmission = ?', this.documentId, t.id)) as { s: number | null };
    await this.run(
      'INSERT INTO transmission_events (document, transmission, seq, status, reason, results, version, ord, at, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      this.documentId,
      t.id,
      (last.s ?? 0) + 1,
      t.status,
      ev.reason,
      text(ev.results),
      ev.version,
      ev.ord,
      ev.at,
      text(ev.detail ?? null),
    );
  }

  private toTransmission(r: Row): TransmissionRow {
    return {
      id: r.id as string,
      instance: r.instance as string,
      representation: (r.representation as string | null) ?? null,
      kind: r.kind as TransmissionRow['kind'],
      artifact: r.artifact as string,
      generation: r.generation as string,
      bundle: r.bundle as string,
      format: r.format as string,
      includeMaterial: Number(r.include_material) === 1,
      instructions: (r.instructions as string | null) ?? null,
      label: (r.label as string | null) ?? null,
      unconfirmed: Number(r.unconfirmed) === 1,
      participant: r.participant as string,
      aiRequestId: r.ai_request_id as string,
      aiRequestHash: r.ai_request_hash as string,
      vendorRequestId: r.vendor_request_id as string,
      vendorRequest: r.vendor_request as string,
      protocol: r.protocol as string,
      apply: parse(r.apply as string | null) as string[] | null,
      remove: parse(r.remove as string | null) as string[] | null,
      expectedVersion: (r.expected_version as string | null) ?? null,
      conditional: r.conditional === null || r.conditional === undefined ? null : Number(r.conditional) === 1,
      status: r.status as TransmissionStatus,
      reason: (r.reason as string | null) ?? null,
      resultVersion: (r.result_version as string | null) ?? null,
      job: (r.job as string | null) ?? null,
      response: (r.response as string | null) ?? null,
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      binding: (r.binding as string | null) ?? null,
    };
  }

  async transmission(id: string): Promise<TransmissionRow | null> {
    const r = await this.get('SELECT * FROM transmissions WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toTransmission(r) : null;
  }

  async transmissionByRequest(participant: string, aiRequestId: string): Promise<TransmissionRow | null> {
    const r = await this.get('SELECT * FROM transmissions WHERE document = ? AND participant = ? AND ai_request_id = ?', this.documentId, participant, aiRequestId);
    return r ? this.toTransmission(r) : null;
  }

  async transmissions(filter: { representation?: string; status?: TransmissionStatus } = {}): Promise<TransmissionRow[]> {
    const where = ['document = ?'];
    const args: string[] = [this.documentId];
    if (filter.representation !== undefined) {
      where.push('representation = ?');
      args.push(filter.representation);
    }
    if (filter.status !== undefined) {
      where.push('status = ?');
      args.push(filter.status);
    }
    const rows = await this.all(`SELECT * FROM transmissions WHERE ${where.join(' AND ')} ORDER BY rowid`, ...args);
    return rows.map((r) => this.toTransmission(r));
  }

  async transmissionEvents(id: string): Promise<TransmissionEventRow[]> {
    const rows = await this.all('SELECT * FROM transmission_events WHERE document = ? AND transmission = ? ORDER BY seq', this.documentId, id);
    return rows.map((r) => ({
      transmission: r.transmission as string,
      seq: r.seq as number,
      status: r.status as TransmissionStatus,
      reason: (r.reason as string | null) ?? null,
      results: parse(r.results as string | null) as TransmissionEventRow['results'],
      version: (r.version as string | null) ?? null,
      ord: r.ord as number,
      at: r.at as string,
      detail: parse(r.detail as string | null) as TransmissionEventRow['detail'],
    }));
  }

  async insertObservation(o: ObservationRow): Promise<void> {
    await this.run(
      `INSERT INTO observations (document, id, representation, protocol, version, created, checked_at, coverage, job, job_status, invalid, response, ord, observed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.documentId,
      o.id,
      o.representation,
      o.protocol,
      o.version,
      o.created === null ? null : o.created ? 1 : 0,
      o.checkedAt,
      text(o.coverage),
      o.job,
      o.jobStatus,
      text(o.invalid),
      o.response,
      o.ord,
      o.observedAt,
    );
  }

  async observations(representation: string): Promise<ObservationRow[]> {
    const rows = await this.all('SELECT * FROM observations WHERE document = ? AND representation = ? ORDER BY ord', this.documentId, representation);
    return rows.map((r) => ({
      id: r.id as string,
      representation: r.representation as string,
      protocol: r.protocol as string,
      version: (r.version as string | null) ?? null,
      created: r.created === null || r.created === undefined ? null : Number(r.created) === 1,
      checkedAt: (r.checked_at as string | null) ?? null,
      coverage: parse(r.coverage as string | null) as ObservationRow['coverage'],
      job: (r.job as string | null) ?? null,
      jobStatus: (r.job_status as string | null) ?? null,
      invalid: parse(r.invalid as string | null) as string[] | null,
      response: r.response as string,
      ord: r.ord as number,
      observedAt: r.observed_at as string,
    }));
  }

  async insertLinkMappings(source: string, mappings: Array<Omit<LinkMappingRow, 'source' | 'seq'>>): Promise<void> {
    for (const [i, m] of mappings.entries()) {
      await this.run('INSERT INTO link_mappings (document, source, seq, keys, pieces, kind) VALUES (?, ?, ?, ?, ?, ?)', this.documentId, source, i + 1, JSON.stringify(m.keys), JSON.stringify(m.pieces), m.kind);
    }
  }

  async linkMappings(source: string): Promise<LinkMappingRow[]> {
    const rows = await this.all('SELECT * FROM link_mappings WHERE document = ? AND source = ? ORDER BY seq', this.documentId, source);
    return rows.map((r) => ({ source: r.source as string, seq: r.seq as number, keys: JSON.parse(r.keys as string), pieces: JSON.parse(r.pieces as string), kind: r.kind as string }));
  }

  async insertLinkPieces(source: string, rows: Array<Omit<LinkPieceRow, 'source' | 'seq'>>): Promise<void> {
    for (const [i, p] of rows.entries()) {
      await this.run('INSERT INTO link_pieces (document, source, seq, kind, piece, key_name, label, link) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', this.documentId, source, i + 1, p.kind, p.piece, p.key, p.label, p.link);
    }
  }

  async linkPieces(source: string): Promise<LinkPieceRow[]> {
    const rows = await this.all('SELECT * FROM link_pieces WHERE document = ? AND source = ? ORDER BY seq', this.documentId, source);
    return rows.map((r) => ({
      source: r.source as string,
      seq: r.seq as number,
      kind: r.kind as LinkPieceRow['kind'],
      piece: (r.piece as string | null) ?? null,
      key: (r.key_name as string | null) ?? null,
      label: (r.label as string | null) ?? null,
      link: (r.link as string | null) ?? null,
    }));
  }

  async insertReport(r: ReportRow): Promise<void> {
    await this.run(
      `INSERT INTO reports (document, id, representation, vendor_id, first_source, kind, pieces, keys, based_on, after, basis, source, by_name, reported_at,
         summary, content, raw, conflicting, ord, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.documentId,
      r.id,
      r.representation,
      r.vendorId,
      r.firstSource,
      r.kind,
      JSON.stringify(r.pieces),
      JSON.stringify(r.keys),
      r.basedOn,
      r.after,
      r.basis,
      r.source,
      r.by,
      r.at,
      r.summary,
      r.content,
      r.raw,
      JSON.stringify(r.conflicting),
      r.ord,
      r.receivedAt,
    );
  }

  private toReport(r: Row): ReportRow {
    return {
      id: r.id as string,
      representation: r.representation as string,
      vendorId: r.vendor_id as string,
      firstSource: r.first_source as string,
      kind: r.kind as string,
      pieces: JSON.parse(r.pieces as string),
      keys: JSON.parse(r.keys as string),
      basedOn: (r.based_on as string | null) ?? null,
      after: (r.after as string | null) ?? null,
      basis: (r.basis as string | null) ?? null,
      source: r.source as string,
      by: (r.by_name as string | null) ?? null,
      at: (r.reported_at as string | null) ?? null,
      summary: r.summary as string,
      content: (r.content as string | null) ?? null,
      raw: r.raw as string,
      conflicting: JSON.parse(r.conflicting as string),
      ord: r.ord as number,
      receivedAt: r.received_at as string,
    };
  }

  async reportByVendorId(representation: string, vendorId: string): Promise<ReportRow | null> {
    const r = await this.get('SELECT * FROM reports WHERE document = ? AND representation = ? AND vendor_id = ?', this.documentId, representation, vendorId);
    return r ? this.toReport(r) : null;
  }

  async addReportConflict(id: string, digest: string): Promise<void> {
    const r = (await this.get('SELECT conflicting FROM reports WHERE document = ? AND id = ?', this.documentId, id)) as { conflicting: string } | undefined;
    if (!r) return;
    const list = JSON.parse(r.conflicting) as string[];
    if (list.includes(digest)) return;
    await this.run('UPDATE reports SET conflicting = ? WHERE document = ? AND id = ?', JSON.stringify([...list, digest]), this.documentId, id);
  }

  async reports(representation: string): Promise<ReportRow[]> {
    const rows = await this.all('SELECT * FROM reports WHERE document = ? AND representation = ? ORDER BY ord', this.documentId, representation);
    return rows.map((r) => this.toReport(r));
  }

  async report(id: string): Promise<ReportRow | null> {
    const r = await this.get('SELECT * FROM reports WHERE document = ? AND id = ?', this.documentId, id);
    return r ? this.toReport(r) : null;
  }

  async insertReportSettlement(s: Omit<ReportSettlementRow, 'seq'>): Promise<ReportSettlementRow> {
    const last = (await this.get('SELECT max(seq) AS s FROM report_settlements WHERE document = ? AND report = ?', this.documentId, s.report)) as { s: number | null };
    const row: ReportSettlementRow = { ...s, seq: (last.s ?? 0) + 1 };
    await this.run(
      `INSERT INTO report_settlements (document, report, seq, outcome, reason, revisions, generation, participant, request_id, request_hash, ord, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.documentId,
      row.report,
      row.seq,
      row.outcome,
      row.reason,
      JSON.stringify(row.revisions),
      row.generation,
      row.participant,
      row.requestId,
      row.requestHash,
      row.ord,
      row.at,
    );
    return row;
  }

  private toSettlement(r: Row): ReportSettlementRow {
    return {
      report: r.report as string,
      seq: r.seq as number,
      outcome: r.outcome as ReportSettlementRow['outcome'],
      reason: r.reason as string,
      revisions: JSON.parse(r.revisions as string),
      generation: (r.generation as string | null) ?? null,
      participant: r.participant as string,
      requestId: r.request_id as string,
      requestHash: r.request_hash as string,
      ord: r.ord as number,
      at: r.at as string,
    };
  }

  async reportSettlements(report: string): Promise<ReportSettlementRow[]> {
    const rows = await this.all('SELECT * FROM report_settlements WHERE document = ? AND report = ? ORDER BY seq', this.documentId, report);
    return rows.map((r) => this.toSettlement(r));
  }

  async settlementsByRequest(participant: string, requestId: string): Promise<ReportSettlementRow[]> {
    const rows = await this.all('SELECT * FROM report_settlements WHERE document = ? AND participant = ? AND request_id = ? ORDER BY ord, rowid', this.documentId, participant, requestId);
    return rows.map((r) => this.toSettlement(r));
  }

  // 저장소의 플러그인 목록(032 2.4절 10번)
  async notePlugin(plugin: string, version: string, place?: string | null): Promise<void> {
    await notePlugin(this.conn(), plugin, version, new Date().toISOString(), place ?? null);
  }
}
