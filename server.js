const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const clients=new Set(),users=new Map(),sessions=new Map(),msgs=[],vanishMsgs=new Map();
function send(res,obj){res.write(`data: ${JSON.stringify(obj)}\n\n`)}
function broadcast(obj){for(const c of clients)send(c,obj)}
function presence(){broadcast({type:'presence',users:[...users.values()]})}
function deleteMsg(id){const i=msgs.findIndex(x=>x.id===id);if(i>=0)msgs.splice(i,1);clearTimeout(vanishMsgs.get(id));vanishMsgs.delete(id);broadcast({type:'vanish',id})}
function auth(d){return sessions.get(d.sessionId)||null}
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://x');
 if(url.pathname==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache',Connection:'keep-alive'});clients.add(res);send(res,{type:'history',msgs:msgs.slice(-100)});send(res,{type:'presence',users:[...users.values()]});req.on('close',()=>clients.delete(res));return}
 if(req.method==='POST'){let b='';req.on('data',c=>b+=c);req.on('end',()=>{let d={};try{d=JSON.parse(b)}catch{}
  const json=(code,obj)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(obj))};
  if(url.pathname==='/join'){const name=String(d.name||'').trim().slice(0,30)||'Guest';const sessionId=crypto.randomUUID();const user={id:sessionId,name};sessions.set(sessionId,user);users.set(sessionId,user);presence();broadcast({type:'system',text:`${name} joined`});return json(200,{ok:true,sessionId,user})}
  const s=auth(d);
  if(url.pathname==='/leave'){if(s){users.delete(s.id);sessions.delete(s.id);presence()}return json(200,{ok:true})}
  if(!s)return json(401,{ok:false,error:'invalid session'});
  if(url.pathname==='/typing'){broadcast({type:'typing',name:s.name,on:!!d.on});return json(200,{ok:true})}
  if(url.pathname==='/message'){const text=String(d.text||'').trim().slice(0,2000);if(!text)return json(400,{ok:false});const m={id:crypto.randomUUID(),name:s.name,text,time:Date.now(),edited:false,vanish:!!d.vanish};msgs.push(m);if(msgs.length>200)msgs.shift();if(m.vanish)vanishMsgs.set(m.id,setTimeout(()=>deleteMsg(m.id),10*60*1000));broadcast({type:'message',msg:m});return json(200,{ok:true,message:m})}
  if(url.pathname==='/seen'){const m=msgs.find(x=>x.id===d.id);if(m&&m.vanish&&m.name!==s.name)deleteMsg(m.id);return json(200,{ok:true})}
  if(url.pathname==='/vanish-all'){msgs.filter(m=>m.vanish&&m.name===s.name).forEach(m=>deleteMsg(m.id));return json(200,{ok:true})}
  if(url.pathname==='/edit'){const m=msgs.find(x=>x.id===d.id);if(m&&m.vanish)return json(403,{ok:false,error:'vanish not editable'});if(!m)return json(404,{ok:false,error:'not found'});if(m.name!==s.name)return json(403,{ok:false,error:'not owner'});const text=String(d.text||'').trim().slice(0,2000);if(!text)return json(400,{ok:false});m.text=text;m.edited=true;broadcast({type:'edit',id:m.id,text:m.text,edited:true});return json(200,{ok:true,message:m})}
  return json(404,{ok:false})});return}
 const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
 const fp=path.join(__dirname,'public',file);
 if(!fp.startsWith(path.join(__dirname,'public'))||!fs.existsSync(fp)){res.writeHead(404);return res.end('Not found')}
 res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html':'text/plain'});fs.createReadStream(fp).pipe(res);
});
server.listen(process.env.PORT||3210,()=>console.log('Nobi Chat http://localhost:3210'));
