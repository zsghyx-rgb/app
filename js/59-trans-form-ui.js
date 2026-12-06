// @file js/59-trans-form-ui.js
// 新增/编辑支出收入的表单增强：数字键盘（支持 + − 算式，「再记 / 保存」在键盘里）、日期快捷（今天/昨天/前天）、保存并再记一笔、备注联想（只提示、不可选）。

/* ═══════════ 一、数字键盘 ═══════════
 * 金额输入框 #edit-trans-amount 在“数字键盘模式”下是只读的（不弹系统键盘），数字由页面里的键盘填入；
 * 框里放的是算式文本（如 12+8.5），保存前由 commitTransAmount() 算成一个数字再交给原来的保存逻辑。
 * “系统键盘模式”下用系统自带键盘（右上角键盘图标切换，选择记在本机）。 */
const AMOUNT_PAD_KEY = 'APP_amount_pad';          // 'pad'（默认）| 'system'
let _padMode = 'pad';
try { if (localStorage.getItem(AMOUNT_PAD_KEY) === 'system') _padMode = 'system'; } catch (_) {}
let _padFresh = false;         // 刚载入的已有金额：下一次按数字键会替换它（按运算符/退格则在它基础上继续）
let _padTempHidden = false;    // 点了备注/标签输入框时临时收起键盘（点金额区再显示）
let _transKeepOpen = false;    // “保存并再记”：保存后窗口不关

// 转账页也用这套键盘（5.5.2）：键盘节点跟着当前可见的表单走；转账里同一时刻只填一个框——转出金额，或跨币种时的转入金额
let _trPadTarget = 'out';      // 'out' | 'in'
function _transferActive() { const f = $('edit-transfer-form'); return !!f && f.style.display !== 'none'; }
function _transferCross() { const w = $('transfer-in-wrap'); return !!w && w.style.display !== 'none'; }
function _curMode() {           // 当前表单的模式：add | edit | view
    const el = _transferActive() ? $('edit-transfer-mode') : $('edit-trans-mode');
    return (el && el.value) || 'add';
}
function _amtEl() {
    if (_transferActive()) return $(_trPadTarget === 'in' && _transferCross() ? 'edit-transfer-amount-in' : 'edit-transfer-amount-out');
    return $('edit-trans-amount');
}
function _hintEl() {
    if (!_transferActive()) return $('amount-expr-hint');
    const el = _amtEl();
    return $(el && el.id === 'edit-transfer-amount-in' ? 'transfer-expr-hint-in' : 'transfer-expr-hint-out');
}

// 算式求值：只支持 + −，忽略结尾多余的运算符；结果保留两位小数；无法解析返回 NaN
function evalAmountExpr(s) {
    if (s == null || s === '') return NaN;
    if (!/^[0-9.+\-]*$/.test(s)) return NaN;
    let total = 0, sign = 1, cur = '', any = false;
    for (const ch of s) {
        if (ch === '+' || ch === '-') {
            if (cur !== '') { total += sign * parseFloat(cur); any = true; }
            sign = ch === '+' ? 1 : -1;
            cur = '';
        } else cur += ch;
    }
    if (cur !== '') { total += sign * parseFloat(cur); any = true; }
    if (!any || isNaN(total)) return NaN;
    return Math.round(total * 100) / 100;
}

function _hasOperator(s) { return /[+\-]/.test(s.slice(1)) || /^-/.test(s); }

function _updateExprHint() {
    const hint = _hintEl(), el = _amtEl();
    ['amount-expr-hint', 'transfer-expr-hint-out', 'transfer-expr-hint-in'].forEach(id => { const h = $(id); if (h && h !== hint) h.style.display = 'none'; });
    if (!hint || !el) return;
    const s = el.value;
    if (_hasOperator(s)) {
        const v = evalAmountExpr(s);
        hint.style.display = '';
        hint.textContent = isNaN(v) ? '' : `= ${formatNumber(v)}`;
        hint.classList.toggle('is-bad', !isNaN(v) && v <= 0);
    } else {
        hint.style.display = 'none';
    }
    const eq = $('kp-eq'); if (eq) eq.classList.toggle('is-ready', _hasOperator(s));
}

