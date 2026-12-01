/**
 * The private test version's page: one file, no build step, no outside script or font. It reads
 * /api/lab/state every few seconds and draws what it is given; every figure on it comes from
 * the service (lab.ts), none is worked out here.
 *
 * The inline script is plain ES5-style JavaScript with single-quoted strings, so that this
 * file's own template literal never has to carry a backtick or a dollar-brace.
 */

/** shared with the shadow run's page (labShadowHtml.ts) */
export const LAB_CSS = `
:root{color-scheme:dark;--bg:#0b0f14;--card:#121923;--line:#223042;--ink:#e8eef5;--dim:#8fa3b8;--go:#19c37d;--warn:#f5a524;--bad:#ef5350;--blue:#4aa3ff}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
header{position:sticky;top:0;z-index:5;background:#0d131b;border-bottom:1px solid var(--line);padding:10px 16px;display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center}
header .brand{font-weight:700;font-size:17px}
.tag{font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--dim)}
.tag.private{border-color:var(--warn);color:var(--warn)}
.tag.paused{border-color:var(--bad);color:var(--bad)}
header .cash{margin-left:auto;text-align:right}
header .cash b{font-size:18px}
.dim{color:var(--dim)}
.small{font-size:12.5px}
main{max-width:1060px;margin:0 auto;padding:14px 16px 60px}
nav{display:flex;gap:6px;margin-bottom:14px;flex-wrap:wrap}
nav button{background:none;border:1px solid var(--line);color:var(--dim);padding:7px 14px;border-radius:8px;cursor:pointer;font:inherit}
nav button.on{background:var(--card);color:var(--ink);border-color:var(--blue)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:12px}
.card h3{margin:0 0 2px;font-size:16px}
.row{display:flex;flex-wrap:wrap;gap:8px 22px;margin:8px 0}
.row div span{display:block;font-size:12px;color:var(--dim)}
.row div b{font-weight:600}
button.b{background:#1a2431;border:1px solid var(--line);color:var(--ink);padding:8px 12px;border-radius:8px;cursor:pointer;font:inherit}
button.b:hover{border-color:var(--blue)}
button.b.go{background:var(--go);border-color:var(--go);color:#04130c;font-weight:600}
button.b.bad{border-color:var(--bad);color:var(--bad)}
button.b:disabled{opacity:.5;cursor:default}
.locks{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px;margin:8px 0}
.lock{background:#0f1620;border:1px solid var(--line);border-radius:10px;padding:10px;cursor:pointer;text-align:left;color:var(--ink);font:inherit}
.lock:hover{border-color:var(--go)}
.lock.armed{border-color:var(--go);background:#10261c}
.lock b{display:block}
.lock span{display:block;font-size:12.5px;color:var(--dim)}
.sec{border-top:1px solid var(--line);margin-top:10px;padding-top:10px}
.sec h4{margin:0 0 6px;font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--dim)}
.rule p{margin:4px 0}
.note{color:var(--warn);font-size:13px;margin:4px 0}
.err{color:var(--bad);font-size:13px;margin:4px 0}
.form{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;margin:6px 0}
.form label{display:flex;gap:6px;align-items:center}
input[type=number],input[type=text],select{background:#0f1620;border:1px solid var(--line);color:var(--ink);padding:7px 8px;border-radius:8px;font:inherit}
input[type=number]{width:110px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:right;padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
th:first-child,td:first-child,th.l,td.l{text-align:left}
td.wrap{white-space:normal;min-width:190px}
th{color:var(--dim);font-weight:500}
.scroll{overflow-x:auto}
.game{display:grid;grid-template-columns:1fr auto;gap:6px 12px;align-items:center}
.sides{display:flex;gap:8px;flex-wrap:wrap}
.up{color:var(--go)}.down{color:var(--bad)}
button.b.on{border-color:var(--go);background:#10261c}
.picks{margin:6px 0 2px}
.picks div{margin:2px 0}
#toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:#1a2431;border:1px solid var(--line);padding:10px 16px;border-radius:10px;max-width:90vw;display:none;z-index:9}
#toast.bad{border-color:var(--bad)}
.figs{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
.figs div{background:#0f1620;border:1px solid var(--line);border-radius:10px;padding:10px}
.figs span{display:block;font-size:12px;color:var(--dim)}
.figs b{font-size:17px}
a{color:var(--blue)}
pre{white-space:pre-wrap;word-break:break-word;font-size:12px;color:var(--dim);margin:0}
`;

