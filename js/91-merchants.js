// @file js/91-merchants.js
// 预设商家：备注里的商家名识别（字母不分大小写）、“忽略商家名”后的备注、设置页商家管理，以及统计页的“备注统计”卡片。

// 商家只存一份名字列表（全局配置 merchants，和分类 / 预算一样跟着配置同步），交易数据里没有“商家”列：
// 用户直接在备注里写商家名，这里靠在备注文字里搜索预设名字来识别。

let _merchRe = null;            // 把所有预设商家拼成的一条正则（长名字在前，不分大小写）；没有商家时为 null
let _merchMap = new Map();      // 小写名字 → 预设里的原样名字
let _merchReKey = null;         // 上次构建正则时的商家列表签名，变了就重建
let _merchStripCache = new Map();
let _merchExpanded = false;     // 备注统计列表是否展开全部（默认只显示前 8 个）
let _merchStatMeta = null;      // 备注统计当前这一次的结果：{ rows, data }，点行看明细时用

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

/* ═══════════ 设置 › 备注统计（备注关键词） ═══════════ */

function renderMerchantSettings() {
    const box = $('merchant-list');
    if (!box) return;
    const list = merchants || [];
    box.innerHTML = list.length
        ? list.map((m, i) =>
            `<span class="d-inline-flex align-items-center gap-1 border rounded-pill ps-3 pe-1 py-1 me-2 mb-2 bg-body-secondary">` +
            `<span>${_escHtml(m)}</span>` +
            `<button type="button" class="btn btn-sm py-0 px-1 text-danger" onclick="removeMerchant(${i})" title="删除关键词" aria-label="删除关键词"><i class="bi bi-x-lg"></i></button>` +
            `</span>`).join('')
        : '<div class="text-muted small mb-2">还没有备注关键词</div>';
}

function addMerchant(e) {
    e.preventDefault();
    const input = $('new-merchant');
    const val = (input.value || '').trim();
    if (!val) return;
    if (!Array.isArray(merchants)) merchants = [];
    if (merchants.some(m => String(m).trim().toLowerCase() === val.toLowerCase())) {
        showToast(`关键词「${val}」已存在`, 'warning', 2200);
        return;
    }
    merchants.push(val);
    input.value = '';
    markConfigUpdated(); saveUserData(); triggerAutoSave();
    renderMerchantSettings();
    _statsRenderedKey = '';        // 统计页的备注统计要按新的商家列表重算
    showToast(`关键词「${val}」已添加`, 'success', 2200);
}

function removeMerchant(idx) {
    if (!Array.isArray(merchants) || idx < 0 || idx >= merchants.length) return;
    const name = merchants[idx];
    merchants.splice(idx, 1);
    markConfigUpdated(); saveUserData(); triggerAutoSave();
    renderMerchantSettings();
    _statsRenderedKey = '';
    showToast(`关键词「${name}」已删除`, 'success', 2200);
}

/* ═══════════ 统计页 › 备注统计 ═══════════ */

/** 按商家汇总支出。data 是统计页已经按日期 / 用户筛选好的交易，所以日期、用户、币种、月份切换都自动生效。
 *  只看支出；拆分交易按分录算（分录没写备注就用整笔的备注）；一笔备注只取第一个商家；
 *  转账、余额基线不算。金额按统计页当前的币种折算。 */
