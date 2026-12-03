// @file js/92-planned.js
// 计划/周期交易：列表、新增/编辑/删除、手动与自动生成。

// ── 计划的“下次日期 / 状态 / 已生成记录”（列表排序、卡片、历史弹窗共用同一套口径）──

function _plDateStr(y, m, d) {   // m 为 0 基月份；d 超过当月天数时取当月最后一天（31 号的计划在 2 月落在 28/29 号）
    const last = new Date(y, m + 1, 0).getDate();
    const dd = Math.min(Math.max(parseInt(d) || 1, 1), last);
    const dt = new Date(y, m, dd);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

// 这个计划已经生成过的交易：优先按 fromPlannedId；没有该字段的老记录，用“[计划] 名称”备注前缀兜底
function getPlannedGeneratedTransactions(plan) {
    const prefix = `[计划] ${plan.name}`;
    return transactions.filter(t => {
        if (t.fromPlannedId != null) return t.fromPlannedId === plan.id;
        return t.ownerName === plan.ownerName && typeof t.desc === 'string' && t.desc.indexOf(prefix) === 0;
    }).sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

function getNextGenerationDate(plan, now) {
    now = now || new Date();
    const todayStr = _plDateStr(now.getFullYear(), now.getMonth(), now.getDate());
    if (plan.recurrence && plan.recurrence !== 'monthly') return null;
    if (plan.endDate && plan.endDate < todayStr) return null;
    // 已经生成过的月份（含手动提前/补记的）：这些月份不再算“下次”
    const doneMonths = new Set();
    getPlannedGeneratedTransactions(plan).forEach(t => { if (t.date) doneMonths.add(String(t.date).slice(0, 7)); });
    if (plan.lastGenerated) doneMonths.add(String(plan.lastGenerated).slice(0, 7));
    // 起点 = 今天与开始日期里较晚的一个
    const floor = (plan.startDate && plan.startDate > todayStr) ? plan.startDate : todayStr;
    const fy = parseInt(floor.slice(0, 4)), fm = parseInt(floor.slice(5, 7)) - 1;
    for (let i = 0; i < 60; i++) {   // 最多往后找 5 年，防止死循环
        const cand = _plDateStr(fy, fm + i, plan.dayOfMonth);
        if (cand < floor) continue;
        if (doneMonths.has(cand.slice(0, 7))) continue;
        if (plan.endDate && cand > plan.endDate) return null;
        return cand;
    }
    return null;
}

// 'active' 进行中 / 'pending' 未开始 / 'ended' 已结束
function getPlannedStatus(plan, now) {
    now = now || new Date();
    const todayStr = _plDateStr(now.getFullYear(), now.getMonth(), now.getDate());
    if (plan.endDate && plan.endDate < todayStr) return 'ended';
    if (!getNextGenerationDate(plan, now)) return 'ended';
    if (plan.startDate && plan.startDate > todayStr) return 'pending';
    return 'active';
}

function renderPlannedTransactions() {
    const container = $('planned-list-container');
    if (!container) return;
    container.innerHTML = '';
    if (userPlannedTransactions.length === 0) {
        container.innerHTML = '<div class="alert alert-secondary">暂无计划交易，点击上方"新增计划"按钮创建。</div>';
        return;
    }
    const now = new Date();
    const rank = { active: 0, pending: 1, ended: 2 };
    const items = userPlannedTransactions.map(plan => ({
        plan, status: getPlannedStatus(plan, now), next: getNextGenerationDate(plan, now)
    }));
    // 进行中（下次生成日从近到远）→ 未开始（开始日从近到远）→ 已结束（结束日从近到远）；同日再按名称，保证顺序稳定
    items.sort((a, b) => {
        if (a.status !== b.status) return rank[a.status] - rank[b.status];
        let c = 0;
        if (a.status === 'ended') c = String(b.plan.endDate || b.plan.startDate || '').localeCompare(String(a.plan.endDate || a.plan.startDate || ''));
        else c = String(a.next || '').localeCompare(String(b.next || ''));
        return c || String(a.plan.name || '').localeCompare(String(b.plan.name || ''), 'zh') || (a.plan.id - b.plan.id);
    });
    const badge = { active: '<span class="badge bg-success ms-2">进行中</span>', pending: '<span class="badge bg-info text-dark ms-2">未开始</span>', ended: '<span class="badge bg-secondary ms-2">已结束</span>' };
    items.forEach(({ plan, status, next }) => {
        const acc = accounts.find(a => a.id == plan.accountId);
        const cur = acc ? acc.currency : 'RMB';
        const sym = CURRENCY_SYMBOLS[cur] || '';
        const hist = getPlannedGeneratedTransactions(plan);
        const histSum = hist.reduce((n, t) => n + Math.abs(t.amount || 0), 0);
        const card = document.createElement('div');
        card.className = 'card mb-3 shadow-sm' + (status === 'ended' ? ' opacity-75' : '');
        card.innerHTML = `
            <div class="card-body">
                <div class="d-flex justify-content-between align-items-start">
                    <div class="flex-grow-1" style="min-width:0;">
                        <h6 class="mb-2"><i class="bi bi-calendar-event text-primary"></i> ${_escHtml(plan.name)}${badge[status]}</h6>
                        <div class="row g-2 small text-muted mb-2">
                            <div class="col-auto"><i class="bi bi-arrow-repeat"></i> 每月 ${_escHtml(plan.dayOfMonth)} 号</div>
                            <div class="col-auto"><i class="bi bi-wallet2"></i> ${acc ? _escHtml(acc.name) : '<span class="text-danger">账户已删除</span>'}</div>
                            <div class="col-auto"><i class="bi bi-tag"></i> ${_escHtml(plan.category)}</div>
                            <div class="col-auto fw-bold ${plan.type === 'expense' ? 'text-danger' : 'text-success'}">${sym}${formatAmount(Math.abs(plan.amount), cur)}</div>
                        </div>
                        <div class="small text-muted">
                            <i class="bi bi-calendar-check"></i>
                            ${next ? `下次生成: ${next} | ` : ''}开始: ${_escHtml(plan.startDate)}${plan.endDate ? ` | 结束: ${_escHtml(plan.endDate)}` : ' | 无限期'}
                        </div>
                        ${hist.length ? `<div class="small text-success mt-1"><i class="bi bi-check-circle"></i> 已生成 ${hist.length} 笔 · 合计 ${sym}${formatAmount(histSum, cur)} · 最近 ${_escHtml(hist[0].date)}</div>` : '<div class="small text-muted mt-1"><i class="bi bi-dash-circle"></i> 尚未生成过交易</div>'}
                        ${plan.desc ? `<div class="small mt-1"><i class="bi bi-file-text"></i> ${_escHtml(plan.desc)}</div>` : ''}
                    </div>
                    <div class="btn-group ms-2 flex-shrink-0">
                        <button class="btn btn-sm btn-outline-secondary" title="历史记录" onclick="openPlannedHistory(${plan.id})"><i class="bi bi-clock-history"></i></button>
                        ${(status !== 'ended' && acc) ? `<button class="btn btn-sm btn-outline-success" title="立即生成" onclick="manualGeneratePlanned(${plan.id})"><i class="bi bi-play-fill"></i></button>` : ''}
                        <button class="btn btn-sm btn-outline-primary" onclick="openEditPlanned(${plan.id})"><i class="bi bi-pencil"></i></button>
                        <button class="btn btn-sm btn-outline-danger" onclick="deletePlanned(${plan.id})"><i class="bi bi-trash"></i></button>
                    </div>
                </div>
            </div>`;
        container.appendChild(card);
    });
}

// 历史记录弹窗：列出该计划已生成的交易；点一笔会关掉弹窗并打开那笔交易
function openPlannedHistory(id) {
    const plan = plannedTransactions.find(p => p.id === id);
    if (!plan) return;
    const acc = accounts.find(a => a.id == plan.accountId);
    const cur = acc ? acc.currency : 'RMB';
    const sym = CURRENCY_SYMBOLS[cur] || '';
    const hist = getPlannedGeneratedTransactions(plan);
    $('plannedHistoryTitle').textContent = `「${plan.name}」的生成记录`;
    const next = getNextGenerationDate(plan);
    const sum = hist.reduce((n, t) => n + Math.abs(t.amount || 0), 0);
    $('plannedHistorySummary').innerHTML = `共 ${hist.length} 笔 · 合计 ${sym}${formatAmount(sum, cur)}${next ? ` · 下次 ${_escHtml(next)}` : ''}`;
    const list = $('plannedHistoryList');
    if (!hist.length) {
        list.innerHTML = '<div class="text-muted small text-center py-4">还没有按这个计划生成过交易</div>';
    } else {
        list.innerHTML = hist.map(t => {
            const a = accounts.find(x => x.id == t.accountId);
            const c = a ? a.currency : cur;
            return `<div class="d-flex justify-content-between align-items-center py-2 border-bottom" style="cursor:pointer;" onclick="openPlannedHistoryTx(${_escHtml(JSON.stringify(t.id))})">
                <div style="min-width:0;"><div class="fw-bold small">${_escHtml(t.date)}</div>
                    <div class="text-muted" style="font-size:0.75rem;">${a ? _escHtml(a.name) : '账户已删除'} · ${_escHtml(t.category || '')}</div></div>
                <div class="fw-bold ${t.type === 'expense' ? 'text-danger' : 'text-success'}">${CURRENCY_SYMBOLS[c] || ''}${formatAmount(Math.abs(t.amount), c)}</div>
            </div>`;
        }).join('');
    }
    bootstrap.Modal.getOrCreateInstance($('plannedHistoryModal')).show();
}

function openPlannedHistoryTx(txId) {
    const modalEl = $('plannedHistoryModal');
    modalEl.addEventListener('hidden.bs.modal', () => { openEditTransaction(txId); }, { once: true });
    bootstrap.Modal.getOrCreateInstance(modalEl).hide();
}

function updatePlannedCategories() {
    const type = $('planned-type').value;
    const select = $('planned-category');
    if (!select) return;
    select.innerHTML = '';
    (type === 'expense' ? categories.expense : categories.income).forEach(c => select.add(new Option(c, c)));
}


function openNewPlanned() {
    $('planned-id').value = '';
    $('planned-mode').value = 'add';
    $('plannedModalTitle').textContent = '新增计划交易';
    $('planned-submit-btn').textContent = '保存计划';
    $('planned-name').value = '';
    $('planned-type').value = 'expense';
    updatePlannedCategories();
    $('planned-amount').value = '';
    $('planned-recurrence').value = 'monthly';
    $('planned-day-of-month').value = '1';
    $('planned-start-date').value = formatLocal(new Date());
    $('planned-end-date').value = '';
    $('planned-desc').value = '';
    $('planned-tags').value = '';
    new bootstrap.Modal($('plannedModal')).show();
}

function openEditPlanned(id) {
    const plan = plannedTransactions.find(p => p.id === id);
    if (!plan || plan.ownerName !== currentUserName) return;
    $('planned-id').value = plan.id;
    $('planned-mode').value = 'edit';
    $('plannedModalTitle').textContent = '编辑计划交易';
    $('planned-submit-btn').textContent = '保存修改';
    $('planned-name').value = plan.name;
    $('planned-type').value = plan.type;
    updatePlannedCategories();
    $('planned-account').value = plan.accountId;
    $('planned-category').value = plan.category;
    $('planned-amount').value = plan.amount;
    $('planned-recurrence').value = plan.recurrence;
    $('planned-start-date').value = plan.startDate;
    $('planned-end-date').value = plan.endDate || '';
    $('planned-desc').value = plan.desc || '';
    $('planned-tags').value = plan.tags || '';
    $('planned-day-of-month').value = plan.dayOfMonth;
    new bootstrap.Modal($('plannedModal')).show();
}

$('planned-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const mode = $('planned-mode').value;

    if (mode === 'add') {
        const plan = {
            id: Date.now(),
            name: $('planned-name').value,
            type: $('planned-type').value,
            accountId: $('planned-account').value,
            category: $('planned-category').value,
            amount: parseFloat($('planned-amount').value),
            recurrence: $('planned-recurrence').value,
            startDate: $('planned-start-date').value,
            endDate: $('planned-end-date').value || null,
            dayOfMonth: parseInt($('planned-day-of-month').value),
            lastGenerated: null, ownerName: currentUserName,
            desc: $('planned-desc').value,
            tags: $('planned-tags').value,
            updatedAt: Date.now()
        };
        plannedTransactions.push(plan);
        saveUserData(); triggerAutoSave(); loadAllData(); filterUserData(); renderPlannedTransactions();
        bootstrap.Modal.getInstance($('plannedModal')).hide();
        e.target.reset();
        if (verboseToast) showToast('计划已创建', 'success');
    } else {
        const id = parseInt($('planned-id').value);
        const plan = plannedTransactions.find(p => p.id === id);
        if (plan) {
            plan.name = $('planned-name').value;
            plan.type = $('planned-type').value;
            plan.accountId = $('planned-account').value;
            plan.category = $('planned-category').value;
            plan.amount = parseFloat($('planned-amount').value);
            plan.recurrence = $('planned-recurrence').value;
            plan.startDate = $('planned-start-date').value;
            plan.endDate = $('planned-end-date').value || null;
            plan.dayOfMonth = parseInt($('planned-day-of-month').value);
            plan.desc = $('planned-desc').value;
            plan.tags = $('planned-tags').value;
            plan.updatedAt = Date.now();
            saveUserData(); triggerAutoSave(); loadAllData(); filterUserData(); renderPlannedTransactions();
            bootstrap.Modal.getInstance($('plannedModal')).hide();
            if (verboseToast) showToast('计划已更新', 'success');
        }
    }
});

function deletePlanned(id) {
    const index = plannedTransactions.findIndex(p => p.id === id);
    if (index < 0 || plannedTransactions[index].ownerName !== currentUserName) return;
    const removed = plannedTransactions.splice(index, 1)[0];
    saveUserData(); triggerAutoSave(); loadAllData(); filterUserData(); renderPlannedTransactions();
    showToast('计划交易已删除', 'success', 2000);
    showUndo(`已删除计划「${removed.name}」`, () => {
        plannedTransactions.push(removed);
        saveUserData(); triggerAutoSave(); loadAllData(); filterUserData(); renderPlannedTransactions();
        showToast('已撤销，计划已恢复', 'info', 2000);
    });
}

async function manualGeneratePlanned(id) {
    const plan = plannedTransactions.find(p => p.id === id);
    if (!plan) return;
    const today = formatLocal(new Date());
    const nextDate = getNextGenerationDate(plan);
    let msg = `立即生成交易「${plan.name}」\n\n`;
    if (nextDate) msg += `计划下次生成日期：${nextDate}\n`;
    msg += `今天：${today}`;
    if (plan.lastGenerated) msg += `\n上次生成：${plan.lastGenerated}`;

    // 用多字段表单：日期 + 金额。默认输入法聚焦在日期框（focusKey='date'），
    // 金额预填计划金额，用户可改。
    const vals = await uiForm(msg, [
        { key: 'date',   label: '交易日期（YYYY-MM-DD）', value: today, placeholder: 'YYYY-MM-DD', type: 'text', inputmode: 'numeric' },
        { key: 'amount', label: '金额（可修改）', value: String(Math.abs(plan.amount)), placeholder: '金额', type: 'number', inputmode: 'decimal' }
    ], { title: '按计划生成交易', okText: '生成', focusKey: 'date' });
    if (!vals) return;
    const targetDate = (vals.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) { uiAlert('日期格式不对，请用 YYYY-MM-DD'); return; }
    const amtRaw = parseFloat(vals.amount);
    if (!isFinite(amtRaw) || amtRaw <= 0) { uiAlert('金额必须大于 0'); return; }
    generateTransactionFromPlan(plan, targetDate, amtRaw);
}

async function generateTransactionFromPlan(plan, targetDate, amountOverride) {
    const acc = accounts.find(a => a.id == plan.accountId);
    if (!acc) return;
    if (plan.lastGenerated === targetDate) { uiAlert(`计划「${plan.name}」在 ${targetDate} 已生成过交易`); return; }
    const existingTransaction = transactions.find(t => t.fromPlannedId === plan.id && t.date === targetDate);
    if (existingTransaction) {
        const ok = await uiConfirm(`${targetDate} 已有此计划生成的交易，仍要再生成一笔吗？`, { okText: '仍然生成', cancelText: '取消' });
        if (!ok) return;
    }
    // 优先用调用方传入的金额（来自表单），否则回退到计划金额
    const baseAmt = (amountOverride !== undefined && isFinite(amountOverride) && amountOverride > 0)
        ? Math.abs(amountOverride)
        : Math.abs(plan.amount);
    const amount = plan.type === 'expense' ? -baseAmt : baseAmt;
    transactions.unshift({
        id: Date.now() + Math.random(), date: targetDate, type: plan.type,
        accountId: plan.accountId, amount, category: plan.category,
        desc: `[计划] ${plan.name}${plan.desc ? ': ' + plan.desc : ''}`,
        ownerName: plan.ownerName, tags: plan.tags || '', isTransfer: false,
        fromPlannedId: plan.id, updatedAt: Date.now()
    });
    plan.lastGenerated = targetDate;
    plan.updatedAt = Date.now();
    saveUserData(); triggerAutoSave(); loadAllData(); filterUserData();
    displayedTransactionCount = 100; renderAllTransactions(); renderAccounts(); renderPlannedTransactions();
    showToast(`已按计划「${plan.name}」生成 ${targetDate} 的交易`, 'success', 2600);
}
