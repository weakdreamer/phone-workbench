"""One independent, in-memory Apple Speech stream per side of a call."""
import os, re, select, subprocess, threading, time

class SpeechTrack:
    def __init__(self,side,receive,report):
        self.side=side
        self.receive=receive
        self.report=report
        self.draft=None
        self.anchors=[]
        self.samples=0
        self.ending=False
        self.failed=False
        self.process=subprocess.Popen(['./transcribe'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL,bufsize=0)
        os.set_blocking(self.process.stdin.fileno(),False)
        self.reader=threading.Thread(target=self.read,daemon=True)
        self.reader.start()

    def push(self,chunk):
        if self.failed or self.ending:return
        # Anchor audio time at the first frame and after gaps (e.g. microphone mute).
        offset=self.samples/16000
        wall=time.time()-len(chunk)/32000
        if not self.anchors or abs(wall-offset-self.anchors[-1][1])>.20:
            self.anchors.append((offset,wall-offset))
        try:
            n=self.process.stdin.write(chunk)
            if n is None and select.select([], [self.process.stdin], [], .4)[1]:
                n=self.process.stdin.write(chunk)
            if n!=len(chunk):raise BrokenPipeError
            self.samples+=n//2
        except (OSError,ValueError):
            if not self.ending:self.fail()

    def fail(self):
        if self.failed:return
        self.failed=True
        self.report(self.side)

    def read(self):
        with self.process.stdout as lines:
            for line in lines:
                m=re.fullmatch(r'([0-9.]+)s (live|final) (.+)',line.decode('utf8','replace').strip())
                if not m:continue
                offset=float(m[1])
                origin=next((t for start,t in reversed(self.anchors) if start<=offset+.001),time.time()-offset)
                self.receive(self,m[2]=='final',m[3],min(time.time(),origin+offset))
        code=self.process.wait()
        # Status 4 is a normal end of a silent input stream.
        if not self.ending or code not in (0,4):self.fail()

    def finish(self):
        self.ending=True
        self.process.stdin.close()

    def join(self,timeout=5):
        self.reader.join(timeout)
        if self.reader.is_alive():
            self.process.kill()
            self.reader.join(1)
            self.fail()