// 把算式算成一个数字写回输入框（保存、切到系统键盘、进入拆分、切换收入/支出/转账之前调用）
function commitTransAmount() {
    // 转账页有两个金额框（转出 / 转入），都要算；收支页只有一个
    const els = _transferActive() ? [$('edit-transfer-amount-out'), $('edit-transfer-amount-in')] : [_amtEl()];
    els.forEach(el => {
        if (!el || !_hasOperator(el.value)) return;
        const v = evalAmountExpr(el.value);
        el.value = isNaN(v) ? '' : String(v);     // 结果 ≤ 0 时原样写回负数/0，由保存逻辑提示“请输入有效金额”
    });
    _updateExprHint();
    if (_transferActive() && typeof refreshTransferLayout === 'function') refreshTransferLayout();
}

// 转账：键盘改了金额框的内容后，走和手输一样的联动（同币种镜像到另一个框、跨币种估算 / 手动标记、合计提示）
function _transferAmountChanged(el) {
    if (!el || typeof handleEditTransferAmountChange !== 'function') return;
    if (el.id === 'edit-transfer-amount-out') handleEditTransferAmountChange('out');
    else if (el.id === 'edit-transfer-amount-in') handleEditTransferAmountChange('in');
}

function amountPadPress(k) {
    const el = _amtEl();
    if (!el) return;
    let s = el.value;
    if (k === 'back') { _padFresh = false; s = s.slice(0, -1); }
    else if (k === 'clear') { _padFresh = false; s = ''; }
    else if (k === '=') { commitTransAmount(); _padFresh = false; return; }
    else if (k === '+' || k === '-') {
        _padFresh = false;
        if (s === '') return;                                   // 不以运算符开头
        if (/[+\-]$/.test(s)) s = s.slice(0, -1);               // 连按运算符：替换上一个
        else if (/\.$/.test(s)) s = s.slice(0, -1);             // 12. + → 12+
        s += k;
    } else {                                                    // 数字 / 小数点
        if (_padFresh) { s = ''; _padFresh = false; }
        const seg = (/[0-9.]*$/.exec(s) || [''])[0];            // 正在输入的这一段数字
        if (k === '.') {
            if (seg.includes('.')) return;
            if (seg === '') s += '0';
            s += '.';
        } else {
            if (seg.includes('.') && seg.split('.')[1].length >= 2) return;   // 小数最多 2 位
            if (seg.replace('.', '').length >= 10) return;
            if (seg === '0') s = s.slice(0, -1);                // 0 后面再输数字：不出现 007
            s += k;
        }
    }
    el.value = s;
    _updateExprHint();
    _transferAmountChanged(el);
}

/** 键盘左下角：新增 → 再记；编辑 → 删除 */
function kpSyncLeft() {
    const left = $('kp-left');
    if (!left) return;
    const del = _curMode() === 'edit';
    left.textContent = del ? '删除' : '再记';
    left.classList.toggle('is-del', del);
}

/** 键盘上的「再记 / 保存」。返回 true 表示已处理（键盘事件据此不再当成数字键处理） */
function kpKeyAction(k) {
    if (k !== 'left' && k !== 'save') return false;
    if (_transferActive()) {                                      // 转账页：保存 → 提交转账表单；左下角 新增=再记（保存后窗口不关）/ 编辑=删除
        const tf = $('edit-transfer-form');
        if (k === 'left' && _curMode() === 'edit') { deleteCurrentTransfer(); return true; }
        commitTransAmount();
        _transKeepOpen = (k === 'left');
        if (tf.requestSubmit) tf.requestSubmit(); else { const b = $('edit-transfer-submit-btn'); if (b) b.click(); }
        return true;
    }
    const submitBtn = $('edit-trans-submit-btn');
    if (submitBtn && submitBtn.disabled) {                       // 附件上传中：和底部保存按钮一样不允许提交
        if (typeof showToast === 'function') showToast('图片上传中，请稍候', 'info', 1800);
        return true;
    }
    if (k === 'save') {
        commitTransAmount();
        _transKeepOpen = false;
        const form = $('edit-transaction-form');
        if (form.requestSubmit) form.requestSubmit(); else if (submitBtn) submitBtn.click();
        return true;
    }
    const mode = $('edit-trans-mode') ? $('edit-trans-mode').value : 'add';
    if (mode === 'edit') deleteCurrentTransaction(); else submitTransAndContinue();
    return true;
}

// 键盘节点只有一个，放在当前可见表单里（支出/收入表单或转账表单的保存栏之前）
function _kpPlace(form) {
    const kp = $('amount-keypad');
    if (!kp || !form) return;
    const bar = $(form.id === 'edit-transfer-form' ? 'transfer-amount-bar' : 'trans-amount-bar');
    if (kp.parentNode !== form && bar && bar.parentNode === form) form.insertBefore(kp, bar);
}

