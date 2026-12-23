;(() => {
  const el=id=>document.getElementById('lv-'+id);
  const panel=document.getElementById('view-live');
  panel.replaceChildren(el('template').content.cloneNode(true));
  const linkKey='phone.session:'+location.pathname,draftKey=linkKey+':draft';
  const parseLink=value=>value?.match(/^#live-(\d+)-([a-zA-Z0-9_-]{43})$/);
  let token=parseLink(location.hash);
  try{
    if(token)sessionStorage.setItem(linkKey,location.hash);
    else token=parseLink(sessionStorage.getItem(linkKey));
    el('input').value=sessionStorage.getItem(draftKey)||'';
  }catch{}
  if((token&&!chaseRoute)||location.hash==='#live') useTab('live',false);
  if(parseLink(location.hash))try{history.replaceState(null,'','#live')}catch{}
  let composing=false,debounce=0,pending=false;
  const emergency=document.getElementById('live-stop');
  let last={}, startTime=0, lastFeed='', timer=0, sequence=0, applied=0, offline=0;
  const enabled=(id,ok)=>{el(id).disabled=!ok};
  let writing=!!el('input').value.trim(),askedForManual=false;
  /* call actions */
  /* display controls */
  /* records */
  /* dial controls */
  function feed(s){
    const box=el('feed'),key=JSON.stringify([s.rows,s.mine,s.partial,s.micPartial,s.paused,s.active,pref.compact,s.archive?.latest?.id,s.archive?.latest?.count]);
    if(key===lastFeed)return;lastFeed=key;
    const follow=bottom()||el('latest').hidden;
    const rows=[...s.rows,...(pref.compact?[]:(s.mine||[]))].sort((a,b)=>a.t-b.t).slice(-60);
    if(s.partial&&!pref.compact)rows.push({en:s.partial,draft:true});
    if(s.micPartial&&!pref.compact)rows.push({en:s.micPartial,draft:true,me:true});
    const children=rows.map(r=>{
      const item=node('article','lv-entry '+(r.me?'lv-me':'lv-other')+(r.draft?' lv-draft':''));
      item.append(speakerLine(r.me,r.t,r.draft));
      if(!pref.compact||!r.zh||r.pending||r.untranslated)item.append(node('div','lv-source',r.en));
      if(!r.me&&!r.draft)item.append(node('div','lv-zh',r.zh||'翻译中…'));
      return item;
    });
    if(!children.length){
      const empty=node('div','lv-empty');
      const wave=node('div','lv-wave');
      wave.setAttribute('aria-hidden','true');
      for(const h of [6,12,22,14,32,44,25,35,18,26,12,6]){const bar=node('i');bar.style.height=h+'px';wave.append(bar)}
      empty.append(wave,node('b','',s.paused?'双方转写已暂停':s.active?'正在听取通话':'等待通话接通'),
        node('span','lv-fine',s.active?(s.echo?'开麦时区分你和对方的发言':'收听模式只转写对方'):'接通后显示双方发言和对方的中文译文'));
      const recent=s.archive?.latest;
      if(!s.active&&recent){
        const b=shelfButton('查看最近记录  →');b.title=localDate(recent.created)+' · '+recent.count+' 条';
        b.onclick=()=>showArchive(true);empty.append(b);
      }
      children.push(empty);
    }
    const top=box.scrollTop;box.replaceChildren(...children);if(follow)latest();else box.scrollTop=top;
    el('count').textContent=s.paused?'已暂停':pref.compact?'仅对方中文':rows.length?'对方 '+s.rows.length+' · 我 '+(s.micLines||0):'英语  →  简体中文';
  }
  let switching=false;
  function paint(s){
    const provider={openai:'OpenAI',deepseek:'DeepSeek'}[s.engine];
    if(s.engine!==last.engine){
      cancelTranslation();
      el('autosend').checked=false;
      if(s.engine)el('engine').value=s.engine;
      el('cloud').hidden=!provider;
      el('provider').textContent=provider||'';
      requestAnimationFrame(resize);
    }
    enabled('engine',!!s.engine&&!switching);
    if(s.connected&&!last.connected)startTime=Date.now();
    if(s.engine&&(!last.engine||writing&&!s.manual&&!askedForManual)){
      writing=!!(writing||s.manual);
      if(writing&&!s.manual)requestAnimationFrame(()=>{if(writing&&!last.manual&&!askedForManual)claimManual()});
    }
    last=s;
    const ready=s.model==='就绪', active=s.active;
    const problem=s.connected&&s.status==='通话中'&&s.linkStatus;
    panel.querySelector('.lv-head').classList.toggle('trouble',!!problem);
    el('state').textContent=problem||s.status;
    el('link').hidden=!s.connected||!s.linkDetail;
    el('link').textContent=s.linkDetail||'';
    el('recover').hidden=!s.recovery||!s.connected||(s.separateRepair&&s.mode==='captions');
    el('network').hidden=!s.separateRepair||!s.connected;
    el('network').disabled=!s.canRepair||s.status!=='通话中'||s.linkStatus==='对方保持';
    el('recover').disabled=!s.canRepair||s.status!=='通话中'||(s.linkStatus==='对方保持'&&s.mode==='captions');
    el('state').title=s.rtp?.rx!=null?['当前音轨 · 收包 '+s.rtp.rx+' · 本机发包 '+s.rtp.tx+' · 下行丢包 '+s.rtp.loss,s.uplink].filter(Boolean).join(' · '):'';
    el('dot').classList.toggle('on',s.connected||(!active&&ready));
    el('clock').textContent=s.connected?new Date(Date.now()-startTime).toISOString().slice(Date.now()-startTime>=3600000?11:14,19):'';
    el('status').textContent='分机 101'+(active?' · '+(s.muted?'已静音':s.headset?'YYK-Q16':s.echo?(s.mic?'开麦':'连接中'):s.mode==='speaker'?'收听':'仅字幕'):' · YYK-Q16');
    if(s.connected&&s.quiet&&!problem)el('status').textContent+=' · 收包正常，近乎静音';
    if(s.recovery&&!active)el('status').textContent+=('uplink' in s?' · 双向监测就绪':' · 断流监测就绪');
    el('error').textContent=s.engine&&s.dialer!==2?'此标签连接的是旧版服务，请用启动文件打开新版拨号页。':s.error;
    input.placeholder=!token?'请通过「启动实时通话.command」打开':el('autosend').checked&&!s.paused?'输入中文，停顿后自动翻译…':'输入你想说的话，回车翻译，Shift + 回车换行';
    el('start').hidden=el('mode').hidden=active;el('end').hidden=el('pause').hidden=emergency.hidden=!active;
    el('mute').hidden=!active||!s.echo;
    callActions(s);
    enabled('clear',!active);dialPaint(s);
    const manual=writing||s.manual;
    panel.classList.toggle('manual',!!manual);
    el('auto').hidden=!manual&&!s.canSuggest;
    el('auto').textContent=manual?'恢复自动建议':'换个说法';
    enabled('auto',ready&&!switching&&(manual||(!s.paused&&s.canSuggest)));enabled('send',ready&&!!el('input').value.trim());enabled('copy',!!s.reply);
    savedState(s.archive);
    feed(s);
    if(pending&&ready&&!s.paused&&!composing&&!debounce&&writing)scheduleTranslation();
    el('priority').textContent=manual?'已暂停自动建议':s.canSuggest?'结合双方对话':'';
    if(held){quickPaint();return}
    const show=!writing||s.manual;
    const reply=show?s.reply:'',busy=show&&s.busy;
    el('copy').hidden=!reply;
    el('label').textContent=manual?'我的翻译':'自动建议';
    el('answer').classList.toggle('waiting',!reply);
    el('en').textContent=reply||(busy?(manual?'正在翻译…':'正在拟答…'):manual?'输入中文，翻译后在这里照读':'下一句怎么说？');
    showPronunciation(show?s.ipa:'');
    el('zh').hidden=!!(manual&&reply)||busy;
    el('zh').textContent=reply?(manual?'':s.meaning||''):busy?'':manual?'收到新字幕也不会覆盖你的译文。':'根据对话给出英文和美式音标，或直接输入中文。';
  }
  async function send(op,more={}){
    if(!token)return;
    if(op==='start')more.manual=writing||!!last.manual;
    if(op==='ask'){
      if(switching)return;
      more.engine=last.engine;
    }
    const rev=++sequence;let data;
    try{
      const res=await fetch('http://127.0.0.1:'+token[1]+'/live',{method:'POST',cache:'no-store',credentials:'omit',
        headers:{Authorization:'Bearer '+token[2],'Content-Type':'application/json'},signal:AbortSignal.timeout(3200),
        body:JSON.stringify({op,...more})});
      data=await res.json();
      if(!res.ok){el('error').textContent=data.message;return}
      offline=0;
    }catch{
      offline++;
      if(offline>=2){
        el('state').textContent='连接已中断';el('status').textContent='无法确认线路状态';el('dot').classList.remove('on');
        if(last.active)el('flag').textContent='页面与本机失联约 90 秒后会尝试挂断。';
        el('flag').hidden=!last.active;
      }
      el('error').textContent='本机服务未连接，请用「启动实时通话.command」重新打开。';
      enabled('start',false);enabled('auto',false);enabled('send',false);
      el('saved').textContent='连接中断，暂时无法保存';
      return;
    }
    if(op==='history'||op==='import')return data;
    if(rev>applied){applied=rev;paint(data)}
    return data;
  }
  for(const id of ['recover','network'])el(id).onclick=async()=>{
    if(!last.connected||!last.line||el(id).disabled)return;
    el('recover').disabled=el('network').disabled=true;
    await send('recover',{line:last.line,network:id==='network'});
  };
  async function heartbeat(){
    await send('poll');
    timer=setTimeout(heartbeat,offline>=5?6000:last.busy?100:last.active?250:700);
  }
  const input=el('input');
  function cancelTranslation(){clearTimeout(debounce);debounce=0;pending=false}
  function keepDraft(){
    try{if(input.value)sessionStorage.setItem(draftKey,input.value);else sessionStorage.removeItem(draftKey)}catch{}
  }
  function claimManual(){
    if(held){held=null;activeRow();hideTip()}
    if(editing)toggleEditor(false);
    writing=true;
    if(!askedForManual&&!last.manual&&token){
      askedForManual=true;
      send('manual').finally(()=>{askedForManual=false});
    }
    paint(last);
  }
  function scheduleTranslation(){
    cancelTranslation();keepDraft();
    const filled=!!input.value.trim();
    if(filled&&(!writing||held||editing))claimManual();
    enabled('send',last.model==='就绪'&&!offline&&filled);
    if(!filled||composing||last.paused||!token||switching)return;
    if(!el('autosend').checked)return;
    pending=true;
    debounce=setTimeout(()=>{
      debounce=0;
      if(!composing&&!last.paused&&!switching&&!el('send').disabled)el('form').requestSubmit();
    },700);
  }
  input.addEventListener('compositionstart',()=>{composing=true;cancelTranslation();claimManual()});
  input.addEventListener('compositionend',()=>{composing=false;scheduleTranslation()});
  input.addEventListener('input',e=>{if(!e.isComposing)scheduleTranslation()});
  el('engine').onchange=async()=>{
    cancelTranslation();switching=true;enabled('engine',false);
    held=null;activeRow();hideTip();
    const chosen=el('engine').value;
    try{await send('engine',{engine:chosen})}
    finally{switching=false;el('engine').value=last.engine||'openai';enabled('engine',!!last.engine)}
  };
  el('autosend').onchange=()=>{cancelTranslation();paint(last)};
  el('mode').onchange=()=>dialPaint(last);
  el('start').onclick=dialNow;
  emergency.onclick=el('end').onclick=()=>send('stop');
  el('mute').onclick=()=>send('mute');
  el('pause').onclick=()=>{cancelTranslation();send('pause')};
  el('auto').onclick=()=>{cancelTranslation();if(editing)toggleEditor(false);held=null;activeRow();hideTip();writing=false;send('ask',{intent:''})};
  el('copy').onclick=async()=>{
    const value=held?.[0]||last.reply;if(!value)return;
    await copyText(value,'已复制英文');
    clearTimeout(copyTimer);button('copy','copy','已复制');
    copyTimer=setTimeout(()=>button('copy','copy','复制英文'),1300);
  };
  el('form').onsubmit=e=>{
    e.preventDefault();const intent=el('input').value.trim();
    if(composing)return;
    cancelTranslation();
    if(editing)toggleEditor(false);
    if(!intent){el('input').focus();return}
    if(intent===last.intent&&!last.error&&last.reply&&!last.busy&&!held&&document.activeElement===input)return;
    writing=true;held=null;activeRow();hideTip();send('ask',{intent});
  };
  el('input').onkeydown=e=>{
    if(e.key==='Enter'&&!composing&&!e.isComposing&&e.keyCode!==229&&!e.shiftKey){e.preventDefault();if(!el('send').disabled)el('form').requestSubmit()}
  };
  el('clear').onclick=()=>{
    writing=false;cancelTranslation();showArchive(false);held=null;activeRow();hideTip();
    for(const id of ['input','number'])el(id).value='';
    mode.value='talk';openPad(false);
    keepDraft();if(token)send('clear');else paint(last);
  };
  window.addEventListener('pagehide',()=>{
    clearTimeout(timer);cancelTranslation();
    if(token&&last.active)fetch('http://127.0.0.1:'+token[1]+'/live',{method:'POST',keepalive:true,
      headers:{Authorization:'Bearer '+token[2],'Content-Type':'application/json'},body:'{"op":"stop","pagehide":true}'}).catch(()=>{});
  });
  window.addEventListener('pageshow',e=>{if(token&&e.persisted)heartbeat()});
  fillBook();
  paint({model:token?'正在连接':'未连接',status:token?'正在连接':'未连接',active:false,rows:[],error:token?'':'请在工作台文件夹双击「启动实时通话.command」，打开后再选择是否拨号。'});
  if(token)heartbeat();
})();
