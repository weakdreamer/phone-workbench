"""Single-session loopback bridge for the private telephone workbench."""
from pathlib import Path
from collections import deque
import os, time, signal, secrets, threading, subprocess as sp, json, re, queue, itertools
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
ROOT=Path(__file__).resolve().parent
os.chdir(ROOT)
os.umask(0o077)
from records import History
from speech import SpeechTrack
from dial import TEST,destination
from cloud import CloudError, TemporaryError, stream_text, expire_connection, NAMES
from prompts import TRANSLATE, MANUAL, AUTO
history=History(ROOT.parents[2]/'private/records/电话工作台')
now=time.monotonic
def spawn(fn,*args):
    t=threading.Thread(target=fn,args=args,daemon=True)
    t.start()
    return t
def text(s,n=400):
    return str(s or '').strip()[:n]
def blank():
    return dict(headset='',headsetDetail='',headsetUntil=0,quiet=False,linkStatus="",linkDetail="",linkUntil=0,repairAfter=0,rtp={},uplink="",traceUntil=0,traceNext=0,manual=False,mine=[],micPartial="",micLines=0,micRecording=False,recordWarning='',toneStatus='',toneSeq=0,toneReceipts={},toneTotal=0,toneSent=0,audioReady=False,endReason='',callTime=0,rows=[],partial='',reply='',meaning='',ipa='',intent='',busy=False,error='')
state=dict(**blank(),dialer=2,recovery=True,mode='talk',number='',testLine=False,model='就绪',engine='deepseek' if os.getenv('PHONE_DESK_ENGINE')=='deepseek' else 'openai',status='待机',active=False,connected=False,mic=False,muted=False,paused=False,echo=False)
lock=threading.RLock()
cloud_jobs=queue.PriorityQueue()
manual_jobs=queue.PriorityQueue()
cloud_captions=queue.PriorityQueue()
backfill=queue.PriorityQueue()
route_version=0
route_since=0
dialogue=[]
serial=itertools.count()
epoch=0
turn=0
version=0
reply_id=0
last_seen=now()
phone=None
tracks={}
retiring=[]
relay_thread=None
pending_keys=deque()
connected_at=None

def event(label,detail=''):
    history.add('event',label,detail)

def key_event(msg,press=None,result=None):
    # The UI can miss intermediate polls. Retain the result by press, never the digits.
    if result:
        state['toneTotal']+=1
        if result=='sent':state['toneSent']+=1
    if press is not None and result:
        receipts=state['toneReceipts']
        receipts[press]=result
        if len(receipts)>128:del receipts[next(iter(receipts))]
    state.update(toneStatus=msg,toneSeq=state['toneSeq']+1)
    event(msg)

def enqueue(kind,value,rank):
    jobs=cloud_captions if kind=='zh' else manual_jobs if rank==0 else cloud_jobs
    jobs.put((rank,next(serial),epoch,route_version,state["engine"],kind,value,0))
def ask(intent):
    global reply_id
    reply_id+=1
    state.update(manual=bool(intent),intent=intent,reply='',meaning='',ipa='',busy=True,error='')
    if intent:
        info={'what_I_want_to_say':intent}
    elif dialogue:
        info={'conversation':[dict(speaker=side,text=words) for _,side,words in dialogue[-20:]]}
    else:
        state.update(busy=False)
        return
    enqueue('reply',(reply_id,info),0 if intent else 2)
def after_silence(e,t,r):
    time.sleep(1.1)
    with lock:
        if (e==epoch and turn==t and reply_id==r and not state['paused'] and not state['partial']
            and not state['manual'] and not state['micPartial'] and state['connected'] and dialogue and dialogue[-1][1]=='other'):
            ask('')

# Display incoming text before the full JSON object is available.
_FIELD=re.compile(r'"(english|ipa|chinese)"\s*:\s*"((?:[^"\\]|\\.)*)')
def reply_fields(raw,manual,final=False):
    if final:
        try:fields=json.loads(raw)
        except ValueError:raise CloudError('拟答格式不完整，请重新提交。') from None
        if not isinstance(fields,dict):raise CloudError('拟答格式有误，请重新提交。')
    else:
        fields={}
        for key,value in _FIELD.findall(raw):
            try:fields[key]=json.loads('"'+value+'"')
            except ValueError:continue
    def part(key):
        value=fields.get(key)
        return value.strip() if isinstance(value,str) else ''
    return dict(reply=part('english'),ipa=part('ipa').strip('/[] '),meaning='' if manual else part('chinese'))

