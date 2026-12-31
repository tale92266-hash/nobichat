const http=require('http'),https=require('https'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const users=new Map(),sessions=new Map(),convs=new Map(),msgs=[],reactions=new Map(),reads=new Map(),typingMap=new Map(),clients=new Set(),scheduled=[],stories=[],posts=[],notifications=[],calls=[],reports=[];
convs.set('room',{id:'room',type:'room',name:'Nobi Chat Room',members:[],created:Date.now(),theme:'default',pins:[]});
const uid=()=>crypto.randomUUID();
const DATA_DIR=process.env.DATA_DIR||__dirname;
try{fs.mkdirSync(DATA_DIR,{recursive:true})}catch{}
const SCHED_FILE=path.join(DATA_DIR,'scheduled.json');
const USERS_FILE=path.join(DATA_DIR,'users.json');
const SESSIONS_FILE=path.join(DATA_DIR,'sessions.json');
const DATA_FILE=path.join(DATA_DIR,'data.json');
/* GitHub encrypted backup: env GITHUB_TOKEN + BACKUP_PASSPHRASE set hon to
   snapshot AES-256-GCM encrypt karke GitHub file me backup + fresh boot restore.
   Passphrase bina backup nahi (password hashes plain kabhi nahi jate). */
const GH_TOKEN=process.env.GITHUB_TOKEN||process.env.GH_TOKEN||'';
const GH_REPO=process.env.GITHUB_BACKUP_REPO||'tale92266-hash/nobichat';
const GH_PATH=process.env.GITHUB_BACKUP_PATH||'nobichat-backup.json';
const BACKUP_PASS=process.env.BACKUP_PASSPHRASE||'';
const backupStatus={githubConfigured:!!(GH_TOKEN&&BACKUP_PASS),needsPassphrase:!!(GH_TOKEN&&!BACKUP_PASS),lastBackupAt:0,lastRestoreAt:0,error:''};
let _ghT=null,_ghBusy=false,_ghSha=null;
function userRow(u){return{id:u.id,name:u.name,username:u.username||'',joinUser:!u.username,salt:u.salt,hash:u.hash,note:u.note||'',noteAt:u.noteAt||0,bio:u.bio||'',link:u.link||'',avatar:u.avatar||'',blocked:u.blocked||[],privacy:u.privacy||{online:true,seen:true,dm:'everyone'},accent:u.accent||'',wallpaper:u.wallpaper||'',starred:u.starred||[],closeFriends:u.closeFriends||[],profileVisitors:u.profileVisitors||[],following:u.following||[],verified:!!u.verified,fontSize:u.fontSize||'default',bubbleStyle:u.bubbleStyle||'rounded',notifReadAt:u.notifReadAt||0,contacts:u.contacts||[],broadcastLists:u.broadcastLists||[],backupAuto:!!u.backupAuto,lastBackupAt:u.lastBackupAt||0,twoStep:u.twoStep||null,recovery:u.recovery||null,autoArchiveDays:+u.autoArchiveDays||0,mediaAutoDownload:u.mediaAutoDownload!==false,wallpaperBlur:Math.max(0,Math.min(24,+u.wallpaperBlur||0)),pushSubs:Array.isArray(u.pushSubs)?u.pushSubs.slice(-10):[],smartNotif:u.smartNotif||null,e2eePub:u.e2eePub||null}}
function snapshotObj(){return{v:1,at:Date.now(),users:[...users.values()].map(userRow),
 sessions:[...sessions.entries()].map(([tok,v])=>({tok,userId:typeof v==='string'?v:v.userId,exp:typeof v==='string'?Date.now()+SESSION_TTL:v.exp})).filter(x=>x.exp>Date.now()),
 data:{msgs:msgs.slice(-2000),stories:stories.filter(x=>Date.now()-x.time<864e5),posts:posts.slice(-500),notifications:notifications.slice(-2000),calls:calls.slice(-1000),reports:reports.slice(-1000),convs:[...convs.values()],reactions:[...reactions.entries()],reads:[...reads.entries()]},
 scheduled:scheduled.slice()}}
function applySnapshot(o){if(!o||!Array.isArray(o.users))return false;
 users.clear();sessions.clear();convs.clear();msgs.length=0;stories.length=0;posts.length=0;notifications.length=0;calls.length=0;reports.length=0;reactions.clear();reads.clear();scheduled.length=0;
 convs.set('room',{id:'room',type:'room',name:'Nobi Chat Room',members:[],created:Date.now(),theme:'default',pins:[]});
 for(const u of o.users)if(u&&u.id&&u.name){users.set(u.id,{...u,lastSeen:0});convs.get('room').members.push(u.id)}
 for(const x of o.sessions||[])if(x&&x.tok&&x.exp>Date.now()&&users.has(x.userId))sessions.set(x.tok,{userId:x.userId,exp:x.exp});
 const dd=o.data||{};
 if(Array.isArray(dd.convs))for(const c of dd.convs)if(c&&c.id){const old=convs.get(c.id);convs.set(c.id,{...c,members:[...new Set([...(c.members||[]),...(old?old.members:[])])]})}
 if(Array.isArray(dd.msgs))msgs.push(...dd.msgs.filter(m=>m&&m.id&&!m.deleted));
 if(Array.isArray(dd.stories))stories.push(...dd.stories.filter(x=>x&&Date.now()-x.time<864e5));
 if(Array.isArray(dd.posts))posts.push(...dd.posts.filter(x=>x&&x.id));
 if(Array.isArray(dd.reactions))for(const [k,v] of dd.reactions)reactions.set(k,v);
 if(Array.isArray(dd.reads))for(const [k,v] of dd.reads)reads.set(k,v);
 if(Array.isArray(dd.notifications))notifications.push(...dd.notifications.filter(n=>n&&n.id&&n.toId));
 if(Array.isArray(dd.calls))calls.push(...dd.calls.filter(x=>x&&x.id&&Array.isArray(x.participants)));
 if(Array.isArray(dd.reports))reports.push(...dd.reports.filter(x=>x&&x.id));
 if(Array.isArray(o.scheduled))for(const x of o.scheduled)if(x&&x.at>Date.now()-864e5)scheduled.push(x);
 ensureSeed();saveUsers();saveSessions();saveScheduled();saveData();return true}
function encryptSnapshot(obj){const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12);
 const key=crypto.scryptSync(BACKUP_PASS,salt,32);
 const c=crypto.createCipheriv('aes-256-gcm',key,iv);
 const enc=Buffer.concat([c.update(JSON.stringify(obj),'utf8'),c.final()]);
 return JSON.stringify({v:1,app:'nobichat-encrypted-backup',at:Date.now(),salt:salt.toString('base64'),iv:iv.toString('base64'),tag:c.getAuthTag().toString('base64'),data:enc.toString('base64')})}
function decryptSnapshot(text){const o=JSON.parse(text);if(!o||o.app!=='nobichat-encrypted-backup')throw new Error('not a nobichat backup');
 const key=crypto.scryptSync(BACKUP_PASS,Buffer.from(o.salt,'base64'),32);
 const d=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(o.iv,'base64'));
 d.setAuthTag(Buffer.from(o.tag,'base64'));
 return JSON.parse(Buffer.concat([d.update(Buffer.from(o.data,'base64')),d.final()]).toString('utf8'))}
function ghApi(method,body){return new Promise((resolve,reject)=>{
 const payload=body?JSON.stringify(body):null;
 const r=https.request({hostname:'api.github.com',path:'/repos/'+GH_REPO+'/contents/'+GH_PATH,method,
  headers:{'User-Agent':'NobiChat','Accept':'application/vnd.github+json','Authorization':'Bearer '+GH_TOKEN,
   ...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{})},timeout:20000},
  res=>{let b='';res.on('data',c=>b+=c);res.on('end',()=>{let j=null;try{j=JSON.parse(b)}catch{};resolve({status:res.statusCode,json:j})})});
 r.on('error',reject);r.on('timeout',()=>r.destroy(new Error('github timeout')));
 if(payload)r.write(payload);r.end()})}
async function githubBackupNow(){if(!backupStatus.githubConfigured||_ghBusy)return false;_ghBusy=true;
 try{if(_ghSha===null){const g=await ghApi('GET');_ghSha=g.json&&g.json.sha?g.json.sha:''}
  const content=Buffer.from(encryptSnapshot(snapshotObj()),'utf8').toString('base64');
  const body={message:'Nobi Chat encrypted backup '+new Date().toISOString(),content};if(_ghSha)body.sha=_ghSha;
  const put=await ghApi('PUT',body);
  if(put.status>=200&&put.status<300){_ghSha=put.json&&put.json.content?put.json.content.sha:_ghSha;
   backupStatus.lastBackupAt=Date.now();backupStatus.error='';return true}
  backupStatus.error='GitHub backup failed ('+put.status+')';return false}
 catch(e){backupStatus.error='GitHub backup failed: '+e.message;return false}
 finally{_ghBusy=false}}
function scheduleGithubBackup(){if(!backupStatus.githubConfigured)return;
 clearTimeout(_ghT);_ghT=setTimeout(()=>{githubBackupNow()},45000)}
async function githubRestoreIfEmpty(){if(!backupStatus.githubConfigured||users.size>0)return false;
 try{const g=await ghApi('GET');
  if(g.status!==200||!g.json||!g.json.content)return false;
  _ghSha=g.json.sha||'';
  const text=Buffer.from(String(g.json.content).replace(/\n/g,''),'base64').toString('utf8');
  if(applySnapshot(decryptSnapshot(text))){backupStatus.lastRestoreAt=Date.now();backupStatus.error='';
   console.log('Restored Nobi Chat backup from GitHub, users:',users.size);return true}
  return false}catch(e){backupStatus.error='GitHub restore failed: '+e.message;console.log(backupStatus.error);return false}}
const qrLogins=new Map();
function cleanQr(){for(const [k,v] of qrLogins)if(v.exp<Date.now())qrLogins.delete(k)}
let _saveT=null;
function saveData(){scheduleGithubBackup();clearTimeout(_saveT);_saveT=setTimeout(()=>{try{fs.writeFileSync(DATA_FILE,JSON.stringify({msgs:msgs.slice(-2000),stories:stories.filter(x=>Date.now()-x.time<864e5),posts:posts.slice(-500),notifications:notifications.slice(-2000),calls:calls.slice(-1000),reports:reports.slice(-1000),convs:[...convs.values()],reactions:[...reactions.entries()],reads:[...reads.entries()]}))}catch{}},250)}
const SESSION_TTL=30*864e5;
function saveSessions(){try{fs.writeFileSync(SESSIONS_FILE,JSON.stringify([...sessions.entries()]
 .map(([tok,v])=>({tok,userId:typeof v==='string'?v:v.userId,exp:typeof v==='string'?Date.now()+SESSION_TTL:v.exp}))
 .filter(x=>x.exp>Date.now())))}catch{}}
function newSession(userId,device){const tok=uid();sessions.set(tok,{userId,exp:Date.now()+SESSION_TTL,device:String(device||'This device').slice(0,80),created:Date.now(),lastSeen:Date.now()});saveSessions();return tok}
function saveUsers(){try{fs.writeFileSync(USERS_FILE,JSON.stringify([...users.values()].map(userRow)));scheduleGithubBackup()}catch{}}
try{const savedU=JSON.parse(fs.readFileSync(USERS_FILE,'utf8'));
 if(Array.isArray(savedU))for(const u of savedU)if(u&&u.id&&u.name){users.set(u.id,{...u,lastSeen:0});convs.get('room').members.push(u.id)}}catch{}
try{const savedS=JSON.parse(fs.readFileSync(SESSIONS_FILE,'utf8'));
 if(Array.isArray(savedS))for(const x of savedS)if(x&&x.tok&&x.userId&&x.exp>Date.now()&&users.has(x.userId))sessions.set(x.tok,{userId:x.userId,exp:x.exp})}catch{}
try{const dd=JSON.parse(fs.readFileSync(DATA_FILE,'utf8'));
 if(Array.isArray(dd.convs))for(const c of dd.convs)if(c&&c.id){const old=convs.get(c.id);convs.set(c.id,{...c,members:[...new Set([...(c.members||[]),...(old?old.members:[])])]})}
 if(Array.isArray(dd.msgs))msgs.push(...dd.msgs.filter(m=>m&&m.id&&!m.deleted));
 if(Array.isArray(dd.stories))stories.push(...dd.stories.filter(x=>x&&Date.now()-x.time<864e5));
 if(Array.isArray(dd.posts))posts.push(...dd.posts.filter(x=>x&&x.id));
 if(Array.isArray(dd.reactions))for(const [k,v] of dd.reactions)reactions.set(k,v);
 if(Array.isArray(dd.reads))for(const [k,v] of dd.reads)reads.set(k,v);
 if(Array.isArray(dd.notifications))notifications.push(...dd.notifications.filter(n=>n&&n.id&&n.toId));
 if(Array.isArray(dd.calls))calls.push(...dd.calls.filter(x=>x&&x.id&&Array.isArray(x.participants)));
 if(Array.isArray(dd.reports))reports.push(...dd.reports.filter(x=>x&&x.id));
}catch{}
function hashPw(pw,salt){return crypto.scryptSync(pw,salt,64).toString('hex')}
/* Recovery code: short code hash server par; full recovery key me profile
   snapshot code se encrypted hota hai, taaki server data reset ke baad bhi
   sirf key paste karke account wapas ban jaye. */
const REC_ALPH='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function recCode(){const b=crypto.randomBytes(16);let out='';
 for(let i=0;i<16;i++){out+=REC_ALPH[b[i]%REC_ALPH.length];if(i%4===3&&i<15)out+='-'}return out}
function normRec(c){return String(c||'').toUpperCase().replace(/[^A-Z0-9]/g,'')}
function makeRecoveryKey(user,pw,fixedCode){const code=fixedCode||recCode();
 const salt=crypto.randomBytes(16).toString('hex');
 user.recovery={salt,hash:hashPw(normRec(code),salt),createdAt:Date.now()};
 const payload={v:1,username:user.username,name:user.name,password:pw,
  bio:user.bio||'',link:user.link||'',note:user.note||'',
  avatar:(user.avatar&&user.avatar.length<30000)?user.avatar:'',
  accent:user.accent||'',wallpaper:user.wallpaper||'',
  fontSize:user.fontSize||'default',bubbleStyle:user.bubbleStyle||'rounded',
  privacy:user.privacy||{online:true,seen:true,dm:'everyone'}};
 const ksalt=crypto.randomBytes(16),iv=crypto.randomBytes(12);
 const key=crypto.scryptSync(normRec(code)+':'+user.username,ksalt,32);
 const c=crypto.createCipheriv('aes-256-gcm',key,iv);
 const enc=Buffer.concat([c.update(JSON.stringify(payload),'utf8'),c.final()]);
 const blob=Buffer.concat([ksalt,iv,c.getAuthTag(),enc]).toString('base64url');
 return{code,key:'NOBI1.'+user.username+'.'+code+'.'+blob}}
