// 발표 자료의 이동 스크립트(html-slides.md 6절)와 다른 화면을 넣은 발표 자료(22절)의 고정 스크립트에 드는 글. 타입 없는 보통 JavaScript 다.
// 논리(deck.ts 가 다시 내보낸다)와 build.mjs 가 같이 읽는다. build.mjs 는 이 파일의 "guard:begin" 과 "guard:end" 사이 글과 DECK_RUNTIME 을
// 이어 고정 스크립트를 만들고(@aic/plugin-sdk/html-script), 그 글과 sha256 을 src/deck-source.js 에 적는다. screens.test.ts 가 같은 방법으로
// 다시 만들어 같은지 본다. DECK_RUNTIME 은 화면이 없는 발표 자료의 파일과 편집 화면에 지금까지와 같은 글자로 들어간다.

/** 페이지의 크기(CSS 픽셀). */
export const SLIDE_W = 1920;
export const SLIDE_H = 1080;

/**
 * 페이지를 보이고 넘기는 스크립트(6절). 화면과 저장 파일에 같은 글자로 들어간다. 바깥 변수를 쓰지 않는다.
 * 편집 화면은 window.aicDeck.go(id) 로 페이지를 고르고 aic-deck-show 이벤트로 바뀐 페이지를 안다.
 * 페이지를 보일 때 그 페이지의 움직이는 SVG 를 처음부터 다시 돌린다(replay, html-slides.md 17절). <img> 의 SVG 는 파일을 열 때
 * 움직임이 시작되어 그 페이지에 오면 이미 끝나 있기 때문이다. data:image/svg+xml 주소에 매개변수(aic-run=N)를 넣어 새 그림으로
 * 읽게 하고(Edge 에서 SMIL 과 CSS @keyframes 모두 처음부터 돈다), 문서 안의 <svg> 는 setCurrentTime(0) 으로 SMIL 을 되돌린다.
 * Edge 는 막 보이게 된 <svg> 에 바로 setCurrentTime(0) 을 하면 첫 장면에 멈춘다. 그래서 바로 한 번(끝난 장면이 보이지 않게) 하고
 * 두 프레임 뒤에 한 번 더 한다. 문서 안의 CSS 움직임은 display:none 에서 나오면 브라우저가 처음부터 돌린다.
 */