def retry_text(job,delay):
    rank,_,e,route,engine,kind,data,attempt=job
    time.sleep(delay)
    with lock:
        if e!=epoch or route!=route_version:
            if kind=='zh':data[0].update(zh='保留原文，已停止补译。',pending=False,untranslated=True)
            return
        if kind=='reply' and data[0]!=reply_id:return
        if kind=='zh' and state['paused']:
            data[0].update(zh='转写已暂停，保留原文。',pending=False,untranslated=True)
            return
        dest=backfill if kind=='zh' else manual_jobs
        dest.put((rank,next(serial),e,route,engine,kind,data,attempt+1))


def worker(jobs):
    while True:
        try:
            job=jobs.get(timeout=1)
            _,_,e,route,engine,kind,data,attempt=job
        except queue.Empty:
            expire_connection()
            continue
        if attempt and (e!=epoch or route!=route_version or (kind=='zh' and state['paused'])):
            if kind=='zh':data[0].update(zh='保留原文，已停止补译。',pending=False,untranslated=True)
            continue
        if kind=='reply' and (e!=epoch or data[0]!=reply_id):continue
        if route!=route_version:
            if kind=='zh':data[0]['zh']='已切换模式，保留原文。'
            continue
        tokens=None
        try:
            if kind=='zh':
                row,ref=data
                tokens=stream_text(engine,TRANSLATE,row['en'],min(900,len(row['en'])+60))
            else:
                n,info=data
                if n!=reply_id:continue
                manual=bool(info.get('what_I_want_to_say'))
                rule=MANUAL if manual else AUTO
                tokens=stream_text(engine,rule,json.dumps(info,ensure_ascii=False),
                                   max(512,len(info['what_I_want_to_say'])*7) if manual else 320,structured=True)
            result=''
            for item in tokens:
                with lock:
                    if kind=='reply' and (e!=epoch or n!=reply_id):break
                    if route!=route_version:break
                    result+=item
                    if kind=='zh':
                        row['zh']=result.strip()
                    else:
                        state.update(reply_fields(result,manual))
            with lock:
                if route!=route_version:
                    if kind=='zh':row.update(zh='已切换模式，保留原文。',pending=False,untranslated=True)
                    continue
                if kind=='zh':
                    row['pending']=False
                    history.finish(ref,row['zh'])
                    if attempt and e==epoch:event('字幕补译完成')
                elif e==epoch and n==reply_id:
                    state.update(reply_fields(result,manual,final=True),busy=False,error='')
                    if not state['reply']:state['error']='没有生成译文，请点「帮我说英文」重试。'
                    elif manual:history.add('manual',state['intent'],state['reply'],ipa=state['ipa'])
                    else:history.add('suggestion',state['reply'],state['meaning'],ipa=state['ipa'])
        except Exception as ex:
            print('Model generation:',type(ex).__name__,flush=True)
            with lock:
                eligible=(kind=='zh' or (kind=='reply' and n==reply_id and manual))
                delays=(2,8,25) if kind=='zh' else (1,4)
                if (isinstance(ex,TemporaryError) and eligible and attempt<len(delays)
                    and e==epoch and route==route_version and not (kind=='zh' and state['paused'])):
                    if kind=='zh':
                        row.update(zh='连接中断，等待补译…',pending=True)
                        if not attempt:event('字幕等待补译','保留英文，稍后自动重试')
                    else:
                        state.update(error='正在重新连接翻译服务…',reply='',ipa='',meaning='')
                    spawn(retry_text,job,delays[attempt])
                    continue
                if kind=='zh':
                    row.update(zh='翻译未完成，已保留原文。',pending=False,untranslated=True)
                    if attempt and e==epoch:event('字幕补译未完成','已保留英文原文')
                    if e==epoch and route==route_version and isinstance(ex,CloudError):state['error']=str(ex)
                elif e==epoch and n==reply_id and route==route_version:
                    state.update(busy=False,reply='',meaning='',ipa='',error=str(ex) if isinstance(ex,CloudError) else '本次生成失败，请重试。')
        finally:
            if tokens is not None:tokens.close()