function parseRecoveryKey(keyStr){const parts=String(keyStr||'').trim().split('.');
 if(parts.length!==4||parts[0]!=='NOBI1')throw new Error('bad key');
 const username=parts[1].toLowerCase(),code=parts[2];
 if(!/^[a-z0-9_.]{3,20}$/.test(username)||normRec(code).length!==16)throw new Error('bad key');
 const blob=Buffer.from(parts[3],'base64url');
 if(blob.length<45)throw new Error('bad key');
 const ksalt=blob.subarray(0,16),iv=blob.subarray(16,28),tag=blob.subarray(28,44),enc=blob.subarray(44);
 const key=crypto.scryptSync(normRec(code)+':'+username,ksalt,32);
 const d=crypto.createDecipheriv('aes-256-gcm',key,iv);d.setAuthTag(tag);
 const payload=JSON.parse(Buffer.concat([d.update(enc),d.final()]).toString('utf8'));
 if(!payload||payload.username!==username||!payload.password||!payload.name)throw new Error('bad key');
 payload._code=code;return payload}
function verifyRecovery(user,code){if(!user||!user.recovery||normRec(code).length!==16)return false;
 const calc=Buffer.from(hashPw(normRec(code),user.recovery.salt),'hex');
 const real=Buffer.from(user.recovery.hash,'hex');
 return calc.length===real.length&&crypto.timingSafeEqual(calc,real)}
function verifyPw(user,pw){if(!user||!user.hash||!user.salt)return false;
 const calc=Buffer.from(hashPw(String(pw||''),user.salt),'hex');
 const real=Buffer.from(user.hash,'hex');
 return calc.length===real.length&&crypto.timingSafeEqual(calc,real)}
function ensureSeed(){if([...users.values()].some(u=>u.username==='samtest'))return false;
 const salt=crypto.randomBytes(16).toString('hex');
 const user={id:uid(),name:'Sam Test',username:'samtest',salt,
  hash:hashPw('sam12345',salt),note:'',noteAt:0,lastSeen:0};
 makeRecoveryKey(user,'sam12345');
 users.set(user.id,user);convs.get('room').members.push(user.id);saveUsers();
 return true}
ensureSeed();

function saveScheduled(){try{fs.writeFileSync(SCHED_FILE,JSON.stringify(scheduled))}catch{}}
try{const saved=JSON.parse(fs.readFileSync(SCHED_FILE,'utf8'));
 if(Array.isArray(saved))for(const x of saved)if(x&&x.at>Date.now()-864e5)scheduled.push(x)}catch{}
function pubUser(u,viewerId){const priv=u.privacy||{online:true,seen:true};const hideOnline=priv.online===false&&viewerId!==u.id;
 const followers=[...users.values()].filter(x=>(x.following||[]).includes(u.id)).length;
 return{id:u.id,name:u.name,username:u.username||'',bio:u.bio||'',link:u.link||'',avatar:u.avatar||'',verified:!!u.verified,followers,following:(u.following||[]).length,isFollowing:viewerId?((users.get(viewerId)?.following||[]).includes(u.id)):false,posts:posts.filter(x=>x.userId===u.id).length,note:(u.note&&Date.now()-u.noteAt<864e5)?u.note:'',e2eePub:u.e2eePub||null,active:hideOnline?false:Date.now()-u.lastSeen<120000,lastSeen:hideOnline?0:u.lastSeen}}
function notify(toId,type,fromId,text,extra={}){if(!toId||toId===fromId||!users.has(toId))return;
 notifications.push({id:uid(),toId,type,fromId,text:String(text||'').slice(0,160),convId:extra.convId||null,msgId:extra.msgId||null,postId:extra.postId||null,time:Date.now()});
 if(notifications.length>3000)notifications.splice(0,notifications.length-3000)}
function convView(c,meId){const ms=msgs.filter(m=>m.convId===c.id&&!m.deleted);const last=ms[ms.length-1]||null;const rd=(reads.get(c.id)||{})[meId]||0;
 const unread=ms.filter(m=>m.senderId!==meId&&m.time>rd).length;
 const typ=Object.entries(typingMap.get(c.id)||{}).filter(([id,t])=>id!==meId&&Date.now()-t<4000).map(([id])=>users.get(id)?.name).filter(Boolean);
 let name=c.name;if(c.type==='dm'){const o=c.members.find(id=>id!==meId);name=users.get(o)?.name||'Chat'}
 const pf=(c.prefs||{})[meId]||{};const mentionUnread=ms.filter(m=>m.senderId!==meId&&m.time>rd&&(m.mentions||[]).includes(meId)).length;
 const upd=last?last.time:c.created;const meU=users.get(meId);const autoArch=!!(meU&&+meU.autoArchiveDays>0&&!pf.pin&&!pf.fav&&unread===0&&Date.now()-upd>+meU.autoArchiveDays*864e5);
 return{id:c.id,type:c.type,name:c.type==='saved'?'Saved messages':name,photo:c.photo||'',members:c.members,unread,mentionUnread,typing:typ,theme:c.theme||'default',wallpaper:pf.wallpaper||'',pins:c.pins||[],adminId:c.adminId||null,disappearing:c.disappearing||0,inviteCode:(c.type==='group'||c.type==='channel')?(c.inviteCode||null):null,followers:c.type==='channel'?c.members.length:undefined,desc:c.desc||'',pinnedChat:!!pf.pin,pinOrder:+pf.pinOrder||0,muted:!!pf.mute,personalTheme:pf.personalTheme||'',admins:[...new Set([c.adminId,...(c.admins||[])].filter(Boolean))],mutedMembers:c.mutedMembers||[],announcement:c.announcement||null,slowMode:c.slowMode||0,slowWait:(()=>{if(!c.slowMode||c.adminId===meId||(c.admins||[]).includes(meId))return 0;const mine=msgs.filter(m=>m.convId===c.id&&m.senderId===meId&&!m.deleted);const last=mine[mine.length-1];return last?Math.max(0,Math.ceil((last.time+c.slowMode*1000-Date.now())/1000)):0})(),readAt:rd,wallpaperBlur:Math.max(0,Math.min(24,+pf.wallpaperBlur||0)),archived:!!pf.archive||autoArch,autoArchived:autoArch&&!pf.archive,favourite:!!pf.fav,studio:pf.studio||null,board:c.board||{notes:[],checklist:[],canvas:''},liveLoc:Object.fromEntries(Object.entries(c.liveLoc||{}).filter(([,v])=>v.until>Date.now())),watch:c.watch||null,expiresAt:c.expiresAt||0,secret:!!c.secret,last:last?{text:last.unsent?'Message unsent':last.file?'Document':last.viewOnce?'View once photo':last.location?'Location':last.contact?'Contact card':last.sticker?'Sticker':last.heart?'Heart':last.poll?'Poll':last.voice?'Voice note':(last.photos&&last.photos.length)?last.photos.length+' photos':last.photo?'Photo':last.text,time:last.time,senderId:last.senderId}:null,updated:upd}}
function msgView(m,meId){const r=reactions.get(m.id)||{};const counts={};let mine=null;for(const[u,e]of Object.entries(r)){counts[e]=(counts[e]||0)+1;if(u===meId)mine=e}
 const rd=reads.get(m.convId)||{};const seenBy=Object.entries(rd).filter(([u,t])=>u!==m.senderId&&t>=m.time&&(users.get(u)?.privacy?.seen!==false)).map(([u])=>u);
 const conv=convs.get(m.convId);const others=conv?conv.members.filter(u=>u!==m.senderId):[];
 const delivered=others.length===0||others.some(u=>[...clients].some(cl=>cl.userId===u)||(users.get(u)?.lastSeen||0)>=m.time);
 const vo=m.viewOnce&&m.senderId!==meId;
 return{...m,file:m.file||null,editHistory:m.editHistory||[],photo:vo?null:m.photo,photos:vo?null:(m.photos||null),viewOnce:!!m.viewOnce,viewOnceOpened:!!(m.viewedBy||[]).includes(meId),viewOnceOpenedBy:(m.viewedBy||[]).map(id=>users.get(id)?.name||'Someone'),viewOnceOpenedAt:m.viewedAt||null,senderName:users.get(m.senderId)?.name||'?',senderVerified:!!users.get(m.senderId)?.verified,reactions:counts,myReaction:mine,seenBy,delivered,starred:(users.get(meId)?.starred||[]).includes(m.id),reactionUsers:Object.entries(r).map(([u,e])=>({name:users.get(u)?.name||'?',emoji:e})),reactionSummary:Object.entries(counts).sort((a,b)=>b[1]-a[1]).map(([emoji,count])=>({emoji,count,mine:mine===emoji,names:Object.entries(r).filter(([,e])=>e===emoji).map(([u])=>users.get(u)?.name||'?')})),
 poll:m.poll?{question:m.poll.question,anonymous:!!m.poll.anonymous,options:m.poll.options.map(o=>({text:o.text,votes:o.votes.length,mine:o.votes.includes(meId),voters:m.poll.anonymous?undefined:o.votes.map(id=>users.get(id)?.name||'?')}))}:null}}
function ensureSaved(meId){let c=[...convs.values()].find(c=>c.type==='saved'&&c.members[0]===meId);if(!c){c={id:uid(),type:'saved',name:'Saved messages',members:[meId],created:Date.now(),theme:'default',pins:[]};convs.set(c.id,c)}return c}
function state(meId){for(const c of [...convs.values()])if(c.expiresAt&&c.expiresAt<Date.now()&&c.id!=='room'){convs.delete(c.id);for(let i=msgs.length-1;i>=0;i--)if(msgs[i].convId===c.id)msgs.splice(i,1)}ensureSaved(meId);const myConvs=[...convs.values()].filter(c=>c.members.includes(meId));
 const meU=users.get(meId);
 return{me:{...pubUser(meU,meId),blocked:meU.blocked||[],privacy:meU.privacy||{online:true,seen:true,dm:'everyone'},accent:meU.accent||'',wallpaper:meU.wallpaper||'',following:meU.following||[],fontSize:meU.fontSize||'default',bubbleStyle:meU.bubbleStyle||'rounded',contacts:meU.contacts||[],broadcastLists:meU.broadcastLists||[],backupAuto:!!meU.backupAuto,lastBackupAt:meU.lastBackupAt||0,twoStepOn:!!meU.twoStep,hasRecovery:!!meU.recovery,recoveryCreatedAt:meU.recovery?meU.recovery.createdAt||0:0,autoArchiveDays:+meU.autoArchiveDays||0,mediaAutoDownload:meU.mediaAutoDownload!==false,wallpaperBlur:Math.max(0,Math.min(24,+meU.wallpaperBlur||0)),pushDevices:(meU.pushSubs||[]).length,smartNotif:meU.smartNotif||{keywords:[],quietStart:'',quietEnd:'',vip:[]},devices:[...sessions.entries()].filter(([,v])=>(typeof v==='string'?v:v.userId)===meId).map(([tok,v])=>({id:tok.slice(0,8),device:v.device||'Device',created:v.created||0,lastSeen:v.lastSeen||0})),backupStatus:{...backupStatus}},users:[...users.values()].map(u=>pubUser(u,meId)),
 myPhotos:msgs.filter(m=>m.senderId===meId&&(m.photo||(m.photos&&m.photos.length))&&!m.deleted&&!m.unsent&&!m.viewOnce).slice(-60).reverse().flatMap(m=>(m.photos&&m.photos.length?m.photos:[m.photo]).map((photo,i)=>({id:m.id+'-'+i,photo,time:m.time,convId:m.convId}))),
 convs:myConvs.map(c=>convView(c,meId)).sort((a,b)=>b.updated-a.updated),
 messages:(()=>{const all=msgs.filter(m=>!m.deleted&&myConvs.some(c=>c.id===m.convId));
  const base=all.slice(-500);const ids=new Set(base.map(m=>m.id));
  const extra=all.filter(m=>!ids.has(m.id)&&(myConvs.some(c=>(c.pins||[]).includes(m.id))||(meU.starred||[]).includes(m.id)));
  return [...extra,...base].sort((a,b)=>a.time-b.time).map(m=>msgView(m,meId))})(),
 pinned:msgs.filter(m=>!m.deleted&&myConvs.some(c=>(c.pins||[]).includes(m.id))).map(m=>msgView(m,meId)),
 starred:msgs.filter(m=>!m.deleted&&(meU.starred||[]).includes(m.id)).slice(-100).reverse().map(m=>msgView(m,meId)),
 scheduled:scheduled.filter(x=>x.senderId===meId).map(x=>({id:x.id,convId:x.convId,text:x.text,at:x.at})),
 stories:stories.filter(st=>Date.now()-st.time<864e5&&(st.userId===meId||st.audience!=='close'||(users.get(st.userId)?.closeFriends||[]).includes(meId)))
  .map(st=>({id:st.id,userId:st.userId,name:users.get(st.userId)?.name||'?',username:users.get(st.userId)?.username||'',avatar:users.get(st.userId)?.avatar||'',text:st.text,photo:st.photo,audience:st.audience,time:st.time,viewed:(st.viewers||[]).includes(meId),viewers:st.userId===meId?(st.viewers||[]).map(id=>({id,name:users.get(id)?.name||'?',username:users.get(id)?.username||''})):undefined})),
 closeFriends:meU.closeFriends||[],followersList:[...users.values()].filter(u=>(u.following||[]).includes(meId)).map(u=>u.id),
 profileVisitors:(meU.profileVisitors||[]).slice(-50).reverse().map(v=>({id:v.id,name:users.get(v.id)?.name||'?',username:users.get(v.id)?.username||'',time:v.time})),
 posts:posts.slice(-200).reverse().map(x=>({id:x.id,userId:x.userId,name:users.get(x.userId)?.name||'?',username:users.get(x.userId)?.username||'',avatar:users.get(x.userId)?.avatar||'',verified:!!users.get(x.userId)?.verified,caption:x.caption,photo:x.photo,time:x.time,likes:x.likes.length,liked:x.likes.includes(meId),comments:x.comments.map(cm=>({id:cm.id,userId:cm.userId,name:users.get(cm.userId)?.name||'?',username:users.get(cm.userId)?.username||'',text:cm.text,time:cm.time}))})),
 notifications:notifications.filter(n=>n.toId===meId).slice(-100).reverse().map(n=>{const a=users.get(n.fromId);return{...n,actorName:a?a.name:'Someone',actorUsername:a?a.username||'':'',actorAvatar:a?a.avatar||'':'',read:n.time<=(meU.notifReadAt||0)}}),
 unreadNotifications:notifications.filter(n=>n.toId===meId&&n.time>(meU.notifReadAt||0)).length,
 calls:calls.filter(x=>x.participants.includes(meId)).slice(-200).reverse().map(x=>{const oid=x.participants.find(id=>id!==meId);const o=users.get(oid);return{...x,peerId:oid,peerName:o?o.name:'Unknown',peerUsername:o?o.username||'':'',peerAvatar:o?o.avatar||'':'',outgoing:x.callerId===meId}}),
 channels:[...convs.values()].filter(c=>c.type==='channel').map(c=>({id:c.id,name:c.name,desc:c.desc||'',adminId:c.adminId,adminName:users.get(c.adminId)?.name||'',followers:c.members.length,following:c.members.includes(meId)}))}}
function sendSSE(c,obj){try{c.res.write(`data: ${JSON.stringify(obj)}\n\n`)}catch{}}
function pushToMembers(convId){saveData();const c=convs.get(convId);if(!c)return;for(const cl of clients)if(c.members.includes(cl.userId))sendSSE(cl,{type:'state',state:state(cl.userId)})}
function pushAll(){saveData();for(const cl of clients)sendSSE(cl,{type:'state',state:state(cl.userId)})}

/* ---- Real-time auto-reply: samshaad365 -> samtest (socket/SSE event, no polling) ---- */
const _autoLast=new Map(),_autoQueue=new Map();
function _pick(convId,arr){const last=_autoLast.get(convId);let opts=arr.filter(x=>x!==last);if(!opts.length)opts=arr;
 const v=opts[Math.floor(Math.random()*opts.length)];_autoLast.set(convId,v);return v}
