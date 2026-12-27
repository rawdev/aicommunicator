/**
 * 브라우저와 Node 의 fetch 가 열지 않는 포트 가운데 1024 이상인 것(WHATWG Fetch 의 bad port 목록). 여기에 켠 서버에는 아무도 닿지 못한다: fetch 는
 * `fetch failed`(까닭은 `bad port`)로 실패하고 브라우저는 화면을 열지 않는다. 포트 0 으로 켜면 운영체제가 이 번호를 줄 수 있다(Windows 의 자동 포트가
 * 1024부터인 컴퓨터가 있다). 시험의 가짜 서버도 이 목록을 쓴다(tests/ports.mjs).
 */
const BLOCKED = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

export const blockedPort = (port: number) => BLOCKED.has(port);
