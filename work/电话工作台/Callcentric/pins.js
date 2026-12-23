// Common rows store an optional pin order after [English, IPA, Chinese, category, card].
function prepareCommonPins(state){
  if(state.livePinsVersion)return;
  const preferred=['One second, please.','Can you say that again?','Can you speak a little slower?','Mandarin interpreter, please.',
    'I’m here.','I’m listening. Go ahead.','Got it.','I confirm.','Let me write that down.','Can you double-check?',
    'I can hear you loud and clear.','Can you read it one digit at a time?'];
  preferred.forEach((english,i)=>{
    const r=state.common.find(x=>x[0]===english);if(r)r[5]=i+1;
  });
  state.livePinsVersion=1;
}
function updateCommonPin(b,r){
  b.textContent=r[5]>0?'★ 常用':'☆ 常用';
  b.setAttribute('aria-pressed',String(r[5]>0));
  b.title=r[5]>0?'从实时通话的常用区移除':'加入实时通话的常用区';
  b.setAttribute('aria-label',b.title+' · '+r[0]);
}
function makeCommonPin(r,i){
  const b=node('button','mini lv-pin');
  b.type='button';b.dataset.pinIndex=i;updateCommonPin(b,r);
  b.onclick=()=>{
    r[5]=r[5]>0?0:1+Math.max(0,...workspace.common.map(x=>x[5]||0));
    updateCommonPin(b,r);
    persist();document.dispatchEvent(new Event('phone-shelf-change'));
  };
  return b;
}
