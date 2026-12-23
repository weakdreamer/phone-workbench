  const archive=el('archive'),log=el('log'),sessions=el('sessions');
  let logVersion=0,seenRevision=-1,logRows=[],logMode='talk',openedSession='';
  const localDate=t=>new Date(t*1000).toLocaleString('zh-CN',{hour12:false});
  const clockAt=t=>new Date(t*1000).toLocaleTimeString('zh-CN',{hour12:false});
  const spoken=new Set(['mic','caption','mic_partial','caption_partial']);
  function speakerLine(me,t,draft){
    const meta=node('div','lv-speaker');
    meta.append(node('strong','',me?'我':'对方'),node('time','',t?clockAt(t):''));
    if(draft)meta.append(node('small','','未定稿'));
    return meta;
  }
  function savedState(meta){
    const saved=el('saved');
    saved.textContent=meta?.warning||last.recordWarning||(!meta?'未连接记录库':last.paused?'双方转写已暂停':last.active&&last.echo?(last.muted?'已静音 · 只记对方':last.micRecording?'双向转写 · 我的发言 '+last.micLines+' 句':'等待麦克风接入'):last.active?'仅转写对方':'文字存本机 · 不保存录音');
    saved.classList.toggle('warning',!!(meta?.warning||last.recordWarning));
    enabled('records',!!meta);
    if(meta&&!archive.hidden&&seenRevision!==meta.revision&&!el('store').disabled)loadLog(sessions.value);
  }
  function showArchive(open){
    archive.hidden=!open;el('feed').hidden=open;
    el('records').setAttribute('aria-expanded',String(open));
    el('records').setAttribute('aria-pressed',String(open));el('captions').setAttribute('aria-pressed',String(!open));
    if(open)loadLog('');
    else {logVersion++;latest()}
  }
  function renderLog(reset=false){
    const top=log.scrollTop,follow=log.scrollHeight-log.clientHeight-top<50;
    const q=el('find').value.toLowerCase().trim(),who=el('who').value;
    const filtered=logRows.filter(r=>(logMode==='all'||spoken.has(r.kind))&&(!who||r.kind.startsWith(who))&&(!q||[r.source,r.answer].some(x=>x?.toLowerCase().includes(q))));
    el('talklog').setAttribute('aria-pressed',String(logMode==='talk'));
    el('alllog').setAttribute('aria-pressed',String(logMode==='all'));
    el('log-count').textContent=filtered.length+' 条';
    enabled('copylog',!!filtered.length);
    const roles={event:'通话事件',manual:'输入翻译',suggestion:'自动建议 · 未确认说出',import:'导入记录'};
    log.replaceChildren(...filtered.map(r=>{
      const me=r.kind.startsWith('mic'),isSpeech=spoken.has(r.kind);
      const entry=node('article',isSpeech?(me?'lv-me':'lv-other'):r.kind==='event'?'lv-event':'lv-assistance');
      entry.append(isSpeech?speakerLine(me,r.t,r.kind.endsWith('_partial')):node('strong','',clockAt(r.t)+'　'+roles[r.kind]));
      entry.append(node('div','lv-source',r.source));
      if(r.ipa&&r.kind==='suggestion')entry.append(node('div','lv-pron','/'+r.ipa+'/'));
      if(r.answer)entry.append(node('div','lv-zh',r.answer));
      if(r.ipa&&r.kind==='manual')entry.append(node('div','lv-pron','/'+r.ipa+'/'));
      return entry;
    }));
    if(!filtered.length)log.append(node('div','lv-empty',q||who?'没有匹配的发言':'这里还没有记录'));
    log.scrollTop=reset?0:follow?log.scrollHeight:top;
  }
  async function loadLog(selected,transcript){
    const version=++logVersion,revision=last.archive?.revision;
    const result=await send(transcript?'import':'history',{selected,transcript});
    if(version!==logVersion)return;
    seenRevision=revision;
    el('log-status').textContent=result?'':'暂时无法读写，请保留原文。';
    if(!result)return;
    if(transcript){el('old').value='';setPaste(false)}
    sessions.replaceChildren(...result.sessions.map(r=>new Option(localDate(r.created)+' · '+r.kind+' · '+r.count+' 条',r.id)));
    sessions.value=result.selected;
    enabled('sessions',!!result.sessions.length);
    logRows=result.items;
    const changed=openedSession!==result.selected;
    if(changed){
      openedSession=result.selected;el('find').value='';el('who').value='';
      logMode=logRows.some(r=>spoken.has(r.kind))?'talk':'all';
    }
    renderLog(changed);
  }
  function setPaste(on){
    el('paste').hidden=!on;
    el('import').textContent=on?'收起':'导入';
    if(on)el('old').focus();
  }
  el('find').oninput=el('who').onchange=()=>renderLog(true);
  for(const type of ['all','talk'])el(type+'log').onclick=()=>{logMode=type;el('who').value='';renderLog(true)};
  el('import').onclick=()=>setPaste(el('paste').hidden);
  el('store').onclick=async()=>{
    const value=el('old').value.trim();
    if(!value){el('old').focus();return}
    enabled('store',false);
    try{await loadLog('',value)}finally{enabled('store',true)}
  };
  el('copylog').onclick=()=>copyText(sessions.selectedOptions[0].textContent+'\n'+log.innerText,'已复制当前显示的记录');
  el('records').onclick=()=>{if(archive.hidden)showArchive(true)};
  el('captions').onclick=()=>showArchive(false);
  sessions.onchange=()=>loadLog(sessions.value);
