/**
 * The shadow run's page: one file, no build step, no outside script or font. It reads
 * /api/lab/shadow/state now and then and draws what it is given; every figure on it comes from
 * the service (labShadow.ts), none is worked out here.
 *
 * The inline script is plain ES5-style JavaScript with single-quoted strings, so that this
 * file's own template literal never has to carry a backtick or a dollar-brace.
 */

import { LAB_CSS } from "./labHtml";

const CSS = `
h2{font-size:15px;margin:22px 0 8px}
p{margin:6px 0}
ul{margin:6px 0;padding-left:20px}
li{margin:3px 0}
td.none{color:var(--dim)}
tr.first td{border-top:2px solid var(--line)}
td.wrap{min-width:150px}
th{white-space:normal;vertical-align:bottom}
`;

const SCRIPT = String.raw`
(function(){
var S=null,signedOut=false;
function $(id){return document.getElementById(id)}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function usd(c){if(c==null||isNaN(c))return '';var n=Math.abs(c)/100;return (c<0?'-':'')+'$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}
function signed(c){if(c==null||isNaN(c))return '';return '<span class="'+(c>0?'up':c<0?'down':'dim')+'">'+(c>0?'+':'')+usd(c)+'</span>'}
function num(n){return n==null?'':(Math.round(n*100)/100).toLocaleString('en-US',{maximumFractionDigits:2})}
function when(iso){if(!iso)return '';var d=new Date(iso);return d.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}
function ago(iso){if(!iso)return 'not yet';var s=Math.max(0,Math.round((Date.now()-new Date(iso).getTime())/1000));return s<90?s+'s ago':s<5400?Math.round(s/60)+' min ago':Math.round(s/3600)+' h ago'}
function put(id,h){var b=$(id);if(b._h!==h){b.innerHTML=h;b._h=h}}
function fig(label,value){return '<div><span>'+esc(label)+'</span><b>'+value+'</b></div>'}
function of(n,m){return n+' of '+m}

function top(){
  if(signedOut){put('feed','<span class="down">Signed out.</span> <a href="/lab/shadow">Sign in again</a>');return}
  if(!S)return;
  var f=S.feed,h='';
  if(!f.running)h='<span class="down">The run is not started on this service.</span>';
  else h='<span class="dim">board looked at '+esc(ago(S.lastLookAt))+(f.watching?', prices of '+f.watching+' open tickets read '+esc(ago(f.lastBooksAt)):', no open ticket')+'</span>';
  if(S.problem)h+=' <span class="note">Last problem, '+esc(ago(S.problemAt))+': '+esc(S.problem)+'</span>';
  put('feed',h);
}

function plan(){
  var g=S.games,h='<div class="card"><h3>The plan</h3><ul>';
  S.planWords.forEach(function(w){h+='<li>'+esc(w)+'</li>'});
  h+='</ul><p class="dim small">Run '+esc(S.run)+', running since '+esc(when(S.since))+'. Prices are '+esc(S.venue)+'\u2019s, read from its public market data. The account is paper: no order is sent.</p></div>';
  var w=S.noStartNow,by=w.leagues.map(function(l){return esc(l.league)+' '+l.games}).join(', ');
  h+='<div class="figs">'+fig('Games bought',g.bought)+fig('Settled, in the figures',g.settled)+fig('Still open',g.open)+fig('Not bought: no team in the price range',g.noTeamInRange)+fig('Not bought: window missed',g.missedWindow)+fig('Not bought: Kalshi gave no start time',g.noStart)+fig('On the board with no start time',w.games?w.games+': '+by:'0')+fig('Set aside: a ticket or a rule missing',g.setAside)+(g.aged?fig('Older than the account keeps',g.aged):'')+'</div>';
  h+='<p class="dim small">A game is bought only when Kalshi gives its scheduled start. One that has stood on the board 15 minutes or more without it is counted here, by league, and counted as not bought if it leaves the board that way.</p>';
  put('plan',h);
}

function wrong(){
  var f=S.feed,h='<div class="figs">',n={};
  S.problems.forEach(function(p){n[p.kind]=p});
  [['board','Looks at the board that failed'],['buy','Times a game\u2019s tickets could not be bought']].forEach(function(k){h+=fig(k[1],n[k[0]]?n[k[0]].times:0)});
  S.problems.forEach(function(p){if(p.kind!=='board'&&p.kind!=='buy')h+=fig(p.what,p.times)});
  h+=fig('A stop loss\u2019s wait started again after a gap in the readings',S.waitsAgain+(S.waitsAgain===1?' time':' times'));
  var g=S.gaps||{};
  h+=fig('Kalshi said too many requests',(g.tooMany||0)+((g.tooMany||0)===1?' time':' times'));
  h+=fig('Stretches the prices of open tickets were not read',(g.gaps||0)+(g.gaps?', the longest '+num(g.longestSec)+'s':''));
  h+=fig('Of those, with a rule acting',g.withRuleActing||0);
  h+=fig('A rule\u2019s level was passed while nothing was read',(g.levelPassed||0)+((g.levelPassed||0)===1?' time':' times'))+'</div>';
  if(S.problems.length){
    h+='<div class="scroll"><table><thead><tr><th class="l">What</th><th>Times</th><th>Last</th><th class="l">The last one</th></tr></thead><tbody>';
    S.problems.forEach(function(p){h+='<tr><td class="l">'+esc(p.what)+'</td><td>'+p.times+'</td><td>'+esc(when(p.lastAt))+'</td><td class="l wrap">'+esc(p.last)+'</td></tr>'});
    h+='</tbody></table></div>';
  }
  h+='<p class="dim small">Counted for the whole run. A game not bought on one look is tried again on the next, a minute later, while its window lasts. A stop loss whose wait started again is named on its own ticket in the last games. Each stretch with no reading, each time Kalshi said too many requests and each look or buy that failed is a row of the Gaps file, with its time.</p>';
  h+='<p class="dim small">Since this service last started, '+esc(when(S.serviceSince))+': '+(f.reads||0)+' reads asked of Kalshi, '+(f.failed||0)+' not answered. It said too many requests '+(f.tooManyAnswers||0)+' times, and '+(f.readsNotAsked||0)+' reads were held back while it did. The prices of open tickets missed '+(f.missedReads||0)+' readings.</p>';
  put('wrong',h);
}

function venue(){
  var h='<div class="scroll"><table><thead><tr><th>Ticket</th><th>Tickets</th><th>Paid</th><th>Contracts bought</th><th>Contracts traded taking cash out</th><th>For every 100 bought</th><th>Fees on buying</th><th>Fees on taking cash out</th><th>Fees for every $100 paid</th></tr></thead><tbody>';
  S.arms.forEach(function(a){
    h+='<tr><td>'+esc(a.name)+'</td><td>'+a.tickets+'</td><td>'+usd(a.paidCents)+'</td><td>'+num(a.contractsBought)+'</td><td>'+num(a.contractsOut)+'</td><td>'+(a.outPer100Bought==null?'':num(a.outPer100Bought))+'</td><td>'+usd(a.buyFeeCents)+'</td><td>'+usd(a.outFeeCents)+'</td><td>'+(a.feesPer100PaidCents==null?'':usd(a.feesPer100PaidCents))+'</td></tr>';
  });
  h+='</tbody></table></div><p class="dim small">The first row is the ticket as the venue has it without Lock in: bought once, held to the result. The other two are the same ticket with a rule on it. Fees are at Kalshi\u2019s published rate.</p>';
  put('venue',h);
}

function holder(){
  var h='<div class="scroll"><table><thead><tr><th>Ticket</th><th>Paid</th><th>Returned</th><th>Left alone</th><th>Difference</th><th>For every $100 paid</th><th>Won</th><th>Lost</th><th>Lost, with cash back</th><th>That cash</th></tr></thead><tbody>';
  S.arms.forEach(function(a){
    h+='<tr><td>'+esc(a.name)+'</td><td>'+usd(a.paidCents)+'</td><td>'+usd(a.endCents)+'</td><td>'+usd(a.aloneCents)+'</td><td>'+signed(a.differenceCents)+'</td><td>'+(a.differencePer100PaidCents==null?'':signed(a.differencePer100PaidCents))+'</td><td>'+a.won+'</td><td>'+a.lost+'</td><td>'+(a.arm==='none'?'':of(a.lostWithCash,a.lost))+'</td><td>'+(a.arm==='none'?'':usd(a.lostCashCents))+'</td></tr>';
  });
  h+='</tbody></table></div><p class="dim small">Left alone is what the same contracts returned held to the result. Over many games, expect the difference to settle a little under zero, by the fees paid to take cash out or a little more: taking cash out at the going price spreads results differently, it does not add to them. What changes for the holder is how a ticket ends: fewer end with nothing back.</p>';
  put('holder',h);
}

function rules(){
  var h='<div class="figs">';
  S.arms.forEach(function(a){
    if(a.arm==='back'){
      h+=fig('Stake back filled',of(a.ruleFilled,a.tickets)+' tickets');
      h+=fig('Filled, and the team then lost',of(a.filledThenOther,a.ruleFilled));
    }
    if(a.arm==='stop'){
      h+=fig('Stop loss filled',of(a.ruleFilled,a.tickets)+' tickets');
      h+=fig('Filled, and the team then won',of(a.filledThenOther,a.ruleFilled));
      h+=fig('Filled under its level, on average',a.underLevelCents==null?'no fill yet':num(a.underLevelCents)+'\u00a2 a contract');
      h+=fig('Furthest under its level',a.furthestUnderCents==null?'no fill yet':num(a.furthestUnderCents)+'\u00a2 a contract');
    }
  });
  h+=fig('A rule fired and nothing filled',S.misses+(S.misses===1?' time':' times'))+'</div>';
  put('rules',h);
}

function games(){
  var names={none:'No rule',back:'Stake back',stop:'Stop loss'};
  if(!S.recent.length){put('games','<p class="dim">No game has come into its window yet. A game is bought in the minutes before its scheduled start.</p>');return}
  var h='<div class="scroll"><table><thead><tr><th>Start</th><th class="l">Game</th><th class="l">Team, price to buy</th><th class="l">Result</th><th class="l">Ticket</th><th>Paid</th><th>Returned</th><th>Left alone</th><th class="l">Rule</th></tr></thead><tbody>';
  S.recent.forEach(function(g){
    var head='<td>'+(g.startsAt?esc(when(g.startsAt)):'<span class="dim">none given</span>')+'</td><td class="l">'+esc(g.league)+': '+esc(g.game)+'</td>';
    var state=g.state==='settled'?g.result:g.state;
    if(!g.arms||!g.arms.length){
      h+='<tr class="first">'+head+'<td class="l none">'+(g.team?esc(g.team)+' at '+num(g.askCents)+'\u00a2':'')+'</td><td class="l none">'+esc(state)+'</td><td class="l none wrap" colspan="5">'+esc(g.why||'')+'</td></tr>';
      return;
    }
    g.arms.forEach(function(t,i){
      h+='<tr'+(i===0?' class="first"':'')+'>'+(i===0?head+'<td class="l">'+esc(g.team)+' at '+num(g.askCents)+'\u00a2</td><td class="l">'+esc(state)+(g.why?'<br><span class="note">'+esc(g.why)+'</span>':'')+'</td>':'<td></td><td></td><td></td><td></td>');
      h+='<td class="l">'+esc(names[t.arm]||t.arm)+' <span class="dim">'+esc(t.ticket)+'</span></td><td>'+usd(t.paidCents)+'</td><td>'+(t.endCents==null?'<span class="dim">open</span>':usd(t.endCents))+'</td><td>'+(t.aloneCents==null?'':usd(t.aloneCents))+'</td><td class="l wrap">'+esc(t.rule)+'</td></tr>';
    });
  });
  h+='</tbody></table></div>';
  put('games',h);
}

function draw(){top();if(!S)return;plan();venue();holder();rules();wrong();games()}
function load(){
  fetch('/api/lab/shadow/state',{credentials:'same-origin',headers:{accept:'application/json'}}).then(function(r){
    if(r.status===403){signedOut=true;top();return null}
    return r.json();
  }).then(function(j){if(j&&j.ok){S=j;draw()}}).catch(function(){});
}
load();setInterval(load,15000);setInterval(top,5000);
})();
`;

