// @file js/70-attachments-hints.js
// 备注相似度提示、历史分类匹配、附件(图片压缩/上传/缩略图)、分类历史校对（分组勾选 / 应用 / 撤销）、筛选面板开关。

/**
 * 计算两个字符串的相似度分（0~10）
 * 优先：完全一致 > 包含关系 > 字符重叠率
 */
function descSimilarityScore(a, b) {
    if (!a || !b) return 0;
    const al = a.toLowerCase(), bl = b.toLowerCase();
    if (al === bl) return 10;
    if (al.includes(bl) || bl.includes(al)) {
        const shorter = Math.min(al.length, bl.length);
        const longer  = Math.max(al.length, bl.length);
        return 5 * (shorter / longer);
    }
    const setA = new Set(al.split(''));
    const setB = new Set(bl.split(''));
    const inter = [...setA].filter(c => setB.has(c)).length;
    const union = new Set([...setA, ...setB]).size;
    const ratio = inter / union;
    return ratio >= 0.6 ? ratio * 3 : 0;
}

/**
 * 根据历史交易备注，推断最佳分类和账户
 * 返回 { category, accountId, count } 或 null
 */
function findBestCategoryFromHistory(desc, type) {
    // 比较前先去掉预设商家名（不分大小写）：只写了商家名 / 去掉后不足 2 个字，就不推荐
    const q = stripMerchants(desc || '').trim();
    if (q.length < 2) return null;
    const pool = transactions.filter(t =>
        !t.isTransfer && t.ownerName === currentUserName && t.desc && t.category
    );
    if (pool.length === 0) return null;

    const catScores = {};
    pool.forEach(t => {
        const score = descSimilarityScore(q, stripMerchants(t.desc));
        if (score === 0) return;
        if (type === 'expense' && !categories.expense.includes(t.category)) return;
        if (type === 'income'  && !categories.income.includes(t.category))  return;
        if (!catScores[t.category]) catScores[t.category] = { score: 0, accCounts: {} };
        catScores[t.category].score += score;
        catScores[t.category].accCounts[t.accountId] =
            (catScores[t.category].accCounts[t.accountId] || 0) + 1;
    });

    if (Object.keys(catScores).length === 0) return null;

    const [bestCat, bestData] = Object.entries(catScores)
        .sort((a, b) => b[1].score - a[1].score)[0];

    const bestAccId = Object.entries(bestData.accCounts)
        .sort((a, b) => b[1] - a[1])[0]?.[0];

    const count = Object.values(catScores[bestCat].accCounts)
        .reduce((s, n) => s + n, 0);

    return { category: bestCat, accountId: bestAccId ? Number(bestAccId) : null, count };
}

/**
 * 更新备注输入框下方的提示气泡
 */
function updateDescHint(descId, hintId, typeId, catId, accId) {
    const desc = $(descId)?.value || '';
    const type = $(typeId)?.value || 'expense';
    const hint = $(hintId);
    if (!hint) return;
    if (desc.trim().length < 2) { hint.style.display = 'none'; return; }
    // 多笔模式下不推荐分类（一备注对多分类，推荐无意义）
    if (_inSplitMode) { hint.style.display = 'none'; return; }

    const result = findBestCategoryFromHistory(desc, type);
    if (!result) { hint.style.display = 'none'; return; }

    hint.style.display = 'flex';
    hint.innerHTML =
        `<span style="flex:1;">💡 <b>${result.category}</b>` +
        ` <span style="color:var(--bs-secondary);font-size:0.72rem;">(${result.count}次)</span></span>` +
        `<button type="button" class="btn btn-sm btn-outline-primary py-0 px-2" style="font-size:0.73rem;"` +
        ` onclick="applyDescHint('${catId}','${result.category}')">应用</button>`;
}


function getDriveAttachmentUrl(fileId) {
    // 使用 Google Drive 直接预览链接
    return `https://drive.google.com/thumbnail?id=${fileId}&sz=w800`;
}

function resetAttachmentUI() {
    const inputFile = $('attachment-file-input');
    const container = $('attachment-preview-container');
    const idField = $('edit-trans-attachment-id');
    if (inputFile) inputFile.value = '';
    if (container) {
        container.innerHTML = '';
        container.style.setProperty('display', 'none', 'important');
    }
    if (idField) idField.value = '';
    if (typeof tmcSync === 'function') tmcSync();   // 紧凑布局：图片胶囊
}

