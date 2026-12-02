// aicommunicator-plugin-check(packages/manifest): 플러그인 manifest 검사, 버전 범위, 묶음 파일, 상태 id(036), 외부 연결의 메시지 표(032 31.3절),
// 설명서와 예제 파일(037 5절). 코어, aic 명령, 등록 사이트가 함께 쓴다. 다른 패키지에 기대지 않고 node 내장 모듈만 쓴다. 타입을 지우기만 하면
// 도는 TypeScript 로만 쓴다(enum, 생성자 인자 칸 없음).
export * from './version.ts';
export * from './manifest.ts';
export * from './icon.ts';
export * from './bundle.ts';
export * from './state.ts';
export * from './messages.ts';
export * from './sample.ts';
