// ==UserScript==
// @name         工作平台统一自动登录
// @namespace    miuyi.work.autologin
// @version      6.5.1
// @description  四平台统一多账号自动登录/切换账号，云程平台验证码自动识别，内置设置中心、可调延迟与严格登录页指纹防误填
//
// ==================== AutoTable PMS ====================
// @match        http://115.190.74.246/*
// @match        https://115.190.74.246/*
//
// ==================== 流向管理平台 ====================
// @match        http://118.190.18.139/*
// @match        https://118.190.18.139/*
//
// ==================== 英佰达流向管理平台 ====================
// @match        http://47.104.81.198/*
// @match        https://47.104.81.198/*
//
// ==================== 云程数据采集处理平台 ====================
// @match        https://dps-ddi-prod.yuncheng-group.com/*
//
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      read.miuyi.xyz
// @run-at       document-idle
//
// @updateURL    https://raw.githubusercontent.com/Mr-MiuYi1/T-Scripts-C-of-U/main/unified‑work‑platform‑autologin/工作平台统一自动登录.meta.js
// @downloadURL  https://raw.githubusercontent.com/Mr-MiuYi1/T-Scripts-C-of-U/main/unified‑work‑platform‑autologin/工作平台统一自动登录.user.js
//
// ==/UserScript==

/*
 * ============================================================
 * 工作平台统一自动登录脚本
 * ============================================================
 *
 * 功能说明：
 * 本脚本用于统一处理多个内部工作平台的自动登录流程，
 * 减少重复输入账号、密码和手动点击登录按钮的操作。
 *
 * 当前支持平台：
 * 1. AutoTable PMS
 * 2. 流向管理平台
 * 3. 英佰达流向管理平台
 * 4. 云程数据采集处理平台（DPS）
 *
 * 主要功能：
 * - 支持不同平台分别保存登录账号和密码
 * - 支持单个平台保存多个账号并快速切换
 * - 自动识别真实登录界面并填写账号、密码
 * - 自动点击登录按钮
 * - 支持登录延迟、重试间隔等参数自定义
 * - 提供统一的“账号与自动登录设置”管理界面
 * - 支持登录后切换账号，并自动退出当前账号重新登录
 *
 * 云程数据采集处理平台（DPS）：
 * - 仅在 /login 登录页面启用自动登录逻辑
 * - 业务页面不会扫描、修改或聚焦账号/密码输入框
 * - 自动填写账号和密码
 * - 验证码由用户手动输入
 * - 验证码输入满 4 位后自动点击“登录”
 * - 对验证码输入、页面重渲染及登录按钮状态变化做兼容处理
 *
 * 安全设计：
 * - 不同平台的账号数据相互独立
 * - 严格限制自动登录触发范围，避免误操作业务页面中的
 *   密码框、API Key、密钥等敏感输入框
 * - AutoTable 与 DPS 均采用登录页面限定机制
 *
 * 使用方式：
 * 1. 安装脚本后进入对应工作平台
 * 2. 打开油猴菜单 →「账号与自动登录设置」
 * 3. 添加需要使用的账号和密码
 * 4. 开启自动登录
 * 5. 后续进入登录页面时脚本会自动完成登录流程
 *
 * 注意：
 * - 验证码不会被脚本识别或破解，仅负责监听用户输入完成后的登录操作
 * - 页面结构发生较大变化后，部分平台的自动登录选择器可能需要重新适配
 * - 建议仅在个人可信设备中保存工作账号密码
 *
 * Author: MiuYi
 * ============================================================
 */

