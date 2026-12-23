  // The live shelf only holds references into the editable common phrase library.
  let held=null,copyTimer,group='pinned',editing=false,tipTarget=null;
  const shelf=el('short'),tip=el('ipa'), picker=el('pick');
  const shortLabels={flow:'接话',interpret:'口译',transfer:'转接',check:'核对',delivery:'地址',difficulty:'说明困难'};
  const order=['wait','listen','flow','confirm','decline','interpret','agent','transfer','check','difficulty','next','delivery'];
  const allGroups=Object.keys(categories).sort((a,b)=>order.indexOf(a)-order.indexOf(b));
  const pinList=()=>workspace.common.filter(r=>r[5]>0).sort((a,b)=>a[5]-b[5]);
  const labelOf=r=>r[2]?.trim().split('。')[0]||categories[r[3]]||'';
  const ipaOf=r=>r[1]?'/'+r[1]+'/':'尚未填写音标';
  function hideTip(){tip.hidden=true;tipTarget=null}
  function placeTip(target,r){
    if(!target.isConnected||!target.offsetWidth)return;
    tipTarget=target;
    const cue=target.querySelector('.lv-tag');
    const omitted=cue&&(cue.scrollWidth>cue.clientWidth+1||r[2]?.replace(/。$/,'')!==cue.textContent);
    tip.replaceChildren(node('small','',omitted?r[2]:'美式音标'),node('span','',ipaOf(r)));
    tip.hidden=false;
    const rect=target.getBoundingClientRect(), w=tip.offsetWidth,h=tip.offsetHeight;
    const top=rect.top>h+10?rect.top-h-7:Math.min(innerHeight-h-7,rect.bottom+7);
    tip.style.top=Math.max(6,top)+'px';
    tip.style.left=Math.max(7,Math.min(innerWidth-w-8,rect.left+rect.width/2-w/2))+'px';
  }
  function attachIpa(b,r){
    b.setAttribute('aria-description',ipaOf(r));
    b.onpointerenter=e=>{if(e.pointerType!=='touch')placeTip(b,r)};
    b.onpointermove=e=>{if(e.pointerType!=='touch'&&tipTarget!==b)placeTip(b,r)};
    b.onfocus=()=>placeTip(b,r);
    b.onblur=b.onpointerleave=()=>{if(tipTarget===b)hideTip()};
  }
  window.addEventListener('resize',hideTip);
  document.addEventListener('scroll',()=>{
    const b=tipTarget;
    if(!b)return;
    const r=workspace.common[Number(b.dataset.index)];
    hideTip();
    if(r)requestAnimationFrame(()=>{if(!tipTarget&&b.matches(':hover'))placeTip(b,r)});
  },true);
  document.addEventListener('pointerdown',e=>{if(tipTarget&&!tipTarget.contains(e.target))hideTip()},true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!panel.hidden){
      if(tipTarget)hideTip();else if(editing)toggleEditor(false);else if(held)release()
    }
  });
  function showPronunciation(ipa){
    const p=el('pron'),raw=ipa?.trim().replace(/^[/\[]|[/\]]$/g,'');
    p.hidden=!raw;
    p.textContent=raw?'/'+raw+'/':'';
  }
  function quickPaint(){
    el('back').hidden=!held;
    el('back').textContent=last.manual?'返回译文':last.reply?'返回建议':'收起';
    el('copy').hidden=!held&&!last.reply;
    el('answer').hidden=false;
    el('answer').classList.toggle('picked',!!held);
    if(!held)return;
    el('label').textContent='选中的短句';el('answer').classList.remove('waiting');
    el('en').hidden=el('copy').hidden=false;
    el('zh').hidden=true;el('zh').textContent='';
    showPronunciation(held[1]);
    el('en').textContent=held[0];enabled('copy',true);
  }
  function activeRow(){
    for(const b of shelf.querySelectorAll('.lv-tile'))b.setAttribute('aria-pressed',String(workspace.common[Number(b.dataset.index)]===held));
  }
  function release(){held=null;hideTip();activeRow();paint(last)}
  el('back').onclick=release;
  function shelfButton(label,cls=''){
    const b=node('button',cls,label);b.type='button';return b;
  }
  function selectGroup(id){
    group=id;el('query').value='';hideTip();drawShelf();shelf.scrollTop=0;
  }
  function restack(list){
    workspace.common.forEach(r=>{if(r[5])r[5]=0});
    list.forEach((r,i)=>{r[5]=i+1});
    persist();
    document.dispatchEvent(new Event('phone-shelf-change'));
  }
  function toggleEditor(on){
    editing=on;
    el('pickbar').hidden=!on;el('pick').textContent=on?'完成':'选短句';
    el('pick').setAttribute('aria-expanded',String(on));
    el('phrases').classList.toggle('editing',on);
    selectGroup(on?'all':'pinned');
    if(on)el('query').focus({preventScroll:true});
  }
  picker.onclick=()=>toggleEditor(!editing);
  el('query').oninput=()=>{drawShelf();shelf.scrollTop=0};
  el('query').onkeydown=e=>{if(e.key==='Enter')e.preventDefault()};
  function drawShelf(){
    hideTip();
    const sc=shelf.scrollTop;
    const pinned=pinList();
    const filters=el('filters');
    const search=el('query').value.trim().toLowerCase();
    const groups=[['pinned','常用'],...(editing?[['all','全部']]:[]),...allGroups.map(k=>[k,shortLabels[k]||categories[k]])];
    filters.replaceChildren();
    for(const [id,name] of groups){
      const b=shelfButton(name);
      b.setAttribute('aria-pressed',String(group===id));
      b.onclick=()=>{selectGroup(id);el('filters').querySelector('[aria-pressed=true]')?.focus({preventScroll:true})};
      filters.append(b)
    }
    const pool=group==='pinned'?pinned:workspace.common.filter(r=>group==='all'||r[3]===group);
    const rows=pool.filter(r=>!search||[r[0],r[2],categories[r[3]],r[4]].join(' ').toLowerCase().includes(search));
    el('total').textContent=editing?'已选 '+pinned.length:rows.length+' 句';
    shelf.replaceChildren();
    for(const r of rows){
      const idx=workspace.common.indexOf(r);
      const tile=node('div','lv-tile-wrap');
      const text=shelfButton('','lv-tile');
      text.dataset.index=idx;
      const zh=node('span','lv-tag',labelOf(r));
      const en=node('span','lv-line',r[0]);en.lang='en-US';
      text.append(zh,en);attachIpa(text,r);
      if(editing){
        text.classList.toggle('checked',r[5]>0);
        text.setAttribute('aria-pressed',String(r[5]>0));
        text.prepend(node('span','lv-mark',r[5]>0?'✓':'+'));
        text.onclick=()=>{
          restack(r[5]>0?pinned.filter(x=>x!==r):[...pinned,r]);
          shelf.querySelector('[data-index="'+idx+'"]')?.focus({preventScroll:true});hideTip()
        };
      }else{
        text.setAttribute('aria-pressed',String(held===r));
        text.onclick=()=>{
          if(held===r){release();return}
          hideTip();cancelTranslation();held=r;activeRow();paint(last);
          requestAnimationFrame(()=>{
            if(held!==r||!text.isConnected)return;
            const a=text.getBoundingClientRect(), sz=shelf.getBoundingClientRect();
            if(a.bottom>sz.bottom)shelf.scrollTop+=a.bottom-sz.bottom+3;
            if(a.top<sz.top)shelf.scrollTop-=sz.top-a.top+3;
            if(grid.classList.contains('stack'))el('answer').scrollIntoView({block:'nearest'});
          })
        };
      }
      tile.append(text);
      if(editing&&group==='pinned'&&r[5]>1){
        const up=shelfButton('置顶','lv-up');
        up.setAttribute('aria-label','置顶 '+r[0]);
        up.onclick=()=>{restack([r,...pinned.filter(x=>x!==r)]);shelf.scrollTop=0};
        tile.append(up);
      }
      shelf.append(tile)
    }
    if(!rows.length){
      const empty=node('div','lv-none',search?'没找到，试试其他关键词或分类。':'这里还没有短句。');
      if(group==='pinned'){const add=shelfButton('从短句库添加');add.onclick=()=>toggleEditor(true);empty.append(add)}
      shelf.append(empty);
    }
    shelf.scrollTop=sc;
  }
  document.addEventListener('phone-shelf-change',()=>{
    if(held&&!workspace.common.includes(held))release();
    drawShelf();
    document.querySelectorAll('[data-pin-index]').forEach(b=>{
      const r=workspace.common[Number(b.dataset.pinIndex)];
      if(r)updateCommonPin(b,r)
    });
  });
  drawShelf();
