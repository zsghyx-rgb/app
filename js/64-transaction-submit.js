// @file js/64-transaction-submit.js
// 编辑交易表单与转账表单的 submit 处理(保存逻辑)。

$('editTransactionModal').addEventListener('hidden.bs.modal', onSubModalHide);

// ───────── 保存前的“可能记错”提示 ─────────
// 两类提示合并成一个确认框：①保存后余额为负（非负债账户）；②疑似重复（同账户、同金额、前后 DUP_WINDOW_DAYS 天内）。
// 只提示、不拦截：用户点“仍要保存”就照常保存。
const DUP_WINDOW_DAYS = 3;

// 两个 YYYY-MM-DD 相差几天（按 UTC 零点算整天，不受夏令时影响）；解析不了返回 Infinity
function _dayDiff(a, b) {
    const pa = String(a).split('-').map(Number), pb = String(b).split('-').map(Number);
    const ta = Date.UTC(pa[0], pa[1] - 1, pa[2]), tb = Date.UTC(pb[0], pb[1] - 1, pb[2]);
    return (isNaN(ta) || isNaN(tb)) ? Infinity : Math.abs(Math.round((ta - tb) / 86400000));
}
function _sameAmount(a, b) { return Math.abs(parseFloat(a) - parseFloat(b)) < 0.005; }

// 同账户、同金额（含正负号）、日期相差 ≤ DUP_WINDOW_DAYS 的已有记录，最近的排前面。
// opts: { accountId, amount, date, excludeIds, transfer: null | { relatedAccountId } }
// 普通记录只和普通记录比、转账只和同一对账户的转账比；转账手续费记录不参与。
function findSuspectedDuplicates(opts) {
    const ex = (opts.excludeIds || []).map(String);
    return transactions.filter(t => {
        if (ex.includes(String(t.id))) return false;
        if (t.accountId != opts.accountId) return false;
        if (t.transferFeeFor != null) return false;
        if (!!t.isTransfer !== !!opts.transfer) return false;
        if (opts.transfer && t.relatedAccountId != opts.transfer.relatedAccountId) return false;
        if (!_sameAmount(t.amount, opts.amount)) return false;
        return _dayDiff(t.date, opts.date) <= DUP_WINDOW_DAYS;
    }).sort((a, b) => _dayDiff(a.date, opts.date) - _dayDiff(b.date, opts.date));
}

// 保存后该账户的余额是否会变成负数。负债账户本来就可以为负，不提示；
// 只在“这次保存让余额变得更低”时才提示（账户本来就是负的、这笔是收入或只改了备注，都不打扰）。
// delta：这次保存对该账户余额的净影响；excludeIds：编辑时要先扣掉的旧记录。
function negativeBalanceAfter(accountId, delta, excludeIds) {
    const acc = accounts.find(a => a.id == accountId);
    if (!acc || acc.accountType === 'Liability') return null;
    const ex = (excludeIds || []).map(String);
    const before = calculateBalance(accountId);
    let after = parseFloat(acc.initialBalance);
    transactions.forEach(t => { if (t.accountId == accountId && !ex.includes(String(t.id))) after += parseFloat(t.amount); });
    after = roundMoney(after + delta);
    return (after < 0 && after < before) ? { acc, before, after } : null;
}

// 汇总这次保存的提示文案；没有可疑之处返回 []
// o: { accountId, delta, amount, date, excludeIds, checkDup, transfer }
function collectSaveWarnings(o) {
    const out = [];
    const neg = negativeBalanceAfter(o.accountId, o.delta, o.excludeIds);
    if (neg) {
        const sym = CURRENCY_SYMBOLS[neg.acc.currency] || neg.acc.currency || '';
        out.push(`「${neg.acc.name}」保存后余额为 ${formatMoney(neg.after, sym)}，是不是选错了账户？`);
    }
    if (o.checkDup) {
        const dups = findSuspectedDuplicates({ accountId: o.accountId, amount: o.amount, date: o.date, excludeIds: o.excludeIds, transfer: o.transfer || null });
        if (dups.length) {
            const d = dups[0];
            const label = d.isTransfer ? '转账' : (d.desc || d.category || '');
            out.push(`疑似重复：同账户 ${DUP_WINDOW_DAYS} 天内已有金额相同的记录（${d.date}${label ? ' · ' + label : ''}）${dups.length > 1 ? `，共 ${dups.length} 笔` : ''}。`);
        }
    }
    return out;
}

