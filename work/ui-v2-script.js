const $ = id => document.getElementById(id);
const esc = v => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const AGENT = {claude:'Claude', codex:'Codex'};
const STOP_LIMIT = '<p class="small">少数离开 agent 的系统程序可能找不到。合并或保存前，会再次检查进程和文件。</p>';
const STATUS = {needs:['!','等你处理'],conflict:['!','有冲突'],unknown:['?','无法确认'],interrupted:['■','已中断'],stopped:['■','已停止'],working:['●','工作中'],queued:['○','排队中'],delivered:['✓','已交付']};
const ORDER = Object.keys(STATUS);
const PROMPT = '给登录接口加上速率限制：按账号和 IP 计算，每分钟最多 5 次。补上测试。';
const CMD = 'npm install rate-limiter-flexible';

const WORKERS = {
  impl:{name:'后端实现', scope:'src/auth/**、依赖文件', goal:'给登录接口加上速率限制，超过限制时返回 429 和 Retry-After。', accept:'登录成功和失败都计入次数；不改变现有的返回格式。',
    activity:['读取 src/auth/login.ts','搜索现有的限制逻辑','修改 src/auth/rate-limit.ts'],
    diff:[['src/auth/login.ts',[['a','await limitLogin(input.account, request.ip)']]],['src/auth/rate-limit.ts',[['a','export async function limitLogin(account, ip) { … }']]]],
    deps:[['package.json',[['a','"rate-limiter-flexible": "…"']]],['package-lock.json',[['a','（rate-limiter-flexible 的依赖记录）']]]]},
  test:{name:'测试', scope:'tests/auth/**、依赖文件', goal:'按照约定测试次数限制、返回内容和时间窗口重置。', accept:'覆盖同一账号、同一 IP、超过限制和时间窗口重置。',
    activity:['读取 tests/auth/login.test.ts','新建 tests/auth/login-rate-limit.test.ts'],
    diff:[['tests/auth/login-rate-limit.test.ts',[['a','it("第 6 次请求返回 429", async () => {'],['a','  expect(response.status).toBe(429)'],['a','})']]],['package.json',[['a','"supertest": "…"']]],['package-lock.json',[['a','（supertest 的依赖记录）']]]]},
  review:{name:'独立审阅', scope:'只读', goal:'检查合并后的改动是否符合原始需求，并指出问题。', accept:'使用没有参与实现的新会话；不修改文件。',
    activity:['读取合并后的改动','对照原始需求'], diff:[]}
};
const IDS = Object.keys(WORKERS);
const BASE_AGENTS = {impl:'codex', test:'claude', review:'codex'};

const SCENES = {
  empty:      {label:'新任务', w:null},
  plan:       {label:'确认计划', w:null},
  working:    {label:'工作中', w:['working','working','queued'], n:4},
  needs:      {label:'等你处理（2 项）', w:['working','working','queued'], n:4, pending:['approval','question']},
  conflict:   {label:'有冲突', w:['conflict','conflict','queued'], n:6, pending:['conflict']},
  review:     {label:'审阅中', w:['delivered','delivered','working'], n:7},
  ready:      {label:'等你确认', w:['delivered','delivered','delivered'], n:11},
  saved:      {label:'已保存', w:['delivered','delivered','delivered'], n:11},
  stopped:    {label:'已停止', w:['stopped','stopped','stopped'], n:4},
  interrupted:{label:'重启后恢复', w:['unknown','interrupted','queued'], n:4, pending:['interrupted']}
};
const MESSAGES = [
  ['主 agent','后端实现','接口约定：超过限制时返回 429 和 Retry-After。'],
  ['主 agent','测试','按同一约定编写测试，不用等实现完成。'],
  ['测试','主 agent','次数按账号计算，还是按 IP 计算？',true],
  ['主 agent','测试、后端实现','原始需求已经说明：账号和 IP 都要计算。'],
  ['后端实现','主 agent','已交付。改动见“改动”标签。'],
  ['测试','主 agent','已交付：新增了测试文件，并修改了依赖文件。'],
  ['主 agent','独立审阅','两份改动已经合并，请检查合并后的版本。'],
  ['独立审阅','主 agent','缺少时间窗口重置的测试。',true],
  ['主 agent','测试','请补上这个测试（第 1 次返工，最多 2 次）。'],
  ['测试','主 agent','已补上时间窗口重置的测试。'],
  ['独立审阅','主 agent','已重新检查最新版本，没有新的问题。']
];

