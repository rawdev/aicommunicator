// 플러그인 화면에서 외부 연결 시작(032 44절, rawdev 2026-12-01). 개념 화면이 사람의 클릭으로 연결, 로그인, 사람이 고르는 설정까지 마치게
// 하는 코어 쪽이다. 연결의 주소는 부른 화면 인스턴스의 패키지 manifest(requires.external[].connect)에서만 정하고, 요청은 주소를 싣지 않는다.
// 특정 서비스의 코드는 없다. 사람 참여자의 호스트 키로만 부른다. 연결 주소와 승인 주소는 호스트까지만 가고, 호스트는 플러그인 화면에 상태만
// 넘긴다. 연결 정의 파일은 사람이 호스트의 확인 창에서 [연결] 을 누른 요청(confirmed)에서만 쓴다. 표준 입출력 연결은 이 길로 만들지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import type { OperationFail, OperationOk, RecordId, RevisionId } from '@aic/protocol';
import type { DescribeSuccess } from '@aic/link-protocol';
import { connectUrlProblem, MESSAGE_TABLE_MAX_BYTES, type ExternalConnect } from '../../../manifest/src/index.ts';
import { AicError, inactiveInstance, type Engine, type PluginMaker, type RequestContext } from '../engine/engine.ts';
import type { LoadedPlugin } from '../runner/runner.ts';
import type { DocTx, StoredRecord } from '../store/store.ts';
import { instanceRecords, LINK_PACKAGE, type InstanceContent } from '../switch/editing.ts';
import { ConnectionNameTakenError, type ConnectionDef } from './connections.ts';
import type { LinkDisconnectOk, Links } from './links.ts';
import { personOptionViews } from './person.ts';

/** 사람이 고르는 칸 하나(032 44.3절 2번). note 와 chosenLabel 은 제조사의 글이라 화면은 글자로만 보인다. */
export interface ExternalChoice {
  field: string;
  note: string | null;
  chosen: string | null;
  chosenLabel: string | null;
}

/**
 * 플러그인 화면이 읽는 외부 연결의 지금 상태(032 44.3절 2번). 바깥을 부르지 않고 읽는다. 승인 주소, 토큰, 연결 주소(물음표 뒤 포함)는 싣지
 * 않는다. instance 는 그 연결의 첫 활성 외부 연결 인스턴스이고 없으면 null 이다. choices 는 그 인스턴스에 저장한 마지막 설명의 사람이 고르는 칸이다.
 * storage 는 이 작업이 있는 저장소의 이름이고, approval 과 signedIn 은 그 저장소의 로그인 기준이다(032 46.6절). signedIn 은 그 저장소에 그 연결
 * 주소로 받은 토큰이 있는지다.
 */
export interface ExternalState {
  connection: string;
  storage: string;
  defined: boolean;
  instance: RecordId | null;
  approval: 'needed' | 'none';
  signedIn: boolean;
  described: boolean;
  choices: ExternalChoice[];
}

/** 호스트의 확인 창에 보일 것(032 44.1절 2번). 사람 키의 응답에만 있고 호스트는 플러그인 화면에 넘기지 않는다. */
export interface ExternalConnectView {
  plugin: { id: string; title: string; maker: PluginMaker };
  /** requires.external[].name */
  name: string;
  connection: string;
  /** 연결 정의에 적을 주소(URL 이 고쳐 읽은 모양). */
  url: string;
  /** 주소의 호스트(포트 포함). */
  host: string;
  title: string | null;
}

export interface ExternalStateRead {
  ok: true;
  state: ExternalState;
  connect: ExternalConnectView;
}

/** connectExternal 의 요청(032 44.3절 1번). confirmed 는 사람이 호스트의 확인 창에서 [연결] 을 눌렀다는 호스트의 표시다. 주소는 받지 않는다. */
export interface ExternalConnectRequest {
  requestId: string;
  base: RevisionId;
  instance: RecordId;
  name: string;
  confirmed?: boolean;
}