// 键盘是否显示 + 输入框是只读还是可输入
function amountPadSync() {
    const kp = $('amount-keypad'), el = _amtEl(), ef = $('edit-transaction-form'), tf = $('edit-transfer-form');
    if (!kp || !el || !ef || !tf) return;
    const onT = _transferActive();
    const form = onT ? tf : ef, other = onT ? ef : tf;
    _kpPlace(form);
    const mode = _curMode();
    const padOn = _padMode === 'pad';
    const usable = mode !== 'view' && (onT || !_inSplitMode);     // 拆分只在收支表单里；只读查看不要键盘
    kp.style.display = (usable && padOn && !_padTempHidden) ? '' : 'none';
    ['edit-trans-amount', 'edit-transfer-amount-out', 'edit-transfer-amount-in'].forEach(id => {
        const x = $(id);
        if (!x) return;
        x.readOnly = padOn;
        x.setAttribute('inputmode', padOn ? 'none' : 'decimal');
    });
    ['amount-kb-toggle', 'transfer-kb-toggle'].forEach(id => {
        const tg = $(id);
        if (!tg) return;
        tg.classList.toggle('active', !padOn);
        tg.title = padOn ? '改用系统键盘' : '改用数字键盘';
    });
    $('trans-amount-card')?.classList.toggle('pad-active', padOn && !onT && !_inSplitMode);
    // 转账：高亮键盘当前在填的那一行（转出 / 跨币种时的转入）
    const tgtIn = _trPadTarget === 'in' && _transferCross();
    $('transfer-out-row')?.classList.toggle('pad-target', padOn && onT && !tgtIn && _transferCross());
    $('transfer-in-wrap')?.classList.toggle('pad-target', padOn && onT && tgtIn);
    // 数字键盘显示时，键盘里的「再记 / 保存」代替底部保存栏（css/40）；
    // 点了备注 / 标签（键盘临时收起）时底部栏也隐藏——输入完键盘自动回来，在键盘里保存；系统键盘模式 / 拆分 / 只读查看时才显示底部栏
    form.classList.toggle('kp-on', kp.style.display !== 'none');
    form.classList.toggle('kp-typing', usable && padOn && _padTempHidden);
    other.classList.remove('kp-on', 'kp-typing');
    // 紧凑布局再同步胶囊文字 / 拆分按钮
    kpSyncLeft();
    if (typeof tmcSync === 'function') tmcSync();
}

function amountPadShow() {            // 点金额区：显示数字键盘（系统键盘模式下则聚焦输入）
    if (_padMode === 'pad') { _padTempHidden = false; amountPadSync(); }
    else { const el = _amtEl(); if (el && !el.disabled) el.focus(); }
}

function toggleAmountKeyboard() {
    commitTransAmount();
    _padMode = _padMode === 'pad' ? 'system' : 'pad';
    try { localStorage.setItem(AMOUNT_PAD_KEY, _padMode); } catch (_) {}
    _padTempHidden = false;
    amountPadSync();
    const el = _amtEl();
    if (_padMode === 'system') { if (el && !el.disabled) el.focus(); }
    else if (el) el.blur();
}

function amountPadReset() {           // “保存并再记”之后：金额清空，键盘回到可用状态
    _trPadTarget = 'out';
    if (_transferActive()) ['edit-transfer-amount-out', 'edit-transfer-amount-in'].forEach(id => { const x = $(id); if (x) x.value = ''; });
    const el = _amtEl();
    if (el) el.value = '';
    _padFresh = false; _padTempHidden = false;
    _updateExprHint(); amountPadSync();
}

/* ═══════════ 二、日期快捷 ═══════════ */
function setTransDateOffset(n) {
    const d = new Date(); d.setDate(d.getDate() - n);
    $('edit-trans-date').value = formatLocal(d);
    syncDateLabels();
}

function pickTransDate() {
    const el = $('edit-trans-date');
    if (!el) return;
    if (el.showPicker) { try { el.showPicker(); return; } catch (_) {} }
    el.focus(); el.click();
}

function syncDateChips() {
    const box = $('trans-date-chips'), el = $('edit-trans-date');
    if (!box || !el) return;
    const v = el.value;
    let matched = false;
    box.querySelectorAll('button[data-off]').forEach(b => {
        const off = b.dataset.off;
        if (off === 'pick') return;
        const d = new Date(); d.setDate(d.getDate() - Number(off));
        const on = formatLocal(d) === v;
        b.classList.toggle('active', on);
        if (on) matched = true;
    });
    const pick = box.querySelector('button[data-off="pick"]');
    if (pick) pick.classList.toggle('active', !matched && !!v);
    const lab = $('trans-date-chip-pick');
    if (lab) lab.textContent = (!matched && v) ? v.slice(5).replace('-', '月') + '日' : '选日期';
}