def capture_issue(side,detail='转写中断，可暂停再恢复'):
    with lock:
        name='我的麦克风' if side=='mic' else '对方音轨'
        if side=='mic':state['micRecording']=False
        state['recordWarning']=name+' · '+detail
        event('记录提醒',state['recordWarning'])

def transcript(track,final,words,stamp,e,v):
    global turn,reply_id
    with lock:
        if e!=epoch:return
        side=track.side
        current=v==version and not state['paused']
        if track.failed or (not final and (not current or track.ending)):return
        words=words.strip()
        if not words:return
        # Persist each side before any cloud work. Upgrade a provisional item in place.
        ref=history.add(side if final else side+'_partial',words,spoken_at=stamp,draft=track.draft)
        if ref:track.draft=None if final else ref
        if side=='mic':
            if current and tracks.get('mic') is track:state['micPartial']='' if final else words
            if final:
                state['micLines']+=1
                state['mine']=(state['mine']+[dict(en=words,t=stamp,me=True)])[-60:]
        if not current:return
        if stamp<route_since:
            if side=='caption' and final:state['rows']=(state['rows']+[dict(en=words,t=stamp,zh='切换前原文',id=turn)])[-60:]
            return
        if side=='caption':turn+=1
        if final:
            dialogue.append((stamp,'me' if side=='mic' else 'other',words))
            dialogue.sort(key=lambda x:x[0])
            del dialogue[:-20]
        if side=='mic':
            # Don't continue proposing an answer once the caller has started speaking.
            if not state['manual'] and state['busy'] and (not final or dialogue[-1][1]=='me'):
                reply_id+=1
                state.update(busy=False,reply='',ipa='',meaning='')
            return
        state['partial']='' if final else words
        if final:
            row=dict(en=words,zh='',id=turn,t=stamp)
            state['rows']=(state['rows']+[row])[-60:]
            enqueue('zh',(row,ref),1)
            if not state['manual'] and not re.search(r'(?i)\b(?:press|dial|menu options|enter as many)\b',words):
                spawn(after_silence,e,turn,reply_id)

def speech_on(*sides):
    e,v=epoch,version
    def issue(side):
        with lock:
            if e==epoch and v==version and not state['paused']:capture_issue(side,'识别中断，恢复音频输入后尝试重启')
    for side in sides:
        try:
            tracks[side]=SpeechTrack(side,lambda *args:transcript(*args,e,v),issue)
        except OSError:
            issue(side)

def end_tracks(*sides):
    for side in sides or tuple(tracks):
        t=tracks.pop(side,None)
        if not t:continue
        t.finish()
        retiring.append(spawn(t.join))
    retiring[:]=[t for t in retiring if t.is_alive()]

def start_phone(mode):
    args=['./phone','--'+mode]
    rx=None
    fds=()
    if mode=='talk':
        read,write=os.pipe()
        rx=os.fdopen(read,'rb',buffering=0)
        fds=(write,)
        args.append(str(write))
    try:
        proc=sp.Popen(args,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.PIPE,bufsize=0,pass_fds=fds)
        return proc,rx
    except Exception:
        if rx:rx.close()
        raise
    finally:
        for fd in fds:os.close(fd)

def forward(source,side):
    nextRestart=0
    with source:
        while True:
            chunk=source.read(640)
            if not chunk:return
            with lock:
                dest=tracks.get(side) if not state['paused'] else None
                if side=='mic' and state['muted']:dest=None
                if (dest and dest.failed and not dest.ending and phone and phone.poll() is None
                    and not state['endReason'] and now()>=nextRestart):
                    nextRestart=now()+8
                    end_tracks(side)
                    state['micPartial' if side=='mic' else 'partial']=''
                    speech_on(side)
                    dest=tracks.get(side)
                    if dest and not dest.failed:
                        if side=='mic':state['micRecording']=True
                        name='麦克风' if side=='mic' else '对方'
                        state['recordWarning']=name+'转写已重启，期间可能缺字。'
                        event('转写已重启',name+'音轨，期间可能缺字')
            if dest:dest.push(chunk)