async function compressImage(file, maxKB = 500) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = e => {
            const img = new Image();
            img.onerror = () => resolve(file); // 图片解码失败时降级用原文件
            img.onload = () => {
                let quality = 0.85;
                let w = img.width, h = img.height;
                // 若尺寸超大先等比缩小
                const maxPx = 1920;
                if (w > maxPx || h > maxPx) {
                    const ratio = Math.min(maxPx / w, maxPx / h);
                    w = Math.round(w * ratio);
                    h = Math.round(h * ratio);
                }
                const canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, w, h);

                const tryCompress = (q) => {
                    canvas.toBlob(blob => {
                        if (!blob) { resolve(file); return; }
                        if (blob.size <= maxKB * 1024 || q < 0.2) {
                            resolve(new File([blob], file.name, { type: 'image/jpeg' }));
                        } else {
                            tryCompress(Math.max(q - 0.1, 0.15));
                        }
                    }, 'image/jpeg', q);
                };
                tryCompress(quality);
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    });
}

// 1. 全局状态变量
let isUploadingAttachment = false;

// 2. 拦截模态框关闭（在 window load 中初始化）
window.addEventListener('load', () => {
    const editModalEl = document.getElementById('editTransactionModal');
    editModalEl.addEventListener('hide.bs.modal', function (event) {
        if (isUploadingAttachment) {
            event.preventDefault(); // 阻止关闭
            uiAlert('图片正在上传，请稍候');
        }
    });
    editModalEl.addEventListener('hidden.bs.modal', function () {
        // 后台同步有新数据待刷新时，在表单关闭后执行
        if (window._pendingUIRefresh) {
            window._pendingUIRefresh = false;
            loadAllData();
            filterUserData();
            renderAllTransactions();
            renderAccounts();
            if (verboseToast) showToast('已刷新最新数据', 'success', 2500);
        }
    });
    updateTransferModeButton();
});

// 3. 处理文件选择与上传
async function handleAttachmentSelected(input) {
    const file = input.files[0];
    if (!file) return;

    const isPdf = file.type === 'application/pdf';

    let currentIds = $('edit-trans-attachment-id').value ? $('edit-trans-attachment-id').value.split(',').filter(id => id.trim()) : [];
    if (currentIds.length >= 3) {
        uiAlert('最多只能上传 3 个附件');
        input.value = '';
        return;
    }

    isUploadingAttachment = true;
    $('edit-trans-submit-btn').disabled = true;

    try {
        let base64Data, fileName, mimeType, fileSizeKB;

        if (isPdf) {
            showToast('上传中…', 'progress', 0);
            base64Data = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = e => resolve(e.target.result.split(',')[1]);
                reader.onerror = () => reject(new Error('文件读取失败'));
                reader.readAsDataURL(file);
            });
            fileName = file.name || `attach_${Date.now()}.pdf`;
            mimeType = 'application/pdf';
            fileSizeKB = Math.round(file.size / 1024);
        } else {
            showToast('压缩中…', 'progress', 0);
            const compressedFile = await compressImage(file, 500);
            showToast('上传中…', 'progress', 0);
            base64Data = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = e => resolve(e.target.result.split(',')[1]);
                reader.onerror = () => reject(new Error('文件读取失败'));
                reader.readAsDataURL(compressedFile);
            });
            fileName = `attach_${Date.now()}.jpg`;
            mimeType = 'image/jpeg';
            fileSizeKB = Math.round(compressedFile.size / 1024);
        }

        const response = await fetch(`${GAS_URL}?token=${encodeURIComponent(GAS_TOKEN)}`, {
            method: 'POST',
            body: JSON.stringify({ action: 'uploadAttachment', filename: fileName, mimeType, data: base64Data }),
            headers: { 'Content-Type': 'text/plain' }
        });
        const result = await response.json();

        if (result.fileId) {
            const storedId = isPdf ? `pdf:${result.fileId}` : result.fileId;
            currentIds.push(storedId);
            $('edit-trans-attachment-id').value = currentIds.join(',');
            renderAttachmentThumbs(currentIds);
            showToast(`已上传（${fileSizeKB}KB）`, 'success', 3000);
        } else {
            showToast('上传失败：' + (result.error || '未知错误'), 'error');
        }
    } catch (err) {
        showToast('上传失败：' + err.message, 'error');
    } finally {
        isUploadingAttachment = false;
        $('edit-trans-submit-btn').disabled = false;
        input.value = '';
    }
}


