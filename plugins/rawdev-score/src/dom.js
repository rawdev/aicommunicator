// abcjs 가 DOM 없는 곳(QuickJS)에서 SVG 를 만들게 하는 작은 대용 DOM(docs/ko/history/draft_plugin_score.md 2.5절). 논리에서만 쓴다.
// 글꼴을 잴 수 없으므로 글자 폭은 어림한 표(W)로 정한다. ser() 는 그림에 필요 없는 속성을 빼고 SVG 글로 적는다.
export function installDom(g){
 if(g.document&&g.El)return;
 // Width tables (per 1000 em), rough: Times and Helvetica
 var W={};
 var T=" 250!333\"408#500$500%833&778'180(333)333*500+564,250-333.250/278:278;278<564=564>564?444@921A722B667C667D722E611F556G722H722I333J389K722L611M889N722O722P556Q722R667S556T611U722V722W944X722Y722Z611a444b500c444d500e444f333g500h500i278j278k500l278m778n500o500p500q500r333s389t278u500v500w722x500y500z444";
 T.replace(/([^0-9]|[0-9](?=\d{3}))(\d{3})/g,function(_,c,n){W[c]=+n;return ''});
 for(var d=0;d<10;d++)W[''+d]=500;
 function tw(s,size,face){var k=/helv|arial|sans/i.test(face||'')?1.1:1,w=0;for(var i=0;i<s.length;i++){var c=s.charCodeAt(i);w+=c>0x2e80?1000:(W[s[i]]||500)*k;}return w*size/1000;}
 function El(n){this.tagName=n;this.attrs={};this.childNodes=[];this.style={};this.dataset={};this.parentNode=null;this.text=null;}
 var P=El.prototype;
 P.setAttribute=function(k,v){this.attrs[k]=''+v;if(k.indexOf('data-')===0)this.dataset[k.slice(5)]=''+v;};
 P.setAttributeNS=function(_,k,v){this.setAttribute(k,v)};
 P.getAttribute=function(k){return k in this.attrs?this.attrs[k]:null};
 P.removeAttribute=function(k){delete this.attrs[k]};
 P.hasAttribute=function(k){return k in this.attrs};
 P.appendChild=function(c){if(c.parentNode)c.parentNode.removeChild(c);c.parentNode=this;this.childNodes.push(c);return c};
 P.insertBefore=function(c,r){if(c.parentNode)c.parentNode.removeChild(c);c.parentNode=this;var i=r?this.childNodes.indexOf(r):-1;if(i<0)this.childNodes.push(c);else this.childNodes.splice(i,0,c);return c};
 P.removeChild=function(c){var i=this.childNodes.indexOf(c);if(i>=0)this.childNodes.splice(i,1);c.parentNode=null;return c};
 P.addEventListener=P.removeEventListener=P.focus=function(){};
 P.all=function(){return this.childNodes.reduce(function(a,c){return c.tagName?a.concat([c],c.all()):a},[])};
 P.querySelector=function(q){return this.querySelectorAll(q)[0]||null};
 P.querySelectorAll=function(q){return this.all().filter(function(e){return e.tagName===q})};
 Object.defineProperties(P,{
  parentElement:{get:function(){return this.parentNode}},
  children:{get:function(){return this.childNodes.filter(function(c){return c.tagName})}},
  firstChild:{get:function(){return this.childNodes[0]||null}},
  lastChild:{get:function(){return this.childNodes[this.childNodes.length-1]||null}},
  textContent:{get:function(){return this.text!==null?this.text:this.childNodes.map(function(c){return c.textContent}).join('')},set:function(v){this.childNodes=[];if(this.tagName){this.childNodes=[new Txt(v)];}else this.text=v}},
  innerHTML:{get:function(){return ''},set:function(v){this.childNodes=v?[new Txt(v==='&nbsp;'?'\u00a0':v)]:[]}},
  classList:{get:function(){var e=this;function l(){return (e.attrs['class']||'').split(' ').filter(Boolean)}return{add:function(c){var a=l();if(a.indexOf(c)<0)a.push(c);e.attrs['class']=a.join(' ')},remove:function(c){e.attrs['class']=l().filter(function(x){return x!==c}).join(' ')},contains:function(c){return l().indexOf(c)>=0}}}}
 });
 function Txt(v){this.tagName='';this.childNodes=[];this.text=''+v;this.parentNode=null}
 Txt.prototype=Object.create(P);
 P.getBBox=function(){
  if(this.tagName==='text'){var s=parseFloat(this.attrs['font-size'])||12,f=this.attrs['font-family'],w=0,n=0;this.children.forEach(function(t){n++;w=Math.max(w,tw(t.textContent,s,f))});if(!n){n=1;w=tw(this.textContent,s,f)}if(/bold/.test(this.attrs['font-weight']||''))w*=1.06;return{x:+this.attrs.x||0,y:(+this.attrs.y||0)-s*.9,width:w,height:s*1.15*n}}
  return{x:0,y:0,width:10,height:10}};
 function esc(s){return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
 P.ser=function(){if(!this.tagName)return esc(this.text);var o='<'+this.tagName,k;for(k in this.attrs){if(k==='class'||k==='data-name'||k==='selectable'||k==='tabindex'||k==='data-index')continue;o+=' '+k+'="'+esc(this.attrs[k])+'"'}return o+'>'+this.childNodes.map(function(c){return c.ser()}).join('')+'</'+this.tagName+'>'};
 var doc={createElement:function(n){return new El(n.toLowerCase())},createElementNS:function(_,n){return new El(n)},createTextNode:function(t){return new Txt(t)},body:new El('body'),getElementById:function(){return null}};
 doc.querySelector=function(q){return q==='body'?doc.body:null};
 g.window=g;g.self=g;g.document=doc;if(!g.navigator)g.navigator={userAgent:''};g.El=El;
 g.console=g.console||{log:function(){},error:function(){},warn:function(){}};
 g.addEventListener=function(){};
}