def relay(proc,events,rx):
    global phone,connected_at
    outgoing=spawn(forward,rx,'mic') if rx else None
    forward(proc.stdout,'caption')
    code=proc.wait()
    if outgoing:outgoing.join(timeout=2)
    events.join(timeout=2)
    if proc.stdin:proc.stdin.close()
    with lock:
        end_tracks()
        finishing=retiring[:]
    for thread in finishing:thread.join(timeout=7)
    with lock:
        phone=None
        while pending_keys:
            desc,press=pending_keys.popleft()
            key_event(desc+' · 通话结束前未收到发送回执',press,'unknown')
        seconds=int(now()-connected_at) if connected_at else state['callTime']
        connected_at=None
        reason=state['endReason'] or ('连接失败' if code else '线路结束，原因未确认')
        state.update(endReason=reason,callTime=seconds,audioReady=False,quiet=False,linkStatus='',linkDetail='',headset='',headsetDetail='',headsetUntil=0)
        if state['rtp']:
            event('通话收发统计',transport_summary())
        state.update(active=False,connected=False,mic=False,micRecording=False,paused=False,muted=False,partial='',micPartial='',status='已挂断' if not code or state['status']=='挂断中' else '连接失败')
        if code in [14,15]:
            if reason=='耳机未就绪':state['status']='未拨出'
            else:state['error']='未能打开 YYK-Q16，请检查耳机连接与麦克风权限。'
        elif code==11:state['error']='分机未注册成功，请检查当前网络后重拨。'
        elif code and state['status']=='连接失败':state['error']='未能完成通话，请检查网络和分机。'
        event(state['status']+' · '+reason,('通话时长 '+str(seconds)+' 秒' if seconds else '未确认通话时长')+(' · '+state['error'] if code and state['error'] else ''))

def transport_summary():
    r=state['rtp']
    if not r:return '等待收发统计'
    return '当前音轨 · 收包 {rx} · 本机发包 {tx} · 下行丢包 {loss}'.format(**r)+(' · '+state['uplink'] if state['uplink'] else '')

LINK_MESSAGES={
    'gap':('未收到音频包','未收到对方音频包，正在等待恢复。这段可能缺字。'),
    'stalled':('仍未恢复','仍收不到对方音频，线路未挂断。可点「恢复线路」。'),
    'offline':('等待网络','暂时找不到音频路由，等待网络恢复。'),
    'changed':('网络切换','正在重新注册分机并恢复原通话。'),
    'manual':('重建音频','正在重新建立这通电话的收发音频。'),
    'refresh':('重建音频','正在重建当前通话的音频传输。'),
    'hold':('对方保持','对方暂时将通话置于等待，解除后自动接回。'),
    'resume':('','对方解除等待，正在接回音轨。'),
    'resumed':('检查上行','已重新收包，正在检查你的声音能否发出。'),
    'restored':('检查上行','恢复后已收到对方音频，正在检查上行。'),
    'tx_stall':('上行停发','本机发包已停，正在检查麦克风到通话的连接。'),
    'tx_resumed':('检查上行','本机重新开始发包，等待对端接收报告。'),
    'receive_only':('','已重新收包。当前未开麦。'),
    'feedback':('','本机正在发包，已收到新的对端接收报告。请向对方确认听感。'),
    'feedback_late':('上行待确认','对端接收报告尚未更新。如果麦克风有信号但对方听不到你，可点「恢复线路」。'),
    'unconfirmed':('','本机正在发包，未收到对端接收报告。若双方通话正常，无需操作。'),
    'no_send':('单向音频','当前音轨没有上行发送权限。若对方听不到你，可点「恢复线路」。'),
    'rebind':('','已重新接通音轨。'),
    'wiring':('音轨异常','正在重试连接通话音轨。'),
    'failed':('恢复未完成','音频协商未成功，请检查通话状态。'),
    'ip_error':('网络恢复中','重新连接遇到错误，等待音频恢复。'),
    'busy':('','线路正在协商，稍后可重试。'),
}
def headset_event(tag,nums):
    if state['endReason']:return
    t=now()
    if tag=='device_prepare':
        state.update(status='正在连接耳机')
        event('正在打开 YYK-Q16')
        return
    if tag in ('device_gone','device_open_failed'):
        msg=('未拨出。请先确认 YYK-Q16 已连接，且输入和输出可用。' if tag=='device_gone' else
             '未拨出。无法打开 YYK-Q16 音频设备。')
        state.update(error=msg,status='未拨出',endReason='耳机未就绪')
        event('未拨出',msg)
        return
    if tag in ('device_missing','device_opening','device_retry','device_failed'):
        label,msg={
            'device_missing':('耳机已断开','保留当前线路，YYK-Q16 连回后会尝试重开。'),
            'device_opening':('正在重连耳机','正在重新打开 YYK-Q16，通话未挂断。'),
            'device_retry':('等待耳机就绪','耳机暂时无法打开，稍后再试一次。'),
            'device_failed':('耳机未就绪','自动重试已停止。耳机重新连好后可点「恢复音频」。')
        }[tag]
        state.update(headset=label,headsetDetail=msg,headsetUntil=0,mic=False,micRecording=False)
        event(label,msg+(f' 错误码 {nums[0]}' if nums else ''))
    elif tag in ('device_scan_error','device_release_error'):
        label,msg={
            'device_scan_error':('耳机状态未知','未能读取音频设备列表，请稍后重试。'),
            'device_release_error':('耳机重开失败','无法释放原音频设备，请检查耳机连接。')
        }[tag]
        state.update(headset=label,headsetDetail=msg,headsetUntil=0)
        event(label,msg)
    elif tag=='device_ready':
        msg='YYK-Q16 端口已打开，听感待确认。'
        if not state['echo']:msg+='仍为只收听模式。'
        elif state['muted']:msg+='麦克风仍静音。'
        state.update(headset='',headsetDetail=msg,headsetUntil=t+8)
        event('耳机设备已重开',msg)
    else:return
    state.update(traceUntil=t+90,traceNext=t+2)

