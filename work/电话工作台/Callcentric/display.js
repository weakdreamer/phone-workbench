  const grid=el('grid'), grip=el('split'),box=el('feed');
  const key='phone.live.display.v1',defaults={wide:52,tall:43,write:47,shift:0,compact:false};
  let pref={...defaults};
  try{
    const saved=JSON.parse(localStorage.getItem(key)||'{}');
    for(const k of ['wide','tall','write','shift'])if(Number.isFinite(saved[k]))pref[k]=saved[k];
    pref.compact=saved.compact===true;
  }catch{}
  const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
  const remember=()=>{try{localStorage.setItem(key,JSON.stringify(pref))}catch{}};
  const bottom=()=>box.scrollHeight-box.scrollTop-box.clientHeight<42;
  const latest=()=>{box.scrollTop=box.scrollHeight;el('latest').hidden=true};
  el('latest').onclick=latest;
  box.onscroll=()=>{el('latest').hidden=bottom()};
  let vertical=true,slideMin=0,slideMax=100,unit=1;
  function resize(){
    if(!grid.clientWidth)return;
    const follow=bottom()||el('latest').hidden;
    const w=grid.clientWidth, ht=window.innerHeight;
    vertical=w>=790;
    grid.classList.toggle('stack',!vertical);
    const offset=grid.getBoundingClientRect().top+(document.fullscreenElement?panel.scrollTop:window.scrollY);
    grid.style.setProperty('--lv-height',Math.round(ht-offset-18)+'px');
    unit=(vertical?w-28:Math.max(640,ht-80))/100;
    slideMin=Math.ceil((vertical?315:245)/unit);
    slideMax=vertical?Math.floor(100-345/unit):Math.floor(100-255/unit);
    const pct=clamp(Math.round(vertical?pref.wide:pref.tall),slideMin,slideMax);
    grip.setAttribute('aria-orientation',vertical?'vertical':'horizontal');
    for(const [k,v] of [['min',slideMin],['max',slideMax],['now',pct],['text','字幕区 '+pct+'%']])grip.setAttribute('aria-value'+k,v);
    grid.style.setProperty('--split',pct+'fr');grid.style.setProperty('--rest',(100-pct)+'fr');
    grid.style.setProperty('--above',Math.round(pct*unit)+'px');
    pref.shift=clamp(pref.shift,-4,16);
    panel.style.setProperty('--shift',pref.shift+'px');
    panel.classList.toggle('compact',pref.compact);
    el('only').setAttribute('aria-pressed',String(pref.compact));
    el('size').textContent=Math.round(parseFloat(getComputedStyle(el('size'),'::before').fontSize))+' px';
    enabled('smaller',pref.shift>-4);enabled('larger',pref.shift<16);
    composerSize();
    if(follow)latest();
  }
  const hsplit=el('hsplit'),right=el('right');
  function composerSize(){
    const size=right.clientHeight-18;
    if(size<=0)return;
    const lo=Math.max(28,Math.ceil(24500/size)),hi=Math.max(lo,Math.min(75,100-Math.ceil(19000/size)));
    const pct=clamp(Math.round(pref.write),lo,hi);
    right.style.setProperty('--write-height',Math.round(size*pct/100)+'px');
    for(const [k,v] of [['min',lo],['max',hi],['now',pct],['text','翻译区 '+pct+'%']])hsplit.setAttribute('aria-value'+k,v);
  }
  function setTop(x){
    pref.write=clamp(x,Number(hsplit.ariaValueMin),Number(hsplit.ariaValueMax));composerSize();
  }
  hsplit.onpointerdown=e=>{
    if(e.button!==0)return;
    hsplit.setPointerCapture(e.pointerId);hsplit.classList.add('moving');e.preventDefault()
  };
  hsplit.onpointermove=e=>{
    if(hsplit.hasPointerCapture(e.pointerId))setTop((e.clientY-right.getBoundingClientRect().top-9)*100/(right.clientHeight-18));
  };
  hsplit.onlostpointercapture=()=>{hsplit.classList.remove('moving');remember()};
  hsplit.ondblclick=()=>{pref.write=defaults.write;composerSize();remember()};
  hsplit.onkeydown=e=>{
    const n=Number(hsplit.ariaValueNow),a={ArrowUp:n-3,ArrowDown:n+3,Home:0,End:100,Enter:defaults.write};
    if(e.key in a){e.preventDefault();setTop(a[e.key]);remember()}
  };
  const adjust=x=>{pref[vertical?'wide':'tall']=clamp(Math.round(x),slideMin,slideMax);resize()};
  grip.onpointerdown=e=>{
    if(e.button!==0)return;
    grip.setPointerCapture(e.pointerId);grip.classList.add('moving');e.preventDefault()
  };
  grip.onpointermove=e=>{
    if(!grip.hasPointerCapture(e.pointerId))return;
    const rect=grid.getBoundingClientRect();
    adjust((vertical?e.clientX-rect.left-14:e.clientY-rect.top-13)/unit);
  };
  grip.onlostpointercapture=()=>{grip.classList.remove('moving');remember()};
  grip.ondblclick=()=>{adjust(vertical?defaults.wide:defaults.tall);remember()};
  grip.onkeydown=e=>{
    const val=Number(grip.getAttribute('aria-valuenow'));
    const keys={Home:slideMin,End:slideMax,Enter:vertical?defaults.wide:defaults.tall,
      [vertical?'ArrowLeft':'ArrowUp']:val-2,[vertical?'ArrowRight':'ArrowDown']:val+2};
    if(!(e.key in keys))return;
    e.preventDefault();adjust(keys[e.key]);remember();
  };
  for(const [id,change] of [['larger',2],['smaller',-2]])el(id).onclick=()=>{pref.shift+=change;resize();remember()};
  el('reset').onclick=()=>{pref={...defaults};resize();feed(last);remember()};
  el('only').onclick=()=>{pref.compact=!pref.compact;resize();feed(last);remember()};
  el('full').onclick=async()=>{
    try{if(document.fullscreenElement)await document.exitFullscreen();else await panel.requestFullscreen()}
    catch{el('error').textContent='当前窗口无法全屏，请用浏览器全屏。'}
  };
  document.addEventListener('fullscreenchange',()=>{
    button('full',document.fullscreenElement?'small':'full',document.fullscreenElement?'退出全屏':'全屏');requestAnimationFrame(resize)
  });
  window.addEventListener('resize',resize);
  const observer=new ResizeObserver(()=>requestAnimationFrame(resize));
  for(const child of [right,grid,panel.querySelector('.lv-head'),el('info'),el('cloud'),el('error'),el('flag')])observer.observe(child);
  requestAnimationFrame(resize);
