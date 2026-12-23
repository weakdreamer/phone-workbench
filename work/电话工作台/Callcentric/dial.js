  const number=el('number'),book=el('book'),pad=el('pad'),mode=el('mode');
  const display=el('display');
  const serviceLine='17771234567';
  let starting=false,wasActive=false,editingNumber=false,tones=Promise.resolve();
  function canonical(value){
    let n=value.replace(/[().\s-]/g,'');
    if(n.startsWith('+'))n='011'+n.slice(1);
    else if(n.startsWith('00'))n='011'+n.slice(2);
    if(n.startsWith('0111'))n=n.slice(3);
    if(/^1?777\d{7}$/.test(n))return '1'+n.slice(-10);
    if(/^[2-9]\d\d[2-9]\d{6}$/.test(n))n='1'+n;
    return /^(?:1[2-9]\d\d[2-9]\d{6}|011[2-9]\d{6,14})$/.test(n)?n:'';
  }
  function pretty(n){
    return n.startsWith('011')?'+'+n.slice(3):n.replace(/^1(\d{3})(\d{3})(\d{4})$/,'+1 $1 $2 $3');
  }
  function fillBook(){
    book.replaceChildren(new Option('选号码',''));
    const g=node('optgroup');g.label='通话需求';
    const found=new Set();
    const add=(name,value)=>{
      const dest=canonical(value||'');
      if(!dest||found.has(dest))return;
      found.add(dest);g.append(new Option(name+' · '+pretty(dest),dest));
    };
    for(const item of workspace.cases)add(item.name,item.phone);
    for(const link of document.querySelectorAll('#view-case a[href^="tel:"]'))add('话术中的号码',link.getAttribute('href').slice(4));
    if(found.size)book.append(g);
    book.append(new Option('Callcentric · 17771234567',serviceLine));
  }
  document.getElementById('tab-live').addEventListener('click',fillBook);
  book.onchange=()=>{
    const v=book.value;if(!v)return;
    number.value=pretty(v);book.value='';number.oninput();
    number.focus();number.setSelectionRange(number.value.length,number.value.length);
  };
  number.oninput=()=>{editingNumber=true;dialPaint(last)};
  display.oninput=()=>{
    if(last.active)return;
    number.value=display.value;
    number.setSelectionRange(display.selectionStart,display.selectionEnd);
    number.oninput();
  };
  function copyCursor(){number.setSelectionRange(display.selectionStart,display.selectionEnd)}
  display.onselect=display.onkeyup=display.onclick=copyCursor;
  el('pad-start').onclick=()=>el('start').click();
  el('pad-end').onclick=()=>el('end').click();
  el('pad-mute').onclick=()=>el('mute').click();
  el('pad-pause').onclick=()=>el('pause').click();
  button('pad-start','phone','拨号');
  button('pad-end','hang','挂断');

  el('padbtn').setAttribute('aria-expanded',String(!pad.hidden));
  // Both readouts share the same in-memory list. It never becomes the dial destination.
  let presses=[],pressId=0,conceal=false,shownKeys='',callLine='',finalCount='';
  const readouts=[el('keys'),el('pad-keys')].map((row,i)=>{
    const label=node('span','lv-key-label','通话按键');
    const digits=node('div','lv-key-seq'),status=node('span','lv-key-result');
    digits.dir='ltr';digits.setAttribute('aria-label','本次按键顺序');
    status.title='本机送出后，请听对方语音确认是否受理';
    if(!i)status.setAttribute('role','status');
    const mask=node('button','','隐藏'),clear=node('button','','清屏');
    mask.type=clear.type='button';
    mask.onclick=()=>{conceal=!conceal;renderKeys(last)};
    clear.title='只清除屏幕上的数字，不能撤回按键';
    clear.onclick=()=>{presses=[];renderKeys(last)};
    row.append(label,digits,status,mask,clear);
    return {row,digits,status,mask,clear};
  });
  function renderKeys(s){
    const active=!!s.active,ready=canTone(s);
    const stamp=[active,ready,conceal,pad.hidden,pressId,presses.length,s.toneSeq,
      presses.map(p=>p.result).join('.')].join('/');
    if(stamp===shownKeys)return;
    shownKeys=stamp;
    const sent=presses.filter(p=>p.result==='sent').length;
    const failed=presses.filter(p=>p.result==='failed').length;
    const unknown=presses.filter(p=>p.result==='unknown').length;
    const waiting=presses.length-sent-failed-unknown;
    const summary=['本机已送出 '+sent+'/'+presses.length,waiting&&waiting+' 待确认',
      failed&&failed+' 未送出',unknown&&unknown+' 无回执'].filter(Boolean).join(' · ');
    const labels={pending:'待确认',sent:'本机已送出',failed:'未送出',unknown:'未收到本机回执'};
    for(const {row,digits,status,mask,clear} of readouts){
      row.hidden=!active;
      digits.replaceChildren();
      status.textContent='';
      if(!active)continue;
      mask.textContent=conceal?'显示':'隐藏';
      mask.setAttribute('aria-pressed',String(conceal));
      clear.disabled=!presses.length;
      row.classList.toggle('empty',!presses.length);
      if(!presses.length){
        digits.textContent=ready?'按 0–9、* 或 #':'等待线路就绪';
      }else{
        for(const p of presses){
          const key=node('span',p.result+(p.gap?' gap':''),conceal?'•':p.digit);
          key.title=labels[p.result];digits.append(key);
        }
        digits.scrollLeft=digits.scrollWidth;
      }
      status.classList.toggle('warn',!!(failed||unknown));
      status.textContent=!presses.length?'':s.toneReceipts?summary:(s.toneStatus||'等待本机回执');
    }
  }
  function syncKeys(s){
    const line=s.active?s.line:'';
    if(line!==callLine){
      presses=[];conceal=false;callLine=line;shownKeys='';
      if(line)finalCount='';
    }
    for(const p of presses){
      const ack=s.toneReceipts?.[p.id];
      if(ack)p.result=ack;
    }
    renderKeys(s);
  }
  window.addEventListener('pagehide',()=>{
    presses=[];shownKeys='';renderKeys({active:false});
  });
  function openPad(on){
    pad.hidden=!on;
    el('padbtn').setAttribute('aria-expanded',String(on));
    if(on&&!last.active){display.focus({preventScroll:true});display.setSelectionRange(display.value.length,display.value.length);copyCursor()}
    else if(on)el('hidepad').focus({preventScroll:true});
    button('padbtn','keypad',on?'收起键盘':(last.active?'通话按键':'键盘'));renderKeys(last);requestAnimationFrame(resize);
  }
  el('padbtn').onclick=()=>openPad(pad.hidden);
  el('hidepad').onclick=()=>openPad(false);
  document.addEventListener('keydown',e=>{
    if(panel.hidden||e.isComposing||e.ctrlKey||e.altKey||e.metaKey)return;
    if(e.key==='Escape'&&!pad.hidden){openPad(false);return}
    if(e.target.matches('textarea,select,[contenteditable],input:not([readonly])'))return;
    if(!last.active&&pad.hidden)return;
    if(/^[0-9*#]$/.test(e.key)){
      e.preventDefault();e.stopImmediatePropagation();
      if(!e.repeat)keyInput(e.key,'keyboard');
    }else if(!last.active&&e.key==='Backspace'){
      e.preventDefault();editNumber('',true);
    }
  },true);
  function canTone(s){return s.active&&s.connected&&s.audioReady&&s.status==='通话中'&&!!s.line}
  function tone(digit,source='pad'){
    if(!last.active)return;
    const line=last.line;
    const b=el('digits').querySelector('[data-tone="'+digit+'"]');
    if(b){b.classList.add('pressed');setTimeout(()=>b.classList.remove('pressed'),175)}
    const now=Date.now(),previous=presses.at(-1);
    const item={id:++pressId,digit,now,gap:previous&&now-previous.now>3500,result:canTone(last)?'pending':'failed'};
    presses.push(item);renderKeys(last);
    if(item.result==='failed')return;
    const unconfirmed=()=>{
      if(last.line!==line||!last.active||item.result!=='pending')return;
      item.result='unknown';renderKeys(last);
    };
    tones=tones.then(async()=>{
      if(last.line!==line||!last.active)return;
      const result=await send('digit',{digit,line,source,press:item.id});
      if(!result)unconfirmed();
      else if(item.result==='pending')setTimeout(unconfirmed,4000);
      await new Promise(resolve=>setTimeout(resolve,125));
    }).catch(unconfirmed);
  }
  function editNumber(digit,back=false){
    if(last.active||starting)return;
    let i=number.selectionStart??number.value.length,j=number.selectionEnd??i;
    if(back&&i===j)i=Math.max(0,i-1);
    if(number.value.length-(j-i)+digit.length>number.maxLength)return;
    number.setRangeText(digit,i,j,'end');number.oninput();display.setSelectionRange(number.selectionStart,number.selectionEnd);
  }
  function keyInput(digit,source='pad'){
    if(last.active)return tone(digit,source);
    if(/^[0-9]$/.test(digit))editNumber(digit);
  }
  for(const d of '123456789*0#'){
    const b=node('button','',d);b.type='button';b.dataset.tone=d;
    const sub=({2:'ABC',3:'DEF',4:'GHI',5:'JKL',6:'MNO',7:'PQRS',8:'TUV',9:'WXYZ',0:'+'})[d];
    b.setAttribute('aria-label',d);if(sub)b.append(node('small','',sub));
    b.onclick=()=>keyInput(d);el('digits').append(b);
  }
  el('plus').onclick=()=>{if(!number.value.startsWith('+')){number.setRangeText('+',0,0,'preserve');number.oninput()}};
  el('erase').onclick=()=>editNumber('',true);
  el('empty-number').onclick=()=>{number.value='';number.oninput()};
  function dialPaint(s){
    if(s.active!==wasActive){
      wasActive=s.active;
      editingNumber=false;
      if(s.active){number.value=pretty(s.number||'');mode.value=s.mode||'talk'}
      else if(s.endReason){
        finalCount=s.toneTotal?' · 按键本机已送出 '+s.toneSent+'/'+s.toneTotal:'';
      }
    }
    const dest=canonical(number.value),test=dest===serviceLine;
    syncKeys(s);
    book.hidden=!!s.active;
    number.readOnly=!!s.active||starting;
    enabled('mode',!starting);enabled('book',!starting);
    enabled('start',!!token&&s.dialer===2&&!s.active&&!offline&&!starting&&!!dest);
    display.hidden=!!s.active;
    if(display.value!==number.value)display.value=number.value;
    display.readOnly=number.readOnly;
    for(const id of ['pad-start','plus','erase','empty-number'])el(id).hidden=!!s.active;
    el('pad-start').disabled=el('start').disabled;
    for(const id of ['end','pause','mute']){
      const b=el('pad-'+id);
      b.hidden=el(id).hidden;b.disabled=el(id).disabled;
    }
    button('pad-mute',s.muted?'muted':'mic',s.muted?'取消静音':'静音');
    button('pad-pause',s.paused?'play':'pause',s.paused?'恢复':'暂停');
    el('pad-state').textContent=s.active?[s.linkStatus||s.status,el('clock').textContent,s.echo?(s.muted?'已静音':s.mic?'麦克风已开':'麦克风未开'):s.mode==='speaker'?'只收听':'仅字幕'].filter(Boolean).join(' · '):s.endReason&&!editingNumber?s.status+' · '+s.callTime+' 秒':mode.selectedOptions[0].textContent;
    el('padlabel').textContent=s.active?'通话按键':'拨号键盘';
    button('padbtn','keypad',pad.hidden?(s.active?'通话按键':'键盘'):'收起键盘');
    for(const b of el('digits').children)b.disabled=s.active?!canTone(s):!/[0-9]/.test(b.dataset.tone);
    const info=el('info');
    const device=mode.value==='talk'?'YYK-Q16 · 双向通话':mode.value==='speaker'?'YYK-Q16 · 只收听，不开麦':'仅字幕 · 不播放，不开麦';
    const count=number.value.replace(/\D/g,'').length;
    const entered=count?'已输入 '+count+' 位':'';
    el('pad-status').hidden=!!s.active;
    el('pad-status').textContent=s.active?'':entered+(count?(dest?' · 可拨号':' · 请核对号码'):'');
    info.hidden=!!s.active||(!number.value&&(!s.endReason||editingNumber));
    if(s.active){
      info.textContent='';
    }else if(s.endReason&&!editingNumber){
      info.textContent=s.endReason+' · 通话 '+Math.floor(s.callTime/60)+' 分 '+s.callTime%60+' 秒'+finalCount+' · 详情见历史记录';
    }else{
      info.textContent=(entered?entered+' · ':'')+(!dest?(number.value?'号码不完整，请核对区号和位数。':'北美号码可直接输入 10 位，国际号码请加 + 和国家代码。'):
        (test?'Callcentric · 手动按键':'将拨打 '+pretty(dest)+' · Callcentric 按套餐计费'))+'　'+device;
    }
  }
  async function dialNow(){
    const dest=canonical(number.value);
    if(!dest||starting||el('start').disabled)return;
    const selectedMode=mode.value;
    starting=true;dialPaint(last);
    cancelTranslation();showArchive(false);held=null;activeRow();hideTip();
    if(editing)toggleEditor(false);
    grid.scrollTop=0;panel.scrollTop=0;window.scrollTo(0,0);
    try{await send('start',{number:dest,mode:selectedMode})}
    finally{starting=false;dialPaint(last)}
  }
