/* VoleyCraft online manager.
   Este archivo administra PeerJS, conexiones, presencia, amistades,
   invitaciones, búsqueda de partidas, salas privadas y STUN/TURN.
   La simulación y las reglas del voleibol permanecen en index.html.
*/
(function(root){
  'use strict';
  function create(api){
    const {$,S,G,P,C,B,K,ST,FL,NX,save,newGame,show,toMenu}=api;
    const netState={get value(){return api.getNET()},set value(v){api.setNET(v)}};
/* ---------- online (amistades, invitaciones, partidas) ---------- */
let ME=null,MM=null,WAIT={},PQ={},FS={},INV=[],tries=0;
let ROOM_HOST=null,ROOM_JOINING=null,ROOM_PENDING_ACTION=null;
let netRetryTimer=null,netOpening=false,peerLibRetries=0,pollBusy=false,netRetries=0;
const FD={fr:gs('vc_fr',[]),rq:gs('vc_rq',[]),ou:gs('vc_ou',[])},sv=()=>{for(const k in FD)ss('vc_'+k,FD[k])},NM=/^[A-Za-z0-9_]{3,12}$/;
for(const k of ['fr','rq','ou'])if(!Array.isArray(FD[k]))FD[k]=[];
const friendPollAfter=Object.create(null);
/* PeerJS exige que los IDs empiecen y terminen en caracteres alfanuméricos.
   El sufijo -p permite nombres válidos que terminan en guion bajo. */
const pid=f=>'voleycraft26-'+String(f).toLowerCase()+'-p';
/* PeerServer coordina el encuentro. STUN intenta conexión directa; TURN es el relevo
   para NAT/firewalls estrictos. La URL Metered se guarda en este navegador. */
/* PeerJS 1.5.5 documenta estos relays TURN en su configuración predeterminada.
   Antes el juego sustituía esa lista por STUN solamente, desactivando sin querer
   el relay que permite atravesar muchos NAT de operadores móviles y redes escolares. */
const PEERJS_FALLBACK_ICE=[
 {urls:'stun:stun.l.google.com:19302'},
 {urls:'stun:stun.cloudflare.com:3478'},
 {urls:['turn:eu-0.turn.peerjs.com:3478','turn:us-0.turn.peerjs.com:3478'],username:'peerjs',credential:'peerjsp'}
];
const PEER_OPTIONS={host:'0.peerjs.com',port:443,path:'/',secure:true,debug:0,config:{iceServers:PEERJS_FALLBACK_ICE,sdpSemantics:'unified-plan'}};
let iceConfigReady=false,iceConfigPromise=null,turnRelayReady=true;
function loadIceConfig(){
 if(iceConfigPromise)return iceConfigPromise;
 iceConfigPromise=(async()=>{
  /* Siempre conservar el TURN público de PeerJS. Metered se añade como segundo
     respaldo opcional; nunca se reemplaza la lista base por STUN-only. */
  const ice=PEERJS_FALLBACK_ICE.map(v=>({...v,urls:Array.isArray(v.urls)?v.urls.slice():v.urls}));
  const urlText=gs('vc_turn_url','');
  if(urlText){
   try{
    const u=new URL(urlText);
    if(u.protocol!=='https:'||!u.hostname.endsWith('.metered.live')||u.pathname!=='/api/v1/turn/credentials'||!u.searchParams.get('apiKey'))throw new Error('URL TURN no válida');
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),9000);
    let response;try{response=await fetch(urlText,{cache:'no-store',signal:controller.signal})}finally{clearTimeout(timer)}
    if(!response.ok)throw new Error('HTTP '+response.status);
    const data=await response.json();
    const servers=Array.isArray(data)?data:(Array.isArray(data.iceServers)?data.iceServers:[]);
    const valid=servers.filter(v=>v&&(typeof v.urls==='string'||Array.isArray(v.urls)||typeof v.url==='string'));
    const hasTurn=valid.some(v=>(Array.isArray(v.urls)?v.urls:[v.urls||v.url]).some(u=>/^turns?:/i.test(String(u))));
    if(!hasTurn)throw new Error('La respuesta no contiene servidores TURN');
    ice.push(...valid);
   }catch(err){console.warn('VoleyCraft: TURN adicional no disponible; se conserva el TURN de PeerJS.',err)}
  }
  turnRelayReady=ice.some(v=>(Array.isArray(v.urls)?v.urls:[v.urls||v.url]).some(u=>/^turns?:/i.test(String(u))));
  PEER_OPTIONS.config={iceServers:ice,sdpSemantics:'unified-plan'};iceConfigReady=true;
 })();
 return iceConfigPromise;
}
function tt(t){const e=$('#tt');e.textContent=t;e.style.display='block';clearTimeout(tt.h);tt.h=setTimeout(()=>e.style.display='none',4200)}
/* Avisos de red silenciosos: solo se muestran si estás usando el online (amistades, búsqueda o partida) y sin repetirse. */
let netSt=0,nqL={};
function nq(t){if(!(MM||netState.value||$('#fr').classList.contains('on')))return;const n=Date.now();if(nqL[t]&&n-nqL[t]<20000)return;nqL[t]=n;tt(t)}
function netUI(s){if(s!=null)netSt=s;document.querySelectorAll('.nd').forEach(e=>{e.className='nd'+(netSt==2?'':netSt==1?' c':' o');e.textContent=netSt==2?'● ONLINE':netSt==1?'● CONECTANDO…':'● SIN CONEXIÓN';e.style.visibility=S.name?'visible':'hidden'})}
function peerErrorText(type){return ({
 'network':'No se pudo llegar al servidor online. Reintentando…',
 'server-error':'El servidor de partidas no respondió. Reintentando…',
 'socket-error':'Se interrumpió la señalización online. Reintentando…',
 'socket-closed':'Se cerró la conexión online. Reintentando…',
 'browser-incompatible':'Este navegador no permite conexiones WebRTC.',
 'ssl-unavailable':'El servidor online necesita una conexión segura HTTPS.',
 'invalid-id':'El identificador de jugador no es válido.',
 'invalid-key':'El servidor online rechazó la clave.',
 'peer-unavailable':'Ese jugador ya no está conectado.',
 'unavailable-id':'Ese nombre ya está conectado en otro dispositivo.'
 })[type]||('Error online: '+(type||'conexión desconocida'))}
function scheduleNetRetry(delay){
 if(netRetryTimer||!S.name)return;
 const wait=delay==null?Math.min(30000,2500*Math.pow(2,Math.min(netRetries,4))):delay;
 netRetries++;
 netRetryTimer=setTimeout(()=>{netRetryTimer=null;if(!ME)net()},wait);
}
function net(){
 if(!S.name||netOpening||(ME&&ME.open))return;
 if(!iceConfigReady){netOpening=true;loadIceConfig().then(()=>{netOpening=false;net()}).catch(()=>{iceConfigReady=true;netOpening=false;net()});return;}
 if(ME&&!ME.destroyed&&ME.disconnected){netUI(1);try{ME.reconnect()}catch(e){}return}
 if(!window.Peer){
  if(peerLibRetries++<8){netUI(1);scheduleNetRetry(1800);return}
   netUI(0);nq('No se pudo cargar PeerJS. Revisa tu conexión y recarga la página.');peerLibRetries=0;scheduleNetRetry(20000);return;
 }
 peerLibRetries=0;netOpening=true;netUI(1);
 const id=pid(S.name.toLowerCase());let p,openTimer=null;
 try{p=new Peer(id,PEER_OPTIONS)}catch(e){netOpening=false;nq('No se pudo iniciar el modo online.');scheduleNetRetry(3500);return}
 ME=p;
 openTimer=setTimeout(()=>{if(ME===p&&!p.open){ME=null;netOpening=false;netUI(1);nq('El servidor online está tardando. Reintentando…');try{p.destroy()}catch(_){}scheduleNetRetry()}},20000);
 p.on('open',()=>{if(ME!==p)return;if(openTimer)clearTimeout(openTimer);netOpening=false;netUI(2);tries=0;netRetries=0;if(netRetryTimer){clearTimeout(netRetryTimer);netRetryTimer=null}poll();if(ROOM_PENDING_ACTION){const action=ROOM_PENDING_ACTION;ROOM_PENDING_ACTION=null;setTimeout(()=>action==='create'?createRoom():joinRoomByCode(),0)}});
 p.on('connection',bind);
 p.on('disconnected',()=>{
  if(ME!==p)return;
  netUI(1);
   try{p.reconnect();setTimeout(()=>{if(ME===p&&!p.open&&p.disconnected){ME=null;netOpening=false;try{p.destroy()}catch(_){}scheduleNetRetry(2500)}},9000)}catch(e){ME=null;netOpening=false;try{p.destroy()}catch(_){}scheduleNetRetry(2500)}
 });
 p.on('close',()=>{if(ME===p){ME=null;netOpening=false;netUI(1);scheduleNetRetry(2500)}});
 p.on('error',e=>{
  if(ME!==p)return;
  const type=e&&e.type||'unknown';
  // peer-unavailable es normal al consultar amigos que están desconectados; no mostrar error abajo.
  if(type==='peer-unavailable')return;
  if(type==='unavailable-id'){
   ME=null;netOpening=false;try{p.destroy()}catch(_){}
   if(++tries<8){netUI(1);scheduleNetRetry(4000)}
   else{S.name='';save();$('#nerr').textContent='Ese nombre ya está conectado. Elige otro nombre.';show('name');tries=0}
   return;
  }
  netUI(1);nq(peerErrorText(type));
  if(['network','server-error','socket-error','socket-closed','disconnected'].includes(type)){
   ME=null;netOpening=false;try{p.destroy()}catch(_){}scheduleNetRetry(3500);
  }
 });
}
function ask(id,m,cb,keep){
 if(!ME||!ME.open){cb&&cb(null);return null}
 let done=0,timer=null,c;
 const finish=r=>{
  if(done)return;done=1;if(timer)clearTimeout(timer);
  try{cb&&cb(r)}catch(e){}
  if(!keep||!r){try{c&&c.close()}catch(e){}}
 };
 try{c=ME.connect(id,{reliable:true,serialization:'json'})}
 catch(e){finish(null);return null}
 timer=setTimeout(()=>finish(null),15000);
 c.on('open',()=>{try{c.send(m)}catch(e){finish(null)}});
 c.on('data',r=>finish(r));
 c.on('error',()=>finish(null));
 c.on('close',()=>{if(!done)finish(null)});
 return c;
}
function sendPeer(c,m){try{if(!c||!c.open)return false;c.send(m);return true}catch(_){return false}}
function bind(c){
 if(c.__vcBound)return;c.__vcBound=true;
 c.on('data',m=>{try{hd(c,m)}catch(_){/* Ignorar paquetes incompletos o conexiones cerradas */}});
 c.on('close',()=>{if(!netState.value)return;if(c===netState.value.conn){tt('La partida terminó: tu rival salió');toMenu()}else if(netState.value.sp)netState.value.sp=netState.value.sp.filter(s=>s!==c)});
 c.on('error',()=>{if(netState.value&&c===netState.value.conn)tt('Se perdió la conexión con el rival')});
}
function hd(c,m){if(!m)return;const t=m.t,f=NM.test(m.f||'')?m.f.toLowerCase():'';
 if(t=='ping'&&f){if(m.rq&&!FD.fr.includes(f)&&!FD.rq.includes(f)){FD.rq.push(f);sv();frUI()}sendPeer(c,{t:'st',s:netState.value&&netState.value.role!='spec'?'play':'on',h:netState.value?(netState.value.role=='host'?ME.id:netState.value.hid):'',fr:FD.fr.includes(f)?1:0})}
 else if(t=='inv'&&f){if(!INV.includes(f))INV.push(f);invUI();sendPeer(c,{t:'ok'})}
 else if(t==='room_join'&&f){
  if(ROOM_HOST&&ROOM_HOST.peer&&ROOM_HOST.peer.open&&!netState.value){
   const hostPeer=ROOM_HOST.peer,code=ROOM_HOST.code;
   ROOM_HOST=null;$('#createRoom').textContent='🏠 CREAR SALA';
   setRoomStatus('¡'+f.toUpperCase()+' SE UNIÓ! Iniciando partida…');
   startHost(c,f,hostPeer);
   sendPeer(c,{t:'room_go',f:S.name,code});
  }else sendPeer(c,{t:'room_no'});
 }
 else if(t=='join'&&f){if((WAIT[f]||MM)&&!netState.value){delete WAIT[f];startHost(c,f);sendPeer(c,{t:'go',f:S.name})}else sendPeer(c,{t:'no'})}
 else if(t=='spec'&&f){if(netState.value&&netState.value.role=='host'){netState.value.sp.push(c);sendPeer(c,{t:'sp',n:[G.ln,G.rn]})}else sendPeer(c,{t:'no'})}
 else if(netState.value&&c===netState.value.conn){if(t=='in'&&netState.value.role=='host'){netState.value.h=m.h||{};for(const k in m.p||{})netState.value.pend[k]=1;C.sty=ST[m.s]?m.s:''}else if(t=='sn'&&netState.value.role!='host')snap(m)}
}
function poll(){
 if(netState.value||pollBusy||!ME||!ME.open)return;
 const now=Date.now();
 const all=[...new Set(FD.fr.concat(FD.ou))];
 const friends=all.filter(f=>now>=(friendPollAfter[f]||0));
 if(!friends.length)return;
 pollBusy=true;let left=friends.length;
 const completed=()=>{left--;if(left<=0)pollBusy=false};
 friends.forEach(f=>ask(pid(f),{t:'ping',f:S.name,rq:FD.ou.includes(f)?1:0},r=>{
  const online=!!(r&&r.t=='st');
  const o=FS[f]=online?{s:r.s,h:r.h}:{s:'off'};
  // Los usuarios desconectados se vuelven a consultar más tarde, sin generar avisos de error.
  friendPollAfter[f]=Date.now()+(online?8500:25000);
  if(r&&r.fr&&FD.ou.includes(f)){FD.ou=FD.ou.filter(n=>n!=f);if(!FD.fr.includes(f))FD.fr.push(f);sv();tt(f.toUpperCase()+' aceptó tu solicitud')}
  if(PQ[f]&&o.s=='on'){delete PQ[f];sendInv(f)}
  frUI();completed();
 }));
}
setInterval(poll,8000);
function sendInv(f){
 WAIT[f]=1;
 ask(pid(f),{t:'inv',f:S.name},r=>{if(r)tt('Invitación enviada a '+f.toUpperCase());else{delete WAIT[f];tt('No se pudo enviar la invitación. El jugador quizá esté desconectado.')}},0);
}
function join(f){
 let c;c=ask(pid(f),{t:'join',f:S.name},r=>{if(r&&r.t=='go')startGuest(c,r.f);else{tt('La invitación ya no está disponible');try{c&&c.close()}catch(e){}}},1);
}
function spec(n){const s=FS[n];if(!s||!s.h)return;let c;c=ask(s.h,{t:'spec',f:S.name},r=>{if(r&&r.t=='sp'){bind(c);netState.value={role:'spec',conn:c};stopMM();G.on=1;G.ln=r.n[0];G.rn=r.n[1];show('');$('#pause').style.display='block';invUI()}else{tt('No se puede espectar esa partida');try{c&&c.close()}catch(e){}}},1)}
function startHost(c,nm,roomPeer){netState.value={role:'host',conn:c,sp:[],h:{},pend:{},q:roomPeer||(MM&&MM.q)};ROOM_HOST=null;stopMM(1);newGame();G.ln=S.name;G.rn=nm;invUI()}
function startGuest(c,nm){nm=NM.test(nm||'')?nm:'rival';bind(c);netState.value={role:'guest',conn:c,hid:pid(nm.toLowerCase())};stopMM();G.on=1;G.st='connecting';G.srv=null;G.ps=G.cs=0;G.ln=nm;G.rn=S.name;P.x=110;C.x=790;P.y=C.y=FL;B.x=NX;B.y=200;show('');$('#pause').style.display='block';tt('Conectando con el anfitrión…');invUI()}
function netStop(){const n=netState.value;netState.value=null;if(ROOM_JOINING){try{ROOM_JOINING.close()}catch(e){}ROOM_JOINING=null}if(!n)return;[n.conn,...(n.sp||[])].forEach(c=>{try{c.close()}catch(e){}});if(n.q)try{n.q.destroy()}catch(e){}}
function NI(){const h=netState.value.h,p=netState.value.pend;netState.value.pend={};return{left:h.left,right:h.right,jump:p.jump,hit:p.hit,set:p.set,block:p.block,style:p.style,save:p.save}}
function net1(){const n=netState.value;if(!n||!n.conn||!n.conn.open)return;try{if(n.role=='guest'){const p=K.p;K.p={};n.conn.send({t:'in',h:{left:K.h.left,right:K.h.right},p,s:S.sty})}
 else if(n.role=='host'&&G.f%2==0){const o=q=>({x:q.x,y:q.y,vx:q.vx,vy:q.vy,a:q.a,stun:q.stun,sty:q.sty,dv:q.dv,dg:q.dg,scd:q.scd}),r=q=>q===P?'P':q===C?'C':'',m={t:'sn',p:o(P),c:o(C),b:B,n:[G.ln,G.rn],g:{st:G.st,ps:G.ps,cs:G.cs,srv:r(G.srv),cel:r(G.cel),msg:G.msg,mt:G.mt,sk:G.sk,fl:G.fl,hs:G.hs,tm:G.tm,win:G.win,danger:G.danger,cine:G.cine?Object.assign({},G.cine,{p:r(G.cine.p)}):null,heart:G.heart?Object.assign({},G.heart):null}};n.conn.send(m);n.sp.forEach(s=>s.open&&s.send(m))}}catch(e){}}
function snap(m){const g=m.g,Q=k=>k=='P'?P:k=='C'?C:null;Object.assign(P,m.p);Object.assign(C,m.c);Object.assign(B,m.b);Object.assign(G,g,{srv:Q(g.srv),cel:Q(g.cel),cine:g.cine?Object.assign({},g.cine,{p:Q(g.cine.p)}):null,heart:g.heart?Object.assign({},g.heart):null,ln:m.n[0],rn:m.n[1]});G.on=1;
 const e=$('#end').classList.contains('on');if(G.st=='over'&&!e)endOn();else if(G.st!='over'&&e)show('')}
function endOn(){const r=netState.value.role,w=r=='guest'?G.cs>G.ps:G.ps>G.cs;$('#eT').textContent=r=='spec'?'FIN':w?'¡GANASTE!':'PERDISTE';$('#eT').style.color=r=='spec'?'#fff':w?'#4ade80':'#f87171';$('#eS').textContent=G.ps+' - '+G.cs;$('#eR').style.display=r=='host'?'':'none';show('end')}
const ROOM_ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const roomPeerId=code=>'voleycraft-room-'+String(code).toLowerCase()+'-host';
function makeRoomCode(){let code='';for(let i=0;i<6;i++)code+=ROOM_ALPHABET[Math.random()*ROOM_ALPHABET.length|0];return code}
function setRoomStatus(message,code){
 const el=$('#roomStatus');el.textContent=message||'';
 if(code){const b=document.createElement('button');b.type='button';b.textContent='COPIAR CÓDIGO';b.onclick=()=>{if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(code).then(()=>tt('Código copiado: '+code)).catch(()=>tt('Tu código es '+code));else tt('Tu código es '+code)};el.appendChild(b)}
}
function closeRoomLobby(){
 ROOM_PENDING_ACTION=null;
 if(ROOM_HOST&&ROOM_HOST.peer){try{ROOM_HOST.peer.destroy()}catch(e){}}
 ROOM_HOST=null;
 if(ROOM_JOINING){try{ROOM_JOINING.close()}catch(e){}ROOM_JOINING=null}
 const b=$('#createRoom');if(b)b.textContent='🏠 CREAR SALA';
 const status=$('#roomStatus');if(status)status.textContent='';
}
function createRoom(){
 if(!S.name||!S.tutorialDone){tt('Primero completa el tutorial');return}
 if(ROOM_HOST){closeRoomLobby();tt('Sala cancelada');return}
 if(netState.value){setRoomStatus('Termina la partida actual antes de crear otra sala.');return}
 if(!ME||!ME.open){ROOM_PENDING_ACTION='create';setRoomStatus('Conectando al servidor online…');net();return}
 const code=makeRoomCode(),id=roomPeerId(code);let p;
 try{p=new Peer(id,PEER_OPTIONS)}catch(e){setRoomStatus('No se pudo crear la sala. Inténtalo de nuevo.');return}
 ROOM_HOST={peer:p,code};$('#createRoom').textContent='✖ CANCELAR SALA';setRoomStatus('Creando sala…');
 const guard=setTimeout(()=>{if(ROOM_HOST&&ROOM_HOST.peer===p&&!p.open){closeRoomLobby();setRoomStatus('El servidor tardó demasiado. Inténtalo otra vez.')}},18000);
 p.on('open',()=>{clearTimeout(guard);if(!ROOM_HOST||ROOM_HOST.peer!==p)return;setRoomStatus('SALA CREADA · COMPARTE ESTE CÓDIGO: '+code+(turnRelayReady?'':' · STUN activo; TURN opcional para redes restrictivas'),code)});
 p.on('connection',bind);
 p.on('error',e=>{clearTimeout(guard);if(!ROOM_HOST||ROOM_HOST.peer!==p)return;const message=e&&e.type==='unavailable-id'?'Ese código ya existe. Cancela y crea otra sala.':'No se pudo mantener la sala: '+peerErrorText(e&&e.type);try{p.destroy()}catch(_){}ROOM_HOST=null;$('#createRoom').textContent='🏠 CREAR SALA';setRoomStatus(message)});
 p.on('close',()=>{if(ROOM_HOST&&ROOM_HOST.peer===p){ROOM_HOST=null;$('#createRoom').textContent='🏠 CREAR SALA';setRoomStatus('La sala se cerró.')}});
}
function joinRoomByCode(){
 const code=$('#roomCodeInput').value.trim().toUpperCase();
 if(!/^[A-HJ-NP-Z2-9]{6}$/.test(code)){setRoomStatus('Escribe un código válido de 6 caracteres.');return}
 if(!S.name||!S.tutorialDone){tt('Primero completa el tutorial');return}
 if(netState.value){setRoomStatus('Termina la partida actual antes de unirte a otra sala.');return}
 if(!ME||!ME.open){ROOM_PENDING_ACTION='join';setRoomStatus('Conectando al servidor online…');net();return}
 if(ROOM_JOINING){tt('Ya estás intentando entrar a una sala');return}
 let c,finished=false,timer=null;
 const fail=message=>{if(finished)return;finished=true;if(timer)clearTimeout(timer);ROOM_JOINING=null;setRoomStatus(message);try{c&&c.close()}catch(_){}};
 timer=setTimeout(()=>fail('No se encontró la sala o la red tardó demasiado. Comprueba el código y que el anfitrión siga conectado.'),45000);
 setRoomStatus('Conectando a la sala '+code+'…');
 try{c=ME.connect(roomPeerId(code),{reliable:true,serialization:'json'})}catch(e){fail('No se pudo conectar con esa sala.');return}
 ROOM_JOINING=c;
 c.on('open',()=>{if(!finished){try{c.send({t:'room_join',f:S.name})}catch(e){fail('No se pudo enviar la solicitud de entrada.')}}});
 c.on('data',m=>{if(finished||!m)return;if(m.t==='room_go'){finished=true;if(timer)clearTimeout(timer);ROOM_JOINING=null;$('#roomCodeInput').value='';setRoomStatus('');startGuest(c,m.f||'Anfitrión')}else if(m.t==='room_no')fail('La sala está llena o ya empezó la partida.')});
 c.on('error',err=>{
  const type=err&&err.type;
  if(type==='peer-unavailable')fail('No existe una sala activa con ese código. Pide al anfitrión que la cree de nuevo.');
  else fail('No se pudo establecer la conexión remota. Comprueba Internet en ambos dispositivos e inténtalo otra vez.');
 });
 c.on('close',()=>{if(!finished)fail('El anfitrión cerró la sala o perdió la conexión.')});
}
$('#createRoom').onclick=createRoom;
$('#joinRoom').onclick=joinRoomByCode;
$('#roomCodeInput').addEventListener('input',e=>{e.target.value=e.target.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g,'').slice(0,6)});
$('#roomCodeInput').addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter')joinRoomByCode()});
function mmUI(){const b=$('#bMM');if(b)b.textContent=MM?'🔎 BUSCANDO… (CANCELAR)':'🌐 BUSCAR PARTIDA'}
function stopMM(keep){if(MM){clearTimeout(MM.t);if(MM.q&&!keep)try{MM.q.destroy()}catch(e){}}MM=null;mmUI()}
function mm(n){
 if(!MM)return;if(!window.Peer){tt('No se pudo cargar PeerJS.');stopMM();return}
 if(MM.q)try{MM.q.destroy()}catch(e){}clearTimeout(MM.t);
 const id='voleycraft26q-'+n;let q;
 try{q=new Peer(id,PEER_OPTIONS)}catch(e){tt('No se pudo iniciar la búsqueda');stopMM();return}
 MM.q=q;const openGuard=setTimeout(()=>{if(MM&&MM.q===q&&!q.open){try{q.destroy()}catch(_){}MM.q=null;nq('El servidor de partidas tarda en responder. Probando otra sala…');mm((n+1)%3)}},15000);
 q.on('connection',bind);
 q.on('open',()=>{clearTimeout(openGuard);if(MM&&MM.q===q)MM.t=setTimeout(()=>{if(MM&&MM.q===q)mm((n+1)%3)},7000+Math.random()*3000)});
 q.on('error',e=>{
  if(!MM||MM.q!==q)return;
  clearTimeout(openGuard);
  if(e.type!='unavailable-id'){
   nq(peerErrorText(e.type));
    MM.t=setTimeout(()=>{if(MM&&MM.q===q)mm((n+1)%3)},2500);return;
  }
  try{q.destroy()}catch(_){}MM.q=null;let c;
  c=ask(id,{t:'join',f:S.name},r=>{if(!MM)return;if(r&&r.t=='go')startGuest(c,r.f);else{try{c&&c.close()}catch(e){}mm((n+1)%3)}},1);
 });
}
$('#bMM').onclick=()=>{
 if(MM){stopMM();return}
 if(!ME||!ME.open){tt('Conectando al servidor online…');net();return}
 MM={};mmUI();mm(0);
};
$('#sBtn').onclick=()=>{const f=$('#sIn').value.trim().toLowerCase(),r=$('#sRes');if(!NM.test(f)||f==S.name.toLowerCase()){r.textContent='Escribe un usuario válido';return}r.textContent='Buscando…';
ask(pid(f),{t:'ping',f:S.name},a=>{r.textContent='';if(!a||a.t!='st'){r.textContent='No se encontró o está desconectado';return}const l=document.createElement('span');l.textContent=f.toUpperCase()+(a.s=='play'?' · JUGANDO ':' · EN LÍNEA ');r.appendChild(l);if(a.s!='play'){const b=document.createElement('button');b.className='mb sm';b.textContent='INVITAR';b.onclick=()=>sendInv(f);r.appendChild(b)}})};
$('#fAdd').onclick=()=>{const f=$('#fIn').value.trim().toLowerCase(),e=$('#fErr');e.style.color='';e.textContent='';if(!NM.test(f))e.textContent='Usuario inválido: usa 3-12 letras, números o _';else if(f==S.name.toLowerCase())e.textContent='No puedes agregarte a ti mismo';else if(FD.fr.includes(f))e.textContent='Ese jugador ya está en tus amistades';else if(FD.ou.includes(f))e.textContent='Ya tienes una solicitud pendiente para ese jugador';else if(FD.rq.includes(f)){FD.rq=FD.rq.filter(n=>n!==f);if(!FD.fr.includes(f))FD.fr.push(f);sv();$('#fIn').value='';e.style.color='#4ade80';e.textContent='¡Solicitud aceptada! Ahora son amigos';poll();frUI()}else{FD.ou.push(f);friendPollAfter[f]=0;sv();$('#fIn').value='';e.style.color='#4ade80';e.textContent='Solicitud guardada. Se enviará cuando ese jugador esté en línea.';poll();frUI()}};
['#sIn','#fIn','#turnUrlInput'].forEach(q=>$(q).addEventListener('keydown',e=>e.stopPropagation()));
$('#bFr').onclick=()=>{if(!S.name){$('#nerr').textContent='';$('#nm').value='';show('name')}else if(!S.tutorialDone){tt('Completa el tutorial de 2 puntos para desbloquear amistades');startTutorial()}else{frUI();poll();show('fr');netUI();if(!ME)net()}};
function invUI(){const w=$('#invb');w.innerHTML='';INV.forEach(n=>{const d=document.createElement('div');d.className='pn';d.style.cssText='width:auto;flex-direction:row;align-items:center;padding:1cqw 1.6cqw;font-size:1.4cqw';const s=document.createElement('span');s.textContent='🏐 '+n.toUpperCase()+' te está invitando a una partida';d.appendChild(s);[['ACEPTAR',1],['RECHAZAR',0]].forEach(([t,a])=>{const b=document.createElement('button');b.className='mb sm'+(a?' on2':'');b.textContent=t;b.onclick=()=>{INV=INV.filter(x=>x!=n);invUI();if(a)join(n)};d.appendChild(b)});w.appendChild(d)});w.style.display=INV.length&&!G.on?'flex':'none'}
function frUI(){$('#bFr').textContent=S.tutorialDone?'👥 AMISTADES'+(FD.rq.length?' ('+FD.rq.length+')':''):'🔒 AMISTADES (TRAS TUTORIAL)';const w=$('#fl');w.innerHTML='';
const mk=(t,fn)=>{const b=document.createElement('button');b.className='mb sm';b.textContent=t;b.onclick=fn;return b},row=(n,tx,col,bs)=>{const d=document.createElement('div');d.className='row';const a=document.createElement('div');a.style.cssText='flex:1;color:'+col;a.textContent=n.toUpperCase()+' · '+tx;d.appendChild(a);bs.forEach(b=>d.appendChild(b));w.appendChild(d)};
FD.rq.forEach(n=>row(n,'te manda solicitud','#fde047',[mk('ACEPTAR',()=>{FD.rq=FD.rq.filter(x=>x!=n);if(!FD.fr.includes(n))FD.fr.push(n);sv();poll();frUI()}),mk('RECHAZAR',()=>{FD.rq=FD.rq.filter(x=>x!=n);sv();frUI()})]));
FD.ou.forEach(n=>row(n,'solicitud pendiente','#aaa',[mk('CANCELAR',()=>{FD.ou=FD.ou.filter(x=>x!=n);delete friendPollAfter[n];sv();frUI()})]));
FD.fr.forEach(n=>{const s=(FS[n]||{}).s||'off',p=s=='play';row(n,p?'JUGANDO PARTIDA':s=='on'?'EN LÍNEA':'OFFLINE',p?'#fde047':s=='on'?'#4ade80':'#888',[...(p?[mk('ESPECTAR',()=>spec(n))]:[]),...(s!='off'?[mk(p?'INVITAR AL SALIR':'INVITAR',()=>{if(p){PQ[n]=1;tt('Se invitará cuando termine su partida')}else sendInv(n)})]:[])])});
if(!w.children.length)w.textContent='Aún no tienes amistades'}
$('#turnUrlInput').value=gs('vc_turn_url','');
$('#saveTurnConfig').onclick=saveTurnConfig;
function saveTurnConfig(){
 const input=$('#turnUrlInput'),status=$('#turnStatus'),urlText=input.value.trim();
 if(netState.value){status.textContent='Sal de la partida antes de cambiar los servidores de conexión.';return}
 if(urlText){
  try{const u=new URL(urlText);if(u.protocol!=='https:'||!u.hostname.endsWith('.metered.live')||u.pathname!=='/api/v1/turn/credentials'||!u.searchParams.get('apiKey'))throw new Error('url');}
  catch(e){status.textContent='URL no válida. Pega la URL de credenciales de Metered completa (HTTPS).';return}
 }
 if(ROOM_HOST)closeRoomLobby();
 ss('vc_turn_url',urlText);iceConfigReady=false;iceConfigPromise=null;turnRelayReady=false;
 if(ME){const old=ME;ME=null;netOpening=false;try{old.destroy()}catch(e){}}
 status.textContent='Probando configuración TURN…';
 loadIceConfig().then(()=>{
  status.textContent=turnRelayReady?'TURN de PeerJS activo'+(urlText?' y TURN adicional guardado.':' como respaldo automático.'):'TURN no disponible; revisa la conexión.';
  net();
 }).catch(()=>{status.textContent='No se pudo cargar el TURN adicional; se conserva el respaldo de PeerJS.';iceConfigReady=true;net()});
}
/* ---------- inicio ---------- */
addEventListener('online',()=>{if(S.name&&!ME){netRetries=0;if(netRetryTimer){clearTimeout(netRetryTimer);netRetryTimer=null}net()}else if(ME&&ME.disconnected&&!ME.destroyed){try{ME.reconnect()}catch(e){}}});
addEventListener('offline',()=>netUI(0));
document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible'||!S.name)return;if(ME&&ME.disconnected&&!ME.destroyed){try{ME.reconnect()}catch(e){}}else if(!ME)net()});
netUI(S.name?1:0);
$('#turnStatus').textContent=gs('vc_turn_url','')?'TURN de PeerJS + TURN personalizado guardados.':'STUN y TURN de PeerJS activados automáticamente.';

    return {
      net,netStop,net1,NI,poll,frUI,invUI,netUI,stopMM,closeRoomLobby,
      saveTurnConfig,getTurnUrl:()=>gs('vc_turn_url',''),
      getSession:()=>netState.value,
      getPeer:()=>ME
    };
  }
  root.VoleyOnline={create};
})(window);
