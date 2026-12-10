/* (C) Unity Office 2026, All Rights Reserved */
/*
 * Professional image manipulation for the office editor.
 *
 * Draws a Google-Docs-style selection frame, eight circular resize handles, a
 * rotation handle with connector and angle label, and a live shadow preview.
 * Pointer drags update the overlay immediately; the core command is sent once
 * on pointerup, so each gesture is one undo step.
 *
 * Native handles are hidden for pictures only. On pointerup the core applies
 * the transform and the normal graphic-selection message refreshes the frame.
 */
(function () {
	'use strict';
	if (window.__UNITY_IMAGE_MANIPULATOR) return;
	window.__UNITY_IMAGE_MANIPULATOR = true;

	var VERSION = '20261210-noframe';
	var ROOT_ID = 'unity-image-manipulator';
	var FRAME_ID = 'unity-image-manipulator-frame';
	var SHADOW_ID = 'unity-image-manipulator-shadow';
	var ROTATE_ID = 'unity-image-manipulator-rotate';
	var ANGLE_ID = 'unity-image-manipulator-angle';
	var MOVE_ID = 'unity-image-manipulator-move';
	var STYLE_ID = 'unity-image-manipulator-style';
	var HANDLE_SIZE = 11;
	var ROTATE_SIZE = 28;
	var ROTATE_GAP = 26;
	var MOVE_SIZE = 24;
	var MIN_SIZE = 12;

	var state = {
		root: null,
		frame: null,
		frameCtx: null,
		shadow: null,
		shadowCtx: null,
		handles: [],
		rotate: null,
		move: null,
		angle: null,
		section: null,
		drag: null,
		preview: null,
		previewHasImage: false,
		seedKey: '',
		tileRefreshTimer: null,
		lastKey: '',
		aspectMemory: {},
		hiddenSubs: []
	};

	function app() { return window.app; }
	function graphic() { return app() && app().definitions && app().definitions.graphicSelection; }
	function section() {
		var a = app();
		if (!a || !a.sectionContainer || !a.CSections || !a.CSections.ShapeHandlesSection) return null;
		return a.sectionContainer.getSectionWithName(a.CSections.ShapeHandlesSection.name);
	}
	function isImage(gs) {
		var e = gs && gs.extraInfo;
		if (!e || e.isDiagram || e.isMathObject) return false;
		var ext = String(e.graphicExtension || '').toLowerCase();
		if (ext) return ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp', 'tif', 'tiff'].indexOf(ext) >= 0;
		return String(e.mimeType || '').indexOf('image/') === 0;
	}
	function editable() {
		var map = app() && app().map;
		if (!map) return false;
		if (typeof map.isEditMode === 'function' && !map.isEditMode()) return false;
		if (app() && typeof app().isReadOnly === 'function' && app().isReadOnly()) return false;
		return true;
	}
	function docHash() {
		// The URL carries a short-lived access token; key the aspect cache by
		// the stable WOPI file id instead so it survives reloads and sessions.
		var text = String(window.location.search || '');
		try {
			var wopi = new URL(window.location.href).searchParams.get('WOPISrc') || '';
			if (wopi) text = wopi.split('?')[0];
		} catch (e) {}
		var hash = 0;
		for (var i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
		return (hash >>> 0).toString(36);
	}
	function aspectKey(id) { return 'unity-img-aspect:' + docHash() + ':' + id; }
	function readAspect(id) {
		if (!id) return 0;
		if (Object.prototype.hasOwnProperty.call(state.aspectMemory, id)) return state.aspectMemory[id];
		try {
			var value = Number(window.localStorage.getItem(aspectKey(id))) || 0;
			state.aspectMemory[id] = value;
			return value;
		} catch (e) { return 0; }
	}
	function writeAspect(id, ratio) {
		if (!id || !(ratio > 0)) return;
		state.aspectMemory[id] = ratio;
		try { window.localStorage.setItem(aspectKey(id), String(ratio)); } catch (e) {}
	}
	function rot(x, y, rad) {
		var c = Math.cos(rad), s = Math.sin(rad);
		return { x: x * c - y * s, y: x * s + y * c };
	}
	function normDeg(value) {
		value = Number(value) || 0;
		while (value > 180) value -= 360;
		while (value < -180) value += 360;
		return value;
	}
	function norm360(value) {
		value = Number(value) || 0;
		while (value < 0) value += 360;
		while (value >= 360) value -= 360;
		return value;
	}

	function ensureStyles() {
		if (document.getElementById(STYLE_ID)) return;
		var style = document.createElement('style');
		style.id = STYLE_ID;
		style.textContent = [
			'#' + ROOT_ID + '{position:absolute;inset:0;z-index:1208;pointer-events:none;overflow:visible;}',
			'#' + FRAME_ID + '{position:absolute;inset:0;width:100%;height:100%;z-index:1207;pointer-events:none;}',
			'#' + SHADOW_ID + '{position:absolute;inset:0;width:100%;height:100%;z-index:1204;pointer-events:none;}',
			'#' + ROOT_ID + ' .uim-handle{position:absolute;width:' + HANDLE_SIZE + 'px;height:' + HANDLE_SIZE + 'px;box-sizing:border-box;border-radius:50%;background:#fff;border:1.5px solid #1a73e8;box-shadow:0 1px 3px rgba(15,23,42,.28);transform:translate(-50%,-50%);pointer-events:auto;touch-action:none;cursor:pointer;z-index:1209;}',
			'#' + ROOT_ID + ' .uim-handle::after{content:"";position:absolute;left:50%;top:50%;width:3px;height:3px;border-radius:50%;background:#1a73e8;transform:translate(-50%,-50%);}',
			'#' + ROTATE_ID + '{position:absolute;width:' + ROTATE_SIZE + 'px;height:' + ROTATE_SIZE + 'px;box-sizing:border-box;border-radius:50%;background:#fff;border:1.5px solid #1a73e8;box-shadow:0 2px 5px rgba(15,23,42,.24);transform:translate(-50%,-50%);pointer-events:auto;touch-action:none;cursor:grab;z-index:1210;display:flex;align-items:center;justify-content:center;color:#1a73e8;}',
			'#' + ROTATE_ID + ':active{cursor:grabbing;}',
			'#' + ROTATE_ID + ' svg{width:16px;height:16px;display:block;pointer-events:none;}',
			'#' + MOVE_ID + '{position:absolute;width:' + MOVE_SIZE + 'px;height:' + MOVE_SIZE + 'px;box-sizing:border-box;border-radius:50%;background:rgba(255,255,255,.82);border:1px solid rgba(26,115,232,.5);box-shadow:0 1px 3px rgba(15,23,42,.2);transform:translate(-50%,-50%);pointer-events:auto;touch-action:none;cursor:move;z-index:1209;display:flex;align-items:center;justify-content:center;color:#1a73e8;opacity:.6;transition:opacity .12s ease;}',
			'#' + MOVE_ID + ':hover,#' + MOVE_ID + ':active{opacity:1;}',
			'#' + MOVE_ID + ' svg{width:14px;height:14px;display:block;pointer-events:none;}',
			'#' + ANGLE_ID + '{position:absolute;transform:translate(-50%,-50%);font:600 12px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1a73e8;background:rgba(255,255,255,.94);border:1px solid rgba(26,115,232,.24);border-radius:5px;padding:2px 5px;white-space:nowrap;pointer-events:none;z-index:1211;box-shadow:0 1px 2px rgba(15,23,42,.12);}',
			'#' + ROOT_ID + ' [hidden]{display:none!important;}'
		].join('\n');
		(document.head || document.documentElement).appendChild(style);
	}

	function createUi() {
		if (state.root && state.root.isConnected) return true;
		var host = document.getElementById('canvas-container');
		if (!host) return false;
		ensureStyles();
		var root = document.createElement('div');
		root.id = ROOT_ID;
		var shadow = document.createElement('canvas');
		shadow.id = SHADOW_ID;
		var frame = document.createElement('canvas');
		frame.id = FRAME_ID;
		host.appendChild(shadow);
		root.appendChild(frame);
		state.shadow = shadow;
		state.shadowCtx = shadow.getContext('2d');
		state.frame = frame;
		state.frameCtx = frame.getContext('2d');
		var kinds = [
			['nw', 1], ['n', 2], ['ne', 3], ['w', 4],
			['e', 5], ['sw', 6], ['s', 7], ['se', 8]
		];
		state.handles = [];
		for (var i = 0; i < kinds.length; i++) {
			var el = document.createElement('div');
			el.className = 'uim-handle';
			el.setAttribute('data-kind', kinds[i][0]);
			el.setAttribute('data-id', String(kinds[i][1]));
			el.setAttribute('aria-label', 'Resize image');
			el.style.cursor = cursorFor(kinds[i][1]);
			el.addEventListener('pointerdown', function (event) {
				startDrag(event, Number(this.getAttribute('data-id')));
			});
			root.appendChild(el);
			state.handles.push({ el: el, id: kinds[i][1] });
		}
		var rotate = document.createElement('button');
		rotate.id = ROTATE_ID;
		rotate.type = 'button';
		rotate.setAttribute('aria-label', 'Rotate image');
		rotate.innerHTML =
			'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
			'<path d="M21 12a9 9 0 1 1-2.64-6.36"></path>' +
			'<path d="M21 3v6h-6"></path>' +
			'</svg>';
		rotate.addEventListener('pointerdown', function (event) { startDrag(event, 0); });
		root.appendChild(rotate);
		state.rotate = rotate;
		var move = document.createElement('div');
		move.id = MOVE_ID;
		move.setAttribute('role', 'button');
		move.setAttribute('tabindex', '-1');
		move.setAttribute('aria-label', 'Move image');
		move.innerHTML =
			'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
			'<path d="M12 3v18M3 12h18"></path>' +
			'<path d="M8 7l4-4 4 4M8 17l4 4 4-4M7 8l-4 4 4 4M17 8l4 4-4 4"></path>' +
			'</svg>';
		move.addEventListener('pointerdown', function (event) { startDrag(event, -1); });
		root.appendChild(move);
		state.move = move;
		var angle = document.createElement('div');
		angle.id = ANGLE_ID;
		root.appendChild(angle);
		state.angle = angle;
		host.appendChild(root);
		state.root = root;
		return true;
	}

	function cursorFor(kind) {
		if (kind === 1 || kind === 8) return 'nwse-resize';
		if (kind === 3 || kind === 6) return 'nesw-resize';
		if (kind === 2 || kind === 7) return 'ns-resize';
		return 'ew-resize';
	}

	function resizeCanvas(canvas, host) {
		var dpr = window.devicePixelRatio || 1;
		var w = Math.max(1, Math.round(host.clientWidth * dpr));
		var h = Math.max(1, Math.round(host.clientHeight * dpr));
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}
		var ctx = canvas.getContext('2d');
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		return ctx;
	}

	function geometry() {
		var s = section();
		var gs = graphic();
		if (!s || !gs || !gs.hasActiveSelection() || !isImage(gs) || !editable()) return null;
		var raw = s.boundingRectangle;
		if (!raw || !isFinite(raw.v1X) || !isFinite(raw.v2X) || !isFinite(raw.v3Y)) return null;
		// Section geometry is in core pixels; the overlay is positioned in CSS
		// pixels. Normalise once so handles, frame and pointer math share a
		// single coordinate system on Retina displays (dpiScale 2).
		var dpi = Number(app().dpiScale) || 1;
		var b = {
			v1X: raw.v1X / dpi,
			v1Y: raw.v1Y / dpi,
			v2X: raw.v2X / dpi,
			v3Y: raw.v3Y / dpi
		};
		var W = b.v2X - b.v1X;
		var H = b.v3Y - b.v1Y;
		if (!(W > 0) || !(H > 0)) return null;
		var angle = Number(gs.selectionAngle || 0) / 100;
		// Core angles are counter-clockwise; the canvas Y axis points down, so
		// the on-screen rotation is the negative of the core angle.
		var rad = -angle * Math.PI / 180;
		var c = Math.abs(Math.cos(rad));
		var sn = Math.abs(Math.sin(rad));
		var denom = c * c - sn * sn;
		var id = gs.extraInfo && gs.extraInfo.id;
		var aspect = readAspect(id);
		var width = 0;
		var height = 0;
		if (aspect > 0) {
			var hFromW = W / (aspect * c + sn);
			var hFromH = H / (aspect * sn + c);
			height = (hFromW + hFromH) / 2;
			width = aspect * height;
		} else if (Math.abs(denom) > 0.02) {
			var dw = (W * c - H * sn) / denom;
			var dh = (H * c - W * sn) / denom;
			if (dw > 0 && dh > 0) {
				width = dw;
				height = dh;
				writeAspect(id, dw / dh);
			}
		}
		// Without a cached aspect, an angle near 45 degrees makes the unrotated
		// size unknowable from the bounding box. Leave the native handles in
		// place rather than drawing a frame that does not hug the image.
		if (!(width > 0) || !(height > 0)) return null;
		var center = { x: (b.v1X + b.v2X) / 2, y: (b.v1Y + b.v3Y) / 2 };
		return makeGeometry(s, gs, center, width, height, angle, rad, b);
	}

	function makeGeometry(s, gs, center, width, height, angle, rad, b) {
		var hw = width / 2;
		var hh = height / 2;
		var cos = Math.cos(rad), sin = Math.sin(rad);
		function local(x, y) {
			return { x: center.x + x * cos - y * sin, y: center.y + x * sin + y * cos };
		}
		var corners = [
			local(-hw, -hh), local(hw, -hh), local(hw, hh), local(-hw, hh)
		];
		var edges = [
			local(0, -hh), local(hw, 0), local(0, hh), local(-hw, 0)
		];
		var topMid = local(0, -hh);
		// local(0, -1) rotated into screen space.
		var up = { x: sin, y: -cos };
		var rotPoint = { x: topMid.x + up.x * ROTATE_GAP, y: topMid.y + up.y * ROTATE_GAP };
		return {
			s: s,
			gs: gs,
			b: b,
			center: center,
			width: width,
			height: height,
			angle: angle,
			rad: rad,
			corners: corners,
			edges: edges,
			topMid: topMid,
			rotPoint: rotPoint,
			up: up,
			local: local
		};
	}

	function drawFrame(g, preview) {
		var host = document.getElementById('canvas-container');
		if (!host || !state.frame) return;
		var ctx = resizeCanvas(state.frame, host);
		ctx.clearRect(0, 0, state.frame.width, state.frame.height);
		var corners = g.corners;
		ctx.save();
		ctx.beginPath();
		ctx.moveTo(corners[0].x, corners[0].y);
		ctx.lineTo(corners[1].x, corners[1].y);
		ctx.lineTo(corners[2].x, corners[2].y);
		ctx.lineTo(corners[3].x, corners[3].y);
		ctx.closePath();
		ctx.strokeStyle = '#1a73e8';
		ctx.lineWidth = 1.5;
		ctx.setLineDash([]);
		ctx.stroke();
		ctx.beginPath();
		ctx.moveTo(g.topMid.x, g.topMid.y);
		ctx.lineTo(g.rotPoint.x, g.rotPoint.y);
		ctx.strokeStyle = 'rgba(26,115,232,.55)';
		ctx.lineWidth = 1;
		ctx.stroke();
		ctx.restore();
		if (preview && state.previewHasImage && state.shadow && state.shadowCtx) {
			var sctx = resizeCanvas(state.shadow, host);
			sctx.clearRect(0, 0, state.shadow.width, state.shadow.height);
			// The live SVG ghost sits above the page canvas, but the original
			// picture is still painted below it. Cover the shape's previous
			// position with the page background so the preview reads as the
			// image itself rotating, scaling or moving, not as a double image.
			var old = state.drag && state.drag.g ? state.drag.g.corners : corners;
			sctx.save();
			sctx.beginPath();
			sctx.moveTo(old[0].x, old[0].y);
			sctx.lineTo(old[1].x, old[1].y);
			sctx.lineTo(old[2].x, old[2].y);
			sctx.lineTo(old[3].x, old[3].y);
			sctx.closePath();
			sctx.fillStyle = '#fff';
			sctx.strokeStyle = '#fff';
			sctx.lineWidth = 3;
			sctx.fill();
			sctx.stroke();
			sctx.restore();
			sctx.save();
			sctx.translate(5, 8);
			sctx.beginPath();
			sctx.moveTo(corners[0].x, corners[0].y);
			sctx.lineTo(corners[1].x, corners[1].y);
			sctx.lineTo(corners[2].x, corners[2].y);
			sctx.lineTo(corners[3].x, corners[3].y);
			sctx.closePath();
			sctx.fillStyle = 'rgba(15,23,42,.2)';
			sctx.shadowColor = 'rgba(15,23,42,.28)';
			sctx.shadowBlur = 12;
			sctx.fill();
			sctx.restore();
			// Repaint the live shape's interior with the page background. The
			// SVG ghost sits above this canvas and supplies the picture itself;
			// this keeps the old picture covered and leaves only the soft halo
			// outside the new edges.
			sctx.save();
			sctx.beginPath();
			sctx.moveTo(corners[0].x, corners[0].y);
			sctx.lineTo(corners[1].x, corners[1].y);
			sctx.lineTo(corners[2].x, corners[2].y);
			sctx.lineTo(corners[3].x, corners[3].y);
			sctx.closePath();
			sctx.fillStyle = '#fff';
			sctx.fill();
			sctx.restore();
		} else if (state.shadow && state.shadowCtx) {
			var ectx = resizeCanvas(state.shadow, host);
			ectx.clearRect(0, 0, state.shadow.width, state.shadow.height);
		}
	}

	function clearCanvases() {
		if (state.frameCtx && state.frame) state.frameCtx.clearRect(0, 0, state.frame.width, state.frame.height);
		if (state.shadowCtx && state.shadow) state.shadowCtx.clearRect(0, 0, state.shadow.width, state.shadow.height);
	}

	function positionElement(el, p, hidden) {
		if (!el) return;
		if (hidden) {
			el.setAttribute('hidden', '');
			return;
		}
		el.removeAttribute('hidden');
		el.style.left = p.x + 'px';
		el.style.top = p.y + 'px';
	}

	function layout(g) {
		if (!g) return;
		var points = [
			g.corners[0], g.edges[0], g.corners[1], g.edges[3],
			g.edges[1], g.corners[3], g.edges[2], g.corners[2]
		];
		// 1..8 => nw, n, ne, w, e, sw, s, se
		var order = [0, 1, 2, 3, 4, 5, 6, 7];
		for (var i = 0; i < state.handles.length; i++) {
			var kind = state.handles[i].id;
			var index = kind - 1;
			positionElement(state.handles[i].el, points[index], false);
		}
		positionElement(state.rotate, g.rotPoint, false);
		positionElement(state.move, g.center, false);
		var outward = g.up;
		positionElement(state.angle, { x: g.rotPoint.x + outward.x * 22 + 8, y: g.rotPoint.y + outward.y * 22 - 4 }, false);
		state.angle.textContent = norm360(g.angle).toFixed(1) + '\u00b0';
		drawFrame(g, !!state.preview);
	}

	function hideNative(s) {
		if (!s) return;
		var subs = s.sectionProperties && s.sectionProperties.subSections;
		if (!subs) return;
		for (var i = 0; i < subs.length; i++) {
			var sub = subs[i];
			if (!sub) continue;
			if (typeof sub.setShowSection === 'function') sub.setShowSection(false);
			sub.interactable = false;
		}
	}
	function restoreNative(s) {
		if (!s) return;
		var subs = s.sectionProperties && s.sectionProperties.subSections;
		if (!subs) return;
		for (var i = 0; i < subs.length; i++) {
			var sub = subs[i];
			if (!sub) continue;
			if (typeof sub.setShowSection === 'function') sub.setShowSection(true);
			sub.interactable = true;
		}
	}

	function hideLegacyFrame() {
		var old = document.getElementById('unity-selection-frame');
		if (old && old.style.display !== 'none') old.style.display = 'none';
	}

	function svgReady(g) {
		var s = g && g.s;
		var svg = s && s.sectionProperties && s.sectionProperties.svg;
		return !!(svg && svg.children && svg.children[0] && svg.children[0].children.length > 0);
	}

	// After a reload the core can fail to send the picture SVG for Writer
	// graphics. Take a snapshot of the rendered page canvas clipped to the
	// picture polygon, so the live preview still shows the picture itself.
	function seedPreviewSvg(g) {
		var key = [
			g.gs && g.gs.extraInfo && g.gs.extraInfo.id,
			g.angle, g.b.v1X, g.b.v1Y, g.b.v2X, g.b.v3Y, g.width, g.height
		].join(',');
		if (state.seedKey === key && svgReady(g)) return true;
		var s = g && g.s;
		var svg = s && s.sectionProperties && s.sectionProperties.svg;
		var source = document.getElementById('document-canvas');
		if (!svg || !source || !source.width || !source.height) return false;
		var host = document.getElementById('canvas-container');
		var hostRect = host ? host.getBoundingClientRect() : { left: 0, top: 0 };
		var sourceRect = source.getBoundingClientRect();
		if (!(sourceRect.width > 0) || !(sourceRect.height > 0)) return false;
		var b = g.b;
		var W = b.v2X - b.v1X;
		var H = b.v3Y - b.v1Y;
		if (!(W > 0) || !(H > 0)) return false;
		var ratio = Math.min(source.width / sourceRect.width, source.height / sourceRect.height, 2);
		var canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(W * ratio));
		canvas.height = Math.max(1, Math.round(H * ratio));
		var ctx = canvas.getContext('2d');
		if (!ctx) return false;
		ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
		ctx.beginPath();
		for (var i = 0; i < g.corners.length; i++) {
			var x = g.corners[i].x - b.v1X;
			var y = g.corners[i].y - b.v1Y;
			if (i === 0) ctx.moveTo(x, y);
			else ctx.lineTo(x, y);
		}
		ctx.closePath();
		ctx.clip();
		var sx = (b.v1X + hostRect.left - sourceRect.left) * (source.width / sourceRect.width);
		var sy = (b.v1Y + hostRect.top - sourceRect.top) * (source.height / sourceRect.height);
		var sw = W * (source.width / sourceRect.width);
		var sh = H * (source.height / sourceRect.height);
		try {
			ctx.drawImage(source, sx, sy, sw, sh, 0, 0, W, H);
			var url = canvas.toDataURL('image/png');
			svg.innerHTML =
				'<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" preserveAspectRatio="none">' +
				'<image href="' + url + '" width="' + W + '" height="' + H + '" preserveAspectRatio="none"></image>' +
				'</svg>';
		} catch (e) { return false; }
		var child = svg.children[0];
		if (!child) return false;
		child.style.width = '100%';
		child.style.height = '100%';
		child.style.transformOrigin = 'center center';
		svg.style.width = W + 'px';
		svg.style.height = H + 'px';
		svg.style.left = b.v1X + 'px';
		svg.style.top = b.v1Y + 'px';
		state.seedKey = key;
		return true;
	}

	function showSvg(g, deltaDeg, scaleX, scaleY, dx, dy) {
		var s = g && g.s;
		if (!s || !s.sectionProperties || !s.sectionProperties.svg) return;
		var svg = s.sectionProperties.svg;
		if (!svgReady(g)) {
			// After a reload the core can fail to hand back the SVG snapshot
			// (for example for inline Writer pictures). Keep the picture visible
			// and let the frame carry the live preview in that case.
			svg.style.display = 'none';
			state.previewHasImage = false;
			return;
		}
		state.previewHasImage = true;
		try { if (typeof s.showSVG === 'function') s.showSVG(); } catch (e) {}
		svg.style.display = '';
		svg.style.opacity = '1';
		svg.style.pointerEvents = 'none';
		svg.style.zIndex = '1206';
		svg.style.transformOrigin = '50% 50%';
		if (deltaDeg !== null && deltaDeg !== undefined) {
			var rotChild = svg.children && svg.children[0];
			if (rotChild) rotChild.style.transform = '';
			svg.style.opacity = '1';
			svg.style.transform = 'rotate(' + deltaDeg + 'deg)';
		} else if (scaleX) {
			svg.style.transform = '';
			var child = svg.children && svg.children[0];
			if (child) {
				var dpi = app() && app().dpiScale ? app().dpiScale : 1;
				child.style.transformOrigin = '50% 50%';
				child.style.transform = 'translate(' + (dx / dpi) + 'px,' + (dy / dpi) + 'px) rotate(' + (-g.rad) + 'rad) scale(' + scaleX + ',' + scaleY + ') rotate(' + g.rad + 'rad)';
			}
		}
	}
	function showSvgMove(g, dx, dy) {
		var s = g && g.s;
		if (!s || !s.sectionProperties || !s.sectionProperties.svg) return;
		var svg = s.sectionProperties.svg;
		if (!svgReady(g)) {
			svg.style.display = 'none';
			state.previewHasImage = false;
			return;
		}
		state.previewHasImage = true;
		try { if (typeof s.showSVG === 'function') s.showSVG(); } catch (e) {}
		svg.style.display = '';
		svg.style.opacity = '1';
		svg.style.pointerEvents = 'none';
		svg.style.zIndex = '1206';
		svg.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
		var child = svg.children && svg.children[0];
		if (child) child.style.transform = '';
	}
	// Rotation expands the picture beyond its previous frame. Some core
	// builds invalidate only the old frame rectangle, leaving the new corners
	// unpainted until the next zoom or scroll. Force one clean tile refresh
	// after the gesture so the complete rotated picture is rendered.
	function refreshTilesSoon() {
		if (state.tileRefreshTimer) window.clearTimeout(state.tileRefreshTimer);
		state.tileRefreshTimer = window.setTimeout(function () {
			state.tileRefreshTimer = null;
			try {
				var map = app() && app().map;
				var layer = map && map._docLayer;
				if (layer && typeof layer._requestNewTiles === 'function') layer._requestNewTiles();
			} catch (e) {}
		}, 220);
	}

	function hideSvg(g) {
		state.previewHasImage = false;
		var s = g && g.s;
		if (!s) s = state.section;
		if (!s || !s.sectionProperties || !s.sectionProperties.svg) return;
		var svg = s.sectionProperties.svg;
		svg.style.display = 'none';
		svg.style.transform = '';
	}

	function hostPoint(e) {
		var host = document.getElementById('canvas-container');
		var rect = host ? host.getBoundingClientRect() : { left: 0, top: 0 };
		return { x: e.clientX - rect.left, y: e.clientY - rect.top };
	}

	function startDrag(event, kind) {
		if (!event || event.button !== 0) return;
		var g = geometry();
		if (!g) return;
		event.preventDefault();
		event.stopPropagation();
		var p = hostPoint(event);
		var drag = {
			kind: kind,
			start: p,
			g: g,
			pointerId: event.pointerId,
			startAngle: Math.atan2(p.y - g.center.y, p.x - g.center.x),
			baseAngle: g.angle,
			deltaDeg: 0,
			moved: false,
			preview: g,
			captured: event.currentTarget
		};
		if (kind !== 0) {
			var local = rot(p.x - g.center.x, p.y - g.center.y, -g.rad);
			drag.localStart = local;
		}
		state.drag = drag;
		drag.oldUserSelect = document.documentElement.style.userSelect;
		document.documentElement.style.userSelect = 'none';
		if (drag.captured && drag.captured.setPointerCapture) {
			try { drag.captured.setPointerCapture(event.pointerId); } catch (e) {}
		}
		window.addEventListener('pointermove', onPointerMove, { passive: false });
		window.addEventListener('pointerup', onPointerUp, { passive: false });
		window.addEventListener('pointercancel', onPointerUp, { passive: false });
		seedPreviewSvg(g);
		if (kind === 0) showSvg(g, 0, null, null, 0, 0);
		else if (kind === -1) showSvgMove(g, 0, 0);
		else showSvg(g, null, 1, 1, 0, 0);
	}

	function onPointerMove(event) {
		var drag = state.drag;
		if (!drag) return;
		event.preventDefault();
		var g = drag.g;
		var p = hostPoint(event);
		if (!drag.moved && Math.abs(p.x - drag.start.x) + Math.abs(p.y - drag.start.y) > 2) drag.moved = true;
		if (drag.kind === -1) {
			var mx = p.x - drag.start.x;
			var my = p.y - drag.start.y;
			var moved = makeGeometry(g.s, g.gs, { x: g.center.x + mx, y: g.center.y + my }, g.width, g.height, g.angle, g.rad, g.b);
			drag.preview = moved;
			state.preview = moved;
			showSvgMove(g, mx, my);
			layout(moved);
			return;
		}
		if (drag.kind === 0) {
			var cur = Math.atan2(p.y - g.center.y, p.x - g.center.x);
			var delta = normDeg((cur - drag.startAngle) * 180 / Math.PI);
			drag.deltaDeg = delta;
			// Dragging clockwise lowers the core angle.
			var angle = norm360(g.angle - delta);
			var rad = -angle * Math.PI / 180;
			var preview = makeGeometry(g.s, g.gs, g.center, g.width, g.height, angle, rad, g.b);
			drag.preview = preview;
			state.preview = preview;
			showSvg(g, delta);
			layout(preview);
			return;
		}
		resizePreview(drag, p);
	}

	// The core resizes Writer graphics through their axis-aligned handles:
	// a drag scales the selection bounding box uniformly about the opposite
	// bbox corner or edge. Mirror that here so the overlay and the rendered
	// picture never diverge on pointerup.
	function bboxHandlePoints(b) {
		var cx = (b.v1X + b.v2X) / 2;
		var cy = (b.v1Y + b.v3Y) / 2;
		return {
			1: { x: b.v1X, y: b.v1Y },
			2: { x: cx, y: b.v1Y },
			3: { x: b.v2X, y: b.v1Y },
			4: { x: b.v1X, y: cy },
			5: { x: b.v2X, y: cy },
			6: { x: b.v1X, y: b.v3Y },
			7: { x: cx, y: b.v3Y },
			8: { x: b.v2X, y: b.v3Y }
		};
	}

	function resizePreview(drag, p) {
		var g = drag.g;
		var b = g.b;
		var points = bboxHandlePoints(b);
		var start = points[drag.kind];
		var opposite = { 1: 8, 2: 7, 3: 6, 4: 5, 5: 4, 6: 3, 7: 2, 8: 1 }[drag.kind];
		var anchor = points[opposite];
		if (!start || !anchor) return;
		var ax = start.x - anchor.x;
		var ay = start.y - anchor.y;
		var denom = ax * ax + ay * ay;
		if (!(denom > 0)) return;
		// Project the pointer movement onto the anchor-to-handle diagonal. The
		// core uses the same ratio for both axes when it preserves the aspect.
		var scale = 1 + ((p.x - drag.start.x) * ax + (p.y - drag.start.y) * ay) / denom;
		scale = Math.max(0.05, scale);
		drag.scale = scale;
		drag.bboxAnchor = anchor;
		drag.bboxStart = start;
		var center0 = { x: (b.v1X + b.v2X) / 2, y: (b.v1Y + b.v3Y) / 2 };
		var center = {
			x: anchor.x + (center0.x - anchor.x) * scale,
			y: anchor.y + (center0.y - anchor.y) * scale
		};
		var newW = g.width * scale;
		var newH = g.height * scale;
		if (newW < MIN_SIZE || newH < MIN_SIZE) return;
		var preview = makeGeometry(g.s, g.gs, center, newW, newH, g.angle, g.rad, g.b);
		drag.preview = preview;
		state.preview = preview;
		showSvg(g, null, scale, scale, center.x - center0.x, center.y - center0.y);
		layout(preview);
	}

	function pointsToTwips(g, point) {
		var r = g.gs && g.gs.rectangle;
		var b = g.b;
		if (!r || !b) return { x: point.x * (app().pixelsToTwips || 1), y: point.y * (app().pixelsToTwips || 1) };
		var screenCenter = { x: (b.v1X + b.v2X) / 2, y: (b.v1Y + b.v3Y) / 2 };
		var rectCenter = { x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2 };
		var scaleX = (r.x2 - r.x1) / (b.v2X - b.v1X);
		var scaleY = (r.y2 - r.y1) / (b.v3Y - b.v1Y);
		var scale = (scaleX + scaleY) / 2;
		// Screen and core coordinates share the same axes, so a view-space
		// delta around the selection center maps by a plain scale factor.
		return {
			x: Math.round(rectCenter.x + (point.x - screenCenter.x) * scale),
			y: Math.round(rectCenter.y + (point.y - screenCenter.y) * scale)
		};
	}

	function onPointerUp(event) {
		var drag = state.drag;
		if (!drag) return;
		event.preventDefault();
		state.drag = null;
		document.documentElement.style.userSelect = drag.oldUserSelect || '';
		window.removeEventListener('pointermove', onPointerMove);
		window.removeEventListener('pointerup', onPointerUp);
		window.removeEventListener('pointercancel', onPointerUp);
		try { if (drag.captured && drag.captured.releasePointerCapture) drag.captured.releasePointerCapture(drag.pointerId); } catch (e) {}
		var preview = drag.preview;
		if (!preview) { state.preview = null; hideSvg(drag.g); return; }
		if (!drag.moved) {
			hideSvg(drag.g);
			state.preview = null;
			state.lastKey = '';
			return;
		}
		if (drag.kind === 0) {
			var delta = drag.deltaDeg || 0;
			var center = drag.g.gs.rectangle.center;
			app().map.sendUnoCommand('.uno:TransformDialog', {
				TransformRotationDeltaAngle: { type: 'long', value: Math.round(-delta * 100) },
				TransformRotationX: { type: 'long', value: center[0] },
				TransformRotationY: { type: 'long', value: center[1] }
			});
			refreshTilesSoon();
		} else if (drag.kind === -1) {
			var b = drag.g.b;
			var startCenter = { x: (b.v1X + b.v2X) / 2, y: (b.v1Y + b.v3Y) / 2 };
			var screenTopLeft = {
				x: b.v1X + (preview.center.x - startCenter.x),
				y: b.v1Y + (preview.center.y - startCenter.y)
			};
			var pos = pointsToTwips(drag.g, screenTopLeft);
			app().map.sendUnoCommand('.uno:TransformDialog', {
				TransformPosX: { type: 'long', value: pos.x },
				TransformPosY: { type: 'long', value: pos.y }
			});
		} else {
			var scale = drag.scale || 1;
			var anchor = drag.bboxAnchor;
			var start = drag.bboxStart;
			if (!anchor || !start || Math.abs(scale - 1) < 0.002) {
				hideSvg(preview);
				state.preview = null;
				state.lastKey = '';
				return;
			}
			var point = {
				x: anchor.x + (start.x - anchor.x) * scale,
				y: anchor.y + (start.y - anchor.y) * scale
			};
			var twips = pointsToTwips(drag.g, point);
			app().map.sendUnoCommand('.uno:MoveShapeHandle', {
				HandleNum: { type: 'long', value: drag.kind - 1 },
				NewPosX: { type: 'long', value: twips.x },
				NewPosY: { type: 'long', value: twips.y }
			});
		}
		hideSvg(preview);
		state.preview = null;
		state.lastKey = '';
	}

	function tick() {
		window.requestAnimationFrame(tick);
		if (!createUi()) return;
		if (!state.drag) {
			var s = section();
			var g = geometry();
			if (!g) {
				if (state.root) state.root.setAttribute('hidden', '');
				if (state.rotate) state.rotate.setAttribute('hidden', '');
				if (s) restoreNative(s);
				// Do not re-show the old branding.js frame when the picture is
				// deselected: its canvas still holds the last frame and would
				// appear as a second, stale outline around the image.
				var old = document.getElementById('unity-selection-frame');
				if (old) {
					old.style.display = 'none';
					try {
						var oldCtx = old.getContext && old.getContext('2d');
						if (oldCtx) oldCtx.clearRect(0, 0, old.width, old.height);
					} catch (e) {}
				}
				hideSvg(null);
				clearCanvases();
				return;
			}
			if (state.root) state.root.removeAttribute('hidden');
			state.section = s;
			hideNative(s);
			hideLegacyFrame();
			var key = [g.b.v1X, g.b.v1Y, g.b.v2X, g.b.v3Y, g.angle, g.width, g.height].join(',');
			if (key === state.lastKey) return;
			state.lastKey = key;
			layout(g);
		}
	}

	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tick);
	else tick();

	window.UnityImageManipulator = { version: VERSION, state: state };
})();