export const DECK_RUNTIME = `(function(){
var W=${SLIDE_W},H=${SLIDE_H},root=document.documentElement;
var slides=Array.prototype.slice.call(document.querySelectorAll('.aic-slide'));
var cur=-1;
function fit(){var s=Math.min(window.innerWidth/W,window.innerHeight/H);if(!(s>0))s=.5;root.style.setProperty('--aic-scale',String(s));}
function indexOf(id){for(var i=0;i<slides.length;i++)if(slides[i].id===id)return i;return -1;}
var runs=0;
function replay(s){
runs++;
var im=s.querySelectorAll('img[src]');
for(var j=0;j<im.length;j++){var u=im[j].getAttribute('src')||'';if(/^data:image\\/svg\\+xml[;,]/i.test(u))im[j].setAttribute('src',u.replace(/^data:image\\/svg\\+xml(;aic-run=\\d+)?/i,'data:image/svg+xml;aic-run='+runs));}
}
function rewind(s){var sv=s.querySelectorAll('svg');for(var k=0;k<sv.length;k++){if(!sv[k].ownerSVGElement&&sv[k].setCurrentTime){try{sv[k].setCurrentTime(0);}catch(e){}}}}
function show(i,fromHash){
if(!slides.length)return;
i=Math.max(0,Math.min(slides.length-1,i));
if(i===cur)return;
cur=i;
replay(slides[i]);
for(var k=0;k<slides.length;k++){if(k===i)slides[k].removeAttribute('hidden');else slides[k].setAttribute('hidden','');}
rewind(slides[i]);
var raf=function(f){if(window.requestAnimationFrame)window.requestAnimationFrame(f);else setTimeout(f,16);};raf(function(){raf(function(){if(cur===i)rewind(slides[i]);});});
if(!fromHash){try{if(location.hash!=='#'+slides[i].id)history.replaceState(null,'','#'+slides[i].id);}catch(e){}}
try{document.dispatchEvent(new CustomEvent('aic-deck-show',{detail:{id:slides[i].id,index:i}}));}catch(e){}
}
function go(x){if(typeof x==='number')show(x);else{var i=indexOf(String(x));if(i>=0)show(i);}}
function fullscreen(){var d=document;if(d.fullscreenElement){if(d.exitFullscreen)d.exitFullscreen();return;}if(d.fullscreenEnabled&&root.requestFullscreen)root.requestFullscreen().catch(function(){});}
document.addEventListener('click',function(e){
if(e.defaultPrevented)return;
var t=e.target&&e.target.closest?e.target:null;
if(t&&t.closest('.aic-fs')){e.preventDefault();fullscreen();return;}
var a=t?t.closest('a[href]'):null;
if(a){var h=a.getAttribute('href')||'';if(h.charAt(0)==='#'){e.preventDefault();if(a.getAttribute('aria-disabled')==='true')return;var i=indexOf(h.slice(1));if(i>=0)show(i);}return;}
if(t&&t.closest('button,input,select,textarea,summary,label'))return;
if(e.button===0)show(cur+1);
});
document.addEventListener('keydown',function(e){
if(e.altKey||e.ctrlKey||e.metaKey)return;
var k=e.key;
if(k==='ArrowRight'||k==='PageDown'||k===' '||k==='Spacebar')show(cur+1);
else if(k==='ArrowLeft'||k==='PageUp')show(cur-1);
else if(k==='Home')show(0);
else if(k==='End')show(slides.length-1);
else if(k==='f'||k==='F')fullscreen();
else return;
e.preventDefault();
});
window.addEventListener('hashchange',function(){var i=indexOf(location.hash.slice(1));if(i>=0)show(i,true);});
window.addEventListener('resize',fit);
if(document.fullscreenEnabled){var b=document.querySelectorAll('.aic-fs');for(var j=0;j<b.length;j++)b[j].removeAttribute('hidden');}
fit();
var start=indexOf(location.hash.slice(1));
show(start>=0?start:0,true);
window.aicDeck={go:go,next:function(){show(cur+1);},prev:function(){show(cur-1);},index:function(){return cur;},count:slides.length};
})();`;

// guard:begin
/**
 * 다른 화면을 넣은 발표 자료(22절)에서 부분(data-aic-part)과 이동 스크립트가 서로 방해하지 않게 한다. 이동 스크립트는 페이지의 아무 곳이나
 * 누르면 다음 페이지로 가고 Space 로도 넘긴다. 그런데 부분 안의 누르기(마인드맵 접기, 끌기, 애니메이션 멈추기)와 부분이 받은 키(노드를 접는
 * Enter 와 Space, 도구 줄 버튼의 Space)는 그 부분의 것이다. 그래서 부분에서 올라오는 click 과, 부분이 처리했거나(preventDefault) Space 나
 * Enter 인 keydown 을 부분에서 멈춘다. 화살표 같은 다른 키는 그대로 페이지를 넘긴다. 부분의 스크립트는 무대와 버튼에서 받으므로 그 전에 돈다.
 * 페이지가 보일 때(이동 스크립트의 aic-deck-show) 문서에 aic-view-shown 을 알려, 숨은 페이지에서 켠 부분이 그리기 전에 제 크기에 맞추게
 * 한다(SDK 의 htmlViewZoom). 이동 스크립트가 처음 페이지를 보이기 전에 불러야 한다.
 */
function deckPartGuard(doc) {
  const parts = doc.querySelectorAll('[data-aic-part]');
  for (let i = 0; i < parts.length; i += 1) {
    parts[i].addEventListener('click', (ev) => ev.stopPropagation());
    parts[i].addEventListener('keydown', (ev) => {
      if (ev.defaultPrevented || ev.key === ' ' || ev.key === 'Spacebar' || ev.key === 'Enter') ev.stopPropagation();
    });
  }
  doc.addEventListener('aic-deck-show', () => doc.dispatchEvent(new Event('aic-view-shown')));
}
// guard:end

/**
 * 다른 화면을 넣은 발표 자료의 고정 스크립트의 마지막 글. 부분을 지키는 문장 뒤에 이동 스크립트를 글자 그대로 둔다. build.mjs 와 시험이 같이 쓴다.
 */
export const DECK_SCRIPT_START = `deckPartGuard(document);
${DECK_RUNTIME}`;

export { deckPartGuard };