/**
 * disconnectExternal 의 요청(032 46.5절 2번). 플러그인 화면은 instance(부른 화면)와 name(requires.external[].name)을 주고, 외부 연결 기본 화면은
 * instance 에 그 외부 연결 인스턴스를 주고 name 을 뺀다. 사람이 호스트의 확인 창에서 [로그아웃] 을 누른 뒤에만 호스트가 보낸다.
 */
export interface ExternalDisconnectRequest {
  instance: RecordId;
  name?: string;
}

export interface ExternalConnectOk {
  ok: true;
  state: ExternalState;
  /** 사람의 승인이 필요하면 승인 주소와 그 호스트(032 31.6절). 호스트만 다루고 플러그인 화면에 주지 않는다. */
  approval: { url: string; host: string } | null;
  /** 이번에 연결 정의 파일에 더했는가. */
  written: boolean;
  /** 이번에 더한 외부 연결 인스턴스. 있던 것을 썼으면 null 이다. */
  added: RecordId | null;
}

/** 부른 화면과 그 manifest 의 connect 하나. */
interface Target {
  plugin: LoadedPlugin;
  connect: ExternalConnect;
  /** 연결 정의에 적을 주소. 연결 정의 파일을 읽을 때(parseConnections)와 같이 URL 이 고쳐 읽은 모양이라 그대로 견준다. */
  url: string;
  /** 부른 화면의 그룹. 새 외부 연결 인스턴스를 같은 그룹에 넣는다. */
  group: string | null;
  view: ExternalConnectView;
}

/** 사람 참여자만 부른다(032 44.5절). MCP 에는 이 길이 없다. */
const PERSON_ONLY = 'The person starts an external connection from the plugin screen. The AI cannot make connections; it picks one from connections of describe_document';
/** 로그아웃도 사람만 한다(032 46.5절 2번). */
const PERSON_ONLY_LOGOUT = 'The person logs out of an external connection on the screen. The AI cannot log out';

export class ExternalConnections {
  constructor(
    readonly engine: Engine,
    readonly links: Links,
  ) {}