def link_event(raw):
    parts=raw.decode('ascii','ignore').strip().split()
    if len(parts)<2:return
    tag=parts[1]
    if tag=='registering' and not state['endReason']:
        state.update(status='正在注册分机')
        return
    if tag=='dialing' and not state['endReason']:
        if not state['connected']:state['status']='正在接通'
        event('已发起呼叫')
        return
    nums=[int(p) for p in parts[2:] if p.isdigit()]
    if tag.startswith('device_'):
        headset_event(tag,nums)
        return
    if tag=='negotiated' and nums and state['traceUntil'] and not state['endReason']:
        code=nums[0]
        event('音频协商响应',f'SIP {code}')
        if code>=300:
            state.update(linkStatus='协商未通过',linkDetail=f'收到 SIP {code}，请检查双方声音。',linkUntil=now()+12)
        return
    if tag in ('quiet','clear'):
        state['quiet']=tag=='quiet'
        if not state['endReason']:event('收到音频包，声音接近静音' if state['quiet'] else '结束近静音状态')
        return
    if tag=='stats' and len(nums)==3:
        state['rtp']=dict(rx=nums[0],tx=nums[1],loss=nums[2])
        return
    if tag=='uplink' and len(nums)==6:
        gen,enabled,peak,reports,loss,age=nums
        feedback=f'接收报告 {reports} 次，距今 {age} 秒，对端报告丢包 {loss}' if reports and age<9999 else '暂无对端接收报告'
        state['uplink']=f'音轨 {gen} · '+(f'送往编码器的电平 {peak}/255' if enabled else '上行未启用')+' · '+feedback
        t=now()
        if not state['endReason'] and state['traceNext']<=t<state['traceUntil']:
            event('切换后收发统计',transport_summary())
            state['traceNext']=t+10
        return
    if tag not in LINK_MESSAGES or state['endReason']:return
    label,msg=LINK_MESSAGES[tag]
    if tag in ('gap','changed','manual','refresh','tx_stall','restored','resumed','feedback_late','no_send'):
        state.update(traceUntil=now()+90,traceNext=now()+2)
        detail=transport_summary()
    if tag in ('changed','manual','refresh'):
        state.update(rtp={},uplink='')
    if tag in ('gap','stalled','restored','resumed','tx_stall') and len(nums)==3:
        msg+=f' 间隔 {nums[0]} 秒。'
        detail=f'收包 {nums[1]} · 本机发包 {nums[2]}'
    elif tag=='feedback' and len(nums)==3:
        detail=f'收包 {nums[0]} · 本机发包 {nums[1]} · 对端报告丢包 {nums[2]}'
    elif tag in ('failed','wiring','ip_error') and nums:
        detail='错误码 '+str(nums[0])
    else:detail=''
    if tag=='hold':state['audioReady']=False
    if tag in ('resume','rebind','restored','resumed') and not (tag=='rebind' and state['linkStatus']=='对方保持'):state['audioReady']=True
    if tag in ('refresh','manual','changed'):
        state['repairAfter']=now()+5
    if tag=='busy' or (tag=='rebind' and state['linkStatus'] not in ('','音轨异常')):
        event(msg,detail)
        return
    until=now()+18 if tag in ('feedback_late','unconfirmed','no_send') else (0 if label else now()+6)
    state.update(linkStatus=label,linkDetail=msg,linkUntil=until)
    event(label or msg,(' '.join([msg if label else '',detail])).strip())

