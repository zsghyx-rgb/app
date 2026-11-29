// @file js/78-backup-restore.js
// 云端备份列表、备份与当前数据对比、从备份恢复、恢复前的本机快照（可撤销）。

// ── 恢复前的本机快照 ──────────────────────────────────────────
// 为什么需要：恢复会用备份“完全覆盖”本机和云端。云端 restoreAll 虽然会留一份 records_before_restore_* 的表格副本，
// 但那份不在备份列表里（listBackups 只列 daily / weekly），App 里找不到；而且本机还没同步到云端的修改根本不在任何云端副本里。
// 做法：恢复前把当前内存数据（含未同步修改）用数据密码加密存一份到 localStorage，只保留最近一份；
//      在“云端备份”里可以对比、撤销（撤销 = 再做一次恢复，所以撤销前也会再留一份快照，可以来回切换）。
const RESTORE_SNAPSHOT_KEY = 'APP_pre_restore_snapshot';
const RESTORE_SNAPSHOT_FILE = '__snapshot__';   // restoreFromBackup 的 fileName 取这个值 = 从本机快照恢复

function getRestoreSnapshotMeta() {
    try {
        const r = JSON.parse(localStorage.getItem(RESTORE_SNAPSHOT_KEY) || 'null');
        return (r && r.enc) ? { at: r.at, reason: r.reason, txCount: r.txCount, accCount: r.accCount } : null;
    } catch (_) { return null; }
}
function clearRestoreSnapshot() { try { localStorage.removeItem(RESTORE_SNAPSHOT_KEY); } catch (_) {} }

/** 把当前内存数据加密存成快照。返回 true = 已保存（或没有数据可存）；false = 保存失败（多半是浏览器存储空间不足）。 */
function saveRestoreSnapshot(reason) {
    if (!inMemoryLoadedData) return true;
    let str;
    try {
        const sum = summarizeData(inMemoryLoadedData);
        str = JSON.stringify({ v: 1, at: Date.now(), reason: reason || 'restore', txCount: sum.txCount, accCount: sum.accCount, enc: incEnc(inMemoryLoadedData) });
    } catch (e) { console.warn('[snapshot] 生成失败', e); return false; }
    let old = null;
    try { old = localStorage.getItem(RESTORE_SNAPSHOT_KEY); } catch (_) {}
    try { localStorage.setItem(RESTORE_SNAPSHOT_KEY, str); return true; } catch (_) {}
    // 空间不够：先扔掉旧快照腾地方再试；还不行就把旧快照放回去（它原来放得下），保证“要么新的、要么旧的”
    try { localStorage.removeItem(RESTORE_SNAPSHOT_KEY); localStorage.setItem(RESTORE_SNAPSHOT_KEY, str); return true; }
    catch (e) {
        console.warn('[snapshot] 保存失败', e);
        try { if (old) localStorage.setItem(RESTORE_SNAPSHOT_KEY, old); } catch (_) {}
        return false;
    }
}

/** 读出快照：没有 → null；解不开（改过数据密码等）→ { meta, error }；正常 → { meta, data } */
function readRestoreSnapshot(pw) {
    let rec = null;
    try { rec = JSON.parse(localStorage.getItem(RESTORE_SNAPSHOT_KEY) || 'null'); } catch (_) {}
    if (!rec || !rec.enc) return null;
    const meta = { at: rec.at, reason: rec.reason, txCount: rec.txCount, accCount: rec.accCount };
    try { return { meta, data: incDec(rec.enc, pw) }; } catch (e) { return { meta, error: e }; }
}

/** 改数据密码后，把快照也换成新密码（换不了就丢弃，避免留下一份永远打不开的快照） */
function migrateRestoreSnapshotPassword(oldPwd, newPwd) {
    const snap = readRestoreSnapshot(oldPwd);
    if (!snap) return;
    if (snap.error) { clearRestoreSnapshot(); renderRestoreSnapshotRow(); return; }
    try {
        const rec = JSON.parse(localStorage.getItem(RESTORE_SNAPSHOT_KEY));
        rec.enc = incEnc(snap.data, newPwd);
        localStorage.setItem(RESTORE_SNAPSHOT_KEY, JSON.stringify(rec));
    } catch (e) { clearRestoreSnapshot(); }
    renderRestoreSnapshotRow();
}

