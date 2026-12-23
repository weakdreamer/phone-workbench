#include <pjsua2.hpp>
#include <CoreAudio/CoreAudio.h>
#include <CoreFoundation/CoreFoundation.h>
#include <vector>
#include <unistd.h>
#include <algorithm>
#include <cstring>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <fcntl.h>
#include <iostream>
#include <poll.h>
#include <sys/stat.h>
#include <signal.h>
#include <fstream>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <climits>
#include <cstdio>
using namespace pj;
using namespace std;
using Clock=chrono::steady_clock;
static volatile sig_atomic_t stopping=0, muted=0;
static void control(int sig) {
    if(sig==SIGUSR1 || sig==SIGUSR2)muted=(sig==SIGUSR1);
    else stopping=1;
}
static auto t0=Clock::now();
double elapsed(){return chrono::duration<double>(Clock::now()-t0).count();}
struct Sink: AudioMediaPort {
    atomic<unsigned long> bytes{0};
    atomic<unsigned> soundFrames{0};
    int fd;
    bool microphone;
    atomic<bool> active{true};
    atomic<unsigned long> dropped{0};
    explicit Sink(int output, bool mic=false):fd(output),microphone(mic){
        if(fd>=0)fcntl(fd,F_SETFL,fcntl(fd,F_GETFL,0)|O_NONBLOCK);
    }
    void onFrameReceived(MediaFrame &f) override {
        if(!active || (microphone && muted))return;
        if(f.type!=PJMEDIA_FRAME_TYPE_AUDIO || !f.size || f.size>f.buf.size())return;
        if(!microphone)for(size_t i=0;i+1<f.size;i+=2){
            int16_t sample;
            memcpy(&sample,f.buf.data()+i,sizeof(sample));
            if(abs(int(sample))>100){++soundFrames;break;}
        }
        auto n=write(fd,f.buf.data(),f.size);
        if(n>0)bytes+=n;
        if(n!=(ssize_t)f.size)++dropped;
    }
};
struct Line: Account {
    void onIncomingCall(OnIncomingCallParam &p) override {
        Call other(*this,p.callId); CallOpParam op;op.statusCode=PJSIP_SC_BUSY_HERE;other.hangup(op);
    }
    bool deregistered=false;
    void onRegState(OnRegStateParam &p) override {
        if(p.code==200 && !p.expiration)deregistered=true;
        fprintf(stderr,"%.2fs REGISTER response %d expires %d\n",elapsed(),int(p.code),int(p.expiration));
    }
};
// All control and statistics stay on the thread which pumps PJSUA events.
struct PhoneEndpoint: Endpoint {
    atomic<bool> changing{false};
    void onIpChangeProgress(OnIpChangeProgressParam &p) override {
        if(p.op==PJSUA_IP_CHANGE_OP_COMPLETED)changing=false;
        if(p.status!=PJ_SUCCESS && p.status!=PJ_EPENDING)
            fprintf(stderr,"link ip_error %d\n",int(p.status));
    }
};
struct OutgoingCall: Call {
    bool done=false,connected=false,linked=false,dirty=true;
    atomic<unsigned> generation{0};
    OutgoingCall(Line&a):Call(a){}
    void onStreamCreated(OnStreamCreatedParam &) override { ++generation; }
    void onCallTsxState(OnCallTsxStateParam &p) override {
        if(!connected || done || p.e.type!=PJSIP_EVENT_TSX_STATE)return;
        const auto &tx=p.e.body.tsxState.tsx;
        if(tx.role!=PJSIP_ROLE_UAC || tx.method!="INVITE" ||
           p.e.body.tsxState.type!=PJSIP_EVENT_RX_MSG || tx.statusCode<200 ||
           tx.statusCode==401 || tx.statusCode==407)return;
        fprintf(stderr,"link negotiated %d\n",tx.statusCode);
    }
    void onCallState(OnCallStateParam &) override {
        auto i=getInfo();
        fprintf(stderr,"%.2fs %s SIP %d\n",elapsed(),i.stateText.c_str(),int(i.lastStatusCode));
        if(i.state==PJSIP_INV_STATE_DISCONNECTED)done=true;
        if(i.state==PJSIP_INV_STATE_CONFIRMED)connected=true;
    }
    void onCallMediaState(OnCallMediaStateParam &) override {dirty=true;}
};