const fresh = () => ({agents:{...BASE_AGENTS}, extra:[], queue:[], records:[], override:{}, direct:{}, pending:[], denied:false, denying:false, checked:false, answer:'', view:null, worker:null, tab:'task'});
const s = {scene:'empty', prompt:PROMPT, lead:'claude', strip:null, ...fresh()};

const has = t => s.pending.some(p => p.t === t);
const running = () => ['working','needs','review'].includes(s.scene);
// Until the user folds or unfolds the list, it opens only on wide screens while there is live work or something to resolve.
const stripOpen = () => s.strip ?? (matchMedia('(min-width:821px) and (min-height:700px)').matches && (running() || s.pending.length > 0));
const active = st => ['working','needs'].includes(st);
function status(id){
  if (s.override[id]) return s.override[id];
  if (id === 'impl' && has('approval') || id === 'test' && has('question')) return 'needs';
  if (s.scene === 'interrupted' && s.checked && id === 'impl') return 'interrupted';
  return SCENES[s.scene].w?.[IDS.indexOf(id)] || 'queued';
}
function note(id){
  const st = status(id);
  return {
    needs: id === 'impl' ? '请求安装依赖' : '需要你决定计数存在哪里',
    conflict:'和另一个 agent 的改动冲突', unknown:'进程可能还在运行', interrupted:'重启前没有完成，改动已保留', stopped:'改动已保留',
    working:{impl:'正在接入登录接口', test:'正在编写测试', review:'正在检查合并后的结果'}[id],
    queued:'等待改动合并', delivered: id === 'review' ? '已检查最新版本' : '已提交改动'
  }[st];
}
const diffFor = id => [...WORKERS[id].diff, ...(id === 'impl' && !s.denied ? WORKERS.impl.deps : [])];
function combined(onlyShared){
  const files = {};
  IDS.forEach(id => diffFor(id).forEach(([path, lines]) => (files[path] ||= []).push([id, lines])));
  return Object.entries(files).filter(([,v]) => !onlyShared || v.length > 1);
}
function messages(){
  const all = MESSAGES.slice(0, SCENES[s.scene].n), asked = [];
  if (has('question') || s.answer) asked.push(['测试','主 agent','计数应该存在哪里？',true], ['主 agent','你','原始需求没有说明，请你决定。',true]);
  if (s.answer) asked.push(['你','主 agent、测试、后端实现', s.answer]);
  return [...all.slice(0, 4), ...asked, ...all.slice(4)];
}
const pill = st => `<span class="st ${st}"><i aria-hidden="true">${STATUS[st][0]}</i>${STATUS[st][1]}</span>`;
const say = t => { $('live').textContent = ''; setTimeout(() => $('live').textContent = t, 30); };
const lead = html => `<div class="lead"><span class="by">主 agent · ${AGENT[s.lead]}</span><div>${html}</div></div>`;
const lines = list => list.map(([k,t]) => `<div class="${k}">${k === 'a' ? '+' : '−'} ${esc(t)}</div>`).join('');

function sidebar(){
  const here = s.scene !== 'empty', n = s.pending.length || (['plan','ready'].includes(s.scene) ? 1 : 0);
  const group = n ? '等你处理' : running() ? '进行中' : '最近';
  $('side').innerHTML = `<div class="brand">C3Code</div>
    <button class="row" data-act="new"><span aria-hidden="true">＋</span><span class="grow">新任务</span></button>
    ${here ? `<div class="group">${group}</div><button class="row" aria-current="page" data-act="current"><span class="grow clip">登录速率限制</span>${n ? `<span class="badge"><span class="sr">等你处理：</span>${n}</span>` : ''}</button>` : ''}
    <div class="project clip">项目：example-app</div>`;
}