// 有提示就弹一次确认；返回 true = 继续保存
async function confirmSaveWarnings(warnings) {
    if (!warnings.length) return true;
    return uiConfirm(warnings.join('\n\n') + '\n\n仍要保存？', { title: '请确认', okText: '仍要保存', cancelText: '返回修改' });
}

$('edit-transaction-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const keepOpen = _transKeepOpen;      // “保存并再记”：保存后窗口不关
    _transKeepOpen = false;
    commitTransAmount();                  // 金额框里如果是算式 (12+8.5)，先算成数字
    const mode = $('edit-trans-mode').value;
    if (mode === 'view') return; // 只读模式不保存
    const date = $('edit-trans-date').value;
    const type = $('edit-trans-type').value;
    const accountId = $('edit-trans-account').value;
    const attachmentId = $('edit-trans-attachment-id')?.value || '';

    // 取分录（内联多笔）
    let itemsData = getInlineItems();
    // 拆分模式下如果 getInlineItems 返回 null，说明验证未通过（alert已弹），直接停止
    if (_inSplitMode && itemsData === null) return;

    // 只剩一条有效分录：先确认，再按单笔保存（否则“拆分至少两条”会把用户困死在拆分模式里）
    if (itemsData && itemsData.length === 1) {
        const ok = await uiConfirm('当前只有一条有效分录，是否按单笔交易保存？', {
            okText: '按单笔保存', cancelText: '返回补充'
        });
        if (!ok) return;
        convertSplitToSingle(itemsData[0]);
        itemsData = null;
    }

    // 拆分交易的标签/备注由各分录自己保存，不再写一份到顶层；
    // 否则导出 CSV 时，没填标签的分录会继承整笔标签，和应用内显示不一致
    const tags = itemsData ? '' : $('edit-trans-tags').value;
    const desc = itemsData ? '' : $('edit-trans-desc').value;

    let category, finalAmount;
    if (itemsData) {
        finalAmount = roundMoney(itemsData.reduce((s, it) => s + it.amount, 0));
        category = itemsData[0].category;
    } else {
        $('edit-trans-category').removeAttribute('disabled');
        category = $('edit-trans-category').value;
        const amount = parseFloat($('edit-trans-amount').value);
        if (isNaN(amount) || amount <= 0) { uiAlert('请输入有效金额'); return; }
        finalAmount = roundMoney(type === 'expense' ? -Math.abs(amount) : Math.abs(amount));
    }

    // 保存前的“可能记错”提示：新增总是检查；编辑只在账户 / 金额 / 日期变了时才查重（只改备注不打扰）
    {
        const oldT = mode === 'add' ? null : transactions.find(x => x.id === parseFloat($('edit-trans-id').value));
        if (mode === 'add' || oldT) {
            const changed = !oldT || oldT.accountId != accountId || oldT.date !== date || !_sameAmount(oldT.amount, finalAmount);
            const warns = collectSaveWarnings({
                accountId, delta: finalAmount, amount: finalAmount, date,
                excludeIds: oldT ? [oldT.id] : [], checkDup: changed, transfer: null
            });
            if (warns.length && !(await confirmSaveWarnings(warns))) return;
        }
    }

    if (mode === 'add') {
        // 只有单笔才记住分类，多笔不记
        if (!itemsData) _lastTransPrefs = { type, accountId, category };
        else _lastTransPrefs = { type, accountId, category: _lastTransPrefs.category };
        transactions.unshift({
            id: Date.now() + Math.random(), date, type, accountId,
            amount: finalAmount, category, tags, desc,
            ...(itemsData ? { items: itemsData } : {}),
            ...(attachmentId ? { attachmentId } : {}),
            ownerName: currentUserName, isTransfer: false, updatedAt: Date.now()
        });
        saveUserData(); triggerAutoSave(); loadAllData(); filterUserData();
        displayedTransactionCount = 100; renderAllTransactions(); renderAccounts();
        // renderAccounts()->updateSelectOptions() resets dropdowns, manually restore
        $('edit-trans-account').value = accountId; accSelectSync('edit-trans-account');
        const catEl = $('edit-trans-category');
        if (catEl && !itemsData) {
            const opt = [...catEl.options].find(o => o.value === category);
            if (opt) catEl.value = category;
        }
        catGridSync('edit-trans-category', 'cat-grid-edit-trans-category');
        if (currentDetailAccountId) refreshDetailContent(currentDetailAccountId);
        resetInlineItems();
        $('edit-trans-tags').value = '';
        $('edit-trans-desc').value = '';
        const hintEl = $('edit-trans-desc-hint');
        if (hintEl) hintEl.style.display = 'none';
        hideDescSuggest();
        resetAttachmentUI();
        if (verboseToast) showToast(keepOpen ? '已添加，继续记下一笔' : '已添加', 'success', 1500);
        if ($('view-stats').classList.contains('active-view')) renderStats();
        if (keepOpen) {
            amountPadReset();             // 金额清空，账户/日期/分类保留，数字键盘回到可用状态
        } else {
            bootstrap.Modal.getInstance($('editTransactionModal')).hide();   // 普通“保存”：保存后关闭
            maybeReturnToDetail();
        }
    } else {
        const id = parseFloat($('edit-trans-id').value);
        const t = transactions.find(x => x.id === id);
        if (t) {
            t.date = date; t.type = type; t.accountId = accountId;
            t.category = category; t.amount = finalAmount; t.tags = tags; t.desc = desc;
            if (itemsData) t.items = itemsData; else delete t.items;
            if (attachmentId) t.attachmentId = attachmentId; else delete t.attachmentId;
            t.updatedAt = Date.now();
            saveUserData(); triggerAutoSave(); filterUserData();
            displayedTransactionCount = 100;
            renderAllTransactions(); renderAccounts();
            if ($('view-stats').classList.contains('active-view')) renderStats();
            showToast('交易已更新', 'success', 2000);
            bootstrap.Modal.getInstance($('editTransactionModal')).hide();
            maybeReturnToDetail();
        }
    }
});

