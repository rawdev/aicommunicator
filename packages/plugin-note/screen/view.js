// 화면의 보기 값(plugin-guide 4.4절의 readViewState, saveViewState). 호스트는 화면마다 값 하나를 이 브라우저에 지니므로, 펜의 고른 색과 굵기
// (markPen), 층 보이기(layers), 첨삭과 닫힌 첨삭 보이기(marks: { show, closed })가 그 값 하나를 열쇠로 나누어 쓴다. 따로 읽고 쓰면 서로의 것을 덮으므로 읽은 값을 여기 하나만 둔다.
// 보기 값은 작업에 들지 않는다(되돌리기와 저장 파일과 상관없다).

/** call 은 호스트를 부르는 함수다. 돌려주는 store(key) 는 { get(), set(value) } 이고 mark-pen 의 setStorage 가 그대로 받는다. */
export function viewStore(call) {
  let loaded = null;
  let whole = {};
  const load = () => {
    loaded = loaded ?? Promise.resolve()
      .then(() => call('readViewState'))
      .then((r) => { whole = r && r.value && typeof r.value === 'object' && !Array.isArray(r.value) ? r.value : {}; return whole; }, () => whole);
    return loaded;
  };
  return (key) => ({
    get: () => load().then((w) => (Object.prototype.hasOwnProperty.call(w, key) ? w[key] : null)),
    set: (value) => load().then(() => {
      whole = { ...whole, [key]: value };
      return call('saveViewState', { value: whole });
    }).catch(() => {}),
  });
}