function planCard(){
  return `<section class="card attn"><header><h2 class="grow" tabindex="-1" data-focus>团队计划</h2><span class="small">3 个 agent</span></header>
    <div class="body"><p>先由两个 agent 同时工作，再由一个新会话检查合并后的结果。</p>
    <p class="note">“后端实现”和“测试”都可能修改依赖文件（package.json 和 lockfile）。它们会分开工作，合并时可能出现冲突。</p>
    <p class="note">你有 3 个未提交的文件改动。agent 从最新的 commit 开始工作，看不到这些改动，也不会修改它们。</p>
    <p class="small">多个 agent 会同时消耗订阅额度或费用。v0.1 不能设置费用上限。</p></div>
    ${Object.entries(WORKERS).map(([id,w]) => `<div class="task"><div class="grow"><strong>${w.name}</strong><p>${esc(w.goal)}</p><span class="small">范围：${esc(w.scope)}</span></div>
      <select data-agent="${id}" aria-label="${w.name}使用的 agent">${Object.entries(AGENT).map(([k,v]) => `<option value="${k}"${s.agents[id] === k ? ' selected' : ''}>${v}</option>`).join('')}</select></div>`).join('')}
    <footer><button class="btn primary" data-act="start">开始协作</button><button class="btn" data-act="edit">修改计划</button></footer></section>`;
}

function stream(){
  if (s.scene === 'empty') return `<div class="welcome"><h2>今天想完成什么？</h2><p class="small">描述目标。主 agent 会安排分工，经你确认后再开始。</p></div>`;
  const out = [`<div class="user">${esc(s.prompt)}</div>`];
  if (s.scene === 'plan') out.push(lead('我把任务分成三部分。请先确认计划。'), planCard());
  else {
    out.push(lead('计划已经确认。每个负责实现的 agent 都有独立的工作目录。'),
      `<details class="log"><summary>已确认的计划 · 3 个 agent</summary>${IDS.map(id => `<p><strong>${WORKERS[id].name}</strong> · ${AGENT[s.agents[id]]}<br><span class="small">${esc(WORKERS[id].goal)}</span></p>`).join('')}</details>`);
    s.records.forEach(r => out.push(`<p class="record"><span aria-hidden="true">${r.ok ? '✓' : '×'}</span><span>${esc(r.text)}</span></p>`));
    if (s.denied) out.push(lead('“后端实现”会改用不需要新依赖的方案。'));
    if (['review','ready','saved'].includes(s.scene)) out.push(lead('两份改动已经合并，由没有参与实现的新会话检查。'));
    if (s.scene === 'ready') out.push(`<section class="card attn"><header><h2 class="grow" tabindex="-1" data-focus>结果等你确认</h2><span class="st needs"><i aria-hidden="true">!</i>未验证</span></header>
      <div class="body"><dl class="facts"><dt>改动</dt><dd>${combined().length} 个文件，都在约定范围内</dd><dt>测试</dt><dd>测试 agent 表示已通过。C3Code 没有独立运行测试</dd><dt>审阅</dt><dd>发现 1 个问题；修复后已重新检查最新版本</dd></dl></div>
      <footer><button class="btn primary" data-act="result">查看合并后的改动</button><button class="btn" data-act="save">保存到新分支…</button><button class="btn plain" data-act="edit">继续修改</button></footer></section>`);
    if (s.scene === 'saved') out.push(`<section class="card"><header><h2 class="grow" tabindex="-1" data-focus>已保存到新分支</h2><span class="small">未验证</span></header><div class="body"><code class="cmd">c3/login-rate-limit</code><p>当前分支和未提交的改动都没有变化。</p></div><footer><button class="btn" data-act="result">查看改动</button></footer></section>`);
    if (s.scene === 'stopped') out.push(`<section class="card"><header><h2 class="grow" tabindex="-1" data-focus>团队已停止</h2></header><div class="body"><p>没有找到仍在运行的进程。改动和记录都会保留，没有合并到任何分支。</p>${STOP_LIMIT}</div><footer><button class="btn" data-act="resume">继续协作…</button><button class="btn plain" data-act="edit">告诉主 agent 怎么调整</button></footer></section>`);
  }
  s.extra.forEach(m => out.push(`<div class="user">${esc(m.text)}</div>`, lead(`<span class="small">${m.now ? '已请求立即处理。' : ''}这是原型，没有连接真实的 agent。</span>`)));
  return `<div class="stream">${out.join('')}</div>`;
}