// 4. 渲染多张缩略图（图片显示缩略图，PDF显示图标）
function renderAttachmentThumbs(ids) {
    const container = $('attachment-preview-container');
    container.innerHTML = '';

    if (!ids || ids.length === 0) {
        container.style.setProperty('display', 'none', 'important');
        if (typeof tmcSync === 'function') tmcSync();   // 紧凑布局：图片胶囊
        return;
    }

    container.style.setProperty('display', 'flex', 'important');
    ids.forEach((id, index) => {
        const wrapper = document.createElement('div');
        wrapper.className = 'thumb-wrapper';

        const isPdf = id.startsWith('pdf:');
        const rawId = isPdf ? id.slice(4) : id;

        if (isPdf) {
            const downloadUrl = `https://drive.google.com/uc?id=${rawId}&export=download`;
            wrapper.innerHTML = `
                <div class="thumb-img d-flex flex-column align-items-center justify-content-center gap-1"
                     style="background:var(--bs-tertiary-bg);border-radius:6px;cursor:pointer;font-size:0.7rem;color:var(--bs-secondary);padding:4px;"
                     onclick="window.open('${downloadUrl}', '_blank')" title="点击下载 PDF">
                    <i class="bi bi-file-earmark-pdf" style="font-size:1.8rem;color:var(--app-expense);"></i>
                    <span>PDF</span>
                </div>
                <button type="button" class="thumb-remove" onclick="removeSpecificAttachment(${index})">✕</button>
            `;
        } else {
            const url = `https://drive.google.com/thumbnail?id=${rawId}&sz=w800`;
            wrapper.innerHTML = `
                <img src="${url}" class="thumb-img" onclick="window.open('${url}', '_blank')">
                <button type="button" class="thumb-remove" onclick="removeSpecificAttachment(${index})">✕</button>
            `;
        }
        container.appendChild(wrapper);
    });
    if (typeof tmcSync === 'function') tmcSync();   // 紧凑布局：图片胶囊显示“N 张”
}

// 5. 删除特定位置的图片（直接删 + 可撤销，不再弹原生确认框）
function removeSpecificAttachment(index) {
    const rawVal = $('edit-trans-attachment-id').value;
    let ids = rawVal ? rawVal.split(',').filter(id => id.trim()) : [];
    const removed = ids[index];
    if (!removed) return;
    ids.splice(index, 1);
    $('edit-trans-attachment-id').value = ids.join(',');
    renderAttachmentThumbs(ids);
    showToast('附件已删除', 'success', 2000);
    showUndo('已删除 1 个附件', () => {
        const cur = ($('edit-trans-attachment-id').value || '').split(',').filter(x => x.trim());
        cur.splice(index, 0, removed);
        $('edit-trans-attachment-id').value = cur.join(',');
        renderAttachmentThumbs(cur);
        showToast('已撤销，附件已恢复', 'info', 2000);
    });
}

// 6. 全屏预览


function applyDescHint(catId, category) {
    const catEl = $(catId);
    if (!catEl) return;
    catEl.value = category;
    catEl.dispatchEvent(new Event('change', { bubbles: true }));
    // 分类下拉是隐藏的 <select>，真正显示给用户的是 .cat-grid 按钮组，
    // 只改隐藏 select 的 value 不够，还要同步可见的按钮高亮，否则点“应用”后界面看起来分类没变。
    catGridSync(catId, 'cat-grid-' + catId);
}
/**
 * 分类历史校对（5.4.1 重写）：先分析、再一次列出来让你勾选，不再逐条弹窗。
 * 点“自动校对”后进入 设置 › 分类管理 › 分类历史校对 页面，两类问题合成“组”，每组一次决定：
 *  1. 孤立分类：分类已不在当前分类列表里（被删/改名过）。同一个孤立分类算一组；建议分类用和“新增交易时识别推荐分类”
 *     相同的逻辑（findBestCategoryFromHistory）按备注算。拆分交易的分录里的孤立分类也会查出来。
 *  2. 相似备注但分类不一致：同 / 近似备注（已忽略商家名）历史上大多归到 A，这一笔却归到 B。同备注、同当前分类、同建议的合成一组。
 * 每组有勾选框和“改为”下拉（默认建议分类，可改选别的）；点“应用所选”后一次性修改，并给一个“撤销”提示。
 * 改分类时必须同时更新记录的 updatedAt（见 docs/architecture/state.md）：同步冲突按 updatedAt 比新旧，
 * 不更新的话，另一台改过同一笔的旧设备会把这次修改覆盖掉。拆分交易还要连分录一起改（统计和预算读的是分录的分类）。
 */
