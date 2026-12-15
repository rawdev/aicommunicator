// 이 코어가 든 AIC 의 버전과 manifest 의 requires.aic 검사(rawdev 2026-12-15). 버전은 packages/cli/package.json 의 version 한 곳에 있다. 설치
// 패키지의 package.json 도 build.mjs 가 이 값으로 만들고, esbuild 는 이 JSON 을 bin/aic.js 에 넣는다. 그래서 aic 로 켠 코어, aic plugin 명령,
// 호스트 화면의 [설치], 소스로 켠 main.ts, 시험이 모두 같은 값을 읽는다. 켤 때 넘겨받는 값이 아니므로 버전을 모르는 코어는 없다.
import cli from '../../cli/package.json' with { type: 'json' };
import { aicAccepts } from '../../manifest/src/index.ts';

/** 이 AIC 의 버전(packages/cli/package.json). 고정한 글로 쓰지 않는다. */
export const AIC_VERSION: string = cli.version;

/** AIC 를 업데이트하는 방법. 켜진 AIC 가 파일을 쥐고 있으면 Windows 에서 설치가 실패하므로 끄고 설치한 뒤 다시 켠다(035 14절 22번). */
export const AIC_UPDATE_HINT = 'Update AIC: run aic stop, then npm i -g aicommunicator, then aic start';

/**
 * 플러그인의 requires.aic 가 이 AIC 보다 높으면 그 버전이고, 적지 않았거나 맞으면 null 이다. requires.aic 는 가장 낮은 버전 하나이고 위 한도는
 * 없다(aicAccepts). 이 AIC 의 버전이 semver 가 아니면 requires.aic 를 적은 플러그인은 모두 맞지 않는다. 버전을 읽지 못했다고 모두 받지는 않는다.
 * requires 는 설치한 플러그인의 manifest(checkManifest 를 지났다)이거나 등록 사이트가 준 것(믿지 않는 입력)이다. 사이트가 준 값이 글이 아니면
 * 견주지 않는다. 그런 묶음은 받을 때 묶음 검사(readBundle)가 까닭과 함께 거절하기 때문이다. aic 는 시험이 바꿔 넣는다.
 */
export function aicNeeded(requires: { aic?: unknown } | null | undefined, aic: string = AIC_VERSION): string | null {
  const need = requires?.aic;
  if (typeof need !== 'string') return null;
  return aicAccepts(need, aic) ? null : need;
}

/** 맞지 않는 까닭의 글. "<플러그인> needs ..." 처럼 앞에 이름을 붙여 쓴다. */
export function aicNeedText(need: string, aic: string = AIC_VERSION): string {
  return `needs AIC ${need} or later, and this AIC is ${aic}`;
}