function tray(){
  const p = s.pending[0];
  if (!p) return '';
  const w = p.id && WORKERS[p.id], more = s.pending.length > 1 ? `<span class="small">第 1 项，共 ${s.pending.length} 项</span>` : '';
  const head = t => `<header><h2 class="grow" tabindex="-1" data-focus id="trayTitle">${t}</h2>${more}</header>`;
  const box = (title, body, foot) => `<section class="card attn" aria-labelledby="trayTitle">${head(title)}<div class="body">${body}</div><footer>${foot}</footer></section>`;
  if (p.t === 'approval') return box('允许“后端实现”运行这个命令吗？',
    `<code class="cmd">${CMD}</code><dl class="facts"><dt>目录</dt><dd>“后端实现”的 worktree</dd><dt>原因</dt><dd>用于实现速率限制</dd><dt>影响</dt><dd>修改依赖文件，并从网络下载代码。安装时可能运行脚本</dd></dl>${s.denying
      ? '<label for="reason">希望它怎么做？（可选）</label><textarea id="reason" class="field" rows="2" placeholder="例如：不要增加新依赖"></textarea>'
      : '<p class="small">只对这一次有效。主 agent 不能替你批准。</p>'}`,
    s.denying ? '<button class="btn danger" data-act="deny">确认拒绝</button><button class="btn plain" data-act="undeny">返回</button>'
              : '<button class="btn primary" data-act="allow">允许一次</button><button class="btn" data-act="askDeny">拒绝…</button><button class="btn plain" data-act="open" data-id="impl">查看任务</button>');
  if (p.t === 'question') return `<form id="qform"><section class="card attn" aria-labelledby="trayTitle">${head('计数应该存在哪里？')}<div class="body">
    <p class="small">“测试”提出，“后端实现”也需要知道。原始需求没有说明，所以主 agent 不能替你决定。</p>
    <fieldset><legend class="sr">选择答案</legend>
      <label class="opt"><input type="radio" name="ans" value="存在内存里"><span>内存<br><span class="small">最简单。重启后会清零，多个服务之间不共享</span></span></label>
      <label class="opt"><input type="radio" name="ans" value="存在现有的 Redis 里"><span>现有的 Redis<br><span class="small">多个服务可以共享，但 Redis 必须可用</span></span></label></fieldset>
    <label class="sr" for="qtext">其他答案</label><textarea id="qtext" class="field" rows="1" placeholder="或者填写其他答案"></textarea><p class="err" id="qerr" role="alert" hidden>请选择或填写一个答案。</p></div>
    <footer><button class="btn primary" type="submit">发送回答</button></footer></section></form>`;
  if (p.t === 'conflict') return box('有 2 个文件发生冲突',
    '<code class="cmd">package.json<br>package-lock.json</code><p>两个 agent 修改了相同的位置。已经停止合并，两份改动都还在。</p>',
    '<button class="btn primary" data-act="compare">对比两份改动</button><button class="btn" data-act="resolve">让主 agent 提出方案…</button>');
  if (p.t === 'interrupted') return s.checked
    ? box('上次的工作被中断，要继续吗？','<p>没有找到仍在运行的进程。消息和改动都已保留，没有自动重试任何操作。</p>' + STOP_LIMIT + '<p class="small">继续会再次消耗额度。无法确认是否执行过的命令，要重新请求批准。</p>','<button class="btn primary" data-act="resume">继续协作…</button><button class="btn" data-act="settleStop">保持停止</button>')
    : box('先检查“后端实现”的进程','<p>C3Code 重启后，无法确认它的进程是否还在运行。检查后没有找到进程，才能继续、合并或保存。</p>','<button class="btn primary" data-act="check">检查进程</button><button class="btn plain" data-act="open" data-id="impl">查看任务</button>');
  if (p.t === 'one') return box(`“${w.name}”已停止，接下来怎么办？`,'<p>没有找到仍在运行的进程，改动也已保留。需要它的后续步骤会先等待。</p>' + STOP_LIMIT,
    `<button class="btn primary" data-act="continueOne" data-id="${p.id}">继续这个任务</button><button class="btn" data-act="edit">让主 agent 调整计划</button><button class="btn plain danger" data-act="stopAll">停止整个团队</button>`);
  return '';
}

