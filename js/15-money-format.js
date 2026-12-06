// @file js/15-money-format.js
// 币种换算与金额格式化(formatLocal / convertAmt / toRmb / formatNumber / formatMoney / formatAmount)。

/**
 * 将 Date 对象格式化为本地日期字符串 YYYY-MM-DD
 */
function formatLocal(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * 将金额从账户货币转换为统计显示货币
 */
function convertAmt(amt, accCurrency) {
    // Convert amount from accCurrency to currentStatsFilter.currency
    const targetCurrency = currentStatsFilter.currency;
    if (accCurrency === targetCurrency) return amt;
    // Convert to RMB first
    let inRmb = amt;
    if (accCurrency !== 'RMB') {
        const r = exchangeRates[`${accCurrency}_RMB`];
        inRmb = r ? amt * r : amt;
    }
    // Then convert to target
    if (targetCurrency === 'RMB') return inRmb;
    const toRate = exchangeRates[`${targetCurrency}_RMB`];
    return toRate ? inRmb / toRate : inRmb;
}

/**
 * 将任意货币金额转换为人民币（用于净资产统计）
 */
function toRmb(amt, currency) {
    if (currency === 'RMB') return amt;
    const r = exchangeRates[`${currency}_RMB`];
    return r ? amt * r : amt;
}

/**
 * 数字格式：固定 "." 为小数点、"," 为千分位，不跟随系统地区（不用 toLocaleString / Intl）。
 * 负数写成 "-1,234.00"；四舍五入后为 0 的负数不带负号。
 */
function formatNumber(n, decimals) {
    const d = decimals == null ? 2 : decimals;
    const v = Number(n);
    if (!isFinite(v)) return (0).toFixed(d);
    const fixed = Math.abs(v).toFixed(d);
    const parts = fixed.split('.');
    const grouped = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const neg = v < 0 && Number(fixed) !== 0;
    return (neg ? '-' : '') + grouped + (parts.length > 1 ? '.' + parts[1] : '');
}

/**
 * 带币种符号的金额：负号放在符号前面（-¥3,257.00）。
 */
function formatMoney(amt, sym) {
    const s = formatNumber(amt, 2);
    return s.charAt(0) === '-' ? '-' + (sym || '') + s.slice(1) : (sym || '') + s;
}

/**
 * 格式化金额（带千分位；符号由调用方拼接，负数需要符号时用 formatMoney）
 */
function formatAmount(amt, currency) {
    return formatNumber(amt, 2);
}
