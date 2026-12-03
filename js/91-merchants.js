// @file js/91-merchants.js
// 预设商家：备注里的商家名识别（字母不分大小写）、“忽略商家名”后的备注、设置页商家管理与商家支出统计。

// 商家只存一份名字列表（全局配置 merchants，和分类 / 预算一样跟着配置同步），交易数据里没有“商家”列：
// 用户直接在备注里写商家名，这里靠在备注文字里搜索预设名字来识别。

let _merchRe = null;            // 把所有预设商家拼成的一条正则（长名字在前，不分大小写）；没有商家时为 null
let _merchMap = new Map();      // 小写名字 → 预设里的原样名字
let _merchReKey = null;         // 上次构建正则时的商家列表签名，变了就重建
let _merchStripCache = new Map();
let _merchStatRange = 'all';    // 商家统计的时间范围：month | year | all

function _merchEsc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** 商家列表变了（或第一次用）就重建正则并清掉“去商家名”的缓存 */
function _merchBuild() {
    const key = (merchants || []).join('\u0001');
    if (key === _merchReKey) return;
    _merchReKey = key;
    _merchStripCache = new Map();
    _merchMap = new Map();
    const names = [];
    (merchants || []).forEach(m => {
        const n = String(m == null ? '' : m).trim();
        if (!n || _merchMap.has(n.toLowerCase())) return;
        _merchMap.set(n.toLowerCase(), n);
        names.push(n);
    });
    if (!names.length) { _merchRe = null; return; }
    names.sort((a, b) => b.length - a.length);              // 长名字优先：“盒马鲜生”先于“盒马”
    // 纯英文 / 数字开头或结尾的名字，两侧不能紧挨着别的英文 / 数字，免得 “Apple” 匹配到 “pineapple”
    const part = n => (/^[A-Za-z0-9]/.test(n) ? '(?<![A-Za-z0-9])' : '') + _merchEsc(n) + (/[A-Za-z0-9]$/.test(n) ? '(?![A-Za-z0-9])' : '');
    try {
        _merchRe = new RegExp(names.map(part).join('|'), 'gi');
    } catch (e) {
        // 老浏览器不支持后行断言：退回不带边界的写法
        _merchRe = new RegExp(names.map(_merchEsc).join('|'), 'gi');
    }
}

/** 去掉备注里的预设商家名（不分大小写），用于分类推荐 / 校对 / 备注历史建议。
 *  备注里没有商家名时原样返回；只剩商家名时返回空字符串。 */
function stripMerchants(desc) {
    const s = String(desc == null ? '' : desc);
    _merchBuild();
    if (!_merchRe || !s) return s;
    const hit = _merchStripCache.get(s);
    if (hit !== undefined) return hit;
    const r = s.replace(_merchRe, '');
    const out = (r === s) ? s : r.replace(/\s+/g, ' ').replace(/^[\s\-_·,，、:：;；\/|.。]+|[\s\-_·,，、:：;；\/|.。]+$/g, '');
    if (_merchStripCache.size > 5000) _merchStripCache.clear();
    _merchStripCache.set(s, out);
    return out;
}

/** 备注里出现的第一个预设商家（返回预设里的原样名字），没有则返回 '' */
function merchantOfDesc(desc) {
    _merchBuild();
    if (!_merchRe || !desc) return '';
    _merchRe.lastIndex = 0;
    const m = _merchRe.exec(String(desc));
    _merchRe.lastIndex = 0;
    return m ? (_merchMap.get(m[0].toLowerCase()) || '') : '';
}

/* ═══════════ 设置 › 商家 ═══════════ */

function renderMerchantSettings() {
    const box = $('merchant-list');
    if (!box) return;
    const list = merchants || [];
    box.innerHTML = list.length
        ? list.map((m, i) =>
            `<span class="d-inline-flex align-items-center gap-1 border rounded-pill ps-3 pe-1 py-1 me-2 mb-2 bg-body-secondary">` +
            `<span>${_escHtml(m)}</span>` +
            `<button type="button" class="btn btn-sm py-0 px-1 text-danger" onclick="removeMerchant(${i})" title="删除商家" aria-label="删除商家"><i class="bi bi-x-lg"></i></button>` +
            `</span>`).join('')
        : '<div class="text-muted small mb-2">还没有预设商家</div>';
    renderMerchantStats();
}