def phone_events(proc):
    global connected_at
    for line in proc.stderr:
        with lock:
            if proc is not phone:continue
            if line.startswith(b'link '):
                link_event(line)
                continue
            if b' CONFIRMED SIP 200' in line and not connected_at:
                connected_at=now()
                if state['status']!='挂断中':state.update(connected=True,status='通话中')
                event('电话已接通','SIP 200')
            if b'remote audio -> PCM pipe' in line:
                state['audioReady']=True
                event('对方音轨已接入字幕')
            if b'playback connected' in line:event('已接入播放音轨','YYK-Q16，听感未确认')
            if line.startswith(b'key '):
                desc,press=pending_keys.popleft() if pending_keys else ('通话按键',None)
                if line.startswith(b'key sent'):key_event(desc+' · 本机已送出',press,'sent')
                else:key_event(desc+' · 未送出，请在接通后重试',press,'failed')
            if b'mic capture connected' in line:
                state['micRecording']=True
                event('麦克风音轨已接入记录')
            if b'mic capture unavailable' in line:capture_issue('mic','无法接入')
            if b'capture loss ' in line:
                state['recordWarning']='部分声音未进入转写，记录可能缺句。'
                event('记录提醒',state['recordWarning'])
            if b'mic live' in line:
                state['mic']=True
                event('麦克风已接入通话')
            if b'mic muted' in line:
                state.update(mic=False,micRecording=False)
                event('麦克风已静音')
            if b'DISCONNECTED' in line:
                code=re.search(rb'SIP (\d{3})',line)
                if connected_at:state['callTime']=int(now()-connected_at);connected_at=None
                state.update(mic=False,connected=False,audioReady=False,linkStatus='',linkDetail='')
                if not state['endReason']:state['endReason']='线路断开，未收到本机挂断操作'
                event('线路已断开','SIP '+code[1].decode() if code else '')
            if b'control closed' in line and not state['endReason']:state['endReason']='本机控制连接关闭'

def hangup(reason='本机服务结束'):
    if phone and phone.poll() is None and not state['endReason']:
        state.update(status='挂断中',mic=False,endReason=reason)
        event(reason)
        phone.terminate()