let _catCheckGroups = [];

/** 只分析、不修改任何数据：返回 [{ id, kind:'orphan'|'similar', type, fromCat, desc, suggested, evidence, rows:[{id,date,desc,amount}] }] */
function buildCategoryCheckGroups() {
    const allValid = new Set([...categories.expense, ...categories.income]);
    const mine = transactions.filter(t => !t.isTransfer && t.ownerName === currentUserName && !t._isBaseline);
    const rowOf = (t, desc) => ({ id: String(t.id), date: t.date || '', desc: desc || t.desc || '', amount: Math.abs(Number(t.amount) || 0) });
    const orphanGroups = [];

    // ── 第一步：孤立分类（含拆分分录里的）──
    const orphanMap = new Map();
    mine.forEach(t => {
        const isSplit = !!(t.items && t.items.length > 1);
        const names = new Set();
        if (t.category && !allValid.has(t.category)) names.add(t.category);
        if (isSplit) t.items.forEach(it => { if (it.category && !allValid.has(it.category)) names.add(it.category); });
        const type = t.amount > 0 ? 'income' : 'expense';
        names.forEach(name => {
            const key = type + '|' + name;
            let g = orphanMap.get(key);
            if (!g) { g = { kind: 'orphan', type, fromCat: name, desc: '', rows: [], _descs: [] }; orphanMap.set(key, g); orphanGroups.push(g); }
            const descs = isSplit ? t.items.filter(it => it.category === name).map(it => it.desc || t.desc) : [t.desc];
            g.rows.push(rowOf(t, descs.find(Boolean)));
            descs.forEach(d => g._descs.push(d));
        });
    });
    orphanGroups.forEach(g => {
        // 对这批交易逐条用备注查历史推荐，再按“被推荐的分类”出现次数聚合，取最多的作为建议
        const suggCounts = {};
        g._descs.forEach(d => {
            const r = findBestCategoryFromHistory(d, g.type);
            if (r && r.category) suggCounts[r.category] = (suggCounts[r.category] || 0) + 1;
        });
        let best = null, hits = 0;
        Object.entries(suggCounts).forEach(([c, n]) => { if (n > hits) { best = c; hits = n; } });
        g.suggested = best;
        g.evidence = best ? `${hits} 条备注指向「${best}」` : '';
        delete g._descs;
    });

    // ── 第二步：相似备注但分类不一致 ──
    // 备注比较用“去掉预设商家名后”的备注，先算一遍存起来（下面是两两比较，别在内层反复算）
    const myTrans = mine.filter(t => t.desc && !(t.items && t.items.length > 1));
    const strippedDesc = new Map(myTrans.map(x => [x, stripMerchants(x.desc).trim()]));
    const similarMap = new Map();
    myTrans.forEach(t => {
        const sd = strippedDesc.get(t);
        if (!sd) return;                                           // 备注只有商家名：没有可比的内容
        if (t.category && !allValid.has(t.category)) return;       // 孤立分类已在第一步处理，不重复出现
        const type = t.amount > 0 ? 'income' : 'expense';
        const catScores = {}, catCounts = {};
        myTrans.forEach(x => {
            if (x === t || !x.category) return;
            const score = descSimilarityScore(sd, strippedDesc.get(x));
            if (score === 0) return;
            if (type === 'expense' && !categories.expense.includes(x.category)) return;
            if (type === 'income'  && !categories.income.includes(x.category))  return;
            catScores[x.category] = (catScores[x.category] || 0) + score;
            catCounts[x.category] = (catCounts[x.category] || 0) + 1;
        });
        if (Object.keys(catScores).length === 0) return;
        const [bestCat, bestScore] = Object.entries(catScores).sort((a, b) => b[1] - a[1])[0];
        const currentScore = catScores[t.category] || 0;
        if (bestCat === t.category || bestScore < 5 || bestScore <= currentScore * 1.5) return;
        const key = sd.toLowerCase() + '\u0001' + (t.category || '') + '\u0001' + bestCat;
        let g = similarMap.get(key);
        if (!g) {
            const cur = catCounts[t.category] || 0;
            g = { kind: 'similar', type, fromCat: t.category || '', desc: sd, suggested: bestCat, rows: [],
                  evidence: `相似备注里 ${catCounts[bestCat]} 条是「${bestCat}」` + (cur ? `，${cur} 条是「${t.category}」` : '') };
            similarMap.set(key, g);
        }
        g.rows.push(rowOf(t));
    });
    const similarGroups = [...similarMap.values()].sort((a, b) => b.rows.length - a.rows.length);

    const groups = orphanGroups.concat(similarGroups);
    groups.forEach((g, i) => { g.id = 'g' + i; });
    return groups;
}

