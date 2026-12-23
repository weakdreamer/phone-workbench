from pathlib import Path
import os,shutil
root=Path(__file__).resolve().parent
target=root.parents[2]/'outputs/电话工作台/电话工作台.html'
backup=target.parent/'历史/电话工作台-实时通话前-2026-12-19.html'
src=target.read_text()
if 'id="tab-live"' not in src:
    assert not backup.exists()
    shutil.copy2(target,backup)
    backup.chmod(0o600)
    def replace(a,b):
        global src
        assert src.count(a)==1,a
        src=src.replace(a,b)
    replace('按 1–3 键','按 1–4 键')
    replace('<button class="mini" type="button" id="save-html">','<button class="mini" type="button" id="live-stop" hidden>挂断通话</button>\n      <button class="mini" type="button" id="save-html">')
    replace('3</span>通话需求</button>','3</span>通话需求</button>\n      <button id="tab-live" class="tab" type="button" role="tab" aria-selected="false" aria-controls="view-live" data-view="live" tabindex="-1"><span class="key" aria-hidden="true">4</span>实时通话</button>')
    replace('  <noscript>', '  <!--live:panel--><!--live:endpanel-->\n  <noscript>')
    replace('["1", "2", "3"].includes(event.key)','["1", "2", "3", "4"].includes(event.key)')
    replace('  const copy = document.documentElement.cloneNode(true);','''  const copy = document.documentElement.cloneNode(true);
  copy.querySelector("#view-live").replaceChildren();
  copy.querySelector("#live-stop").hidden = true;''')
    replace('</body>', '<!--live:code--><!--live:endcode-->\n</body>')
# Keep all tabs on the same sticky header. Move the existing controls once,
# preserving the buttons, shortcut keys and tab selection from the standalone file.
frame='<style id="desk-frame-style">'
if frame not in src:
    start=src.index('    <div class="toolbar">')
    end=src.index('  <!--live:panel-->',start)
    toolbar,controls=src[start:end].split('  </header>')
    controls,check=controls.strip().rsplit('    <label class="check">',1)
    check='    <label class="check">'+check.split('</label>')[0]+'</label>'
    toolbar=toolbar.replace('    <div class="toolbar">','    <div class="toolbar">\n  '+check)
    src=src[:start]+'    '+controls.rstrip()+'\n    </div>\n'+toolbar+'  </header>\n\n'+src[end:]
    src=src.replace('</head>',frame+'</style>\n</head>',1)
    src=src.replace('if (title.getBoundingClientRect().top < 66)',
                    'if (title.getBoundingClientRect().top < desk.querySelector(".hero").getBoundingClientRect().bottom)')
assert src.count(frame)==1
before,after=src.split(frame)
src=before+frame+'\n'+(root/'frame.css').read_text()+'</style>'+after.split('</style>',1)[1]
if 'function workbenchFile()' not in src:
    src=src.replace('async function saveHtml() {','function workbenchFile() {',1)
    src=src.replace('  const name = "电话工作台.html";','  return file;\n}\nasync function saveHtml() {\n  const file = workbenchFile();\n  const name = "电话工作台.html";',1)
if '/* shelf:core */' not in src:
    def patch(a,b):
        global src
        assert src.count(a)==1,a
        src=src.replace(a,b)
    patch('  addChaseAcquisitionCall(state);','  addChaseAcquisitionCall(state);\n  prepareCommonPins(state);')
    patch('function makePhrase(phrase, group, index) {','/* shelf:core *//* shelf:end */\nfunction makePhrase(phrase, group, index) {')
    patch('\n  actions.append(hear, copy, edit);','\n  if(group==="common")actions.append(makeCommonPin(phrase,index));\n  actions.append(hear, copy, edit);')
    patch('    if (group === "followup" && entry[4]) phrase[4] = entry[4];','    if (group === "common" && entry[5]) phrase[5] = entry[5];\n    if (group === "followup" && entry[4]) phrase[4] = entry[4];')
    patch('const refresh = group === "common" ? renderCommon : () => renderCase(selectedStep);','const refresh = group === "common" ? () => {renderCommon();document.dispatchEvent(new Event("phone-shelf-change"));} : () => renderCase(selectedStep);')
src=src.split('/* shelf:core */')[0]+'/* shelf:core */\n'+(root/'pins.js').read_text()+'/* shelf:end */'+src.split('/* shelf:end */')[1]
for part,block in [('panel',(root/'panel.html').read_text().replace('</style>',(root/'display.css').read_text()+(root/'phrases.css').read_text()+(root/'layout.css').read_text()+'</style>')),('code','<script>\n'+(root/'panel.js').read_text().replace('/* call actions */',(root/'actions.js').read_text().replace('/* shelf */',(root/'phrases.js').read_text())).replace('/* dial controls */',(root/'dial.js').read_text()).replace('/* records */',(root/'archive.js').read_text()).replace('/* display controls */',(root/'display.js').read_text())+'</script>')]:
    left='<!--live:'+part+'-->'
    right='<!--live:end'+part+'-->'
    assert src.count(left)==src.count(right)==1
    src=src.split(left)[0]+left+'\n'+block+'\n'+right+src.split(right)[1]
src=src.replace('  copy.querySelector("#live-stop").hidden = true;', '  copy.querySelector("#live-stop").hidden = true;\n  copy.querySelector(".lv-dock")?.remove();') if 'copy.querySelector(".lv-dock")' not in src else src
tmp=target.with_suffix('.live-tmp')
with tmp.open('x') as f:f.write(src)
tmp.chmod(0o600)
os.replace(tmp,target)
