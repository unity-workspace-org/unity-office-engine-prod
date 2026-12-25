/* (C) Unity Office 2026, All Rights Reserved */
/*
 * Pre-boot access gate for the top-level direct editor.
 *
 * Runs synchronously in <head> before Collabora's bundle or any branding
 * script can start a document session. The portal compares the signed-in
 * browser session with the WOPI/Keycloak token embedded in the URL and checks
 * the user's real Drive permission:
 *   - copied link to a file not shared with the viewer -> /share request form
 *   - token minted for another user -> /share request form (or opens with the
 *     viewer's own session when they already have access)
 *   - access revoked for this same user -> immediate Access removed modal
 *
 * Because the check completes before the rest of the page is parsed, an
 * unauthorized viewer never enters the Collabora session, never shows up as
 * an active collaborator, and never gets a window to type into the document.
 */
(function () {
	'use strict';

	try {
		if (window.top !== window.self) return;
	} catch (e) {
		return;
	}

	var params;
	try {
		params = new URLSearchParams(window.location.search || '');
	} catch (e) {
		return;
	}

	function decodeSafe(value) {
		if (!value) return '';
		try { return decodeURIComponent(value); } catch (e) { return value; }
	}

	function idFromUrlParam(raw) {
		if (!raw) return '';
		try {
			var u = new URL(raw, window.location.href);
			var id = u.searchParams.get('id') || u.searchParams.get('file') || u.searchParams.get('doc') || '';
			return decodeSafe(id);
		} catch (e) {
			return '';
		}
	}

	var fileId = '';
	try {
		var wopiRaw = params.get('WOPISrc') || params.get('wopisrc') || '';
		if (wopiRaw) {
			var wopiUrl = new URL(wopiRaw, window.location.href);
			var match = /\/wopi\/files\/([^/?#]+)/.exec(wopiUrl.pathname);
			if (match) fileId = decodeSafe(match[1]);
		}
	} catch (e) {}
	if (!fileId) {
		fileId = decodeSafe(params.get('id') || params.get('file') || params.get('doc') || '');
	}
	if (!fileId) {
		fileId = idFromUrlParam(params.get('unity_reopen') || '') || idFromUrlParam(params.get('unity_clean') || '');
	}
	if (!fileId || fileId.indexOf('udrive_') !== 0) return;

	var extra;
	try {
		extra = new URLSearchParams(params.get('access_token') || '');
	} catch (e) {
		extra = new URLSearchParams();
	}

	var token = extra.get('token') || params.get('token') || '';
	var webdavPath = extra.get('webdavPath') || extra.get('webdavpath') || params.get('webdavPath') || params.get('webdavpath') || '';
	try {
		for (var i = 0; i < 4 && webdavPath.indexOf('%') !== -1; i++) {
			var decodedPath = decodeURIComponent(webdavPath);
			if (decodedPath === webdavPath) break;
			webdavPath = decodedPath;
		}
	} catch (e) {}
	var cleanPath = webdavPath.replace(/^\/+/, '');
	// Public share links are anonymous capabilities validated by the WOPI
	// bridge; they do not belong to the private access-request flow.
	if (cleanPath.indexOf('public-files/') === 0) return;

	var title = extra.get('title') || extra.get('name') || params.get('title') || params.get('name') || '';
	var app = '';
	try {
		app = String(params.get('app') || '').toLowerCase();
	} catch (e) {}
	if (!app) {
		var lowerTitle = String(title || fileId).toLowerCase();
		if (/\.(xlsx|xls|ods|csv)$/.test(lowerTitle)) app = 'sheet';
		else if (/\.(pptx|ppt|odp)$/.test(lowerTitle)) app = 'slide';
		else if (/\.(odg|drawio|dio|fodg|vsd|vsdx)$/.test(lowerTitle)) app = 'draw';
		else app = 'word';
	}

	var portalOrigin = '';
	try {
		var portalRaw = params.get('unity_portal_origin') || '';
		if (!portalRaw) portalRaw = params.get('unity_reopen') || '';
		if (portalRaw) portalOrigin = new URL(portalRaw, window.location.href).origin;
	} catch (e) {}
	if (!portalOrigin) portalOrigin = window.location.origin;

	var requestBody = JSON.stringify({
		fileId: fileId,
		webdavPath: webdavPath,
		title: title,
		app: app,
		token: token,
		returnTo: window.location.pathname + window.location.search
	});

	var xhr = new XMLHttpRequest();
	try {
		// Synchronous on purpose: this is the hard gate before the editor's
		// scripts are parsed. Fail open on network errors so a transient portal
		// outage does not permanently lock users out of their own documents.
		xhr.open('POST', portalOrigin + '/api/editor/access', false);
		if (portalOrigin !== window.location.origin) xhr.withCredentials = true;
		xhr.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
		xhr.send(requestBody);
	} catch (e) {
		return;
	}

	if (!xhr.status || xhr.status < 200 || xhr.status >= 300) return;
	var data;
	try {
		data = JSON.parse(xhr.responseText || '{}');
	} catch (e) {
		return;
	}
	if (!data || data.allowed === true) return;

	var mode = data.mode || 'access-removed';
	if (data.redirectUrl) {
		try { window.stop(); } catch (e) {}
		window.location.replace(data.redirectUrl);
		return;
	}
	// Access removed / owner unavailable: navigate to the portal's static
	// blocking card before any Collabora script can execute. Using a real
	// navigation keeps document lifecycle events clean and makes the block
	// impossible to bypass by continuing to parse this page.
	if (mode !== 'access-removed' && mode !== 'owner-unavailable') {
		mode = 'owner-unavailable';
	}
	var cardUrl = new URL('/api/editor/access', portalOrigin + '/');
	cardUrl.searchParams.set('mode', mode);
	var cardTitle = data.title || title || '';
	if (cardTitle) cardUrl.searchParams.set('title', String(cardTitle).slice(0, 300));
	try { window.stop(); } catch (e) {}
	window.location.replace(cardUrl.toString());
})();
