/* (C) Unity Office 2026, All Rights Reserved */
/*
 * Unity editor recovery.
 *
 * Collabora reports a dead socket or an expired WOPI/Drive session as a
 * blocking modal ("Well, this is embarrassing, we cannot connect..."). The
 * portal already knows how to mint a fresh session, so this shell-level layer
 * suppresses the raw dialog and reopens through /api/editor/open instead.
 *
 * The engine build exposes window.UnityOffice before firing those dialogs.
 * A narrow L.Evented fallback is installed only for older cached engine builds.
 */
(function () {
	'use strict';

	window.__UNITY_RECOVERY_ACTIVE = true;

	var VERSION = '20261223-singlemodal1';
	var RECOVERY_KEY = 'unity_editor_recovery_at_v2';
	var COUNT_KEY = 'unity_editor_recovery_count_v2';
	var MAX_ATTEMPTS = 2;
	var RECOVERY_WINDOW_MS = 10 * 60 * 1000;
	var COALESCE_MS = 2000;
	var OVERLAY_ID = 'unity-reconnect-overlay';
	var STYLE_ID = 'unity-reconnect-style';
	var STRAIGHTEN_ID = 'unity-straighten-image';
	var IMAGE_STYLE_ID = 'unity-image-guard-style';

	var SCRIPT_SRC = '';
	try {
		if (document.currentScript && document.currentScript.src) SCRIPT_SRC = document.currentScript.src;
	} catch (e) {}
	if (!SCRIPT_SRC) {
		try {
			var scriptEls = document.getElementsByTagName('script');
			for (var si = scriptEls.length - 1; si >= 0; si--) {
				if (scriptEls[si].src && /recovery\.js(?:[?#]|$)/.test(scriptEls[si].src)) {
					SCRIPT_SRC = scriptEls[si].src;
					break;
				}
			}
		} catch (e) {}
	}
	var lastShellCheckAt = 0;
	var shellReloading = false;

	// Older tabs stay open for days and keep the recovery script they loaded
	// at open time. Re-check the served script version after deploys so a tab
	// running a fixed older script cannot keep showing the stale reconnect
	// fallback forever. This only runs in versions that include the check;
	// tabs older than this still need one manual reload/close.
	function checkShellVersion(force) {
		if (shellReloading || !SCRIPT_SRC || typeof fetch !== 'function') return;
		var now = Date.now();
		var minGap = force ? 30000 : 180000;
		if (now - lastShellCheckAt < minGap) return;
		lastShellCheckAt = now;
		try {
			var probe = new URL(SCRIPT_SRC, window.location.href);
			probe.searchParams.set('_unity_shell_check', String(now));
			fetch(probe.toString(), { cache: 'no-store', credentials: 'same-origin' })
				.then(function (res) { return res && res.ok ? res.text() : ''; })
				.then(function (text) {
					if (!text) return;
					var match = /var\s+VERSION\s*=\s*['"]([^'"]+)['"]/.exec(text);
					if (match && match[1] && match[1] !== VERSION) {
						if (ownerTrashModalActive()) return;
						shellReloading = true;
						try {
							sessionStorage.setItem('unity_editor_shell_reload', match[1]);
						} catch (e) {}
						window.location.reload();
					}
				})
				.catch(function () {});
		} catch (e) {}
	}

	var params = null;
	try { params = new URLSearchParams(window.location.search); } catch (e) {}

	function param(name) {
		try { return (params && params.get(name)) || ''; } catch (e) { return ''; }
	}

	var portalOrigin = param('unity_portal_origin');
	var reopenRaw = param('unity_reopen');
	var backRaw = param('unity_back');
	var cleanRaw = param('unity_clean');

	if (!portalOrigin && reopenRaw) {
		try { portalOrigin = new URL(reopenRaw, window.location.href).origin; } catch (e) {}
	}

	function sameOrigin(url, origin) {
		if (!origin) return true;
		try { return new URL(url).origin === origin; } catch (e) { return false; }
	}

	function validReopen(raw) {
		if (!raw) return '';
		try {
			var url = new URL(raw, portalOrigin || window.location.href);
			if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
			if (url.pathname.replace(/\/+$/, '') !== '/api/editor/open') return '';
			if (!sameOrigin(url.toString(), portalOrigin)) return '';
			return url.toString();
		} catch (e) { return ''; }
	}

	function validBack(raw) {
		if (!raw) return '';
		try {
			var url = new URL(raw, portalOrigin || window.location.href);
			if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
			if (!sameOrigin(url.toString(), portalOrigin)) return '';
			return url.toString();
		} catch (e) { return ''; }
	}

	function reopenUrl() {
		// The rename controller rewrites unity_reopen in place after a commit.
		// Re-read the current URL so recovery follows the renamed doc instead
		// of the pre-rename snapshot captured at load time.
		var currentReopen = '';
		try { currentReopen = new URLSearchParams(window.location.search).get('unity_reopen') || ''; } catch (e) {}
		var url = validReopen(currentReopen || reopenRaw);
		if (url) return url;
		if (cleanRaw && cleanRaw.charAt(0) === '/') {
			try {
				var clean = new URL(cleanRaw, portalOrigin || window.location.origin);
				if (sameOrigin(clean.toString(), portalOrigin)) return clean.toString();
			} catch (e) {}
		}
		return '';
	}

	function backUrl() {
		return validBack(backRaw) || portalOrigin || '/';
	}

	function currentEditorUrl() {
		try {
			var url = new URL(window.location.href);
			if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
			return url.toString();
		} catch (e) {
			return '';
		}
	}

	function readonlyUrl(url) {
		if (!url) return url;
		try {
			var parsed = new URL(url);
			parsed.searchParams.set('readonly', '1');
			return parsed.toString();
		} catch (e) {
			return url + (url.indexOf('?') === -1 ? '?' : '&') + 'readonly=1';
		}
	}

	function ownerTrashModalActive() {
		try {
			if (window.__unityOwnerTrashModal) return true;
			var el = document.getElementById('unity-owner-trash-overlay');
			if (!el) return false;
			if (el.classList.contains('unity-show')) return true;
			var cs = window.getComputedStyle(el);
			return cs.display !== 'none' && cs.visibility !== 'hidden';
		} catch (e) {
			return false;
		}
	}

	var lastRecoveryAt = 0;

	function attempts() {
		var now = Date.now();
		var last = 0;
		var count = 0;
		try {
			last = parseInt(window.sessionStorage.getItem(RECOVERY_KEY) || '0', 10);
			count = parseInt(window.sessionStorage.getItem(COUNT_KEY) || '0', 10);
		} catch (e) {}
		if (!isFinite(last) || now - last > RECOVERY_WINDOW_MS) count = 0;
		return { count: isFinite(count) && count > 0 ? count : 0 };
	}

	function recordAttempt(count) {
		try {
			window.sessionStorage.setItem(RECOVERY_KEY, String(Date.now()));
			window.sessionStorage.setItem(COUNT_KEY, String(count + 1));
		} catch (e) {}
	}

	function clearAttemptsLater() {
		window.setTimeout(function () {
			try {
				window.sessionStorage.removeItem(RECOVERY_KEY);
				window.sessionStorage.removeItem(COUNT_KEY);
			} catch (e) {}
		}, 15 * 1000);
	}

	function beacon(reason, attempt) {
		try {
			if (!portalOrigin) return;
			var url = new URL('/api/editor/recovery', portalOrigin).toString();
			var body = JSON.stringify({
				reason: reason,
				attempt: attempt,
				version: VERSION,
			});
			if (navigator.sendBeacon) {
				navigator.sendBeacon(url, new Blob([body], { type: 'text/plain;charset=UTF-8' }));
			}
		} catch (e) {}
	}

	function classify(message) {
		if (!message) return '';
		var text = String(message);
		if (/could not be locked|opened in read-only mode/i.test(text)) return 'lock';
		if (/unauthori[sz]ed wopi host|failed to read document from storage|drive session expired/i.test(text))
			return 'storage';
		if (/we cannot connect to your document|failed to establish socket connection|server has been disconnected/i.test(text))
			return 'connect';
		return '';
	}

	function notifyParent(message) {
		try {
			if (window.parent && window.parent !== window) {
				window.parent.postMessage({ type: 'unity-editor-error', message: String(message || '') }, '*');
			}
		} catch (e) {}
	}

	function ensureStyles() {
		if (document.getElementById(STYLE_ID)) return;
		var style = document.createElement('style');
		style.id = STYLE_ID;
		style.textContent = [
			'#' + OVERLAY_ID + '{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.55);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;}',
			'#' + OVERLAY_ID + ' .unity-reconnect-card{min-width:280px;max-width:430px;background:#fff;border-radius:16px;padding:28px 32px;text-align:center;box-shadow:0 24px 60px rgba(15,23,42,.35);color:#0f172a;}',
			'#' + OVERLAY_ID + ' .unity-reconnect-spinner{width:28px;height:28px;margin:0 auto 16px;border:3px solid #dbe3ef;border-top-color:#2563eb;border-radius:50%;animation:unity-spin .8s linear infinite;}',
			'@keyframes unity-spin{to{transform:rotate(360deg)}}',
			'#' + OVERLAY_ID + ' .unity-reconnect-title{font-size:17px;font-weight:700;margin-bottom:6px;}',
			'#' + OVERLAY_ID + ' .unity-reconnect-text{font-size:14px;line-height:1.5;color:#475569;}',
			'#' + OVERLAY_ID + ' .unity-reconnect-actions{display:flex;gap:10px;justify-content:center;margin-top:18px;flex-wrap:wrap;}',
			'#' + OVERLAY_ID + ' button{border:0;border-radius:10px;padding:10px 16px;font-size:14px;font-weight:600;cursor:pointer;background:#2563eb;color:#fff;}',
			'#' + OVERLAY_ID + ' button.secondary{background:#eef2f7;color:#0f172a;}',
			'#' + OVERLAY_ID + ' button:hover{filter:brightness(.96);}'
		].join('');
		(document.head || document.documentElement).appendChild(style);
	}

	function overlay() {
		ensureStyles();
		var el = document.getElementById(OVERLAY_ID);
		if (!el) {
			el = document.createElement('div');
			el.id = OVERLAY_ID;
			(document.body || document.documentElement).appendChild(el);
		}
		return el;
	}

	function showReconnecting(message) {
		if (ownerTrashModalActive()) return;
		var el = overlay();
		el.innerHTML =
			'<div class="unity-reconnect-card">' +
			'<div class="unity-reconnect-spinner"></div>' +
			'<div class="unity-reconnect-title">Reconnecting\u2026</div>' +
			'<div class="unity-reconnect-text">' + message + '</div>' +
			'</div>';
	}

	function showFallback(title, message, allowReadonly, retryUrl) {
		if (ownerTrashModalActive()) return;
		var el = overlay();
		var retry = retryUrl || '';
		el.innerHTML =
			'<div class="unity-reconnect-card">' +
			'<div class="unity-reconnect-title">' + title + '</div>' +
			'<div class="unity-reconnect-text">' + message + '</div>' +
			'<div class="unity-reconnect-actions">' +
			(retry ? '<button id="unity-retry">Retry editing</button>' : '') +
			(allowReadonly ? '<button id="unity-open-readonly" class="secondary">Open read-only</button>' : '') +
			'<button id="unity-back" class="secondary">Back to Drive</button>' +
			'</div></div>';

		var retryButton = document.getElementById('unity-retry');
		if (retryButton) {
			retryButton.onclick = function () {
				window.location.replace(retry || backUrl());
			};
		}
		var readonly = document.getElementById('unity-open-readonly');
		if (readonly) {
			readonly.onclick = function () {
				var target = readonlyUrl(reopenUrl()) || backUrl();
				window.location.replace(target);
			};
		}
		var back = document.getElementById('unity-back');
		if (back) back.onclick = function () { window.location.replace(backUrl()); };
	}

	function go(reason, attempt) {
		if (ownerTrashModalActive()) return;
		var target = reason === 'lock' ? currentEditorUrl() : reopenUrl();
		if (!target) {
			showFallback(
				'Reconnect failed',
				'We could not reopen this document automatically. Please go back and open it again.',
				reason === 'lock',
				''
			);
			return;
		}

		beacon(reason, attempt);

		if (reason === 'lock') {
			// A lock failure is usually caused by the engine invalidating its
			// in-memory access token or by an old session that is still closing
			// after a permission change. Reloading the current editor clears that
			// state and is the recovery users already perform manually. Opening
			// /api/editor/open instead creates a new session while the old locked
			// session is still closing, which loops into "Still reconnecting".
			// Give the old socket a little longer to release on the second try.
			var delay = attempt >= 1 ? 2200 : 1200;
			showReconnecting('Your last saved version is safe. Reloading the editor\u2026');
			window.setTimeout(function () {
				if (ownerTrashModalActive()) return;
				window.location.reload();
			}, delay);
			return;
		}

		if (attempt === 1) {
			showReconnecting('Your last saved version is safe. Reopening the editor\u2026');
			window.setTimeout(function () {
				if (ownerTrashModalActive()) return;
				window.location.replace(target);
			}, 800);
		} else {
			// First attempt is fully silent: the browser only shows the normal
			// editor loading screen.
			window.setTimeout(function () {
				if (ownerTrashModalActive()) return;
				window.location.replace(target);
			}, 250);
		}
	}

	function recover(reason) {
		if (ownerTrashModalActive()) return;
		var now = Date.now();
		if (now - lastRecoveryAt < COALESCE_MS) return;
		lastRecoveryAt = now;

		if (navigator.onLine === false) {
			showFallback(
				'You are offline',
				'Reconnect to the network and click Retry. Your last saved version is safe in Drive.',
				reason === 'lock',
				reason === 'lock' ? currentEditorUrl() : reopenUrl()
			);
			return;
		}

		var state = attempts();
		var maxAttempts = MAX_ATTEMPTS;
		if (state.count >= maxAttempts) {
			showFallback(
				reason === 'lock' ? 'Document is still locked' : 'Still reconnecting',
				reason === 'lock'
					? 'Another session may still hold this document. Retry to open it for editing, or open read-only without losing your last saved version.'
					: 'We could not restore the editor session automatically. Your last saved version is safe in Drive.',
				reason === 'lock',
				reason === 'lock' ? currentEditorUrl() : reopenUrl()
			);
			return;
		}

		recordAttempt(state.count);
		go(reason, state.count);
	}

	function handleEditorError(error) {
		if (!error || !error.msg) return false;
		if (ownerTrashModalActive()) return true;
		var reason = classify(error.msg);
		if (!reason) return false;
		recover(reason);
		return true;
	}

	window.UnityOffice = window.UnityOffice || {};
	window.UnityOffice.version = VERSION;
	window.UnityOffice.handleEditorError = handleEditorError;
	window.UnityOffice.onEditorDisconnected = function (detail) {
		if (ownerTrashModalActive()) return true;
		var message = detail && detail.message ? detail.message : '';
		var reason = classify(message) || 'connect';
		recover(reason);
		return true;
	};

	// Compatibility shim for an older cached engine image that does not call
	// the native window.UnityOffice hook. New builds set the marker in
	// Socket.ts before the editor starts and skip this patch.
	function installLegacyPatch() {
		if (window.__UNITY_ENGINE_HAS_RECOVERY_HOOK) return;
		var L = window.L;
		if (!L || !L.Evented || !L.Evented.prototype || L.Evented.prototype.__unityRecovery)
			return;
		var original = L.Evented.prototype.fire;
		L.Evented.prototype.fire = function (type, data) {
			if (type === 'error' && handleEditorError(data)) return this;
			return original.apply(this, arguments);
		};
		L.Evented.prototype.__unityRecovery = true;
	}

	// Permission.js shows lock failures through uiManager.showConfirmModal(),
	// not through map.fire('error'). Intercept the confirmation before the
	// JSDialog is built so the user never sees the raw "could not be locked"
	// dialog.
	function installLockModalHook() {
		var ui = window.app && window.app.map && window.app.map.uiManager;
		if (!ui || typeof ui.showConfirmModal !== 'function' || ui.__unityLockModalHook)
			return;
		ui.__unityLockModalHook = true;
		var original = ui.showConfirmModal;
		ui.showConfirmModal = function (id, title, message, buttonText, callback, hideCancelButton) {
			var text = String(message || '');
			if (
				id === 'lock_failed_message' ||
				/could not be locked|opened in read-only mode/i.test(text)
			) {
				recover('lock');
				return;
			}
			return original.apply(this, arguments);
		};
	}

	var DIALOG_SELECTOR =
		'.jsdialog-window, .jsdialog-overlay, .jsdialog-container, .jsdialog, ' +
		'.ui-dialog, .ui-dialog-content, .cool-dialog, .modal-dialog, ' +
		'.vex, .vex-content, .modal, [role="dialog"]';

	function lockDialogInNode(node) {
		if (!node || node.nodeType !== 1) return false;
		var candidates = [];
		try {
			if (node.matches && node.matches(DIALOG_SELECTOR)) candidates.push(node);
			if (node.querySelectorAll) {
				var found = node.querySelectorAll(DIALOG_SELECTOR);
				for (var i = 0; i < found.length; i++) candidates.push(found[i]);
			}
		} catch (e) {
			return false;
		}

		for (var j = 0; j < candidates.length; j++) {
			var el = candidates[j];
			if (!el || !el.isConnected) continue;
			var text = String(el.textContent || '').trim();
			var isLock = /could not be locked|opened in read-only mode/i.test(text);
			var isStorage = /unauthori[sz]ed wopi host|failed to read document|drive session expired/i.test(text);
			var isConnect = /we cannot connect to your document|failed to establish socket connection|server has been disconnected/i.test(text);
			if (!isLock && !isStorage && !isConnect) continue;
			var modal =
				el.closest('.jsdialog-window') ||
				el.closest('.jsdialog-overlay') ||
				el.closest('.ui-dialog') ||
				el.closest('.cool-dialog') ||
				el.closest('.modal-dialog') ||
				el.closest('.vex-content') ||
				el.closest('.vex') ||
				el.closest('.modal') ||
				el.closest('[role="dialog"]') ||
				el;
			if (modal && modal.isConnected) {
				try { modal.remove(); } catch (e) {}
			}
			if (ownerTrashModalActive()) return true;
			if (isLock) {
				recover('lock');
			} else {
				notifyParent(text);
				recover(isStorage ? 'storage' : 'connect');
			}
			return true;
		}
		return false;
	}

	// MutationObserver catches the lock JSDialog before it can be painted.
	// The bounded poll below is only a fallback for dialogs already in the DOM
	// or inserted without a childList mutation we can see.
	function installLockDialogObserver() {
		if (window.__UNITY_LOCK_OBSERVER) return;
		window.__UNITY_LOCK_OBSERVER = true;

		if (typeof window.MutationObserver === 'function') {
			var observer = new MutationObserver(function (mutations) {
				for (var i = 0; i < mutations.length; i++) {
					var mutation = mutations[i];
					if (mutation.type === 'characterData') {
						var parentEl = mutation.target && mutation.target.parentElement;
						if (parentEl && lockDialogInNode(parentEl)) return;
						continue;
					}
					if (mutation.type !== 'childList' || !mutation.addedNodes) continue;
					for (var j = 0; j < mutation.addedNodes.length; j++) {
						if (lockDialogInNode(mutation.addedNodes[j])) return;
					}
				}
			});
			var startObserving = function () {
				if (document.body) observer.observe(document.body, { childList: true, subtree: true, characterData: true });
			};
			if (document.body) startObserving();
			else document.addEventListener('DOMContentLoaded', startObserving);
		}

		var polls = 0;
		var pollTimer = window.setInterval(function () {
			polls++;
			if (!document.hidden) lockDialogInNode(document.body);
			if (polls >= 600) window.clearInterval(pollTimer);
		}, 500);
	}

	function ensureImageStyles() {
		if (document.getElementById(IMAGE_STYLE_ID)) return;
		var style = document.createElement('style');
		style.id = IMAGE_STYLE_ID;
		style.textContent = [
			'#' + STRAIGHTEN_ID + '{position:fixed;top:132px;right:24px;z-index:2147482000;display:inline-flex;align-items:center;gap:8px;border:1px solid rgba(255,255,255,.18);border-radius:999px;background:#2563eb;color:#fff;padding:9px 14px;font:600 13px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-shadow:0 10px 24px rgba(15,23,42,.22);cursor:pointer;}',
			'#' + STRAIGHTEN_ID + ':hover{filter:brightness(.96);}',
			'#' + STRAIGHTEN_ID + '[hidden]{display:none;}',
			'#' + STRAIGHTEN_ID + ' svg{width:16px;height:16px;flex:0 0 auto;}'
		].join('');
		(document.head || document.documentElement).appendChild(style);
	}

	function imageExtra() {
		var gs =
			window.app &&
			window.app.definitions &&
			window.app.definitions.graphicSelection;
		var extra = gs && gs.extraInfo;
		if (!extra) return null;
		return extra.graphicExtension || extra.isWriterGraphic ? extra : null;
	}

	function editorIsEditable() {
		var map = window.app && window.app.map;
		if (!map) return false;
		if (typeof map.isEditMode === 'function' && !map.isEditMode()) return false;
		if (window.app && typeof window.app.isReadOnly === 'function' && window.app.isReadOnly())
			return false;
		return true;
	}

	function updateStraightenButton() {
		var button = document.getElementById(STRAIGHTEN_ID);
		if (!button) return;
		var gs =
			window.app &&
			window.app.definitions &&
			window.app.definitions.graphicSelection;
		var extra = imageExtra();
		var angle = gs ? Number(gs.selectionAngle) || 0 : 0;
		var normalized = ((angle % 36000) + 36000) % 36000;
		var show =
			!!gs &&
			gs.hasActiveSelection() &&
			!!extra &&
			editorIsEditable() &&
			normalized > 1 &&
			normalized < 35999;
		if (show) button.removeAttribute('hidden');
		else button.setAttribute('hidden', '');
	}

	function straightenSelectedImage() {
		var gs =
			window.app &&
			window.app.definitions &&
			window.app.definitions.graphicSelection;
		if (
			!gs ||
			!gs.hasActiveSelection() ||
			!gs.rectangle ||
			!imageExtra() ||
			!editorIsEditable()
		)
			return;
		var center = gs.rectangle.center;
		window.app.map.sendUnoCommand('.uno:TransformDialog', {
			TransformRotationAngle: { type: 'long', value: 0 },
			TransformRotationX: { type: 'long', value: center[0] },
			TransformRotationY: { type: 'long', value: center[1] }
		});
		var button = document.getElementById(STRAIGHTEN_ID);
		if (button) button.setAttribute('hidden', '');
	}

	function installStraightenButton() {
		if (!window.app || !window.app.definitions) return false;
		if (document.getElementById(STRAIGHTEN_ID)) {
			updateStraightenButton();
			return true;
		}
		ensureImageStyles();
		var button = document.createElement('button');
		button.id = STRAIGHTEN_ID;
		button.type = 'button';
		button.setAttribute('aria-label', 'Straighten image');
		button.innerHTML =
			'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
			'<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"></path>' +
			'<path d="M21 3v5h-5"></path>' +
			'<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"></path>' +
			'<path d="M3 21v-5h5"></path>' +
			'</svg><span>Straighten image</span>';
		button.onclick = straightenSelectedImage;
		button.setAttribute('hidden', '');
		(document.body || document.documentElement).appendChild(button);

		if (!window.__UNITY_STRAIGHTEN_TIMER) {
			window.__UNITY_STRAIGHTEN_TIMER = window.setInterval(
				updateStraightenButton,
				500
			);
		}
		updateStraightenButton();
		return true;
	}

	// An idle/unloaded document can come back with the notebookbar tabs hidden
	// (permission briefly switched to view during the reconnect). Once the map
	// is editable again, re-show the tabs instead of leaving the editor with a
	// blank top bar.
	function installToolbarGuard() {
		if (window.__UNITY_TOOLBAR_GUARD) return;
		window.__UNITY_TOOLBAR_GUARD = true;

		function tabsVisible() {
			var tabs = document.querySelector('.ui-tabs.notebookbar');
			if (!tabs) return false;
			return window.getComputedStyle(tabs).display !== 'none';
		}

		function ensureToolbar() {
			try {
				if (document.hidden) return;
				var a = window.app;
				if (!a || !a.map || !a.map._docLayer) return;
				if (typeof a.map.isEditMode !== 'function' || !a.map.isEditMode()) return;
				var nb = a.map.uiManager && a.map.uiManager.notebookbar;
				if (!nb || typeof nb.showTabs !== 'function') return;
				if (tabsVisible()) return;
				nb.showTabs();
				if (typeof nb.extend === 'function') nb.extend();
			} catch (e) {}
		}

		document.addEventListener('visibilitychange', function () {
			if (!document.hidden) window.setTimeout(ensureToolbar, 400);
		});
		window.addEventListener('pageshow', function () {
			window.setTimeout(ensureToolbar, 400);
		});
		window.setInterval(ensureToolbar, 5000);
		window.setTimeout(ensureToolbar, 1000);
	}

	var patches = 0;
	var patchTimer = window.setInterval(function () {
		patches++;
		installLegacyPatch();
		installLockModalHook();
		installStraightenButton();
		installToolbarGuard();
		if (patches >= 300) window.clearInterval(patchTimer);
	}, 100);
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', function () {
			installLegacyPatch();
			installLockModalHook();
			installStraightenButton();
			installToolbarGuard();
		});
	} else {
		installLegacyPatch();
		installLockModalHook();
		installStraightenButton();
		installToolbarGuard();
	}

	installLockDialogObserver();

	window.setInterval(function () {
		if (!document.hidden) checkShellVersion(false);
	}, 180000);
	document.addEventListener('visibilitychange', function () {
		if (!document.hidden) checkShellVersion(true);
	});
	window.addEventListener('focus', function () { checkShellVersion(true); });
	window.addEventListener('pageshow', function () { checkShellVersion(true); });

	// A successful editor session should not leave a stale attempt count that
	// makes a later, unrelated blip exhaust the retry budget.
	clearAttemptsLater();
})();