/** 把一笔交易里的 fromCat 改成 toCat。成功返回 true 并把改前的样子记进 log（供撤销）；已经被改过（分类不再是 fromCat）返回 false。 */
function applyCategoryGroupToTx(t, g, toCat, now, log) {
    if (!t || !toCat || toCat === g.fromCat) return false;
    const isSplit = !!(t.items && t.items.length > 1);
    const topHit = t.category === g.fromCat;
    const itemHit = !!(t.items && t.items.some(it => it.category === g.fromCat));
    if (!topHit && !itemHit) return false;                 // 在分析之后被改过（比如同步来了别的设备的修改）：不动
    if (g.kind === 'similar' && isSplit) return false;
    const entry = { id: String(t.id), category: t.category, itemCats: t.items ? t.items.map(it => it.category) : null };
    if (t.items) t.items.forEach(it => { if (it.category === g.fromCat) it.category = toCat; });
    if (isSplit) t.category = t.items[0].category;          // 拆分交易顶层分类是 items[0] 的缓存
    else if (topHit) t.category = toCat;
    t.updatedAt = Math.max(now, (Number(t.updatedAt) || 0) + 1);   // 必须更新：同步冲突按它比新旧
    entry.after = t.category;
    log.push(entry);
    return true;
}

/** 撤销：把 log 里的交易改回去（同样更新 updatedAt，这样撤销也会同步出去）。分类已经被别的修改动过的不回退。 */
function undoCategoryChanges(log) {
    const byId = new Map(transactions.map(t => [String(t.id), t]));
    const now = Date.now();
    let n = 0;
    log.forEach(e => {
        const t = byId.get(e.id);
        if (!t || t.category !== e.after) return;
        t.category = e.category;
        if (e.itemCats && t.items) t.items.forEach((it, i) => { if (i < e.itemCats.length) it.category = e.itemCats[i]; });
        t.updatedAt = Math.max(now, (Number(t.updatedAt) || 0) + 1);
        n++;
    });
    if (n > 0) { saveUserData(); triggerAutoSave(); renderAllTransactions(); renderStats(); }
    return n;
}

async function checkHistoryCategories() {
    _catCheckGroups = buildCategoryCheckGroups();
    if (_catCheckGroups.length === 0) { uiAlert('校对完成，所有分类都正常。'); return; }
    renderCategoryCheck();
    showSettingsSubpage('cat-check');
}

function renderCategoryCheck() {
    const box = $('cat-check-body');
    if (!box) return;
    const groups = _catCheckGroups;
    const total = groups.reduce((s, g) => s + g.rows.length, 0);
    const applyBtn = '<button type="button" class="btn btn-primary btn-sm cc-apply-btn" onclick="applyCategoryCheck()">应用所选</button>';
    let html = `<div class="d-flex align-items-center justify-content-between gap-2 mb-2">` +
        `<span class="small text-muted">${groups.length} 组 · ${total} 条</span>` +
        `<span class="d-flex align-items-center gap-2">` +
        `<span class="btn-group btn-group-sm"><button type="button" class="btn btn-outline-secondary" onclick="catCheckSelectAll(true)">全选</button>` +
        `<button type="button" class="btn btn-outline-secondary" onclick="catCheckSelectAll(false)">全不选</button></span>${applyBtn}</span></div>`;
    groups.forEach(g => {
        const opts = ['<option value="">选择分类…</option>'].concat((categories[g.type] || []).map(c =>
            `<option value="${_escHtml(c)}"${c === g.suggested ? ' selected' : ''}>${_escHtml(c)}</option>`)).join('');
        const title = g.kind === 'orphan'
            ? `⚠️ 孤立分类「${_escHtml(g.fromCat)}」`
            : `备注「${_escHtml(g.desc)}」`;
        const sub = g.kind === 'orphan'
            ? '已不在分类列表中'
            : `当前分类：${_escHtml(g.fromCat || '（空）')}`;
        const rows = g.rows.map(r =>
            `<div class="d-flex justify-content-between gap-2"><span class="text-truncate">${_escHtml(r.date.slice(2))} ${_escHtml(r.desc)}</span><span class="flex-shrink-0">${formatNumber(r.amount)}</span></div>`).join('');
        html += `<div class="card shadow-sm mb-2"><div class="card-body py-2 px-3"><div class="d-flex align-items-start gap-2">` +
            `<input class="form-check-input flex-shrink-0 mt-1" type="checkbox" id="cc-chk-${g.id}"${g.suggested ? ' checked' : ''} onchange="catCheckUpdate()" style="width:1.3em;height:1.3em;">` +
            `<div class="flex-grow-1" style="min-width:0;">` +
            `<div class="fw-semibold">${title} <span class="text-muted fw-normal small">· ${g.rows.length} 条</span></div>` +
            `<div class="small text-muted">${sub}${g.evidence ? ' · ' + _escHtml(g.evidence) : ''}</div>` +
            `<div class="d-flex align-items-center gap-2 mt-2"><span class="small flex-shrink-0">改为</span>` +
            `<select class="form-select form-select-sm" id="cc-sel-${g.id}" onchange="catCheckSelChange('${g.id}')">${opts}</select></div>` +
            `<details class="mt-2"><summary class="small text-muted">查看 ${g.rows.length} 条交易</summary>` +
            `<div class="small mt-1" style="max-height:160px;overflow-y:auto;">${rows}</div></details>` +
            `</div></div></div></div>`;
    });
    html += `<div class="d-grid mt-3">${applyBtn.replace('btn-sm', '')}</div>`;
    box.innerHTML = html;
    catCheckUpdate();
}