(function () {
    'use strict';

    const VERSION = '6.5.1';
    const CHECK_INTERVAL = 2500;

    // 登录延迟默认值。可在“⚙ 设置中心 → 高级设置”里修改，无需再编辑源码。
    const DEFAULT_SETTINGS = {
        usernameToPasswordDelay: 250,
        passwordToSubmitDelay: 250,
        captchaSubmitDelay: 160,
        loginCooldown: 7000,
        dpsEnterCooldown: 3000,
        // 云程平台验证码自动识别（OCR 接口）
        ocrEnabled: true,
        ocrApiUrl: 'https://read.miuyi.xyz/v1/images/recognize',
        ocrApiKey: '',
        ocrTimeout: 30000,
        ocrMaxRetries: 3
    };

    const SYSTEMS = [
        {
            id: 'autotable',
            name: 'AutoTable PMS',
            hostname: '115.190.74.246',
            type: 'standard',
            // AutoTable 内部页面也存在 type="password" 的 API Key 输入框。
            // 只有真正位于 /login 时才允许自动登录逻辑接触输入框。
            loginPathRegex: /^\/login\/?$/i,
            usernameSelectors: [
                'input[placeholder*="账号"]',
                'input[placeholder*="帐号"]',
                'input[name="username"]',
                'input[name="account"]',
                'input[type="text"]'
            ],
            passwordSelectors: [
                'input[placeholder*="密码"]',
                'input[name="password"]',
                'input[type="password"]'
            ],
            loginTexts: ['进入工作台', '立即登录', '登录', '登陆']
        },
        {
            id: 'flow_118',
            name: '流向管理平台',
            hostname: '118.190.18.139',
            port: '8090',
            type: 'fineui',
            windowId: 'Window1',
            usernameId: 'Window1_SimpleForm1_tbxUserName-inputEl',
            passwordId: 'Window1_SimpleForm1_tbxPassword-inputEl',
            submitId: 'Window1_ctl00_btnSubmit'
        },
        {
            id: 'flow_47',
            name: '英佰达流向管理平台',
            hostname: '47.104.81.198',
            port: '8090',
            type: 'fineui',
            windowId: 'Window1',
            usernameId: 'Window1_SimpleForm1_tbxUserName-inputEl',
            passwordId: 'Window1_SimpleForm1_tbxPassword-inputEl',
            submitId: 'Window1_ctl00_btnSubmit'
        },
        {
            id: 'dps',
            name: '云程数据采集处理平台',
            hostname: 'dps-ddi-prod.yuncheng-group.com',
            type: 'dps',
            // 云程平台只允许在精确 /login 页面运行自动登录逻辑。
            loginPathRegex: /^\/login\/?$/i
        }
    ];

    const currentSystem = SYSTEMS.find(system => {
        if (system.hostname !== location.hostname) return false;
        if (system.port && system.port !== location.port) return false;
        return true;
    });

    if (!currentSystem) return;

    let loggingIn = false;
    let lastAttempt = 0;
    let mutationTimer = null;
    let dpsEnterClickedAt = 0;
    let dpsSubmitTimer = null;
    let dpsLastSubmitTime = 0;
    let dpsOcrInProgress = false;
    let dpsOcrLastSrc = '';
    let dpsOcrFilledText = null;
    let dpsOcrAttempts = 0;
    let dpsAutoSubmitGuardUntil = 0;
    let dpsOcrKeyWarned = false;

    const log = (...args) => console.log(`[统一自动登录 V${VERSION}]`, ...args);
    const warn = (...args) => console.warn(`[统一自动登录 V${VERSION}]`, ...args);

    // =============================================================
    // 存储：沿用 V5 的 Key，直接覆盖旧脚本不会丢账号
    // =============================================================

    const accountsKey = () => `UAL_${currentSystem.id}_accounts`;
    const activeAccountKey = () => `UAL_${currentSystem.id}_active`;
    const enabledKey = () => `UAL_${currentSystem.id}_enabled`;
    const settingsKey = () => `UAL_${currentSystem.id}_settings`;

    function getSettings() {
        const stored = GM_getValue(settingsKey(), {});
        const value = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
        return { ...DEFAULT_SETTINGS, ...value };
    }

    function saveSettings(patch) {
        const current = getSettings();
        GM_setValue(settingsKey(), { ...current, ...patch });
    }

    function resetSettings() {
        GM_deleteValue(settingsKey());
    }

    function normalizeDelay(value, fallback) {
        const number = Number(value);
        if (!Number.isFinite(number)) return fallback;
        return Math.max(0, Math.min(60000, Math.round(number)));
    }

    function normalizeOcrTimeout(value, fallback) {
        const number = Number(value);
        if (!Number.isFinite(number)) return fallback;
        return Math.max(5000, Math.min(60000, Math.round(number)));
    }

    function getAccounts() {
        const value = GM_getValue(accountsKey(), []);
        return Array.isArray(value) ? value : [];
    }

    function saveAccounts(accounts) {
        GM_setValue(accountsKey(), accounts);
    }

    function getActiveAccountIndex() {
        const accounts = getAccounts();
        if (!accounts.length) return -1;

        let index = Number(GM_getValue(activeAccountKey(), 0));
        if (!Number.isInteger(index) || index < 0 || index >= accounts.length) {
            index = 0;
            GM_setValue(activeAccountKey(), 0);
        }
        return index;
    }

    function getActiveAccount() {
        const accounts = getAccounts();
        const index = getActiveAccountIndex();
        return index >= 0 ? accounts[index] || null : null;
    }

    function isEnabled() {
        return GM_getValue(enabledKey(), true);
    }

    function migrateLegacyAccount() {
        if (getAccounts().length) return;

        const oldUsernameKey = `UAL_${currentSystem.id}_username`;
        const oldPasswordKey = `UAL_${currentSystem.id}_password`;
        const username = GM_getValue(oldUsernameKey, '');
        const password = GM_getValue(oldPasswordKey, '');

        if (!username || !password) return;

        saveAccounts([{ name: '默认账号', username, password }]);
        GM_setValue(activeAccountKey(), 0);
        GM_deleteValue(oldUsernameKey);
        GM_deleteValue(oldPasswordKey);
        log('已迁移旧版单账号数据');
    }

    function resetLoginState() {
        loggingIn = false;
        lastAttempt = 0;
        dpsEnterClickedAt = 0;
        dpsOcrInProgress = false;
        dpsOcrLastSrc = '';
        dpsOcrFilledText = null;
        dpsOcrAttempts = 0;
        dpsAutoSubmitGuardUntil = 0;
        dpsOcrKeyWarned = false;
    }

    // =============================================================
    // 基础 DOM 工具
    // =============================================================

    function isVisible(element) {
        if (!element) return false;
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function findVisibleBySelectors(selectors) {
        for (const selector of selectors) {
            let elements = [];
            try {
                elements = document.querySelectorAll(selector);
            } catch (_) {
                continue;
            }
            for (const element of elements) {
                if (isVisible(element)) return element;
            }
        }
        return null;
    }

    function normalizeText(value) {
        return String(value || '').replace(/\s+/g, '').trim();
    }

    function findButtonByTexts(texts, root = document) {
        const targets = texts.map(normalizeText);
        const elements = root.querySelectorAll(
            'button,a,[role="button"],input[type="button"],input[type="submit"],[role="menuitem"],li'
        );

        for (const element of elements) {
            if (!isVisible(element)) continue;
            const text = normalizeText(element.innerText || element.textContent || element.value);
            if (targets.some(target => text === target || text.includes(target))) return element;
        }
        return null;
    }

    function setInputValue(input, value, keepFocus = false) {
        if (!input) return;
        input.focus();

        const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        if (descriptor?.set) descriptor.set.call(input, value);
        else input.value = value;

        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));

        if (!keepFocus) input.blur();
    }

    function clickElement(element) {
        if (!element) return false;
        try {
            element.focus?.();
            element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
            element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
            element.click();
            return true;
        } catch (error) {
            warn('点击元素失败', error);
            return false;
        }
    }

    function poll(fn, { interval = 100, timeout = 2500 } = {}) {
        return new Promise(resolve => {
            const started = Date.now();
            const timer = setInterval(() => {
                let result = null;
                try { result = fn(); } catch (_) {}
                if (result) {
                    clearInterval(timer);
                    resolve(result);
                    return;
                }
                if (Date.now() - started >= timeout) {
                    clearInterval(timer);
                    resolve(null);
                }
            }, interval);
        });
    }

    // =============================================================
    // 提示 UI
    // =============================================================

    function toast(message, duration = 2400) {
        document.getElementById('UAL_V6_TOAST')?.remove();
        const el = document.createElement('div');
        el.id = 'UAL_V6_TOAST';
        el.textContent = message;
        Object.assign(el.style, {
            position: 'fixed',
            right: '22px',
            bottom: '22px',
            zIndex: '2147483647',
            padding: '11px 16px',
            maxWidth: '360px',
            background: 'rgba(17,24,39,.95)',
            color: '#fff',
            borderRadius: '9px',
            boxShadow: '0 10px 32px rgba(0,0,0,.25)',
            font: '13px/1.5 "Microsoft YaHei",Arial,sans-serif'
        });
        document.body.appendChild(el);
        setTimeout(() => el.remove(), duration);
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    // =============================================================
    // 多账号管理
    // =============================================================

    function addAccount() {
        const accounts = getAccounts();
        const oldAccount = getActiveAccount();

        let name = prompt(`【${currentSystem.name}】\n\n请输入账号名称（例如：工作账号 / 管理员）：`);
        if (name === null) return;
        name = name.trim();
        if (!name) return alert('账号名称不能为空。');

        let username = prompt(`请输入【${name}】的登录账号：`);
        if (username === null) return;
        username = username.trim();
        if (!username) return alert('登录账号不能为空。');

        const password = prompt(`请输入【${name}】的登录密码：`);
        if (password === null) return;
        if (!password) return alert('密码不能为空。');

        const account = { name, username, password };
        accounts.push(account);
        saveAccounts(accounts);
        GM_setValue(activeAccountKey(), accounts.length - 1);
        resetLoginState();

        toast(`已添加并选中：${name}`);

        // 如果本来已经登录，添加的新账号也直接尝试切过去。
        if (oldAccount && !isCurrentLoginUIVisible()) switchAndRelogin(oldAccount, account);
        else setTimeout(checkLogin, 200);
    }

    function editCurrentAccount() {
        const accounts = getAccounts();
        const index = getActiveAccountIndex();
        if (index < 0 || !accounts[index]) return alert('当前没有保存账号。');

        const old = accounts[index];
        let name = prompt('账号名称：', old.name);
        if (name === null) return;
        name = name.trim();
        if (!name) return alert('账号名称不能为空。');

        let username = prompt('登录账号：', old.username);
        if (username === null) return;
        username = username.trim();
        if (!username) return alert('登录账号不能为空。');

        const password = prompt('请输入新密码；不修改密码请留空或点取消：');
        accounts[index] = {
            name,
            username,
            password: password ? password : old.password
        };
        saveAccounts(accounts);
        resetLoginState();
        toast('当前账号已更新');
        setTimeout(checkLogin, 200);
    }

    function deleteCurrentAccount() {
        const accounts = getAccounts();
        const index = getActiveAccountIndex();
        if (index < 0 || !accounts[index]) return alert('当前没有保存账号。');

        const account = accounts[index];
        if (!confirm(`确定删除【${account.name}】(${account.username}) 吗？`)) return;

        accounts.splice(index, 1);
        saveAccounts(accounts);
        if (accounts.length) GM_setValue(activeAccountKey(), Math.min(index, accounts.length - 1));
        else GM_deleteValue(activeAccountKey());
        resetLoginState();
        toast('账号已删除');
    }

    function clearAllAccounts() {
        const accounts = getAccounts();
        if (!accounts.length) return alert('当前系统没有保存账号。');
        if (!confirm(`确定清除【${currentSystem.name}】保存的全部 ${accounts.length} 个账号吗？`)) return;
        GM_deleteValue(accountsKey());
        GM_deleteValue(activeAccountKey());
        resetLoginState();
        toast('当前系统全部账号已清除');
    }

    function showCurrentAccount() {
        const account = getActiveAccount();
        if (!account) {
            if (confirm(`【${currentSystem.name}】尚未保存账号，是否现在添加？`)) addAccount();
            return;
        }
        alert(
            `当前系统：${currentSystem.name}\n` +
            `当前账号：${account.name}\n` +
            `登录名：${account.username}\n` +
            `已保存账号：${getAccounts().length} 个\n` +
            `自动登录：${isEnabled() ? '开启' : '关闭'}`
        );
    }

    function toggleEnabled() {
        const enabled = !isEnabled();
        GM_setValue(enabledKey(), enabled);
        resetLoginState();
        toast(`自动登录已${enabled ? '开启' : '关闭'}`);
        if (enabled) setTimeout(checkLogin, 200);
    }

    function switchAccount() {
        const accounts = getAccounts();
        if (!accounts.length) return addAccount();

        document.getElementById('UAL_V6_SWITCHER')?.remove();
        const currentIndex = getActiveAccountIndex();

        const overlay = document.createElement('div');
        overlay.id = 'UAL_V6_SWITCHER';
        Object.assign(overlay.style, {
            position: 'fixed', inset: '0', zIndex: '2147483647',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(0,0,0,.42)', backdropFilter: 'blur(3px)',
            fontFamily: '"Microsoft YaHei",Arial,sans-serif'
        });

        const dialog = document.createElement('div');
        Object.assign(dialog.style, {
            width: '440px', maxWidth: 'calc(100vw - 32px)', maxHeight: '72vh',
            background: '#fff', color: '#111827', borderRadius: '14px', overflow: 'hidden',
            boxShadow: '0 20px 65px rgba(0,0,0,.30)'
        });

        const header = document.createElement('div');
        Object.assign(header.style, {
            padding: '17px 18px 14px', borderBottom: '1px solid #e5e7eb',
            display: 'flex', justifyContent: 'space-between', alignItems: 'center'
        });
        header.innerHTML = `
            <div>
                <div style="font-size:17px;font-weight:650">切换登录账号</div>
                <div style="margin-top:4px;font-size:12px;color:#9ca3af">${escapeHtml(currentSystem.name)}</div>
            </div>`;

        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = '×';
        Object.assign(close.style, {
            border: '0', background: 'transparent', color: '#6b7280', cursor: 'pointer',
            fontSize: '26px', width: '34px', height: '34px', borderRadius: '8px'
        });
        close.onclick = () => overlay.remove();
        header.appendChild(close);

        const list = document.createElement('div');
        Object.assign(list.style, { padding: '12px', maxHeight: '440px', overflowY: 'auto' });

        accounts.forEach((account, index) => {
            const current = index === currentIndex;
            const item = document.createElement('button');
            item.type = 'button';
            Object.assign(item.style, {
                width: '100%', display: 'flex', alignItems: 'center', gap: '12px',
                padding: '12px 13px', marginBottom: '8px', textAlign: 'left', cursor: 'pointer',
                borderRadius: '10px', border: current ? '1px solid #3b82f6' : '1px solid #e5e7eb',
                background: current ? '#eff6ff' : '#fff', color: '#111827', font: 'inherit'
            });

            const avatarText = (account.name || account.username || '?').trim().charAt(0).toUpperCase();
            item.innerHTML = `
                <span style="width:40px;height:40px;min-width:40px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:650;background:${current ? '#3b82f6' : '#f3f4f6'};color:${current ? '#fff' : '#4b5563'}">${escapeHtml(avatarText)}</span>
                <span style="flex:1;min-width:0">
                    <span style="display:block;font-size:14px;font-weight:650">${escapeHtml(account.name)}</span>
                    <span style="display:block;margin-top:3px;font-size:12px;color:#6b7280;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(account.username)}</span>
                </span>
                <span style="font-size:${current ? '11px' : '22px'};color:${current ? '#2563eb' : '#9ca3af'}">${current ? '当前' : '›'}</span>`;

            if (!current) {
                item.onmouseenter = () => { item.style.background = '#f9fafb'; item.style.borderColor = '#93c5fd'; };
                item.onmouseleave = () => { item.style.background = '#fff'; item.style.borderColor = '#e5e7eb'; };
            }

            item.onclick = () => {
                if (current) return overlay.remove();

                const oldAccount = getActiveAccount();
                GM_setValue(activeAccountKey(), index);
                resetLoginState();
                overlay.remove();
                toast(`正在切换到：${account.name}`);
                switchAndRelogin(oldAccount, account);
            };
            list.appendChild(item);
        });

        const footer = document.createElement('div');
        footer.textContent = '点击账号后会自动退出当前账号并重新登录';
        Object.assign(footer.style, {
            padding: '10px 14px', borderTop: '1px solid #e5e7eb', background: '#f9fafb',
            color: '#9ca3af', textAlign: 'center', fontSize: '11px'
        });

        dialog.append(header, list, footer);
        overlay.appendChild(dialog);
        overlay.addEventListener('click', event => { if (event.target === overlay) overlay.remove(); });
        document.body.appendChild(overlay);

        const esc = event => {
            if (event.key === 'Escape') {
                overlay.remove();
                document.removeEventListener('keydown', esc);
            }
        };
        document.addEventListener('keydown', esc);
    }

    // =============================================================
    // V6.2 设置中心：油猴菜单只保留“切换账号 + 设置中心”两个入口
    // =============================================================

    function closeSettingsPanel() {
        document.getElementById('UAL_V62_SETTINGS')?.remove();
    }

    function createSettingsButton(text, onClick, danger = false) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        Object.assign(button.style, {
            border: `1px solid ${danger ? '#fecaca' : '#d1d5db'}`,
            background: danger ? '#fff7f7' : '#fff',
            color: danger ? '#dc2626' : '#374151',
            borderRadius: '8px',
            padding: '8px 11px',
            cursor: 'pointer',
            font: '13px/1.2 "Microsoft YaHei",Arial,sans-serif'
        });
        button.onmouseenter = () => {
            button.style.background = danger ? '#fef2f2' : '#f9fafb';
        };
        button.onmouseleave = () => {
            button.style.background = danger ? '#fff7f7' : '#fff';
        };
        button.onclick = onClick;
        return button;
    }

    function createDelayField(label, value, key, note = '', unitLabel = 'ms') {
        const row = document.createElement('label');
        Object.assign(row.style, {
            display: 'grid',
            gridTemplateColumns: '1fr 128px',
            gap: '12px',
            alignItems: 'center',
            padding: '9px 0'
        });

        const info = document.createElement('span');
        info.innerHTML = `
            <span style="display:block;font-size:13px;color:#374151">${escapeHtml(label)}</span>
            ${note ? `<span style="display:block;margin-top:3px;font-size:11px;color:#9ca3af">${escapeHtml(note)}</span>` : ''}
        `;

        const inputWrap = document.createElement('span');
        Object.assign(inputWrap.style, {
            display: 'flex', alignItems: 'center', gap: '6px'
        });
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.max = '60000';
        input.step = '50';
        input.value = String(value);
        input.dataset.settingKey = key;
        Object.assign(input.style, {
            width: '88px', boxSizing: 'border-box', border: '1px solid #d1d5db',
            borderRadius: '7px', padding: '7px 8px', outline: 'none', color: '#111827',
            background: '#fff', font: '13px "Microsoft YaHei",Arial,sans-serif'
        });
        const unit = document.createElement('span');
        unit.textContent = unitLabel;
        Object.assign(unit.style, { color: '#9ca3af', fontSize: '11px' });
        inputWrap.append(input, unit);
        row.append(info, inputWrap);
        return row;
    }

    function openSettingsPanel() {
        closeSettingsPanel();

        const accounts = getAccounts();
        const activeAccount = getActiveAccount();
        const settings = getSettings();

        const overlay = document.createElement('div');
        overlay.id = 'UAL_V62_SETTINGS';
        Object.assign(overlay.style, {
            position: 'fixed', inset: '0', zIndex: '2147483647',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: '18px', boxSizing: 'border-box',
            background: 'rgba(15,23,42,.48)', backdropFilter: 'blur(4px)',
            fontFamily: '"Microsoft YaHei",Arial,sans-serif'
        });

        const panel = document.createElement('div');
        Object.assign(panel.style, {
            width: '540px', maxWidth: '100%', maxHeight: '84vh', overflow: 'hidden',
            display: 'flex', flexDirection: 'column', background: '#fff', color: '#111827',
            borderRadius: '16px', boxShadow: '0 24px 80px rgba(0,0,0,.32)'
        });

        const header = document.createElement('div');
        Object.assign(header.style, {
            padding: '18px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            borderBottom: '1px solid #e5e7eb'
        });
        const title = document.createElement('div');
        title.innerHTML = `
            <div style="font-size:18px;font-weight:700">账号与自动登录设置</div>
            <div style="margin-top:4px;font-size:12px;color:#9ca3af">${escapeHtml(currentSystem.name)} · V${VERSION}</div>
        `;
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = '×';
        Object.assign(close.style, {
            width: '34px', height: '34px', border: '0', borderRadius: '8px', background: 'transparent',
            color: '#6b7280', cursor: 'pointer', fontSize: '26px', lineHeight: '28px'
        });
        close.onclick = closeSettingsPanel;
        header.append(title, close);

        const body = document.createElement('div');
        Object.assign(body.style, { padding: '14px 16px 18px', overflowY: 'auto' });

        const summary = document.createElement('div');
        Object.assign(summary.style, {
            display: 'grid', gridTemplateColumns: '1fr auto', gap: '12px', alignItems: 'center',
            padding: '13px 14px', marginBottom: '12px', borderRadius: '11px', background: '#f8fafc',
            border: '1px solid #e5e7eb'
        });
        summary.innerHTML = `
            <div style="min-width:0">
                <div style="font-size:12px;color:#9ca3af">当前账号</div>
                <div style="margin-top:3px;font-size:14px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                    ${activeAccount ? `${escapeHtml(activeAccount.name)} <span style="font-weight:400;color:#6b7280">(${escapeHtml(activeAccount.username)})</span>` : '未设置'}
                </div>
            </div>
            <span id="UAL_V62_ENABLED_BADGE" style="padding:4px 9px;border-radius:999px;font-size:11px;background:${isEnabled() ? '#dcfce7' : '#f3f4f6'};color:${isEnabled() ? '#15803d' : '#6b7280'}">
                ${isEnabled() ? '自动登录已开启' : '自动登录已关闭'}
            </span>
        `;

        function makeDetails(titleText, subtitleText = '') {
            const details = document.createElement('details');
            // 故意不设置 open：三个设置区默认全部折叠。
            Object.assign(details.style, {
                border: '1px solid #e5e7eb', borderRadius: '11px', marginBottom: '10px', overflow: 'hidden', background: '#fff'
            });
            const summaryEl = document.createElement('summary');
            Object.assign(summaryEl.style, {
                listStyle: 'none', cursor: 'pointer', padding: '13px 14px', userSelect: 'none',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px'
            });
            summaryEl.innerHTML = `
                <span>
                    <span style="display:block;font-size:14px;font-weight:650;color:#1f2937">${escapeHtml(titleText)}</span>
                    ${subtitleText ? `<span style="display:block;margin-top:3px;font-size:11px;color:#9ca3af">${escapeHtml(subtitleText)}</span>` : ''}
                </span>
                <span style="font-size:16px;color:#9ca3af">⌄</span>
            `;
            const content = document.createElement('div');
            Object.assign(content.style, { padding: '0 14px 14px', borderTop: '1px solid #f3f4f6' });
            details.append(summaryEl, content);
            return { details, content };
        }

        // 账号管理：默认折叠
        const accountSection = makeDetails('账号管理', `已保存 ${accounts.length} 个账号`);
        const accountButtons = document.createElement('div');
        Object.assign(accountButtons.style, {
            display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: '8px', paddingTop: '12px'
        });
        accountButtons.append(
            createSettingsButton('🔄 切换账号', () => { closeSettingsPanel(); switchAccount(); }),
            createSettingsButton('➕ 添加账号', () => { closeSettingsPanel(); addAccount(); }),
            createSettingsButton('✏ 修改当前账号', () => { closeSettingsPanel(); editCurrentAccount(); }),
            createSettingsButton('🗑 删除当前账号', () => { closeSettingsPanel(); deleteCurrentAccount(); }, true),
            createSettingsButton('👤 查看账号信息', () => showCurrentAccount()),
            createSettingsButton('⚠ 清空全部账号', () => { closeSettingsPanel(); clearAllAccounts(); }, true)
        );
        accountSection.content.appendChild(accountButtons);

        // 自动登录设置：默认折叠
        const autoSection = makeDetails('自动登录', '控制当前系统是否自动填写并提交登录');
        const toggleRow = document.createElement('div');
        Object.assign(toggleRow.style, {
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', paddingTop: '12px'
        });
        toggleRow.innerHTML = `
            <span>
                <span style="display:block;font-size:13px;color:#374151">启用自动登录</span>
                <span style="display:block;margin-top:3px;font-size:11px;color:#9ca3af">关闭后仍保留已保存账号</span>
            </span>
        `;
        const switchLabel = document.createElement('label');
        Object.assign(switchLabel.style, { position: 'relative', width: '44px', height: '24px', cursor: 'pointer', flex: '0 0 auto' });
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = isEnabled();
        Object.assign(checkbox.style, { opacity: '0', width: '0', height: '0', position: 'absolute' });
        const track = document.createElement('span');
        Object.assign(track.style, {
            position: 'absolute', inset: '0', borderRadius: '999px', transition: '.18s',
            background: checkbox.checked ? '#2563eb' : '#d1d5db'
        });
        const knob = document.createElement('span');
        Object.assign(knob.style, {
            position: 'absolute', top: '3px', left: checkbox.checked ? '23px' : '3px', width: '18px', height: '18px',
            borderRadius: '50%', background: '#fff', boxShadow: '0 1px 4px rgba(0,0,0,.25)', transition: '.18s'
        });
        switchLabel.append(checkbox, track, knob);
        checkbox.onchange = () => {
            GM_setValue(enabledKey(), checkbox.checked);
            resetLoginState();
            track.style.background = checkbox.checked ? '#2563eb' : '#d1d5db';
            knob.style.left = checkbox.checked ? '23px' : '3px';
            const badge = document.getElementById('UAL_V62_ENABLED_BADGE');
            if (badge) {
                badge.textContent = checkbox.checked ? '自动登录已开启' : '自动登录已关闭';
                badge.style.background = checkbox.checked ? '#dcfce7' : '#f3f4f6';
                badge.style.color = checkbox.checked ? '#15803d' : '#6b7280';
            }
            toast(`自动登录已${checkbox.checked ? '开启' : '关闭'}`);
            if (checkbox.checked) setTimeout(checkLogin, 180);
        };
        toggleRow.appendChild(switchLabel);
        const checkNow = createSettingsButton('立即检查一次登录状态', () => {
            resetLoginState();
            checkLogin();
            toast('已执行一次登录检查');
        });
        Object.assign(checkNow.style, { marginTop: '12px', width: '100%' });
        autoSection.content.append(toggleRow, checkNow);

        // 高级设置：默认折叠
        const advancedSection = makeDetails('高级设置', '登录延迟与重试间隔；1000 ms = 1 秒');
        const fields = document.createElement('div');
        Object.assign(fields.style, { paddingTop: '5px' });

        if (currentSystem.type === 'standard' || currentSystem.type === 'fineui') {
            fields.append(
                createDelayField('账号 → 密码延迟', settings.usernameToPasswordDelay, 'usernameToPasswordDelay', '账号填入后等待多久再填写密码'),
                createDelayField('密码 → 登录延迟', settings.passwordToSubmitDelay, 'passwordToSubmitDelay', '密码填入后等待多久再点击登录')
            );
        }

        if (currentSystem.type === 'dps') {
            fields.append(
                createDelayField('验证码 → 登录延迟', settings.captchaSubmitDelay, 'captchaSubmitDelay', '验证码输入满 4 位后等待多久点击登录'),
                createDelayField('“进入平台”重复点击冷却', settings.dpsEnterCooldown, 'dpsEnterCooldown', '防止欢迎页短时间重复点击')
            );
        }

        fields.append(
            createDelayField('登录失败重试间隔', settings.loginCooldown, 'loginCooldown', 'AutoTable / 流向平台再次尝试登录前的等待时间')
        );

        const advancedButtons = document.createElement('div');
        Object.assign(advancedButtons.style, { display: 'flex', gap: '8px', marginTop: '10px' });
        const save = createSettingsButton('保存高级设置', () => {
            const patch = {};
            fields.querySelectorAll('input[data-setting-key]').forEach(input => {
                const key = input.dataset.settingKey;
                patch[key] = normalizeDelay(input.value, DEFAULT_SETTINGS[key]);
                input.value = String(patch[key]);
            });
            saveSettings(patch);
            resetLoginState();
            toast('高级设置已保存');
        });
        save.style.flex = '1';
        save.style.background = '#2563eb';
        save.style.borderColor = '#2563eb';
        save.style.color = '#fff';
        save.onmouseenter = () => { save.style.background = '#1d4ed8'; };
        save.onmouseleave = () => { save.style.background = '#2563eb'; };

        const restore = createSettingsButton('恢复默认', () => {
            if (!confirm('确定恢复当前系统的默认延迟设置吗？OCR 配置会保留。')) return;
            const latest = getSettings();
            const ocrPatch = currentSystem.type === 'dps'
                ? {
                    ocrEnabled: latest.ocrEnabled,
                    ocrApiUrl: latest.ocrApiUrl,
                    ocrApiKey: latest.ocrApiKey,
                    ocrTimeout: latest.ocrTimeout,
                    ocrMaxRetries: latest.ocrMaxRetries
                }
                : null;
            resetSettings();
            if (ocrPatch) saveSettings(ocrPatch);
            resetLoginState();
            toast('已恢复默认延迟');
            closeSettingsPanel();
            setTimeout(openSettingsPanel, 120);
        });
        advancedButtons.append(save, restore);
        advancedSection.content.append(fields, advancedButtons);

        // 验证码自动识别（仅云程平台）
        let ocrSection = null;
        if (currentSystem.type === 'dps') {
            ocrSection = makeDetails('验证码自动识别', '对接图片识别 API，自动识别并填写登录验证码');
            if (!String(settings.ocrApiKey || '').trim()) ocrSection.details.open = true;

            const ocrBody = document.createElement('div');
            Object.assign(ocrBody.style, { paddingTop: '12px', display: 'grid', gap: '10px' });

            // 启用开关
            const ocrToggleRow = document.createElement('div');
            Object.assign(ocrToggleRow.style, {
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px'
            });
            ocrToggleRow.innerHTML = `
                <span>
                    <span style="display:block;font-size:13px;color:#374151">启用验证码自动识别</span>
                    <span style="display:block;margin-top:3px;font-size:11px;color:#9ca3af">识别失败会自动回退为人工输入</span>
                </span>`;
            const ocrSwitchLabel = document.createElement('label');
            Object.assign(ocrSwitchLabel.style, { position: 'relative', width: '44px', height: '24px', cursor: 'pointer', flex: '0 0 auto' });
            const ocrCheckbox = document.createElement('input');
            ocrCheckbox.type = 'checkbox';
            ocrCheckbox.checked = settings.ocrEnabled !== false;
            Object.assign(ocrCheckbox.style, { opacity: '0', width: '0', height: '0', position: 'absolute' });
            const ocrTrack = document.createElement('span');
            Object.assign(ocrTrack.style, {
                position: 'absolute', inset: '0', borderRadius: '999px', transition: '.18s',
                background: ocrCheckbox.checked ? '#2563eb' : '#d1d5db'
            });
            const ocrKnob = document.createElement('span');
            Object.assign(ocrKnob.style, {
                position: 'absolute', top: '3px', left: ocrCheckbox.checked ? '23px' : '3px',
                width: '18px', height: '18px', borderRadius: '50%', background: '#fff',
                boxShadow: '0 1px 4px rgba(0,0,0,.25)', transition: '.18s'
            });
            ocrSwitchLabel.append(ocrCheckbox, ocrTrack, ocrKnob);
            ocrCheckbox.onchange = () => {
                ocrTrack.style.background = ocrCheckbox.checked ? '#2563eb' : '#d1d5db';
                ocrKnob.style.left = ocrCheckbox.checked ? '23px' : '3px';
            };
            ocrToggleRow.appendChild(ocrSwitchLabel);

            // API Key
            const keyRow = document.createElement('label');
            Object.assign(keyRow.style, { display: 'grid', gap: '6px' });
            const keyInfo = document.createElement('span');
            keyInfo.innerHTML = `
                <span style="display:block;font-size:13px;color:#374151">API Key</span>
                <span style="display:block;margin-top:2px;font-size:11px;color:#9ca3af">仅保存在油猴脚本存储中，不写入源码</span>`;
            const keyWrap = document.createElement('span');
            Object.assign(keyWrap.style, { display: 'flex', gap: '6px' });
            const keyInput = document.createElement('input');
            keyInput.type = 'password';
            keyInput.placeholder = '粘贴 OCR API Key';
            keyInput.value = String(settings.ocrApiKey || '');
            Object.assign(keyInput.style, {
                flex: '1', minWidth: '0', boxSizing: 'border-box', border: '1px solid #d1d5db',
                borderRadius: '7px', padding: '8px 10px', outline: 'none', color: '#111827',
                background: '#fff', font: '13px "Microsoft YaHei",Arial,sans-serif'
            });
            const showKey = createSettingsButton('显示', () => {
                keyInput.type = keyInput.type === 'password' ? 'text' : 'password';
                showKey.textContent = keyInput.type === 'password' ? '显示' : '隐藏';
            });
            showKey.style.padding = '8px 10px';
            keyWrap.append(keyInput, showKey);
            keyRow.append(keyInfo, keyWrap);

            // API 地址
            const urlRow = document.createElement('label');
            Object.assign(urlRow.style, { display: 'grid', gap: '6px' });
            const urlInfo = document.createElement('span');
            urlInfo.innerHTML = `
                <span style="display:block;font-size:13px;color:#374151">识别接口地址</span>
                <span style="display:block;margin-top:2px;font-size:11px;color:#9ca3af">更换域名后需同步修改脚本头部的 @connect</span>`;
            const urlInput = document.createElement('input');
            urlInput.type = 'text';
            urlInput.value = String(settings.ocrApiUrl || DEFAULT_SETTINGS.ocrApiUrl);
            Object.assign(urlInput.style, {
                width: '100%', boxSizing: 'border-box', border: '1px solid #d1d5db',
                borderRadius: '7px', padding: '8px 10px', outline: 'none', color: '#111827',
                background: '#fff', font: '13px "Microsoft YaHei",Arial,sans-serif'
            });
            urlRow.append(urlInfo, urlInput);

            const timeoutField = createDelayField('识别超时', settings.ocrTimeout, 'ocrTimeout', '单次识别请求最长等待时间');
            const retryField = createDelayField('自动重试次数', settings.ocrMaxRetries, 'ocrMaxRetries', '验证码错误后自动换图重试次数', '次');
            const retryInput = retryField.querySelector('input');
            if (retryInput) {
                retryInput.min = '1';
                retryInput.max = '10';
                retryInput.step = '1';
            }

            const ocrButtons = document.createElement('div');
            Object.assign(ocrButtons.style, { display: 'flex', gap: '8px', marginTop: '2px', flexWrap: 'wrap' });
            const saveOcr = createSettingsButton('保存识别设置', () => {
                const key = String(keyInput.value || '').trim();
                const url = String(urlInput.value || '').trim();
                if (!/^https:\/\//i.test(url)) return toast('识别接口地址必须以 https:// 开头');
                saveSettings({
                    ocrEnabled: ocrCheckbox.checked,
                    ocrApiKey: key,
                    ocrApiUrl: url,
                    ocrTimeout: normalizeOcrTimeout(timeoutField.querySelector('input').value, DEFAULT_SETTINGS.ocrTimeout),
                    ocrMaxRetries: Math.max(1, Math.min(10, Math.round(Number(retryField.querySelector('input').value) || DEFAULT_SETTINGS.ocrMaxRetries)))
                });
                resetLoginState();
                toast('验证码识别设置已保存');
                if (ocrCheckbox.checked && key) setTimeout(checkLogin, 200);
            });
            saveOcr.style.flex = '1';
            saveOcr.style.background = '#2563eb';
            saveOcr.style.borderColor = '#2563eb';
            saveOcr.style.color = '#fff';
            saveOcr.onmouseenter = () => { saveOcr.style.background = '#1d4ed8'; };
            saveOcr.onmouseleave = () => { saveOcr.style.background = '#2563eb'; };

            const testOcr = createSettingsButton('测试当前验证码', async () => {
                const key = String(keyInput.value || '').trim();
                const url = String(urlInput.value || '').trim();
                if (!key) return toast('请先填写 API Key');
                if (!/^https:\/\//i.test(url)) return toast('识别接口地址必须以 https:// 开头');
                saveSettings({
                    ocrEnabled: ocrCheckbox.checked,
                    ocrApiKey: key,
                    ocrApiUrl: url,
                    ocrTimeout: normalizeOcrTimeout(timeoutField.querySelector('input').value, DEFAULT_SETTINGS.ocrTimeout),
                    ocrMaxRetries: Math.max(1, Math.min(10, Math.round(Number(retryField.querySelector('input').value) || DEFAULT_SETTINGS.ocrMaxRetries)))
                });
                const image = findDPSCaptchaImage();
                if (!image) return toast('未找到验证码图片，请先停留在登录页');
                toast('正在识别验证码…', 1800);
                try {
                    const meta = await resolveCaptchaImageBytes(image);
                    if (!meta) throw new Error('OCR_IMAGE_UNAVAILABLE');
                    const text = normalizeCaptchaText(await recognizeCaptchaWithRetry(meta.dataUrl));
                    toast(text ? `识别结果：${text}` : '识别结果为空', 5000);
                } catch (error) {
                    toast(`识别失败：${friendlyOcrError(error)}`, 5000);
                }
            });

            const clearKey = createSettingsButton('清除 Key', () => {
                if (!confirm('确定清除已保存的 API Key 吗？')) return;
                keyInput.value = '';
                saveSettings({ ocrApiKey: '' });
                resetLoginState();
                toast('API Key 已清除');
            }, true);

            ocrButtons.append(saveOcr, testOcr, clearKey);
            ocrBody.append(ocrToggleRow, keyRow, urlRow, timeoutField, retryField, ocrButtons);
            ocrSection.content.appendChild(ocrBody);
        }

        body.append(summary, accountSection.details, autoSection.details, advancedSection.details, ...(ocrSection ? [ocrSection.details] : []));
        panel.append(header, body);
        overlay.appendChild(panel);
        overlay.addEventListener('click', event => { if (event.target === overlay) closeSettingsPanel(); });
        document.body.appendChild(overlay);

        const esc = event => {
            if (event.key === 'Escape') {
                closeSettingsPanel();
                document.removeEventListener('keydown', esc);
            }
        };
        document.addEventListener('keydown', esc);
    }

    // =============================================================
    // 登录界面识别 / 登录页指纹
    // =============================================================

    function isRealLoginPage(system = currentSystem) {
        if (system.id === 'autotable') {
            // 只认可 /login（允许末尾 /），彻底排除 AI 模型/API Key 等业务页面。
            return system.loginPathRegex
                ? system.loginPathRegex.test(location.pathname)
                : /^\/login\/?$/i.test(location.pathname);
        }

        // FineUI 登录失效时会直接在业务页面弹出 Window1，不能用 URL 限制。
        if (system.type === 'fineui') return true;

        // DPS 只允许精确 /login（允许末尾 /），业务页面一律不触发自动登录。
        if (system.type === 'dps') {
            return system.loginPathRegex
                ? system.loginPathRegex.test(location.pathname)
                : /^\/login\/?$/i.test(location.pathname);
        }

        return false;
    }

    function isCurrentLoginUIVisible() {
        if (currentSystem.type === 'standard') {
            if (!isRealLoginPage(currentSystem)) return false;

            const usernameInput = findVisibleBySelectors(currentSystem.usernameSelectors);
            const passwordInput = findVisibleBySelectors(currentSystem.passwordSelectors);
            const loginButton = findButtonByTexts(currentSystem.loginTexts);

            // 三个特征同时存在才认定为 AutoTable 登录界面。
            return !!(usernameInput && passwordInput && loginButton);
        }

        if (currentSystem.type === 'fineui') {
            const win = document.getElementById(currentSystem.windowId);
            return !!(win && isVisible(win));
        }

        if (currentSystem.type === 'dps') {
            if (!isRealLoginPage(currentSystem)) return false;
            return !!getDPSLoginUI();
        }

        return false;
    }

    // =============================================================
    // 精确退出逻辑
    // =============================================================

    function findLogoutButton() {
        // AutoTable：用户提供的真实结构
        if (currentSystem.id === 'autotable') {
            const el = document.querySelector(
                '.cm-dropdown-overlay [data-menu-id$="-logout"],' +
                '.ant-dropdown [data-menu-id$="-logout"],' +
                '[role="menuitem"][data-menu-id$="-logout"]'
            );
            if (el && isVisible(el)) return el;
        }

        // 两个 FineUI 流向平台：用户提供的真实 ID
        if (currentSystem.type === 'fineui') {
            const el = document.getElementById('regionPanel_topPanel_btnUserName_Menu1_btnExit') ||
                document.querySelector('[id$="_btnUserName_Menu1_btnExit"]');
            if (el && isVisible(el)) return el;
        }

        // DPS / Jeecg / Ant Design：兼容 data-menu-id="logout" 与 xxx-logout
        if (currentSystem.type === 'dps') {
            const el = document.querySelector(
                'li[data-menu-id="logout"],' +
                '[role="menuitem"][data-menu-id="logout"],' +
                '[role="menuitem"][data-menu-id$="-logout"],' +
                '[data-menu-id$="-logout"]'
            );
            if (el && isVisible(el)) return el;
        }

        // 通用兜底
        const logoutTexts = ['退出登录', '退出系统', '安全退出', '注销登录', '退出', '注销'];
        const elements = document.querySelectorAll(
            'button,a,[role="button"],[role="menuitem"],[class*="menu-item"],[class*="dropdown-item"],li,span,div'
        );
        for (const element of elements) {
            if (!isVisible(element)) continue;
            if (!logoutTexts.includes(normalizeText(element.innerText || element.textContent || element.value))) continue;
            return element.closest('[role="menuitem"],li,button,a,[role="button"]') || element;
        }
        return null;
    }

    function tryOpenUserMenu(oldAccount) {
        // AutoTable：精确固定选择器
        if (currentSystem.id === 'autotable') {
            const trigger = document.querySelector('.sidebar-user-panel .app-user-trigger') ||
                document.querySelector('.sidebar-user-panel .ant-dropdown-trigger');
            if (!trigger || !isVisible(trigger)) return false;
            log('打开 AutoTable 用户菜单');
            return clickElement(trigger);
        }

        // FineUI：精确固定选择器
        if (currentSystem.type === 'fineui') {
            const alreadyOpen = document.getElementById('regionPanel_topPanel_btnUserName_Menu1_btnExit') ||
                document.querySelector('[id$="_btnUserName_Menu1_btnExit"]');
            if (alreadyOpen && isVisible(alreadyOpen)) return true;

            const trigger = document.getElementById('regionPanel_topPanel_btnUserName') ||
                document.querySelector('[id$="_topPanel_btnUserName"]') ||
                document.querySelector('[id$="_btnUserName"]');
            if (!trigger || !isVisible(trigger)) return false;
            log(`打开 ${currentSystem.name} 用户菜单`);
            return clickElement(trigger);
        }

        // DPS：如果菜单已经开着，不重复打开
        if (currentSystem.type === 'dps') {
            const alreadyOpen = document.querySelector(
                '[role="menuitem"][data-menu-id="logout"],[role="menuitem"][data-menu-id$="-logout"]'
            );
            if (alreadyOpen && isVisible(alreadyOpen)) return true;

            const selectors = [
                '.jeecg-header-user-dropdown',
                '.ant-dropdown-trigger',
                '[class*="header-user-dropdown"]:not(.ant-dropdown)',
                '[class*="header-user"]:not(.ant-dropdown)',
                '[class*="user-dropdown"]:not(.ant-dropdown)',
                '[class*="user-info"]',
                '[class*="userInfo"]',
                '[class*="avatar"]'
            ];

            const candidates = [...document.querySelectorAll(selectors.join(','))].filter(el => {
                if (!isVisible(el)) return false;
                if (el.classList.contains('ant-dropdown')) return false;
                return true;
            });

            let target = null;
            if (oldAccount) {
                const keys = [oldAccount.username, oldAccount.name]
                    .filter(Boolean)
                    .map(v => String(v).trim().toLowerCase());
                target = candidates.find(el => {
                    const text = String(el.innerText || el.textContent || '').trim().toLowerCase();
                    return keys.some(key => text.includes(key));
                }) || null;
            }

            if (!target) {
                const rightTop = candidates.filter(el => {
                    const r = el.getBoundingClientRect();
                    return r.left > innerWidth * 0.55 && r.top < innerHeight * 0.35;
                });
                target = rightTop[rightTop.length - 1] || candidates[candidates.length - 1] || null;
            }

            if (!target) return false;

            log('打开数据采集平台用户菜单');
            try {
                target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true, view: window }));
                target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window }));
                target.click();
                return true;
            } catch (error) {
                warn('打开数据采集平台用户菜单失败', error);
                return false;
            }
        }

        return false;
    }

    function findLogoutConfirmButton() {
        const dialogs = [...document.querySelectorAll(
            '.ant-modal,.ant-modal-root,[role="dialog"],.el-message-box,.ivu-modal,.arco-modal'
        )].filter(isVisible);

        for (const dialog of dialogs) {
            const text = normalizeText(dialog.innerText || dialog.textContent);
            if (!/(退出|注销)/.test(text)) continue;

            const buttons = [...dialog.querySelectorAll('button,a,[role="button"]')].filter(isVisible);
            const positive = buttons.find(btn => {
                const t = normalizeText(btn.innerText || btn.textContent || btn.value);
                return ['确定', '确认', '退出', '是', 'OK'].includes(t);
            });
            if (positive) return positive;
        }
        return null;
    }

    async function performLogout(oldAccount) {
        let logout = findLogoutButton();

        if (!logout) {
            if (!tryOpenUserMenu(oldAccount)) return false;
            logout = await poll(findLogoutButton, { interval: 80, timeout: 2500 });
        }

        if (!logout) return false;

        log('执行退出当前账号');
        clickElement(logout);

        // 如果站点弹出“确认退出”，自动确认；没有确认框则很快返回 null。
        const confirmButton = await poll(findLogoutConfirmButton, { interval: 80, timeout: 1200 });
        if (confirmButton) {
            log('确认退出');
            clickElement(confirmButton);
        }
        return true;
    }

    async function switchAndRelogin(oldAccount, newAccount) {
        log(`切换账号：${oldAccount?.username || '未知'} -> ${newAccount.username}`);

        // 已经在登录界面：直接让新账号接管表单。
        if (isCurrentLoginUIVisible()) {
            resetLoginState();
            setTimeout(checkLogin, 100);
            return;
        }

        const ok = await performLogout(oldAccount);
        if (!ok) {
            warn('未找到退出入口');
            toast('账号已选中，但未找到当前系统的退出入口', 3200);
            return;
        }

        toast(`已退出，正在切换到：${newAccount.name}`);

        // 如果退出是 SPA 内部切换，当前脚本继续工作；如果整页跳转，
        // 新页面脚本会按已保存的新 active account 自动接管。
        poll(isCurrentLoginUIVisible, { interval: 120, timeout: 8000 }).then(found => {
            if (found) {
                resetLoginState();
                checkLogin();
            }
        });
    }

    // =============================================================
    // AutoTable 登录
    // =============================================================

    function handleStandardLogin(system, account) {
        // AutoTable 的 AI 模型配置页等业务页面也存在 type="password" 输入框。
        // URL 不是 /login 时立即退出，绝不读取、修改或聚焦这些业务输入框。
        if (!isRealLoginPage(system)) return false;

        const usernameInput = findVisibleBySelectors(system.usernameSelectors);
        const passwordInput = findVisibleBySelectors(system.passwordSelectors);
        const loginButton = findButtonByTexts(system.loginTexts);

        // 账号框 + 密码框 + 登录按钮三项缺一不可。
        if (!usernameInput || !passwordInput || !loginButton) return false;

        log(`${system.name} 已确认真实登录页面`);
        setInputValue(usernameInput, account.username);

        setTimeout(() => {
            // SPA 如果在等待期间已经离开登录页，不再继续操作。
            if (!isRealLoginPage(system)) return;

            const freshPasswordInput = findVisibleBySelectors(system.passwordSelectors);
            if (!freshPasswordInput) return;
            setInputValue(freshPasswordInput, account.password, true);

            setTimeout(() => {
                if (!isRealLoginPage(system)) return;

                // 重新确认完整登录指纹，避免 React 重渲染后引用失效或误点业务按钮。
                const freshUsernameInput = findVisibleBySelectors(system.usernameSelectors);
                const freshPassword = findVisibleBySelectors(system.passwordSelectors);
                const freshButton = findButtonByTexts(system.loginTexts);
                if (!freshUsernameInput || !freshPassword || !freshButton) {
                    warn(`${system.name} 登录指纹不完整，已取消提交`);
                    return;
                }

                log(`${system.name} 使用【${account.name}】登录`);

                try {
                    // 不走 clickElement()，避免额外 mousedown/mouseup 干扰组件事件。
                    freshButton.click();
                } catch (error) {
                    warn(`${system.name} 直接点击失败，尝试表单提交`, error);

                    const form = freshPassword.closest('form');
                    if (form && typeof form.requestSubmit === 'function') {
                        try { form.requestSubmit(); } catch (_) {}
                    }
                }
            }, getSettings().passwordToSubmitDelay);
        }, getSettings().usernameToPasswordDelay);

        return true;
    }

    // =============================================================
    // FineUI 两个流向平台登录
    // =============================================================

    function handleFineUILogin(system, account) {
        const loginWindow = document.getElementById(system.windowId);
        if (!loginWindow || !isVisible(loginWindow)) return false;

        const usernameInput = document.getElementById(system.usernameId);
        const passwordInput = document.getElementById(system.passwordId);
        if (!usernameInput || !passwordInput) return false;

        // FineUI 老系统同样使用直接 click() 更稳定。
        // 填写后稍等，让 FineUI 的校验/字段状态完成同步，再重新获取按钮。
        setInputValue(usernameInput, account.username);

        setTimeout(() => {
            setInputValue(passwordInput, account.password, true);

            setTimeout(() => {
                const freshSubmitButton = document.getElementById(system.submitId);
                if (!freshSubmitButton) {
                    warn(`${system.name} 未找到“登陆”按钮`);
                    return;
                }

                log(`${system.name} 使用【${account.name}】自动登陆`);

                try {
                    freshSubmitButton.click();
                } catch (error) {
                    warn(`${system.name} 直接点击失败，尝试回车提交`, error);

                    try {
                        passwordInput.dispatchEvent(new KeyboardEvent('keydown', {
                            key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
                            bubbles: true, cancelable: true
                        }));
                        passwordInput.dispatchEvent(new KeyboardEvent('keyup', {
                            key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
                            bubbles: true, cancelable: true
                        }));
                    } catch (_) {}
                }
            }, getSettings().passwordToSubmitDelay);
        }, getSettings().usernameToPasswordDelay);

        return true;
    }

    // =============================================================
    // DPS 验证码自动识别（对接图片识别 API）
    // =============================================================

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function base64ToBytes(dataUrl) {
        const commaIndex = String(dataUrl).indexOf(',');
        if (commaIndex < 0) return null;
        const base64 = String(dataUrl).slice(commaIndex + 1).trim();
        if (!base64) return null;
        try {
            const binary = atob(base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            return bytes;
        } catch (_) {
            return null;
        }
    }

    function detectImageMediaType(dataUrl, bytes) {
        // DPS 偶发把 JPEG 标成 data:image/png，接口要求 Content-Type 与真实字节一致，
        // 因此必须先按文件魔数判断，再回退到 data URL 声明。
        if (
            bytes && bytes.length >= 8 &&
            bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
            bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
        ) {
            return 'image/png';
        }
        if (bytes && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
            return 'image/jpeg';
        }
        const match = /^data:([^;,]+)/i.exec(String(dataUrl || ''));
        if (match) {
            const declared = match[1].toLowerCase();
            if (declared.includes('png')) return 'image/png';
            if (declared.includes('jpg') || declared.includes('jpeg')) return 'image/jpeg';
        }
        return 'image/jpeg';
    }

    function normalizeCaptchaText(text) {
        const compact = String(text || '').replace(/[^a-zA-Z0-9]/g, '');
        if (compact.length < 4) return '';
        return compact.slice(0, 4);
    }

    function parseOcrResponse(response) {
        if (!response) throw new Error('OCR_NO_RESPONSE');
        if (response.status !== 200) {
            let code = '';
            try {
                code = String((JSON.parse(response.responseText || '{}') || {}).error || '');
            } catch (_) {}
            throw new Error('OCR_HTTP_' + response.status + (code ? '_' + code : ''));
        }
        let text = '';
        try {
            text = String((JSON.parse(response.responseText || '{}') || {}).text || '');
        } catch (_) {}
        if (!text) throw new Error('OCR_EMPTY_RESULT');
        return text;
    }

    function ocrRequest(dataUrl) {
        const settings = getSettings();
        const apiKey = String(settings.ocrApiKey || '').trim();
        const apiUrl = String(settings.ocrApiUrl || '').trim();

        if (!apiKey) return Promise.reject(new Error('OCR_KEY_MISSING'));
        if (!/^https:\/\//i.test(apiUrl)) return Promise.reject(new Error('OCR_URL_INVALID'));

        const bytes = base64ToBytes(dataUrl);
        if (!bytes || !bytes.length) return Promise.reject(new Error('OCR_IMAGE_INVALID'));
        if (bytes.length > 1048576) return Promise.reject(new Error('OCR_IMAGE_TOO_LARGE'));

        const mediaType = detectImageMediaType(dataUrl, bytes);
        const details = {
            method: 'POST',
            url: apiUrl,
            timeout: Math.max(5000, Number(settings.ocrTimeout) || 30000),
            headers: {
                'Authorization': 'Bearer ' + apiKey,
                'Content-Type': mediaType
            },
            // 原始 Blob 可让 GM_xmlhttpRequest 直接发送二进制，并由底层自动补齐 Content-Length。
            data: new Blob([bytes], { type: mediaType })
        };

        if (typeof GM === 'object' && GM && typeof GM.xmlHttpRequest === 'function') {
            return GM.xmlHttpRequest(details).then(parseOcrResponse);
        }

        if (typeof GM_xmlhttpRequest === 'function') {
            return new Promise((resolve, reject) => {
                Object.assign(details, {
                    onload: response => {
                        try {
                            resolve(parseOcrResponse(response));
                        } catch (error) {
                            reject(error);
                        }
                    },
                    onerror: () => reject(new Error('OCR_NETWORK_ERROR')),
                    ontimeout: () => reject(new Error('OCR_TIMEOUT')),
                    onabort: () => reject(new Error('OCR_ABORTED'))
                });
                try {
                    GM_xmlhttpRequest(details);
                } catch (error) {
                    reject(error);
                }
            });
        }

        return Promise.reject(new Error('OCR_GM_UNAVAILABLE'));
    }

    function isOcrRetryable(error) {
        const message = String(error && error.message || '');
        return /OCR_HTTP_408|OCR_HTTP_429|OCR_HTTP_500|OCR_HTTP_503|OCR_HTTP_504|OCR_TIMEOUT|OCR_NETWORK_ERROR/.test(message);
    }

    async function recognizeCaptchaWithRetry(dataUrl) {
        let lastError = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                return await ocrRequest(dataUrl);
            } catch (error) {
                lastError = error;
                if (!isOcrRetryable(error) || attempt === 1) break;
                await sleep(600 * (attempt + 1));
            }
        }
        throw lastError || new Error('OCR_FAILED');
    }

    function friendlyOcrError(error) {
        const message = String(error && error.message || 'OCR_FAILED');
        if (message.includes('OCR_KEY_MISSING')) return '未配置 API Key';
        if (message.includes('OCR_URL_INVALID')) return 'API 地址无效';
        if (message.includes('OCR_IMAGE_INVALID') || message.includes('OCR_IMAGE_UNAVAILABLE')) return '未能获取验证码图片';
        if (message.includes('OCR_IMAGE_TOO_LARGE') || message.includes('OCR_HTTP_413')) return '验证码图片超过接口限制';
        if (message.includes('OCR_HTTP_401')) return 'API Key 无效';
        if (message.includes('OCR_HTTP_403')) return 'OCR 服务拒绝访问';
        if (message.includes('OCR_HTTP_408')) return '图片上传超时';
        if (message.includes('OCR_HTTP_415') || message.includes('OCR_HTTP_422_invalid_image')) return '验证码图片格式无效';
        if (message.includes('OCR_HTTP_422_empty_result')) return '未识别出验证码文本';
        if (message.includes('OCR_HTTP_429') || message.includes('OCR_HTTP_503') || message.includes('OCR_HTTP_504')) return 'OCR 服务繁忙，请稍后重试';
        if (message.includes('OCR_TIMEOUT')) return '识别超时';
        if (message.includes('OCR_NETWORK_ERROR')) return '网络请求失败';
        if (message.includes('OCR_EMPTY_RESULT')) return '未识别出验证码文本';
        if (message.includes('OCR_GM_UNAVAILABLE')) return '当前脚本管理器不支持 GM_xmlhttpRequest';
        return '识别失败';
    }

    function findDPSCaptchaImage() {
        const selectors = [
            'form.platform-login-form .captcha-row button.captcha-image img',
            'form.platform-login-form .captcha-row img',
            'form .captcha-row button.captcha-image img',
            'form .captcha-row img',
            'form button.captcha-image img',
            'form .captcha-image img',
            'button.captcha-image img',
            '.captcha-row img'
        ];
        for (const selector of selectors) {
            const element = document.querySelector(selector);
            if (element && isVisible(element)) return element;
        }
        const images = [...document.querySelectorAll('img')].filter(image => {
            if (!isVisible(image)) return false;
            const src = String(image.getAttribute('src') || '');
            return src.startsWith('data:image/');
        });
        return images[images.length - 1] || null;
    }

    async function resolveCaptchaImageBytes(image) {
        const src = String(image.getAttribute('src') || image.src || '').trim();
        if (!src) return null;
        if (/^data:image\//i.test(src)) return { src, dataUrl: src };

        // 图片 src 也可能是同源 randomImage 接口地址，返回 JSON 中的 data URL。
        if (/^https?:\/\//i.test(src) || /^\//.test(src)) {
            try {
                const response = await fetch(src, { credentials: 'include', cache: 'no-store' });
                if (!response.ok) return null;
                const payload = await response.json().catch(() => null);
                const result = payload && String(payload.result || '');
                if (/^data:image\//i.test(result)) return { src, dataUrl: result };
            } catch (_) {}
        }
        return null;
    }

    async function tryRunDPSCaptchaOCR() {
        if (dpsOcrInProgress) return;
        if (!isRealLoginPage(currentSystem)) return;

        const ui = getDPSLoginUI();
        if (!ui) return;

        const image = findDPSCaptchaImage();
        if (!image) return;

        const settings = getSettings();
        const maxRetries = Math.max(1, Number(settings.ocrMaxRetries) || 3);
        const src = String(image.getAttribute('src') || image.src || '').trim();
        if (!src) return;
        let captchaValue = String(ui.captchaInput.value || '').trim();

        // 页面换图后输入框里还留着旧验证码时，先清空再识别新图。
        const stale = dpsOcrFilledText !== null && captchaValue === dpsOcrFilledText && src !== dpsOcrLastSrc;
        if (captchaValue && !stale) {
            if (captchaValue.length === 4) submitDPSLogin();
            return;
        }

        if (dpsOcrAttempts >= maxRetries) {
            if (stale && captchaValue) {
                setInputValue(ui.captchaInput, '');
                captchaValue = '';
            }
            if (!captchaValue && document.activeElement !== ui.captchaInput) ui.captchaInput.focus();
            return;
        }

        if (dpsOcrAttempts > 0 && src === dpsOcrLastSrc) return;
        if (Date.now() < dpsAutoSubmitGuardUntil) return;

        if (stale && captchaValue) {
            setInputValue(ui.captchaInput, '');
            captchaValue = '';
        }

        dpsOcrInProgress = true;
        dpsOcrLastSrc = src;
        dpsOcrAttempts += 1;

        try {
            const meta = await resolveCaptchaImageBytes(image);
            if (!meta) throw new Error('OCR_IMAGE_UNAVAILABLE');

            const text = await recognizeCaptchaWithRetry(meta.dataUrl);
            const normalized = normalizeCaptchaText(text);
            if (!normalized) throw new Error('OCR_EMPTY_RESULT');

            if (!isRealLoginPage(currentSystem)) return;

            const freshUi = getDPSLoginUI();
            if (!freshUi) return;

            // OCR 等待期间若验证码换图或用户已开始手输，放弃本次结果，避免填错图/覆盖输入。
            const freshImage = findDPSCaptchaImage();
            const freshSrc = freshImage
                ? String(freshImage.getAttribute('src') || freshImage.src || '').trim()
                : '';
            if (freshSrc !== src) return;
            if (String(freshUi.captchaInput.value || '').trim() !== captchaValue) return;

            dpsOcrFilledText = normalized;
            log('验证码识别完成，正在自动填写并登录');
            setInputValue(freshUi.captchaInput, normalized, true);
            dpsAutoSubmitGuardUntil = Date.now() + 900;
            submitDPSLogin();
        } catch (error) {
            warn('验证码识别失败，已切换为人工输入', friendlyOcrError(error));
            toast('验证码识别失败：' + friendlyOcrError(error), 4200);
            const fallbackUi = getDPSLoginUI();
            if (fallbackUi && !fallbackUi.captchaInput.value && document.activeElement !== fallbackUi.captchaInput) {
                fallbackUi.captchaInput.focus();
            }
        } finally {
            dpsOcrInProgress = false;
        }
    }

    // =============================================================
    // DPS 登录：账号/密码自动填；验证码自动识别；第 4 位后自动登录
    // =============================================================

    function findDPSVisibleInRoot(root, selectors) {
        if (!root) return null;
        for (const selector of selectors) {
            let elements = [];
            try {
                elements = root.querySelectorAll(selector);
            } catch (_) {
                continue;
            }
            for (const element of elements) {
                if (isVisible(element)) return element;
            }
        }
        return null;
    }

    function getDPSVisibleInputs(root) {
        if (!root) return [];
        return [...root.querySelectorAll('input')].filter(input => {
            if (!isVisible(input)) return false;
            const type = String(input.type || 'text').toLowerCase();
            return !['hidden', 'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color'].includes(type);
        });
    }

    function findDPSUsernameInput(root = document) {
        // 第一优先级：明确的账号语义。
        return findDPSVisibleInRoot(root, [
            'input#form_item_account',
            'input[placeholder*="账号"]',
            'input[placeholder*="帐号"]',
            'input[placeholder*="用户名"]',
            'input[placeholder*="用户"]',
            'input[placeholder*="邮箱"]',
            'input[name*="username" i]',
            'input[name*="userName" i]',
            'input[name*="account" i]',
            'input[name*="login" i]',
            'input[name*="email" i]',
            'input[id*="username" i]',
            'input[id*="userName" i]',
            'input[id*="account" i]',
            'input[id*="login" i]',
            'input[id*="email" i]',
            'input[autocomplete="username"]'
        ]);
    }

    function findDPSCaptchaInput(root = document) {
        // 第一优先级：明确的验证码语义。
        return findDPSVisibleInRoot(root, [
            'input#form_item_inputCode',
            'input[placeholder*="验证码"]',
            'input[placeholder*="校验码"]',
            'input[placeholder*="图形码"]',
            'input[name*="captcha" i]',
            'input[id*="captcha" i]',
            'input[name*="verify" i]',
            'input[id*="verify" i]',
            'input[name*="verification" i]',
            'input[id*="verification" i]',
            'input[name*="code" i]',
            'input[id*="code" i]'
        ]);
    }

    function findDPSLoginButton(root = document) {
        const preferred = root.querySelector(
            'form.platform-login-form button.login-submit, button.login-submit'
        );
        if (preferred && isVisible(preferred)) return preferred;

        const candidates = root.querySelectorAll(
            'button,a,[role="button"],input[type="submit"],input[type="button"],.el-button,.ant-btn,.ivu-btn,.arco-btn,div,span'
        );
        for (const element of candidates) {
            if (!isVisible(element)) continue;
            if (normalizeText(element.innerText || element.textContent || element.value) !== '登录') continue;
            return element.closest(
                'button,a,[role="button"],input[type="submit"],input[type="button"],.el-button,.ant-btn,.ivu-btn,.arco-btn'
            ) || element;
        }
        return null;
    }

    function findDPSEnterButton() {
        // DPS 欢迎页真实 DOM：
        // <button class="enter-btn" type="button"><span>进入平台</span>...</button>
        // 优先按真实 class 精确命中，避免文字查找受图标/翻译插件/额外节点影响。
        const directSelectors = [
            '.platform-login-page button.enter-btn',
            '.platform-login-page .enter-btn',
            '.welcome-panel button.enter-btn',
            'button.enter-btn'
        ];

        for (const selector of directSelectors) {
            const element = document.querySelector(selector);
            if (element && isVisible(element)) return element;
        }

        // DOM class 将来变化时的文字兜底，只接受真正可点击元素。
        const candidates = document.querySelectorAll(
            'button,a,[role="button"],input[type="button"],input[type="submit"]'
        );
        for (const element of candidates) {
            if (!isVisible(element)) continue;
            if (normalizeText(element.innerText || element.textContent || element.value) !== '进入平台') continue;
            return element;
        }

        return null;
    }

    function tryEnterDPSPlatform() {
        const enterButton = findDPSEnterButton();
        if (!enterButton) return false;

        // 找到了欢迎页按钮，即使处于冷却期也返回 true，
        // 防止后续把欢迎页误当作登录表单继续处理。
        if (Date.now() - dpsEnterClickedAt < getSettings().dpsEnterCooldown) return true;

        dpsEnterClickedAt = Date.now();
        log('检测到 DPS 欢迎页，精确点击 .enter-btn');

        try {
            // Vue 原生 button 的 click() 最稳定；不依赖坐标，也不受遮罩层影响。
            enterButton.focus?.({ preventScroll: true });
            enterButton.click();
        } catch (error) {
            warn('DPS “进入平台”直接点击失败，使用鼠标事件兜底', error);
            try {
                enterButton.dispatchEvent(new MouseEvent('mousedown', {
                    bubbles: true, cancelable: true, view: window
                }));
                enterButton.dispatchEvent(new MouseEvent('mouseup', {
                    bubbles: true, cancelable: true, view: window
                }));
                enterButton.dispatchEvent(new MouseEvent('click', {
                    bubbles: true, cancelable: true, view: window
                }));
            } catch (fallbackError) {
                warn('DPS “进入平台”鼠标事件兜底失败', fallbackError);
            }
        }

        return true;
    }

    function getDPSLoginUI() {
        // 云程平台只在 /login 页面识别登录 UI；业务页面绝不扫描账号/密码/验证码控件。
        if (!isRealLoginPage(currentSystem)) return null;

        // 核心原则：先用“密码框 + 登录按钮 + 小型局部表单”确认这里确实像登录区，
        // 再允许在这个局部容器内做顺序兜底。
        const passwords = [...document.querySelectorAll('input[type="password"]')].filter(isVisible);

        for (const passwordInput of passwords) {
            let root = passwordInput.parentElement;
            let depth = 0;

            while (root && root !== document.body && root !== document.documentElement && depth < 14) {
                const loginButton = findDPSLoginButton(root);
                const visibleInputs = getDPSVisibleInputs(root);
                const passwordInputs = visibleInputs.filter(el => String(el.type || '').toLowerCase() === 'password');

                // 登录区域通常只有 3 个左右输入框。限制数量和密码框个数，避免业务配置大表单误判。
                const looksLikeCompactLoginForm =
                    loginButton &&
                    visibleInputs.length >= 2 &&
                    visibleInputs.length <= 6 &&
                    passwordInputs.length === 1 &&
                    passwordInputs[0] === passwordInput;

                if (looksLikeCompactLoginForm) {
                    let usernameInput = findDPSUsernameInput(root);
                    let captchaInput = findDPSCaptchaInput(root);

                    // 如果页面没有明确 placeholder/name，仅在已确认的登录小表单内部按顺序兜底。
                    const passwordIndex = visibleInputs.indexOf(passwordInput);

                    if (!usernameInput) {
                        const beforePassword = visibleInputs.slice(0, Math.max(0, passwordIndex)).filter(el => {
                            const type = String(el.type || 'text').toLowerCase();
                            return el !== passwordInput && ['text', 'email', 'tel', ''].includes(type);
                        });
                        usernameInput = beforePassword[beforePassword.length - 1] || null;
                    }

                    if (!captchaInput) {
                        const afterPassword = visibleInputs.slice(passwordIndex + 1).filter(el => {
                            const type = String(el.type || 'text').toLowerCase();
                            if (el === usernameInput || el === passwordInput) return false;
                            return ['text', 'tel', 'number', ''].includes(type);
                        });

                        // 优先选择 maxlength=4/6 的输入框；否则选密码框之后的最后一个普通输入框。
                        captchaInput = afterPassword.find(el => ['4', '6'].includes(String(el.maxLength > 0 ? el.maxLength : el.getAttribute('maxlength') || '')))
                            || afterPassword[afterPassword.length - 1]
                            || null;
                    }

                    if (
                        usernameInput &&
                        captchaInput &&
                        usernameInput !== passwordInput &&
                        captchaInput !== passwordInput &&
                        captchaInput !== usernameInput
                    ) {
                        return { root, usernameInput, passwordInput, captchaInput, loginButton };
                    }
                }

                root = root.parentElement;
                depth += 1;
            }
        }

        // /login 已经是强 URL 指纹，因此当页面结构变化、局部父容器识别失败时，
        // 允许仅在该页面做一次全页兜底，避免验证码输入完成后因 DOM 层级变化找不到登录按钮。
        const passwordInput = passwords[0] || null;
        const loginButton = findDPSLoginButton(document);
        if (!passwordInput || !loginButton) return null;

        const visibleInputs = getDPSVisibleInputs(document);
        const passwordIndex = visibleInputs.indexOf(passwordInput);
        let usernameInput = findDPSUsernameInput(document);
        let captchaInput = findDPSCaptchaInput(document);

        if (!usernameInput && passwordIndex > 0) {
            const beforePassword = visibleInputs.slice(0, passwordIndex).filter(el => {
                const type = String(el.type || 'text').toLowerCase();
                return el !== passwordInput && ['text', 'email', 'tel', ''].includes(type);
            });
            usernameInput = beforePassword[beforePassword.length - 1] || null;
        }

        if (!captchaInput && passwordIndex >= 0) {
            const afterPassword = visibleInputs.slice(passwordIndex + 1).filter(el => {
                const type = String(el.type || 'text').toLowerCase();
                if (el === usernameInput || el === passwordInput) return false;
                return ['text', 'tel', 'number', ''].includes(type);
            });
            captchaInput = afterPassword.find(el => ['4', '6'].includes(String(el.maxLength > 0 ? el.maxLength : el.getAttribute('maxlength') || '')))
                || afterPassword[afterPassword.length - 1]
                || null;
        }

        if (!usernameInput || !captchaInput || captchaInput === usernameInput || captchaInput === passwordInput) return null;
        return { root: document, usernameInput, passwordInput, captchaInput, loginButton };
    }

    function submitDPSLogin() {
        if (!isRealLoginPage(currentSystem)) return;

        clearTimeout(dpsSubmitTimer);
        let readinessStartedAt = 0;

        const trySubmit = () => {
            if (!isRealLoginPage(currentSystem)) return;

            const now = Date.now();
            const cooldownRemaining = 1500 - (now - dpsLastSubmitTime);
            if (cooldownRemaining > 0) {
                dpsSubmitTimer = setTimeout(trySubmit, cooldownRemaining + 20);
                return;
            }

            const ui = getDPSLoginUI();
            if (!ui) return;

            const { captchaInput, loginButton } = ui;
            const captchaValue = String(captchaInput.value || '').trim();
            if (captchaValue.length !== 4) return;

            // 登录请求期间 DPS 按钮会带 ant-btn-loading；此时继续 click 会产生重复登录请求。
            if (loginButton.classList?.contains('ant-btn-loading')) return;

            // 先补一次 change + blur，让只在失焦时校验验证码的组件完成状态同步。
            // 这一步放在按钮可用性判断之前，否则某些“失焦后才启用登录按钮”的页面会一直等不到按钮解锁。
            try {
                captchaInput.dispatchEvent(new Event('change', { bubbles: true }));
                captchaInput.blur();
            } catch (_) {}

            if (!readinessStartedAt) readinessStartedAt = Date.now();

            // 某些前端会在 input/change 事件后稍晚才把按钮状态更新为可提交。
            // 最多等待约 1.8 秒；这期间每 80ms 重新获取最新 DOM，避免 Vue/React 重渲染导致旧引用失效。
            if (loginButton.classList?.contains('ant-btn-loading')) return;

            const disabled = !!(
                loginButton.disabled ||
                loginButton.getAttribute?.('disabled') !== null ||
                loginButton.getAttribute?.('aria-disabled') === 'true' ||
                loginButton.classList?.contains('is-disabled') ||
                loginButton.classList?.contains('disabled')
            );

            if (disabled && Date.now() - readinessStartedAt < 1800) {
                dpsSubmitTimer = setTimeout(trySubmit, 80);
                return;
            }

            dpsLastSubmitTime = Date.now();
            log('验证码已输入 4 位，自动点击登录');

            try {
                // 云程登录页优先直接 click()，避免额外鼠标事件干扰框架自身的按钮处理。
                loginButton.focus?.({ preventScroll: true });
                loginButton.click();
                return;
            } catch (error) {
                warn('DPS 登录按钮直接点击失败，尝试表单提交', error);
            }

            const form = loginButton.closest?.('form') || captchaInput.closest('form');
            if (form) {
                try {
                    if (typeof form.requestSubmit === 'function') form.requestSubmit(loginButton.matches?.('button,input[type="submit"]') ? loginButton : undefined);
                    else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
                    return;
                } catch (_) {}
            }

            // 最后兜底：在验证码框上模拟 Enter。
            try {
                captchaInput.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
                    bubbles: true, cancelable: true
                }));
                captchaInput.dispatchEvent(new KeyboardEvent('keyup', {
                    key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
                    bubbles: true, cancelable: true
                }));
            } catch (_) {}
        };

        dpsSubmitTimer = setTimeout(trySubmit, getSettings().captchaSubmitDelay);
    }

    function handleDPSLogin(system, account) {
        // 云程自动登录严格限制在 /login；离开登录页后不读取、不聚焦、不修改任何输入框。
        if (!isRealLoginPage(system)) return false;

        const ui = getDPSLoginUI();
        if (!ui) return false;

        const { usernameInput, passwordInput, captchaInput } = ui;

        if (usernameInput.value !== account.username) setInputValue(usernameInput, account.username);
        if (passwordInput.value !== account.password) setInputValue(passwordInput, account.password);

        const settings = getSettings();
        const hasOcrKey = String(settings.ocrApiKey || '').trim().length > 0;

        if (settings.ocrEnabled && hasOcrKey) {
            tryRunDPSCaptchaOCR();
            return false;
        }

        if (settings.ocrEnabled && !hasOcrKey && !dpsOcrKeyWarned) {
            dpsOcrKeyWarned = true;
            toast('验证码自动识别未配置 API Key，已切换为人工输入', 3600);
        }

        if (!captchaInput.value && document.activeElement !== captchaInput) captchaInput.focus();
        if (String(captchaInput.value || '').trim().length === 4) submitDPSLogin();
        return false;
    }

    // 使用 document 捕获阶段监听，避免验证码组件重渲染后监听失效。
    function handleDPSCaptchaChanged(event) {
        if (currentSystem.type !== 'dps' || !isRealLoginPage(currentSystem)) return;
        if (!(event.target instanceof HTMLInputElement)) return;

        const ui = getDPSLoginUI();
        if (!ui || event.target !== ui.captchaInput) return;

        if (String(ui.captchaInput.value || '').trim().length === 4) submitDPSLogin();
    }

    document.addEventListener('input', handleDPSCaptchaChanged, true);
    document.addEventListener('keyup', event => {
        if (event.key === 'Enter') return;
        handleDPSCaptchaChanged(event);
    }, true);
    document.addEventListener('change', handleDPSCaptchaChanged, true);

    document.addEventListener('keydown', event => {
        if (currentSystem.type !== 'dps' || !isRealLoginPage(currentSystem) || event.key !== 'Enter') return;
        if (!(event.target instanceof HTMLInputElement)) return;

        const ui = getDPSLoginUI();
        if (!ui) return;
        if (event.target === ui.captchaInput && String(ui.captchaInput.value || '').trim().length === 4) submitDPSLogin();
    }, true);

    // =============================================================
    // 总登录入口
    // =============================================================

    function checkLogin() {
        if (!isEnabled()) return;

        // 云程平台只在精确 /login 页面运行自动登录；其他业务 URL 直接退出。
        if (currentSystem.type === 'dps') {
            if (!isRealLoginPage(currentSystem)) return;
            if (tryEnterDPSPlatform()) return;

            const account = getActiveAccount();
            if (!account) return;

            handleDPSLogin(currentSystem, account);
            return;
        }

        const account = getActiveAccount();
        if (!account) return;

        if (loggingIn) return;
        const now = Date.now();
        if (now - lastAttempt < getSettings().loginCooldown) return;

        let detected = false;
        if (currentSystem.type === 'standard') detected = handleStandardLogin(currentSystem, account);
        else if (currentSystem.type === 'fineui') detected = handleFineUILogin(currentSystem, account);

        if (detected) {
            loggingIn = true;
            lastAttempt = now;
            setTimeout(() => { loggingIn = false; }, 3500);
        }
    }

    // =============================================================
    // 初始化 / 精简油猴菜单
    // =============================================================

    migrateLegacyAccount();

    const activeMenuAccount = getActiveAccount();
    GM_registerMenuCommand(
        `🔄 切换账号${activeMenuAccount ? `（${activeMenuAccount.name}）` : ''}`,
        switchAccount
    );
    GM_registerMenuCommand('⚙ 账号与自动登录设置', openSettingsPanel);

    log(`已启动：${currentSystem.name}`);

    [250, 700, 1500, 3000].forEach(delay => setTimeout(checkLogin, delay));

    const observer = new MutationObserver(() => {
        clearTimeout(mutationTimer);
        mutationTimer = setTimeout(checkLogin, 120);
    });

    observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class']
    });

    setInterval(checkLogin, CHECK_INTERVAL);
})();