function strip(){
  if (!SCENES[s.scene].w) return '';
  const count = {};
  IDS.forEach(id => { const st = status(id); count[st] = (count[st] || 0) + 1; });
  const sum = ORDER.filter(k => count[k]).map(k => `<span class="st ${k}"><i aria-hidden="true">${STATUS[k][0]}</i>${count[k]} 个${STATUS[k][1]}</span>`).join('');
  const ids = [...IDS].sort((a, b) => ORDER.indexOf(status(a)) - ORDER.indexOf(status(b)));
  return `<section class="strip" aria-label="团队"><div class="striphead"><button class="fold grow" data-act="fold" aria-expanded="${stripOpen()}" aria-controls="crew"><span aria-hidden="true">${stripOpen() ? '▾' : '▸'}</span><strong>团队</strong>${sum}</button>
      <button class="btn plain sm" data-act="team">消息</button>${running() ? '<button class="btn plain sm danger" data-act="stopAll">全部停止</button>' : ''}</div>
    <div id="crew"${stripOpen() ? '' : ' hidden'}>${ids.map(id => `<button class="worker" data-act="open" data-id="${id}"><span class="grow clip"><strong>${WORKERS[id].name}</strong> <span class="small">${AGENT[s.agents[id]]} · ${note(id)}</span></span>${pill(status(id))}</button>`).join('')}</div></section>`;
}

function queue(){
  return s.queue.map((t, i) => `<div class="qmsg"><span class="small">${running() ? '本轮结束后发送' : '未发送'}</span><span class="grow clip">${esc(t)}</span>
    <button class="btn plain sm" data-act="qnow" data-i="${i}">立即发送</button><button class="btn plain sm" data-act="qedit" data-i="${i}">编辑</button><button class="btn plain sm" data-act="qdel" data-i="${i}" aria-label="删除这条消息">×</button></div>`).join('');
}

