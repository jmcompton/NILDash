'use strict';
// The founder's judging page (/admin/judge): rule on recent picks, write house
// rules. Data from /api/admin/judge; see services/judgment.
function html() {
  return `<!doctype html><html><head><meta charset="utf8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Judge the picks</title>
<style>
body{margin:0;background:#0F1A14;color:#e8efe9;font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif}
.w{max-width:720px;margin:0 auto;padding:20px 16px 80px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:28px 0 8px}
.m{color:#9db0a3;font-size:13px}
.c{background:#16241c;border:1px solid #24382c;border-radius:10px;padding:14px;margin:10px 0}
.b{font-weight:700;font-size:16px}
input[type=text]{width:100%;box-sizing:border-box;background:#0F1A14;border:1px solid #24382c;border-radius:8px;color:#e8efe9;padding:9px 10px;font:inherit;margin-top:8px}
button{border:0;border-radius:8px;padding:9px 18px;font:inherit;font-weight:700;cursor:pointer}
.y{background:#4CC283;color:#0F1A14}.n{background:#3a2020;color:#f3b0b0}.g{background:#24382c;color:#e8efe9}
.r{display:flex;gap:10px;margin-top:10px}
.rule{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid #24382c}
.x{background:none;color:#9db0a3;padding:2px 8px}
</style></head><body><div class="w">
<h1>Judge the picks</h1>
<div class="m">Yes or no on each business for that athlete, with one line of why. Your reasons are read before every pick, on every account.</div>
<div id="count" class="m" style="margin-top:6px"></div>
<div id="picks"></div>
<h2>House rules</h2>
<div class="m">Standing rules for every account. Plain words.</div>
<input type="text" id="rule" placeholder="No clinics, dentists or law firms for anyone" maxlength="300">
<div class="r"><button class="g" onclick="addRule()">Add rule</button></div>
<div id="rules" style="margin-top:10px"></div>
</div><script>
function esc(s){var d=document.createElement('div');d.textContent=s==null?'':String(s);return d.innerHTML}
async function api(u,b){var r=await fetch(u,b?{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify(b)}:{credentials:'include'});return r.json()}
function drawRules(rs){document.getElementById('rules').innerHTML=(rs||[]).map(function(r){return '<div class="rule"><span>'+esc(r.rule)+'</span><button class="x" onclick="rmRule('+r.id+')">Remove</button></div>'}).join('')||'<div class="m">None yet.</div>'}
async function load(){var d=await api('/api/admin/judge');drawRules(d.rules);
 document.getElementById('count').textContent=(d.judged||0)+' judged so far. '+(d.picks||[]).length+' waiting.';
 document.getElementById('picks').innerHTML=(d.picks||[]).map(function(p){return '<div class="c" id="p-'+esc(p.id)+'"><div class="b">'+esc(p.brand)+'</div>'
  +'<div class="m">'+esc([p.category,p.lane].filter(Boolean).join(' · '))+'</div>'
  +'<div style="margin-top:6px">for <b>'+esc(p.athlete||'')+'</b>, '+esc(p.who)+(p.where?' ('+esc(p.where)+')':'')+'</div>'
  +'<div class="m">'+esc(p.account||'')+' · '+esc(p.state)+(p.contact?' · to '+esc(p.contact):'')+'</div>'
  +'<input type="text" placeholder="Why (one line)" maxlength="240">'
  +'<div class="r"><button class="y" onclick="rule(this,\\'yes\\')">Right pick</button><button class="n" onclick="rule(this,\\'no\\')">Wrong pick</button></div></div>'}).join('')||'<div class="c m">Nothing waiting. Come back after tonight\\'s run.</div>'}
async function rule(btn,v){var c=btn.closest('.c');var why=c.querySelector('input').value;
 if(v==='no'&&!why.trim()){c.querySelector('input').placeholder='Say why it is wrong, so it is not picked again';c.querySelector('input').focus();return}
 var out=await api('/api/admin/judge',{id:c.id.slice(2),verdict:v,why:why});if(out.ok)c.remove()}
async function addRule(){var i=document.getElementById('rule');var out=await api('/api/admin/house-rules',{rule:i.value});if(out.ok){i.value='';drawRules(out.rules)}}
async function rmRule(id){var out=await api('/api/admin/house-rules',{remove:id});drawRules(out.rules)}
load();
</script></body></html>`;
}
module.exports = { html };