/** 当前被勾选且选了目标分类的组 */
function _catCheckSelected() {
    const out = [];
    _catCheckGroups.forEach(g => {
        const chk = $('cc-chk-' + g.id), sel = $('cc-sel-' + g.id);
        if (chk && sel && chk.checked && sel.value) out.push({ g, to: sel.value });
    });
    return out;
}

function catCheckUpdate() {
    const sel = _catCheckSelected();
    const n = sel.reduce((s, x) => s + x.g.rows.length, 0);
    document.querySelectorAll('#cat-check-body .cc-apply-btn').forEach(b => {
        b.textContent = sel.length ? `应用所选（${n} 条）` : '应用所选';
        b.disabled = sel.length === 0;
    });
}

/** 给某一组选了目标分类就顺手勾上；选回“选择分类…”就取消勾选 */
function catCheckSelChange(gid) {
    const chk = $('cc-chk-' + gid), sel = $('cc-sel-' + gid);
    if (chk && sel) chk.checked = !!sel.value;
    catCheckUpdate();
}

function catCheckSelectAll(on) {
    _catCheckGroups.forEach(g => {
        const chk = $('cc-chk-' + g.id), sel = $('cc-sel-' + g.id);
        if (chk && sel) chk.checked = on && !!sel.value;      // 没选目标分类的组不会被“全选”勾上
    });
    catCheckUpdate();
}

function applyCategoryCheck() {
    const picked = _catCheckSelected();
    if (picked.length === 0) { showToast('没有选中的项目', 'warning', 2000); return; }
    const byId = new Map(transactions.map(t => [String(t.id), t]));
    const log = [], now = Date.now();
    let skipped = 0;
    picked.forEach(({ g, to }) => g.rows.forEach(r => {
        if (!applyCategoryGroupToTx(byId.get(r.id), g, to, now, log)) skipped++;
    }));
    if (log.length === 0) { uiAlert('选中的交易已经被改动过，没有需要修改的。'); return; }
    saveUserData(); triggerAutoSave(); renderAllTransactions(); renderStats();
    _catCheckGroups = [];
    showSettingsSubpage('categories');
    showUndo(`已修改 ${log.length} 条分类` + (skipped ? `（${skipped} 条已被改动，跳过）` : ''), () => {
        const n = undoCategoryChanges(log);
        showToast(`已撤销，${n} 条分类已恢复`, 'info', 2000);
    }, 10000);
}

// ── 交易页搜索/筛选面板收起展开 ────────────────────────────
function toggleTransFilter() {
    const panel = $('trans-filter-panel');
    const btn   = $('trans-filter-btn');
    const isOpen = panel.classList.toggle('open');
    btn.classList.toggle('active', isOpen);
    if (isOpen) {
        setTimeout(() => $('trans-search-input')?.focus(), 50);
    }
}

function clearSearchInput() {
    $('trans-search-input').value = '';
    handleSearchInput();
    $('trans-search-input').focus();
}