function computeMerchantStats(data) {
    const accMap = new Map(accounts.map(a => [String(a.id), a]));
    const byM = new Map();
    (data || []).forEach(t => {
        if (t.isTransfer || t._isBaseline) return;
        const acc = accMap.get(String(t.accountId));
        if (!acc) return;
        const parts = (t.items && t.items.length > 1)
            ? t.items.map(it => ({ amount: it.amount, desc: it.desc || t.desc }))
            : [{ amount: t.amount, desc: t.desc }];
        const counted = new Set();                       // 同一笔里同一商家只记一笔
        parts.forEach(p => {
            const a = Number(p.amount) || 0;
            if (a >= 0) return;                          // 只看支出
            const m = merchantOfDesc(p.desc);
            if (!m) return;
            let e = byM.get(m);
            if (!e) { e = { name: m, count: 0, amount: 0 }; byM.set(m, e); }
            e.amount += convertAmt(-a, acc.currency);
            if (!counted.has(m)) { counted.add(m); e.count++; }
        });
    });
    const rows = [...byM.values()].sort((a, b) => b.amount - a.amount);
    const cc = (typeof _chartCurrency === 'function') ? _chartCurrency() : { cur: 'RMB', sym: '¥' };
    return { rows, cur: cc.cur, sym: cc.sym };
}

/** 钻取用：取出这笔交易里属于该商家的“虚拟流水”（只含支出）。拆分交易只取命中的分录，金额只算分录自己的。 */
function expandTxByMerchant(t, name) {
    if (t.isTransfer || t._isBaseline) return [];
    if (t.items && t.items.length > 1) {
        return t.items
            .filter(it => (Number(it.amount) || 0) < 0 && merchantOfDesc(it.desc || t.desc) === name)
            .map(it => ({ ...t, amount: it.amount, category: it.category, tags: it.tags || t.tags, desc: it.desc || t.desc, items: undefined, _splitPortion: true }));
    }
    return ((Number(t.amount) || 0) < 0 && merchantOfDesc(t.desc) === name) ? [t] : [];
}

function renderMerchantCard(data) {
    const list = $('merch-stat-list');
    if (!list) return;
    const sub = $('merch-stat-sub');
    const note = msg => { _merchStatMeta = null; if (sub) sub.textContent = ''; list.innerHTML = `<div class="text-muted small text-center py-3">${msg}</div>`; };
    if (!(merchants || []).length) return note('还没有备注关键词，到 设置 › 备注统计 添加后显示。');
    const s = computeMerchantStats(data);
    if (!s.rows.length) return note('这段时间的备注里没有出现预设的关键词。');
    _merchStatMeta = { rows: s.rows, data };
    if (sub) sub.textContent = `${s.rows.length} 个备注关键词`;
    const hid = amountsHidden ? 'amount-hidden' : '';
    const TOP = 8, max = s.rows[0].amount || 1;
    const shown = _merchExpanded ? s.rows : s.rows.slice(0, TOP);
    let html = shown.map((r, i) => {
        const w = Math.max(2, r.amount / max * 100);
        return `<div class="cs-row" onclick="openMerchantDetail(${i})">
            <span class="cs-dot" style="background:var(--bs-primary)"></span>
            <span class="cs-name">${_escHtml(r.name)}</span>
            <span class="cs-pct">${r.count} 笔 · 均 <span class="${hid}">${s.sym}${formatAmount(r.amount / r.count, s.cur)}</span></span>
            <span class="cs-amt ${hid}">${s.sym}${formatAmount(r.amount, s.cur)}</span>
            <span class="cs-bar"><i style="width:${w.toFixed(1)}%;background:var(--bs-primary)"></i></span>
        </div>`;
    }).join('');
    if (s.rows.length > TOP) {
        html += `<button type="button" class="cs-more" onclick="toggleMerchantAll()">${_merchExpanded ? '收起' : `展开全部 ${s.rows.length} 个备注关键词`}</button>`;
    }
    list.innerHTML = html;
}

function toggleMerchantAll() { _merchExpanded = !_merchExpanded; _statsRenderedKey = ''; renderStats(); }

function openMerchantDetail(i) {
    const meta = _merchStatMeta;
    if (!meta || !meta.rows[i]) return;
    const name = meta.rows[i].name;
    const accIds = new Set(accounts.map(a => String(a.id)));        // 和统计口径一致：账户已不存在的交易不算
    showChartDrawer(`备注统计 · ${name}`, meta.data.filter(t => accIds.has(String(t.accountId))).flatMap(t => expandTxByMerchant(t, name)));
}
