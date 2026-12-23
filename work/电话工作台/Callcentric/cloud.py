"""Streaming text translation. Connections and credentials stay provider-specific."""
import http.client, json, os, re, shlex, time, threading, select
from pathlib import Path
from urllib.request import getproxies, proxy_bypass
from urllib.parse import urlsplit

NAMES={'openai':'OpenAI','deepseek':'DeepSeek Flash'}
_pool=threading.local()

class CloudError(Exception):
    pass

class TemporaryError(CloudError):
    pass

def project_key(engine):
    name={'openai':'OPENAI_API_KEY','deepseek':'DEEPSEEK_API_KEY'}[engine]
    if os.environ.get(name):return os.environ[name]
    try:
        with (Path.home()/'.codex/secrets/ai-api.env').open() as f:
            for line in f:
                m=re.fullmatch(r'(?:export\s+)?'+name+r'\s*=\s*(.*)',line.strip())
                if m:
                    key=shlex.split(m.group(1),comments=True)
                    if len(key)==1 and key[0]:return key[0]
    except (OSError,ValueError):pass
    raise CloudError('未找到 '+NAMES[engine]+' 项目密钥。')

def expire_connection():
    if getattr(_pool,'conn',None) and time.monotonic()-_pool.last>20:
        _pool.conn.close()
        _pool.conn=None

def connection(engine):
    expire_connection()
    conn=getattr(_pool,'conn',None)
    if conn:
        _pool.conn=None
        if _pool.engine==engine and conn.sock and not select.select([conn.sock],[],[],0)[0]:
            return conn
        conn.close()
    if engine=='deepseek':
        return http.client.HTTPSConnection('api.deepseek.com',timeout=12)
    if engine!='openai':raise CloudError('翻译服务无效。')
    host='api.openai.com'
    proxy=urlsplit(getproxies().get('https',''))
    if proxy.scheme=='http' and proxy.hostname and not proxy_bypass(host):
        conn=http.client.HTTPSConnection(proxy.hostname,proxy.port or 80,timeout=12)
        conn.set_tunnel(host,443)
        return conn
    return http.client.HTTPSConnection(host,timeout=12)

def stream_text(engine,system,content,limit,*,structured=False):
    key=project_key(engine)
    name=NAMES[engine]
    if engine=='deepseek':
        path='/chat/completions'
        body=dict(model='deepseek-flash',stream=True,thinking={'type':'disabled'},
            max_tokens=max(96,limit),messages=[dict(role='system',content=system),dict(role='user',content=content)])
    else:
        path='/v1/responses'
        body=dict(model='gpt-5.4-nano',instructions=system,input=content,store=False,
            stream=True,max_output_tokens=max(96,limit),reasoning={'effort':'none'})
    if structured:
        if engine=='deepseek':body['response_format']={'type':'json_object'}
        else:
            # Responses checks the input itself for an explicit JSON instruction.
            body['input']='Return JSON for this phone data:\n'+content
            body['text']={'format':{'type':'json_object'}}
    start=time.monotonic()
    conn=connection(engine)
    reusable=received=complete=False
    try:
        conn.request('POST',path,json.dumps(body,ensure_ascii=False).encode(),
            {'Authorization':'Bearer '+key,'Content-Type':'application/json','Accept':'text/event-stream'})
        response=conn.getresponse()
        if response.status!=200:
            if response.status in (408,500,502,503,504):raise TemporaryError(name+' 暂时不可用。')
            detail={401:'项目密钥不可用',402:'余额不足',403:'项目没有访问权限',429:'额度或速率受限',400:'请求参数未被接受'}.get(response.status,'请求失败')
            raise CloudError(f'{name} {response.status} · {detail}。')
        for raw in response:
            if time.monotonic()-start>25:raise TimeoutError
            if not raw.startswith(b'data:'):continue
            value=raw[5:].strip()
            if value==b'[DONE]':break
            event=json.loads(value)
            if event.get('error') or event.get('type')=='error':raise CloudError(name+' 返回错误，请检查请求格式或额度。')
            if engine=='deepseek':
                for choice in event.get('choices',[]):
                    piece=choice.get('delta',{}).get('content')
                    if piece:
                        received=True
                        yield piece
                    if choice.get('finish_reason'):
                        complete=choice['finish_reason']=='stop'
            elif event.get('type')=='response.output_text.delta':
                received=True
                yield event['delta']
            elif event.get('type')=='response.completed':
                complete=True
                break
            elif event.get('type') in ('response.failed','response.incomplete','error'):break
        if not complete or not received:raise TemporaryError(name+' 返回不完整，请重试。')
        if not response.will_close:
            response.read()
            reusable=conn.sock is not None
    except (OSError,http.client.HTTPException,ValueError,KeyError) as exc:
        raise TemporaryError(name+' 连接或响应异常，请重试。') from exc
    finally:
        if reusable:
            _pool.engine=engine
            _pool.conn=conn
            _pool.last=time.monotonic()
        else:conn.close()