  /** externalState(032 44.3절 2번). 바깥을 부르지 않는다. connect 는 호스트의 확인 창에 보일 것이다. */
  async state(ctx: RequestContext, req: { instance?: unknown; name?: unknown }): Promise<ExternalStateRead | OperationFail> {
    try {
      const target = await this.target(ctx, req);
      const defined = this.existing(target) !== null;
      return { ok: true, state: await this.read(ctx, target, defined), connect: target.view };
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  /**
   * connectExternal(032 44.3절 1번). 이 컴퓨터에 그 연결 이름이 없으면 사람이 확인한 요청(confirmed)에서만 연결 정의 파일에 더한다. 같은 이름이
   * 있고 주소와 방식이 같으면 그것을 쓰고, 다르면 사람의 파일을 덮지 않고 connection_name_taken 으로 거절한다. 그 연결의 활성 외부 연결
   * 인스턴스가 없으면 사람의 변경으로 하나 더한다(부른 화면과 같은 그룹, 이름은 연결의 title). 그 뒤 설명을 읽는다(편집 인스턴스가 아니어도 되고
   * 커서를 옮기지 않는다). 승인이 필요하면 성공으로 답하고 승인 주소는 approval 에 싣는다. 설명 읽기의 다른 거절은 그 거절로 답한다.
   */
  async connect(ctx: RequestContext, req: ExternalConnectRequest): Promise<ExternalConnectOk | OperationFail> {
    try {
      if (typeof req?.requestId !== 'string' || req.requestId === '') throw new AicError('INVALID_INPUT', 'requestId is required');
      if (req.confirmed !== undefined && typeof req.confirmed !== 'boolean') throw new AicError('INVALID_INPUT', 'confirmed must be true or false');
      const target = await this.target(ctx, req);
      const connection = target.connect.connection;
      let written = false;
      if (this.existing(target) === null) {
        if (req.confirmed !== true) {
          throw new AicError('INVALID_STATE', `This computer has no connection ${connection}. The host asks the person in its own dialog before the core writes it`, 'confirm_required', undefined, { connection });
        }
        written = this.write(target);
      }
      let instance = await this.engine.storage.transaction(ctx.documentId, async (tx) => (await firstLink(tx, connection))?.id ?? null);
      let added: RecordId | null = null;
      if (!instance) {
        const out = await this.engine.addInstance(ctx, { requestId: `${req.requestId}:instance`, base: req.base, connection, ...(target.group ? { group: target.group } : {}) });
        if (!out.ok) return out;
        instance = added = (out as OperationOk & { instance: RecordId }).instance;
      }
      let approval: ExternalConnectOk['approval'] = null;
      try {
        await this.links.describeByPerson(ctx, instance);
      } catch (e) {
        if (!(e instanceof AicError) || e.reason !== 'approval_required') throw e;
        // 승인은 이 작업의 저장소의 것이다(032 46.4절)
        const a = this.links.oauth.approval(this.links.loginStorage(ctx.documentId), connection, true);
        if (a?.url && a.host) approval = { url: a.url, host: a.host };
      }
      return { ok: true, state: await this.read(ctx, target, true), approval, written, added };
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  /**
   * disconnectExternal(032 46.5절). 이 작업의 저장소에서 그 연결의 로그인을 지운다. 플러그인 화면은 manifest 의 connect 로, 외부 연결 기본 화면은
   * 그 인스턴스의 연결로 연결을 정한다. 사람 참여자만 부르고 AI 키는 person_only 다. 연결 정의, 인스턴스, chosen 은 건드리지 않는다. 로그인이
   * 없었어도 같은 모양으로 답한다.
   */
  async disconnect(ctx: RequestContext, req: ExternalDisconnectRequest): Promise<LinkDisconnectOk | OperationFail> {
    try {
      if (req?.name !== undefined && (typeof req.name !== 'string' || req.name === '')) throw new AicError('INVALID_INPUT', 'name is the name of an entry in requires.external of the plugin manifest');
      const connection = req.name !== undefined ? (await this.target(ctx, req, PERSON_ONLY_LOGOUT)).connect.connection : await this.linkConnection(ctx, req?.instance);
      return await this.links.disconnect(ctx, connection);
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  /** 외부 연결 기본 화면의 [로그아웃]. instance 는 이 작업의 외부 연결 인스턴스여야 하고 그 연결 이름을 돌려준다. 사람 참여자만 부른다. */
  private async linkConnection(ctx: RequestContext, instance: unknown): Promise<string> {
    if (typeof instance !== 'string' || instance === '') throw new AicError('INVALID_INPUT', 'instance is the external connection instance, or the plugin screen instance with name');
    return this.engine.storage.transaction(ctx.documentId, async (tx) => {
      if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
      if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
      if ((await tx.participant(ctx.participant))?.kind !== 'human') throw new AicError('PERMISSION_DENIED', PERSON_ONLY_LOGOUT, 'person_only');
      const rec = await this.engine.instanceRecord(tx, instance);
      if (!rec || rec.owner !== null) throw new AicError('TARGET_NOT_FOUND', `Instance ${instance} is not in this work`);
      const content = rec.content as InstanceContent;
      if (content.package !== LINK_PACKAGE || !content.connection) throw new AicError('INVALID_INPUT', `${instance} is not an external connection instance`, 'not_link_instance');
      return content.connection;
    });
  }

  /**
   * 부른 화면과 그 manifest 의 connect. 화면은 지금 작업의 활성 개념 인스턴스여야 하고, 코어에 올린 그 패키지의 manifest 에서 name 의 connect 를
   * 찾는다. 다른 플러그인의 manifest 나 다른 연결 이름은 고를 수 없다. 알림으로 막은 플러그인은 연결을 만들지 않는다(036 18절).
   */
  private async target(ctx: RequestContext, req: { instance?: unknown; name?: unknown }, personOnly = PERSON_ONLY): Promise<Target> {
    if (typeof req?.instance !== 'string' || req.instance === '') throw new AicError('INVALID_INPUT', 'instance is the plugin screen instance that calls');
    if (typeof req.name !== 'string' || req.name === '') throw new AicError('INVALID_INPUT', 'name is the name of an entry in requires.external of the plugin manifest');
    const instance = req.instance;
    const name = req.name;
    const content = await this.engine.storage.transaction(ctx.documentId, async (tx) => {
      if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
      if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
      if ((await tx.participant(ctx.participant))?.kind !== 'human') throw new AicError('PERMISSION_DENIED', personOnly, 'person_only');
      const rec = await this.engine.instanceRecord(tx, instance);
      if (!rec || rec.owner !== null) throw new AicError('TARGET_NOT_FOUND', `Instance ${instance} is not in this work`);
      return rec.content as InstanceContent;
    });
    if (content.package === LINK_PACKAGE) throw new AicError('INVALID_INPUT', `${instance} is an external connection screen, not a plugin screen`, 'no_connect');
    if (!content.active) throw inactiveInstance(instance);
    const plugin = this.engine.loadedPlugin(content.package);
    if (!plugin) throw new AicError('TARGET_NOT_FOUND', `Plugin ${content.package} is not in the core`);
    this.engine.checkNotBlocked(plugin);
    const connect = (plugin.manifest.requires?.external ?? []).find((t) => t.name === name && t.connect)?.connect;
    if (!connect) throw new AicError('INVALID_INPUT', `The manifest of ${plugin.manifest.id} has no connect for ${name} in requires.external`, 'no_connect', undefined, { name });
    // 코어에 올린 manifest 는 이미 검사했지만 파일에 쓰는 주소이므로 한 번 더 본다. 표준 입출력 연결은 이 길로 만들지 않는다(032 4.2절)
    const problem = connectUrlProblem(connect.url);
    if (problem) throw new AicError('INVALID_INPUT', `connect.url of ${name} ${problem}`, 'no_connect', undefined, { name });
    const url = new URL(connect.url);
    return {
      plugin,
      connect,
      url: url.toString(),
      group: content.group ?? null,
      view: {
        plugin: { id: plugin.manifest.id, title: plugin.manifest.title ?? plugin.manifest.id, maker: this.engine.pluginMaker(plugin) },
        name,
        connection: connect.connection,
        url: url.toString(),
        host: url.host,
        title: connect.title ?? null,
      },
    };
  }

  /**
   * 이 컴퓨터의 그 이름의 연결. 없으면 null 이다. 있는데 HTTP 가 아니거나 주소가 manifest 와 다르면 사람이 만든 다른 연결이라 덮지 않고 거절한다.
   * 연결 정의 파일을 읽으므로 저장 작업 밖에서만 부른다.
   */
  private existing(t: Target): ConnectionDef | null {
    let defs: Map<string, ConnectionDef>;
    try {
      defs = this.engine.connections.all();
    } catch (e) {
      throw new AicError('INVALID_STATE', `Could not read the connection definition file, so nothing was written: ${(e as Error).message}`, 'connections_file_invalid');
    }
    const def = defs.get(t.connect.connection);
    if (!def) return null;
    if (def.transport !== 'http' || def.url !== t.url) throw this.taken(t.connect.connection, 'with a different address or transport');
    return def;
  }

  private taken(connection: string, what: string): AicError {
    return new AicError(
      'INVALID_STATE',
      `This computer already has connection ${connection} ${what}. The core does not overwrite the person's connection definition file. To use this plugin's connection, rename or remove that connection in the file`,
      'connection_name_taken',
      undefined,
      { connection },
    );
  }

  /**
   * 연결 정의 파일에 더하고 더했는지를 돌려준다. 사람이 확인 창에서 [연결] 을 누른 요청에서만 부른다. 메시지 표가 있으면 함께 복사한다(032 44.2절).
   * 그 사이 같은 주소의 같은 연결이 생겼으면(같은 요청이 겹침) 그것을 쓰고 false 다.
   */
  private write(t: Target): boolean {
    const book = this.engine.connections;
    if (!book.add) throw new AicError('INVALID_STATE', 'This core has no connection definition file to write to', 'connections_file_invalid');
    const messages = t.connect.messages !== undefined ? this.messagesOf(t) : undefined;
    try {
      book.add(t.connect.connection, { url: t.url, ...(t.connect.title !== undefined ? { title: t.connect.title } : {}) }, messages);
      return true;
    } catch (e) {
      if (e instanceof ConnectionNameTakenError) {
        if (this.existing(t) !== null) return false;
        throw this.taken(t.connect.connection, `or its message table file (${e.message})`);
      }
      throw new AicError('INVALID_STATE', `Could not write the connection definition file, so the connection was not made: ${(e as Error).message}`, 'connections_file_invalid');
    }
  }

  /** manifest 의 connect.messages 가 가리키는 메시지 표 파일의 바이트. 플러그인 폴더 밖(링크로 나가는 것 포함)은 읽지 않는다. */
  private messagesOf(t: Target): Uint8Array {
    const rel = t.connect.messages!;
    const fail = (why: string) => new AicError('INVALID_STATE', `Could not read the message table ${rel} of ${t.plugin.manifest.id}, so the connection was not made: ${why}`, 'messages_unreadable', undefined, { file: rel });
    const dir = t.plugin.dir;
    if (!dir) throw fail('the plugin folder is unknown');
    try {
      const root = fs.realpathSync(dir);
      const real = fs.realpathSync(path.resolve(dir, ...rel.split('/')));
      const inner = path.relative(root, real);
      if (inner === '' || inner.startsWith('..') || path.isAbsolute(inner)) throw fail('it points outside the plugin folder');
      const st = fs.statSync(real);
      if (!st.isFile()) throw fail('it is not a file');
      if (st.size > MESSAGE_TABLE_MAX_BYTES) throw fail(`it is over ${MESSAGE_TABLE_MAX_BYTES} bytes`);
      return fs.readFileSync(real);
    } catch (e) {
      if (e instanceof AicError) throw e;
      throw fail('the file is missing');
    }
  }

  /**
   * 지금 상태(032 44.3절 2번). 그 작업의 화면이 승인이 끝나거나 로그아웃할 때 알림을 받게 한다. 승인과 로그인은 이 작업이 지금 있는 저장소의
   * 것이다(032 46.6절 1번).
   */
  private async read(ctx: RequestContext, t: Target, defined: boolean): Promise<ExternalState> {
    const connection = t.connect.connection;
    const storage = this.links.loginStorage(ctx.documentId);
    const approval = this.links.approvalWaiting(connection, ctx.documentId) ? 'needed' : 'none';
    const signedIn = defined ? (this.links.loginView(connection, ctx.documentId)?.signedIn ?? false) : false;
    return this.engine.storage.transaction(ctx.documentId, async (tx) => {
      const rec = await firstLink(tx, connection);
      if (!rec) return { connection, storage, defined, instance: null, approval, signedIn, described: false, choices: [] };
      const rows = await tx.linkDescriptions(rec.id);
      const row = rows[rows.length - 1];
      const raw = row && row.protocol !== null ? await tx.blob(row.raw) : null;
      const value = raw ? (JSON.parse(raw) as DescribeSuccess) : null;
      const views = personOptionViews(value?.options, (rec.content as InstanceContent).chosen, true).views.filter((v) => v.declared === 'choice');
      const choices = views.map((v) => ({ field: v.field, note: v.note ?? null, chosen: v.chosen, chosenLabel: v.chosen !== null ? (v.labels?.[v.chosen] ?? null) : null }));
      return { connection, storage, defined, instance: rec.id, approval, signedIn, described: value !== null, choices };
    });
  }
}

/** 그 연결의 첫 활성 외부 연결 인스턴스(인스턴스 번호 차례). 보관 작업으로 옮긴 화면은 활성이 아니다. */
async function firstLink(tx: DocTx, connection: string): Promise<StoredRecord | undefined> {
  const records = instanceRecords(new Map((await tx.commonRecordsOfType('instance')).map((r) => [r.id, r])));
  return records.find((r) => {
    const c = r.content as InstanceContent;
    return c.package === LINK_PACKAGE && c.connection === connection && c.active && !c.movedTo;
  });
}