export function renderLabShadowHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Lock in: shadow run</title>
<style>${LAB_CSS}${CSS}</style>
</head>
<body>
<header>
  <span class="brand">Lock in</span>
  <span class="tag private">Shadow run</span>
  <span class="tag">Kalshi prices, paper account: no order is sent</span>
  <span class="small" id="feed"></span>
  <span class="cash small"><a href="/lab">Private test version</a></span>
</header>
<main>
  <section id="plan"></section>
  <h2>What the venue sees</h2>
  <p class="dim small">Games whose three tickets are all settled. The contracts traded and the fees paid on top of the buy, when a rule takes cash out.</p>
  <section id="venue"></section>
  <h2>What the ticket returned</h2>
  <section id="holder"></section>
  <h2>How the rules filled</h2>
  <section id="rules"></section>
  <h2>What went wrong</h2>
  <section id="wrong"></section>
  <h2>What this does not show</h2>
  <div class="card">
    <ul>
      <li>The fills are paper. Each one is made against Kalshi\u2019s book as it is read a second time, a few seconds after the rule fires, but no order joins the book and nobody trades against it. Real fills can be worse, most of all on a stop loss in a fast market.</li>
      <li>One team a game, in one price range, for the same money. As the plan is set that is the lower priced team, where stake back has room to fill; a favorite bought at 70\u00a2 would need about 90\u00a2 for it. It is a plan fixed in advance, not a venue\u2019s mix of tickets.</li>
      <li>What a holder does next. Whether a ticket holder who gets cash back stays longer or buys again is only seen with a venue.</li>
    </ul>
  </div>
  <h2>The last games</h2>
  <section id="games"></section>
  <h2>Files</h2>
  <div class="card">
    <p><a href="/api/lab/shadow/export/games.csv">Games</a>: every game decided, its three tickets side by side. <a href="/api/lab/shadow/export/tickets.csv">Tickets</a>. <a href="/api/lab/shadow/export/fills.csv">Fills</a>, each with the reading its rule fired on beside the one it filled on. <a href="/api/lab/shadow/export/gaps.csv">Gaps</a>: every stretch the prices of open tickets were not read, with each ticket whose rule was acting and its price before and after, every time Kalshi said too many requests, and every look at the board or buy that failed.</p>
    <p class="dim small">The day by day log and prices: /api/lab/shadow/export/days, then log.jsonl?day= and prices.jsonl?day= beside it.</p>
  </div>
</main>
<script>${SCRIPT}</script>
</body>
</html>`;
}