// Query the source address the kernel would use for the actual RTP peer.
// UDP connect + getsockname sends no probe, stores no addresses in logs.
static uint32_t routeAddress(const string &peer) {
    sockaddr_in dst{},src{};
    dst.sin_family=AF_INET; dst.sin_port=htons(9);
    if(inet_pton(AF_INET,peer.substr(0,peer.find(':')).c_str(),&dst.sin_addr)!=1)return 0;
    int fd=socket(AF_INET,SOCK_DGRAM,0);
    if(fd<0)return 0;
    socklen_t n=sizeof(src);
    if(connect(fd,(sockaddr*)&dst,sizeof(dst)) || getsockname(fd,(sockaddr*)&src,&n))
        src.sin_addr.s_addr=0;
    close(fd);
    return src.sin_addr.s_addr;
}
static bool wire(const AudioMedia &src,const AudioMedia &dst,bool wanted) {
    auto listeners=src.getPortInfo().listeners;
    bool present=find(listeners.begin(),listeners.end(),dst.getPortId())!=listeners.end();
    if(wanted==present)return false;
    if(wanted)src.startTransmit(dst);else src.stopTransmit(dst);
    return true;
}
// CoreAudio object IDs are distinct from PJMEDIA's cached device indices.
// Inspect the physical endpoints on the call thread, never in an audio callback.
struct Headset {
    struct Ports {
        AudioDeviceID input=0,output=0;
        bool ready(bool talk) const {return output && (!talk || input);}
        bool operator==(const Ports &p) const {return input==p.input && output==p.output;}
    } bound, candidate;
    bool waiting=false, notifiedMissing=false, listening=false, triedStopped=false;
    unsigned failures=0;
    double pollAt=0, retryAt=0, stableAt=0, openedAt=0, stoppedAt=0;
    // HAL may call back on a different thread. Never reconfigure PJSUA there.
    inline static atomic<bool> topology{false};
    inline static const AudioObjectPropertyAddress devices{
        kAudioHardwarePropertyDevices,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
    static OSStatus changed(AudioObjectID,UInt32,const AudioObjectPropertyAddress*,void*){
        topology=true;
        return noErr;
    }
    void watch(){
        listening=AudioObjectAddPropertyListener(kAudioObjectSystemObject,&devices,changed,nullptr)==noErr;
    }
    ~Headset(){
        if(listening)AudioObjectRemovePropertyListener(kAudioObjectSystemObject,&devices,changed,nullptr);
    }
    static bool flag(AudioDeviceID id,AudioObjectPropertySelector selector,bool fallback){
        AudioObjectPropertyAddress addr{selector,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
        UInt32 value=0,n=sizeof value;
        return AudioObjectGetPropertyData(id,&addr,0,nullptr,&n,&value)==noErr ? value!=0 : fallback;
    }
    static bool streams(AudioDeviceID id,AudioObjectPropertyScope scope){
        AudioObjectPropertyAddress addr{kAudioDevicePropertyStreams,scope,kAudioObjectPropertyElementMain};
        UInt32 n=0;
        return AudioObjectGetPropertyDataSize(id,&addr,0,nullptr,&n)==noErr && n>=sizeof(AudioStreamID);
    }
    static bool scan(Ports &p,bool talk,Ports preferred){
        AudioObjectPropertyAddress addr{kAudioHardwarePropertyDevices,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
        UInt32 n=0;
        if(AudioObjectGetPropertyDataSize(kAudioObjectSystemObject,&addr,0,nullptr,&n)!=noErr)return false;
        vector<AudioDeviceID> ids(n/sizeof(AudioDeviceID));
        if(!n)return true;
        if(AudioObjectGetPropertyData(kAudioObjectSystemObject,&addr,0,nullptr,&n,ids.data())!=noErr)return false;
        addr.mSelector=kAudioObjectPropertyName;
        for(size_t i=0;i<n/sizeof(AudioDeviceID);++i){
            auto id=ids[i];
            CFStringRef name=nullptr;
            UInt32 size=sizeof name;
            if(AudioObjectGetPropertyData(id,&addr,0,nullptr,&size,&name)!=noErr || !name)continue;
            bool match=CFEqual(name,CFSTR("YYK-Q16"));
            CFRelease(name);
            if(!match || !flag(id,kAudioDevicePropertyDeviceIsAlive,true))continue;
            // When macOS switches from stereo to HFP it can also expose
            // input streams on the playback device. Keep the bound endpoints
            // while they are present regardless of enumeration order.
            if(talk && (!p.input || id==preferred.input) && streams(id,kAudioDevicePropertyScopeInput))p.input=id;
            if((!p.output || id==preferred.output) && streams(id,kAudioDevicePropertyScopeOutput))p.output=id;
        }
        return true;
    }
    static int open(AudDevManager &dev,bool talk){
        int mic=-1,player=-1;
        for(auto &d:dev.enumDev2())if(d.name=="YYK-Q16"){
            if(d.inputCount && (mic<0 || !d.outputCount))mic=d.id;
            if(d.outputCount && (player<0 || !d.inputCount))player=d.id;
        }
        if((talk && mic<0) || player<0)return 14;
        pjsua_snd_dev_param params;
        pjsua_snd_dev_param_default(&params);
        params.playback_dev=player;
        if(talk)params.capture_dev=mic;
        else params.mode=PJSUA_SND_DEV_SPEAKER_ONLY;
        auto rc=pjsua_set_snd_dev2(&params);
        if(rc!=PJ_SUCCESS){fprintf(stderr,"Audio error %d\n",int(rc));return 15;}
        return 0;
    }
    // Keep port zero clocked with silence while the hardware is missing.
    // No speaker fallback, SIP teardown, or automatic redial.
    bool update(AudDevManager &dev,bool talk,bool manual){
        double t=elapsed();
        if(!topology.exchange(false) && !manual && t<pollAt)return false;
        pollAt=t+.4;
        Ports p;
        if(!scan(p,talk,bound)){
            if(manual)fprintf(stderr,"link device_scan_error\n");
            return false;
        }
        bool changed=!(p==candidate);
        if(changed){candidate=p;stableAt=t;failures=0;}
        bool missing=!p.ready(talk);
        if(!manual && !waiting && !missing && t-openedAt<1.2)return false;
        bool stopped=!missing && !waiting && t-openedAt>3 &&
            (!flag(p.output,kAudioDevicePropertyDeviceIsRunningSomewhere,true) ||
             (talk && !flag(p.input,kAudioDevicePropertyDeviceIsRunningSomewhere,true)));
        if(!stopped){
            stoppedAt=0;
            if(missing || (!waiting && t-openedAt>12))triedStopped=false;
        }
        else if(!stoppedAt)stoppedAt=t;
        if(!waiting && !manual && !missing && p==bound){
            if(!stoppedAt || t-stoppedAt<2 || triedStopped)return false;
            // An apparently stopped HAL endpoint can be an alias. Don't
            // repeatedly reopen a working call based on this flag alone.
            triedStopped=true;
        }
        if(!waiting){
            // Let the old device leave voice mode before asking for it again.
            waiting=true;stoppedAt=0;failures=0;
            auto rc=pjsua_set_null_snd_dev();
            if(rc!=PJ_SUCCESS){
                waiting=false;
                fprintf(stderr,"link device_release_error %d\n",int(rc));
                pollAt=elapsed()+5;
                return false;
            }
            retryAt=elapsed()+1;
            notifiedMissing=missing;
            fprintf(stderr,"link %s\n",missing?"device_missing":"device_opening");
            return false;
        }
        if(missing){
            if(!notifiedMissing || manual)fprintf(stderr,"link device_missing\n");
            notifiedMissing=true;
            return false;
        }
        if(manual)failures=0;
        if(notifiedMissing || manual)fprintf(stderr,"link device_opening\n");
        notifiedMissing=false;
        if(t-stableAt<1 || t<retryAt || failures>=2 || stopping)return false;
        int result;
        try {
            dev.refreshDevs();
            result=stopping?15:open(dev,talk);
        }catch(const Error &e){result=e.status;}
        if(result){
            pjsua_set_null_snd_dev();
            retryAt=elapsed()+3;
            ++failures;
            fprintf(stderr,"link %s %d\n",failures>=2?"device_failed":"device_retry",result);
            return false;
        }
        bound=p;waiting=false;openedAt=elapsed();failures=0;triedStopped=true;
        fprintf(stderr,"link device_ready\n");
        return true;
    }
};
struct Recovery {
    double lastRx=0,nextCheck=0,lastTry=-60,stableSince=0,lastNote=-5,lastReport=-60;
    uint32_t base=0,candidate=0;
    unsigned packets=0,tx=0,attempts=0,reports=0;
    int port=-1;
    bool held=false,wasOffline=false,warned=false,stalled=false,seen=false;
    bool lastMute=false,everBound=false,bindingError=false,quiet=false;
    double quietSince=0;
    unsigned generation=0,peak=0,txRepairs=0,latestLoss=0;
    double lastTx=0,txOkSince=0,monitorSince=-1;
    bool txStuck=false,checking=false,feedbackSeen=false,waitingReport=false,hadSend=false;
    void watchBoth(double t){
        checking=true; monitorSince=t; lastNote=-5;
        waitingReport=false;lastTx=t;txOkSince=0;
    }
    string peer;
    void inspect(PhoneEndpoint &ep,OutgoingCall &call,Sink &sink,AudDevManager &dev,
                 bool talk,bool listen,bool manual,bool hardware){
        double t=elapsed();
        // The conference bridge's transmit level at the call port is the
        // mix sent to the encoder, independent of the local ASR microphone tap.
        if(talk && !muted && port>=0 && !held && !call.dirty){
            unsigned level=0;
            if(pjsua_conf_get_signal_level(port,&level,nullptr)==PJ_SUCCESS)
                peak=max(peak,level);
        }
        if(!manual && !call.dirty && lastMute==bool(muted) && t<nextCheck)return;
        bool refresh=call.dirty;
        call.dirty=false;nextCheck=t+.5;
        if(!lastRx)lastRx=quietSince=t;
        auto info=call.getInfo();
        int idx=-1; bool onHold=false,canSend=false;
        for(auto &m:info.media)if(m.type==PJMEDIA_TYPE_AUDIO){
            onHold=m.status==PJSUA_CALL_MEDIA_REMOTE_HOLD || m.status==PJSUA_CALL_MEDIA_LOCAL_HOLD;
            if(m.status==PJSUA_CALL_MEDIA_ACTIVE || onHold){
                if(m.audioConfSlot!=PJSUA_INVALID_ID)idx=m.index;
                canSend=!onHold && (m.dir&PJMEDIA_DIR_ENCODING);
            }
            break;
        }
        if(onHold!=held){
            held=onHold;
            fprintf(stderr,"link %s\n",held?"hold":"resume");
            lastRx=t;warned=stalled=false;attempts=0;
            lastTx=t;txOkSince=0;txRepairs=0;txStuck=false;peak=0;
            if(!held)watchBoth(t);
        }
        call.linked=false;
        try { if(idx>=0) {
            auto media=call.getAudioMedia(idx);
            bool changed=wire(media,sink,true);
            if(talk||listen)changed|=wire(media,dev.getPlaybackDevMedia(),hardware);
            if(talk){
                bool rewired=wire(dev.getCaptureDevMedia(),media,hardware&&canSend&&!muted);
                if(lastMute==bool(muted))changed|=rewired;
            }
            lastMute=muted;
            if(!everBound){
                fprintf(stderr,"remote audio -> PCM pipe\n");
                if((talk||listen)&&hardware)fprintf(stderr,"YYK-Q16 playback connected\n");
            }else if(changed||port!=media.getPortId()||bindingError)
                fprintf(stderr,"link rebind\n");
            unsigned gen=call.generation.load();
            bool newStream=generation!=gen || port!=media.getPortId();
            if(refresh||newStream||peer.empty()){
                try{peer=call.getStreamInfo(idx).remoteRtpAddress;}catch(const Error&){}
            }
            if(newStream){
                if(everBound)watchBoth(t);
                generation=gen;
                packets=tx=reports=peak=0;
                lastTx=t;lastReport=-60;txOkSince=0;
            }
            port=media.getPortId();everBound=true;bindingError=false;
            call.linked=!held;
            auto stats=call.getStreamStat(idx).rtcp;
            unsigned previousTx=tx;
            tx=stats.txStat.pkt;
            bool expectTx=hardware && talk && !muted && !held && canSend;
            if(talk && !held && ((!newStream && hadSend!=canSend) || (refresh && !canSend)))watchBoth(t);
            hadSend=canSend;
            if(!expectTx || tx!=previousTx){
                lastTx=t;
                if(!expectTx || tx<previousTx)txOkSince=0;
                else if(!txOkSince)txOkSince=t;
                if(txOkSince && t-txOkSince>10)txRepairs=0;
            }else if(t-lastTx>1)txOkSince=0;
            latestLoss=stats.txStat.loss;
            if(stats.txStat.updateCount!=reports){
                reports=stats.txStat.updateCount;
                if(reports){lastReport=t;feedbackSeen=true;}
            }
            unsigned rx=stats.rxStat.pkt;
            if(rx && (rx>packets || !seen)){
                if(warned||attempts)fprintf(stderr,"link %s %d %u %u\n",
                    attempts?"restored":"resumed",int(t-lastRx),rx,tx);
                if(warned && !checking){checking=true;monitorSince=t;lastNote=-5;}
                seen=true;lastRx=t;warned=stalled=false;attempts=0;
            }
            packets=rx;
            bool blocked=expectTx && t-lastTx>=4;
            if(blocked!=txStuck){
                txStuck=blocked;
                if(blocked){
                    checking=true;waitingReport=false;monitorSince=t;lastNote=-5;
                    fprintf(stderr,"link tx_stall %d %u %u\n",int(t-lastTx),rx,tx);
                }else if(expectTx && tx>previousTx)
                    fprintf(stderr,"link tx_resumed %u %u\n",rx,tx);
            }
            if(waitingReport && !held && expectTx && txOkSince && lastReport>monitorSince && t-lastRx<1){
                waitingReport=false;
                fprintf(stderr,"link feedback %u %u %u\n",rx,tx,latestLoss);
            }
            if(checking && !held && seen && t-lastRx<1 && !blocked){
                if(!talk || muted){
                    fprintf(stderr,"link receive_only\n");
                    checking=false;
                }else if(txOkSince && t-txOkSince>=1 && lastReport>monitorSince){
                    fprintf(stderr,"link feedback %u %u %u\n",rx,tx,latestLoss);
                    checking=false;
                }else if(t-monitorSince>=12){
                    fprintf(stderr,"link %s %u %u\n",!canSend?"no_send":
                        feedbackSeen?"feedback_late":"unconfirmed",rx,tx);
                    waitingReport=canSend;
                    checking=false;
                }
            }
            if(t-lastNote>=2){
                fprintf(stderr,"link stats %u %u %u\n",rx,tx,stats.rxStat.loss);
                fprintf(stderr,"link uplink %u %u %u %u %u %u\n",gen,expectTx?1:0,
                        expectTx?peak:0u,reports,latestLoss,lastReport<0?9999u:unsigned(t-lastReport));
                peak=0;lastNote=t;
            }
        }else port=-1;
        }catch(const Error &e){
            if(!bindingError&&!held)fprintf(stderr,"link wiring %d\n",e.status);
            bindingError=true;
            nextCheck=t+.5;
        }
        bool silent=!held && seen && t-lastRx<1 && !bindingError;
        if(sink.soundFrames.exchange(0)>0||!silent)quietSince=t;
        bool low=silent && t-quietSince>=5;
        if(quiet!=low){
            quiet=low;
            fprintf(stderr,"link %s\n",quiet?"quiet":"clear");
        }
        if(held){
            if(manual)fprintf(stderr,"link hold\n");
            return;
        }
        uint32_t route=routeAddress(peer);
        if(route!=candidate){candidate=route;stableSince=t;}
        if(route && !base)base=route;
        if(!route && base)wasOffline=true;
        bool moved=route && base && route!=base && t-stableSince>=1;
        double gap=t-lastRx;
        if(gap>=4 && !warned){
            warned=true;
            checking=true;waitingReport=false;monitorSince=t;lastNote=-5;
            fprintf(stderr,"link gap %d %u %u\n",int(gap),packets,tx);
        }
        if(gap>=32 && !stalled){
            stalled=true;
            fprintf(stderr,"link stalled %d %u %u\n",int(gap),packets,tx);
        }
        // Never re-dial. Give brief gaps time to heal and avoid loops on silence.
        bool recoveredRoute=wasOffline&&route&&t-stableSince>=1;
        if(recoveredRoute && gap<2)wasOffline=false;
        // RTCP receiver reports can continue during deliberate silence suppression.
        bool controlAlive=lastReport>lastRx && t-lastReport<9;
        // With VAD disabled a negotiated, unmuted send stream should
        // advance even during silence. Never infer failure from missing RR alone.
        bool sendFailed=hardware && txStuck && talk && canSend && !muted && idx>=0 &&
                        !bindingError && t-lastTx>=6 && !txRepairs && t-lastRx<2;
        bool due=sendFailed || moved || (recoveredRoute && gap>=3) ||
                 (!controlAlive && ((gap>=8 && !attempts) || (gap>=21 && attempts==1)));
        if(!manual && !due)return;
        if(ep.changing || t-lastTry<(manual?5:10) || (!route && base)){
            if(manual)fprintf(stderr,"link %s\n",!route&&base?"offline":"busy");
            return;
        }
        lastTry=t; attempts++;wasOffline=false;
        if(sendFailed)++txRepairs;
        watchBoth(t);
        try {
            if(moved){
                fprintf(stderr,"link changed\n");
                ep.changing=true;
                IpChangeParam opt;
                ep.handleIpChange(opt);
                base=route;
            }else{
                fprintf(stderr,"link %s %u\n",manual?"manual":"refresh",attempts);
                CallOpParam op(true);
                op.opt.audioCount=1;op.opt.videoCount=0;op.opt.textCount=0;
                // A tunnel/NAT handover may retain the same local IPv4.
                // A contact-only refresh can leave outbound RTP on a stale socket.
                op.opt.flag=PJSUA_CALL_UPDATE_CONTACT|PJSUA_CALL_UPDATE_VIA|
                            PJSUA_CALL_REINIT_MEDIA;
                if(talk){
                    op.opt.flag|=PJSUA_CALL_SET_MEDIA_DIR;
                    op.opt.mediaDir.assign(1,PJMEDIA_DIR_ENCODING_DECODING);
                }
                call.reinvite(op);
            }
        }catch(const Error &e){
            ep.changing=false;
            fprintf(stderr,"link failed %d\n",e.status);
        }
    }
};
int run(PhoneEndpoint &ep,int out,string mode,int micOut){
    const bool talk=mode=="--talk", listen=mode=="--speaker";
    string target;
    {
        if(!getline(cin,target) || target.find_first_not_of("0123456789")!=string::npos)return 21;
        bool internal=target.size()==11 && target.rfind("1777",0)==0;
        bool national=target.size()==11 && target[0]=='1' && target[1]>='2' && target[4]>='2';
        bool international=target.size()>=10 && target.size()<=18 && target.rfind("011",0)==0 && target[3]>='2';
        if(!internal && !national && !international)return 21;
    }
    string login,pw;
    ifstream f(string(getenv("HOME"))+"/.codex/secrets/callcentric-mac101");
    if(!getline(f,login)||!getline(f,pw)||login.size()!=14||login.substr(11)!="101"||pw.empty())return 10;
    f.close();
    EpConfig cfg;
    cfg.uaConfig.threadCnt=0;cfg.uaConfig.mainThreadOnly=true;
    cfg.medConfig.clockRate=16000;cfg.medConfig.sndClockRate=16000;cfg.medConfig.noVad=true;
    // Use the same PJSIP voice processing as the two-way Dec 22 call.
    if(!talk)cfg.medConfig.ecTailLen=0;
    cfg.logConfig.level=0; cfg.logConfig.consoleLevel=0;
    ep.libInit(cfg);
    TransportConfig transport;transport.port=0;
    ep.transportCreate(PJSIP_TRANSPORT_UDP,transport);
    ep.libStart();
    auto &dev=ep.audDevManager();
    Headset headset;
    if(talk || listen){
        headset.watch();
        fprintf(stderr,"link device_prepare\n");
        int rc=Headset::open(dev,talk);
        if(rc){
            fprintf(stderr,"link %s\n",rc==14?"device_gone":"device_open_failed");
            return rc;
        }
        Headset::scan(headset.bound,talk,{});
        headset.candidate=headset.bound;
        headset.openedAt=elapsed();
    }else dev.setNullDev();
    for(auto &codec:ep.codecEnum2())
        ep.codecSetPriority(codec.codecId,codec.codecId.find("PCMU/8000")==0?255:0);
    Sink sink(out),micSink(micOut,true);MediaFormatAudio fmt;
    fmt.init(PJMEDIA_FORMAT_PCM,16000,1,20000,16);
    sink.createPort("Remote only",fmt);
    bool tapReady=false;
    if(talk && micOut>=0){
        // The ASR tap is optional and only connected after SIP confirmation.
        // A silent microphone must never veto a call.
        try{micSink.createPort("Local mic only",fmt);tapReady=true;}
        catch(const Error&){fprintf(stderr,"mic capture unavailable\n");}
    }
    if(stopping)return 0;
    fprintf(stderr,"link registering\n");
    Line line;
    AccountConfig ac;
    ac.idUri="sip:"+login+"@sip.callcentric.net";
    ac.regConfig.registrarUri="sip:sip.callcentric.net";
    ac.regConfig.timeoutSec=1800;ac.regConfig.retryIntervalSec=30;
    ac.ipChangeConfig.hangupCalls=false;
    ac.ipChangeConfig.reinviteFlags=PJSUA_CALL_REINIT_MEDIA|PJSUA_CALL_UPDATE_CONTACT|PJSUA_CALL_UPDATE_VIA;
    ac.sipConfig.authCreds.push_back(AuthCredInfo("digest","*",login,0,pw));
    ac.sipConfig.proxies.push_back("sip:sip.callcentric.net;lr");
    ac.natConfig.sipOutboundUse=0;
    ac.mediaConfig.transportConfig.port=0;
    line.create(ac);
    double regDeadline=elapsed()+16;
    while(!stopping && elapsed()<regDeadline){
        ep.libHandleEvents(40);
        auto info=line.getInfo();
        if(info.regIsActive && info.regStatus==200)break;
        if(info.regStatus>=400)break;
    }
    auto reg=line.getInfo();
    if(stopping || !reg.regIsActive || reg.regStatus!=200){
        fprintf(stderr,"Registration failed status %d err %d\n",int(reg.regStatus),int(reg.regLastErr));return 11;
    }
    OutgoingCall call(line); Recovery health;
    CallOpParam p(true);p.opt.audioCount=1;p.opt.videoCount=0;p.opt.textCount=0;
    if(stopping)return 0;
    call.makeCall("sip:"+target+"@sip.callcentric.net",p);
    fprintf(stderr,"link dialing\n");
    bool tapping=false, tapError=false;
    while(!stopping && !call.done){
        ep.libHandleEvents(40);
        bool manual=false, network=false;
        {
            pollfd input{STDIN_FILENO,POLLIN,0};
            if(poll(&input,1,0)>0){
                char key;
                if(read(STDIN_FILENO,&key,1)!=1){fprintf(stderr,"control closed\n");break;}
                if(key=='R')manual=true;
                else if(key=='N')network=true;
                else if(call.connected && call.linked && !call.done && string("0123456789*#").find(key)!=string::npos){
                    try{call.dialDtmf(string(1,key));fprintf(stderr,"key sent\n");}
                    catch(const Error&){fprintf(stderr,"key failed\n");}
                }else fprintf(stderr,"key not ready\n");
            }
        }
        if(stopping || call.done)continue;
        if(talk || listen){
            bool lost=headset.waiting;
            bool reopened=headset.update(dev,talk,manual);
            if(reopened || lost!=headset.waiting){
                call.dirty=true;
                health.peak=0;
                if(reopened){
                    health.watchBoth(elapsed());
                    tapping=false;
                }
            }
        }
        if(!call.connected || stopping)continue;
        const bool wantTap=talk && !muted && !headset.waiting;
        if(talk && (tapping!=wantTap || tapError)){
            if(tapReady){
                try {
                    wire(dev.getCaptureDevMedia(),micSink,wantTap);
                    tapError=false;
                    if(wantTap)fprintf(stderr,"mic capture connected\n");
                }catch(const Error&){
                    if(!tapError)fprintf(stderr,"mic capture unavailable\n");
                    tapError=true;
                }
            }
            if(tapping!=wantTap && !headset.waiting)
                fprintf(stderr,"YYK-Q16 mic %s\n",wantTap?"live":"muted");
            tapping=wantTap;
        }
        // An explicit network repair remains available even if NAT changed
        // without a local IP change. Do not tear down healthy RTP to fix HAL.
        try { health.inspect(ep,call,sink,dev,talk,listen,network || (manual&&!talk&&!listen),!headset.waiting); }
        catch(const Error &e){
            if(!health.bindingError)fprintf(stderr,"link wiring %d\n",e.status);
            health.bindingError=true;
        }
    }
    micSink.active=false;
    sink.active=false;
    if(tapping)try{dev.getCaptureDevMedia().stopTransmit(micSink);}catch(const Error&){}
    if(micSink.dropped || sink.dropped)
        fprintf(stderr,"capture loss remote=%lu mic=%lu\n",sink.dropped.load(),micSink.dropped.load());
    if(!call.done){
        CallOpParam op;call.hangup(op);
        double end=elapsed()+3;
        while(!call.done && elapsed()<end)ep.libHandleEvents(40);
    }
    if(talk || listen)pjsua_set_null_snd_dev();
    line.setRegistration(false);
    double end=elapsed()+3;
    while(elapsed()<end && !line.deregistered)ep.libHandleEvents(40);
    fprintf(stderr,"%.2fs registered=%d\n",elapsed(),int(line.getInfo().regIsActive));
    return call.connected ? 0:12;
}
int main(int argc,char **argv){
    struct stat st;
    if(fstat(STDOUT_FILENO,&st) || !S_ISFIFO(st.st_mode))return 20;
    string mode=argc>=2 ? argv[1]:"";
    int micOut=-1;
    if(argc==3 && mode=="--talk"){
        char *end=nullptr;
        long value=strtol(argv[2],&end,10);
        if(*end || value<3 || value>INT_MAX || fstat((int)value,&st) || !S_ISFIFO(st.st_mode))return 20;
        micOut=(int)value;
    }else if(argc!=2)return 21;
    if((mode!="--talk" && mode!="--speaker" && mode!="--captions"))return 21;
    // CLI has no main CFRunLoop. Let CoreAudio deliver device changes itself.
    AudioObjectPropertyAddress hal{kAudioHardwarePropertyRunLoop,kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
    CFRunLoopRef loop=nullptr;
    AudioObjectSetPropertyData(kAudioObjectSystemObject,&hal,0,nullptr,sizeof loop,&loop);
    signal(SIGPIPE,SIG_IGN);
    for(int s:{SIGINT,SIGTERM,SIGUSR1,SIGUSR2})signal(s,control);
    int out=dup(STDOUT_FILENO);
    freopen("/dev/null","w",stdout);
    PhoneEndpoint ep; int result=1;
    try {ep.libCreate();result=run(ep,out,mode,micOut);}
    catch(const Error &e){fprintf(stderr,"SIP error %d %s\n",e.status,e.reason.c_str());}
    if(micOut>=0)close(micOut);
    close(out);ep.libDestroy();return result;
}
