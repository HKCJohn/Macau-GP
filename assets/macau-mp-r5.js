// Macau GP — online multiplayer add-on. Loaded by index.html right after the
// game script; the original game file is untouched, so its SRI hash stays valid.
// Traffic relays through EMQX's public MQTT broker (reachable from Macau,
// mainland China and most carrier networks alike — no NAT punching involved).
// The host publishes a retained room snapshot, so joining shows the lobby
// instantly; each client simulates its own car and broadcasts a compact
// track-space state at ~15 Hz; remote cars are rendered like bots from an
// interpolated buffer. Human-vs-human contact reuses the bot collision model
// locally on each side, so both ends feel the same push without desyncing.
;(()=>{
'use strict'
const CODE_CHARS='23456789' // digits only, skipping 0/1 so codes are unambiguous to type
const MQ_CDNS=[
 'https://cdn.jsdelivr.net/npm/mqtt@4.3.7/dist/mqtt.min.js',
 'https://unpkg.com/mqtt@4.3.7/dist/mqtt.min.js',
 'https://cdnjs.cloudflare.com/ajax/libs/mqtt/4.3.7/mqtt.min.js'
]
// Four independent public brokers; the session rotates down the list if the
// current one refuses connections — mid-race too, without losing the room.
const MQ_URLS=[
 'wss://broker.emqx.io:8084/mqtt',
 'wss://broker-cn.emqx.io:8084/mqtt',
 'wss://broker.hivemq.com:8884/mqtt',
 'wss://test.mosquitto.org:8081'
]
const T_PREFIX='macaugp26/'
const HB_MS=4000,GUEST_TTL=15000,HOST_TTL=18000,ROSTER_MS=12000
const MAX_PLAYERS=8,SEND_MS=50,RENDER_DELAY=95,EXTRAPOLATE=.38,TICKS_PER_M=L/6120
const DOTS=['#5ffbe0','#ffd24d','#ff8adf','#9dc2ff','#9fef6a','#ffa25f','#c7a2ff','#7fd7ff']
const DEFAULT_NAMES=new Set(['车手','車手'])
const isValidName=s=>{const t=String(s||'').trim().slice(0,10);return t.length>0&&!DEFAULT_NAMES.has(t)}
const sanitizeName=s=>{const t=String(s||'').trim().slice(0,10);return isValidName(t)?t:''}
const me={done:false,time:null,ready:false,named:false}
// Remappable keys (settings panel) - consumed by this add-on and by the
// guia view-swap handler.
let __keys={view:'KeyC',board:'Tab',mirror:'KeyM'}
try{__keys=Object.assign(__keys,JSON.parse(localStorage.getItem('macau26keys')||'{}'))}catch{}
try{window.__mpKeys=__keys}catch(e){}
const keyLabel=code=>({Tab:'Tab',Space:'Space',Escape:'Esc'})[code]||
 (code.startsWith('Key')?code.slice(3):code.startsWith('Arrow')?({'Left':'\u2190','Right':'\u2192','Up':'\u2191','Down':'\u2193'})[code.slice(5)]||code:code)
const players=new Map() // id -> {name,num,host,buf,latest,group,gnum,sprite,done,time,gapT}
const mp={room:null,live:false}

// ---------- tiny helpers ----------
const now=()=>performance.now()
const esc=s=>String(s).replace(/[<>&"]/g,q=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[q]))
function toast(msg,ms=2600){
 let box=document.getElementById('mpToast')
 if(!box){box=document.createElement('div');box.id='mpToast';document.body.append(box)}
 box.textContent=msg;box.classList.add('on')
 clearTimeout(toast.t);toast.t=setTimeout(()=>box.classList.remove('on'),ms)
}

// ---------- quality preset (caps the game's own adaptive resolution) ----------
let qLevel=(()=>{try{return localStorage.getItem('macau26q')||'med'}catch{return 'med'}})()
const Q_CAP={low:960,med:1280,high:1920}
const Q_SHADOW={low:false,med:true,high:true}
const Q_NAME={low:'低',med:'中',high:'高'}
function applyQuality(){
 const cap=Q_CAP[qLevel]||1280
 try{
  if(typeof renderWidth==='number'&&renderWidth>cap){renderWidth=cap;gl.setSize(cap,cap*9/16,false)}
  gl.shadowMap.enabled=Q_SHADOW[qLevel]
  scene.traverse(o=>{if(o.material)(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>m.needsUpdate=true)})
  dirty=true // the on-demand showroom must repaint after a resize
 }catch(e){}
}
function setQuality(q,quiet){
 qLevel=q;try{localStorage.setItem('macau26q',q)}catch{}
 applyQuality()
 const btn=document.getElementById('mpQuality');if(btn)btn.textContent='畫質:'+Q_NAME[q]
 if(!quiet)toast('畫質：'+Q_NAME[q])
}
const inRoom=()=>!!mp.room
const racing=()=>inRoom()&&mp.live
const meId=()=>mp.room?mp.room.me:''
const isHost=()=>mp.room?mp.room.host:false
// Debug handle for console/automation probing.
window.__mp={mp,players,me}

// ---------- styles ----------
const css=`
#mpOpen{background:#0b1c2de0;border:1px solid #71fce1;color:#71fce1;border-radius:6px;
 padding:8px 13px;font-weight:bold;font-size:clamp(11px,1.05vw,15px);cursor:pointer;white-space:nowrap}
#mpOpen:hover{border-color:#a5ffe9;color:#d8fff6}
#mpBox{position:fixed;inset:0;z-index:45;display:flex;align-items:center;justify-content:center;background:#060a12ee;font:600 14px Arial,"Microsoft JhengHei",sans-serif;color:#f2f5f8}
#mpBox[hidden]{display:none!important}
#mpBar{display:none;align-items:center;gap:14px}
body.mpRoom #mpBar{display:flex}
#mpBar .mpTrk{color:#dfe6ef;font:italic 900 14px Arial;white-space:nowrap}
.mpCntLbl{display:flex;align-items:center;gap:6px;color:#dfe6ef;font-size:12.5px}
.mpCntLbl input{width:64px;background:#10151f;border:1px solid #3c4a63;border-radius:8px;color:#fff;padding:6px 8px;font:bold 13px Arial;text-align:center}
.mpCntLbl input:disabled{opacity:.55}
.mpCntLbl input:focus{outline:2px solid #71fce1;border-color:#71fce1}
.keyRow{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 0;color:#dfe6ef;font-size:13px}
.keyRow button{min-width:56px;padding:6px 12px;background:#10151f;border:1px solid #3c4a63;border-radius:8px;color:#bffce9;cursor:pointer;font:bold 12px Arial}
.keyRow button:hover{border-color:#71fce1}
.keyRow b{color:#8b99b3;font-weight:600;font-size:12px}
#mpSet{position:fixed;inset:0;z-index:46;display:flex;align-items:center;justify-content:center;background:#060a12dd}
#mpSet[hidden]{display:none!important}
#mpSetCard{position:relative;width:min(430px,94%);background:#0d141f;border:1px solid #3c4a63;border-radius:12px;padding:18px 22px;box-shadow:0 16px 50px #000c}
#mpSetCard h3{margin:0 0 6px;font:italic 900 22px Arial}
#mpSetHint{min-height:16px;color:#71fce1;font-size:12px;margin-top:8px}
#mpPanel{position:fixed;left:14px;top:104px;z-index:35;display:none;flex-direction:column;background:#0a101cd8;border:1px solid #2c3648;border-radius:10px;padding:10px 12px;width:242px;font:600 13px Arial,"Microsoft JhengHei",sans-serif}
#mpPanel.on{display:flex}
#mpPanel .mpHead2{display:flex;align-items:center;justify-content:space-between;gap:6px}
#mpRoomCode{font:900 22px Arial;letter-spacing:.18em;color:#ffd24d}
#mpCopy,#mpLeave{background:none;border:1px solid #3c4a63;border-radius:7px;color:#93a2ba;cursor:pointer;padding:4px 8px;font-size:11px}
#mpCopy:hover,#mpLeave:hover{border-color:#71fce1;color:#d8fff6}
.mpSeg{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.mpSeg button{flex:none;min-width:60px;padding:6px 9px;font-size:12px;background:#10151f;border:1px solid #2c3648;border-radius:8px;color:#77839a;cursor:pointer}
.mpSeg button[aria-pressed=true]{background:#123c33;border-color:#71fce1;color:#bffce9;box-shadow:inset 0 -3px #71fce1}
.mpSeg button[aria-pressed=true]::before{content:'✓ ';color:#71fce1}
.mpSeg button:hover:not(:disabled){border-color:#71fce1}
.mpSeg button:disabled{opacity:.55;cursor:default}
.mpSeg b{color:#dfe6ef;font-size:12.5px;letter-spacing:.04em;white-space:nowrap}
#format.mpLock{pointer-events:none}
#format.mpLock button{opacity:.75}
#mpPanel ul{list-style:none;margin:8px 0 0;padding:0}
#mpPanel li{display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:6px;background:#111a29;margin-bottom:3px;font-size:12px}
#mpPanel li i{width:8px;height:8px;border-radius:50%;background:#5ffbe0;flex:none}
#mpPanel li .car{color:#8b99b3;font-size:11px}
#mpPanel li s.rdy{color:#71fce1;text-decoration:none;margin-left:auto;font-size:11px}
#mpPanel li s.warn{color:#ff9c5a;text-decoration:none;margin-left:auto;font-size:11px}
#mpPanel li small{margin-left:auto;color:#8b99b3;font-size:11px}
#mpRenameBtn{background:none;border:1px solid #3c4a63;border-radius:6px;color:#93a2ba;cursor:pointer;padding:2px 6px;font-size:10.5px;margin-left:4px}
#mpRenameBtn:hover{border-color:#71fce1;color:#d8fff6}
#mpStatusSide{min-height:15px;color:#8b99b3;font-size:11px;margin-top:6px}
#mpStatusSide.err{color:#ff8585}
#mpNameModal,#mpConfirmModal{position:fixed;inset:0;z-index:48;display:flex;align-items:center;justify-content:center;background:#060a12eb;font:600 14px Arial,"Microsoft JhengHei",sans-serif;color:#f2f5f8}
#mpNameModal[hidden],#mpConfirmModal[hidden]{display:none!important}
.mpModalCard{position:relative;width:min(440px,92%);background:#0d141f;border:1px solid #3c4a63;border-radius:12px;padding:18px 22px;box-shadow:0 18px 60px #000c}
.mpModalCard h3{margin:0 0 6px;font:italic 900 21px Arial;color:#fff}
.mpModalCard h3 b{color:#71fce1}
.mpModalCard .sub{color:#93a2ba;font-size:12.5px;margin-bottom:12px;line-height:1.45}
.mpModalCard input{width:100%;box-sizing:border-box;background:#0a111c;border:1px solid #3c4a63;border-radius:8px;color:#fff;padding:10px 12px;font:bold 15px Arial;letter-spacing:.05em}
.mpModalCard input:focus{outline:2px solid #71fce1;border-color:#71fce1}
.mpModalCard .err{min-height:18px;color:#ff8585;font-size:12px;margin-top:7px}
.mpModalCard .row{display:flex;gap:8px;margin-top:12px}
.mpModalCard button{flex:1;color:#fff;background:#1a2438;border:1px solid #46536e;border-radius:8px;padding:10px 10px;font-weight:bold;cursor:pointer;font-size:13.5px}
.mpModalCard button:hover:not(:disabled){border-color:#71fce1}
.mpModalCard button.gold{background:#ffcc32;border-color:#ffcc32;color:#101828}
.mpModalCard button.ghost{background:none;border-color:#3c4a63;color:#93a2ba;flex:0 0 auto;padding:10px 14px}
.mpConfirmBox{background:#111a29;border:1px solid #2c3648;border-radius:8px;padding:10px 12px;margin:8px 0;font-size:12.5px;color:#dfe6ef}
.mpConfirmList{list-style:none;margin:6px 0 0;padding:0;max-height:180px;overflow:auto}
.mpConfirmList li{display:flex;align-items:center;justify-content:space-between;padding:5px 8px;border-radius:6px;background:#0c1320;margin-bottom:4px;font-size:12.5px}
.mpConfirmList li b{color:#bffce9}
.mpConfirmList li span{color:#8b99b3;font-size:11.5px}
#launch.mpWait{opacity:.72;filter:saturate(.6)}
#mpBox label{display:block;color:#a9b4d0;font-size:12px;margin:12px 0 4px}
#mpCodePop{position:fixed;left:50%;top:16%;transform:translateX(-50%);z-index:50;background:#0a101cf5;
 border:1px solid #ffd24d66;border-radius:14px;padding:18px 26px;text-align:center;box-shadow:0 16px 50px #000c}
#mpCodePop[hidden]{display:none!important}
#mpCodePop .big{font:900 40px Arial;letter-spacing:.3em;color:#ffd24d;margin:8px 0 12px}
#mpCodePop .cap{color:#a9b4d0;font-size:12px}
#mpCodePop button{background:#ffcc32;border:none;border-radius:8px;color:#101828;font-weight:bold;
 padding:9px 22px;cursor:pointer;font-size:13px}
#mpCodePop button:hover{filter:brightness(1.08)}
#mpCodePop .x{position:absolute;right:10px;top:8px;background:none;border:none;color:#8b99b3;font-size:18px;cursor:pointer}
#mpCard{position:relative;width:min(480px,92%);max-height:94%;overflow:auto;background:#0d141f;border:1px solid #3c4a63;
 border-radius:12px;padding:18px 20px;box-shadow:0 18px 60px #000c}
#mpCard h3{margin:0 0 4px;font:italic 900 24px Arial;letter-spacing:-.02em}
#mpCard h3 b{color:#71fce1}
#mpCard .sub{color:#93a2ba;font-size:12px;margin-bottom:12px}
#mpCard label{display:block;color:#a9b4d0;font-size:12px;margin:10px 0 4px}
#mpCard input{width:100%;box-sizing:border-box;background:#0a111c;border:1px solid #3c4a63;border-radius:8px;
 color:#fff;padding:9px 11px;font:bold 15px Arial;letter-spacing:.06em}
#mpCard input:focus{outline:2px solid #71fce1;border-color:#71fce1}
#mpCard .row{display:flex;gap:8px;margin-top:12px}
#mpCard button{flex:1;color:#fff;background:#1a2438;border:1px solid #46536e;border-radius:8px;
 padding:10px 8px;font-weight:bold;cursor:pointer;font-size:13.5px}
#mpCard button:hover:not(:disabled){border-color:#71fce1}
#mpCard button:disabled{opacity:.45;cursor:default}
#mpCard button.gold{background:#ffcc32;border-color:#ffcc32;color:#101828}
#mpCard button.ghost{background:none;border-color:#3c4a63;color:#93a2ba;flex:0 0 auto;padding:10px 12px}
#mpRoomCode{font:900 30px Arial;letter-spacing:.34em;color:#ffd24d;text-align:center;margin:6px 0 2px}
#mpCard ul,#mpSide ul{list-style:none;margin:10px 0;padding:0}
#mpCard li,#mpSide li{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:7px;background:#111a29;margin-bottom:4px}
#mpCard li i,#mpSide li i{width:9px;height:9px;border-radius:50%;background:#5ffbe0;flex:none}
#mpCard li small,#mpSide li small{margin-left:auto;color:#8b99b3;font-size:11.5px}
#mpStatus{min-height:18px;color:#8b99b3;font-size:12px;margin-top:8px}
#mpStatus.err{color:#ff8585}
#mpToast{position:fixed;left:50%;top:12%;transform:translate(-50%,-14px);z-index:60;background:#101a2cee;
 border:1px solid #71fce1aa;color:#eafff9;padding:9px 18px;border-radius:9px;font:bold 14px Arial;
 opacity:0;pointer-events:none;transition:opacity .18s,transform .18s}
#mpToast.on{opacity:1;transform:translate(-50%,0)}
/* ===== curated room layout: single toolbar row + one tidy room card ===== */
#garage #garageActions{grid-template-columns:repeat(5,minmax(0,1fr));gap:.34em}
#garage #garageActions #pitWeather{order:1}
#garage #garageActions #seatView{order:2}
#garage #garageActions #mpSetBtn{order:3}
#garage #garageActions #steerOpen{order:4}
#garage #garageActions #mpOpen{order:5}
#garage #garageActions #mpSetBtn,
#garage #garageActions #mpOpen,
#garage #garageActions #steerOpen{background:#ffffff08;border:1px solid #ffffff24;border-radius:5px;color:#d9dfeb;padding:0;font:inherit;font-size:.91em;font-weight:700;gap:.28em;min-width:0;white-space:nowrap;cursor:pointer}
#garage #garageActions #mpOpen{color:#71fce1;border-color:#71fce166}
#garage #garageActions #steerOpen{color:#ffd24d;border-color:#ffd24d55}
#garage #garageActions #steerOpen svg{color:#ffd24d}
#garage #garageActions #mpSetBtn:hover,
#garage #garageActions #mpOpen:hover,
#garage #garageActions #steerOpen:hover{border-color:#fff;background:#ffffff14}
#mpPanel{left:16px;right:auto;top:auto;bottom:clamp(126px,14.5dvh,156px);width:322px;max-width:calc(100vw - 32px);max-height:calc(100dvh - 220px);overflow-y:auto;padding:14px 16px;border-radius:14px;background:#07101cf2;border:1px solid #3c4a63;box-shadow:0 18px 48px #0009;gap:0}
#mpPanel .mpHead2{gap:8px;min-width:0}
#mpRoomCode{font-size:21px;letter-spacing:.13em;line-height:1.2;white-space:nowrap}
#mpCopy,#mpLeave{flex:none;white-space:nowrap;padding:5px 9px;font-size:11px;line-height:1.2}
#mpPanel ul{margin:10px 0 0;display:flex;flex-direction:column;gap:5px}
#mpPanel li{display:grid;grid-template-columns:9px minmax(0,1fr) auto;grid-template-areas:"dot who tail" "dot who rename";gap:2px 8px;align-items:center;padding:7px 9px;margin:0;border-radius:8px;background:#111a29}
#mpPanel li>i{grid-area:dot;width:8px;height:8px}
#mpPanel .mpWho{grid-area:who;min-width:0;display:flex;flex-direction:column;gap:2px}
#mpPanel .mpWho b{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px}
#mpPanel .mpWho .car{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10.5px;color:#8b99b3;font-weight:500}
#mpPanel li>s.rdy,#mpPanel li>s.warn,#mpPanel li>small{grid-area:tail;justify-self:end;align-self:end;margin:0;white-space:nowrap;font-size:10.5px}
#mpPanel li>s.warn{color:#ff9c5a}
#mpPanel #mpRenameBtn{grid-area:rename;justify-self:end;margin:0;padding:2px 7px;font-size:10px;line-height:1.35;white-space:nowrap}
#mpStatusSide{min-height:0;margin-top:8px;line-height:1.45;font-size:11px}
body.mpRoom #mpBar{display:grid;grid-template-columns:1fr;gap:7px;align-items:stretch;width:100%;margin-top:11px;padding-top:11px;border-top:1px solid #ffffff1a}
#mpPanel .mpSeg{display:flex;flex-wrap:wrap;gap:5px;align-items:center;min-width:0}
#mpPanel .mpSeg::before{flex:0 0 34px;color:#7c879c;font-size:11px;font-weight:600}
#mpPanel #mpFmt::before{content:'賽制'}
#mpPanel #mpWx::before{content:'天氣'}
#mpPanel #mpBumpRow::before{content:'碰撞'}
#mpPanel #mpWx{gap:4px}
#mpPanel #mpWx button{padding:3px 5px;font-size:10px}
#mpPanel .mpSeg button{flex:0 1 auto;min-width:0;padding:4px 7px;border-radius:7px;font-size:11px;line-height:1.3;white-space:nowrap;background:#10151f;border:1px solid #2c3648;color:#8793aa;cursor:pointer;gap:3px}
#mpPanel .mpSeg button[aria-pressed=true]{background:#123c33;border-color:#71fce1;color:#bffce9;box-shadow:inset 0 -2px #71fce1}
#mpPanel .mpSeg button[aria-pressed=true]::before{content:'✓ ';color:#71fce1}
#mpPanel .mpSeg button:hover:not(:disabled){border-color:#71fce1}
#mpPanel .mpSeg button:disabled{opacity:.55;cursor:default}
#mpPanel .mpCntLbl{gap:5px;font-size:11.5px;white-space:nowrap}
#mpPanel .mpCntLbl input{width:48px;padding:4px 5px;font-size:11px;border-radius:6px}
#mpToast{top:auto;bottom:160px;transform:translate(-50%,14px)}
#mpToast.on{transform:translate(-50%,0)}
`
document.head.append(Object.assign(document.createElement('style'),{id:'mpStyle',textContent:css}))

// ---------- lobby: pick a role, then the garage itself becomes the room ----------
const box=document.createElement('div')
box.id='mpBox';box.hidden=true
box.innerHTML=`
 <div id="mpCard">
  <button id="mpClose" aria-label="關閉" style="position:absolute;right:14px;top:12px;background:none;border:none;color:#8b99b3;font-size:22px;cursor:pointer;flex:none;padding:4px 8px">×</button>
  <h3>澳門 GT 盃 <b>聯機</b></h3>
  <div class="sub">同朋友較量圈速 · 東望洋 6.120 km</div>
  <label>暱稱</label><input id="mpName" maxlength="10" placeholder="車手">
  <label>我的角色</label>
  <div class="row">
   <button id="mpHostBtn">🏠 我是房主</button>
   <button id="mpGuestBtn">🎮 我是玩家</button>
  </div>
  <div class="row" id="mpJoinRow" hidden>
   <input id="mpCode" maxlength="6" inputmode="numeric" placeholder="房間號碼（6 位數字）" style="letter-spacing:.3em">
   <button id="mpJoin" style="flex:0 0 34%">加入房間</button>
  </div>
  <div id="mpStatusHome"></div>
 </div>`
document.body.append(box)
// In-garage room overlays: room code + roster on the left, settings above the bottom bar.
const bar=document.createElement('div')
bar.id='mpBar';bar.hidden=true
bar.innerHTML=`
 <span class="mpSeg" id="mpFmt"></span>
 <span class="mpSeg" id="mpCnt"></span>
 <span class="mpSeg" id="mpWx"></span>
 <span class="mpSeg" id="mpBumpRow"></span>`
const panel=document.createElement('div')
panel.id='mpPanel';panel.hidden=true
panel.innerHTML=`
 <div class="mpHead2"><b id="mpRoomCode"></b><span style="display:flex;gap:6px;align-items:center"><button id="mpCopy" title="複製邀請連結">📋 複製</button><button id="mpLeave" title="離開房間" style="background:none;border:1px solid #3c4a63;border-radius:7px;color:#93a2ba;cursor:pointer;padding:4px 8px;font-size:11px">離開</button></span></div>
 <ul id="mpList"></ul>
 <div id="mpStatusSide"></div>`
document.body.append(panel)
panel.append(bar)
const codePop=document.createElement('div')
codePop.id='mpCodePop';codePop.hidden=true
codePop.innerHTML=`
 <button class="x" aria-label="關閉">×</button>
 <div class="cap">房間開好了 — 俾呢個號碼朋友：</div>
 <div class="big"></div>
 <button id="mpCodePopCopy">📋 複製邀請連結</button>`
document.body.append(codePop)
const nameModal=document.createElement('div')
nameModal.id='mpNameModal';nameModal.hidden=true
nameModal.innerHTML=`
 <div class="mpModalCard">
  <h3>請確認<b>車手暱稱</b></h3>
  <div class="sub">進入房間必須設定專屬暱稱（不可留空或使用「車手」/「车手」）</div>
  <input id="mpNameConfirmInput" maxlength="10" placeholder="輸入你的暱稱（例如：澳門阿明）">
  <div class="err" id="mpNameErr"></div>
  <div class="row">
   <button class="ghost" id="mpNameLeaveBtn">離開房間</button>
   <button class="gold" id="mpNameConfirmBtn">確認暱稱</button>
  </div>
 </div>`
document.body.append(nameModal)

const confirmModal=document.createElement('div')
confirmModal.id='mpConfirmModal';confirmModal.hidden=true
confirmModal.innerHTML=`
 <div class="mpModalCard">
  <h3>確認<b>開始比賽</b>？</h3>
  <div class="sub" id="mpConfirmSub">所有人已準備就緒，確認後將全員同步倒數發車。</div>
  <div class="mpConfirmBox" id="mpConfirmCfg"></div>
  <ul class="mpConfirmList" id="mpConfirmList"></ul>
  <div class="row">
   <button class="ghost" id="mpConfirmCancel">再等等</button>
   <button class="gold" id="mpConfirmGo">確認發車</button>
  </div>
 </div>`
document.body.append(confirmModal)

let codePopT=null
function showCodePop(code){
 const big=codePop.querySelector('.big');big.textContent=code
 codePop.hidden=false
 clearTimeout(codePopT);codePopT=setTimeout(()=>{codePop.hidden=true},20000)
}
const $m=q=>box.querySelector(q)
const nameInput=$m('#mpName'),codeInput=$m('#mpCode')
try{nameInput.value=sanitizeName(localStorage.getItem('macauMpName')||'')}catch{}
nameInput.onchange=()=>{
 const v=sanitizeName(nameInput.value)
 try{localStorage.setItem('macauMpName',v)}catch{}
}
const myName=()=>{
 const v=sanitizeName(nameInput.value)
 return v||'未命名'
}
const fmt=cfg=>(cfg.mode===1?'正賽 16 圈':'快賽 1 圈')+' · AI×'+(cfg.count!=null?cfg.count:17)+' · '+(cfg.bump?'碰撞':'幽靈車')

function showStatus(msg,err){
 const cls=err?'err':'',text=msg||''
 for(const id of ['#mpStatusHome','#mpStatusSide']){
  const el=document.querySelector(id);if(el){el.className=cls;el.textContent=text}
 }
}
function openNameModal(){
 if(!inRoom())return
 const inp=document.getElementById('mpNameConfirmInput')
 const err=document.getElementById('mpNameErr')
 inp.value=sanitizeName(nameInput.value)
 err.textContent=''
 nameModal.hidden=false
 setTimeout(()=>{try{inp.focus();inp.select()}catch{}},30)
}
function submitNameConfirm(){
 const inp=document.getElementById('mpNameConfirmInput')
 const err=document.getElementById('mpNameErr')
 const raw=inp.value.trim().slice(0,10)
 if(!raw){err.textContent='請輸入車手暱稱（不可留空）';inp.focus();return}
 if(DEFAULT_NAMES.has(raw)){err.textContent='不能以「'+raw+'」作為名稱，請改用其他暱稱';inp.focus();return}
 nameInput.value=raw
 try{localStorage.setItem('macauMpName',raw)}catch{}
 me.named=true
 if(me.ready)me.ready=false
 const room=mp.room
 if(room){
  const p=players.get(room.me)
  if(p){p.name=raw;p.named=true;p.ready=false}
  if(room.host){mqRoomRefresh(room);broadcastPlayers()}
  else toHost({t:'rename',name:raw,named:true,ready:false})
 }
 nameModal.hidden=true
 toast('暱稱已確認：'+raw)
 renderRoom()
}
document.getElementById('mpNameConfirmBtn').onclick=submitNameConfirm
document.getElementById('mpNameConfirmInput').onkeydown=e=>{if(e.key==='Enter')submitNameConfirm()}
document.getElementById('mpNameLeaveBtn').onclick=()=>{nameModal.hidden=true;leaveRoom()}

function allReadyStatus(){
 const guests=[...players.entries()].filter(([,p])=>!p.host)
 const unnamed=[],unready=[]
 for(const [id,p] of players){
  if(!p.named||!isValidName(p.name))unnamed.push(p.name||'未命名')
  else if(!p.host&&!p.ready)unready.push(p.name)
 }
 const readyGuests=guests.filter(([,p])=>p.named&&p.ready).length
 return {
  ok:unnamed.length===0&&unready.length===0,
  unnamed,unready,
  readyGuests,
  totalGuests:guests.length
 }
}
function openStartConfirm(){
 const room=mp.room;if(!room||!room.host)return
 if(!me.named){openNameModal();return}
 const st=allReadyStatus()
 if(!st.ok){
  const parts=[]
  if(st.unnamed.length)parts.push('未改名：'+st.unnamed.join('、'))
  if(st.unready.length)parts.push('未準備：'+st.unready.join('、'))
  const msg='無法開始 — '+parts.join('；')
  toast(msg,3400);showStatus(msg,true)
  return
 }
 document.getElementById('mpConfirmSub').textContent=players.size===1
  ?'目前房間只有你 1 位車手，確定要單人發車嗎？'
  :'全部 '+players.size+' 位車手已改名並準備就緒，確認後全員同步倒數發車。'
 document.getElementById('mpConfirmCfg').textContent='賽事設定：'+fmt(room.cfg)+' · 天氣：'+(skyPresets.find(s=>s.id===room.cfg.weather)?.full||room.cfg.weather)
 document.getElementById('mpConfirmList').innerHTML=[...players.entries()].map(([id,p])=>{
  const e=roster.find(q=>q.number===p.num)
  const car=(e?e.spec.make+' ':'')+number26(p.num)
  return '<li><b>'+esc(p.name)+(p.host?'（房主）':'')+'</b><span>'+esc(car)+' · ✓ 已準備</span></li>'
 }).join('')
 confirmModal.hidden=false
}
document.getElementById('mpConfirmCancel').onclick=()=>{confirmModal.hidden=true}
document.getElementById('mpConfirmGo').onclick=()=>{
 confirmModal.hidden=true
 const st=allReadyStatus()
 if(!st.ok){toast('有車手狀態已變更，請重新確認',3000);renderRoom();return}
 startBroadcast()
}

codePop.querySelector('.x').onclick=()=>{codePop.hidden=true}
codePop.querySelector('#mpCodePopCopy').onclick=()=>{
 if(!mp.room)return
 const link=location.origin+location.pathname+'?room='+mp.room.code
 ;(navigator.clipboard?.writeText(link)||Promise.reject()).then(()=>toast('邀請連結已複製'),()=>showStatus(link))
}
function segRows(el,items,active,enabled,cb){
 el.innerHTML=items.map((t,i)=>'<button data-i="'+i+'" '+(enabled?'':'disabled')+' aria-pressed="'+(i===active)+'">'+esc(t)+'</button>').join('')
 ;[...el.children].forEach((b,i)=>b.onclick=()=>{if(enabled)cb(i)})
}
// Right-side launch button doubles as the guest ready toggle.
function mpLaunchLabel(){
 if(!inRoom()||!inGarage)return
 const btn=$('#launch'),span=$('#launch span');if(!span||!btn)return
 if(isHost()){
  const st=allReadyStatus()
  span.textContent=!me.named?'先確認暱稱':st.totalGuests===0?'開始比賽':st.ok?'開始比賽 ('+st.readyGuests+'/'+st.totalGuests+')':'等待準備 ('+st.readyGuests+'/'+st.totalGuests+')'
  btn.classList.toggle('mpWait',!me.named||!st.ok)
 }else{
  span.textContent=!me.named?'先確認暱稱':(me.ready?'取消準備':'準備')
  btn.classList.toggle('mpWait',!me.named)
 }
}
function syncFormatLock(){
 const f=$('#format');if(!f)return
 f.classList.toggle('mpLock',inRoom()&&!isHost()&&inGarage)
}
function showRoomUI(){
 if(!inGarage)return // during a race the overlays stay hidden
 bar.hidden=panel.hidden=false
 bar.classList.add('on');panel.classList.add('on')
 box.hidden=true
 document.body.classList.add('mpRoom')
 if(bar.parentElement!==panel)panel.append(bar)
 mpLaunchLabel();syncFormatLock()
}
function hideRoomUI(){
 bar.hidden=panel.hidden=true
 bar.classList.remove('on');panel.classList.remove('on')
 document.body.classList.remove('mpRoom')
 syncFormatLock()
}
function openLobby(){
 box.hidden=false
 lockButtons(false)
 showStatus('揀好角色：房主開房，玩家輸入房號加入（進房後須確認暱稱）')
}
function closeDialog(){box.hidden=true}
$m('#mpClose').onclick=closeDialog
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!box.hidden&&state!=='race')closeDialog()},true)
function renderRoom(){
 const room=mp.room
 if(!room){hideRoomUI();document.body.classList.remove('mpRoom');return}
 document.body.classList.toggle('mpRoom',inGarage)
 const hostOpen=room.host
 document.getElementById('mpRoomCode').textContent=room.code
 // roster with name-confirmed & ready badges
 const rows=[...players.entries()].map(([id,p])=>{
  const e=roster.find(q=>q.number===p.num)
  const tail=!p.named?'<s class="warn">未改名</s>':p.host?'<s class="rdy">房主</s>':p.ready?'<s class="rdy">✓ 準備</s>':p.done?'<small>完成</small>':'<small>揀車中</small>'
  const renameBtn=id===room.me?'<button id="mpRenameBtn" title="修改暱稱">改名</button>':''
  return '<li><i></i><div class="mpWho"><b>'+esc(p.name)+(id===room.me?'（你）':'')+'</b><span class="car">'+esc((e?e.spec.make+' ':'')+number26(p.num))+'</span></div>'+renameBtn+tail+'</li>'
 })
 document.getElementById('mpList').innerHTML=rows.join('')
 const rBtn=document.getElementById('mpRenameBtn')
 if(rBtn)rBtn.onclick=()=>openNameModal()
 // host settings strip (guests see values, disabled)
 segRows(document.getElementById('mpFmt'),['快賽','正賽'],room.cfg.mode,hostOpen,i=>{mode=i;options();syncCfg();renderRoom()})
 const cnt=document.getElementById('mpCnt')
 if(hostOpen){
  cnt.innerHTML='<label class="mpCntLbl">AI 車<input id="mpCntI" type="number" min="0" max="17" step="1" value="'+room.cfg.count+'">架</label>'
  document.getElementById('mpCntI').onchange=e=>{
   const n=Math.max(0,Math.min(17,Math.round(Number(e.target.value)||0)))
   e.target.value=n;room.cfg.count=n;syncCfg();renderRoom()
  }
 }else cnt.innerHTML='<label class="mpCntLbl">AI 車<input type="number" value="'+room.cfg.count+'" disabled>架（房主設定）</label>'
 segRows(document.getElementById('mpWx'),skyPresets.map(s=>s.full),skyPresets.findIndex(s=>s.id===room.cfg.weather),hostOpen,i=>{setGuiaWeather(skyPresets[i].id);syncCfg();renderRoom()})
 segRows(document.getElementById('mpBumpRow'),['幽靈','碰撞'],room.cfg.bump?1:0,hostOpen,i=>{room.cfg.bump=i===1;syncCfg();renderRoom()})
 showRoomUI()
 const st=allReadyStatus()
 if(!me.named)showStatus('請先確認專屬暱稱（不能為「車手」）',true)
 else if(!hostOpen)showStatus(me.ready?'已準備，等房主確認發車…':'揀好車之後按右下角「準備」')
 else if(racing())showStatus('比賽進行中')
 else if(!st.ok){
  const need=[]
  if(st.unnamed.length)need.push('未改名:'+st.unnamed.join('、'))
  if(st.unready.length)need.push('未準備:'+st.unready.join('、'))
  showStatus('等待全體就緒（'+need.join(' · ')+'）')
 }else showStatus(st.totalGuests===0?'設定完成，可按右下角「開始比賽」':'全員已準備（'+st.readyGuests+'/'+st.totalGuests+'）· 按右下角開始')
}
$m('#mpHostBtn').onclick=()=>{nameInput.onchange();createRoom()}
$m('#mpGuestBtn').onclick=()=>{$m('#mpJoinRow').hidden=false;$m('#mpHostBtn').disabled=$m('#mpGuestBtn').disabled=true;showStatus('輸入房主俾你嘅 6 位數字房號')}
document.getElementById('mpJoin') // joined via panel bindings below
const joinBtn=document.getElementById('mpJoin')
joinBtn.onclick=()=>{
 const code=codeInput.value.trim()
 if(!/^[0-9]{4,8}$/.test(code))return showStatus('請輸入 6 位數字房間號碼',true)
 joinRoom(code)
}
codeInput.onkeydown=e=>{if(e.key==='Enter')joinBtn.click()}
document.getElementById('mpCopy').onclick=()=>{
 if(!mp.room)return
 const link=location.origin+location.pathname+'?room='+mp.room.code
 ;(navigator.clipboard?.writeText(link)||Promise.reject()).then(()=>toast('邀請連結已複製'),()=>showStatus(link))
}
document.getElementById('mpLeave').onclick=leaveRoom

// garage entry buttons: quality cycle + multiplayer
function garageButton(){
 const host=$('#garageActions')||document.querySelector('#garage')
 if(!host)return
 const s=document.createElement('button')
 s.id='mpSetBtn';s.textContent='⚙ 設置';s.onclick=()=>openSettings()
 host.append(s)
 const btn=document.createElement('button')
 btn.id='mpOpen';btn.textContent='🌐 聯機';btn.onclick=()=>openLobby()
 host.append(btn)
}
garageButton()
setQuality(qLevel,true)
const setBox=document.createElement('div')
setBox.id='mpSet';setBox.hidden=true
setBox.innerHTML=`
 <div id="mpSetCard">
  <button id="mpSetX" aria-label="關閉" style="position:absolute;right:12px;top:10px;background:none;border:none;color:#8b99b3;font-size:20px;cursor:pointer">×</button>
  <h3>設置</h3>
  <label>畫質</label><div id="mpSetQ" class="mpSeg"></div>
  <label>按鍵 — 點一下再按新按鍵（Esc 取消）</label>
  <div class="keyRow"><span>切換車內／車外視角</span><button id="mpKView"></button></div>
  <div class="keyRow"><span>計分表（按住）</span><button id="mpKBoard"></button></div>
  <div class="keyRow"><span>車內後視鏡</span><button id="mpKMirror"></button></div>
  <div class="keyRow"><span>暫停</span><b>Esc / P（固定）</b></div>
  <div class="keyRow"><span>倒車</span><b>Q（固定）</b></div>
  <div class="keyRow"><span>ERS 能量</span><b>Space（固定）</b></div>
  <div id="mpSetHint"></div>
 </div>`
document.body.append(setBox)
function renderSet(){
 segRows(document.getElementById('mpSetQ'),['低','中','高'],['low','med','high'].indexOf(qLevel),true,i=>{setQuality(['low','med','high'][i])})
 document.getElementById('mpKView').textContent=keyLabel(__keys.view)
 document.getElementById('mpKBoard').textContent=keyLabel(__keys.board)
 document.getElementById('mpKMirror').textContent=keyLabel(__keys.mirror)
}
function openSettings(){
 renderSet()
 document.getElementById('mpSetHint').textContent=''
 setBox.hidden=false
}
document.getElementById('mpSetX').onclick=()=>{setBox.hidden=true}
let capturing=null
document.getElementById('mpKView').onclick=()=>{capturing='view';document.getElementById('mpSetHint').textContent='按新按鍵切換視角…'}
document.getElementById('mpKBoard').onclick=()=>{capturing='board';document.getElementById('mpSetHint').textContent='按新按鍵開關計分表…'}
document.getElementById('mpKMirror').onclick=()=>{capturing='mirror';document.getElementById('mpSetHint').textContent='按新按鍵開關後視鏡…'}
window.addEventListener('keydown',e=>{
 if(!capturing)return
 e.preventDefault();e.stopImmediatePropagation()
 if(e.code!=='Escape'){
  __keys[capturing]=e.code
  for(const k of Object.keys(__keys))if(k!==capturing&&__keys[k]===e.code)__keys[k]=null
  try{localStorage.setItem('macau26keys',JSON.stringify(__keys))}catch(err){}
  try{window.__mpKeys=__keys}catch(err){}
 }
 document.getElementById('mpSetHint').textContent=''
 capturing=null;renderSet()
},true)
// The game's adaptive resolution may raise renderWidth above the cap; clamp it.
const origAdapt=adapt
adapt=dt=>{origAdapt(dt);const cap=Q_CAP[qLevel]||1280;if(typeof renderWidth==='number'&&renderWidth>cap){renderWidth=cap;gl.setSize(cap,cap*9/16,false)}}

// Cockpit <-> exterior toggle on the configurable view key (guia dispatches here).
window.mpViewToggle=()=>{if(state!=='race')return swap();setRaceView(view===3?0:3)}

// ---------- keys: ESC pauses (or leaves the lobby page), Tab shows standings ----------
let boardOn=false
window.addEventListener('keydown',e=>{
 if(e.code===__keys.board&&!e.repeat&&state==='race'&&!inGarage){e.preventDefault();boardOn=true}
 else if(e.key==='Escape'&&!e.repeat){
  if(state==='race')pause()
  else if(!box.hidden)closeDialog()
 }
},true)
window.addEventListener('keyup',e=>{if(e.code===__keys.board)boardOn=false},true)

// ---------- networking (MQTT relay through EMQX's public broker) ----------
function loadMqtt(tryIdx=0){
 if(window.mqtt)return Promise.resolve(window.mqtt)
 if(tryIdx>=MQ_CDNS.length)return Promise.reject(Error('所有 CDN 都載入唔到 MQTT 函式庫'))
 return new Promise((ok,no)=>{
  const s=document.createElement('script')
  s.src=MQ_CDNS[tryIdx]
  const bail=setTimeout(()=>{try{s.remove()}catch(e){}no(Error('逾時：'+MQ_CDNS[tryIdx]))},12000)
  s.onload=()=>{clearTimeout(bail);window.mqtt?ok(window.mqtt):no(Error('MQTT 載入失敗'))}
  s.onerror=()=>{clearTimeout(bail);no(Error('CDN 載入失敗'))}
  document.head.append(s)
 }).catch(err=>loadMqtt(tryIdx+1))
}
const genCode=()=>Array.from({length:6},()=>CODE_CHARS[Math.random()*CODE_CHARS.length|0]).join('')
const newId=()=>Date.now().toString(36)+Math.random().toString(16).slice(2,8)
let mqSeq=0
function mqOpen(room,urls){
 urls=urls&&urls.length?urls.slice():MQ_URLS.slice()
 const url=urls.shift()
 return new Promise((ok,no)=>{
  const client=window.mqtt.connect(url,{
   clientId:'mgp26_'+room.me+'_'+(mqSeq++),
   keepalive:30,clean:true,reconnectPeriod:2500,connectTimeout:9000
  })
  room.mq=client
  let settled=false
  const done=fn=>{if(!settled){settled=true;fn()}}
  client.on('connect',()=>{
   room.reconnects=0
   client.subscribe(T_PREFIX+room.code+'/#')
   done(()=>ok(client))
   if(room.host)mqRoomRefresh(room) // re-arm the retained snapshot (covers broker restarts)
   else toHost({t:'hi',name:myName(),num:choice.number,named:me.named,ready:me.ready})
  })
  client.on('message',(topic,payload)=>{
   if(mp.room!==room)return
   const pre=T_PREFIX+room.code+'/'
   if(!topic.startsWith(pre))return
   let msg;try{msg=JSON.parse(payload.toString())}catch(e){return}
   if(!msg||!msg.t||msg.id===room.me)return
   if(room.host){const p=players.get(msg.id);if(p)p.seen=now()}
   if(msg.host)room.lastHost=now()
   if(msg.to&&msg.to!==room.me)return
   if(room.host)hostOnMsg(msg);else guestOnMsg(msg)
  })
  client.on('reconnect',()=>{
   if(mp.room!==room)return
   if(!room.host)showStatus('訊號重連中…')
   // A broker that keeps refusing us mid-session gets dropped for the next one.
   room.reconnects=(room.reconnects||0)+1
   if(room.reconnects>=4&&urls.length){
    room.reconnects=0
    try{client.end(true)}catch(e){}
    mqOpen(room,urls).catch(()=>{})
   }
  })
  client.on('offline',()=>{if(mp.room===room&&!room.host)showStatus('訊號服務暫斷，自動重連中…')})
  client.on('error',err=>done(()=>failover(err)))
  setTimeout(()=>done(()=>failover(Error('連接超時：'+url))),12000)
  function failover(err){
   if(settled)return;settled=true
   try{client.end(true)}catch(e){}
   if(urls.length)mqOpen(room,urls).then(ok,no)
   else no(err||Error('所有 MQTT 伺服器都連不上'))
  }
 })
}
const pub=(tail,msg,retain,qos=0)=>{
 const r=mp.room;if(!r||!r.mq)return
 try{r.mq.publish(T_PREFIX+r.code+'/'+tail,msg===''?'':JSON.stringify(msg),{qos,retain:!!retain})}catch(e){}
}
const pubLobby=(msg,retain,qos=0)=>{const r=mp.room;if(!r)return;msg.id=r.me;pub('lobby',msg,retain,qos)}
const pubData=msg=>pub('relay/'+(mp.room?mp.room.me:'x'),msg)
function broadcast(msg,qos=0){pubLobby(msg,false,qos)}
function toHost(msg,qos=0){const r=mp.room;if(r)pubLobby(Object.assign({to:r.hostId},msg),false,qos)}
// Retained room snapshot: joining shows the lobby even before any handshake.
function mqRoomRefresh(room){
 if(!room||!room.host)return
 room.rosterAt=now()
 pubLobby({t:'room',code:room.code,cfg:room.cfg,order:room.order,list:playersSnapshot(),host:room.me},true)
}
function hostWatch(room){
 room.hbTimer=setInterval(()=>{
  if(mp.room!==room)return
  pubLobby({t:'hb',host:true})
  const nowT=now()
  for(const [id,p] of players)if(!p.host&&(!p.seen||nowT-p.seen>GUEST_TTL))hostDrop(id,true)
  if(room.rosterAt&&nowT-room.rosterAt>ROSTER_MS)mqRoomRefresh(room)
 },HB_MS)
}
function guestWatch(room){
 room.hostWatch=setInterval(()=>{
  if(mp.room!==room)return
  // Piggyback a timestamp ping; the host echoes it for clock offset sampling.
  pubLobby({t:'hb',ping:now()})
  if(now()-room.lastHost>HOST_TTL){
   // Clear the orphaned retained snapshot so nobody else joins a dead room.
   try{room.mq.publish(T_PREFIX+room.code+'/lobby','',{retain:true})}catch(e){}
   teardown();toast('同房主失去聯絡，房間已解散');closeDialog()
  }
 },HB_MS)
}
function createRoom(){
 showStatus('連接 MQTT 伺服器…')
 lockButtons(true)
 loadMqtt().then(()=>{
  me.named=false;me.ready=false;me.done=false;me.time=null
  const room=mp.room={code:genCode(),host:true,me:newId(),hostId:null,order:[],lastHost:now(),
   cfg:{count:17,bump:true,mode,weather:guiaWeather.id}}
  room.hostId=room.me
  players.clear()
  players.set(room.me,{name:myName(),named:false,ready:false,num:choice.number,host:true,latest:null,buf:[],done:false,time:null,seen:now()})
  room.order=[room.me]
  return mqOpen(room).then(()=>{
   lockButtons(false);showStatus('房間已開 · 請先確認車手暱稱')
   mqRoomRefresh(room)
   hostWatch(room)
   renderRoom()
   openNameModal()
  })
 }).catch(e=>failRoom(e.message))
}
function hostDrop(id,timedOut){
 const room=mp.room;if(!room||!players.has(id))return
 const p=players.get(id)
 players.delete(id)
 const i=room.order.indexOf(id);if(i>-1)room.order.splice(i,1)
 if(p&&p.group)scene.remove(p.group)
 mqRoomRefresh(room)
 broadcast({t:'bye',id})
 toast((p?p.name:'車手')+(timedOut?' 失咗聯':' 離開咗房間'))
 renderRoom()
}
function joinRoom(code){
 showStatus('連接 MQTT 伺服器…')
 lockButtons(true)
 loadMqtt().then(()=>{
  me.named=false;me.ready=false;me.done=false;me.time=null
  const room=mp.room={code,host:false,me:newId(),hostId:null,order:[],cfg:null,lastHost:now()}
  return mqOpen(room).then(()=>{
   room.stall=setTimeout(()=>{
    if(mp.room===room&&!room.cfg)
     failRoom('25 秒都未搵到房間 '+code+'。可能房號打錯，或者房主已離開遊戲頁面 — 請房主開返房間，或重新出邀請連結再試。')
   },25000)
   guestWatch(room)
   toHost({t:'hi',name:myName(),num:choice.number,named:false,ready:false})
  })
 }).catch(e=>failRoom(e.message))
}
function failRoom(msg){
 lockButtons(false);showStatus(msg,true)
 if(mp.room){
  const r=mp.room
  for(const p of players.values())if(p.group)scene.remove(p.group)
  try{if(r.stall)clearTimeout(r.stall)}catch{}
  try{if(r.hbTimer)clearInterval(r.hbTimer)}catch{}
  try{if(r.hostWatch)clearInterval(r.hostWatch)}catch{}
  try{r.mq.end(true)}catch{}
  players.clear();mp.room=null;mp.live=false
 }
}
function lockButtons(on){
 for(const id of ['#mpHostBtn','#mpGuestBtn','#mpJoin']){const b=$m(id);if(b)b.disabled=on}
}
function leaveRoom(){
 const hadRoom=inRoom()
 teardown()
 if(hadRoom){toast('已離開房間');closeDialog()}
}
function teardown(){
 const room=mp.room
 nameModal.hidden=true;confirmModal.hidden=true
 if(room){
  if(room.stall)clearTimeout(room.stall)
  if(room.hbTimer)clearInterval(room.hbTimer)
  if(room.hostWatch)clearInterval(room.hostWatch)
  if(room.startRetry)clearInterval(room.startRetry)
  if(room.mq){
   if(room.host){try{room.mq.publish(T_PREFIX+room.code+'/lobby','',{retain:true})}catch(e){}try{pubLobby({t:'closed'})}catch(e){}}
   else{try{pubLobby({t:'bye'})}catch(e){}}
   try{room.mq.end(true)}catch{}
  }
 }
 for(const p of players.values())if(p.group)scene.remove(p.group)
 players.clear();mp.room=null;mp.live=false
 me.named=false;me.ready=false
}
addEventListener('beforeunload',()=>{
 const r=mp.room;if(!r||!r.mq)return
 if(r.host){try{r.mq.publish(T_PREFIX+r.code+'/lobby','',{retain:true})}catch(e){}}
 else{try{r.mq.publish(T_PREFIX+r.code+'/lobby',JSON.stringify({t:'bye',id:r.me}),{qos:0})}catch(e){}}
})

// ---------- host message handling ----------
function hostOnMsg(msg){
 const room=mp.room;if(!room)return
 const id=msg.id
 switch(msg.t){
  case 'hi':{
   if(players.size>=MAX_PLAYERS){pubLobby(Object.assign({t:'full',to:id}));return}
   const isNew=!players.has(id)
   const p=players.get(id)||{latest:null,buf:[],group:null,gnum:0,sprite:null,done:false,time:null,ready:false,named:false}
   const rawName=String(msg.name||'').trim().slice(0,10)
   p.named=!!msg.named&&isValidName(rawName)
   p.name=p.named?rawName:(rawName&&!DEFAULT_NAMES.has(rawName)?rawName:'未命名')
   p.ready=p.named&&!!msg.ready
   p.num=Number(msg.num)||choice.number;p.host=false;p.seen=now()
   players.set(id,p)
   if(!room.order.includes(id))room.order.push(id)
   mqRoomRefresh(room)
   if(isNew)toast((p.named?p.name:'新車手')+' 加入咗房間')
   renderRoom()
   break}
  case 'rename':{
   const p=players.get(id);if(!p)break
   const rawName=String(msg.name||'').trim().slice(0,10)
   if(!isValidName(rawName))break
   p.name=rawName;p.named=true;p.ready=!!msg.ready;p.seen=now()
   mqRoomRefresh(room);broadcastPlayers();renderRoom()
   break}
  case 'st':
   applyState(msg);break
  case 'car':{
   const p=players.get(id);if(!p)break
   const nextNum=Number(msg.num)||p.num
   if(nextNum!==p.num)p.ready=false
   p.num=nextNum;p.seen=now()
   mqRoomRefresh(room)
   if(p.group&&p.gnum!==p.num){scene.remove(p.group);p.group=null}
   renderRoom();break}
  case 'ready':{
   const p=players.get(id);if(!p)break
   if(!p.named||!isValidName(p.name))p.ready=false
   else p.ready=!!msg.v
   broadcastPlayers();renderRoom();break}
  case 'start_ack':{
   if(room.startAcks&&msg.raceId===room.activeRaceId)room.startAcks.add(id)
   break}
  case 'hb':if(msg.ping!=null)pubLobby(Object.assign({t:'pong',to:id,t0:msg.ping,th:now()}));break
  case 'done':{const p=players.get(id);if(p){p.done=true;p.time=msg.time}
   mp.room.raceOver=true
   toast(msg.name+' 完成 '+timeStr(msg.time));break}
  case 'bye':hostDrop(id);break
 }
}
function applyBye(msg){
 const p=players.get(msg.id)
 if(p){players.delete(msg.id);if(p.group)scene.remove(p.group)}
 const i=mp.room.order.indexOf(msg.id);if(i>-1)mp.room.order.splice(i,1)
 if(msg.id!==mp.room.hostId)toast(p?p.name+' 離開咗房間':'')
 else{teardown();toast('房主離開，房間已解散');closeDialog();return}
 renderRoom()
}

// ---------- guest message handling ----------
function guestOnMsg(msg){
 const room=mp.room;if(!room)return
 switch(msg.t){
  case 'room':{
   room.cfg=msg.cfg;room.order=(msg.order||[]).slice()
   room.hostId=msg.host||room.hostId
   room.lastHost=now()
   if(room.stall)clearTimeout(room.stall)
   for(const q of msg.list||[]){
    const p=players.get(q.id)||{latest:null,buf:[],group:null,gnum:0,sprite:null}
    Object.assign(p,{name:q.name,named:!!q.named,num:q.num,host:q.host,done:q.done,time:q.time,ready:!!q.ready})
    players.set(q.id,p)
   }
   for(const id of [...players.keys()])if(!(msg.list||[]).some(q=>q.id===id)){const p=players.get(id);if(p&&p.group)scene.remove(p.group);players.delete(id)}
   if(msg.cfg.weather&&msg.cfg.weather!==guiaWeather.id)setGuiaWeather(msg.cfg.weather)
   mode=msg.cfg.mode;options()
   lockButtons(false);showStatus(me.named?'已加入房間 '+room.code:'已加入房間 '+room.code+' · 請先確認暱稱',!me.named)
   // Retained snapshots keep flowing: re-handshake until the host lists us.
   if(!(msg.list||[]).some(q=>q.id===room.me))toHost({t:'hi',name:myName(),num:choice.number,named:me.named,ready:me.ready})
   // Rapid clock sampling right after joining, so a quick start is still aligned.
   for(const wait of [0,700,1400])setTimeout(()=>{if(mp.room===room)pubLobby({t:'hb',ping:now()})},wait)
   renderRoom()
   if(!me.named&&nameModal.hidden&&inGarage)openNameModal()
   break}
  case 'players':{
   room.order=(msg.order||[]).slice()
   room.lastHost=now()
   for(const q of msg.list||[]){
    const p=players.get(q.id)||{latest:null,buf:[],group:null,gnum:0,sprite:null}
    Object.assign(p,{name:q.name,named:!!q.named,num:q.num,host:q.host,done:q.done,time:q.time,ready:!!q.ready})
    players.set(q.id,p)
    if(p.group&&p.gnum!==q.num){scene.remove(p.group);p.group=null}
   }
   for(const id of [...players.keys()])if(!(msg.list||[]).some(q=>q.id===id)){const p=players.get(id);if(p&&p.group)scene.remove(p.group);players.delete(id)}
   renderRoom();break}
  case 'cfg':{
   room.cfg=msg.cfg
   room.lastHost=now()
   if(msg.cfg.weather&&msg.cfg.weather!==guiaWeather.id)setGuiaWeather(msg.cfg.weather)
   mode=msg.cfg.mode;options()
   renderRoom();break}
  case 'st':applyState(msg);break
  case 'pong':{
   const rtt=now()-msg.t0,off=msg.th-(msg.t0+rtt/2)
   // Keep the lowest-RTT sample; it carries the least travel noise.
   if(rtt<1500&&(!room.clock||rtt<room.clock.rtt))room.clock={off,rtt}
   applyStart()
   break}
  case 'start':scheduleStart(msg);break
  case 'done':{
   const p=players.get(msg.id)
   if(p){p.done=true;p.time=msg.time}
   room.raceOver=true
   toast(msg.name+' 完成 '+timeStr(msg.time));break}
  case 'bye':applyBye(msg);break
  case 'closed':teardown();toast('房主已解散房間');closeDialog();break
  case 'full':failRoom('房間已滿（上限 '+MAX_PLAYERS+' 人）');break
 }
}

// ---------- shared sends ----------
// The start message names a host-clock lights-out moment. Guests translate it
// through their measured clock offset; if no offset is known yet we give the
// next pong up to 700ms to land — applying late is fine, the formula
// absorbs the wait because the target moment is absolute.
function scheduleStart(msg){
 const room=mp.room;if(!room)return
 if(msg.raceId&&room.startedRaceId===msg.raceId)return
 if(msg.raceId){
  room.startedRaceId=msg.raceId
  toHost({t:'start_ack',raceId:msg.raceId},1)
 }
 room.pending={cfg:msg.cfg,tGo:msg.tGo}
 if(!room.clock&&!room.pingSent){room.pingSent=now();pubLobby({t:'hb',ping:now()})}
 applyStart()
 setTimeout(()=>applyStart(),750)
}
function applyStart(){
 const room=mp.room;if(!room||!room.pending)return
 if(!room.clock&&room.pingSent&&now()-room.pingSent<700)return
 const off=room.clock?room.clock.off:0
 const delay=Math.max(.3,Math.min(6,(room.pending.tGo-(now()+off))/1000))
 const cfg=room.pending.cfg
 room.pending=null;room.pingSent=0
 startMpRace(cfg,delay)
}
function playersSnapshot(){
 return [...players.entries()].map(([pid,q])=>({id:pid,name:q.name,named:!!q.named,num:q.num,host:q.host,done:q.done,time:q.time,ready:!!q.ready}))
}
function broadcastPlayers(except){const room=mp.room;if(room)broadcast({t:'players',order:room.order,list:playersSnapshot()},except)}
function syncCfg(){
 const room=mp.room;if(!room||!room.host)return
 room.cfg.mode=mode;room.cfg.weather=guiaWeather.id
 broadcast({t:'cfg',cfg:room.cfg})
}
function startBroadcast(){
 const room=mp.room;if(!room||!room.host)return
 room.cfg.mode=mode;room.cfg.weather=guiaWeather.id
 const raceId=newId(),tGo=now()+3400
 room.activeRaceId=raceId
 room.startAcks=new Set([room.me])
 if(room.startRetry)clearInterval(room.startRetry)
 const payload={t:'start',raceId,cfg:room.cfg,tGo}
 pubLobby(payload,false,1)
 let tries=0
 room.startRetry=setInterval(()=>{
  if(mp.room!==room||room.activeRaceId!==raceId||++tries>3){
   clearInterval(room.startRetry);room.startRetry=null;return
  }
  const pendingGuests=[...players.keys()].filter(id=>id!==room.me&&!room.startAcks.has(id))
  if(!pendingGuests.length){clearInterval(room.startRetry);room.startRetry=null;return}
  for(const gid of pendingGuests)pubLobby(Object.assign({to:gid},payload),false,1)
 },400)
 startMpRace(room.cfg,3.4)
}

// ---------- race lifecycle ----------
function gridSlot(i,total,cal=0){ // mirrors gridRace(): slot 0 is pole, total = full field size
 const row=total-i-1
 const z=stationAt(-3.6-8*(row-1)-cal-.085)
 return {z,x:(row%2?3.06:-3.06)/lane(z)}
}
function startMpRace(cfg,delaySec){
 const room=mp.room;if(!room)return
 room.cfg=cfg||room.cfg
 room.raceOver=false
 me.done=false;me.time=null
 if(room.cfg.weather&&room.cfg.weather!==guiaWeather.id)setGuiaWeather(room.cfg.weather)
 mode=room.cfg.mode;solo=false
 coach73.clear();probeMix.value=0
 inGarage=false;drag=null
 document.body.classList.remove('inpits');$('#garage').hidden=true
 hideRoomUI();restoreRenderSize()
 lapIndex=0;lapTotal=mode===1?16:1
 reset();clearTrails();resetClock()
 const order=room.order,meIdx=order.indexOf(room.me)
 const pool=fleet.filter(q=>q!==displayCar)
 const count=Math.max(0,Math.min(17,room.cfg.count|0))
 const total=order.length+count
 // Rebuild remote groups (livery may have changed in the garage).
 for(const p of players.values())if(p.group){scene.remove(p.group);p.group=null}
 cars=[displayCar,...pool.slice(0,count)]
 for(const q of cars)scene.add(q)
 bots=cars.slice(1).map((q,k)=>{ // bots fill the front of the grid, humans the rear blocks
  const g=gridSlot(k,total,calibration[q.entry.spec.id][3])
  return {z:g.z,x:g.x,v:0,s:64+k*.59,top:q.entry.spec}
 })
 // My grid slot: humans stacked at the rear, host first then join order.
 const mine=gridSlot(total-order.length+meIdx,total)
 d=mine.z
 spawnVehicle()
 x=mine.x
 phys=newCar(0);v=0;recovery=0;resetStartingGrid()
 // Schedule the lights-out to land on the shared start moment, not "whenever
 // this client happened to receive the start message".
 if(delaySec!=null)startLights=Math.max(48,Math.min(1440,Math.round(delaySec*240)))
 // A fresh grid clears the ready flags.
 me.ready=false
 for(const p of players.values())p.ready=false
 // Remote cars: dedicated groups so bot meshes stay untouched.
 const t0=now()
 for(const [id,p] of players){
  if(id===room.me)continue
  const entry=roster.find(q=>q.number===p.num)||roster[0]
  if(!p.group){p.group=racer(entry);p.gnum=p.num;p.group.add(tagSprite(p.name,entry))}
  p.group.visible=false
  scene.add(p.group)
  const g=gridSlot(total-order.length+order.indexOf(id),total)
  p.latest={d:g.z,x:g.x,h:angle(g.z),u:0,b:0,r:0,lap:0,rt:t0}
  p.buf=[Object.assign({},p.latest)]
  p.done=false;p.time=null;p.gapT=0
 }
 rank=total
 state='race';menu.hidden=true;$('#pause').textContent='暫停 P'
 enableMotor();syncScore(true)
 mp.live=true;lastSent=0;lapSent=0
 renderRoom()
}
function tagSprite(name,entry){
 const cv=document.createElement('canvas');cv.width=256;cv.height=64
 const g=cv.getContext('2d')
 g.fillStyle='#080d18c8'
 g.beginPath();g.roundRect?g.roundRect(4,6,248,50,12):g.rect(4,6,248,50);g.fill()
 g.strokeStyle='#71fce1';g.lineWidth=2.5;g.stroke()
 g.font='bold 27px Arial,"Microsoft JhengHei",sans-serif';g.textAlign='center';g.textBaseline='middle'
 g.fillStyle='#ffffff';g.fillText(name+' · '+number26(entry.number),128,32,230)
 const tex=new T.CanvasTexture(cv)
 const sp=new T.Sprite(new T.SpriteMaterial({map:tex,depthWrite:false,transparent:true}))
 sp.scale.set(3.4,.85,1);sp.position.set(0,1.62,0)
 return sp
}

// ---------- state sync ----------
let lastSent=0,lapSent=0
function sendState(force){
 const tnow=now()
 if(!force&&tnow-lastSent<SEND_MS)return
 lastSent=tnow
 const msg={t:'st',id:meId(),s:[d.toFixed(2),x.toFixed(3),heading.toFixed(4),phys.u.toFixed(2),
  phys.brake.toFixed(2),phys.reverse?1:0,boosting?1:0,lapIndex,Math.round(tnow)]}
 pubData(msg)
}
function applyState(msg){
 const p=players.get(msg.id)
 if(!p||!msg.s)return
 const s=msg.s,arrival=now(),ts=+s[8]||0
 let rt=arrival
 if(p.lastTs&&ts>p.lastTs&&p.latest){
  const dtSender=ts-p.lastTs
  const est=p.latest.rt+dtSender
  rt=Math.max(p.latest.rt+8,est*.85+arrival*.15)
  if(Math.abs(rt-arrival)>180)rt=arrival
 }
 p.lastTs=ts
 p.latest={d:+s[0],x:+s[1],h:+s[2],u:+s[3],b:+s[4],r:s[5],boost:s[6],lap:s[7],rt}
 p.buf.push(p.latest)
 if(p.buf.length>48)p.buf.splice(0,p.buf.length-48)
}
// Render time -> interpolated track state (wrap-aware).
function interpolate(p){
 const buf=p.buf,n=buf.length
 if(!n)return null
 const target=now()-RENDER_DELAY
 if(n<2||target>=buf[n-1].rt){
  const last=buf[n-1],age=(target-last.rt)/1000
  if(age>0){
   if(age>EXTRAPOLATE)return {d:last.d,x:last.x,h:last.h,u:last.u,b:last.b,r:last.r,boost:last.boost,lap:last.lap,stale:age>.55}
   const slip=sin(last.h-angle(last.d))*last.u*age/Math.max(1,lane(last.d))
   return {d:last.d+last.u*age*TICKS_PER_M,x:clamp(last.x+slip,-1,1),h:last.h,u:last.u,b:last.b,r:last.r,boost:last.boost,lap:last.lap,stale:false}
  }
  return {d:last.d,x:last.x,h:last.h,u:last.u,b:last.b,r:last.r,boost:last.boost,lap:last.lap,stale:false}
 }
 let i=n-2
 while(i>0&&buf[i].rt>target)i--
 const a=buf[i],b=buf[i+1],f=clamp((target-a.rt)/Math.max(1,b.rt-a.rt),0,1)
 return {
  d:a.d+nearGap(b.d-a.d)*f,
  x:a.x+(b.x-a.x)*f,
  h:a.h+diff(b.h-a.h)*f,
  u:a.u+(b.u-a.u)*f,
  b:a.b+(b.b-a.b)*f,
  r:b.r,boost:b.boost,lap:b.lap,stale:false
 }
}

// ---------- remote car placement (inside the WebGL render) ----------
function placeRemotes(){
 if(!racing()||inGarage)return
 const room=mp.room
 for(const [id,p] of players){
  if(id===room.me||!p.group)continue
  const s=interpolate(p)
  p.interp=s
  if(!s){p.group.visible=false;continue}
  const z=s.d,x=s.x,gap=nearGap(z-d)
  p.group.visible=gap<212&&gap>-(view===3?104:130)
  if(!p.group.visible)continue
  const slope=roadPlane(z,x*lane(z)).slope,rel=s.h-angle(z)
  const pitch=Math.atan(slope*cos(rel)),gradeRoll=Math.atan(-slope*sin(rel)*cos(pitch))
  p.group.position.copy(point(z,x*lane(z),.012))
  p.group.rotation.set(pitch,-s.h,gradeRoll,'YXZ')
  const steer=clamp(Math.atan(axle*curvature[idx(z)])+diff(s.h-angle(z))*.45,-.55,.55)
  rollCar(p.group,steer,metresAt(z)/R,false,0,0,0)
  coach73.present(p.group,1,{x},z)
  p.group.brakes.color.setHex(s.b>.05?0xff7870:0xe90e27)
  p.group.reverseLight.color.set(s.r?0xf4fcff:0x252629)
 }
}

// ---------- human-vs-human contact (local side only, like contactBot) ----------
function humanCollisions(){
 const room=mp.room;if(!room||!room.cfg.bump||startLights||launchPending||recovery>0)return
 const clearance=4.6,latLimit=2.05
 const bound=(half(d)-.5)/lane(d) /* 0.5m wall safety margin */
 for(const [id,p] of players){
  if(id===room.me||p.done)continue
  const s=p.interp
  if(!s||s.stale||now()-p.latest.rt>600)continue
  const gap=nearGap(s.d-d),sep=(x-s.x)*lane(d)
  if(Math.abs(gap)>=clearance||Math.abs(sep)>=latLimit)continue
  const rel=heading-angle(d),co=cos(rel),si=sin(rel),pp=phys
  let ahead=pp.u*co-pp.w*si,across=pp.u*si+pp.w*co
  const theirs=s.u*cos(diff(s.h-heading))
  if(Math.abs(gap)>clearance-.85){
   if(gap>0){ // my nose into their tail
    const closing=ahead-theirs
    if(closing>0){
     ahead-=.6*closing
     if(closing>2.4){
      hit=Math.max(hit,clamp(.32+closing*.14,.32,.92))
      if(typeof impactTone==='function')impactTone(clamp(closing*.15,.07,1),{front:1,kind:'car'})
     }
    }
    d=Math.min(d,d+gap-clearance)
   }else{ // their nose into my tail: I get shoved forward
    const closing=theirs-ahead
    if(closing>.3){
     ahead+=.48*closing
     if(closing>2.6){
      hit=Math.max(hit,clamp(.28+closing*.12,.28,.8))
      if(typeof impactTone==='function')impactTone(clamp(closing*.12,.07,.85),{front:-1,kind:'car'})
     }
    }
    d=Math.max(d,d+gap+clearance)
   }
  }else if(Math.abs(sep)<latLimit){ // side-by-side contact: lateral push only
   const sign=Math.sign(sep)||1
   x=clamp(s.x+sign*latLimit/lane(d),-bound,bound)
   if(across*sign<0){
    if(Math.abs(across)>.92){
     hit=Math.max(hit,clamp(.28+Math.abs(across)*.28,.28,.88))
     if(typeof impactTone==='function')impactTone(clamp(Math.abs(across)*.18,.07,.9),{side:sign,kind:'car'})
    }
    pp.r+=clamp(-across*gap*.035,-.28,.28);across*=-.12
   }
  }
  pp.u=ahead*co+across*si;pp.w=-ahead*si+across*co
 }
}

// ---------- rank including humans ----------
function overrideRank(){
 const room=mp.room;if(!room)return
 const my=lapIndex*L+d
 let r=1
 for(const b of bots)if(b.z>d)r++
 for(const [id,p] of players){
  if(id===room.me||!p.latest)continue
  if(p.latest.lap*L+p.latest.d>my)r++
 }
 rank=r
}

// ---------- tick hook ----------
function afterTick(before){
 if(!racing())return
 if(before!=='done'&&state==='done'&&!me.done){
  me.done=true;me.time=t;mp.room.raceOver=true
  const msg={t:'done',id:meId(),time:t,name:myName()}
  if(isHost())broadcast(msg);else toHost(msg)
 }
 if(state==='done')return
 overrideRank()
 humanCollisions()
 if(lapIndex!==lapSent){lapSent=lapIndex;sendState(true)}else sendState()
}

// ---------- HUD overlay (rank vs field size, minimap dots) ----------
function overlay(){
 if(!racing()||inGarage)return
 const room=mp.room,mini=innerWidth<580&&innerHeight>innerWidth,compact=innerWidth<780
 const k=c.canvas.width/1280
 // Session panel: repaint the rank cell with the true online field size.
 const n=bots.length+players.size
 const mag=mini?1.52:compact?1.14:1
 c.save();c.setTransform(k,0,0,k,0,0);c.translate(28,25);c.scale(mag,mag)
 c.fillStyle='#181928f2';c.fillRect(126,37.5,77,27)
 c.font='900 15px Arial';c.fillStyle='#fafafa';c.textAlign='right';c.textBaseline='middle'
 c.save();c.translate(191,50);c.transform(.85,0,-.06,1,0,0);c.fillText('P'+rank+' / '+n,0,0,400/.85);c.restore()
 c.restore()
 // Minimap: mint dots for remote drivers.
 const ms=mini?1.28:compact?1.09:1
 const hand=touchDriver&&innerWidth>innerHeight
 const safeY=hand?clamp((Math.min(76,Math.max(50,innerHeight*.165))+Math.max(9,innerHeight*.045))*720/Math.max(1,c.canvas.clientHeight)-10,60,194):0
 c.save();c.setTransform(k,0,0,k,0,0);c.translate(32,690-106*ms-safeY);c.scale(ms,ms)
 let di=0
 for(const [id,p] of players){
  if(id===room.me||!p.latest)continue
  const [u,v]=hudMap.points[idx(p.latest.d)]
  const col=DOTS[di++%DOTS.length]
  c.beginPath();c.arc(u,v,3.6,0,6.29);c.fillStyle='#13151f';c.fill()
  c.beginPath();c.arc(u,v,2.4,0,6.29);c.fillStyle=p.done?'#ffd24d':col;c.fill()
 }
 c.restore()
 // Mirror housing bezel around the cockpit inset.
 if(mirrorVisibleNow()){
  c.save();c.setTransform(k,0,0,k,0,0)
  c.lineWidth=6;c.strokeStyle='#0a0d16e0'
  c.beginPath();(c.roundRect?c.roundRect(466,20,348,114,14):c.rect(466,20,348,114));c.stroke()
  c.lineWidth=1.6;c.strokeStyle='#ffffff30'
  c.beginPath();(c.roundRect?c.roundRect(471,25,338,104,10):c.rect(471,25,338,104));c.stroke()
  c.restore()
 }
}

// ---------- results screen ----------
function mpResult(){
 const room=mp.room
 const rows=[]
 for(const [id,p] of players){
  if(id===room.me)continue // my own row is added below
  rows.push({id,name:p.name,done:p.done,time:p.time,prog:p.latest?p.latest.lap*L+p.latest.d:0,mine:false})
 }
 rows.push({id:room.me,name:myName(),done:me.done,time:me.time,prog:lapIndex*L+d,mine:true})
 rows.sort((a,b)=>{
  if(a.done&&b.done)return a.time-b.time
  if(a.done!==b.done)return a.done?-1:1
  return b.prog-a.prog
 })
 const place=rows.findIndex(q=>q.mine)+1
 const win=rows[0]
 let gap=''
 if(me.done&&win&&win.time!=null&&place>1)gap='　+'+(me.time-win.time).toFixed(2)+'s'
 const board=rows.slice(0,4).map((q,i)=>(i+1)+'. '+q.name+(q.done?' '+timeStr(q.time):'')).join('　')
 return [place===1?'冠軍！':'第 '+place+' 名（聯機）',timeStr(t)+gap+'　·　'+board,'再賽一場']
}

// ---------- weather guard ----------
function guardWeather(step){
 if(racing()&&!isHost()){
  toast('聯機時天氣以房主為準')
  setGuiaWeather(mp.room.cfg.weather||guiaWeather.id)
  return
 }
 origWeather(step)
 if(racing()&&isHost())syncCfg()
}

// ---------- TAB standings ----------
// Live ordering of the whole field: humans by lap/progress (finishers by
// time), AI cars by their track position. Gaps shown in metres.
function drawBoard(){
 const rows=[]
 const myProg=lapIndex*L+d
 for(const [id,p] of players){
  const mine=id===meId()
  const e=roster.find(q=>q.number===p.num)
  const prog=p.done?lapTotal*L+1e6-Math.min(p.time||0,9999):(mine?myProg:(p.latest?p.latest.lap*L+p.latest.d:-1e9))
  rows.push({prog,name:p.name+(mine?'（你）':''),car:(e?e.spec.make+' ':'')+number26(p.num),done:p.done,time:p.time,mine})
 }
 for(let j=0;j<bots.length;j++){
  const b=bots[j],e=cars[j+1]&&cars[j+1].entry
  if(!b||!e)continue
  rows.push({prog:b.z,name:e.driver,car:e.spec.make+' '+number26(e.number)})
 }
 rows.sort((a,b)=>b.prog-a.prog)
 const k=c.canvas.width/1280
 c.save();c.setTransform(k,0,0,k,0,0)
 const x=430,y=60,w=420,rh=17
 c.fillStyle='#0c1220e8';c.fillRect(x,y,w,30+rows.length*rh)
 c.fillStyle='#71fce1';c.fillRect(x,y,3,30+rows.length*rh)
 c.textAlign='left';c.textBaseline='middle'
 c.fillStyle='#71fce1';c.font='bold 13px Arial'
 c.fillText('排名 · 按住 TAB',x+12,y+15)
 rows.forEach((r,i)=>{
  const yy=y+36+i*rh
  if(r.mine){c.fillStyle='#1b4a3dcc';c.fillRect(x+1,yy-8,w-2,rh)}
  c.textAlign='left'
  c.fillStyle=r.mine?'#bffce9':'#dfe6ef';c.font=(r.mine?'bold ':'')+'12px Arial'
  c.fillText((i+1)+'  '+r.name.slice(0,12),x+12,yy)
  c.fillStyle='#8b99b3';c.font='11px Arial'
  c.fillText(r.car.slice(0,20),x+158,yy)
  c.textAlign='right'
  const gapT=r.prog-myProg
  const label=r.done?timeStr(r.time):(i===0&&Math.abs(gapT)>900)?'—':(gapT>=0?'+':'−')+Math.round(Math.abs(gapT)*0.9879)+'m'
  c.fillStyle=r.done?'#ffd24d':'#c8d2e0'
  c.fillText(label,x+w-12,yy)
 })
 c.restore()
}

// ---------- rear-view mirror ----------
// A scissored second pass on the WebGL canvas, top-centre, looking back along
// the car. The HUD canvas above stays transparent there, so the strip reads
// as a mirror. M toggles it; hidden while the start-light gantry is up.
const mirrorCam=new T.PerspectiveCamera(26,2.7,1,630)
let mirrorOn=true
try{mirrorOn=localStorage.getItem('macau26mirror')!=='off'}catch{}
window.addEventListener('keydown',e=>{
 if(e.code===__keys.mirror&&!e.repeat&&!e.metaKey&&!e.ctrlKey&&!e.altKey){
  mirrorOn=!mirrorOn
  try{localStorage.setItem('macau26mirror',mirrorOn?'on':'off')}catch{}
  toast(mirrorOn?'車內後視鏡：開，坐入駕駛席可見（M 切換）':'車內後視鏡：關（M 切換）')
 }
},true)
function mirrorVisibleNow(){
 // A rear-view mirror belongs to the driver's seat: cockpit view only.
 return mirrorOn&&!inGarage&&state!=='pause'&&view===3&&!(startLights||t<1.35)&&!!(cars&&cars[0])
}
function renderMirror(){
 if(!mirrorVisibleNow())return
 // GL state is in buffer pixels. The HUD paints in a 1280-wide virtual space
 // on an 1120-wide canvas stretched over the section, which lands 1:1 on CSS
 // pixels — so the same fractions of the GL buffer line up with the bezel.
 const W=gl.domElement.width,H=gl.domElement.height
 const x0=Math.round(W*470/1280),w=Math.round(W*340/1280)
 const hh=Math.round(H*106/630),y0=Math.round(H-H*130/630)
 // The main pass culls cars behind the chase camera; re-reveal the ones the
 // mirror can see. Visibility is recomputed from scratch every frame anyway.
 for(let j=1;j<cars.length;j++){
  const m=cars[j],b=bots[j-1];if(!m||!b)continue
  const gap=nearGap(b.z-d);m.visible=gap>-150&&gap<-2
 }
 for(const [id,p] of players){
  if(!p.group)continue
  if(id===meId()){p.group.visible=false;continue}
  const s=p.interp;if(!s){p.group.visible=false;continue}
  const gap=nearGap(s.d-d);p.group.visible=gap>-150&&gap<-2
 }
 const car=cars[0],hidden=car.visible
 car.visible=false // keep our own shell out of the mirror
 mirrorCam.aspect=w/hh
 mirrorCam.position.copy(car.position);mirrorCam.position.y+=1.14
 const back=new T.Vector3(0,0,1).applyQuaternion(car.quaternion)
 mirrorCam.up.set(0,1,0)
 mirrorCam.lookAt(mirrorCam.position.clone().add(back))
 gl.setScissorTest(true)
 gl.setViewport(x0,y0,w,hh);gl.setScissor(x0,y0,w,hh)
 gl.render(scene,mirrorCam)
 gl.setScissorTest(false)
 gl.setViewport(0,0,W,H)
 car.visible=hidden
}

// ---------- patch the game hooks ----------
const origStart=start,origTick=tick,origDraw=draw,origShow=show,origToPits=toPits,origWeather=weatherChange,origSelect=showSelection
const origRender=gl.render.bind(gl)
gl.render=(sc,cm)=>{if(sc===scene)placeRemotes();return origRender(sc,cm)}
tick=h=>{const before=state;origTick(h);afterTick(before)}
draw=()=>{origDraw();renderMirror();overlay();if(boardOn&&state==='race'&&!inGarage)drawBoard()}
show=(title,desc,btn)=>{
 if(state==='done'&&racing()&&mp.room.raceOver)[title,desc,btn]=mpResult()
 origShow(title,desc,btn)
}
start=()=>{
 if(state==='pause'||!inRoom())return origStart()
 // In the garage-with-room the launch button changes meaning per role.
 if(inGarage){
  if(!me.named){openNameModal();return}
  if(isHost()){if(state!=='race')openStartConfirm();return}
  me.ready=!me.ready
  toHost({t:'ready',v:me.ready},1)
  mpLaunchLabel()
  toast(me.ready?'已準備，等房主確認發車':'已取消準備')
  return
 }
 if(state==='done'&&mp.room.raceOver){
  toPits()
  toast('已返回車庫房間，請重新準備')
  return
 }
 origStart()
}
toPits=()=>{
 origToPits()
 mp.live=false
 for(const p of players.values())if(p.group){scene.remove(p.group);p.group=null}
 if(inRoom()){
  renderRoom()
  if(!me.named)openNameModal()
 }
}
weatherChange=step=>guardWeather(step)
showSelection=e=>{
 origSelect(e)
 if(!inRoom())return
 if(isHost()){
  const p=players.get(meId())
  if(p)p.num=choice.number
  broadcastPlayers()
 }else{
  if(me.ready){
   me.ready=false
   toHost({t:'ready',v:false},1)
   toast('已更換車輛，請重新點擊「準備」')
  }
  toHost({t:'car',num:choice.number})
 }
 renderRoom()
}
const origOptions=options
options=()=>{origOptions();mpLaunchLabel()}
go.onclick=()=>start()
$('#toGarage').onclick=()=>toPits()

// ---------- boot ----------
const roomParam=(new URLSearchParams(location.search).get('room')||'').trim()
if(/^[0-9]{4,8}$/.test(roomParam)){
 // Invited via ?room=CODE — wait for the garage to settle, then join.
 setTimeout(()=>{openLobby();$m('#mpJoinRow').hidden=false;codeInput.value=roomParam.toUpperCase();joinRoom(roomParam.toUpperCase())},600)
}
})()