function addMerchant(e) {
    e.preventDefault();
    const input = $('new-merchant');
    const val = (input.value || '').trim();
    if (!val) return;
    if (!Array.isArray(merchants)) merchants = [];
    if (merchants.some(m => String(m).trim().toLowerCase() === val.toLowerCase())) {
        showToast(`商家「${val}」已存在`, 'warning', 2200);
        return;
    }
    merchants.push(val);
    input.value = '';
    markConfigUpdated(); saveUserData(); triggerAutoSave();
    renderMerchantSettings();
    showToast(`商家「${val}」已添加`, 'success', 2200);
}

function removeMerchant(idx) {
    if (!Array.isArray(merchants) || idx < 0 || idx >= merchants.length) return;
    const name = merchants[idx];
    merchants.splice(idx, 1);
    markConfigUpdated(); saveUserData(); triggerAutoSave();
    renderMerchantSettings();
    showToast(`商家「${name}」已删除`, 'success', 2200);
}

/* ═══════════ 商家支出统计（整个数据包：所有用户） ═══════════ */

function setMerchantStatRange(r) {
    _merchStatRange = r;
    renderMerchantStats();
}

/** 按商家汇总支出（所有用户）。拆分交易按分录算（分录没写备注就用整笔的备注）；转账、余额基线不算。
 *  金额按统计页当前的币种折算。 */
function computeMerchantStats(range) {
    const today = formatLocal(new Date());
    const prefix = range === 'month' ? today.slice(0, 7) : range === 'year' ? today.slice(0, 4) : '';
    const accMap = new Map(accounts.map(a => [String(a.id), a]));
    const byM = new Map();
    transactions.forEach(t => {
        if (t.isTransfer || t._isBaseline) return;
        if (prefix && !String(t.date || '').startsWith(prefix)) return;
        const acc = accMap.get(String(t.accountId));
        if (!acc) return;
        const parts = (t.items && t.items.length > 1)
            ? t.items.map(it => ({ amount: it.amount, desc: it.desc || t.desc }))
            : [{ amount: t.amount, desc: t.desc }];
        const counted = new Set();                       // 同一笔里同一商家只记一笔
        parts.forEach(p => {
            const a = Number(p.amount) || 0;
            if (a >= 0) return;                          // 只看支出
            const amt = convertAmt(-a, acc.currency);
            const m = merchantOfDesc(p.desc);
            if (!m) return;
            let e = byM.get(m);
            if (!e) { e = { name: m, count: 0, amount: 0, last: '' }; byM.set(m, e); }
            e.amount += amt;
            if (!counted.has(m)) { counted.add(m); e.count++; }
            if ((t.date || '') > e.last) e.last = t.date || '';
        });
    });
    const rows = [...byM.values()].sort((a, b) => b.amount - a.amount);
    const cc = (typeof _chartCurrency === 'function') ? _chartCurrency() : { cur: 'RMB', sym: '¥' };
    return { rows, cur: cc.cur, sym: cc.sym };
}

function renderMerchantStats() {
    const box = $('merchant-stats');
    if (!box) return;
    const ranges = [['month', '本月'], ['year', '本年'], ['all', '全部']];
    const tabs = '<div class="btn-group btn-group-sm w-100 mb-3">' + ranges.map(([k, label]) =>
        `<button type="button" class="btn ${_merchStatRange === k ? 'btn-primary' : 'btn-outline-primary'}" onclick="setMerchantStatRange('${k}')">${label}</button>`).join('') + '</div>';
    if (!(merchants || []).length) {
        box.innerHTML = tabs + '<div class="text-muted small">添加商家后显示统计。</div>';
        return;
    }
    const s = computeMerchantStats(_merchStatRange);
    const fmt = n => s.sym + n.toFixed(2);
    let html = tabs;
    if (!s.rows.length) {
        html += '<div class="text-muted small">暂无数据。</div>';
    } else {
        html += '<div class="table-responsive"><table class="table table-sm align-middle mb-0">' +
            '<thead><tr><th>商家</th><th class="text-end">笔数</th><th class="text-end">支出</th><th class="text-end">最近</th></tr></thead><tbody>' +
            s.rows.map(r => `<tr><td>${_escHtml(r.name)}</td><td class="text-end">${r.count}</td><td class="text-end">${fmt(r.amount)}</td><td class="text-end text-muted small">${_escHtml(r.last.slice(2))}</td></tr>`).join('') +
            '</tbody></table></div>';
    }
    box.innerHTML = html;
}