const SCRIPT = String.raw`
(function(){
var S=null,G=null,tab='tickets',forms={},armed=null,buy=null,slip=null,league='',days=null,busy=false,gamesAt=0,signedOut=false;
function $(id){return document.getElementById(id)}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function usd(c){if(c==null||isNaN(c))return '';var n=Math.abs(c)/100;return (c<0?'-':'')+'$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}
function px(c){return c==null?'no price':(Math.round(c*100)/100)+'\u00a2'}
function num(n){return (Math.round(n*100)/100).toLocaleString('en-US',{maximumFractionDigits:2})}
function when(iso){if(!iso)return '';var d=new Date(iso);return d.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}
function clock(iso){if(!iso)return '';return new Date(iso).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit',second:'2-digit'})}
function ago(iso){if(!iso)return 'not yet';var s=Math.max(0,Math.round((Date.now()-new Date(iso).getTime())/1000));return s<90?s+'s ago':Math.round(s/60)+' min ago'}
function toast(msg,bad){var t=$('toast');t.textContent=msg;t.className=bad?'bad':'';t.style.display='block';clearTimeout(toast.t);toast.t=setTimeout(function(){t.style.display='none'},bad?7000:3500)}
function api(path,body){
  var opt=body===undefined?{credentials:'same-origin',headers:{accept:'application/json'}}:{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify(body)};
  return fetch(path,opt).then(function(r){return r.json().catch(function(){return {ok:false,error:'The service did not answer in a way this page can read.'}}).then(function(j){j._status=r.status;if(r.status===403){signedOut=true;top()}return j})})
    .catch(function(){return {ok:false,error:'The service could not be reached.',_status:0}});
}
function put(box,h){if(box._h!==h){box.innerHTML=h;box._h=h}}
function typing(box){var a=document.activeElement;return a&&box.contains(a)&&(a.tagName==='INPUT'||a.tagName==='SELECT')}

function top(){
  if(signedOut){$('feed').innerHTML='<span class="down">Signed out.</span> <a href="/lab">Sign in again</a>';return}
  if(!S)return;
  $('cash').textContent=usd(S.account.balanceCents);
  $('cashnote').textContent='paper balance, started at '+usd(S.account.startCents)+(S.account.heldCents?', '+usd(S.account.heldCents)+' due back at combo results':'');
  var f=S.feed,age=f.lastBooksAt?Math.round((Date.now()-new Date(f.lastBooksAt).getTime())/1000):null;
  var txt=!f.watching?'no open ticket has a price to read: nothing is being read':age==null?'reading the first prices':('prices read '+ago(f.lastBooksAt)+', every '+f.everySec+'s');
  var stale=f.watching&&age!=null&&age>20;
  $('feed').innerHTML='<span class="'+(stale?'down':'dim')+'">'+esc(txt)+(stale?' (the feed is behind)':'')+'</span>';
  $('paused').style.display=S.account.paused?'':'none';
  $('pause').textContent=S.account.paused?'Let the rules run':'Pause the rules';
}

function lockHtml(t){
  if(t.state!=='open')return '';
  var h='<div class="sec"><h4>Lock in at the price shown</h4>';
  if(!t.locks.length)return h+'<p class="dim small">'+esc(t.lockNote||'No price has been read for this ticket yet.')+'</p></div>';
  var combo=t.kind==='combo';
  h+='<div class="locks">';
  t.locks.forEach(function(o){
    var on=armed&&armed.ticket===t.id&&armed.option===o.id;
    var name=o.share?esc(o.name)+' <span style="display:inline">('+o.share+'%)</span>':esc(o.name);
    h+='<button class="lock'+(on?' armed':'')+'" data-act="lock" data-t="'+esc(t.id)+'" data-o="'+esc(o.id)+'">'
      +'<b>'+name+'</b>'
      +(combo?'<span>locks '+usd(o.takesCents)+', paid at the result</span><span>sets aside '+usd(o.asideCents)+' until then</span>':'<span>takes out '+usd(o.takesCents)+'</span>')
      +'<span>locks '+num(o.contracts)+', '+num(o.rides)+' keep riding</span>'
      +'<span>'+esc(t.win)+': '+usd(o.ifWinCents)+'</span>'
      +'<span>'+esc(t.lose)+': '+usd(o.ifLoseCents)+'</span></button>';
  });
  h+='</div>';
  var pick=armed&&armed.ticket===t.id?t.locks.filter(function(o){return o.id===armed.option})[0]:null;
  if(pick)h+='<div class="form"><button class="b go" data-act="confirm" data-t="'+esc(t.id)+'">Lock in: '+esc(pick.name)+', '+usd(pick.takesCents)+'</button><button class="b" data-act="unarm">Not this time</button></div>';
  if(combo)h+='<p class="dim small">A combo has no market of its own, so the lock is made in the last game\'s market, on the other side of the last pick. The amount locked is yours whichever way that game goes and is paid at the result. Until then the balance sets aside what the lock costs. The two outcomes are everything the ticket has returned by the end, against the '+usd(t.costCents)+' it cost. Pick one, then press the green button.</p></div>';
  else h+='<p class="dim small">The cash lands in your balance when the lock fills. The two outcomes are everything the ticket has returned by the end, against the '+usd(t.costCents)+' it cost. Pick one, then press the green button. A lock is filled for the amount on the button or more, or not at all.</p></div>';
  return h;
}
function ruleWords(r){
  var h='';
  (r.words||[]).forEach(function(w){h+='<p>'+esc(w)+'</p>'});
  if(r.picked)h+='<p class="dim small">'+esc(r.picked)+'</p>';
  (r.notes||[]).forEach(function(n){h+='<p class="note">'+esc(n)+'</p>'});
  if(r.countsFrom)h+='<p class="dim small">Prices count from the scheduled start, '+esc(when(r.countsFrom))+'.</p>';
  return h;
}
function formOf(id){return forms[id]||(forms[id]={open:false,back:true,stop:'',most:'',hold:'30',choose:false,preview:null,error:null})}
function ruleHtml(t){
  if(t.state!=='open')return '';
  var f=formOf(t.id),r=t.rule,watching=r&&r.state==='watching';
  var h='<div class="sec rule"><h4>Rules that run on their own</h4>';
  if(watching){
    h+=ruleWords(r);
    var st=[];
    if(S.account.paused)st.push('<span class="down">Paused: this rule is not acting.</span>');
    if(r.underSince)st.push('<span class="note" style="display:inline">At or under the stop loss since '+esc(clock(r.underSince))+'.</span>');
    if(r.misses)st.push('Fired '+r.misses+' time'+(r.misses===1?'':'s')+' with nothing filled.');
    st.push('Set '+esc(when(r.setAt))+'.');
    h+='<p class="dim small">'+st.join(' ')+'</p>';
  }else if(r){
    h+='<p class="dim small">Last rule: '+esc(r.why||r.state)+(r.endedAt?', '+esc(when(r.endedAt)):'')+'.</p>';
  }
  if(!f.open){
    h+='<div class="form"><button class="b" data-act="form" data-t="'+esc(t.id)+'">'+(watching?'Change it':'Set a rule')+'</button>'+(watching?'<button class="b bad" data-act="cancel" data-t="'+esc(t.id)+'">Cancel it</button>':'')+'</div></div>';
    return h;
  }
  var dis=f.choose?' disabled':'';
  h+='<div class="form">'
    +'<label><input type="checkbox" data-f="choose" data-t="'+esc(t.id)+'"'+(f.choose?' checked':'')+'> Choose for this ticket</label>'
    +'<label><input type="checkbox" data-f="back" data-t="'+esc(t.id)+'"'+(f.back&&!f.choose?' checked':'')+dis+'> Stake back</label>'
    +'<label>Stop loss <select data-f="stop" data-t="'+esc(t.id)+'">'
    +'<option value=""'+(f.stop===''?' selected':'')+'>'+(f.choose?'chosen for the ticket':'off')+'</option>';
  if(!f.choose)S.limits.stopLevels.forEach(function(l){h+='<option value="'+l+'"'+(f.stop===String(l)?' selected':'')+'>when it is worth '+l+'% of what is at risk</option>'});
  h+='<option value="most"'+(f.stop==='most'?' selected':'')+'>name the most to lose</option></select></label>';
  if(f.stop==='most')h+='<label>$ <input type="number" min="0" step="0.01" data-f="most" data-t="'+esc(t.id)+'" value="'+esc(f.most)+'" placeholder="most to lose"></label>';
  h+='<label>stays there for <select data-f="hold" data-t="'+esc(t.id)+'">';
  S.limits.holdSeconds.forEach(function(s){h+='<option value="'+s+'"'+(f.hold===String(s)?' selected':'')+'>'+(s?s+' seconds':'no wait')+'</option>'});
  h+='</select></label></div>';
  h+='<div id="pv-'+esc(t.id)+'">'+previewHtml(f)+'</div>';
  h+='<div class="form"><button class="b go" data-act="setrule" data-t="'+esc(t.id)+'"'+(f.preview?'':' disabled')+'>Set this rule</button><button class="b" data-act="form" data-t="'+esc(t.id)+'">Close</button></div>';
  h+='<p class="dim small">What is at risk on this ticket is '+usd(t.atRiskCents)+': what it cost, less the cash already taken out of it. Prices from 5\u00a2 to 95\u00a2 count. A stop loss fills what the buyers in the book will take; in a fast fall that can be less than the level says.'+(t.kind==='combo'?' On a combo a rule acts on the last leg, from the moment one pick is left.':t.kind==='crypto'?' On a crypto contract prices count from the moment the rule is set.':'')+'</p></div>';
  return h;
}
function previewHtml(f){
  if(f.error)return '<p class="err">'+esc(f.error)+'</p>';
  if(f.preview)return ruleWords(f.preview);
  return '<p class="dim small">Choose stake back, a stop loss, or both.</p>';
}
function askOf(id){
  var f=formOf(id),most=f.stop==='most'&&f.most!==''?Math.round(Number(f.most)*100):null;
  return {ticket:id,choose:!!f.choose,stakeBack:!f.choose&&!!f.back,stopLoss:!f.choose&&f.stop&&f.stop!=='most'?Number(f.stop):null,maxLossCents:most,holdSec:Number(f.hold)};
}
function preview(id){
  var f=formOf(id),ask=askOf(id);
  if(!ask.choose&&!ask.stakeBack&&ask.stopLoss===null&&ask.maxLossCents===null){f.preview=null;f.error=null;paintPreview(id);return}
  api('/api/lab/rule/preview',ask).then(function(j){
    f.preview=j.ok?j.rule:null;f.error=j.ok?null:j.error;paintPreview(id);
  });
}
function paintPreview(id){
  var f=formOf(id),box=$('pv-'+id);
  if(box)box.innerHTML=previewHtml(f);
  var b=document.querySelector('[data-act="setrule"][data-t="'+id+'"]');
  if(b)b.disabled=!f.preview;
}
function ticketHtml(t){
  var live=t.state==='open';
  var combo=t.kind==='combo';
  var sub=t.kind==='crypto'?esc(t.league)+' \u00b7 closes '+esc(when(t.closesAt))
    :combo?(t.lastLeg?'Last leg: '+esc(t.lastLeg.team)+' \u00b7 '+(t.inPlay?'<span class="up">in play</span>':t.startsAt?'starts '+esc(when(t.startsAt)):'start time not listed by Kalshi'):esc(t.game))
    :esc(t.league)+' \u00b7 '+esc(t.game)+' \u00b7 '+(t.inPlay?'<span class="up">in play</span>':t.startsAt?'starts '+esc(when(t.startsAt)):'start time not listed by Kalshi');
  var h='<div class="card"><h3>'+esc(t.title)+'</h3><div class="dim small">'+sub+' \u00b7 '+esc(t.id)+'</div>';
  if(combo){
    var words={open:'no result yet',won:'won',lost:'lost',part:'settled in part'};
    h+='<div class="picks">';
    t.picks.forEach(function(p){h+='<div class="small"><span class="'+(p.state==='won'?'up':p.state==='lost'?'down':'dim')+'">'+words[p.state]+'</span> \u00b7 <b>'+esc(p.team)+'</b> <span class="dim">'+esc(p.game)+(p.state==='open'&&p.startsAt?', '+esc(when(p.startsAt)):'')+', '+px(p.askCents)+' when bought</span></div>'});
    h+='</div>';
  }
  h+='<div class="row">'
    +'<div><span>Contracts held</span><b>'+num(t.contracts)+'</b>'+(t.contracts!==t.contractsBought?' <span style="display:inline">of '+num(t.contractsBought)+'</span>':'')+'</div>'
    +'<div><span>'+(t.kind==='combo'?'Paid (an estimate)':'Paid')+'</span><b>'+px(t.priceCents)+'</b></div>'
    +'<div><span>Cost with the fee</span><b>'+usd(t.costCents)+'</b></div>'
    +'<div><span>'+(combo?'Locked so far':'Taken out so far')+'</span><b>'+usd(t.backCents)+'</b></div>'
    +'<div><span>Still at risk</span><b>'+usd(t.atRiskCents)+'</b></div>';
  if(combo&&t.heldCents)h+='<div><span>Due back at the result, either way</span><b>'+usd(t.heldCents)+'</b></div>';
  if(live&&t.contract)h+='<div><span>'+(combo?'Last pick\'s price':'Price to lock at')+'</span><b>'+px(t.bidCents)+'</b></div>'
    +'<div><span>'+(combo?'Worth if locked whole':'Worth if cashed out')+'</span><b>'+(t.worthCents==null?'':usd(t.worthCents))+'</b></div>';
  if(live)h+='<div><span>'+esc(t.win)+'</span><b>'+usd(t.ifWinCents)+'</b></div>';
  else h+='<div><span>State</span><b>waiting for the result</b></div>';
  h+='</div>'+lockHtml(t)+ruleHtml(t)+'</div>';
  return h;
}
function tickets(){
  var box=$('tickets');
  if(!S||typing(box))return;
  var open=S.tickets.filter(function(t){return t.state!=='settled'});
  if(!open.length){put(box,'<div class="card"><p>No ticket is open. Pick a game or a crypto contract on the Markets tab and buy one with the paper balance.</p><p class="dim small">Limits here: '+usd(S.limits.maxStakeCents)+' a ticket, '+S.limits.maxOpen+' open at once.</p></div>');return}
  put(box,open.map(ticketHtml).join(''));
}

function games(){
  var box=$('games');
  if(typing(box))return;
  if(!G){put(box,'<div class="card dim">Reading the markets from Kalshi.</div>');return}
  if(!G.ok){put(box,'<div class="card err">'+esc(G.error)+'</div>');return}
  var leagues={};G.games.forEach(function(g){leagues[g.league]=(leagues[g.league]||0)+1});
  var names=Object.keys(leagues).sort();
  if(league&&!leagues[league])league='';
  var h='<nav><button class="'+(league?'':'on')+'" data-act="league" data-l="">All ('+G.games.length+')</button>';
  names.forEach(function(n){h+='<button class="'+(league===n?'on':'')+'" data-act="league" data-l="'+esc(n)+'">'+esc(n)+' ('+leagues[n]+')</button>'});
  h+='<button class="'+(slip?'on':'')+'" data-act="slip">'+(slip?'Building a combo':'Build a combo')+'</button></nav>';
  if(G.note)h+='<div class="card note">'+esc(G.note)+'</div>';
  if(slip)h+=slipHtml();
  var list=G.games.filter(function(g){return (!league||g.league===league)&&(!slip||g.kind==='game')});
  if(!list.length)h+='<div class="card dim">Kalshi lists nothing here right now.</div>';
  var now=Date.now();
  list.forEach(function(g){
    var live=g.startsAt&&new Date(g.startsAt).getTime()<=now;
    var sub=g.kind==='crypto'?'closes '+esc(when(g.closesAt)):live?'<span class="up">in play</span>':g.startsAt?'starts '+esc(when(g.startsAt)):'start time not read yet';
    h+='<div class="card"><div class="game"><div><b>'+esc(g.game)+'</b><div class="dim small">'+esc(g.league)+' \u00b7 '+sub+'</div></div><div class="sides">';
    g.sides.forEach(function(s){
      var picked=slip&&slip.picks.some(function(p){return p.contract===s.contract});
      h+='<button class="b'+(picked?' on':'')+'" data-act="pick" data-c="'+esc(s.contract)+'" data-team="'+esc(s.team)+'" data-game="'+esc(g.game)+'" data-e="'+esc(g.event)+'">'+esc(s.team)+' '+(s.askCents==null?'no offer':px(s.askCents))+'</button>';
    });
    h+='</div></div>';
    if(!slip&&buy&&g.sides.some(function(s){return s.contract===buy.contract}))h+=buyHtml();
    h+='</div>';
  });
  h+='<p class="dim small">The prices in this list are Kalshi\'s summary and can be a few seconds old. The quote and the fill read the order book itself. Crypto contracts are listed while their price is from 5\u00a2 to 95\u00a2 and they close within about a day.</p>';
  put(box,h);
}
function slipHtml(){
  var lim=S?S.limits.comboPicks:{from:2,to:5};
  var h='<div class="card"><h3>Combo</h3>';
  if(!slip.picks.length)h+='<p class="dim small">Tap a team in '+lim.from+' to '+lim.to+' different games. The combo pays when every pick wins.</p>';
  else{
    h+='<div class="picks">';
    slip.picks.forEach(function(p){h+='<div class="small"><b>'+esc(p.team)+'</b> <span class="dim">'+esc(p.game)+'</span></div>'});
    h+='</div>';
  }
  h+='<div class="form"><label>$ <input type="number" min="1" step="1" id="slipusd" value="'+esc(slip.dollars)+'"></label><button class="b" data-act="slipquote"'+(slip.picks.length<lim.from?' disabled':'')+'>Get the price</button><button class="b" data-act="slip">Close</button></div>';
  if(slip.error)h+='<p class="err">'+esc(slip.error)+'</p>';
  if(slip.quote){
    var q=slip.quote;
    h+='<p>'+num(q.contracts)+' contracts at '+px(q.priceCents)+' each. Costs <b>'+usd(q.costCents)+'</b> with a fee of '+usd(q.feeCents)+'. Returns <b>'+usd(q.paysCents)+'</b> if every pick wins.</p>'
      +'<p class="note">The price is an estimate. Kalshi trades combos by quote and has no order book for them, so this is the picks\' offers multiplied together ('+px(q.productCents)+') times '+q.markup+', what its combos across different games were measured to cost.</p>'
      +'<div class="form"><button class="b go" data-act="slipbuy">Buy this combo on paper</button></div>'
      +'<p class="dim small">Lock in, stake back and the stop loss work on the last leg: when one pick is left and the others have won. A rule can be set before that and waits.</p>';
  }
  return h+'</div>';
}
function buyHtml(){
  var h='<div class="sec"><h4>Buy a ticket: '+esc(buy.team)+'</h4><div class="form"><label>$ <input type="number" min="1" step="1" id="buyusd" value="'+esc(buy.dollars)+'"></label><button class="b" data-act="quote">Get the price</button><button class="b" data-act="unpick">Close</button></div>';
  if(buy.error)h+='<p class="err">'+esc(buy.error)+'</p>';
  if(buy.quote){
    var q=buy.quote;
    h+='<p>'+num(q.contracts)+' contracts at '+px(q.avgPriceCents)+' on average. Costs <b>'+usd(q.costCents)+'</b> with a fee of '+usd(q.feeCents)+'. Returns <b>'+usd(q.paysCents)+'</b> '+esc(q.winWords)+'.</p>'
      +'<div class="form"><button class="b go" data-act="buy">Buy this ticket on paper</button></div><p class="dim small">Bought for this many contracts or more, or not at all.</p>';
  }
  return h+'</div>';
}

function history(){
  var box=$('history');
  if(!S)return;
  var m=S.summary,diff=m.settledEndCents-m.settledAloneCents;
  var h='<div class="card"><div class="figs">'
    +'<div><span>Tickets bought</span><b>'+m.tickets+'</b></div>'
    +'<div><span>Settled</span><b>'+m.settled+'</b></div>'
    +'<div><span>Paid for the settled ones</span><b>'+usd(m.settledPaidCents)+'</b></div>'
    +'<div><span>They returned</span><b>'+usd(m.settledEndCents)+'</b></div>'
    +'<div><span>Left alone they would have returned</span><b>'+usd(m.settledAloneCents)+'</b></div>'
    +'<div><span>Difference</span><b class="'+(diff>=0?'up':'down')+'">'+usd(diff)+'</b></div>'
    +'<div><span>Fees paid to take cash out</span><b>'+usd(m.settledOutFeeCents)+'</b></div>'
    +'<div><span>Lost tickets</span><b>'+m.lost+'</b></div>'
    +'<div><span>Lost with nothing taken out</span><b>'+m.lostWithNothing+'</b></div>'
    +'<div><span>Lost tickets returned</span><b>'+usd(m.lostEndCents)+'</b></div>'
    +'<div><span>Locks by hand</span><b>'+m.locksByHand+'</b></div>'
    +'<div><span>Stake back fills (then lost)</span><b>'+m.stakeBackFills+' ('+m.stakeBackThenLost+')</b></div>'
    +'<div><span>Stop loss fills (then won)</span><b>'+m.stopLossFills+' ('+m.stopLossThenWon+')</b></div>'
    +'<div><span>Rules fired, nothing filled</span><b>'+m.misses+'</b></div>'
    +'</div><p class="dim small">Measured on this paper account only, since '+esc(when(S.account.since))+'. A handful of tickets says little. Over many tickets, expect the difference to settle a little under zero, by the fees paid to take cash out or a little more: taking cash out at the going price spreads results differently, it does not add to them.</p></div>';
  var done=S.tickets.filter(function(t){return t.state!=='open'});
  h+='<div class="card"><h3>Tickets that are closed</h3><div class="scroll"><table><tr><th>Ticket</th><th class="l">What</th><th class="l">Rule</th><th>Cost</th><th>Taken out</th><th>Result</th><th>Returned</th><th>Left alone</th><th>Difference</th></tr>';
  if(!done.length)h+='<tr><td colspan="9" class="l dim">None yet.</td></tr>';
  done.forEach(function(t){
    var s=t.state==='settled',d=s?t.endCents-t.aloneCents:null;
    h+='<tr><td>'+esc(t.id)+'</td><td class="l">'+esc(t.title)+(t.kind==='game'?' <span class="dim">'+esc(t.game)+'</span>':t.kind==='combo'?' <span class="dim">'+esc(t.game)+'</span>':'')+'</td><td class="l wrap">'+esc(t.ruleHistory||'')+'</td><td>'+usd(t.costCents)+'</td><td>'+usd(t.backCents)+'</td><td>'+(s?esc(t.result):'waiting')+'</td><td>'+(s?usd(t.endCents):'')+'</td><td>'+(s?usd(t.aloneCents):'')+'</td><td class="'+(d==null?'':d>=0?'up':'down')+'">'+(s?usd(d):'')+'</td></tr>';
  });
  h+='</table></div></div>';
  var kinds={buy:'bought',lock:'lock by hand',stake_back:'stake back',stop_loss:'stop loss'};
  h+='<div class="card"><h3>Every fill</h3><div class="scroll"><table><tr><th class="l">When</th><th>Ticket</th><th class="l">What</th><th>Contracts</th><th>Price</th><th>Fee</th><th>To the balance</th><th>Rule level</th><th>Price it fired on</th><th>Filled after</th></tr>';
  if(!S.fills.length)h+='<tr><td colspan="10" class="l dim">None yet.</td></tr>';
  S.fills.forEach(function(f){
    h+='<tr><td class="l">'+esc(when(f.at))+'</td><td>'+esc(f.ticket)+'</td><td class="l">'+esc(kinds[f.kind]||f.kind)+(f.option?' ('+esc(f.option)+')':'')+(f.heldCents?' <span class="dim">last leg: locked '+usd(f.lockedCents)+', '+usd(f.heldCents)+' back at the result</span>':'')+'</td><td>'+num(f.contracts)+'</td><td>'+px(f.priceCents)+'</td><td>'+usd(f.feeCents)+'</td><td class="'+(f.cashCents>=0?'up':'')+'">'+usd(f.cashCents)+'</td><td>'+(f.levelCents?px(f.levelCents):'')+'</td><td>'+(f.seenCents?px(f.seenCents):'')+'</td><td>'+(f.waitMs==null?'':f.waitMs+' ms')+'</td></tr>';
  });
  h+='</table></div></div>';
  put(box,h);
}

function data(){
  var box=$('data');
  if(!S||typing(box))return;
  var g=S.gaps||{};
  var h='<div class="card"><h3>Files</h3><p><a href="/api/lab/export/tickets.csv">Every ticket (CSV)</a> \u00b7 <a href="/api/lab/export/fills.csv">Every fill (CSV)</a> \u00b7 <a href="/api/lab/export/gaps.csv">Gaps in the readings (CSV)</a></p>';
  h+='<p class="small">Gaps in the readings: every stretch the prices of open tickets were not read, with each ticket whose rule was acting and its price before and after, and every time Kalshi said too many requests. So far: '+(g.gaps||0)+' gaps'+(g.gaps?', the longest '+g.longestSec+'s, '+(g.withRuleActing||0)+' with a rule acting, a level passed in between '+(g.levelPassed||0)+' times':'')+'; Kalshi said too many requests '+(g.tooMany||0)+' times.</p>';
  if(days){
    h+='<p class="small">The log, a line for everything that happened: '+(days.log.length?days.log.slice(0,14).map(function(d){return '<a href="/api/lab/export/log.jsonl?day='+esc(d)+'">'+esc(d)+'</a>'}).join(' \u00b7 '):'<span class="dim">no day yet</span>')+'</p>';
    h+='<p class="small">The prices read, as they changed: '+(days.prices.length?days.prices.slice(0,14).map(function(d){return '<a href="/api/lab/export/prices.jsonl?day='+esc(d)+'">'+esc(d)+'</a>'}).join(' \u00b7 '):'<span class="dim">no day yet</span>')+'</p>';
  }
  h+='</div>';
  h+='<div class="card"><h3>What is real here and what is paper</h3><p class="small">Real: the games, the order book and its sizes, Kalshi\'s fee, the scheduled start, the result. Paper: the balance and the fill. No order is sent to Kalshi. Each fill is taken from the book as it stood on a second read, a moment after the decision. A real order would arrive a little later than that, behind any order that got there first.</p>'
    +'<p class="small">Limits: '+usd(S.limits.maxStakeCents)+' a ticket, '+S.limits.maxOpen+' tickets open at once, prices read every '+S.limits.everySec+'s. Listed: '+esc(S.limits.series.concat(S.limits.crypto).join(', '))+'.</p>'
    +'<p class="small">Combos: '+S.limits.comboPicks.from+' to '+S.limits.comboPicks.to+' game winners in different games. Kalshi has no order book for a combo, so its price here is an estimate (the picks\' offers multiplied together, times '+S.limits.comboMarkup+') and it cannot be locked until its last leg. On the last leg the lock is made in the last game\'s market, on the other side of the last pick, with that market\'s real book and fee. The amount locked is paid at the result, and the balance sets aside what the lock costs until then.</p></div>';
  h+='<div class="card"><h3>The feed</h3><pre>'+esc(JSON.stringify(S.feed,null,1))+'</pre></div>';
  h+='<div class="card"><h3>Start over</h3><p class="small">A new paper account at '+usd(S.account.startCents)+'. The account as it stands is kept in a file on the service, and the logs stay.</p><div class="form"><input type="text" id="sure" placeholder="type: start over"><button class="b bad" data-act="reset">Start over</button></div></div>';
  put(box,h);
}

function paint(){top();if(tab==='tickets')tickets();if(tab==='games')games();if(tab==='history')history();if(tab==='data')data()}
function load(){return api('/api/lab/state').then(function(j){if(j.ok){S=j;signedOut=false}paint()})}
function loadGames(){gamesAt=Date.now();return api('/api/lab/games').then(function(j){G=j;if(tab==='games')games()})}
function show(name){
  tab=name;
  ['tickets','games','history','data'].forEach(function(n){$(n).style.display=n===name?'':'none';$('tab-'+n).className=n===name?'on':''});
  if(name==='games'&&Date.now()-gamesAt>15000)loadGames();
  if(name==='data')api('/api/lab/export/days').then(function(j){if(j.ok){days=j;data()}});
  paint();
}
function act(fn){if(busy)return;busy=true;var free=function(){busy=false};try{Promise.resolve(fn()).then(free,free)}catch(e){busy=false;throw e}}

document.addEventListener('click',function(e){
  var el=e.target.closest?e.target.closest('[data-act]'):null;
  if(!el)return;
  var a=el.getAttribute('data-act'),id=el.getAttribute('data-t');
  if(a==='tab')return show(el.getAttribute('data-n'));
  if(a==='league'){league=el.getAttribute('data-l');return games()}
  if(a==='slip'){slip=slip?null:{picks:[],dollars:'50',quote:null,error:null};buy=null;return games()}
  if(a==='pick'&&slip){
    var c=el.getAttribute('data-c'),ev=el.getAttribute('data-e'),had=slip.picks.some(function(p){return p.contract===c});
    slip.picks=slip.picks.filter(function(p){return p.event!==ev});
    if(!had){
      if(slip.picks.length>=S.limits.comboPicks.to){toast('A combo here takes '+S.limits.comboPicks.to+' picks at most.',true);return}
      slip.picks.push({contract:c,event:ev,team:el.getAttribute('data-team'),game:el.getAttribute('data-game')});
    }
    slip.quote=null;slip.error=null;return games();
  }
  if(a==='slipquote')return act(function(){
    slip.dollars=$('slipusd').value;slip.quote=null;slip.error=null;
    return api('/api/lab/combo/quote',{picks:slip.picks.map(function(p){return p.contract}),dollars:Number(slip.dollars)}).then(function(j){if(!slip)return;if(j.ok)slip.quote=j.quote;else slip.error=j.error;document.activeElement&&document.activeElement.blur();games()});
  });
  if(a==='slipbuy')return act(function(){
    return api('/api/lab/combo',{picks:slip.picks.map(function(p){return p.contract}),dollars:Number(slip.dollars),expect:slip.quote.expect}).then(function(j){
      if(j.ok){toast('Bought on paper: a combo of '+slip.picks.length+' picks.');slip=null;return load().then(function(){show('tickets')})}
      if(j.moved&&j.quote){slip.quote=j.quote;slip.error=j.error}else{slip.error=j.error;slip.quote=null}
      games();
    });
  });
  if(a==='pick'){buy={contract:el.getAttribute('data-c'),team:el.getAttribute('data-team'),game:el.getAttribute('data-game'),dollars:buy?buy.dollars:'50',quote:null,error:null};return games()}
  if(a==='unpick'){buy=null;return games()}
  if(a==='quote')return act(function(){
    buy.dollars=$('buyusd').value;buy.quote=null;buy.error=null;
    return api('/api/lab/buy/quote',{contract:buy.contract,dollars:Number(buy.dollars)}).then(function(j){if(!buy)return;if(j.ok)buy.quote=j.quote;else buy.error=j.error;document.activeElement&&document.activeElement.blur();games()});
  });
  if(a==='buy')return act(function(){
    return api('/api/lab/buy',{contract:buy.contract,dollars:Number(buy.dollars),expect:buy.quote.expect}).then(function(j){
      if(j.ok){toast('Bought on paper: '+buy.team+'.');buy=null;return load().then(function(){show('tickets')})}
      if(j.moved&&j.quote){buy.quote=j.quote;buy.error=j.error}else{buy.error=j.error;buy.quote=null}
      games();
    });
  });
  if(a==='lock'){
    var o=el.getAttribute('data-o');
    armed=armed&&armed.ticket===id&&armed.option===o?null:{ticket:id,option:o};
    return tickets();
  }
  if(a==='unarm'){armed=null;return tickets()}
  if(a==='confirm'){
    if(!armed||armed.ticket!==id)return tickets();
    var o=armed.option;
    return act(function(){
      var t=S.tickets.filter(function(x){return x.id===id})[0],shown=t&&t.locks.filter(function(x){return x.id===o})[0];
      armed=null;
      if(!shown){toast('That lock is not there at the price shown. Nothing was locked.',true);return tickets()}
      return api('/api/lab/lock',{ticket:id,option:o,expectCents:shown.takesCents}).then(function(j){
        toast(j.ok?(j.fill.heldCents?'Locked: '+usd(j.fill.lockedCents)+', paid at the result.':'Locked: '+usd(j.fill.cashCents)+' is in the paper balance.'):j.error,!j.ok);return load();
      });
    });
  }
  if(a==='form'){var f=formOf(id);f.open=!f.open;tickets();if(f.open)preview(id);return}
  if(a==='setrule')return act(function(){
    return api('/api/lab/rule',askOf(id)).then(function(j){if(j.ok){formOf(id).open=false;toast('The rule is set.')}else toast(j.error,true);document.activeElement&&document.activeElement.blur();return load()});
  });
  if(a==='cancel')return act(function(){return api('/api/lab/rule/cancel',{ticket:id}).then(function(j){toast(j.ok?'The rule is cancelled.':j.error,!j.ok);return load()})});
  if(a==='pause')return act(function(){return api('/api/lab/pause',{on:!S.account.paused}).then(function(j){if(!j.ok)toast(j.error,true);return load()})});
  if(a==='reset')return act(function(){
    return api('/api/lab/reset',{sure:$('sure').value.trim().toLowerCase()}).then(function(j){
      if(j.ok){forms={};armed=null;buy=null;slip=null;toast('A new paper account is started.');document.activeElement&&document.activeElement.blur();return load()}
      toast('Type the words start over in the box, then press the button.',true);
    });
  });
});
document.addEventListener('change',function(e){
  var el=e.target,k=el.getAttribute&&el.getAttribute('data-f'),id=el.getAttribute&&el.getAttribute('data-t');
  if(!k)return;
  var f=formOf(id);
  if(k==='choose'){f.choose=el.checked;if(f.choose&&f.stop!=='most')f.stop=''}
  if(k==='back')f.back=el.checked;
  if(k==='stop')f.stop=el.value;
  if(k==='most')f.most=el.value;
  if(k==='hold')f.hold=el.value;
  if(k!=='most'){el.blur();tickets()}
  preview(id);
});
document.addEventListener('input',function(e){
  var el=e.target;
  if(el.getAttribute&&el.getAttribute('data-f')==='most'){var id=el.getAttribute('data-t');formOf(id).most=el.value;clearTimeout(preview.t);preview.t=setTimeout(function(){preview(id)},350)}
});
show('tickets');
load();
setInterval(function(){if(!document.hidden&&!signedOut)load()},3000);
setInterval(function(){if(!document.hidden&&!signedOut&&tab==='games'&&!typing($('games')))loadGames()},20000);
})();
`;

/** The page. It holds no figure of its own: an empty shell until /api/lab/state answers. */
export function renderLabHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Lock in: private test version</title>
<style>${LAB_CSS}</style>
</head>
<body>
<header>
  <span class="brand">Lock in</span>
  <span class="tag private">Private test version</span>
  <span class="tag">Kalshi prices, paper account: no order is sent</span>
  <span class="tag paused" id="paused" style="display:none">The rules are paused</span>
  <span class="small" id="feed"></span>
  <button class="b" id="pause" data-act="pause">Pause the rules</button>
  <span class="cash"><b id="cash"></b><br><span class="dim small" id="cashnote"></span></span>
</header>
<main>
  <nav>
    <button id="tab-tickets" data-act="tab" data-n="tickets">Tickets</button>
    <button id="tab-games" data-act="tab" data-n="games">Markets</button>
    <button id="tab-history" data-act="tab" data-n="history">History</button>
    <button id="tab-data" data-act="tab" data-n="data">Data</button>
  </nav>
  <section id="tickets"></section>
  <section id="games" style="display:none"></section>
  <section id="history" style="display:none"></section>
  <section id="data" style="display:none"></section>
</main>
<div id="toast" role="status"></div>
<script>${SCRIPT}</script>
</body>
</html>`;
}