/* ═══════════ 三、保存并再记一笔 ═══════════ */
function submitTransAndContinue() {
    commitTransAmount();
    _transKeepOpen = true;
    const form = $('edit-transaction-form');
    if (form.requestSubmit) form.requestSubmit(); else $('edit-trans-submit-btn').click();
    // 如果校验没通过（表单没有触发 submit），标记要复位，免得影响下一次普通“保存”
    setTimeout(() => { _transKeepOpen = false; }, 0);
}

/* ═══════════ 四、备注联想（只提示：不能点选、不会填入；可滑动） ═══════════ */
// 按“去掉预设商家名之后”的备注汇总（星巴克 拿铁 / 瑞幸 拿铁 都算“拿铁”），列表里显示的也是去掉商家名后的文字。
let _descMatches = [];
let _descCloseTimer = null;
let _descIndexCache = { key: '', list: [] };

function _buildDescIndex(type) {
    const key = type + '|' + transactions.length + '|' + _statsDataVersion + '|' + (merchants || []).join('\u0001');
    if (_descIndexCache.key === key) return _descIndexCache.list;
    const map = new Map();
    transactions.forEach(t => {
        if (t.isTransfer || t.items || t._isBaseline || t.ownerName !== currentUserName || t.type !== type) return;
        const d = stripMerchants((t.desc || '').trim()).trim();   // 去掉商家名；只剩商家名的备注不进建议
        if (!d) return;
        let e = map.get(d);
        if (!e) { e = { desc: d, count: 0, last: '', cats: {} }; map.set(d, e); }
        e.count++;
        if ((t.date || '') > e.last) e.last = t.date || '';
        if (t.category) e.cats[t.category] = (e.cats[t.category] || 0) + 1;
    });
    _descIndexCache = { key, list: [...map.values()] };
    return _descIndexCache.list;
}

function _bestCategoryOf(entry, type) {
    const valid = new Set(categories[type] || []);
    let best = '', n = 0;
    Object.entries(entry.cats).forEach(([c, k]) => { if (valid.has(c) && k > n) { best = c; n = k; } });
    return best;
}

function hideDescSuggest() {
    const ul = $('desc-suggest-list');
    if (ul) { ul.classList.remove('open'); ul.innerHTML = ''; }
    _descMatches = [];
}

function scheduleCloseDescSuggest() {
    clearTimeout(_descCloseTimer);
    _descCloseTimer = setTimeout(hideDescSuggest, 180);
}

function renderDescSuggest() {
    const ul = $('desc-suggest-list'), inp = $('edit-trans-desc');
    if (!ul || !inp) return;
    const q = stripMerchants(inp.value.trim()).trim();         // 输入的内容也先去掉商家名；只输入了商家名就不出建议
    if (!q || _inSplitMode || document.activeElement !== inp) { hideDescSuggest(); return; }
    const type = $('edit-trans-type').value || 'expense';
    const ql = q.toLowerCase();
    let list = _buildDescIndex(type).filter(e => e.desc.toLowerCase().includes(ql));
    if (list.length === 1 && list[0].desc === q) list = [];        // 已经输入完整的历史备注，不再提示
    list.sort((a, b) => {
        const pa = a.desc.toLowerCase().startsWith(ql) ? 0 : 1, pb = b.desc.toLowerCase().startsWith(ql) ? 0 : 1;
        return pa - pb || b.count - a.count || (b.last || '').localeCompare(a.last || '');
    });
    _descMatches = list.slice(0, 10);
    if (!_descMatches.length) { hideDescSuggest(); return; }
    ul.innerHTML = _descMatches.map(e => {
        const cat = _bestCategoryOf(e, type);
        return `<li><span class="ds-text">${_escHtml(e.desc)}</span>`
             + `<span class="ds-meta">${cat ? _escHtml(cat) + ' · ' : ''}${e.count}次</span></li>`;
    }).join('');
    ul.classList.add('open');
}

// 备注输入框：原有“相似备注推荐分类”提示 + 新的联想下拉；下拉出现时不再同时显示那条提示
function onTransDescInput() {
    updateDescHint('edit-trans-desc', 'edit-trans-desc-hint', 'edit-trans-type', 'edit-trans-category', 'edit-trans-account');
    renderDescSuggest();
    if (_descMatches.length) { const hint = $('edit-trans-desc-hint'); if (hint) hint.style.display = 'none'; }
}