$('edit-transfer-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    commitTransAmount();                       // 金额框里如果是算式 (12+8.5)，先算成数字
    const keepOpenReq = _transKeepOpen;        // 键盘里的“再记”：保存后窗口不关
    _transKeepOpen = false;
    const mode = $('edit-transfer-mode').value;
    const newDate = $('edit-transfer-date').value;
    const newFromId = $('edit-transfer-from').value;
    const newToId = $('edit-transfer-to').value;
    const newAmtOut = parseFloat($('edit-transfer-amount-out').value);
    const newDesc = $('edit-transfer-desc').value;
    const newFee = _transferFeeValue();     // 0 = 无手续费；NaN = 输入无效

    if (newFromId === newToId) { uiAlert('转出账户和转入账户不能相同'); return; }

    const accFrom = accounts.find(a => a.id == newFromId);
    const accTo = accounts.find(a => a.id == newToId);
    if (!accFrom || !accTo) { uiAlert('账户不存在'); return; }
    // 同币种时转入金额一定等于转出金额（转入框是隐藏的）；跨币种才读转入框
    const newAmtIn = accFrom.currency === accTo.currency ? newAmtOut : parseFloat($('edit-transfer-amount-in').value);
    if (isNaN(newAmtOut) || isNaN(newAmtIn) || newAmtOut <= 0 || newAmtIn <= 0) { uiAlert('请输入有效的转账金额'); return; }
    if (isNaN(newFee)) { uiAlert('手续费金额无效（没有手续费请留空）'); return; }

    // 保存前的“可能记错”提示：转出账户余额会不会变负（含手续费）、是否和已有转账重复
    {
        const tOutPre = mode === 'add' ? null : (transactions.find(x => x.id === parseFloat($('edit-transfer-id').value)) || null);
        if (mode === 'add' || (tOutPre && tOutPre.isTransfer)) {
            const feeRec = tOutPre ? getTransferFeeRecord(tOutPre) : null;
            const unchanged = !!tOutPre && tOutPre.date === newDate && tOutPre.accountId == newFromId
                && tOutPre.relatedAccountId == newToId && _sameAmount(tOutPre.amount, -newAmtOut);
            const warns = collectSaveWarnings({
                accountId: newFromId, delta: -(newAmtOut + newFee), amount: -newAmtOut, date: newDate,
                excludeIds: [tOutPre && tOutPre.id, feeRec && feeRec.id].filter(x => x != null),
                checkDup: !unchanged, transfer: { relatedAccountId: newToId }
            });
            if (warns.length && !(await confirmSaveWarnings(warns))) return;
        }
    }

    if (mode === 'add') {
        const uniqueId = Date.now() + Math.random();
        transactions.unshift({
            id: uniqueId, date: newDate, type: 'expense', accountId: newFromId,
            amount: -Math.abs(newAmtOut), category: '',
            desc: newDesc, ownerName: currentUserName,
            isTransfer: true, relatedAccountId: newToId, transferPairId: uniqueId, updatedAt: Date.now()
        });
        transactions.unshift({
            id: uniqueId + 0.1, date: newDate, type: 'income', accountId: newToId,
            amount: Math.abs(newAmtIn), category: '',
            desc: newDesc, ownerName: accTo.ownerName,
            isTransfer: true, relatedAccountId: newFromId, transferPairId: uniqueId, updatedAt: Date.now()
        });
        if (newFee > 0) applyTransferFee(transactions.find(x => x.id === uniqueId), newFee, newDate, newFromId, newDesc);
        saveUserData(); triggerAutoSave(); loadAllData(); filterUserData();
        displayedTransactionCount = 100; renderAllTransactions(); renderAccounts();
        // 若在账户详情页，只刷新内容（不触发switchTab，保持modal开着）
        if (currentDetailAccountId) refreshDetailContent(currentDetailAccountId);
        // 数字键盘模式：和支出 / 收入一致——“保存”保存后关闭窗口，“再记”保存后留着；系统键盘模式保持原来的行为（保存后留着）
        const stayOpen = _padMode !== 'pad' || keepOpenReq;
        if ($('view-stats').classList.contains('active-view')) renderStats();
        if (!stayOpen) {
            if (verboseToast) showToast('已添加', 'success', 1500);
            bootstrap.Modal.getInstance($('editTransactionModal')).hide();
            maybeReturnToDetail();
            return;
        }
        // 保持模态窗打开，清空金额/备注，不聚焦
        $('edit-transfer-amount-out').value = '';
        $('edit-transfer-amount-in').value = '';
        $('edit-transfer-desc').value = '';
        resetTransferFeeUI();
        amountPadReset();             // 键盘回到可用状态，下一笔从转出金额开始
        if (verboseToast) showToast(keepOpenReq ? '已添加，继续记下一笔' : '已添加', 'success', 1500);
    } else {
        const id = parseFloat($('edit-transfer-id').value);
        const tOut = transactions.find(x => x.id === id);
        if (!tOut || !tOut.isTransfer) { uiAlert('找不到转账记录'); return; }

        const tIn = resolveTransferPair(tOut).tIn;
        if (!tIn) { uiAlert('找不到配对的转账记录（可能已被删除），请关闭后重新打开这笔转账'); return; }

        tOut.date = newDate; tOut.accountId = newFromId; tOut.relatedAccountId = newToId;
        tOut.amount = -Math.abs(newAmtOut); tOut.desc = newDesc;
        tOut.updatedAt = Date.now();
        tIn.date = newDate; tIn.accountId = newToId; tIn.relatedAccountId = newFromId;
        tIn.amount = Math.abs(newAmtIn); tIn.desc = newDesc;
        tIn.ownerName = accTo.ownerName;
        tIn.updatedAt = Date.now();
        applyTransferFee(tOut, newFee, newDate, newFromId, newDesc);

        saveUserData(); triggerAutoSave(); filterUserData();
        displayedTransactionCount = 100;
        renderAllTransactions(); renderAccounts();
        if ($('view-stats').classList.contains('active-view')) renderStats();
        showToast('转账已更新', 'success', 2000);
        bootstrap.Modal.getInstance($('editTransactionModal')).hide();
        maybeReturnToDetail();
    }
});
