  const icons={
    keypad:'M5 4h.1M12 4h.1M19 4h.1M5 11h.1M12 11h.1M19 11h.1M5 18h.1M12 18h.1M19 18h.1',
    history:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l4 2',
    wave:'M3 10v4M7 6v12M12 3v18M17 8v8M21 10v4',
    plus:'M5 12h14M12 5v14',
    edit:'M5 6h14M5 12h14M5 18h14M9 4v4M16 10v4M10 16v4',
    phone:'M6 3h3l1.5 5L8 10a16 16 0 0 0 6 6l2-2.5L21 15v3a3 3 0 0 1-3 3C10 21 3 14 3 6a3 3 0 0 1 3-3Z',
    hang:'M2 15v-2c0-6 20-6 20 0v2l-5 1-1-4a16 16 0 0 0-8 0l-1 4Z',
    pause:'M8 5H6v14h2z M18 5h-2v14h2z',
    play:'M7 4v16l13-8Z',
    mic:'M9 6a3 3 0 1 1 6 0v6a3 3 0 1 1-6 0ZM5 11a7 7 0 1 0 14 0M12 18v3M9 21h6',
    muted:'M3 3l18 18M9 6a3 3 0 0 1 6 0v5M5 11a7 7 0 0 0 11 6M12 18v3M9 21h6',
    full:'M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5',
    small:'M4 9h5V4M15 4v5h5M4 15h5v5M15 20v-5h5',
    copy:'M9 9h11v12H9zM5 16H3V3h11v2',
    translate:'M3 6h12M9 3v3M5 9q2 5 7 7M13 6q-2 8-10 12M13 21l4-11 4 11M15 17h4',
    reset:'M3 10a9 9 0 1 1 2 7M3 4v6h6',
    clear:'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6m4-6v6'
  };
  function button(target,icon,label){
    const b=typeof target==='string'?el(target):target;
    if(b.dataset.icon===icon&&b.textContent===label)return;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    const path=document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',icons[icon]);
    for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:17,height:17,'aria-hidden':'true',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round'}))svg.setAttribute(k,v);
    svg.append(path);b.dataset.icon=icon;b.replaceChildren(svg,label);
  }
  for(const [id,icon,label] of [['start','phone','拨号'],['end','hang','挂断'],['send','translate','翻译成英文'],['records','history','历史记录'],['captions','wave','实时对话'],['clear','plus','新会话'],['full','full','全屏'],['reset','reset','重置'],['copy','copy','复制英文'],['clear','reset','新会话']])button(id,icon,label);
  // Keep the existing navigation usable without leaving the caller out of reach.
  const dock=node('div','lv-dock');dock.hidden=true;
  const back=node('button','','返回通话'),toggleMute=node('button'),togglePause=node('button'),drop=node('button','end');
  for(const b of [back,toggleMute,togglePause,drop])b.type='button';
  dock.append(back,toggleMute,togglePause,drop);
  document.querySelector('#desk .controls').append(dock);
  back.onclick=()=>{useTab('live',true);window.scrollTo(0,0)};
  toggleMute.onclick=()=>el('mute').click();
  togglePause.onclick=()=>el('pause').click();
  drop.onclick=()=>el('end').click();
  button(drop,'hang','挂断');
  /* shelf */
  function callActions(s){
    panel.classList.toggle('talking',!!s.active);
    panel.classList.toggle('paused',!!s.paused);
    panel.classList.toggle('is-muted',!!s.muted);
    const ending=s.status==='挂断中';
    emergency.hidden=true;
    dock.hidden=!s.active;toggleMute.hidden=!s.echo;
    back.textContent=(s.linkStatus?s.linkStatus+' · ':'')+'返回通话 '+el('clock').textContent+(s.paused?' · 转写已停':'');
    for(const b of [el('pause'),togglePause])button(b,s.paused?'play':'pause',s.paused?'恢复转写':'暂停转写');
    for(const b of [el('mute'),toggleMute])button(b,s.muted?'muted':'mic',s.muted?'取消静音':'静音麦克风');
    for(const b of [el('pause'),el('mute'),el('end'),drop,toggleMute,togglePause])b.disabled=ending;
    el('flag').hidden=!s.paused;
    el('flag').textContent=s.echo&&!s.muted?'双方转写已暂停，麦克风仍可向对方发送声音。':'双方转写已暂停，这段声音不会补录。';
    el('hint').textContent=s.intent?'这句英文会保留，点「根据对话建议」恢复自动更新。':'建议仅供照读，姓名和数字请核对原话。';
    quickPaint();
  }