/* ═══════════ 五、打开弹窗时的初始化 ═══════════ */
// mode: 'add' | 'edit' | 'view'
// 打开“编辑 / 查看转账”时（js/55 的 openEditTransfer 调用）：键盘从转出金额开始；已有金额，第一次按数字替换它
function transferPadInit(mode) {
    _trPadTarget = 'out';
    _padTempHidden = false;
    _padFresh = (mode === 'edit');
    _transKeepOpen = false;
}

function transFormUiInit(mode) {
    _trPadTarget = 'out';
    _padTempHidden = false;
    _padFresh = (mode === 'edit');                // 编辑已有交易：第一次按数字替换原金额
    _transKeepOpen = false;
    const again = $('edit-trans-save-again-btn');
    if (again) again.style.display = (mode === 'add') ? '' : 'none';
    hideDescSuggest();
    _updateExprHint();
    amountPadSync();
    syncDateChips();
}

document.addEventListener('DOMContentLoaded', () => {
    // 键盘按键（事件委托）。用 pointerdown 而不是 click：连续快速点按时更跟手，也避免 iOS 的 300ms 延迟/双击放大
    const kp = $('amount-keypad');
    if (kp) {
        let backTimer = null;
        const stopBackTimer = () => { clearTimeout(backTimer); backTimer = null; };
        kp.addEventListener('pointerdown', e => {
            const b = e.target.closest('button[data-k]');
            if (!b) return;
            e.preventDefault();
            if (kpKeyAction(b.dataset.k)) return;                      // 「再记 / 保存」
            amountPadPress(b.dataset.k);
            // 键盘没有 C 键：长按退格 0.5 秒清空金额
            if (b.dataset.k === 'back') { stopBackTimer(); backTimer = setTimeout(() => { amountPadPress('clear'); backTimer = null; }, 500); }
        });
        ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => kp.addEventListener(ev, stopBackTimer));
        kp.addEventListener('click', e => e.preventDefault());
    }
    // 备注联想只是提示：不能点选。点 / 摸列表时不要让备注输入框失焦（否则列表会被关掉），所以拦下 mousedown；
    // 注意不能拦 touchstart / pointerdown，那样会把手指滑动也吃掉，列表就没法滑了。
    const ul = $('desc-suggest-list');
    if (ul) ul.addEventListener('mousedown', e => { e.preventDefault(); clearTimeout(_descCloseTimer); });
    // 点了备注/标签/手续费等文本输入框（会弹系统键盘）时，临时收起数字键盘，免得和系统键盘叠在一起
    const isAmtId = id => id === 'edit-trans-amount' || id === 'edit-transfer-amount-out' || id === 'edit-transfer-amount-in';
    const isTextEl = t => !!t && ((t.tagName === 'INPUT' && (!t.type || t.type === 'text' || t.type === 'search')) || t.tagName === 'TEXTAREA');
    [$('edit-transaction-form'), $('edit-transfer-form')].forEach(form => {
        if (!form) return;
        form.addEventListener('focusin', e => {
            const t = e.target;
            if (!t || isAmtId(t.id)) return;
            if (isTextEl(t)) { _padTempHidden = true; amountPadSync(); }
        });
        // 备注 / 标签 / 手续费输入完（失焦）后，数字键盘自动回来（不用再点一下金额区）
        form.addEventListener('focusout', () => setTimeout(() => {
            if (!_padTempHidden) return;
            const a = document.activeElement;
            if (a && form.contains(a) && !isAmtId(a.id) && isTextEl(a)) return;
            _padTempHidden = false;
            amountPadSync();
        }, 80));
    });
    // 转账：点“转账金额 / 转入金额”那一块 = 让键盘填那一个框（并显示键盘）；换了框，第一次按数字会替换里面已有的数
    const pickTransferTarget = t => {
        if (t === 'in' && !_transferCross()) t = 'out';
        const changed = _trPadTarget !== t;
        _trPadTarget = t;
        if (changed) { const el = _amtEl(); _padFresh = !!(el && el.value !== ''); }
        amountPadShow();
        _updateExprHint();
    };
    const outRow = $('transfer-out-row'), inRow = $('transfer-in-wrap');
    if (outRow) outRow.addEventListener('click', e => { if (!e.target.closest('a')) pickTransferTarget('out'); });
    if (inRow) inRow.addEventListener('click', e => { if (!e.target.closest('a')) pickTransferTarget('in'); });
});
