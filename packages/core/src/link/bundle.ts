// 꾸러미 aic-text/1(032 6.1절, link-tools.md 3.1절). 끝난 생성의 결과물에서 만든다. 꾸러미는 결과물만 담고, 실행마다
// 달라지는 instructions, options 는 도구 입력에 둔다. 같은 연결에서 같은 결과물은 같은 bundleId 이고, 재료 포함 여부가 같으면 바이트도 같다.
import { createHash } from 'node:crypto';
import { artifactSections, canonicalJson } from '@aic/protocol';
import { FORMAT, type Bundle } from '@aic/link-protocol';
import type { ArtifactRow, GenerationRow } from '../store/store.ts';

/**
 * AIC 안의 id 를 제조사에게 보내는 번호로 바꾼다(032 31.10절). 연결의 지문(binding), 작업 id, 그 id 를 함께 sha256 에 넣은 32자리 hex 다.
 * 같은 연결에서 같은 대상은 늘 같은 번호이고, 다른 연결(서버나 계정)에서는 다른 번호라 제조사끼리 번호를 맞춰 보아도 같은 작업인지 모른다.
 * 번호에서 작업 id 를 거꾸로 찾지 못한다. 지문을 아는 제조사(연결 정의와 인증 값을 모두 아는 경우)는 작은 순번인 작업 id 와 결과물 id 를
 * 하나씩 넣어 보아 맞출 수 있다. 그래도 알게 되는 것은 순번뿐이다. 설치마다 만든 비밀을 섞지 않는 까닭은 그 비밀을 잃거나 작업을 다른
 * 컴퓨터로 옮기면 같은 대상의 번호가 바뀌기 때문이다.
 */
function linkNumber(kind: string, binding: string, documentId: string, id: string): string {
  return createHash('sha256').update(canonicalJson([`aic-link-${kind}/1`, binding, documentId, id]), 'utf8').digest('hex').slice(0, 32);
}

/** 결과물의 꾸러미 번호. 실행을 가르는 것은 bundleId 가 아니라 제조사 requestId 다. */
export function bundleIdOf(binding: string, documentId: string, artifactId: string): string {
  return `b-${linkNumber('bundle', binding, documentId, artifactId)}`;
}

/** 꾸러미의 basis.id. 결과물을 만든 생성의 번호다. AIC 안의 revision 구조와 생성 id 를 밖에 보이지 않는다. */
export function basisIdOf(binding: string, documentId: string, generationId: string): string {
  return `g-${linkNumber('basis', binding, documentId, generationId)}`;
}

export interface BundleInput {
  documentId: string;
  /** 보낼 연결의 지문. 꾸러미 번호를 만든다. */
  binding: string;
  /** 작업 이름. */
  title: string;
  lang: string;
  artifact: ArtifactRow;
  /** 결과물의 글. */
  text: string;
  generation: GenerationRow;
  /** 그 생성에 저장한 재료 글. 빼고 보내면 null 이다. */
  material: string | null;
}

/**
 * sections 는 결과물의 대응 순서대로 키, 만들 때의 장면 이름, 그 구간의 글이다. 빠진 장면은 대응에 없으므로 들지 않는다.
 * bundleId 와 basis.id 는 연결마다 다른 번호다(bundleIdOf, basisIdOf).
 */
export function makeBundle(input: BundleInput): Bundle {
  return {
    format: FORMAT,
    bundleId: bundleIdOf(input.binding, input.documentId, input.artifact.id),
    title: input.title,
    lang: input.lang,
    basis: { id: basisIdOf(input.binding, input.documentId, input.generation.id), unconfirmed: input.generation.unconfirmed },
    sections: artifactSections(input.text, input.artifact.mapping),
    ...(input.material !== null ? { material: input.material } : {}),
  };
}

/** 꾸러미의 바이트. 저장과 digest 와 크기 한도가 모두 이 글을 쓴다. */
export function bundleText(bundle: Bundle): string {
  return canonicalJson(bundle);
}