def action(op,d):
    global epoch,phone,version,reply_id,route_version,route_since,relay_thread
    if op=='poll':return
    if op=='manual':
        if not state['manual']:
            reply_id+=1
            state.update(manual=True,busy=False,reply='',ipa='',meaning='',intent='')
        return
    if op=='engine':
        new=d.get('engine')
        if new not in NAMES:raise ValueError('请选择可用的翻译方式。')
        if new==state['engine']:return
        route_version+=1
        reply_id+=1
        route_since=time.time()
        dialogue.clear()
        if state['active']:event('切换翻译方式',NAMES[new])
        state.update(engine=new,busy=False,error='',reply='',intent='',meaning='',ipa='',partial='',micPartial='')
        return
    if op=='ask' and d.get('engine')!=state['engine']:
        raise ValueError('翻译方式已改变，请核对后重试。')
    if op=='stop':hangup('页面关闭或刷新' if d.get('pagehide') else '手动挂断');return
    if op=='recover':
        if (not phone or phone.poll() is not None or not state['connected'] or state['endReason']
            or d.get('line')!=state.get('line')):raise ValueError('本通电话已结束或未接通。')
        network=d.get('network') is True or state['mode']=='captions'
        if state['linkStatus']=='对方保持' and network:raise ValueError('对方正在保持通话，请等待接回。')
        if now()<state['repairAfter']:return
        if os.write(phone.stdin.fileno(),b'N' if network else b'R')!=1:raise ValueError('无法发送恢复请求。')
        state['repairAfter']=now()+5
        event('手动请求重建网络音轨' if network else '手动请求重开本机耳机')
        return
    if op=='digit':
        key=d.get('digit')
        if not isinstance(key,str) or not re.fullmatch(r'[0-9*#]',key):raise ValueError('按键无效。')
        if not phone or not state['active'] or d.get('line')!=state.get('line'):
            raise ValueError('当前线路不可用。')
        source={'keyboard':'实体键盘','pad':'屏幕键盘'}.get(d.get('source'),'通话按键')
        label=source+(' '+key if state['testLine'] else '')
        press=d.get('press')
        if type(press) is not int or not 0<press<2**53:press=None
        if not state['connected'] or state['status']!='通话中' or not state['audioReady']:
            key_event(label+' · 未送出，线路尚未就绪',press,'failed')
            return
        key_event(label+' · 已按下')
        try:
            if os.write(phone.stdin.fileno(),key.encode('ascii'))!=1:raise OSError
            pending_keys.append((label,press))
        except (OSError,ValueError):key_event(label+' · 未送出，线路已关闭',press,'failed')
        return
    if op=='start':
        number,mode=destination(d)
    if op in ('clear','start'):
        if state['active']:raise ValueError('先结束当前通话。')
        prior={k:state[k] for k in ('reply','ipa','intent')} if state['manual'] and state['reply'] and not state['busy'] else None
        epoch+=1
        dialogue.clear()
        history.reset()
        state.update(**blank(),status='待机')
        if op=='clear':
            state.update(number='',line='',testLine=False)
            return
    if op=='start':
        state['manual']=bool(d.get('manual'))
        if state['manual'] and prior:
            state.update(prior)
        pending_keys.clear()
        event('准备拨号 · '+number,{'talk':'耳机通话','speaker':'只听不开麦','captions':'仅字幕'}[mode]+' · '+NAMES[state['engine']])
        rx=None
        try:
            speech_on('caption')
            if mode=='talk':speech_on('mic')
            phone,rx=start_phone(mode)
            phone.stdin.write((number+'\n').encode('ascii'))
        except Exception:
            if phone:phone.terminate();phone.wait();phone=None
            if rx:rx.close()
            end_tracks()
            event('拨出失败','本机服务无法启动');raise
        state.update(active=True,echo=mode=='talk',mode=mode,number=number,
                     line=secrets.token_hex(8),testLine=number==TEST,status='正在接通',mic=False,muted=False,paused=False)
        events=spawn(phone_events,phone);relay_thread=spawn(relay,phone,events,rx)
    elif op=='ask':
        if state['paused'] and not text(d.get('intent')):
            state.update(manual=False,intent='',reply='',ipa='',meaning='',busy=False)
            reply_id+=1
            return
        if state['model']!='就绪':raise ValueError('请先恢复字幕或等待模型就绪。')
        intent=text(d.get('intent'),480)
        # Enter may follow an automatic translation of the same text.
        if intent and intent==state['intent'] and state['busy']:return
        ask(intent)
    elif op=='mute' and phone and state['echo']:
        m=not state['muted']
        phone.send_signal(signal.SIGUSR1 if m else signal.SIGUSR2)
        state['muted']=m
        if m:
            state.update(mic=False,micRecording=False,micPartial='')
            end_tracks('mic')
        elif not state['paused']:
            speech_on('mic')
    elif op=='pause' and phone and phone.poll() is None:
        version+=1
        event('恢复转写' if state['paused'] else '暂停转写')
        if not state['paused']:
            state.update(paused=True,partial='',micPartial='')
            if not state['manual']:
                state['busy']=False
                reply_id+=1
            end_tracks()
        else:
            state['recordWarning']=''
            speech_on('caption')
            if state['echo'] and not state['muted']:speech_on('mic')
            state['paused']=False

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def allowed(self):
        return (self.headers.get('Host')==host and self.headers.get('Origin')=='null' and self.path=='/live')
    def respond(self,code,body=b''):
        self.send_response(code)
        self.send_header('Access-Control-Allow-Origin','null')
        self.send_header('Access-Control-Allow-Methods','POST')
        self.send_header('Access-Control-Allow-Headers','authorization,content-type')
        self.send_header('Access-Control-Allow-Private-Network','true')
        self.send_header('Access-Control-Max-Age','300')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Type','application/json; charset=utf-8')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        if body:
            try:self.wfile.write(body)
            except OSError:pass
    def do_OPTIONS(self):
        if self.allowed():self.respond(204)
        else:self.send_error(403)
    def do_POST(self):
        global last_seen
        if not self.allowed() or not secrets.compare_digest(self.headers.get('Authorization','').encode(),('Bearer '+token).encode()):
            self.send_error(403);return
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<=500000:raise ValueError()
            d=json.loads(self.rfile.read(size))
            if size>16000 and d['op']!='import':raise ValueError('内容过长。')
            with lock:
                if not getattr(self.server,'seen',False):
                    self.server.seen=True;print('工作台已连接',flush=True)
                last_seen=now()
                if d['op'] in ('history','import'):
                    selected=text(d.get('selected'))
                    if d['op']=='import':
                        pasted=str(d.get('transcript') or '').strip()
                        if not pasted or len(pasted)>100000:raise ValueError('请粘贴 1 到 10 万字。')
                        saved=history.add('import',pasted,standalone=True)
                        if not saved:raise ValueError('存入失败，请先保留原文。')
                        selected=saved[1]
                    sessions=history.list()
                    if not selected and sessions:selected=sessions[0]['id']
                    payload=dict(sessions=sessions,selected=selected,items=history.read(selected))
                else:
                    action(d['op'],d)
                    if state['linkUntil'] and now()>state['linkUntil']:state.update(linkUntil=0,linkStatus='',linkDetail='')
                    if state['headsetUntil'] and now()>state['headsetUntil']:state.update(headsetUntil=0,headsetDetail='')
                    payload=dict(state,archive=history.meta(),separateRepair=True,canSuggest=bool(dialogue),canRepair=now()>=state['repairAfter'])
                    # Device loss persists across unrelated SIP and packet events.
                    if state['connected'] and state['headset']:
                        payload.update(linkStatus=state['headset'],linkDetail=state['headsetDetail'])
                    elif state['headsetDetail'] and not state['linkStatus']:
                        payload['linkDetail']=state['headsetDetail']
                result=json.dumps(payload,ensure_ascii=False).encode()
            self.respond(200,result)
        except Exception as exc:
            self.respond(400,json.dumps({'message':str(exc) if type(exc)==ValueError else '操作未完成，请重试。'}).encode())
def serve():
    global host,token
    token=secrets.token_urlsafe(32)
    with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
        server.timeout=.5
        host='127.0.0.1:'+str(server.server_port)
        desk=ROOT.parents[2]/'outputs/电话工作台/电话工作台.html'
        url=desk.as_uri()+'#live-'+str(server.server_port)+'-'+token
        print('打开电话工作台 · 关掉标签后自动退出 · Ctrl+C 结束',flush=True)
        opener=sp.Popen(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',url],stdin=sp.DEVNULL,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
        spawn(opener.wait)
        for jobs in (manual_jobs,cloud_jobs,cloud_captions,backfill):spawn(worker,jobs)
        print('文字服务就绪 · '+state['engine'],flush=True)
        try:
            while now()-last_seen<120:
                server.handle_request()
                with lock:
                    if phone and now()-last_seen>90:hangup('与工作台失联 90 秒')
        except KeyboardInterrupt:pass
        finally:
            with lock:
                p=phone
                hangup()
            if p:
                try:p.wait(timeout=6)
                except sp.TimeoutExpired:p.kill()
                if relay_thread:relay_thread.join(timeout=8)
if __name__=='__main__':serve()