const msg = ([f,t,x,ask]) => `<div class="msg${ask ? ' ask' : ''}"><b>${esc(f)} → ${esc(t)}</b>${esc(x)}</div>`;
const closeBtn = '<button class="btn plain icon" data-act="close" aria-label="关闭侧边面板">×</button>';
function panel(){
  const open = s.view && SCENES[s.scene].w;
  $('panel').hidden = !open; $('app').classList.toggle('panel-open', !!open);
  if (!open) return;
  if (s.view === 'team') {
    $('panel').innerHTML = `<header><h2 class="grow" tabindex="-1" id="pTitle">团队消息</h2>${closeBtn}</header><div class="pbody"><p class="small">所有消息都经过 C3Code 并保存。消息不能代替你的批准。</p><div class="list">${messages().map(msg).join('')}</div></div>`;
    return;
  }
  if (s.view === 'result' || s.view === 'compare') {
    const cmp = s.view === 'compare', files = combined(cmp);
    $('panel').innerHTML = `<header><h2 class="grow" tabindex="-1" id="pTitle">${cmp ? '对比冲突' : '合并后的改动'}</h2>${closeBtn}</header><div class="pbody">
      <p class="small">${cmp ? '还没有合并。下面是两个 agent 各自的改动。' : `${files.length} 个文件 · 已由新会话审阅 · 未验证`}</p>
      ${files.map(([path, parts]) => `<details class="diff" open><summary>${esc(path)}</summary>${parts.map(([id, l]) => `<p class="owner">${cmp ? '' : '来自任务：'}${WORKERS[id].name}</p>${lines(l)}`).join('')}</details>`).join('')}
      <p class="small">${cmp ? '' : '这里显示改动来自哪个任务，不是 AI 行归因。'}原型只显示部分改动。</p></div>`;
    return;
  }
  const id = s.worker, w = WORKERS[id], st = status(id);
  const mine = [...messages().filter(m => m[0].includes(w.name) || m[1].includes(w.name)), ...(s.direct[id] || []).map(t => ['你', `${w.name}、主 agent`, t])];
  const tabs = {task:'任务', progress:'进展', changes:'改动'};
  const body = {
    task:`<dl class="facts"><dt>目标</dt><dd>${esc(w.goal)}</dd><dt>范围</dt><dd>${esc(w.scope)}</dd><dt>完成标准</dt><dd>${esc(w.accept)}</dd><dt>工作目录</dt><dd>${id === 'review' ? '合并结果的只读副本' : '独立的 worktree'}</dd></dl><p class="note">${id === 'review' ? '审阅结束后，会检查文件是否有变化。' : '范围不能完全阻止 agent 修改其他文件。交付时会检查，超出范围的改动要由你确认。'}</p>`,
    progress:`<p>${note(id)}</p>${st === 'queued' ? '' : `<details class="log"><summary>${w.activity.length} 项操作</summary>${w.activity.map(a => `<p class="small">${esc(a)}</p>`).join('')}</details>`}<h3>消息</h3>${mine.length ? `<div class="list">${mine.map(msg).join('')}</div>` : '<p class="small">还没有消息。</p>'}`,
    changes:['delivered','conflict','stopped','interrupted'].includes(st) && diffFor(id).length
      ? `${['stopped','interrupted'].includes(st) ? '<p class="note">这些改动还没有完成，也没有交付。</p>' : ''}${diffFor(id).map(([p, l]) => `<details class="diff" open><summary>${esc(p)}</summary>${lines(l)}</details>`).join('')}<p class="small">原型只显示部分改动。</p>`
      : `<p class="small">${id === 'review' ? '审阅 agent 不修改文件。' : st === 'unknown' ? '检查后没有找到仍在运行的进程，才会显示改动。' : '交付后会在这里显示改动。'}</p>`
  }[s.tab];
  $('panel').innerHTML = `<header><h2 class="grow clip" tabindex="-1" id="pTitle">${w.name}</h2>${pill(st)}${closeBtn}</header>
    <div class="tabs" role="tablist" aria-label="${w.name}">${Object.entries(tabs).map(([k,v]) => `<button role="tab" id="tab-${k}" aria-controls="tabBody" aria-selected="${s.tab === k}" tabindex="${s.tab === k ? 0 : -1}" data-act="tab" data-tab="${k}">${v}</button>`).join('')}</div>
    <div class="pbody" role="tabpanel" id="tabBody" aria-labelledby="tab-${s.tab}" tabindex="0"><span class="small">${AGENT[s.agents[id]]}</span>${body}${running() && active(st) ? '<div><button class="btn danger" data-act="stopOne">停止这个 agent</button></div>' : ''}</div>
    ${running() && active(st) ? `<div class="pdock"><form class="composer" id="pform"><label class="sr" for="pinput">给${w.name}的消息</label><textarea id="pinput" rows="1" placeholder="给${w.name}发消息，主 agent 也会看到"></textarea><button class="btn primary icon send" aria-label="发送">↑</button></form></div>` : ''}`;
}