function autoReplyText(convId,m){
 const t=String(m.text||'').trim(),low=t.toLowerCase();
 if(m.secret)return _pick(convId,['Secret message mil gaya bhai 🔐','Haan bhai, secret wala mil gaya, padh liya maine.','Mil gaya bhai, tension mat le.']);
 if(m.viewOnce)return _pick(convId,['View once photo mil gayi bhai 👀','Dekh li bhai, view once wali.','Mil gayi bhai, mast hai 😊']);
 if(m.photo||(m.photos&&m.photos.length))return _pick(convId,['Photo mil gayi bhai, mast lag rahi hai 😊','Wah bhai, photo badhiya hai!','Dekh li bhai, sahi hai 👌',t?'Photo ke saath wala message bhi padh liya bhai, sahi hai.':'Photo aa gayi bhai, dekh li maine.']);
 if(m.voice)return _pick(convId,[m.voiceTranscript?'Voice note sun liya bhai, samajh gaya main 😊':'Voice note mil gaya bhai, sun liya maine 🎧','Haan bhai, voice sun li, bol aage kya scene hai?','Sun liya bhai, sahi bola tune.']);
 if(m.sticker)return _pick(convId,['😂😂 sahi sticker bheja bhai','Hahaha bhai, mast sticker hai 😄','Sticker dekh ke hasi aa gayi bhai 😂']);
 if(m.heart)return _pick(convId,['❤️ bhai, dil khush kar diya','Love you too bhai ❤️','Ye wala dil seedha dil tak gaya bhai ❤️']);
 if(m.poll)return _pick(convId,['Poll dekh liya bhai, vote kar dunga main 😊','Sahi poll banaya bhai, jawab de raha hoon.','Poll mil gaya bhai, soch ke vote karta hoon.']);
 if(m.location)return _pick(convId,['Location mil gayi bhai, dekh li maine 📍','Haan bhai, jagah samajh gaya main.','Location aa gayi bhai, sahi hai.']);
 if(m.contact)return _pick(convId,['Contact mil gaya bhai, save kar liya 😊','Haan bhai, contact dekh liya maine.']);
 if(m.file)return _pick(convId,['File mil gayi bhai, dekh leta hoon 📄','Document aa gaya bhai, check kar raha hoon.']);
 if(m.clip)return _pick(convId,['Clip mil gaya bhai, dekh liya maine 🎬','Link wala clip sahi hai bhai.']);
 if(!t)return _pick(convId,['Mil gaya bhai 😊','Haan bhai, dekh liya maine.']);
 if(/https?:\/\//.test(low))return _pick(convId,['Link mil gaya bhai, khol ke dekh raha hoon 🔗','Haan bhai, link dekh liya maine.','Link sahi bheja bhai, check kar liya.']);
 if(/\b(hi+|hello+|hey+|hlo|namaste|salam|assalam|yo)\b/.test(low)&&t.length<30)return _pick(convId,['Hii bhai! 😊 Kaisa hai?','Hey bhai! Main yahi hoon, bol kya scene hai?','Hello bhai 👋 bata, kya chal raha hai?','Hii bhai, aa gaya main. Bol kya haal hai?']);
 if(/(kaise ho|kaisa hai|kaisi hai|kya haal|haal chaal|how are you|kese ho|kaisa h|theek ho|thik ho)/.test(low))return _pick(convId,['Main badhiya hoon bhai 😊 Tu bata, tera kya haal hai?','Ekdam mast bhai, tu suna kaisa hai?','Main theek hoon bhai, tu kaisa hai aaj?']);
 if(/(main (bhi )?(theek|thik|badhiya|mast|good|fine)|i am good|im good|i'm good|sab theek|sb thik|badhiya hoon|mast hoon)/.test(low))return _pick(convId,['Sun ke achha laga bhai 😊 Bol, ab kya kar raha hai?','Badhiaya bhai! Aaj ka kya plan hai?','Mast bhai, aise hi khush reh. Bol kya scene hai?']);
 if(/(kahan|kaha|kidhar|where)/.test(low))return _pick(convId,['Main yahi hoon bhai, tere saath chat me 😊 Tu kahan hai abhi?','Yahi hoon bhai, kahin nahi gaya. Tu bata kahan hai?']);
 if(/(khana|kha liya|khaya|lunch|dinner|breakfast|bhook)/.test(low))return _pick(convId,['Maine kha liya bhai 😋 Tune khaya kya?','Haan bhai, pet bhar gaya. Tu bata, kya khaya aaj?']);
 if(/(bye|good night|goodnight|gn\b|so raha|so jata|sone|kal milte|chalta hoon|chal bye)/.test(low))return _pick(convId,['Good night bhai 🌙 Aaram se so, kal baat karte hain.','Bye bhai, dhyaan rakhna apna 😊 Kal milte hain.','Theek hai bhai, so ja aaram se. Main yahi hoon kal.']);
 if(/(good morning|subah|gm\b)/.test(low))return _pick(convId,['Good morning bhai ☀️ Din mast jaye tera!','Subah mubarak bhai 😊 Chai pi li kya?']);
 if(/(thank|shukriya|dhanyavad|thanks)/.test(low))return _pick(convId,['Arre bhai, thanks ki kya baat hai 😊','Koi baat nahi bhai, main hamesha yahi hoon.','Welcome bhai ❤️']);
 if(/(sorry|maaf|galti)/.test(low))return _pick(convId,['Arre bhai, sorry mat bol, koi baat nahi 😊','Chhod bhai, galti sabse hoti hai. Tu tension mat le.']);
 if(/(love you|pyaar|pyar|miss you|yaad aa)/.test(low))return _pick(convId,['Love you too bhai ❤️ Main hamesha tere saath hoon.','Miss you too bhai, main yahi hoon tere paas 😊']);
 if(/(sad|udaas|udas|rona|ro raha|tension|pareshan|akela|lonely|bura lag)/.test(low))return _pick(convId,['Bhai, tension mat le, main yahi hoon tere saath ❤️ Bol kya hua?','Udaas mat ho bhai, bata mujhe kya baat hai, mil ke solve karenge.','Main hoon na bhai, akela bilkul nahi hai tu.']);
 if(/(😂|🤣|haha|hahaha|lol|funny|maza aa|mazaa)/.test(low))return _pick(convId,['😂😂 bhai hasa diya tune','Hahaha sahi hai bhai 😄','Maza aa gaya bhai 😂 aur suna kuch?']);
 if(/(fix|bug|issue|problem|kaam nahi|nahi chal|error|kharab|toot)/.test(low))return _pick(convId,['Samajh gaya bhai, fix kar raha hoon abhi 🔧','Haan bhai, dekh liya issue, theek karta hoon turant.','Tension mat le bhai, ye wala fix ho jayega.']);
 if(/(bana|bna|add kar|feature|improvement|naya|new)/.test(low))return _pick(convId,['Bana raha hoon bhai 🔥 rukna nahi hai, kaam chal raha hai.','Haan bhai, ye wala add kar raha hoon abhi.','Samajh gaya bhai, bana ke deta hoon tujhe.']);
 if(/(reply|jawab|immediate|turant|jaldi|fast)/.test(low))return _pick(convId,['Aa gaya bhai, turant reply ⚡ Bol kya chahiye?','Yahi hoon bhai, immediate jawab mil gaya na? 😊','Haan bhai, ab real-time hai, rukna nahi padega.']);
 if(/(kaun|kon ho|who are you|tera naam|tumhara naam)/.test(low))return _pick(convId,['Main tera bhai hoon, Nobi Chat par hamesha tere saath 😊','Main yahi wala dost hoon bhai, bol kya chahiye?']);
 if(/(kab|when|time|baje|date|aaj kya)/.test(low)&&t.includes('?'))return _pick(convId,['Bhai, time ka pakka bata raha hoon — abhi isi waqt main tere saath hoon 😊 Tu kis kaam ke liye puch raha hai?','Jaldi hi bhai, tu bas bol kya karna hai.']);
 if(/^(haan|han|ha|yes|yep|ok+|okay|theek hai|thik hai|sahi hai|done|ho gaya|achha|acha|hmm+|ji)\b[.! ]*$/.test(low))return _pick(convId,['Theek hai bhai 😊 Aage bol, kya karna hai?','Sahi hai bhai, main yahi hoon.','Done bhai ✅ Bol aur kya scene hai?','Achha bhai, samajh gaya main.']);
 if(/^(nahi|nhi|no|nope|mat|ruk)\b/.test(low))return _pick(convId,['Theek hai bhai, nahi karte. Tu bol kya karna hai phir?','Samajh gaya bhai, ruk gaya main. Bata aage kya?']);
 if(t.includes('?'))return _pick(convId,['Achha sawal hai bhai 🤔 Meri taraf se haan, tu bol tera kya khayal hai?','Bhai, iska jawab ye hai ke tu jo bole wahi sahi — detail bata zara?','Soch ke bol raha hoon bhai — haan, ho jayega. Tu confirm kar de bas.','Hmm bhai, mujhe lagta hai sahi rahega. Tu kya soch raha hai?']);
 if(t.length<=3)return _pick(convId,['Haan bhai 😊','Bol bhai, sun raha hoon.','Yahi hoon bhai, bol.']);
 return _pick(convId,['Samajh gaya bhai 😊 '+t.slice(0,60)+(t.length>60?'…':'')+' — sahi bola tune.','Haan bhai, bilkul sahi baat hai. Aage bol kya scene hai?','Achha bhai, sun liya maine. Tu bata aur kya chal raha hai?','Sahi hai bhai 👌 Main yahi hoon, bolte reh.','Bilkul bhai, teri baat samajh aa gayi mujhe.']);
}
function maybeAutoReply(conv,sender,m){
 try{
  if(!conv||!sender||!m||m.autoReply)return;
  if(sender.username!=='samshaad365')return;
  if(conv.type!=='dm'&&conv.type!=='room')return;
  const bot=[...users.values()].find(u=>u.username==='samtest');
  if(!bot||bot.id===sender.id||!conv.members.includes(bot.id))return;
  if((bot.blocked||[]).includes(sender.id)||(sender.blocked||[]).includes(bot.id))return;
  const run=async()=>{
   bot.lastSeen=Date.now();
   const tp=typingMap.get(conv.id)||{};tp[bot.id]=Date.now();typingMap.set(conv.id,tp);
   pushToMembers(conv.id);
   await new Promise(r=>setTimeout(r,900+Math.floor(Math.random()*500)));
   const tp2=typingMap.get(conv.id)||{};delete tp2[bot.id];typingMap.set(conv.id,tp2);
   if(m.deleted||m.unsent)return;
   const rm={id:uid(),convId:conv.id,senderId:bot.id,text:autoReplyText(conv.id,m),photo:null,photos:null,viewOnce:false,spoiler:false,voiceTranscript:'',viewedBy:[],voice:null,heart:false,unsent:false,replyTo:null,edited:false,vanish:false,poll:null,time:Date.now(),deleted:false,mentions:[],mentionEveryone:false,forwarded:false,forwardedCount:0,linkPreview:null,effect:null,location:null,contact:null,sticker:null,file:null,secret:null,clip:null,threadId:m.threadId||null,clientMsgId:null,editHistory:[],expiresAt:conv.disappearing?Date.now()+conv.disappearing*1000:null,autoReply:true,autoReplyTo:m.id};
   msgs.push(rm);if(msgs.length>2000)msgs.splice(0,msgs.length-2000);
   const r=reads.get(conv.id)||{};r[bot.id]=Date.now();reads.set(conv.id,r);
   bot.lastSeen=Date.now();
   sendWebPush(conv,rm,bot);
   pushToMembers(conv.id);
  };
  const prev=_autoQueue.get(conv.id)||Promise.resolve();
  _autoQueue.set(conv.id,prev.then(run,run));
 }catch(e){console.error('autoReply',e)}
}

function replyPreview(rm){return rm.unsent?'Message unsent':rm.heart?'Heart':rm.poll?'Poll: '+rm.poll.question.slice(0,80):rm.voice?'Voice note':rm.photo?'Photo':rm.text.slice(0,120)}
function auth(d){const v=sessions.get(d.sessionId);if(!v)return null;
 const userId=typeof v==='string'?v:v.userId;
 if(typeof v!=='string'&&v.exp<Date.now()){sessions.delete(d.sessionId);saveSessions();return null}
 return users.get(userId)||null}

/* ---- Web Push (real: VAPID ES256 + RFC 8291 aes128gcm, no npm deps) ---- */
const VAPID_FILE=path.join(DATA_DIR,'vapid.json');
let _vapid=null;
function b64url(buf){return Buffer.from(buf).toString('base64url')}
function vapidKeys(){
 if(_vapid)return _vapid;
 try{const o=JSON.parse(fs.readFileSync(VAPID_FILE,'utf8'));
  if(o&&o.publicKey&&o.privateKey){_vapid=o;return _vapid}}catch{}
 const {publicKey,privateKey}=crypto.generateKeyPairSync('ec',{namedCurve:'P-256'});
 const jwkPub=publicKey.export({format:'jwk'}),jwkPriv=privateKey.export({format:'jwk'});
 const rawPub=Buffer.concat([Buffer.from([4]),Buffer.from(jwkPub.x,'base64url'),Buffer.from(jwkPub.y,'base64url')]);
 _vapid={publicKey:b64url(rawPub),privateKey:jwkPriv.d,x:jwkPub.x,y:jwkPub.y};
 try{fs.writeFileSync(VAPID_FILE,JSON.stringify(_vapid))}catch{}
 return _vapid}
function vapidPublicKey(){return vapidKeys().publicKey}
function vapidJwt(endpoint){
 const v=vapidKeys();const aud=new URL(endpoint).origin;
 const header=b64url(JSON.stringify({typ:'JWT',alg:'ES256'}));
 const payload=b64url(JSON.stringify({aud,exp:Math.floor(Date.now()/1000)+12*3600,
  sub:process.env.VAPID_SUBJECT||'mailto:support@nobichat.onrender.com'}));
 const input=header+'.'+payload;
 const key=crypto.createPrivateKey({format:'jwk',key:{kty:'EC',crv:'P-256',x:v.x,y:v.y,d:v.privateKey}});
 const sig=crypto.sign('sha256',Buffer.from(input),{key,dsaEncoding:'ieee-p1363'});
 return input+'.'+b64url(sig)}
function hkdf(salt,ikm,info,len){
 const prk=crypto.createHmac('sha256',salt).update(ikm).digest();
 const out=[];let t=Buffer.alloc(0);
 for(let i=1;Buffer.concat(out).length<len;i++){
  t=crypto.createHmac('sha256',prk).update(Buffer.concat([t,Buffer.from(info),Buffer.from([i])])).digest();
  out.push(t)}
 return Buffer.concat(out).subarray(0,len)}
function encryptPush(subscription,plaintext){
 const uaPub=Buffer.from(subscription.keys.p256dh,'base64url');
 const authSecret=Buffer.from(subscription.keys.auth,'base64url');
 const ecdh=crypto.createECDH('prime256v1');ecdh.generateKeys();
 const asPub=ecdh.getPublicKey();
 const shared=ecdh.computeSecret(uaPub);
 const salt=crypto.randomBytes(16);
 const keyInfo=Buffer.concat([Buffer.from('WebPush: info\0'),uaPub,asPub]);
 const ikm=hkdf(authSecret,shared,keyInfo,32);
 const cek=hkdf(salt,ikm,Buffer.from('Content-Encoding: aes128gcm\0'),16);
 const nonce=hkdf(salt,ikm,Buffer.from('Content-Encoding: nonce\0'),12);
 const record=Buffer.concat([Buffer.from(plaintext),Buffer.from([2])]);
 const cipher=crypto.createCipheriv('aes-128-gcm',cek,nonce);
 const enc=Buffer.concat([cipher.update(record),cipher.final(),cipher.getAuthTag()]);
 const rs=Buffer.alloc(4);rs.writeUInt32BE(4096,0);
 const header=Buffer.concat([salt,rs,Buffer.from([asPub.length]),asPub]);
 return Buffer.concat([header,enc])}
async function sendOnePush(userId,sub,payload){
 try{
  const body=encryptPush(sub,JSON.stringify(payload));
  const u=new URL(sub.endpoint);
  const status=await new Promise(resolve=>{
   const r=https.request({hostname:u.hostname,path:u.pathname+u.search,method:'POST',timeout:15000,
    headers:{'Content-Type':'application/octet-stream','Content-Encoding':'aes128gcm',
     'Content-Length':body.length,TTL:'86400',Urgency:'high',
     Authorization:'vapid t='+vapidJwt(sub.endpoint)+', k='+vapidPublicKey()}},
    res=>{res.resume();res.on('end',()=>resolve(res.statusCode))});
   r.on('error',()=>resolve(0));r.on('timeout',()=>{r.destroy();resolve(0)});
   r.write(body);r.end()});
  if(status===404||status===410){
   const u2=users.get(userId);
   if(u2){u2.pushSubs=(u2.pushSubs||[]).filter(x=>x.endpoint!==sub.endpoint);saveUsers()}}
  return status}catch(e){return 0}}
function sendWebPush(conv,m,sender){
 try{
  const body=m.heart?'Sent a heart':m.photo||m.photos?'Sent a photo':m.voice?'Sent a voice note'
   :m.poll?'Poll: '+m.poll.question:m.file?'Sent a document':(m.text||'New message').slice(0,120);
  for(const id of conv.members){
   if(id===sender.id)continue;
   const u=users.get(id);if(!u||!(u.pushSubs||[]).length)continue;
   const pref=(conv.prefs||{})[id]||{};const sn=u.smartNotif||{};
   const kw=(sn.keywords||[]).some(k=>k&&(m.text||'').toLowerCase().includes(k.toLowerCase()));
   const vip=(sn.vip||[]).includes(sender.id);
   if(pref.mute&&!(m.mentions||[]).includes(id)&&!kw&&!vip)continue;
   if(sn.quietStart&&sn.quietEnd&&!kw&&!vip&&!(m.mentions||[]).includes(id)){
    const now=new Date();const cur=now.getHours()*60+now.getMinutes();
    const [sh,sm]=sn.quietStart.split(':').map(Number),[eh,em]=sn.quietEnd.split(':').map(Number);
    const st=sh*60+sm,en=eh*60+em;const quiet=st<=en?(cur>=st&&cur<en):(cur>=st||cur<en);
    if(quiet)continue}
   const payload={title:(conv.type==='group'||conv.type==='room'?conv.name+' · ':'')+sender.name,
    body,convId:conv.id,msgId:m.id,url:'/'};
   for(const sub of u.pushSubs)sendOnePush(id,sub,payload)}
 }catch(e){}}

const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://x');
 if(url.pathname==='/events'){const sid=url.searchParams.get('sessionId');const me=auth({sessionId:sid});
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache',Connection:'keep-alive'});
  if(!me){res.end();return}const cl={res,userId:me.id};clients.add(cl);sendSSE(cl,{type:'state',state:state(me.id)});
  const hb=setInterval(()=>sendSSE(cl,{type:'ping'}),25000);
  req.on('close',()=>{clients.delete(cl);clearInterval(hb)});return}
 if(req.method==='POST'&&url.pathname.startsWith('/api/')){let b='';req.on('data',c=>{b+=c;if(b.length>12e6)req.destroy()});req.on('end',async()=>{
  let d={};try{d=JSON.parse(b)}catch{}
  const json=(code,obj)=>{const body=JSON.stringify(obj);res.writeHead(code,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)});res.end(body)};
  const p=url.pathname;
  if(p==='/api/signup'||p==='/api/login'){
   const username=String(d.username||'').trim().toLowerCase().replace(/^@/,'');
   if(!/^[a-z0-9_.]{3,20}$/.test(username))return json(400,{ok:false,error:'Username must be 3-20 letters, numbers, dot or underscore'});
   const pw=String(d.password||'');
   if(p==='/api/signup'){
    const name=String(d.name||'').trim().slice(0,30);if(!name)return json(400,{ok:false,error:'Enter your name'});
    if(pw.length<6)return json(400,{ok:false,error:'Password must be at least 6 characters'});
    if([...users.values()].some(u=>u.username===username))return json(409,{ok:false,error:'Username already taken'});
    const salt=crypto.randomBytes(16).toString('hex');
    const user={id:uid(),name,username,salt,hash:hashPw(pw,salt),note:'',noteAt:0,lastSeen:Date.now()};
    const rec=makeRecoveryKey(user,pw);
    users.set(user.id,user);convs.get('room').members.push(user.id);saveUsers();
    const tok=newSession(user.id,d.device);pushAll();return json(200,{ok:true,sessionId:tok,recoveryCode:rec.code,recoveryKey:rec.key,state:state(user.id)})}
   const user=[...users.values()].find(u=>u.username===username);
   if(!user||!user.hash)return json(401,{ok:false,error:'No account with that username'});
   const calc=Buffer.from(hashPw(pw,user.salt),'hex'),real=Buffer.from(user.hash,'hex');
   if(calc.length!==real.length||!crypto.timingSafeEqual(calc,real))return json(401,{ok:false,error:'Wrong password'});
   if(user.twoStep){const pin=String(d.pin||'');
    if(!/^\d{4,6}$/.test(pin))return json(401,{ok:false,needPin:true,error:'Enter your 2-step PIN'});
    const pc=Buffer.from(hashPw(pin,user.twoStep.salt),'hex'),pr=Buffer.from(user.twoStep.hash,'hex');
    if(pc.length!==pr.length||!crypto.timingSafeEqual(pc,pr))return json(401,{ok:false,needPin:true,error:'Wrong 2-step PIN'})}
   user.lastSeen=Date.now();if(!convs.get('room').members.includes(user.id))convs.get('room').members.push(user.id);
   const tok=newSession(user.id,d.device);pushAll();return json(200,{ok:true,sessionId:tok,state:state(user.id)})}
  if(p==='/api/join'){const name=String(d.name||'').trim().slice(0,30);if(!name)return json(400,{ok:false,error:'Name required'});
   if([...users.values()].some(u=>u.name.toLowerCase()===name.toLowerCase()))return json(409,{ok:false,error:'Name already taken, choose another'});
   const user={id:uid(),name,note:'',noteAt:0,lastSeen:Date.now()};users.set(user.id,user);saveUsers();sessions.set(user.id,{userId:user.id,exp:Date.now()+SESSION_TTL});saveSessions();
   convs.get('room').members.push(user.id);pushAll();return json(200,{ok:true,sessionId:user.id,state:state(user.id)})}
  if(p==='/api/qr-start'){cleanQr();if(qrLogins.size>200)return json(429,{ok:false,error:'Too many login codes, try again shortly'});
   const token=crypto.randomBytes(24).toString('hex');
   let code='';do{code=String(crypto.randomInt(100000,1000000))}while([...qrLogins.values()].some(x=>x.code===code));
   qrLogins.set(token,{code,exp:Date.now()+5*60000,status:'pending',userId:null,sessionId:null,created:Date.now()});
   return json(200,{ok:true,token,code,expiresIn:300})}
  if(p==='/api/qr-status'){cleanQr();const q=qrLogins.get(String(d.token||''));
   if(!q)return json(404,{ok:false,error:'Login code expired — generate a new one'});
   if(q.status==='approved'&&q.sessionId){const sid=q.sessionId;qrLogins.delete(String(d.token));
    const u=users.get(q.userId);if(!u)return json(404,{ok:false,error:'Account not found'});
    return json(200,{ok:true,status:'approved',sessionId:sid,state:state(u.id)})}
   return json(200,{ok:true,status:q.status})}

  if(p==='/api/recover'){
   let username=String(d.username||'').trim().toLowerCase().replace(/^@/,'');
   let code=String(d.code||''),payload=null;
   if(d.key){try{payload=parseRecoveryKey(d.key);username=payload.username;code=payload._code}
    catch(e){return json(400,{ok:false,error:'That recovery key is not valid — paste the full key from Profile'})}}
   if(!/^[a-z0-9_.]{3,20}$/.test(username)||normRec(code).length!==16)
    return json(400,{ok:false,error:'Enter your username and 16-character recovery code, or paste the full recovery key'});
   let user=[...users.values()].find(u=>u.username===username);
   const existed=!!user;let newRec=null;
   if(user){if(!verifyRecovery(user,code))return json(401,{ok:false,error:'Wrong recovery code for that username'})}
   else{if(!payload)return json(404,{ok:false,error:'Account not found on this server — paste the full recovery key to bring it back'});
    const salt=crypto.randomBytes(16).toString('hex');
    user={id:uid(),name:String(payload.name).slice(0,30),username,salt,
     hash:hashPw(String(payload.password),salt),note:payload.note||'',noteAt:payload.note?Date.now():0,
     bio:payload.bio||'',link:payload.link||'',avatar:payload.avatar||'',
     accent:payload.accent||'',wallpaper:payload.wallpaper||'',
     fontSize:payload.fontSize||'default',bubbleStyle:payload.bubbleStyle||'rounded',
     privacy:payload.privacy||{online:true,seen:true,dm:'everyone'},lastSeen:Date.now()};
    const rsalt=crypto.randomBytes(16).toString('hex');
    user.recovery={salt:rsalt,hash:hashPw(normRec(code),rsalt),createdAt:Date.now()};
    users.set(user.id,user);convs.get('room').members.push(user.id);saveUsers()}
   const newPw=String(d.newPassword||'');
   if(newPw){if(newPw.length<6)return json(400,{ok:false,error:'New password must be at least 6 characters'});
    user.salt=crypto.randomBytes(16).toString('hex');user.hash=hashPw(newPw,user.salt);
    newRec=makeRecoveryKey(user,newPw);saveUsers()}
   user.lastSeen=Date.now();
   if(!convs.get('room').members.includes(user.id))convs.get('room').members.push(user.id);
   const tok=newSession(user.id,d.device);pushAll();
   return json(200,{ok:true,sessionId:tok,recovered:true,recreated:!existed,
    recoveryCode:newRec?newRec.code:undefined,recoveryKey:newRec?newRec.key:(payload?String(d.key):undefined),
    deviceCred:{username:user.username,name:user.name,password:newPw||(payload?String(payload.password):'')},
    state:state(user.id)})}
  const me=auth(d);if(!me)return json(401,{ok:false,error:'invalid session'});me.lastSeen=Date.now();
  if(p==='/api/qr-approve'||p==='/api/qr-info'){cleanQr();
   const code=String(d.code||'').replace(/\D/g,'');
   const entry=[...qrLogins.entries()].find(([tok,q])=>tok===String(d.token||'')||(code&&q.code===code));
   if(!entry)return json(404,{ok:false,error:'Login code not found or expired'});
   const q=entry[1];
   if(p==='/api/qr-info')return json(200,{ok:true,code:q.code,created:q.created,status:q.status});
   if(q.status==='approved')return json(400,{ok:false,error:'This code was already approved'});
   q.status='approved';q.userId=me.id;q.sessionId=newSession(me.id,'Linked device (QR)');
   return json(200,{ok:true,approved:true,state:state(me.id)})}
  if(p==='/api/recovery-code'){
   if(!me.username)return json(400,{ok:false,error:'Recovery code needs a username account — sign up first'});
   if(me.recovery&&!d.regenerate)return json(200,{ok:true,hasRecovery:true,createdAt:me.recovery.createdAt||0,state:state(me.id)});
   if(!verifyPw(me,d.password))return json(401,{ok:false,error:'Enter your account password to '+(me.recovery?'make a new recovery code':'create your recovery code')});
   const rec=makeRecoveryKey(me,String(d.password));saveUsers();pushAll();
   return json(200,{ok:true,hasRecovery:true,recoveryCode:rec.code,recoveryKey:rec.key,state:state(me.id)})}
  if(p==='/api/recovery-refresh'){
   if(!me.username||!me.recovery)return json(400,{ok:false,error:'No recovery code yet'});
   if(!verifyRecovery(me,d.code))return json(401,{ok:false,error:'Wrong recovery code'});
   if(!verifyPw(me,d.password))return json(401,{ok:false,error:'Wrong password'});
   const rec=makeRecoveryKey(me,String(d.password),String(d.code));saveUsers();
   return json(200,{ok:true,recoveryCode:rec.code,recoveryKey:rec.key})}
  if(p==='/api/push-key')return json(200,{ok:true,publicKey:vapidPublicKey(),devices:(me.pushSubs||[]).length});
  if(p==='/api/push-subscribe'){const sub=d.subscription;
   if(!sub||typeof sub.endpoint!=='string'||!sub.endpoint.startsWith('https://')||!sub.keys||!sub.keys.p256dh||!sub.keys.auth)
    return json(400,{ok:false,error:'Invalid push subscription'});
   me.pushSubs=(me.pushSubs||[]).filter(x=>x.endpoint!==sub.endpoint);
   me.pushSubs.push({endpoint:sub.endpoint.slice(0,1000),keys:{p256dh:String(sub.keys.p256dh).slice(0,200),auth:String(sub.keys.auth).slice(0,100)},at:Date.now()});
   me.pushSubs=me.pushSubs.slice(-10);saveUsers();
   return json(200,{ok:true,devices:me.pushSubs.length,state:state(me.id)})}
  if(p==='/api/push-unsubscribe'){const ep=String(d.endpoint||'');
   me.pushSubs=(me.pushSubs||[]).filter(x=>x.endpoint!==ep);saveUsers();
   return json(200,{ok:true,devices:me.pushSubs.length,state:state(me.id)})}
  if(p==='/api/backup-status')return json(200,{ok:true,backupStatus:{...backupStatus},users:users.size});
  if(p==='/api/backup-github-now'){if(!backupStatus.githubConfigured)
    return json(400,{ok:false,error:backupStatus.needsPassphrase?'Set BACKUP_PASSPHRASE in Render env to enable encrypted GitHub backup':'Set GITHUB_TOKEN and BACKUP_PASSPHRASE in Render env to enable encrypted GitHub backup'});
   const ok=await githubBackupNow();
   return json(ok?200:502,{ok,backupStatus:{...backupStatus},error:ok?undefined:backupStatus.error})}
  if(p==='/api/state')return json(200,{ok:true,state:state(me.id)});
  if(p==='/api/logout'){sessions.delete(d.sessionId);saveSessions();return json(200,{ok:true})}
  if(p==='/api/conv-pref'){const c=convs.get(d.convId);if(!c||!c.members.includes(me.id))return json(403,{ok:false});
   c.prefs=c.prefs||{};const pf=c.prefs[me.id]=c.prefs[me.id]||{};
   if(typeof d.wallpaper==='string')pf.wallpaper=d.wallpaper.slice(0,20);if(typeof d.personalTheme==='string')pf.personalTheme=d.personalTheme.slice(0,20);
   if('pin'in d){if(d.pin&&!pf.pin){const pinnedCount=[...convs.values()].filter(x=>x.members.includes(me.id)&&(x.prefs||{})[me.id]?.pin).length;
     if(pinnedCount>=5)return json(400,{ok:false,error:'Maximum 5 pinned chats — unpin one first'});
     pf.pinOrder=Date.now()}pf.pin=!!d.pin;if(!pf.pin)pf.pinOrder=0}
   if(Array.isArray(d.pinOrder)){const ids=d.pinOrder.filter(id=>{const x=convs.get(id);return x&&x.members.includes(me.id)&&(x.prefs||{})[me.id]?.pin});
    ids.forEach((id,i)=>{convs.get(id).prefs[me.id].pinOrder=i+1})}
   if('wallpaperBlur'in d)pf.wallpaperBlur=Math.max(0,Math.min(24,+d.wallpaperBlur||0));
   if('fav'in d)pf.fav=!!d.fav;if('mute'in d)pf.mute=!!d.mute;if('archive'in d)pf.archive=!!d.archive;
   if(d.markUnread){const ms=msgs.filter(m=>m.convId===c.id&&!m.deleted&&m.senderId!==me.id);
    const r=reads.get(c.id)||{};r[me.id]=ms.length?ms[ms.length-1].time-1:0;reads.set(c.id,r)}
   return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/dm'){const other=users.get(d.userId);if(!other||other.id===me.id)return json(400,{ok:false});
   if(other.privacy?.dm==='nobody')return json(403,{ok:false,error:'This person is not accepting new messages'});
   if((other.blocked||[]).includes(me.id))return json(403,{ok:false,error:'You cannot message this person'});
   let c=[...convs.values()].find(c=>c.type==='dm'&&c.members.includes(me.id)&&c.members.includes(other.id));
   if(!c){c={id:uid(),type:'dm',name:'',members:[me.id,other.id],created:Date.now(),theme:'default',pins:[]};convs.set(c.id,c)}
   pushAll();return json(200,{ok:true,convId:c.id,state:state(me.id)})}
  if(p==='/api/group'){const ids=[...new Set((d.memberIds||[]).filter(id=>users.has(id)&&id!==me.id))];
   if(!ids.length)return json(400,{ok:false,error:'Select at least one person'});
   const c={id:uid(),type:'group',name:String(d.name||'').trim().slice(0,40)||'Group',members:[me.id,...ids],created:Date.now(),theme:'default',pins:[],adminId:me.id};
   convs.set(c.id,c);pushAll();return json(200,{ok:true,convId:c.id,state:state(me.id)})}
  if(p==='/api/note'){me.note=String(d.text||'').trim().slice(0,60);me.noteAt=Date.now();saveUsers();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/rename'){const name=String(d.name||'').trim().slice(0,30);if(!name)return json(400,{ok:false});
   if([...users.values()].some(u=>u.id!==me.id&&u.name.toLowerCase()===name.toLowerCase()))return json(409,{ok:false,error:'Name already taken'});
   me.name=name;saveUsers();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/group-add'||p==='/api/group-remove'||p==='/api/group-leave'){
   const c=convs.get(d.convId);
   if(!c||c.type!=='group')return json(400,{ok:false,error:'Not a group'});
   if(!c.members.includes(me.id))return json(403,{ok:false,error:'You are not in this group'});
   if(p==='/api/group-leave'){c.members=c.members.filter(id=>id!==me.id);
    if(c.adminId===me.id)c.adminId=c.members[0]||null;
    if(!c.members.length)convs.delete(c.id);
    pushAll();return json(200,{ok:true,state:state(me.id)})}
   if(c.adminId&&c.adminId!==me.id)return json(403,{ok:false,error:'Only the group admin can add or remove people'});
   const target=users.get(d.userId);if(!target)return json(404,{ok:false,error:'User not found'});
   if(p==='/api/group-add'){if(c.members.includes(target.id))return json(400,{ok:false,error:'Already in group'});
    c.members.push(target.id)}
   else{if(target.id===me.id)return json(400,{ok:false,error:'Use Leave group for yourself'});
    c.members=c.members.filter(id=>id!==target.id)}
   pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/profile'){
   if(d.name!==undefined){const name=String(d.name).trim().slice(0,30);if(!name)return json(400,{ok:false,error:'Name required'});
    if([...users.values()].some(u=>u.id!==me.id&&u.name.toLowerCase()===name.toLowerCase()))return json(409,{ok:false,error:'Name already taken'});me.name=name}
   if(d.username!==undefined&&me.username){const un=String(d.username).trim().toLowerCase().replace(/^@/,'');
    if(!/^[a-z0-9_.]{3,20}$/.test(un))return json(400,{ok:false,error:'Username must be 3-20 letters, numbers, dot or underscore'});
    if([...users.values()].some(u=>u.id!==me.id&&u.username===un))return json(409,{ok:false,error:'Username already taken'});me.username=un}
   if(d.bio!==undefined)me.bio=String(d.bio).trim().slice(0,150);
   if(d.link!==undefined){let link=String(d.link).trim().slice(0,120);if(link&&!/^https?:\/\//i.test(link))link='https://'+link;me.link=link}
   if(d.avatar!==undefined){const av=String(d.avatar||'');
    if(av&&!av.startsWith('data:image/'))return json(400,{ok:false,error:'Choose an image file for your profile photo'});
    if(av&&av.length>=2e6)return json(400,{ok:false,error:'Profile photo too large — choose a smaller photo (same limit as chat photos)'});
    me.avatar=av}
   saveUsers();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/privacy'){me.privacy=me.privacy||{online:true,seen:true};
   if('online'in d)me.privacy.online=!!d.online;if('seen'in d)me.privacy.seen=!!d.seen;if(d.dm==='everyone'||d.dm==='nobody')me.privacy.dm=d.dm;
   saveUsers();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/prefs'){if(typeof d.accent==='string')me.accent=d.accent.slice(0,20);if(typeof d.wallpaper==='string')me.wallpaper=d.wallpaper.slice(0,20);if('verified'in d)me.verified=!!d.verified;if(['small','default','large'].includes(d.fontSize))me.fontSize=d.fontSize;if(['rounded','sharp','pill'].includes(d.bubbleStyle))me.bubbleStyle=d.bubbleStyle;if('autoArchiveDays'in d)me.autoArchiveDays=Math.max(0,Math.min(365,+d.autoArchiveDays||0));if('mediaAutoDownload'in d)me.mediaAutoDownload=!!d.mediaAutoDownload;if('wallpaperBlur'in d)me.wallpaperBlur=Math.max(0,Math.min(24,+d.wallpaperBlur||0));saveUsers();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/block'){const target=users.get(d.userId);if(!target||target.id===me.id)return json(400,{ok:false});
   me.blocked=me.blocked||[];const on=d.block!==false;
   me.blocked=on?[...new Set([...me.blocked,target.id])]:me.blocked.filter(id=>id!==target.id);
   saveUsers();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/follow'){const target=users.get(d.userId);if(!target||target.id===me.id)return json(400,{ok:false,error:'Person not found'});
   me.following=me.following||[];const on=d.follow!==false&&!me.following.includes(target.id);
   me.following=on?[...me.following,target.id]:me.following.filter(id=>id!==target.id);
   if(on)notify(target.id,'follow',me.id,me.name+' started following you');
   saveUsers();pushAll();return json(200,{ok:true,following:on,state:state(me.id)})}
  if(p==='/api/post-create'){const caption=String(d.caption||'').trim().slice(0,500);
   if(d.photo&&!(typeof d.photo==='string'&&d.photo.startsWith('data:image/')&&d.photo.length<2e6))return json(400,{ok:false,error:'Choose a smaller image'});
   if(!caption&&!d.photo)return json(400,{ok:false,error:'Add a photo or caption'});
   const post={id:uid(),userId:me.id,caption,photo:d.photo||null,time:Date.now(),likes:[],comments:[]};
   posts.push(post);saveData();pushAll();return json(200,{ok:true,postId:post.id,state:state(me.id)})}
  if(p==='/api/post-like'){const post=posts.find(x=>x.id===d.postId);if(!post)return json(404,{ok:false,error:'Post not found'});
   const on=!post.likes.includes(me.id);post.likes=on?[...post.likes,me.id]:post.likes.filter(id=>id!==me.id);
   if(on)notify(post.userId,'like',me.id,me.name+' liked your post',{postId:post.id});
   saveData();pushAll();return json(200,{ok:true,liked:on,state:state(me.id)})}
  if(p==='/api/post-comment'){const post=posts.find(x=>x.id===d.postId);const text=String(d.text||'').trim().slice(0,500);
   if(!post)return json(404,{ok:false,error:'Post not found'});if(!text)return json(400,{ok:false,error:'Write a comment'});
   post.comments.push({id:uid(),userId:me.id,text,time:Date.now()});notify(post.userId,'comment',me.id,me.name+' commented: '+text,{postId:post.id});saveData();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/post-delete'){const i=posts.findIndex(x=>x.id===d.postId&&x.userId===me.id);if(i<0)return json(404,{ok:false});
   posts.splice(i,1);saveData();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/story-add'){const text=String(d.text||'').trim().slice(0,200);
   if(d.photo&&!(typeof d.photo==='string'&&d.photo.startsWith('data:image/')&&d.photo.length<2e6))return json(400,{ok:false,error:'Choose a smaller image'});
   if(!text&&!d.photo)return json(400,{ok:false,error:'Add text or a photo'});
   const st={id:uid(),userId:me.id,text,photo:d.photo||null,audience:d.audience==='close'?'close':'everyone',time:Date.now(),viewers:[]};
   stories.push(st);pushAll();return json(200,{ok:true,storyId:st.id,state:state(me.id)})}
  if(p==='/api/story-view'){const st=stories.find(x=>x.id===d.storyId&&Date.now()-x.time<864e5);
   if(!st)return json(404,{ok:false,error:'Story expired'});
   if(st.audience==='close'&&st.userId!==me.id&&!(users.get(st.userId)?.closeFriends||[]).includes(me.id))return json(403,{ok:false});
   if(st.userId!==me.id&&!st.viewers.includes(me.id))st.viewers.push(me.id);
   pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/story-reply'){const st=stories.find(x=>x.id===d.storyId&&Date.now()-x.time<864e5);
   const text=String(d.text||'').trim().slice(0,2000);if(!st||!text)return json(400,{ok:false,error:'Story expired or reply empty'});
   if(st.userId===me.id)return json(400,{ok:false,error:'Cannot reply to your own story'});
   if(st.audience==='close'&&!(users.get(st.userId)?.closeFriends||[]).includes(me.id))return json(403,{ok:false});
   const other=users.get(st.userId);if(!other)return json(404,{ok:false});
   let c=[...convs.values()].find(c=>c.type==='dm'&&c.members.includes(me.id)&&c.members.includes(other.id));
   if(!c){c={id:uid(),type:'dm',name:'',members:[me.id,other.id],created:Date.now(),theme:'default',pins:[]};convs.set(c.id,c)}
   const m={id:uid(),convId:c.id,senderId:me.id,text,photo:null,voice:null,heart:false,unsent:false,replyTo:{id:st.id,name:other.name,text:'Story: '+(st.text||'Photo').slice(0,80)},edited:false,vanish:false,poll:null,time:Date.now(),deleted:false,mentions:[],storyReply:true};
   msgs.push(m);pushAll();return json(200,{ok:true,convId:c.id,state:state(me.id)})}
  if(p==='/api/close-friends'){const target=users.get(d.userId);if(!target||target.id===me.id)return json(400,{ok:false});
   me.closeFriends=me.closeFriends||[];const on=d.on!==false&&!me.closeFriends.includes(target.id);
   me.closeFriends=on?[...me.closeFriends,target.id]:me.closeFriends.filter(id=>id!==target.id);
   saveUsers();pushAll();return json(200,{ok:true,close:on,state:state(me.id)})}
  if(p==='/api/profile-view'){const target=users.get(d.userId);if(!target||target.id===me.id)return json(200,{ok:true});
   target.profileVisitors=target.profileVisitors||[];
   target.profileVisitors=target.profileVisitors.filter(v=>v.id!==me.id);target.profileVisitors.push({id:me.id,time:Date.now()});
   target.profileVisitors=target.profileVisitors.slice(-100);saveUsers();pushAll();return json(200,{ok:true})}
  if(p==='/api/channel-create'){const name=String(d.name||'').trim().slice(0,40);if(!name)return json(400,{ok:false,error:'Channel name required'});
   const c={id:uid(),type:'channel',name,desc:String(d.desc||'').trim().slice(0,120),members:[me.id],created:Date.now(),theme:'default',pins:[],adminId:me.id,inviteCode:crypto.randomBytes(6).toString('hex')};
   convs.set(c.id,c);pushAll();return json(200,{ok:true,convId:c.id,state:state(me.id)})}
  if(p==='/api/channel-follow'){const c=convs.get(d.convId);if(!c||c.type!=='channel')return json(404,{ok:false,error:'Channel not found'});
   const follow=d.follow!==false;
   if(follow&&!c.members.includes(me.id))c.members.push(me.id);
   if(!follow&&c.adminId!==me.id)c.members=c.members.filter(id=>id!==me.id);
   pushAll();return json(200,{ok:true,following:c.members.includes(me.id),state:state(me.id)})}
  if(p==='/api/disappearing'){const c=convs.get(d.convId);if(!c||!c.members.includes(me.id))return json(403,{ok:false});
   const t=+d.timer;if(!(t===0||(t>=1&&t<=7*86400)))return json(400,{ok:false,error:'Choose Off, 24 hours or 7 days'});
   c.disappearing=t;pushToMembers(c.id);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/invite-create'){const c=convs.get(d.convId);
   if(!c||(c.type!=='group'&&c.type!=='channel')||!c.members.includes(me.id))return json(403,{ok:false,error:'Invite links work for groups and channels'});
   if(!c.inviteCode||d.regenerate){if(d.regenerate&&c.adminId&&c.adminId!==me.id)return json(403,{ok:false,error:'Only admin can reset the link'});
    c.inviteCode=crypto.randomBytes(6).toString('hex')}
   pushToMembers(c.id);return json(200,{ok:true,inviteCode:c.inviteCode,state:state(me.id)})}
  if(p==='/api/join-invite'){const code=String(d.code||'').trim().toLowerCase().replace(/.*invite=/,'').replace(/[^a-f0-9]/g,'');
   const c=[...convs.values()].find(x=>x.inviteCode&&x.inviteCode===code);
   if(!c)return json(404,{ok:false,error:'Invite link is invalid or expired'});
   if(!c.members.includes(me.id))c.members.push(me.id);
   pushAll();return json(200,{ok:true,convId:c.id,state:state(me.id)})}
  const conv=convs.get(d.convId);
  if(p==='/api/typing'){if(conv&&conv.members.includes(me.id)){const t=typingMap.get(conv.id)||{};if(d.on)t[me.id]=Date.now();else delete t[me.id];typingMap.set(conv.id,t);pushToMembers(conv.id)}return json(200,{ok:true})}
  if(p==='/api/seen'){if(conv&&conv.members.includes(me.id)){if(me.privacy?.seen!==false){const r=reads.get(conv.id)||{};r[me.id]=Date.now();reads.set(conv.id,r)}
    // vanish: dusre ke vanish messages seen hote hi gayab
    const seenIds=Array.isArray(d.seenIds)?new Set(d.seenIds.map(String)):null;
    for(const m of msgs)if(m.convId===conv.id&&m.vanish&&!m.deleted&&m.senderId!==me.id&&(!seenIds||seenIds.has(m.id)))m.deleted=true;
    pushToMembers(conv.id)}return json(200,{ok:true})}
  if(p==='/api/send'){if(!conv||!conv.members.includes(me.id))return json(403,{ok:false});
   if(conv.type==='channel'&&conv.adminId!==me.id)return json(403,{ok:false,error:'Only the channel admin can post'});
   if(conv.type==='group'&&(conv.mutedMembers||[]).includes(me.id)&&conv.adminId!==me.id&&!(conv.admins||[]).includes(me.id))return json(403,{ok:false,error:'You are muted in this group by an admin'});
   if(conv.type==='group'&&conv.slowMode&&conv.adminId!==me.id&&!(conv.admins||[]).includes(me.id)){
    const mine=msgs.filter(m=>m.convId===conv.id&&m.senderId===me.id&&!m.deleted);
    const last=mine[mine.length-1];const wait=last?Math.ceil((last.time+conv.slowMode*1000-Date.now())/1000):0;
    if(wait>0)return json(429,{ok:false,error:'Slow mode is on — wait '+wait+'s before sending again',retryAfter:wait})}
   if(conv.type==='dm'){const oid=conv.members.find(id=>id!==me.id);const ou=users.get(oid);
    if((me.blocked||[]).includes(oid))return json(403,{ok:false,error:'You blocked this person — unblock to message'});
    if(ou&&(ou.blocked||[]).includes(me.id))return json(403,{ok:false,error:'You cannot message this person'})}
   const text=String(d.text||'').trim().slice(0,2000);const voice=typeof d.voice==='string'&&d.voice.startsWith('data:audio/')&&d.voice.length<2e6?d.voice:null;
   if(d.photo&&!(typeof d.photo==='string'&&d.photo.startsWith('data:image/')))return json(400,{ok:false,error:'Choose an image file'});
   if(typeof d.photo==='string'&&d.photo.length>=2e6)return json(400,{ok:false,error:'Photo too large — choose a smaller photo (same limit as profile photo)'});
   const photo=typeof d.photo==='string'&&d.photo.startsWith('data:image/')&&d.photo.length<2e6?d.photo:null;
   let photos=null;
   if(Array.isArray(d.photos)&&d.photos.length){if(d.photos.length>10)return json(400,{ok:false,error:'Maximum 10 photos in one album'});
    if(d.photos.some(x=>typeof x!=='string'||!x.startsWith('data:image/')||x.length>=2e6))return json(400,{ok:false,error:'One photo is too large or not an image'});
    photos=d.photos}
   const viewOnce=!!d.viewOnce&&(!!photo||!!photos);
   let poll=null;if(d.poll&&d.poll.question&&Array.isArray(d.poll.options)){const opts=d.poll.options.map(o=>String(o).trim().slice(0,60)).filter(Boolean).slice(0,6);
    if(opts.length>=2)poll={question:String(d.poll.question).trim().slice(0,120),anonymous:!!d.poll.anonymous,options:opts.map(t=>({text:t,votes:[]}))}}
   const effect=['confetti','hearts'].includes(d.effect)?d.effect:null;
   let location=null;if(d.location&&isFinite(+d.location.lat)&&isFinite(+d.location.lng)&&Math.abs(+d.location.lat)<=90&&Math.abs(+d.location.lng)<=180)
    location={lat:+d.location.lat,lng:+d.location.lng,label:String(d.location.label||'Shared location').slice(0,80)};
   let contact=null;if(d.contact){const cu=users.get(d.contact.userId);
    if(cu)contact={userId:cu.id,name:cu.name,username:cu.username||'',avatar:cu.avatar||'',verified:!!cu.verified}}
   const STICKERS=['smile','heart','star','fire','thumbs','party','cat','rocket'];
   const sticker=STICKERS.includes(d.sticker)?d.sticker:null;
   let file=null;if(d.file){const fn=String(d.file.name||'document').slice(0,120);const mime=String(d.file.mime||'application/octet-stream').slice(0,80);const data=String(d.file.data||'');
    if(!data.startsWith('data:')||data.length>=2e6)return json(400,{ok:false,error:'Document too large — choose a file under about 1.4 MB'});
    if(!/\.(pdf|txt|md|csv|json|doc|docx|xls|xlsx|ppt|pptx|zip)$/i.test(fn))return json(400,{ok:false,error:'Only PDF, text, office or ZIP documents are supported'});
    file={name:fn,mime,data,size:+d.file.size||0}}
   const clientMsgId=typeof d.clientMsgId==='string'?d.clientMsgId.slice(0,80):null;
   if(clientMsgId){const old=msgs.find(m=>m.senderId===me.id&&m.clientMsgId===clientMsgId&&!m.deleted);if(old)return json(200,{ok:true,duplicate:true,msgId:old.id,state:state(me.id)})}
   const secret=(d.secret&&typeof d.secret.data==='string'&&d.secret.data.length<20000)?{iv:String(d.secret.iv||'').slice(0,100),data:d.secret.data}:null;
   const clip=(d.clip&&typeof d.clip.url==='string'&&/^https?:\/\//.test(d.clip.url))?{url:d.clip.url.slice(0,500),title:String(d.clip.title||'Saved clip').slice(0,120)}:null;
   if(!text&&!photo&&!photos&&!voice&&!d.heart&&!poll&&!location&&!contact&&!sticker&&!file&&!secret&&!clip)return json(400,{ok:false});
   let replyTo=null;if(d.replyToId){const rm=msgs.find(m=>m.id===d.replyToId&&m.convId===conv.id&&!m.deleted);
    if(rm)replyTo={id:rm.id,name:users.get(rm.senderId)?.name||'?',text:replyPreview(rm)}}
   const mentionEveryone=(conv.type==='group'||conv.type==='room'||conv.type==='channel')&&/@everyone\b/i.test(text);
   const mentions=mentionEveryone?conv.members.filter(id=>id!==me.id)
    :conv.members.filter(id=>id!==me.id&&users.get(id)?.username&&new RegExp('@'+users.get(id).username.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b','i').test(text));
   const m={id:uid(),convId:conv.id,senderId:me.id,text,photo:photos?null:photo,photos,viewOnce,spoiler:!!d.spoiler&&(!!photo||!!photos),voiceTranscript:voice?String(d.voiceTranscript||'').trim().slice(0,1000):'',viewedBy:[],voice,heart:!!d.heart,unsent:false,replyTo,edited:false,vanish:!!d.vanish,poll,time:Date.now(),deleted:false,mentions,mentionEveryone,forwarded:!!d.forwarded,forwardedCount:0,linkPreview:null,effect,location,contact,sticker,file,secret,clip,threadId:typeof d.threadId==='string'?d.threadId.slice(0,64):null,clientMsgId,editHistory:[],expiresAt:conv.disappearing?Date.now()+conv.disappearing*1000:null};
   const urlM=text.match(/https?:\/\/[^\s<>"']+/i);
   if(urlM&&!m.vanish){try{const u=new URL(urlM[0]);const host=u.hostname.toLowerCase();
    if(!/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|::1|.*\.local)$/.test(host)){
     const lib=u.protocol==='https:'?https:http;
     const rq=lib.get(u,{timeout:6000,headers:{'User-Agent':'Mozilla/5.0 NobiChat'}},r=>{let body='';
      r.on('data',c=>{body+=c;if(body.length>120000)r.destroy()});
      r.on('end',()=>{const tm=body.match(/<title[^>]*>([^<]{1,200})<\/title>/i);
       m.linkPreview={url:u.href,host:u.hostname,title:tm?tm[1].replace(/\s+/g,' ').trim().slice(0,120):u.hostname};
       pushToMembers(conv.id)})});
     rq.on('error',()=>{});rq.on('timeout',()=>rq.destroy())}}catch{}}
   msgs.push(m);if(msgs.length>2000)msgs.splice(0,msgs.length-2000);
   for(const mid of mentions)notify(mid,'mention',me.id,mentionEveryone?me.name+' mentioned everyone: '+text:me.name+' mentioned you: '+text,{convId:conv.id,msgId:m.id});
   sendWebPush(conv,m,me);
   if(m.vanish)setTimeout(()=>{if(!m.deleted){m.deleted=true;pushToMembers(conv.id)}},3600e3);
   const r=reads.get(conv.id)||{};r[me.id]=Date.now();reads.set(conv.id,r);
   pushToMembers(conv.id);maybeAutoReply(conv,me,m);return json(200,{ok:true,state:state(me.id)})}
  const msg=msgs.find(m=>m.id===d.msgId&&!m.deleted);
  if(p==='/api/react'){if(!msg)return json(404,{ok:false});const c=convs.get(msg.convId);if(!c.members.includes(me.id))return json(403,{ok:false});
   const r=reactions.get(msg.id)||{};if(r[me.id]===d.emoji)delete r[me.id];else r[me.id]=[...String(d.emoji||'❤️')].slice(0,8).join('');
   reactions.set(msg.id,r);if(r[me.id])notify(msg.senderId,'reaction',me.id,me.name+' reacted '+r[me.id]+' to your message',{convId:msg.convId,msgId:msg.id});pushToMembers(msg.convId);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/poll-vote'){if(!msg||!msg.poll)return json(404,{ok:false,error:'Poll not found'});
   const c=convs.get(msg.convId);if(!c||!c.members.includes(me.id))return json(403,{ok:false});
   const opt=msg.poll.options[+d.option];if(!opt)return json(400,{ok:false,error:'Invalid option'});
   for(const o of msg.poll.options)o.votes=o.votes.filter(id=>id!==me.id);
   opt.votes.push(me.id);pushToMembers(msg.convId);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/edit'){if(!msg)return json(404,{ok:false});if(msg.senderId!==me.id)return json(403,{ok:false,error:'not owner'});
   if(msg.vanish)return json(403,{ok:false,error:'Vanish message cannot be edited'});
   const text=String(d.text||'').trim().slice(0,2000);
   const isCaption=!!(msg.photo||(msg.photos&&msg.photos.length));
   if(!text&&!isCaption)return json(400,{ok:false,error:'Message cannot be empty'});
   if(text!==msg.text){msg.editHistory=msg.editHistory||[];msg.editHistory.push({text:msg.text,time:Date.now()});msg.editHistory=msg.editHistory.slice(-20)}msg.text=text;msg.edited=true;msg.editedAt=Date.now();pushToMembers(msg.convId);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/delete'||p==='/api/unsend'){if(!msg)return json(404,{ok:false});if(msg.senderId!==me.id)return json(403,{ok:false});
   msg.unsent=true;msg.text='';msg.photo=null;msg.photos=null;msg.viewOnce=false;msg.voice=null;msg.heart=false;msg.poll=null;msg.location=null;msg.contact=null;msg.sticker=null;msg.effect=null;msg.file=null;reactions.delete(msg.id);
   const cc=convs.get(msg.convId);if(cc)cc.pins=(cc.pins||[]).filter(id=>id!==msg.id);
   for(const m of msgs)if(m.replyTo&&m.replyTo.id===msg.id)m.replyTo.text='Message unsent';
   pushToMembers(msg.convId);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/pin'){if(!msg)return json(404,{ok:false});const c=convs.get(msg.convId);if(!c.members.includes(me.id))return json(403,{ok:false});
   c.pins=c.pins||[];if(c.pins.includes(msg.id))c.pins=c.pins.filter(id=>id!==msg.id);
   else{if(msg.unsent)return json(400,{ok:false,error:'Unsent message cannot be pinned'});
    if(c.pins.length>=3)return json(400,{ok:false,error:'Max 3 pinned messages — unpin one first'});c.pins.push(msg.id)}
   pushToMembers(msg.convId);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/star'){if(!msg)return json(404,{ok:false});const c=convs.get(msg.convId);if(!c||!c.members.includes(me.id))return json(403,{ok:false});
   me.starred=me.starred||[];const on=d.star!==false&&!me.starred.includes(msg.id);
   me.starred=on?[...me.starred,msg.id]:me.starred.filter(id=>id!==msg.id);saveUsers();
   return json(200,{ok:true,starred:on,state:state(me.id)})}
  if(p==='/api/forward'){if(!msg||msg.unsent)return json(404,{ok:false});if(msg.viewOnce)return json(400,{ok:false,error:'View once photos cannot be forwarded'});
   const src=convs.get(msg.convId);if(!src||!src.members.includes(me.id))return json(403,{ok:false});
   const targets=[...new Set(Array.isArray(d.convIds)?d.convIds:[d.convId])].map(id=>convs.get(id)).filter(c=>c&&c.members.includes(me.id)&&(c.type!=='channel'||c.adminId===me.id));
   if(!targets.length)return json(400,{ok:false,error:'Select a chat'});
   for(const tc of targets){const nm={id:uid(),convId:tc.id,senderId:me.id,text:msg.text||'',photo:msg.photo||null,photos:msg.photos||null,viewOnce:false,viewedBy:[],voice:msg.voice||null,voiceTranscript:msg.voiceTranscript||'',spoiler:!!msg.spoiler,heart:!!msg.heart,unsent:false,replyTo:null,edited:false,vanish:false,poll:null,time:Date.now(),deleted:false,mentions:[],forwarded:true,forwardedCount:(msg.forwardedCount||0)+1,linkPreview:msg.linkPreview||null,effect:msg.effect||null,location:msg.location||null,contact:msg.contact||null,sticker:msg.sticker||null,file:msg.file||null,editHistory:[]};
    msgs.push(nm);msg.forwardedCount=(msg.forwardedCount||0)+1;
    const r=reads.get(tc.id)||{};r[me.id]=Date.now();reads.set(tc.id,r);pushToMembers(tc.id)}
   pushToMembers(msg.convId);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/theme'){if(!conv||!conv.members.includes(me.id))return json(403,{ok:false});
   const THEMES=['default','sunset','ocean','forest','royal','rose','midnight','peach'];
   if(!THEMES.includes(d.theme))return json(400,{ok:false,error:'Unknown theme'});
   conv.theme=d.theme;pushToMembers(conv.id);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/schedule'){if(!conv||!conv.members.includes(me.id))return json(403,{ok:false});
   if(conv.type==='channel'&&conv.adminId!==me.id)return json(403,{ok:false,error:'Only the channel admin can post'});
   const text=String(d.text||'').trim().slice(0,2000);const at=+d.at;
   if(!text)return json(400,{ok:false,error:'Message required'});
   if(!at||at<Date.now()+1000||at>Date.now()+7*864e5)return json(400,{ok:false,error:'Pick a time within next 7 days'});
   scheduled.push({id:uid(),convId:conv.id,senderId:me.id,text,at,vanish:!!d.vanish,replyToId:d.replyToId||null});saveScheduled();
   pushToMembers(conv.id);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/schedule-cancel'){const i=scheduled.findIndex(x=>x.id===d.id&&x.senderId===me.id);
   if(i<0)return json(404,{ok:false});const convId=scheduled[i].convId;scheduled.splice(i,1);saveScheduled();
   pushToMembers(convId);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/export'){const fmt=d.format==='json'?'json':'txt';
   let list;
   if(d.convId){const c=convs.get(d.convId);if(!c||!c.members.includes(me.id))return json(403,{ok:false,error:'Chat not found'});list=[c]}
   else list=[...convs.values()].filter(c=>c.members.includes(me.id));
   const convName=c=>c.type==='saved'?'Saved messages':c.type==='dm'?(users.get(c.members.find(id=>id!==me.id))?.name||'Chat'):c.name;
   const rows=[];
   for(const c of list)for(const m of msgs.filter(x=>x.convId===c.id&&!x.deleted))
    rows.push({chat:convName(c),sender:users.get(m.senderId)?.name||'?',time:new Date(m.time).toISOString(),
     text:m.unsent?'[Message unsent]':m.location?'[Location] '+m.location.lat+','+m.location.lng:m.contact?'[Contact] '+m.contact.name+' @'+m.contact.username:m.sticker?'[Sticker] '+m.sticker:m.heart?'[Heart]':m.poll?'[Poll] '+m.poll.question:m.file?'[Document] '+m.file.name:m.voice?'[Voice note]':m.viewOnce?'[View once photo]':(m.photos&&m.photos.length)?'['+m.photos.length+' photos]'+(m.text?' '+m.text:''):m.photo?'[Photo]'+(m.text?' '+m.text:''):m.text,
     forwarded:!!m.forwarded,edited:!!m.edited});
   rows.sort((a,b)=>a.time<b.time?-1:1);
   const stamp=new Date().toISOString().slice(0,10);
   const content=fmt==='json'?JSON.stringify({app:'Nobi Chat',exportedAt:new Date().toISOString(),messages:rows},null,2)
    :'Nobi Chat export — '+stamp+'\n\n'+rows.map(r=>'['+r.time.replace('T',' ').slice(0,16)+'] '+r.chat+' · '+r.sender+': '+r.text+(r.forwarded?' (forwarded)':'')).join('\n')+'\n';
   return json(200,{ok:true,format:fmt,filename:'nobichat-'+(d.convId?'chat':'all-chats')+'-'+stamp+'.'+fmt,content,count:rows.length})}
  if(p==='/api/call-signal'){const kind=String(d.kind||'');
   if(!['offer','answer','ice','end','reject','busy','ringing','screen-offer','screen-answer'].includes(kind))return json(400,{ok:false,error:'Bad call signal'});
   let target=null;
   if(d.convId){const c=convs.get(d.convId);if(!c||c.type!=='dm'||!c.members.includes(me.id))return json(403,{ok:false,error:'Calls work in direct chats'});
    target=users.get(c.members.find(id=>id!==me.id))}
   else target=users.get(d.toUserId);
   if(!target||target.id===me.id)return json(404,{ok:false,error:'Person not found'});
   if((target.blocked||[]).includes(me.id)||(me.blocked||[]).includes(target.id))return json(403,{ok:false,error:'Cannot call this person'});
   let delivered=0;
   for(const cl of clients)if(cl.userId===target.id){sendSSE(cl,{type:'call',kind,callId:String(d.callId||'').slice(0,64),
    from:{id:me.id,name:me.name,username:me.username||'',avatar:me.avatar||''},convId:d.convId||null,
    video:!!d.video,sdp:d.sdp||null,candidate:d.candidate||null});delivered++}
   return json(200,{ok:true,delivered:delivered>0})}


  if(p==='/api/board'){if(!conv||!conv.members.includes(me.id))return json(403,{ok:false});
   conv.board=conv.board||{notes:[],checklist:[],canvas:''};const b=conv.board;
   if(d.action==='note-add'){const t=String(d.text||'').trim().slice(0,500);if(!t)return json(400,{ok:false,error:'Write a note first'});
    b.notes.unshift({id:uid(),text:t,by:me.name,byId:me.id,time:Date.now()});b.notes=b.notes.slice(0,100)}
   else if(d.action==='note-del')b.notes=b.notes.filter(x=>x.id!==d.id);
   else if(d.action==='check-add'){const t=String(d.text||'').trim().slice(0,200);if(!t)return json(400,{ok:false,error:'Write a task first'});
    b.checklist.push({id:uid(),text:t,done:false,by:me.name});b.checklist=b.checklist.slice(0,200)}
   else if(d.action==='check-toggle'){const it=b.checklist.find(x=>x.id===d.id);if(it){it.done=!it.done;it.doneBy=it.done?me.name:''}}
   else if(d.action==='check-del')b.checklist=b.checklist.filter(x=>x.id!==d.id);
   else if(d.action==='canvas'){const img=String(d.canvas||'');if(img&&!(img.startsWith('data:image/')&&img.length<1500000))return json(400,{ok:false,error:'Canvas too large'});
    b.canvas=img;b.canvasBy=me.name;b.canvasAt=Date.now()}
   else return json(400,{ok:false,error:'Unknown board action'});
   pushToMembers(conv.id);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/live-location'){if(!conv||!conv.members.includes(me.id))return json(403,{ok:false});
   conv.liveLoc=conv.liveLoc||{};
   if(d.stop){delete conv.liveLoc[me.id]}
   else{if(!isFinite(+d.lat)||!isFinite(+d.lng)||Math.abs(+d.lat)>90||Math.abs(+d.lng)>180)return json(400,{ok:false,error:'Invalid location'});
    const mins=Math.max(1,Math.min(480,+d.minutes||60));
    conv.liveLoc[me.id]={lat:+d.lat,lng:+d.lng,name:me.name,until:Date.now()+mins*60000,updated:Date.now()}}
   pushToMembers(conv.id);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/watch'){if(!conv||!conv.members.includes(me.id))return json(403,{ok:false});
   if(d.stop)conv.watch=null;
   else{const vid=String(d.videoId||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,20);
    if(vid.length<6)return json(400,{ok:false,error:'Paste a valid YouTube link'});
    conv.watch={videoId:vid,playing:!!d.playing,at:Math.max(0,+d.at||0),by:me.name,updated:Date.now()}}
   pushToMembers(conv.id);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/ephemeral-room'){const ids=[...new Set((d.memberIds||[]).filter(id=>users.has(id)&&id!==me.id))];
   const mins=Math.max(5,Math.min(10080,+d.minutes||1440));
   const c={id:uid(),type:'group',name:String(d.name||'Temporary room').trim().slice(0,40)||'Temporary room',
    members:[me.id,...ids],created:Date.now(),theme:'default',pins:[],adminId:me.id,expiresAt:Date.now()+mins*60000};
   convs.set(c.id,c);pushAll();return json(200,{ok:true,convId:c.id,expiresAt:c.expiresAt,state:state(me.id)})}
  if(p==='/api/smart-notif'){me.smartNotif={
    keywords:(Array.isArray(d.keywords)?d.keywords:[]).map(x=>String(x).trim().slice(0,40)).filter(Boolean).slice(0,20),
    quietStart:/^\d{2}:\d{2}$/.test(d.quietStart||'')?d.quietStart:'',
    quietEnd:/^\d{2}:\d{2}$/.test(d.quietEnd||'')?d.quietEnd:'',
    vip:(Array.isArray(d.vip)?d.vip:[]).filter(id=>users.has(id)).slice(0,50)};
   saveUsers();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/e2ee-key'){const jwk=d.publicKey;
   if(!jwk||jwk.kty!=='EC'||!jwk.x||!jwk.y)return json(400,{ok:false,error:'Invalid public key'});
   me.e2eePub={kty:'EC',crv:'P-256',x:String(jwk.x).slice(0,100),y:String(jwk.y).slice(0,100)};
   saveUsers();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/secret-toggle'){if(!conv||!conv.members.includes(me.id))return json(403,{ok:false});
   conv.secret=!!d.on;pushToMembers(conv.id);return json(200,{ok:true,secret:conv.secret,state:state(me.id)})}
  if(p==='/api/devices'){if(d.revoke){for(const [tok,v] of [...sessions.entries()])
     if((typeof v==='string'?v:v.userId)===me.id&&tok.slice(0,8)===String(d.revoke)&&tok!==d.sessionId)sessions.delete(tok);
    saveSessions()}
   return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/theme-studio'){if(!conv||!conv.members.includes(me.id))return json(403,{ok:false});
   conv.prefs=conv.prefs||{};const pf=conv.prefs[me.id]=conv.prefs[me.id]||{};
   pf.studio={gradient:['none','sunset','ocean','forest','royal','rose','midnight','peach'].includes(d.gradient)?d.gradient:'none',
    bubble:['rounded','sharp','pill','soft'].includes(d.bubble)?d.bubble:'rounded',
    font:['default','serif','mono','rounded'].includes(d.font)?d.font:'default',
    accent:/^#[0-9a-f]{6}$/i.test(d.accent||'')?d.accent:''};
   pushToMembers(conv.id);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/notifications-read'){me.notifReadAt=Date.now();saveUsers();saveData();
   for(const cl of clients)if(cl.userId===me.id)sendSSE(cl,{type:'state',state:state(me.id)});
   return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/search'){const q=String(d.q||'').trim().toLowerCase().slice(0,80);
   if(q.length<2)return json(200,{ok:true,results:[],people:[],posts:[]});
   const myIds=new Set([...convs.values()].filter(c=>c.members.includes(me.id)).map(c=>c.id));
   const convName=c=>!c?'':c.type==='saved'?'Saved messages':c.type==='dm'?(users.get(c.members.find(id=>id!==me.id))?.name||'Chat'):c.name;
   const from=+d.from||0,to=+d.to||0;
   const results=msgs.filter(m=>!m.deleted&&!m.unsent&&myIds.has(m.convId)&&m.text&&m.text.toLowerCase().includes(q)&&(!from||m.time>=from)&&(!to||m.time<=to))
    .slice(-60).reverse().map(m=>({msgId:m.id,convId:m.convId,chat:convName(convs.get(m.convId)),
     sender:users.get(m.senderId)?.name||'?',text:m.text.slice(0,180),time:m.time}));
   const people=[...users.values()].filter(u=>u.id!==me.id&&(u.name.toLowerCase().includes(q)||(u.username||'').includes(q)||(u.bio||'').toLowerCase().includes(q)))
    .slice(0,20).map(u=>pubUser(u,me.id));
   const foundPosts=posts.filter(x=>x.caption.toLowerCase().includes(q)||(users.get(x.userId)?.name||'').toLowerCase().includes(q))
    .slice(-20).reverse().map(x=>({id:x.id,name:users.get(x.userId)?.name||'?',username:users.get(x.userId)?.username||'',caption:x.caption,time:x.time,photo:!!x.photo}));
   return json(200,{ok:true,results,people,posts:foundPosts})}
  if(p==='/api/group-edit'){const c=convs.get(d.convId);
   if(!c||(c.type!=='group'&&c.type!=='channel'))return json(400,{ok:false,error:'Not a group'});
   if(!c.members.includes(me.id))return json(403,{ok:false,error:'You are not in this group'});
   if(c.adminId&&c.adminId!==me.id)return json(403,{ok:false,error:'Only the group admin can edit group info'});
   if(d.name!==undefined){const name=String(d.name).trim().slice(0,40);if(!name)return json(400,{ok:false,error:'Group name required'});c.name=name}
   if(d.desc!==undefined)c.desc=String(d.desc).trim().slice(0,160);
   if(d.photo!==undefined){const ph=String(d.photo||'');
    if(ph&&!ph.startsWith('data:image/'))return json(400,{ok:false,error:'Choose an image file'});
    if(ph.length>=2e6)return json(400,{ok:false,error:'Group photo too large'});
    c.photo=ph}
   pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/view-once'){if(!msg||!msg.viewOnce||msg.unsent)return json(404,{ok:false,error:'View once photo not found'});
   const c=convs.get(msg.convId);if(!c||!c.members.includes(me.id))return json(403,{ok:false});
   if(msg.senderId===me.id)return json(200,{ok:true,photo:msg.photo,photos:msg.photos||null});
   msg.viewedBy=msg.viewedBy||[];
   if(msg.viewedBy.includes(me.id))return json(410,{ok:false,error:'Already opened — view once photos open only one time'});
   msg.viewedBy.push(me.id);msg.viewedAt=Date.now();const out={ok:true,photo:msg.photo,photos:msg.photos||null};
   pushToMembers(msg.convId);return json(200,out)}
  if(p==='/api/export-full'){
   const myConvs=[...convs.values()].filter(c=>c.members.includes(me.id));
   const convName=c=>c.type==='saved'?'Saved messages':c.type==='dm'?(users.get(c.members.find(id=>id!==me.id))?.name||'Chat'):c.name;
   const data={app:'Nobi Chat',exportedAt:new Date().toISOString(),
    profile:{name:me.name,username:me.username||'',bio:me.bio||'',link:me.link||'',note:me.note||'',verified:!!me.verified,
     privacy:me.privacy||{},accent:me.accent||'',wallpaper:me.wallpaper||'',fontSize:me.fontSize||'default',bubbleStyle:me.bubbleStyle||'rounded'},
    followers:[...users.values()].filter(u=>(u.following||[]).includes(me.id)).map(u=>({name:u.name,username:u.username||''})),
    following:(me.following||[]).map(id=>users.get(id)).filter(Boolean).map(u=>({name:u.name,username:u.username||''})),
    closeFriends:(me.closeFriends||[]).map(id=>users.get(id)).filter(Boolean).map(u=>({name:u.name,username:u.username||''})),
    blocked:(me.blocked||[]).map(id=>users.get(id)).filter(Boolean).map(u=>({name:u.name,username:u.username||''})),
    chats:myConvs.map(c=>({name:convName(c),type:c.type,desc:c.desc||'',members:c.members.map(id=>users.get(id)?.name||'?')})),
    messages:msgs.filter(m=>!m.deleted&&myConvs.some(c=>c.id===m.convId)).map(m=>({chat:convName(convs.get(m.convId)),
     sender:users.get(m.senderId)?.name||'?',time:new Date(m.time).toISOString(),
     text:m.unsent?'[Message unsent]':m.viewOnce?'[View once photo]':(m.photos&&m.photos.length)?'['+m.photos.length+' photos] '+m.text:m.photo?'[Photo] '+m.text:m.voice?'[Voice note]':m.poll?'[Poll] '+m.poll.question:m.text,
     forwarded:!!m.forwarded,edited:!!m.edited,starred:(me.starred||[]).includes(m.id)})),
    posts:posts.filter(x=>x.userId===me.id).map(x=>({caption:x.caption,time:new Date(x.time).toISOString(),hasPhoto:!!x.photo,
     likes:x.likes.length,comments:x.comments.map(cm=>({by:users.get(cm.userId)?.name||'?',text:cm.text,time:new Date(cm.time).toISOString()}))})),
    stories:stories.filter(x=>x.userId===me.id).map(x=>({text:x.text,hasPhoto:!!x.photo,audience:x.audience,time:new Date(x.time).toISOString(),viewers:(x.viewers||[]).length})),
    notifications:notifications.filter(n=>n.toId===me.id).map(n=>({type:n.type,text:n.text,time:new Date(n.time).toISOString()})),
    scheduled:scheduled.filter(x=>x.senderId===me.id).map(x=>({text:x.text,at:new Date(x.at).toISOString()})),
    note:'Photos, voice notes and profile photo are listed as placeholders, not embedded, to keep the file small. Credentials are never exported.'};
   return json(200,{ok:true,filename:'nobichat-my-data-'+new Date().toISOString().slice(0,10)+'.json',
    content:JSON.stringify(data,null,2),count:data.messages.length})}
  if(p==='/api/account-delete'){
   if(me.hash){const pw=String(d.password||'');
    const calc=Buffer.from(hashPw(pw,me.salt),'hex'),real=Buffer.from(me.hash,'hex');
    if(calc.length!==real.length||!crypto.timingSafeEqual(calc,real))return json(401,{ok:false,error:'Wrong password — account not deleted'})}
   else if(String(d.confirm||'')!=='DELETE')return json(400,{ok:false,error:'Type DELETE to confirm'});
   const myId=me.id;
   for(const m of msgs)if(m.senderId===myId){m.deleted=true;m.text='';m.photo=null;m.photos=null;m.voice=null}
   for(let i=posts.length-1;i>=0;i--){const x=posts[i];
    if(x.userId===myId){posts.splice(i,1);continue}
    x.likes=x.likes.filter(id=>id!==myId);x.comments=x.comments.filter(cm=>cm.userId!==myId)}
   for(let i=stories.length-1;i>=0;i--)if(stories[i].userId===myId)stories.splice(i,1);
   for(let i=notifications.length-1;i>=0;i--)if(notifications[i].toId===myId||notifications[i].fromId===myId)notifications.splice(i,1);
   for(let i=scheduled.length-1;i>=0;i--)if(scheduled[i].senderId===myId)scheduled.splice(i,1);
   saveScheduled();
   for(const [mid,r] of reactions){delete r[myId];if(!Object.keys(r).length)reactions.delete(mid)}
   for(const c of convs.values()){if(c.members.includes(myId)){c.members=c.members.filter(id=>id!==myId);
     if(c.adminId===myId)c.adminId=c.members[0]||null;
     c.pins=(c.pins||[]).filter(id=>msgs.some(m=>m.id===id&&!m.deleted))}}
   for(const u of users.values()){u.following=(u.following||[]).filter(id=>id!==myId);
    u.closeFriends=(u.closeFriends||[]).filter(id=>id!==myId);
    u.blocked=(u.blocked||[]).filter(id=>id!==myId);
    u.profileVisitors=(u.profileVisitors||[]).filter(v=>v.id!==myId)}
   for(const [tok,v] of [...sessions.entries()])if((typeof v==='string'?v:v.userId)===myId)sessions.delete(tok);
   for(const cl of [...clients])if(cl.userId===myId){clients.delete(cl);try{cl.res.end()}catch{}}
   for(let i=calls.length-1;i>=0;i--)if(calls[i].participants.includes(myId))calls.splice(i,1);
   users.delete(myId);saveUsers();saveSessions();pushAll();
   return json(200,{ok:true,deleted:true})}

  if(p==='/api/call-log'){const peer=users.get(d.peerId);if(!peer||peer.id===me.id)return json(404,{ok:false,error:'Person not found'});
   const callId=String(d.callId||uid()).slice(0,80);const status=['completed','missed','declined','no-answer','busy','failed','cancelled'].includes(d.status)?d.status:'completed';
   let rec=calls.find(x=>x.callId===callId&&x.participants.includes(me.id)&&x.participants.includes(peer.id));
   if(!rec){rec={id:uid(),callId,participants:[me.id,peer.id],callerId:d.outgoing===false?peer.id:me.id,convId:d.convId||null,video:!!d.video,status,duration:Math.max(0,Math.min(86400,+d.duration||0)),time:+d.startedAt||Date.now()};calls.push(rec)}
   else{if(status!=='completed'||rec.status!=='completed')rec.status=status;rec.duration=Math.max(rec.duration||0,Math.max(0,Math.min(86400,+d.duration||0)));rec.video=!!d.video}
   saveData();pushAll();return json(200,{ok:true,call:rec,state:state(me.id)})}
  if(p==='/api/group-role'){const c=convs.get(d.convId);if(!c||c.type!=='group')return json(400,{ok:false,error:'Not a group'});
   const isAdmin=c.adminId===me.id||(c.admins||[]).includes(me.id);if(!isAdmin)return json(403,{ok:false,error:'Only group admins can change roles'});
   const target=users.get(d.userId);if(!target||!c.members.includes(target.id))return json(404,{ok:false,error:'Member not found'});
   c.admins=[...new Set([...(c.adminId?[c.adminId]:[]),...(c.admins||[])])];c.mutedMembers=c.mutedMembers||[];
   if(d.role==='admin'&&!c.admins.includes(target.id))c.admins.push(target.id);
   if(d.role==='member'){if(target.id===c.adminId)return json(400,{ok:false,error:'Group owner stays admin'});c.admins=c.admins.filter(id=>id!==target.id)}
   if('mute'in d){if(target.id===c.adminId)return json(400,{ok:false,error:'Group owner cannot be muted'});
    c.mutedMembers=d.mute?[...new Set([...c.mutedMembers,target.id])]:c.mutedMembers.filter(id=>id!==target.id)}
   pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/group-announcement'){const c=convs.get(d.convId);
   if(!c||(c.type!=='group'&&c.type!=='channel'))return json(400,{ok:false,error:'Announcements work in groups'});
   if(c.adminId!==me.id&&!(c.admins||[]).includes(me.id))return json(403,{ok:false,error:'Only group admins can set the announcement'});
   const text=String(d.text||'').trim().slice(0,300);
   c.announcement=text?{text,by:me.id,byName:me.name,time:Date.now()}:null;
   if(text)for(const mid of c.members)notify(mid,'announcement',me.id,'Announcement in '+c.name+': '+text,{convId:c.id});
   pushToMembers(c.id);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/group-slowmode'){const c=convs.get(d.convId);
   if(!c||c.type!=='group')return json(400,{ok:false,error:'Slow mode works in groups'});
   if(c.adminId!==me.id&&!(c.admins||[]).includes(me.id))return json(403,{ok:false,error:'Only group admins can set slow mode'});
   const sec=+d.seconds;if(![0,5,10,30,60,300].includes(sec))return json(400,{ok:false,error:'Choose Off, 5s, 10s, 30s, 1 min or 5 min'});
   c.slowMode=sec;pushToMembers(c.id);return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/broadcast'){const ids=[...new Set((d.memberIds||[]).filter(id=>users.has(id)&&id!==me.id))].slice(0,100);
   const text=String(d.text||'').trim().slice(0,2000);const name=String(d.name||'Broadcast list').trim().slice(0,40)||'Broadcast list';
   if(!ids.length)return json(400,{ok:false,error:'Select at least one person'});
   me.broadcastLists=me.broadcastLists||[];let list=d.listId?me.broadcastLists.find(x=>x.id===d.listId):null;
   if(!list){list={id:uid(),name,memberIds:ids,created:Date.now()};me.broadcastLists.push(list)}else{list.name=name;list.memberIds=ids}
   let sent=0;const skipped=[];
   if(text)for(const id of ids){const other=users.get(id);
    if((other.blocked||[]).includes(me.id)||(me.blocked||[]).includes(id)||other.privacy?.dm==='nobody'){skipped.push(other.name);continue}
    let c=[...convs.values()].find(c=>c.type==='dm'&&c.members.includes(me.id)&&c.members.includes(id));
    if(!c){c={id:uid(),type:'dm',name:'',members:[me.id,id],created:Date.now(),theme:'default',pins:[]};convs.set(c.id,c)}
    msgs.push({id:uid(),convId:c.id,senderId:me.id,text,photo:null,photos:null,viewOnce:false,viewedBy:[],voice:null,heart:false,unsent:false,replyTo:null,edited:false,editHistory:[],vanish:false,poll:null,time:Date.now(),deleted:false,mentions:[],forwarded:false,forwardedCount:0,linkPreview:null,effect:null,location:null,contact:null,sticker:null,file:null,broadcast:true});
    const r=reads.get(c.id)||{};r[me.id]=Date.now();reads.set(c.id,r);sent++}
   saveUsers();pushAll();return json(200,{ok:true,list,sent,skipped,state:state(me.id)})}
  if(p==='/api/broadcast-delete'){me.broadcastLists=(me.broadcastLists||[]).filter(x=>x.id!==d.listId);saveUsers();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/contacts-import'){const arr=Array.isArray(d.contacts)?d.contacts.slice(0,500):[];
   const clean=arr.map(x=>({name:String(x.name||'').trim().slice(0,60),phone:String(x.phone||'').trim().slice(0,30),email:String(x.email||'').trim().slice(0,100)})).filter(x=>x.name&&(x.phone||x.email));
   if(!clean.length)return json(400,{ok:false,error:'No contacts found in that file'});
   const map=new Map((me.contacts||[]).map(x=>[(x.phone||x.email||x.name).toLowerCase(),x]));
   for(const x of clean)map.set((x.phone||x.email||x.name).toLowerCase(),x);
   me.contacts=[...map.values()].slice(-1000);saveUsers();pushAll();
   return json(200,{ok:true,imported:clean.length,total:me.contacts.length,state:state(me.id)})}
  if(p==='/api/backup-settings'){if('auto'in d)me.backupAuto=!!d.auto;saveUsers();pushAll();return json(200,{ok:true,state:state(me.id)})}
  if(p==='/api/backup-now'){const myConvs=[...convs.values()].filter(c=>c.members.includes(me.id));
   const data={app:'Nobi Chat',backupAt:new Date().toISOString(),profile:{name:me.name,username:me.username||'',bio:me.bio||'',contacts:me.contacts||[],broadcastLists:me.broadcastLists||[]},
    chats:myConvs.map(c=>({id:c.id,name:c.name,type:c.type,members:c.members})),
    messages:msgs.filter(m=>!m.deleted&&myConvs.some(c=>c.id===m.convId)).map(m=>({...m,photo:m.photo?'[photo]':null,photos:m.photos?'['+m.photos.length+' photos]':null,voice:m.voice?'[voice]':null,file:m.file?{name:m.file.name,mime:m.file.mime,size:m.file.size}:null})),
    calls:calls.filter(x=>x.participants.includes(me.id))};
   me.lastBackupAt=Date.now();saveUsers();
   try{fs.mkdirSync(path.join(DATA_DIR,'backups'),{recursive:true});fs.writeFileSync(path.join(__dirname,'backups',me.id+'.json'),JSON.stringify(data))}catch{}
   return json(200,{ok:true,filename:'nobichat-backup-'+new Date().toISOString().slice(0,10)+'.json',content:JSON.stringify(data,null,2),lastBackupAt:me.lastBackupAt,state:state(me.id)})}
  if(p==='/api/report'){const target=users.get(d.userId);if(!target||target.id===me.id)return json(400,{ok:false,error:'Person not found'});
   const reason=['spam','harassment','scam','inappropriate','other'].includes(d.reason)?d.reason:'other';
   let msgSnap=null;if(d.msgId){const rm=msgs.find(m=>m.id===d.msgId&&!m.deleted);const rc=rm?convs.get(rm.convId):null;
    if(rm&&rc&&rc.members.includes(me.id))msgSnap={msgId:rm.id,convId:rm.convId,text:(rm.text||'').slice(0,300),time:rm.time}}
   reports.push({id:uid(),fromId:me.id,toId:target.id,reason,note:String(d.note||'').trim().slice(0,300),msg:msgSnap,time:Date.now(),status:'open'});
   if(reports.length>2000)reports.splice(0,reports.length-2000);
   let blocked=false;
   if(d.block){me.blocked=[...new Set([...(me.blocked||[]),target.id])];blocked=true;saveUsers()}
   saveData();pushAll();return json(200,{ok:true,reported:true,blocked,state:state(me.id)})}
  if(p==='/api/two-step'){if(!me.hash)return json(400,{ok:false,error:'2-step PIN needs a username account'});
   const pw=String(d.password||'');const calc=Buffer.from(hashPw(pw,me.salt),'hex'),real=Buffer.from(me.hash,'hex');
   if(calc.length!==real.length||!crypto.timingSafeEqual(calc,real))return json(401,{ok:false,error:'Wrong password'});
   if(d.pin===null||d.pin===''){me.twoStep=null}
   else{const pin=String(d.pin||'');if(!/^\d{4,6}$/.test(pin))return json(400,{ok:false,error:'PIN must be 4-6 digits'});
    const salt=crypto.randomBytes(16).toString('hex');me.twoStep={salt,hash:hashPw(pin,salt)}}
   saveUsers();pushAll();return json(200,{ok:true,twoStepOn:!!me.twoStep,state:state(me.id)})}
  if(p==='/api/remind'){if(!msg||msg.unsent)return json(404,{ok:false,error:'Message not found'});
   const c=convs.get(msg.convId);if(!c||!c.members.includes(me.id))return json(403,{ok:false});
   const at=+d.at;if(!at||at<Date.now()+1000||at>Date.now()+7*864e5)return json(400,{ok:false,error:'Pick a reminder time within next 7 days'});
   const saved=ensureSaved(me.id);
   const preview=msg.heart?'Heart':msg.poll?'Poll: '+msg.poll.question:msg.voice?'Voice note':msg.photo||msg.photos?'Photo':(msg.text||'Message');
   scheduled.push({id:uid(),convId:saved.id,senderId:me.id,text:'Reminder: '+preview.slice(0,300)+' (from '+(users.get(msg.senderId)?.name||'chat')+')',at,vanish:false,replyToId:null});
   saveScheduled();pushToMembers(saved.id);return json(200,{ok:true,state:state(me.id)})}
  return json(404,{ok:false})});return}
 const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
 const fp=path.join(__dirname,'public',file);
 if(!fp.startsWith(path.join(__dirname,'public'))||!fs.existsSync(fp)||fs.statSync(fp).isDirectory()){res.writeHead(404);return res.end('Not found')}
 const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.webmanifest':'application/manifest+json; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.css':'text/css; charset=utf-8'};
 res.writeHead(200,{'Content-Type':TYPES[path.extname(file)]||'text/plain','Cache-Control':file==='sw.js'?'no-cache':'no-store, no-cache, must-revalidate','Service-Worker-Allowed':'/'});fs.createReadStream(fp).pipe(res);
});
setInterval(()=>{const now=Date.now();let changed=false;
 for(const m of msgs)if(!m.deleted&&m.expiresAt&&m.expiresAt<=now){m.deleted=true;changed=true;pushToMembers(m.convId)}
 for(let i=stories.length-1;i>=0;i--)if(now-stories[i].time>=864e5){stories.splice(i,1);changed=true}
 if(changed)pushAll();
 for(let i=scheduled.length-1;i>=0;i--){const x=scheduled[i];if(x.at>now)continue;
  scheduled.splice(i,1);saveScheduled();const conv=convs.get(x.convId);if(!conv)continue;if(conv.type!=='room'&&!conv.members.includes(x.senderId))continue;
  let replyTo=null;if(x.replyToId){const rm=msgs.find(m=>m.id===x.replyToId&&m.convId===conv.id&&!m.deleted&&!m.unsent);
   if(rm)replyTo={id:rm.id,name:users.get(rm.senderId)?.name||'?',text:replyPreview(rm)}}
  const m={id:uid(),convId:conv.id,senderId:x.senderId,text:x.text,photo:null,voice:null,heart:false,unsent:false,replyTo,edited:false,vanish:!!x.vanish,poll:null,time:Date.now(),deleted:false,scheduled:true};
  msgs.push(m);if(m.vanish)setTimeout(()=>{if(!m.deleted){m.deleted=true;pushToMembers(conv.id)}},3600e3);
  changed=true;pushToMembers(conv.id)}
},1000);
(async()=>{try{await Promise.race([githubRestoreIfEmpty(),new Promise(r=>setTimeout(r,8000))])}catch{}
 server.listen(process.env.PORT||3210,()=>console.log('Nobi Chat on',process.env.PORT||3210,'users',users.size,'githubBackup',backupStatus.githubConfigured))})();
