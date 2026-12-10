import assert from 'node:assert/strict';import vm from 'node:vm';
import {renderedXText,modernReplyLabel,xPageExpression} from '../src/x-rendered-text.mjs';
const text=s=>({nodeType:3,textContent:s});
function element(tag,children=[],attributes={}){
 const n={nodeType:1,tagName:tag,childNodes:children,src:attributes.src||'',innerText:attributes.innerText||'',getAttribute:k=>attributes[k]??null,style:attributes.style||{display:'inline',visibility:'visible'}};
 n.querySelectorAll=()=>{const result=[];for(const c of children)if(c.nodeType===1){if(c.tagName==='IMG'&&c.getAttribute('alt')!==null)result.push(c);result.push(...c.querySelectorAll());}return result;};return n;
}
const image=alt=>element('IMG',[],{src:'https://abs-0.twimg.com/emoji/v2/svg/fixture.svg',alt});
assert.equal(modernReplyLabel('3 条回复。回复'),true);
assert.equal(modernReplyLabel('3 replies. Reply'),true);
assert.equal(modernReplyLabel('排序回复：相关'),false);
const original=globalThis.getComputedStyle;globalThis.getComputedStyle=e=>e.style;
try{
 const value='朋友🤝\n\n肤色🤝🏽 组合👩‍💻 国旗🇨🇳 键帽1️⃣';
 const body=element('DIV',[element('SPAN',[text('朋友')]),image('🤝'),element('SPAN',[text('\n\n肤色')]),image('🤝🏽'),text(' 组合'),image('👩‍💻'),text(' 国旗'),image('🇨🇳'),text(' 键帽'),image('1️⃣'),element('SPAN',[text('隐藏')],{style:{display:'none',visibility:'visible'}}),element('IMG',[],{src:'https://example.test/photo.png',alt:'unrelated photo'})],{innerText:'朋友\n\n肤色 组合 国旗 键帽'});
 assert.equal(renderedXText(body),value);assert.notEqual(body.innerText,value);
 assert.equal(renderedXText(element('DIV',[text('无表情')],{innerText:'无表情'})),'无表情');
 assert.equal(renderedXText(element('DIV',[text('a'),element('BR'),image('🤝')],{innerText:'a\n'})),'a\n🤝');
 const context={document:{body},getComputedStyle:e=>e.style};const keys=Object.keys(context);
 assert.equal(vm.runInNewContext(xPageExpression(function publicBody(){return renderedXText(document.body);}),context),value);assert.deepEqual(Object.keys(context),keys,'dependency stays lexical, no browser globals installed');
}finally{if(original)globalThis.getComputedStyle=original;else delete globalThis.getComputedStyle;}
console.log('X RENDERED TEXT PASS: actual X inline IMG-alt structure, plain text, BR/newlines, skin tones, ZWJ, flags, keycaps, hidden text and unrelated image rejection; serialized lexical dependency; no expected-text normalization. Offline only.');