function sendState(){
  const text = $('input').value.trim(), stop = running() && !text;
  $('send').textContent = stop ? '■' : '↑';
  $('send').setAttribute('aria-label', stop ? '停止整个团队' : running() ? '加入队列' : '发送');
  $('send').disabled = !stop && !text;
  $('hint').textContent = running() && text ? 'Enter 排队 · ⌘/Ctrl+Enter 立即发送' : '';
}
function grow(t){ t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 180) + 'px'; }
function focusNext(){
  const t = $('tray').querySelector('[data-focus]') || $('stream').querySelector('[data-focus]');
  if (t) { t.focus({preventScroll:true}); (t.closest('.card') || t).scrollIntoView({block:'nearest'}); } else $('input').focus();
}
function render({focus=false, focusPanel=false}={}){
  sidebar(); $('stream').innerHTML = stream(); $('stream').style.height = s.scene === 'empty' ? '100%' : '';
  $('tray').innerHTML = tray(); $('strip').innerHTML = strip(); $('queue').innerHTML = queue(); panel();
  $('title').textContent = s.scene === 'empty' ? '' : '登录速率限制';
  $('scene').value = s.scene; $('leadSel').value = s.lead; $('leadSel').disabled = s.scene !== 'empty';
  $('input').placeholder = s.scene === 'empty' ? '描述要完成的目标…' : '给主 agent 发消息…';
  sendState();
  if (focusPanel && $('pTitle')) $('pTitle').focus(); else if (focus) focusNext();
}
function go(scene, {focus=true}={}){
  const keep = {prompt:s.prompt, lead:s.lead};
  if (['empty','plan'].includes(scene)) Object.assign(s, fresh(), keep);
  if (scene === 'empty') s.prompt = PROMPT;
  if (['needs','conflict'].includes(scene)) { s.denied = false; s.records = []; s.answer = ''; }
  Object.assign(s, {scene, strip:null, override:{}, denying:false, checked:false, view:null, worker:null, pending:(SCENES[scene].pending || []).map(t => ({t}))});
  render({focus}); say(SCENES[scene].label);
}
function resolve(record){
  if (record) s.records.push(record);
  s.pending.shift(); s.denying = false;
  if (s.scene === 'needs' && !s.pending.length) s.scene = 'working';
  render({focus:true}); say(record ? record.text : '已处理');
}
function confirmBox(title, text, label, cls, done){
  const d = $('dlg');
  d.innerHTML = `<h2 id="dlgTitle">${esc(title)}</h2><p>${esc(text)}</p><div class="acts"><button class="btn plain" data-close autofocus>取消</button><button class="btn ${cls}" data-ok>${esc(label)}</button></div>`;
  d.querySelector('[data-close]').onclick = () => d.close();
  d.querySelector('[data-ok]').onclick = () => { d.close(); done(); };
  d.showModal();
}
function setMenu(open){
  $('side').classList.toggle('open', open); $('menu').setAttribute('aria-expanded', String(open));
  if (open) $('side').querySelector('button').focus();
}
let opener = null;
function openPanel(view, b){
  if (!$('panel').contains(b)) opener = `[data-act="${b.dataset.act}"]${b.dataset.id ? `[data-id="${b.dataset.id}"]` : ''}`;
  s.view = view; render({focusPanel:true});
}
function closePanel(){
  s.view = null; s.worker = null; render();
  const t = opener && [...document.querySelectorAll(opener)].find(e => e.offsetParent); (t || $('input')).focus(); opener = null;
}
function send(now){
  const v = $('input').value.trim();
  if (!v) { if (!now && running()) ACT.stopAll(); return; }
  $('input').value = ''; grow($('input'));
  if (s.scene === 'empty') { go('plan', {focus:false}); s.prompt = v; render({focus:true}); return; }
  if (running() && !now) { s.queue.push(v); render(); $('input').focus(); say('已加入队列'); return; }
  s.extra.push({text:v, now:running()}); render(); $('input').focus(); $('scroll').scrollTop = $('scroll').scrollHeight;
}