function _fmtSnapDate(ts) {
    const d = new Date(ts), p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** “云端备份”卡片里显示快照（有才显示）；对比 / 丢弃 */
function renderRestoreSnapshotRow() {
    const box = (typeof $ === 'function') ? $('restore-snapshot-box') : null;
    if (!box) return;
    const m = getRestoreSnapshotMeta();
    if (!m) { box.innerHTML = ''; return; }
    const label = m.reason === 'undo' ? '撤销恢复前' : '从备份恢复前';
    box.innerHTML = `
        <div class="border rounded p-2 mb-2 d-flex align-items-center gap-2" style="background:var(--bs-warning-bg-subtle);">
            <div class="flex-grow-1">
                <div style="font-size:0.82rem;font-weight:500;"><i class="bi bi-clock-history"></i> ${label}的本机快照</div>
                <div class="text-muted" style="font-size:0.75rem;">${_fmtSnapDate(m.at)} · ${m.txCount} 笔交易 · ${m.accCount} 个账户</div>
            </div>
            <button class="btn btn-sm btn-outline-primary py-0 px-2" onclick="openSnapshotCompare()"><i class="bi bi-eye"></i> 对比</button>
            <button class="btn btn-sm btn-outline-danger py-0 px-2" onclick="discardRestoreSnapshot()" title="丢弃快照"><i class="bi bi-trash"></i></button>
        </div>`;
}

async function discardRestoreSnapshot() {
    if (!(await uiConfirm('丢弃恢复前的本机快照？丢弃后就不能再撤销那次恢复了。', { title: '丢弃快照', okText: '丢弃', danger: true }))) return;
    clearRestoreSnapshot();
    renderRestoreSnapshotRow();
}

// ── 云端备份浏览 ──────────────────────────────────────────────
async function loadBackupList() {
    renderRestoreSnapshotRow();
    const container = $('backup-list-container');
    if (!cloudConfigured()) {
        container.innerHTML = '<span class="text-danger small">未配置云端连接，无法读取备份。</span>';
        return;
    }
    container.innerHTML = '<span class="text-muted small"><i class="bi bi-hourglass-split"></i> 读取中…</span>';
    try {
        const backups = await incListBackups();
        if (!backups.length) {
            container.innerHTML = '<span class="text-muted small">暂无备份。云端每日/每周会自动生成表格副本。</span>';
            return;
        }
        container.innerHTML = '';
        backups.forEach(b => {
            const date = new Date(b.createdAt);
            const dateStr = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')} ${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`;
            const sizeKB = (b.size / 1024).toFixed(1);
            const sizeLabel = b.size > 0 ? `${sizeKB} KB` : 'Google 表格副本';
            const kindLabel = b.kind === 'weekly' ? '每周' : '每日';
            const row = document.createElement('div');
            row.className = 'd-flex align-items-center gap-2 py-1 border-bottom';
            row.innerHTML = `
                <div class="flex-grow-1">
                    <div style="font-size:0.82rem;font-weight:500;">${dateStr} <span class="badge bg-secondary" style="font-size:0.62rem;">${kindLabel}</span></div>
                    <div class="text-muted" style="font-size:0.75rem;">${sizeLabel}</div>
                </div>
                <button class="btn btn-sm btn-outline-primary py-0 px-2" onclick="openBackupCompare('${b.name}','${dateStr}')">
                    <i class="bi bi-eye"></i> 对比
                </button>`;
            container.appendChild(row);
        });
    } catch(e) {
        container.innerHTML = `<span class="text-danger small">读取失败：${e.message}</span>`;
    }
}

/** 打开底部抽屉并显示“加载中”（备份对比和快照对比共用） */
function _openBackupDrawerLoading(title, loadingText) {
    $('backup-drawer-title').textContent = title;
    $('backup-drawer-body').innerHTML = `<div class="text-center text-muted py-4"><i class="bi bi-hourglass-split"></i> ${loadingText || '加载备份中…'}</div>`;
    const backdrop = $('backup-drawer-backdrop'), drawer = $('backup-drawer');
    backdrop.style.opacity = '1'; backdrop.style.pointerEvents = 'auto';
    drawer.style.transform = 'translateY(0)';
    document.body.style.overflow = 'hidden';
}

async function openBackupCompare(fileName, dateStr) {
    _openBackupDrawerLoading(`备份对比 · ${dateStr}`);
    try {
        const backupRows = await incReadBackupRows(fileName);
        const backupData = incAssemble(backupRows, userPassword).data;
        _renderBackupCompare(backupData, dateStr, { fileName, rows: backupRows });
    } catch(e) {
        $('backup-drawer-body').innerHTML = `<div class="alert alert-danger">${e.message}</div>`;
    }
}

/** 对比“恢复前的本机快照”和当前数据，并可撤销恢复 */
function openSnapshotCompare() {
    const snap = readRestoreSnapshot();
    if (!snap) { renderRestoreSnapshotRow(); return; }
    const dateStr = _fmtSnapDate(snap.meta.at);
    _openBackupDrawerLoading(`快照对比 · ${dateStr}`, '读取快照中…');
    if (snap.error) {
        $('backup-drawer-body').innerHTML = '<div class="alert alert-danger">快照无法解密（可能改过数据密码），已丢弃。</div>';
        clearRestoreSnapshot(); renderRestoreSnapshotRow();
        return;
    }
    _renderBackupCompare(snap.data, dateStr, { snapshot: true });
}

/** 渲染“备份 / 快照 与 当前数据”的对比，并准备好恢复按钮。opt = { fileName, rows }（云端备份）或 { snapshot: true }（本机快照） */
function _renderBackupCompare(backupData, dateStr, opt) {
    const body = $('backup-drawer-body');
    const isSnap = !!opt.snapshot;
    const bk = isSnap ? '快照' : '备份';
    const backupRows = opt.rows || [];
    try {
        // 备份表格的原始行数：用于解释“文件很大，但有效交易很少”
        const rawStat = { total: backupRows.length, deleted: 0, meta: 0, unknown: 0, live: 0 };
        backupRows.forEach(r => {
            if (r.deleted) rawStat.deleted++;
            else if (r.kind === 'config' || r.kind === 'order') rawStat.meta++;
            else if (r.kind === 'acc' || r.kind === 'txn' || r.kind === 'plan') rawStat.live++;
            else rawStat.unknown++;
        });

        // 统计当前数据
        const cur = summarizeData(inMemoryLoadedData);
        // 统计备份数据
        const bak = summarizeData(backupData);

        // 找差异
        const diffTx   = cur.txCount - bak.txCount;
        const diffAcc  = cur.accCount - bak.accCount;

        // 按用户对比交易数
        const allUsers = new Set([...Object.keys(cur.byUser), ...Object.keys(bak.byUser)]);
        let userRowsHtml = '';
        allUsers.forEach(u => {
            const c = cur.byUser[u] || 0;
            const b = bak.byUser[u] || 0;
            const diff = c - b;
            const badge = diff > 0 ? `<span class="badge bg-success">+${diff}</span>`
                        : diff < 0 ? `<span class="badge bg-danger">${diff}</span>`
                        : `<span class="badge bg-secondary">相同</span>`;
            userRowsHtml += `<tr><td>${u}</td><td class="text-center">${b}</td><td class="text-center">${c}</td><td class="text-center">${badge}</td></tr>`;
        });

        // 计算详细差异
        const diff = diffBackupVsCurrent(backupData, inMemoryLoadedData);

        // 辅助：通过 accountId 找账户名
        const allAccounts = [];
        Object.values(inMemoryLoadedData.allUserData || {}).forEach(ud => allAccounts.push(...(ud.accounts || [])));
        Object.values(backupData.allUserData || {}).forEach(ud => allAccounts.push(...(ud.accounts || [])));
        const accNameById = id => {
            const a = allAccounts.find(a => String(a.id) === String(id));
            return a ? a.name : `账户#${id}`;
        };

        // 渲染账户差异
        let accDiffHtml = '';
        if (diff.accountDiffs.length) {
            accDiffHtml = diff.accountDiffs.map(d => `
                <div class="border rounded p-2 mb-1 small">
                    <div class="fw-bold mb-1"><i class="bi bi-bank"></i> ${d.accName} <span class="text-muted">(${d.user})</span></div>
                    ${d.diffs.map(f => `
                        <div class="d-flex gap-2 align-items-center">
                            <span class="text-muted" style="width:52px;">${f.field}</span>
                            <span class="badge bg-secondary text-wrap">${f.backup}</span>
                            <i class="bi bi-arrow-right text-muted"></i>
                            <span class="badge bg-primary text-wrap">${f.current}</span>
                        </div>`).join('')}
                </div>`).join('');
        } else {
            accDiffHtml = '<div class="text-muted small">账户信息无差异</div>';
        }

        // 辅助：渲染单笔交易摘要行（表格行，固定列宽不换行）
        const txRow = (t, badge) => {
            const sym = t.amount < 0 ? '-' : '+';
            const cat = t.category || (t.isTransfer ? '转账' : '');
            const accName = accNameById(t.accountId);
            return `<tr style="white-space:nowrap;">
                <td style="width:46px;padding:5px 6px;">${badge}</td>
                <td style="width:88px;padding:5px 6px;color:var(--bs-secondary);">${t.date}</td>
                <td style="width:72px;padding:5px 6px;max-width:72px;overflow:hidden;text-overflow:ellipsis;" title="${cat}">${cat}</td>
                <td style="width:88px;padding:5px 6px;max-width:88px;overflow:hidden;text-overflow:ellipsis;font-weight:bold;" class="${t.amount < 0 ? 'text-danger' : 'text-success'}" title="${sym}${Math.abs(t.amount)}">${sym}${Math.abs(t.amount)}</td>
                <td style="width:100px;padding:5px 6px;max-width:100px;overflow:hidden;text-overflow:ellipsis;color:var(--bs-secondary);" title="${t.desc || ''}">${t.desc || ''}</td>
                <td style="width:80px;padding:5px 6px;max-width:80px;overflow:hidden;text-overflow:ellipsis;" title="${t.tags || ''}">${t.tags ? `<span class="badge bg-body-tertiary text-body border">${t.tags}</span>` : '<span class="text-muted">—</span>'}</td>
                <td style="width:90px;padding:5px 6px;max-width:90px;overflow:hidden;text-overflow:ellipsis;color:var(--bs-secondary);" title="${accName}">${accName}</td>
                <td style="width:70px;padding:5px 6px;max-width:70px;overflow:hidden;text-overflow:ellipsis;color:var(--bs-secondary);" title="${t._user}">${t._user}</td>
            </tr>`;
        };

        // 辅助：包裹交易列表为可横向滚动的表格
        const txTable = (rows) => `
            <div style="overflow-x:auto;-webkit-overflow-scrolling:touch;">
                <table style="border-collapse:collapse;min-width:640px;width:100%;font-size:0.82rem;table-layout:fixed;">
                    <thead><tr style="background:var(--bs-tertiary-bg);white-space:nowrap;">
                        <th style="width:46px;padding:4px 6px;border-bottom:2px solid var(--bs-border-color);"></th>
                        <th style="width:88px;padding:4px 6px;border-bottom:2px solid var(--bs-border-color);">日期</th>
                        <th style="width:72px;padding:4px 6px;border-bottom:2px solid var(--bs-border-color);">分类</th>
                        <th style="width:88px;padding:4px 6px;border-bottom:2px solid var(--bs-border-color);">金额</th>
                        <th style="width:100px;padding:4px 6px;border-bottom:2px solid var(--bs-border-color);">备注</th>
                        <th style="width:80px;padding:4px 6px;border-bottom:2px solid var(--bs-border-color);">标签</th>
                        <th style="width:90px;padding:4px 6px;border-bottom:2px solid var(--bs-border-color);">账户</th>
                        <th style="width:70px;padding:4px 6px;border-bottom:2px solid var(--bs-border-color);">用户</th>
                    </tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>`;

        // 渲染变更交易
        let txChangedHtml = '';
        if (diff.txChanged.length) {
            txChangedHtml = diff.txChanged.map(({ tx, _user, diffs }) => `
                <div class="border rounded p-2 mb-1 small">
                    <div class="fw-bold mb-1">${tx.date} · ${tx.category || (tx.isTransfer?'转账':'')} · ${tx.amount} <span class="text-muted">(${_user})</span></div>
                    ${diffs.map(f => `
                        <div class="d-flex gap-2 align-items-center flex-wrap mb-1">
                            <span class="text-muted" style="width:40px;">${f.field}</span>
                            <span class="badge bg-secondary text-wrap">${f.field==='账户'?accNameById(f.backup):f.backup}</span>
                            <i class="bi bi-arrow-right text-muted"></i>
                            <span class="badge bg-primary text-wrap">${f.field==='账户'?accNameById(f.current):f.current}</span>
                        </div>`).join('')}
                </div>`).join('');
        } else {
            txChangedHtml = '<div class="text-muted small">无字段变更</div>';
        }

        body.innerHTML = `
        <div class="row g-3 mb-3">
            <div class="col-6">
                <div class="card border-secondary h-100">
                    <div class="card-header py-1 text-center small fw-bold" style="background:var(--app-surface-2);color:var(--app-text);">${bk}（${dateStr}）</div>
                    <div class="card-body py-2 text-center">
                        <div class="fs-4 fw-bold">${bak.txCount}</div>
                        <div class="text-muted small">笔交易</div>
                        <div class="mt-1 text-muted small">${bak.accCount} 个账户</div>
                    </div>
                </div>
            </div>
            <div class="col-6">
                <div class="card border-primary h-100">
                    <div class="card-header py-1 text-center small fw-bold" style="background:var(--app-primary);color:var(--app-on-primary);">当前数据</div>
                    <div class="card-body py-2 text-center">
                        <div class="fs-4 fw-bold">${cur.txCount}</div>
                        <div class="text-muted small">笔交易</div>
                        <div class="mt-1 text-muted small">${cur.accCount} 个账户</div>
                    </div>
                </div>
            </div>
        </div>

        ${opt.rows ? `<div class="alert alert-secondary py-1 px-2 small mb-3">
            <i class="bi bi-table"></i> 备份表格共 <strong>${rawStat.total}</strong> 行：
            账目记录（账户/交易/计划）<strong>${rawStat.live}</strong> 条、
            已删除标记 ${rawStat.deleted} 条、配置与排序 ${rawStat.meta} 行${rawStat.unknown ? `、无法识别 ${rawStat.unknown} 行` : ''}。
            <div class="text-muted mt-1">上面的“笔交易”只统计未删除、且能识别的记录；文件大小主要来自加密密文和删除墓碑，两者不是一回事。</div>
        </div>` : ''}

        <div class="mb-3">
            <div class="fw-bold small mb-1">按用户对比</div>
            <table class="table table-sm table-bordered" style="font-size:0.82rem;">
                <thead><tr><th>用户</th><th class="text-center">${bk}</th><th class="text-center">当前</th><th class="text-center">差异</th></tr></thead>
                <tbody>${userRowsHtml}</tbody>
            </table>
        </div>

        <div class="mb-3">
            <div class="fw-bold small mb-2"><i class="bi bi-bank text-warning"></i> 账户差异（${diff.accountDiffs.length} 处）</div>
            ${accDiffHtml}
        </div>

        <div class="mb-3">
            <div class="fw-bold small mb-2"><i class="bi bi-plus-circle text-success"></i> 当前新增交易（${bk}中没有）— ${diff.txOnlyInCurrent.length} 笔</div>
            ${diff.txOnlyInCurrent.length
                ? txTable(diff.txOnlyInCurrent.map(t => txRow(t, '<span class="badge bg-success">新增</span>')).join(''))
                : '<div class="text-muted small">无</div>'}
        </div>

        <div class="mb-3">
            <div class="fw-bold small mb-2"><i class="bi bi-dash-circle text-danger"></i> ${bk}独有交易（当前已删除）— ${diff.txOnlyInBackup.length} 笔</div>
            ${diff.txOnlyInBackup.length
                ? txTable(diff.txOnlyInBackup.map(t => txRow(t, '<span class="badge bg-danger">已删</span>')).join(''))
                : '<div class="text-muted small">无</div>'}
        </div>

        <div class="mb-3">
            <div class="fw-bold small mb-2"><i class="bi bi-pencil text-warning"></i> 字段变更交易 — ${diff.txChanged.length} 笔</div>
            ${txChangedHtml}
        </div>

        ${isSnap ? `
        <div class="alert alert-warning py-2 px-3 small mb-2">
            <i class="bi bi-exclamation-triangle-fill"></i> 撤销恢复将用此快照<strong>完全覆盖</strong>本机和云端的当前数据。覆盖前会再留一份当前数据的快照，之后还能切回来。
        </div>
        <button class="btn btn-warning w-100" onclick="restoreFromBackup('${RESTORE_SNAPSHOT_FILE}','${dateStr}')">
            <i class="bi bi-arrow-counterclockwise"></i> 撤销恢复，回到此快照
        </button>` : `
        <div class="alert alert-danger py-2 px-3 small mb-2">
            <i class="bi bi-exclamation-triangle-fill"></i> 恢复将用此备份<strong>完全覆盖</strong>当前本机数据。恢复前会先在本机留一份当前数据的快照，恢复错了可以在“云端备份”里撤销。建议先确认云端当前数据已同步。
        </div>
        <button class="btn btn-danger w-100" onclick="restoreFromBackup('${opt.fileName}','${dateStr}')">
            <i class="bi bi-arrow-counterclockwise"></i> 从此备份恢复
        </button>`}`;

        // 存备份数据供恢复用
        window._pendingRestoreData = backupData;

    } catch(e) {
        body.innerHTML = `<div class="alert alert-danger">${e.message}</div>`;
    }
}

function summarizeData(data) {
    let txCount = 0, accCount = 0;
    const byUser = {};
    if (!data || !data.allUserData) return { txCount, accCount, byUser };
    Object.entries(data.allUserData).forEach(([u, ud]) => {
        const txs  = (ud.transactions || []).filter(t => !t._isBaseline);
        const accs = ud.accounts || [];
        txCount  += txs.length;
        accCount += accs.length;
        byUser[u] = txs.length;
    });
    return { txCount, accCount, byUser };
}

function diffBackupVsCurrent(backupData, currentData) {
    const result = {
        accountDiffs: [],   // 账户初始余额/名称/货币不同
        txOnlyInCurrent: [], // 当前有，备份没有
        txOnlyInBackup:  [], // 备份有，当前没有
        txChanged: [],       // 同id但字段不同
    };
    if (!backupData?.allUserData || !currentData?.allUserData) return result;

    const allUsers = new Set([
        ...Object.keys(backupData.allUserData),
        ...Object.keys(currentData.allUserData)
    ]);

    allUsers.forEach(u => {
        const bakUD = backupData.allUserData[u]  || { accounts: [], transactions: [] };
        const curUD = currentData.allUserData[u] || { accounts: [], transactions: [] };

        // ── 账户对比 ──
        const bakAccMap = new Map((bakUD.accounts || []).map(a => [String(a.id), a]));
        const curAccMap = new Map((curUD.accounts || []).map(a => [String(a.id), a]));
        curAccMap.forEach((curAcc, id) => {
            const bakAcc = bakAccMap.get(id);
            if (!bakAcc) return; // 新增账户不在这里报（在交易层体现）
            const diffs = [];
            if (parseFloat(curAcc.initialBalance) !== parseFloat(bakAcc.initialBalance))
                diffs.push({ field: '初始余额', backup: bakAcc.initialBalance, current: curAcc.initialBalance });
            if (curAcc.name !== bakAcc.name)
                diffs.push({ field: '账户名', backup: bakAcc.name, current: curAcc.name });
            if (curAcc.currency !== bakAcc.currency)
                diffs.push({ field: '货币', backup: bakAcc.currency, current: curAcc.currency });
            if (diffs.length) result.accountDiffs.push({ user: u, accName: curAcc.name, id, diffs });
        });

        // ── 交易对比 ──
        const bakTxs = (bakUD.transactions || []).filter(t => !t._isBaseline);
        const curTxs = (curUD.transactions || []).filter(t => !t._isBaseline);
        const bakTxMap = new Map(bakTxs.map(t => [String(t.id), t]));
        const curTxMap = new Map(curTxs.map(t => [String(t.id), t]));

        // 当前有，备份没有
        curTxMap.forEach((t, id) => {
            if (!bakTxMap.has(id)) result.txOnlyInCurrent.push({ ...t, _user: u });
        });
        // 备份有，当前没有
        bakTxMap.forEach((t, id) => {
            if (!curTxMap.has(id)) result.txOnlyInBackup.push({ ...t, _user: u });
        });
        // 同id，字段不同
        curTxMap.forEach((cur, id) => {
            const bak = bakTxMap.get(id);
            if (!bak) return;
            const diffs = [];
            const fields = [
                { key: 'amount',    label: '金额' },
                { key: 'date',      label: '日期' },
                { key: 'category',  label: '类别' },
                { key: 'desc',      label: '备注' },
                { key: 'tags',      label: '标签' },
                { key: 'accountId', label: '账户' },
            ];
            fields.forEach(({ key, label }) => {
                const cv = String(cur[key] ?? ''), bv = String(bak[key] ?? '');
                if (cv !== bv) diffs.push({ field: label, backup: bv, current: cv });
            });
            if (diffs.length) result.txChanged.push({ tx: cur, _user: u, diffs });
        });
    });
    return result;
}

/** 把备份装进内存，并让界面数组和配置全局按备份重建。
 *  顺序不能错：先把备份当作内存真数据，再让全局数组按它重建，中间不能经过 saveUserData()——
 *  它会用当前界面数组和当前的分类/汇率/预算等全局把刚装入的备份覆盖掉（见 docs/architecture/state.md「内存 ↔ 界面数组对账与删除登记」）。 */
function applyBackupLocally(backup) {
    // 统一把时间戳提到现在：让恢复的内容在各设备上都算“最新”，覆盖旧版本
    const now = Date.now();
    Object.values(backup.allUserData || {}).forEach(ud => {
        ['accounts', 'transactions', 'plannedTransactions'].forEach(k => {
            (ud[k] || []).forEach(r => { if (r) r.updatedAt = now; });
        });
    });
    backup.configUpdatedAt = now;

    const idsBefore = _memRecordIds();   // 恢复前本机有、备份里没有的记录 = 用户主动用备份覆盖掉的，登记为显式删除
    inMemoryLoadedData = backup;         // （写回云端失败时，下一次普通同步才会把它们的墓碑补上；成功则登记会被清空）
    // 备份里带 PIN 就用备份的；旧备份没有该字段时保留当前 PIN，避免恢复后变成无 PIN
    inMemoryLoadedData.userPins = (backup.userPins && Object.keys(backup.userPins).length) ? backup.userPins : (userPins || {});
    memTouched();
    incReloadGlobals();                  // 配置全局（分类/汇率/预算/PIN/用户/configUpdatedAt）+ 界面数组 一起按备份重建
    _registerDeletions(idsBefore, _memRecordIds());
    return now;
}

async function restoreFromBackup(fileName, dateStr) {
    if (!window._pendingRestoreData) return;
    const isSnap = fileName === RESTORE_SNAPSHOT_FILE;
    const msg = isSnap
        ? `确认撤销恢复，回到「${dateStr}」恢复前的本机快照？\n\n这会用快照完全覆盖本机和云端的当前数据。\n（覆盖前会再留一份当前数据的快照，之后还能切回来）`
        : `确认从备份「${dateStr}」恢复？\n\n恢复会用该备份完全覆盖本机和云端的当前数据。\n（本机会先留一份当前数据的快照，可以撤销；云端也会自动留一份安全副本）`;
    if (!(await uiConfirm(msg, { title: isSnap ? '撤销恢复' : '从备份恢复', okText: isSnap ? '确认撤销' : '确认恢复', danger: true }))) return;

    const backup = window._pendingRestoreData;

    // 先留快照：当前内存数据（含还没同步到云端的修改）。存不下时让用户决定，不悄悄跳过。
    const snapSaved = saveRestoreSnapshot(isSnap ? 'undo' : 'restore');
    if (!snapSaved) {
        const goOn = await uiConfirm('本机快照保存失败（多半是浏览器存储空间不足）。\n\n没有快照时，恢复前还没同步到云端的修改将无法找回，也不能在 App 里撤销；云端仍会自动留一份安全副本。\n\n仍要继续恢复吗？', { title: '没能留下快照', okText: '仍然恢复', danger: true });
        if (!goOn) return;   // 抽屉和待恢复数据保持原样，用户可以重新选择
    }
    renderRestoreSnapshotRow();

    window._pendingRestoreData = null;
    closeBackupDrawer();

    applyBackupLocally(backup);
    renderAllTransactions();
    renderAccounts();
    showToast('正在把备份写回云端…', 'syncing', 0);

    try {
        // 1) 把备份中的全部记录（含配置）加密后一次性覆盖云端
        const rows = [];
        incCollectLocal(backup).forEach(item => {
            rows.push({
                id: item.id, kind: item.kind, owner: item.owner,
                enc: incEnc(item.payload), ts: incTsOf(item)
            });
        });
        const r = await sheetCall({}, { action: 'restoreAll', rows });
        if (!r || !r.ok) throw new Error((r && (r.error || r.tooLarge && '部分记录过大')) || '云端恢复失败');

        // 2) 以云端为准重建同步状态（其他设备下次同步也会收到这些变化）
        const state = { lastSeq: 0, synced: {} };
        const after = await incPullRows(0);
        incApplyRows(inMemoryLoadedData, incDecryptRows(after, userPassword), state);
        userPins = inMemoryLoadedData.userPins || userPins || {};
        pendingDeletesClear();   // 云端已按备份重写，旧的删除登记作废
        incPersistLocal(state, true);
        clearUnsavedFlag();
        loadAllData();
        filterUserData();
        renderAllTransactions();
        renderAccounts();
        incEnsureBackup();
        showToast(isSnap ? `已撤销恢复，回到快照 ${dateStr} 并写回云端` : `已从备份 ${dateStr} 恢复到本机并写回云端` + (snapSaved ? '；恢复前的本机快照已保留，可在“云端备份”里撤销' : ''), 'success', 6000);
    } catch (e) {
        hasUnsavedChanges = true;
        syncBarRender();
        showToast('恢复失败：' + e.message + '（本机数据已恢复，但尚未完整写回云端）' + (snapSaved ? '；恢复前的本机快照已保留，可在“云端备份”里撤销' : ''), 'error', 0);
    }
}

function closeBackupDrawer() {
    const backdrop = $('backup-drawer-backdrop');
    const drawer   = $('backup-drawer');
    if (backdrop) { backdrop.style.opacity = '0'; backdrop.style.pointerEvents = 'none'; }
    if (drawer)   { drawer.style.transform = 'translateY(100%)'; }
    document.body.style.overflow = '';
    window._pendingRestoreData = null;
}

renderRestoreSnapshotRow();   // 页面载入时就把已有快照显示出来（脚本在 body 末尾加载，元素已存在）
