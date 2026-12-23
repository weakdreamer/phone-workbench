"""Private, local text history. No audio, credentials or workspace profiles."""
import secrets, sqlite3, time, os
from contextlib import closing
class History:
    def __init__(self,folder):
        self.folder=folder
        self.path=folder/'通话记录.sqlite3'
        self.current=None
        self.error=''
        self.latest=None
        self.sequence=0
        self.init()
    def db(self):
        return sqlite3.connect(self.path,timeout=2)
    def init(self):
        try:
            self.folder.mkdir(parents=True,exist_ok=True,mode=0o700)
            with closing(self.db()) as db,db:
                db.executescript('''
                    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,kind TEXT NOT NULL,created REAL NOT NULL,updated REAL NOT NULL);
                    CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,session TEXT NOT NULL,created REAL NOT NULL,kind TEXT NOT NULL,source TEXT NOT NULL,answer TEXT NOT NULL DEFAULT '');
                    CREATE INDEX IF NOT EXISTS item_session ON items(session,id);
                ''')
                if 'ipa' not in {r[1] for r in db.execute('PRAGMA table_info(items)')}:
                    db.execute("ALTER TABLE items ADD COLUMN ipa TEXT NOT NULL DEFAULT ''")
            os.chmod(self.path,0o600)
            self.refresh()
        except (OSError,sqlite3.Error):self.error='记录库无法打开，请检查本机文件和可用空间。'
    def refresh(self):
        entries=self.list()
        self.latest=entries[0] if entries else None
    def list(self):
        with closing(self.db()) as db:
            return [dict(id=i,kind=k,created=c,updated=u,count=n) for i,k,c,u,n in db.execute('SELECT s.id,s.kind,s.created,s.updated,count(*) FROM sessions s JOIN items m ON m.session=s.id GROUP BY s.id ORDER BY s.updated DESC')]
    def read(self,key):
        with closing(self.db()) as db:
            return [dict(t=t,kind=k,source=s,answer=a,ipa=i) for t,k,s,a,i in db.execute('SELECT created,kind,source,answer,ipa FROM items WHERE session=? ORDER BY created,id',(key,))]
    def reset(self):
        self.current=None
    def add(self,kind,source,answer='',standalone=False,*,ipa='',spoken_at=None,draft=None):
        if not source and not answer:return
        key=(None if standalone else self.current) or secrets.token_hex(12)
        t=time.time()
        stamp=t if spoken_at is None else spoken_at
        try:
            with closing(self.db()) as db,db:
                if kind=='manual':
                    previous=db.execute('SELECT kind,source,answer,created FROM items WHERE session=? ORDER BY id DESC LIMIT 1',(key,)).fetchone()
                    if previous and previous[:3]==(kind,source,answer) and t-previous[3]<6:return
                db.execute('INSERT OR IGNORE INTO sessions VALUES (?,?,?,?)',(key,'导入文本' if standalone else ('电话记录' if kind in ('caption','mic','caption_partial','mic_partial','event') else '文字拟答'),t,t))
                db.execute('UPDATE sessions SET updated=? WHERE id=?',(t,key))
                if kind in ('caption','mic','caption_partial','mic_partial','event'):db.execute("UPDATE sessions SET kind='电话记录' WHERE id=?",(key,))
                if draft and draft[1]==key:
                    item=draft[0]
                    updated=db.execute("UPDATE items SET created=?,kind=?,source=? WHERE session=? AND id=? AND kind IN ('caption_partial','mic_partial')",
                                       (stamp,kind,source,key,item)).rowcount
                else:updated=0
                if not updated:
                    item=db.execute('INSERT INTO items(session,created,kind,source,answer,ipa) VALUES (?,?,?,?,?,?)',(key,stamp,kind,source,answer,ipa)).lastrowid
            if not standalone:self.current=key
            self.refresh()
            self.sequence+=1
            return (item,key)
        except (OSError,sqlite3.Error):
            self.error='写入本机记录失败，当前内容可能未保存，请先复制保留。'
    def finish(self,ref,answer):
        if not ref:return
        try:
            with closing(self.db()) as db,db:
                db.execute('UPDATE items SET answer=? WHERE id=? AND session=?',(answer,*ref))
            self.sequence+=1
        except (OSError,sqlite3.Error):self.error='译文保存失败，英文原文已保存。'
    def meta(self):
        return dict(latest=self.latest,current=self.current,revision=self.sequence,warning=self.error)