const ACT = {
  new(){ setMenu(false); go('empty', {focus:false}); $('input').focus(); },
  current(){ setMenu(false); },
  start(){ go('working'); },
  edit(){ $('input').focus(); },
  allow(){ resolve({ok:true, text:`你允许“后端实现”运行了一次：${CMD}`}); },
  askDeny(){ s.denying = true; render(); $('reason').focus(); },
  undeny(){ s.denying = false; render({focus:true}); },
  deny(){ const r = $('reason').value.trim(); s.denied = true; resolve({ok:false, text:`你拒绝了“后端实现”运行：${CMD}${r ? `。说明：${r}` : ''}`}); },
  resolve(){ confirmBox('采用主 agent 的方案？','保留两个依赖，然后重新生成 lockfile。运行命令前仍会单独请求批准。合并后的结果会交给新会话审阅。','采用方案','primary',() => { const r = {ok:true, text:'你采用了主 agent 的冲突解决方案：保留两个依赖'}; go('review', {focus:false}); s.records.push(r); render({focus:true}); }); },
  check(){ s.checked = true; render({focus:true}); say('没有找到仍在运行的进程'); },
  resume(){ confirmBox('继续协作？','agent 会从已保留的改动继续。这会再次消耗额度，原来的权限和限制不变。','继续','primary',() => go('working')); },
  settleStop(){ go('stopped'); },
  continueOne(b){ delete s.override[b.dataset.id]; s.pending = s.pending.filter(p => !(p.t === 'one' && p.id === b.dataset.id)); render({focus:true}); say('已继续'); },
  fold(){ s.strip = !stripOpen(); render(); document.querySelector('[data-act=fold]').focus(); },
  team(b){ openPanel('team', b); },
  result(b){ openPanel('result', b); },
  compare(b){ openPanel('compare', b); },
  open(b){ s.worker = b.dataset.id; s.tab = 'task'; openPanel('worker', b); },
  close: closePanel,
  tab(b){ s.tab = b.dataset.tab; panel(); $('tab-' + s.tab).focus(); },
  qnow(b){ const [t] = s.queue.splice(+b.dataset.i, 1); s.extra.push({text:t, now:running()}); render(); $('input').focus(); say('已立即发送'); },
  qedit(b){ const i = +b.dataset.i, draft = $('input').value, t = s.queue[i]; if (draft.trim()) s.queue[i] = draft; else s.queue.splice(i, 1); $('input').value = t; render(); grow($('input')); $('input').focus(); },
  qdel(b){ s.queue.splice(+b.dataset.i, 1); render(); $('input').focus(); say('已删除'); },
  stopAll(){ confirmBox('停止整个团队？','主 agent 和所有正在工作的 agent 都会停止。改动会保留，不会合并。排队的消息不会发送。','全部停止','danger',() => go('stopped')); },
  stopOne(){ const id = s.worker; confirmBox(`停止“${WORKERS[id].name}”？`,'其他 agent 会继续工作。停止后，由你决定是继续这个任务，还是调整计划。','停止','danger',() => {
    const own = {impl:'approval', test:'question'}[id];
    s.pending = s.pending.filter(p => p.t !== own); s.pending.unshift({t:'one', id}); s.override[id] = 'stopped'; s.denying = false; s.view = null; s.worker = null; render({focus:true}); say(WORKERS[id].name + '已停止'); }); },
  save(){ confirmBox('保存到新分支？','保存前会再次检查进程和文件，如果有变化就先停下来，请你处理。会创建 c3/login-rate-limit。不会修改当前分支，不会影响未提交的改动，也不会推送。结果仍会标为“未验证”。','创建分支','primary',() => go('saved')); }
};
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b && ACT[b.dataset.act]) ACT[b.dataset.act](b); });
document.addEventListener('change', e => {
  if (e.target.dataset.agent) s.agents[e.target.dataset.agent] = e.target.value;
  if (e.target.id === 'scene') go(e.target.value, {focus:false});
  if (e.target.id === 'leadSel') s.lead = e.target.value;
});
document.addEventListener('input', e => { if (e.target.tagName === 'TEXTAREA') grow(e.target); if (e.target.id === 'input') sendState(); });
document.addEventListener('keydown', e => {
  const composing = e.isComposing || e.keyCode === 229;
  if (e.target.tagName === 'TEXTAREA' && e.target.form && e.key === 'Enter' && !e.shiftKey && !composing) {
    e.preventDefault();
    if (e.target.id === 'input') { if (e.target.value.trim()) send(e.metaKey || e.ctrlKey); }
    else if (e.target.value.trim()) e.target.form.requestSubmit();
    return;
  }
  if (e.target.getAttribute('role') === 'tab' && ['ArrowLeft','ArrowRight'].includes(e.key)) {
    const all = [...e.target.parentElement.children], n = (all.indexOf(e.target) + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length;
    ACT.tab(all[n]); return;
  }
  if (e.key === 'Escape' && !composing && !$('dlg').open) {
    if ($('side').classList.contains('open')) { setMenu(false); $('menu').focus(); }
    else if (!$('panel').hidden) closePanel();
    else if (s.denying) ACT.undeny();
  }
});
document.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'form') return send(false);
  if (e.target.id === 'pform') {
    const v = $('pinput').value.trim(); if (!v) return;
    (s.direct[s.worker] ||= []).push(v); s.tab = 'progress'; panel(); $('pinput').focus(); say('消息已发送，主 agent 也能看到'); return;
  }
  if (e.target.id === 'qform') {
    const v = $('qtext').value.trim() || new FormData(e.target).get('ans');
    if (!v) { $('qerr').hidden = false; e.target.querySelector('input').focus(); return; }
    s.answer = v; resolve({ok:true, text:`你回答了“计数应该存在哪里？”：${v}`});
  }
});
$('menu').onclick = () => setMenu(!$('side').classList.contains('open'));
$('backdrop').onclick = () => { setMenu(false); $('menu').focus(); };
$('scene').innerHTML = Object.entries(SCENES).map(([k,v]) => `<option value="${k}">${v.label}</option>`).join('');
render(); $('input').focus();
