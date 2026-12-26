/* (C) Unity Office 2026, All Rights Reserved */
/*
 * Direct top-level editor (no UOffice React page around Collabora).
 *
 * Polls the portal's /api/documents/resolve while the editor is open and
 * renders the Google-Docs-style owner-trash warning modal directly in the
 * Collabora shell:
 *   - shared file moved to owner's trash: blocking warning modal
 *   - owner permanently deletes it: keeps the owner-trash warning modal
 *   - owner restores it: closes the modal and reopens the editor with edit
 *     permission when the old tab was opened read-only
 *   - access removed without owner trash: redirect to the portal's signed
 *     /share access-request page so the recipient can ask for access again
 *
 * In iframe/page mode the React EditorNav owns this flow, so this script only
 * activates when it is the top-level document.
 */
(function () {
	'use strict';

	try {
		if (window.top !== window.self) return;
	} catch (e) {
		return;
	}

	var initialParams = (function () {
		try { return new URLSearchParams(window.location.search || ''); }
		catch (e) { return new URLSearchParams(); }
	})();

	function parseParams(raw) {
		if (!raw) return null;
		try { return new URLSearchParams(raw); } catch (e) { return null; }
	}

	function idFromUrlParam(raw) {
		if (!raw) return '';
		try {
			var u = new URL(raw, window.location.href);
			var id = u.searchParams.get('id') || u.searchParams.get('file') || u.searchParams.get('doc') || '';
			if (id) return decodeURIComponent(id);
			var wopi = u.searchParams.get('WOPISrc') || u.searchParams.get('wopisrc') || '';
			var m = /\/wopi\/files\/([^/?#]+)/.exec(wopi);
			if (m) return decodeURIComponent(m[1]);
		} catch (e) {}
		return '';
	}

	var extraParams = parseParams(initialParams.get('access_token') || '') || new URLSearchParams();
	var fileId = '';
	try {
		var wopiRaw = initialParams.get('WOPISrc') || initialParams.get('wopisrc') || '';
		if (wopiRaw) {
			var wopiUrl = new URL(wopiRaw, window.location.href);
			var m = /\/wopi\/files\/([^/?#]+)/.exec(wopiUrl.pathname);
			if (m) fileId = decodeURIComponent(m[1]);
		}
	} catch (e) {}
	if (!fileId) {
		var directId = initialParams.get('id') || initialParams.get('file') || initialParams.get('doc') || '';
		if (directId) {
			try { fileId = decodeURIComponent(directId); } catch (e) { fileId = directId; }
		}
	}
	if (!fileId) fileId = idFromUrlParam(initialParams.get('unity_reopen') || '') || idFromUrlParam(initialParams.get('unity_clean') || '');
	if (!fileId || fileId.indexOf('udrive_') !== 0) return;

	var title = extraParams.get('title') || extraParams.get('name') || initialParams.get('title') || initialParams.get('name') || '';
	var webdavPath = extraParams.get('webdavPath') || extraParams.get('webdavpath') || initialParams.get('webdavPath') || initialParams.get('webdavpath') || '';
	try {
		for (var di = 0; di < 4 && webdavPath.indexOf('%') !== -1; di++) {
			var decodedPath = decodeURIComponent(webdavPath);
			if (decodedPath === webdavPath) break;
			webdavPath = decodedPath;
		}
	} catch (e) {}
	var permission = String(initialParams.get('permission') || extraParams.get('permission') || '').toLowerCase();
	var appName = String(initialParams.get('app') || '').toLowerCase();
	if (['word', 'sheet', 'slide', 'draw'].indexOf(appName) === -1) appName = 'word';

	var portalOrigin = '';
	try {
		var portalRaw = initialParams.get('unity_portal_origin') || '';
		if (!portalRaw) portalRaw = initialParams.get('unity_reopen') || '';
		if (portalRaw) portalOrigin = new URL(portalRaw, window.location.href).origin;
	} catch (e) {}
	if (!portalOrigin) portalOrigin = window.location.origin;

	var unityClean = initialParams.get('unity_clean') || '';
	var MARKER_PREFIX = 'unity_owner_trashed_file:';
	function markerGet() {
		try { return window.localStorage.getItem(MARKER_PREFIX + fileId) === '1'; } catch (e) { return false; }
	}
	function markerSet(value) {
		try {
			if (value) window.localStorage.setItem(MARKER_PREFIX + fileId, '1');
			else window.localStorage.removeItem(MARKER_PREFIX + fileId);
		} catch (e) {}
	}

	function apiUrl(path) {
		try { return new URL(path, portalOrigin).toString(); } catch (e) { return path; }
	}
	function navigate(path) {
		try { window.location.href = new URL(path, portalOrigin).toString(); }
		catch (e) { window.location.href = path; }
	}
	function isReadOnlyPermission() {
		return permission === 'readonly' || permission === 'view' || permission === 'read';
	}
	function buildPermissionUrl(nextPermission) {
		try {
			if (unityClean && unityClean.charAt(0) === '/' && unityClean.indexOf('//') !== 0) {
				var clean = new URL(unityClean, portalOrigin);
				clean.searchParams.set('permission', nextPermission);
				clean.searchParams.delete('readonly');
				clean.searchParams.delete('isReadOnly');
				return clean.toString();
			}
			var reopenRaw = initialParams.get('unity_reopen') || '';
			if (reopenRaw) {
				var reopen = new URL(reopenRaw, window.location.href);
				if (reopen.origin === portalOrigin) {
					reopen.searchParams.set('permission', nextPermission);
					reopen.searchParams.delete('readonly');
					reopen.searchParams.delete('isReadOnly');
					return reopen.toString();
				}
			}
			var open = new URL('/api/editor/open', portalOrigin);
			open.searchParams.set('app', appName);
			open.searchParams.set('id', fileId);
			if (title) open.searchParams.set('title', title);
			if (webdavPath) open.searchParams.set('webdavPath', webdavPath);
			open.searchParams.set('permission', nextPermission);
			open.searchParams.set('shared', 'true');
			return open.toString();
		} catch (e) {
			return '';
		}
	}

	var modal = null;
	var modalMode = '';
	var modalEls = null;
	var seenOwnerTrashed = markerGet();
	var hadOwnerTrash = false;
	var isOwnerView = false;
	var modalIsOwner = false;
	var restoring = false;
	var inFlight = false;
	var cancelled = false;
	var accessRedirecting = false;

	function ensureStyles() {
		if (document.getElementById('unity-owner-trash-style')) return;
		var style = document.createElement('style');
		style.id = 'unity-owner-trash-style';
		style.textContent = [
			'#unity-owner-trash-overlay{--uot-overlay:rgba(15,23,42,.35);--uot-card-bg:#ffffff;--uot-card-fg:#18181b;--uot-card-border:rgba(0,0,0,.1);--uot-shadow:0 24px 60px rgba(15,23,42,.22);--uot-icon-bg:#fffbeb;--uot-icon-fg:#d97706;--uot-title:#18181b;--uot-desc:#52525b;--uot-file:#71717a;--uot-error:#dc2626;--uot-home-fg:#52525b;--uot-home-hover-fg:#18181b;--uot-home-hover-bg:#f4f4f5;--uot-copy-bg:#2563eb;--uot-copy-hover-bg:#1d4ed8;--uot-copy-fg:#ffffff;--uot-link-fg:#1a73e8;--uot-link-hover:#174ea6;--uot-link-hover-bg:rgba(26,115,232,.08);--uot-focus:#3b82f6;color-scheme:light;position:fixed;inset:0;z-index:2147483600;display:none;align-items:center;justify-content:center;padding:16px;background:var(--uot-overlay);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;transition:background-color .18s ease;}',
			'html[data-theme="dark"] #unity-owner-trash-overlay,html[data-bg-theme="dark"] #unity-owner-trash-overlay{--uot-overlay:rgba(0,0,0,.55);--uot-card-bg:#18181b;--uot-card-fg:#fafafa;--uot-card-border:rgba(255,255,255,.1);--uot-shadow:0 24px 60px rgba(0,0,0,.55);--uot-icon-bg:rgba(245,158,11,.12);--uot-icon-fg:#fbbf24;--uot-title:#fafafa;--uot-desc:#a1a1aa;--uot-file:#a1a1aa;--uot-error:#f87171;--uot-home-fg:#a1a1aa;--uot-home-hover-fg:#ffffff;--uot-home-hover-bg:rgba(255,255,255,.08);--uot-copy-bg:#3b82f6;--uot-copy-hover-bg:#2563eb;--uot-copy-fg:#ffffff;--uot-link-fg:#8ab4f8;--uot-link-hover:#aecbfa;--uot-link-hover-bg:rgba(138,180,248,.12);--uot-focus:#60a5fa;color-scheme:dark;}',
			'@media (prefers-color-scheme:dark){html:not([data-theme="light"]):not([data-bg-theme="light"]) #unity-owner-trash-overlay{--uot-overlay:rgba(0,0,0,.55);--uot-card-bg:#18181b;--uot-card-fg:#fafafa;--uot-card-border:rgba(255,255,255,.1);--uot-shadow:0 24px 60px rgba(0,0,0,.55);--uot-icon-bg:rgba(245,158,11,.12);--uot-icon-fg:#fbbf24;--uot-title:#fafafa;--uot-desc:#a1a1aa;--uot-file:#a1a1aa;--uot-error:#f87171;--uot-home-fg:#a1a1aa;--uot-home-hover-fg:#ffffff;--uot-home-hover-bg:rgba(255,255,255,.08);--uot-copy-bg:#3b82f6;--uot-copy-hover-bg:#2563eb;--uot-copy-fg:#ffffff;--uot-link-fg:#8ab4f8;--uot-link-hover:#aecbfa;--uot-link-hover-bg:rgba(138,180,248,.12);--uot-focus:#60a5fa;color-scheme:dark;}}',
			'#unity-owner-trash-overlay.unity-show{display:flex;}',
			'#unity-owner-trash-card{width:min(440px,100%);box-sizing:border-box;background:var(--uot-card-bg);color:var(--uot-card-fg);border:1px solid var(--uot-card-border);border-radius:24px;padding:24px;box-shadow:var(--uot-shadow);transition:background-color .18s ease,border-color .18s ease,color .18s ease,box-shadow .18s ease;}',
			'#unity-owner-trash-icon{width:40px;height:40px;border-radius:12px;background:var(--uot-icon-bg);color:var(--uot-icon-fg);display:flex;align-items:center;justify-content:center;margin-bottom:12px;transition:background-color .18s ease,color .18s ease;}',
			'#unity-owner-trash-title{font-size:18px;line-height:24px;font-weight:600;margin:0 0 8px;color:var(--uot-title);transition:color .18s ease;}',
			'#unity-owner-trash-desc{font-size:14px;line-height:1.55;color:var(--uot-desc);margin:0;transition:color .18s ease;}',
			'#unity-owner-trash-file{display:block;margin-top:10px;font-size:12px;font-weight:500;color:var(--uot-file);word-break:break-word;transition:color .18s ease;}',
			'#unity-owner-trash-error{display:none;margin-top:10px;font-size:12px;color:var(--uot-error);line-height:1.4;}',
			'#unity-owner-trash-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:20px;flex-wrap:wrap;}',
			'#unity-owner-trash-overlay .unity-owner-trash-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box !important;appearance:none !important;-webkit-appearance:none !important;border:0 !important;border-radius:12px !important;height:36px !important;min-height:36px !important;width:auto !important;padding:0 16px !important;margin:0 !important;background-image:none !important;font-family:inherit !important;font-size:12.5px !important;font-weight:600 !important;line-height:1 !important;white-space:nowrap;cursor:pointer;text-decoration:none;text-transform:none;letter-spacing:0;box-shadow:none !important;outline:none;vertical-align:middle;user-select:none;transition:background-color .15s ease,color .15s ease,opacity .15s ease,box-shadow .15s ease;}',
			'#unity-owner-trash-overlay .unity-owner-trash-btn:focus-visible{outline:2px solid var(--uot-focus) !important;outline-offset:2px !important;}',
			'#unity-owner-trash-overlay .unity-owner-trash-btn:disabled{opacity:.6;cursor:default;}',
			'#unity-owner-trash-overlay #unity-owner-trash-home{background-color:var(--uot-copy-bg) !important;color:var(--uot-copy-fg) !important;padding:0 16px !important;margin-right:auto !important;box-shadow:0 1px 2px rgba(15,23,42,.12) !important;}',
			'#unity-owner-trash-overlay #unity-owner-trash-home:hover:not(:disabled){background-color:var(--uot-copy-hover-bg) !important;color:var(--uot-copy-fg) !important;}',
			'#unity-owner-trash-overlay #unity-owner-trash-restore{display:none;background-color:var(--uot-copy-bg) !important;color:var(--uot-copy-fg) !important;margin-left:auto !important;box-shadow:0 1px 2px rgba(15,23,42,.12) !important;}',
			'#unity-owner-trash-overlay #unity-owner-trash-restore:hover:not(:disabled){background-color:var(--uot-copy-hover-bg) !important;}',
			'#unity-owner-trash-overlay.unity-is-owner #unity-owner-trash-restore{display:inline-flex;}',
			'#unity-owner-trash-overlay.unity-is-owner #unity-owner-trash-home{background-color:transparent !important;color:var(--uot-link-fg) !important;padding:0 12px !important;box-shadow:none !important;}',
			'#unity-owner-trash-overlay.unity-is-owner #unity-owner-trash-home:hover:not(:disabled){background-color:var(--uot-link-hover-bg) !important;color:var(--uot-link-hover) !important;}',
			'#unity-owner-trash-overlay #unity-owner-trash-copy{background-color:var(--uot-copy-bg) !important;color:var(--uot-copy-fg) !important;margin-left:auto !important;box-shadow:0 1px 2px rgba(15,23,42,.12) !important;}',
			'#unity-owner-trash-overlay #unity-owner-trash-copy:hover:not(:disabled){background-color:var(--uot-copy-hover-bg) !important;}',
			'.unity-owner-trash-spin{width:14px;height:14px;border:2px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;display:inline-block;animation:unity-owner-trash-spin .8s linear infinite;}',
			'@keyframes unity-owner-trash-spin{to{transform:rotate(360deg)}}'
		].join('');
		(document.head || document.documentElement).appendChild(style);
	}

	function createModal() {
		if (modal) return;
		ensureStyles();
		var overlay = document.createElement('div');
		overlay.id = 'unity-owner-trash-overlay';
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-modal', 'true');
		overlay.setAttribute('aria-labelledby', 'unity-owner-trash-title');
		overlay.innerHTML =
			'<div id="unity-owner-trash-card">' +
				'<div id="unity-owner-trash-icon">' +
					'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><path d="M12 9v4"></path><path d="M12 17h.01"></path></svg>' +
				'</div>' +
				'<h2 id="unity-owner-trash-title"></h2>' +
				'<p id="unity-owner-trash-desc"></p>' +
				'<span id="unity-owner-trash-file"></span>' +
				'<div id="unity-owner-trash-error" role="alert"></div>' +
				'<div id="unity-owner-trash-footer">' +
					'<button type="button" id="unity-owner-trash-home" class="unity-owner-trash-btn"></button>' +
					'<button type="button" id="unity-owner-trash-restore" class="unity-owner-trash-btn"></button>' +
				'</div>' +
			'</div>';
		(document.body || document.documentElement).appendChild(overlay);
		modal = overlay;
		modalEls = {
			title: overlay.querySelector('#unity-owner-trash-title'),
			desc: overlay.querySelector('#unity-owner-trash-desc'),
			file: overlay.querySelector('#unity-owner-trash-file'),
			error: overlay.querySelector('#unity-owner-trash-error'),
			home: overlay.querySelector('#unity-owner-trash-home'),
			restore: overlay.querySelector('#unity-owner-trash-restore')
		};
		modalEls.home.textContent = 'Go to home screen';
		modalEls.home.addEventListener('click', function () { navigate('/'); });
		modalEls.restore.textContent = 'Take out of trash';
		modalEls.restore.addEventListener('click', restoreFromTrash);
		overlay.addEventListener('click', function (e) { e.stopPropagation(); });
		overlay.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
		document.addEventListener('keydown', function (e) {
			if (!modal || !modal.classList.contains('unity-show')) return;
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
			}
		}, true);
	}

	function setError(message) {
		if (!modalEls) return;
		modalEls.error.textContent = message || '';
		modalEls.error.style.display = message ? 'block' : 'none';
	}
	function setDescription(parts) {
		if (!modalEls) return;
		modalEls.desc.textContent = '';
		parts.forEach(function (text, index) {
			var span = document.createElement('span');
			span.style.display = 'block';
			if (index > 0) span.style.marginTop = '10px';
			span.textContent = text;
			modalEls.desc.appendChild(span);
		});
	}
	function restoreFromTrash() {
		if (restoring || !modalEls) return;
		restoring = true;
		modalEls.home.disabled = true;
		modalEls.restore.disabled = true;
		modalEls.restore.textContent = 'Taking out…';
		setError('');
		fetch(apiUrl('/api/documents/trash/restore'), {
			method: 'POST',
			credentials: 'include',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ fileId: fileId, fileName: title || '' })
		})
			.then(function (res) {
				if (!res.ok) {
					return res.json().catch(function () { return {}; }).then(function (data) {
						throw new Error((data && data.error) || 'Failed to restore document');
					});
				}
				markerSet(false);
				window.location.reload();
			})
			.catch(function (err) {
				setError(err && err.message ? err.message : 'Failed to restore document');
			})
			.finally(function () {
				restoring = false;
				if (modalEls) {
					modalEls.home.disabled = false;
					modalEls.restore.disabled = false;
					modalEls.restore.textContent = 'Take out of trash';
				}
			});
	}
	function showModal(mode, isOwner) {
		if (!document.body) return;
		createModal();
		// Keep the owner-trash / access-removed card as the single blocking
		// modal. A revoked share or dead WOPI session can also trigger the
		// recovery shell underneath; suppress and remove that duplicate card.
		window.__unityOwnerTrashModal = mode;
		var recoveryOverlay = document.getElementById('unity-reconnect-overlay');
		if (recoveryOverlay && recoveryOverlay.parentNode) {
			recoveryOverlay.parentNode.removeChild(recoveryOverlay);
		}
		var ownerTrash = mode === 'owner-trashed';
		var ownerView = ownerTrash && isOwner === true;
		if (modalMode === mode && modalIsOwner === ownerView && modal.classList.contains('unity-show')) return;
		modalMode = mode;
		modalIsOwner = ownerView;
		modal.classList.toggle('unity-is-owner', ownerView);
		modalEls.title.textContent = ownerTrash ? 'File is in trash' : 'File is in trash';
		if (ownerView) {
			setDescription([
				'"' + (title || 'This file') + '" will be deleted forever after 30 days. If this file is shared, contributors can still make a copy of it until it\'s permanently deleted.',
				'To access this file, take it out of the trash.'
			]);
			modalEls.file.style.display = 'none';
		} else {
			setDescription([
				ownerTrash
					? "This file is in the owner's trash and will be permanently deleted when the owner empties their trash."
					: 'Your access to this file was removed by its owner. Previously saved copies remain available in your personal space.'
			]);
			modalEls.file.textContent = title || '';
			modalEls.file.style.display = 'block';
		}
		setError('');
		modal.classList.add('unity-show');
	}

	function redirectToAccessRequest() {
		if (accessRedirecting || cancelled) return;
		accessRedirecting = true;
		var token = (extraParams && extraParams.get('token')) || initialParams.get('token') || '';
		fetch(apiUrl('/api/editor/access'), {
			method: 'POST',
			credentials: 'include',
			cache: 'no-store',
			headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
			body: JSON.stringify({
				fileId: fileId,
				webdavPath: webdavPath,
				title: title,
				app: appName,
				token: token
			})
		})
			.then(function (res) {
				if (!res.ok) throw new Error('access request lookup failed');
				return res.json();
			})
			.then(function (data) {
				if (cancelled) return;
				if (data && data.redirectUrl) {
					window.location.href = new URL(data.redirectUrl, portalOrigin).toString();
					return;
				}
				accessRedirecting = false;
			})
			.catch(function () {
				accessRedirecting = false;
			});
	}

	function hideModal() {
		if (!modal) return;
		modal.classList.remove('unity-show');
		modal.classList.remove('unity-is-owner');
		modalMode = '';
		modalIsOwner = false;
		window.__unityOwnerTrashModal = '';
	}

	function check() {
		if (inFlight || cancelled) return;
		inFlight = true;
		var qs = '?id=' + encodeURIComponent(fileId) +
			'&webdavPath=' + encodeURIComponent(webdavPath) +
			'&refresh=true';
		fetch(apiUrl('/api/documents/resolve' + qs), {
			credentials: 'include',
			cache: 'no-store'
		})
			.then(function (res) {
				if (!res.ok) throw new Error('resolve failed');
				return res.json();
			})
			.then(function (data) {
				if (!data || cancelled) return;
				if (typeof data.isOwner === 'boolean') isOwnerView = data.isOwner;
				var ownerTrashed = data.ownerTrashed === true;
				var unavailable = data.unavailable === true;
				if (ownerTrashed) {
					seenOwnerTrashed = true;
					hadOwnerTrash = true;
					markerSet(true);
					showModal('owner-trashed', isOwnerView);
					return;
				}
				if (unavailable) {
					if (seenOwnerTrashed || markerGet()) {
						hadOwnerTrash = true;
						showModal('owner-trashed', isOwnerView);
					} else {
						isOwnerView = false;
						hideModal();
						redirectToAccessRequest();
					}
					return;
				}
				// Accessible and not in the owner's trash anymore.
				var wasTrashed = hadOwnerTrash || modalMode === 'owner-trashed' || isReadOnlyPermission();
				hideModal();
				seenOwnerTrashed = false;
				isOwnerView = false;
				if (data.resolved === true) markerSet(false);
				hadOwnerTrash = false;
				if (data.resolved === true) {
					var canWrite = data.canWrite === true;
					var nextPermission = '';
					if (canWrite && (wasTrashed || isReadOnlyPermission())) {
						nextPermission = 'edit';
					} else if (!canWrite && !isReadOnlyPermission()) {
						nextPermission = 'readonly';
					}
					if (nextPermission) {
						var target = buildPermissionUrl(nextPermission);
						if (target) {
							try {
								window.location.replace(target);
								return;
							} catch (e) {}
						}
					}
				}
			})
			.catch(function () {
				// Keep the last known state while the portal is unreachable.
			})
			.finally(function () { inFlight = false; });
	}

	function start() {
		check();
		window.setInterval(check, 3000);
		document.addEventListener('visibilitychange', function () {
			if (!document.hidden) check();
		});
		window.addEventListener('focus', check);
	}

	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
	else start();
})();
