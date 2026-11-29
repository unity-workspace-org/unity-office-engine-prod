/* (C) Unity Office 2026, All Rights Reserved */

/* Keep editor HTTP/clipboard requests on the document origin.
 *
 * The editor shell may be served under office.unity-workspace.com while the
 * build-time host points at uoffice.unity-workspace.com. The clipboard XHR
 * then becomes cross-origin and is blocked by CORS, so copying a shape/image
 * and pasting it failed. Force the HTTP base to the actual document origin;
 * the WebSocket host remains whatever the shell configured.
 */
(function () {
	try {
		var origin = window.location && window.location.origin;
		if (origin && /^https?:/i.test(origin)) {
			window.webserver = origin;
		}
	} catch (e) {}
})();

// --- WEBSOCKET FRAME BUDGET ------------------------------------------------
// The public edge (Cloudflare) drops WebSocket messages larger than ~128 KB
// with a 1006 close. Two editor defaults exceed that budget:
//   1. 256 px tiles of a bitmap can exceed 128 KB in one delta message.
//   2. The shape-selection SVG embeds the whole bitmap (hundreds of KB).
// Use 128 px tiles (same visual result, smaller messages) and skip the
// shape-selection SVG. The iOS app already skips that request for tdf#123874;
// selection handles and all editing commands keep working.
(function initFrameBudget() {
	try {
		Object.defineProperty(window, 'tileSize', {
			configurable: true,
			get: function () { return 128; },
			set: function () {}
		});
	} catch (e) {}

	var attempts = 0;
	function install() {
		var a = window.app;
		if (!a || !a.socket || typeof a.socket.sendMessage !== 'function') {
			if (++attempts < 240) setTimeout(install, 250);
			return;
		}
		if (a.socket.__unityFrameBudget) return;
		a.socket.__unityFrameBudget = true;
		var original = a.socket.sendMessage.bind(a.socket);
		a.socket.sendMessage = function (msg) {
			if (typeof msg === 'string' && msg.indexOf('rendershapeselection') === 0)
				return;
			return original(msg);
		};
	}
	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', install);
	else
		install();
})();

// --- SHAPE HANDLES SVG PLACEHOLDER -----------------------------------------
// The frame budget skips renderselection, but the handles section still
// adjusts sectionProperties.svg on every drag. Give it a tiny placeholder so
// resize/rotate drags do not throw on a null SVG.
(function installShapeHandlesPlaceholder() {
	var timer = null;
	function ensure() {
		try {
			var a = window.app;
			if (!a || !a.sectionContainer || !a.CSections || !a.CSections.ShapeHandlesSection)
				return;
			var name = a.CSections.ShapeHandlesSection.name;
			var section = a.sectionContainer.getSectionWithName ?
				a.sectionContainer.getSectionWithName(name) : null;
			if (section && section.sectionProperties && !section.sectionProperties.svg &&
				typeof section.setSVG === 'function') {
				section.setSVG('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
			}
		} catch (e) {}
	}
	function start() {
		if (timer) return;
		timer = setInterval(ensure, 1000);
		try {
			var a = window.app;
			if (a && a.map && typeof a.map.on === 'function')
				a.map.on('graphicselection', function () { setTimeout(ensure, 0); setTimeout(ensure, 300); });
		} catch (e) {}
	}
	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', start);
	else
		start();
})();

// --- LIVE SHAPE RESIZE -------------------------------------------------------
// Resizing updates the eight white handles, but the stock
// calculateInitialAnglesOfShapeHandlers() never recomputes the rotation dot's
// distance from the centre. The dot therefore stays at the old top edge while
// the image grows or shrinks. Recompute it from the live rectangle on every
// preview update, and shorten the preview throttle so the outline follows the
// pointer instead of stepping every 250 ms.
(function installLiveShapeResize() {
	var attempts = 0;

	function install() {
		var defs = window.app && window.app.definitions;
		var Handles = defs && defs.shapeHandlesSection;
		if (!Handles || !Handles.prototype ||
			typeof Handles.prototype.calculateInitialAnglesOfShapeHandlers !== 'function') {
			if (++attempts < 240) setTimeout(install, 250);
			return;
		}
		if (Handles.prototype.__unityLiveResize) return;
		Handles.prototype.__unityLiveResize = true;

		var originalAngles = Handles.prototype.calculateInitialAnglesOfShapeHandlers;
		Handles.prototype.calculateInitialAnglesOfShapeHandlers = function (shapeRecProps) {
			originalAngles.call(this, shapeRecProps);
			try {
				var rect = shapeRecProps || this.sectionProperties.shapeRectangleProperties;
				if (!rect || !rect.height) return;
				var distance = rect.height * 0.5 + 30 * app.dpiScale;
				var subs = this.sectionProperties.subSections || [];
				for (var i = 0; i < subs.length; i++) {
					var info = subs[i].sectionProperties && subs[i].sectionProperties.ownInfo;
					if (info && info.kind === 'ShapeRotationHandle') {
						subs[i].sectionProperties.distanceToCenter = distance;
						// moveHandlesOnDrag computes y as center - distance*sin(angle),
						// so +PI/2 puts the dot above the top edge.
						subs[i].sectionProperties.initialAngle = Math.PI / 2;
					}
				}
			} catch (e) {}
		};

		// Keep the dashed frame rotated after release. Writer's core still
		// reports an axis-aligned box, so the client draws the real rotated
		// frame from the last rotation and the object's original frame size.
		if (!Handles.prototype.__unityRotatedFrame) {
			Handles.prototype.__unityRotatedFrame = true;
			var originalFrame = Handles.prototype.drawSelectionFrame;
			Handles.prototype.drawSelectionFrame = function () {
				var rotation = null;
				try {
					var id = this.sectionProperties.info && this.sectionProperties.info.id;
					if (window.__unityRotation && window.__unityRotation.id === id)
						rotation = window.__unityRotation;
				} catch (e) {}
				if (!rotation || Math.abs(rotation.angle) < 0.001) {
					originalFrame.call(this);
					return;
				}
				var rect = this.boundingRectangle.clone();
				if (this.containerObject.isDraggingSomething() && this.containerObject.targetSection === this.name) {
					rect.pX1 += app.calc.isRTL() ? -this.sectionProperties.lastDragDistance[0] : this.sectionProperties.lastDragDistance[0];
					rect.pY1 += this.sectionProperties.lastDragDistance[1];
				}
				var cx = rect.cX1 + rect.cWidth * 0.5;
				var cy = rect.cY1 + rect.cHeight * 0.5;
				var w = rotation.w / app.dpiScale;
				var h = rotation.h / app.dpiScale;
				this.context.save();
				this.context.setTransform(1, 0, 0, 1, 0, 0);
				this.context.translate(cx, cy);
				this.context.rotate(rotation.angle);
				this.context.beginPath();
				this.context.strokeStyle = '#1a73e8';
				this.context.lineWidth = 1.5;
				this.context.setLineDash([3, 3]);
				this.context.strokeRect(-w * 0.5, -h * 0.5, w, h);
				this.context.setLineDash([]);
				this.context.restore();
			};
		}

		// One preview per 50 ms keeps the outline responsive without flooding
		// the socket. The stock value is 250 ms.
		var originalPreview = Handles.prototype.requestShapeDragPreview;
		if (typeof originalPreview === 'function') {
			Handles.prototype.requestShapeDragPreview = function (handleId, point) {
				try {
					var last = this.sectionProperties.shapeDragPreviewRequestTime;
					if (last !== null && Date.now() - last < 50) {
						this.sectionProperties.queuedShapeDragPreview = {
							handleId: handleId,
							point: point
						};
						return;
					}
					this.sendShapeDragPreviewRequest(handleId, point);
				} catch (e) {
					originalPreview.call(this, handleId, point);
				}
			};
		}
	}
	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', install);
	else
		install();
})();

// --- LIVE ROTATION PREVIEW ---------------------------------------------------
// The stock rotation handle only rotates a 1x1 SVG. The image and the selection
// frame stay axis-aligned until the core replies, which feels nothing like
// Google/Microsoft. Capture the selected image once, then draw a rotated copy,
// a blue frame and the handles under the pointer until release. The core still
// owns the real rotation; this is only the live preview.
(function installLiveRotationPreview() {
	var attempts = 0;
	var overlay = null;
	var ctx = null;
	var state = null;
	var finishTimer = null;
	var raf = null;

	function section() {
		try {
			var a = window.app;
			if (!a || !a.sectionContainer || !a.CSections || !a.CSections.ShapeHandlesSection)
				return null;
			return a.sectionContainer.getSectionWithName(a.CSections.ShapeHandlesSection.name);
		} catch (e) { return null; }
	}

	function shapeRect(s) {
		try {
			var canvas = s.containerObject && s.containerObject.canvas;
			if (!canvas)
				return null;
			var cr = canvas.getBoundingClientRect();
			var hw = s.sectionProperties.handleWidth || 12;
			var subs = s.sectionProperties.subSections || [];
			var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
			for (var i = 0; i < subs.length; i++) {
				var info = subs[i].sectionProperties && subs[i].sectionProperties.ownInfo;
				var dp = subs[i].documentPosition;
				if (!info || !dp || !/^[1-8]$/.test(String(info.kind)))
					continue;
				var x = cr.x + dp.vX + hw * 0.5;
				var y = cr.y + dp.vY + hw * 0.5;
				if (x < minX) minX = x;
				if (y < minY) minY = y;
				if (x > maxX) maxX = x;
				if (y > maxY) maxY = y;
			}
			if (isFinite(minX))
				return { x: minX - hw * 0.5, y: minY - hw * 0.5, w: maxX - minX + hw, h: maxY - minY + hw };
		} catch (e) {}
		try {
			var svg = s.sectionProperties.svg;
			if (!svg)
				return null;
			var l = parseFloat(svg.style.left);
			var t = parseFloat(svg.style.top);
			var w = parseFloat(svg.style.width);
			var h = parseFloat(svg.style.height);
			var container = document.querySelector('#canvas-container');
			var cr2 = container ? container.getBoundingClientRect() : { x: 0, y: 0 };
			if (isFinite(l) && isFinite(t) && w > 1 && h > 1)
				return { x: cr2.x + l, y: cr2.y + t, w: w, h: h };
		} catch (e) {}
		return null;
	}

	function rotationDot(s, sub) {
		try {
			var canvas = s.containerObject && s.containerObject.canvas;
			var dp = sub && sub.documentPosition;
			if (!canvas || !dp)
				return null;
			var cr = canvas.getBoundingClientRect();
			var size = sub.size || [15, 15];
			return { x: cr.x + dp.vX + size[0] * 0.5, y: cr.y + dp.vY + size[1] * 0.5 };
		} catch (e) { return null; }
	}

	function capture(rect) {
		try {
			var dc = document.querySelector('#document-canvas');
			if (!dc || dc.tagName !== 'CANVAS')
				return null;
			var dr = dc.getBoundingClientRect();
			var sx = (rect.x - dr.x) * (dc.width / dr.width);
			var sy = (rect.y - dr.y) * (dc.height / dr.height);
			var sw = rect.w * (dc.width / dr.width);
			var sh = rect.h * (dc.height / dr.height);
			// Drop the core's dotted selection frame from the capture.
			var crop = 2;
			sx += crop;
			sy += crop;
			sw -= crop * 2;
			sh -= crop * 2;
			if (sw < 4 || sh < 4)
				return null;
			var c = document.createElement('canvas');
			c.width = Math.max(1, Math.round(sw));
			c.height = Math.max(1, Math.round(sh));
			c.getContext('2d').drawImage(dc, sx, sy, sw, sh, 0, 0, c.width, c.height);
			return c;
		} catch (e) { return null; }
	}

	function ensureOverlay() {
		if (overlay)
			return;
		overlay = document.createElement('canvas');
		overlay.id = 'unity-rotate-preview';
		overlay.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;' +
			'pointer-events:none;z-index:2147483000;';
		document.body.appendChild(overlay);
		ctx = overlay.getContext('2d');
	}

	function sizeOverlay() {
		var dpr = window.devicePixelRatio || 1;
		overlay.width = Math.round(window.innerWidth * dpr);
		overlay.height = Math.round(window.innerHeight * dpr);
		overlay.style.width = window.innerWidth + 'px';
		overlay.style.height = window.innerHeight + 'px';
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	}

	function start(s) {
		cancelFinish();
		var rect = shapeRect(s);
		if (!rect)
			return false;
		ensureOverlay();
		sizeOverlay();
		var baseAngle = 0;
		var frameW = rect.w;
		var frameH = rect.h;
		try {
			var props = s.sectionProperties.shapeRectangleProperties;
			if (props && typeof props.angleRadian === 'number')
				baseAngle = props.angleRadian;
			var id = s.sectionProperties.info && s.sectionProperties.info.id;
			var prev = window.__unityRotation;
			if (prev && prev.id === id) {
				baseAngle = prev.angle;
				frameW = prev.w || frameW;
				frameH = prev.h || frameH;
			}
		} catch (e) {}
		var dot0 = rotationDot(s, rotationSub(s));
		state = {
			section: s,
			sub: rotationSub(s),
			rect: rect,
			cx: rect.x + rect.w * 0.5,
			cy: rect.y + rect.h * 0.5,
			baseAngle: baseAngle,
			frameW: frameW,
			frameH: frameH,
			pointerStart: dot0 ? Math.atan2(dot0.y - (rect.y + rect.h * 0.5), dot0.x - (rect.x + rect.w * 0.5)) : -Math.PI * 0.5,
			angle: 0,
			cap: capture(rect),
			pointer: null,
			el: null,
			vis: null,
			svg: null,
			svgDisplay: null
		};
		try {
			state.el = s.containerObject && s.containerObject.canvas;
			if (state.el) {
				state.vis = state.el.style.visibility;
				state.el.style.visibility = 'hidden';
			}
			state.svg = s.sectionProperties.svg;
			if (state.svg) {
				state.svgDisplay = state.svg.style.display;
				state.svg.style.display = 'none';
			}
		} catch (e) {}
		draw();
		return true;
	}

	function update(distance) {
		if (!state || !distance)
			return;
		var dot = rotationDot(state.section, state.sub) || { x: state.rect.x + state.rect.w * 0.5, y: state.rect.y - 30 * app.dpiScale };
		var dotX = dot.x;
		var dotY = dot.y;
		var px = dotX + distance[0];
		var py = dotY + distance[1];
		state.pointer = { x: px, y: py };
		var pointerAngle = Math.atan2(py - state.cy, px - state.cx);
		var next = pointerAngle - state.pointerStart;
		while (next - state.angle > Math.PI) next -= Math.PI * 2;
		while (next - state.angle < -Math.PI) next += Math.PI * 2;
		state.angle = next;
		if (raf === null) {
			raf = requestAnimationFrame(function () {
				raf = null;
				draw();
			});
		}
	}

	function draw() {
		if (!state || !ctx)
			return;
		var r = state.rect;
		var cx = state.cx;
		var cy = state.cy;
		var dpr = window.devicePixelRatio || 1;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

		// Cover the old image and its old frame while the preview is shown.
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(r.x - 3, r.y - 3, r.w + 6, r.h + 6);

		var frameAngle = state.baseAngle + state.angle;
		if (state.cap) {
			ctx.save();
			ctx.translate(cx, cy);
			ctx.rotate(state.angle);
			ctx.drawImage(state.cap, -r.w * 0.5, -r.h * 0.5, r.w, r.h);
			ctx.restore();
		}

		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate(frameAngle);

		var fw = state.frameW;
		var fh = state.frameH;
		// Google-style blue frame.
		ctx.strokeStyle = '#1a73e8';
		ctx.lineWidth = 1.5;
		ctx.setLineDash([3, 2]);
		ctx.strokeRect(-fw * 0.5, -fh * 0.5, fw, fh);
		ctx.setLineDash([]);

		var hw = 10;
		var points = [
			[-fw * 0.5, -fh * 0.5], [0, -fh * 0.5], [fw * 0.5, -fh * 0.5],
			[-fw * 0.5, 0], [fw * 0.5, 0],
			[-fw * 0.5, fh * 0.5], [0, fh * 0.5], [fw * 0.5, fh * 0.5]
		];
		ctx.fillStyle = '#fff';
		ctx.strokeStyle = '#1a73e8';
		ctx.lineWidth = 1.5;
		for (var i = 0; i < points.length; i++) {
			ctx.fillRect(points[i][0] - hw * 0.5, points[i][1] - hw * 0.5, hw, hw);
			ctx.strokeRect(points[i][0] - hw * 0.5, points[i][1] - hw * 0.5, hw, hw);
		}

		// Rotation dot above the top edge.
		ctx.beginPath();
		ctx.arc(0, -fh * 0.5 - 30 * app.dpiScale, 6, 0, Math.PI * 2);
		ctx.fillStyle = '#fff';
		ctx.fill();
		ctx.strokeStyle = '#1a73e8';
		ctx.lineWidth = 1.5;
		ctx.stroke();
		ctx.restore();

		// Angle badge near the pointer.
		if (state.pointer) {
			var deg = Math.round(((frameAngle * 180 / Math.PI) % 360 + 360) % 360);
			var label = deg + '\u00b0';
			ctx.font = '600 12px system-ui, -apple-system, sans-serif';
			var tw = ctx.measureText(label).width;
			var bw = tw + 12;
			var bh = 20;
			var bx = state.pointer.x + 14;
			var by = state.pointer.y + 14;
			ctx.fillStyle = '#1a73e8';
			ctx.beginPath();
			ctx.rect(bx, by, bw, bh);
			ctx.fill();
			ctx.fillStyle = '#fff';
			ctx.textBaseline = 'middle';
			ctx.fillText(label, bx + 6, by + bh * 0.5 + 1);
		}
	}

	function finish() {
		if (!state)
			return;
		try {
			if (state.el)
				state.el.style.visibility = state.vis || '';
			if (state.svg)
				state.svg.style.display = state.svgDisplay || '';
		} catch (e) {}
		if (overlay) {
			overlay.remove();
			overlay = null;
			ctx = null;
		}
		state = null;
	}

	function scheduleFinish() {
		cancelFinish();
		finishTimer = setTimeout(finish, 250);
	}

	function cancelFinish() {
		if (finishTimer) {
			clearTimeout(finishTimer);
			finishTimer = null;
		}
	}

	var drag = null;

	function rotationSub(s) {
		var subs = (s && s.sectionProperties && s.sectionProperties.subSections) || [];
		for (var i = 0; i < subs.length; i++) {
			var info = subs[i].sectionProperties && subs[i].sectionProperties.ownInfo;
			if (info && info.kind === 'ShapeRotationHandle')
				return subs[i];
		}
		return null;
	}

	function onRotateDown(e) {
		if (drag || e.button !== 0)
			return;
		try {
			if (!window.app || !app.map || !app.map._docLoaded)
				return;
			var s = section();
			if (!s)
				return;
			var sub = rotationSub(s);
			var dot = rotationDot(s, sub);
			if (!sub || !dot)
				return;
			if (Math.hypot(e.clientX - dot.x, e.clientY - dot.y) > 16)
				return;
			e.preventDefault();
			e.stopPropagation();
			if (!start(s))
				return;
			drag = { sub: sub, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0 };
			window.addEventListener('mousemove', onRotateMove, true);
			window.addEventListener('mouseup', onRotateUp, true);
		} catch (err) {}
	}

	function onRotateMove(e) {
		if (!drag)
			return;
		e.preventDefault();
		e.stopPropagation();
		drag.dx = e.clientX - drag.sx;
		drag.dy = e.clientY - drag.sy;
		drag.sub.sectionProperties.lastDraggingDistance = [drag.dx, drag.dy];
		update([drag.dx, drag.dy]);
	}

	function onRotateUp(e) {
		if (!drag)
			return;
		e.preventDefault();
		e.stopPropagation();
		window.removeEventListener('mousemove', onRotateMove, true);
		window.removeEventListener('mouseup', onRotateUp, true);
		var sub = drag.sub;
		sub.sectionProperties.lastDraggingDistance = [drag.dx, drag.dy];
		var co = sub.containerObject;

		var previous = co ? co.draggingSomething : undefined;
		try {
			if (co) co.draggingSomething = true;
			// onMouseUp only reads lastDraggingDistance; no SimplePoint needed.
			sub.onMouseUp(null, e);
		} catch (err) {
		} finally {
			if (co) co.draggingSomething = previous;
		}
		var refresh = null;
		try {
			if (state) {
				var id = state.section.sectionProperties.info && state.section.sectionProperties.info.id;
				var absolute = state.baseAngle + state.angle;
				window.__unityRotation = { id: id, angle: absolute, w: state.frameW, h: state.frameH };
				refresh = { rect: state.rect, w: state.frameW, h: state.frameH, angle: absolute };
			}
		} catch (err) {}
		drag = null;
		scheduleFinish();
		if (refresh) {
			setTimeout(function () { refreshRotatedTiles(refresh); }, 350);
		}
	}

	function refreshRotatedTiles(info) {
		try {
			var rm = window.RenderManager && window.RenderManager._instance;
			if (!rm || !rm.getTiles || !info || !info.rect)
				return;
			var dpi = app.dpiScale || 1;
			var cos = Math.abs(Math.cos(info.angle));
			var sin = Math.abs(Math.sin(info.angle));
			var fw = info.w * dpi;
			var fh = info.h * dpi;
			var bw = fw * cos + fh * sin;
			var bh = fw * sin + fh * cos;
			var cx = (info.rect.x + info.rect.w * 0.5) * dpi;
			var cy = (info.rect.y + info.rect.h * 0.5) * dpi;
			var x1 = Math.min(info.rect.x * dpi, cx - bw * 0.5) - 48;
			var y1 = Math.min(info.rect.y * dpi, cy - bh * 0.5) - 48;
			var x2 = Math.max((info.rect.x + info.rect.w) * dpi, cx + bw * 0.5) + 48;
			var y2 = Math.max((info.rect.y + info.rect.h) * dpi, cy + bh * 0.5) + 48;
			var zoom = Math.round(app.map.getZoom());
			var tileSize = rm.tileSize || 128;
			var dirty = 0;
			rm.getTiles().forEach(function (tile) {
				var c = tile.coords;
				if (!c || c.z !== zoom) return;
				var tx2 = c.x + tileSize;
				var ty2 = c.y + tileSize;
				if (tx2 < x1 || c.x > x2 || ty2 < y1 || c.y > y2) return;
				tile.forceKeyframe();
				dirty++;
			});
			if (dirty) rm.update();
		} catch (e) {}
	}

	function install() {
		var defs = window.app && window.app.definitions;
		var Rot = defs && defs.shapeHandleRotationSubSection;
		if (!Rot || !Rot.prototype || typeof Rot.prototype.onMouseMove !== 'function') {
			if (++attempts < 240) setTimeout(install, 250);
			return;
		}
		if (Rot.prototype.__unityLiveRotate) return;
		Rot.prototype.__unityLiveRotate = true;

		var move = Rot.prototype.onMouseMove;
		var up = Rot.prototype.onMouseUp;

		Rot.prototype.onMouseMove = function (position, distance) {
			var result = move.call(this, position, distance);
			try { update(distance); } catch (err) {}
			return result;
		};

		Rot.prototype.onMouseUp = function (point, e) {
			var result = up.call(this, point, e);
			try { scheduleFinish(); } catch (err) {}
			return result;
		};
	}

	window.addEventListener('mousedown', onRotateDown, true);
	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', install);
	else
		install();
})();

// --- COMMENT TIMESTAMP TIMEZONE ---------------------------------------------
// The engine sends comment dates as UTC ISO strings without a trailing "Z".
// JavaScript then parses them as local time, so a comment written at 22:28
// local shows as 15:28. Append the missing UTC marker and render in the
// browser's locale. Production 26.04.3.2 renders comments from
// `updateContent`; the newer source engine calls `updateMetadata`. Patch
// whichever method the running build exposes.
(function installCommentDateTimezone() {
	var attempts = 0;

	function fix(comment) {
		try {
			var raw = comment.sectionProperties.data && comment.sectionProperties.data.dateTime;
			if (!raw) return;
			// Some engine builds append ",..." metadata to the ISO value.
			var text = String(raw).trim().replace(/,.*$/, '');
			if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text))
				text += 'Z';
			var date = new Date(text);
			if (isNaN(date.getTime())) return;
			var options = {
				weekday: 'short', year: 'numeric', month: 'short',
				day: 'numeric', hour: 'numeric', minute: 'numeric'
			};
			var target = comment.sectionProperties.contentDate;
			if (target)
				target.innerText = date.toLocaleDateString(String.locale, options);
		} catch (e) {}
	}

	function wrap(C, name) {
		if (!C || !C.prototype || typeof C.prototype[name] !== 'function') return false;
		var original = C.prototype[name];
		if (original.__unityCommentDate) return true;
		var wrapped = function () {
			var result;
			try {
				result = original.apply(this, arguments);
			} finally {
				fix(this);
			}
			return result;
		};
		wrapped.__unityCommentDate = true;
		C.prototype[name] = wrapped;
		return true;
	}

	function install() {
		var C = window.app && window.app.definitions && window.app.definitions.Comment;
		var patched = wrap(C, 'updateMetadata');
		patched = wrap(C, 'updateContent') || patched;
		if (!patched) {
			if (++attempts < 240) setTimeout(install, 250);
			return;
		}
		C.prototype.__unityCommentDate = true;
	}
	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', install);
	else
		install();
})();

// --- SAME-ORIGIN WEBSOCKET --------------------------------------------------
// The editor shell can be served from the portal host (office...) while the
// build-time data-host points at uoffice.... coolwsd rejects a cross-origin
// WebSocket upgrade unless the URL carries a top-level WOPI access_token, so
// the editor loops on close code 1006. Keep the editor socket on the page
// origin (the ingress routes /cool to the engine) and forward the token.
(function installSameOriginWebSocket() {
	var Native = window.WebSocket;
	if (!Native)
		return;

	function tokenFrom(url) {
		try {
			var u = new URL(url, window.location.href);
			var t = u.searchParams.get('access_token');
			if (t)
				return t;
			var src = u.searchParams.get('WOPISrc') || '';
			for (var i = 0; i < 3; i++) {
				var m = /[?&]access_token=([^&]+)/.exec(src);
				if (m) {
					try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
				}
				try { src = decodeURIComponent(src); } catch (e) { break; }
			}
		} catch (e) {}
		return '';
	}

	function rewrite(raw) {
		try {
			if (typeof raw !== 'string' || raw.indexOf('/cool/') < 0)
				return raw;
			var u = new URL(raw, window.location.href);
			if (!u.searchParams.get('WOPISrc'))
				return raw;
			var token = tokenFrom(raw);
			if (token && !u.searchParams.get('access_token'))
				u.searchParams.set('access_token', token);
			if (u.host !== window.location.host) {
				u.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
				u.host = window.location.host;
			}
			return u.toString();
		} catch (e) {
			return raw;
		}
	}

	function Wrapped(url, protocols) {
		var fixed = rewrite(String(url));
		return protocols === undefined ? new Native(fixed) : new Native(fixed, protocols);
	}
	Wrapped.prototype = Native.prototype;
	['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) { Wrapped[k] = Native[k]; });
	try { window.WebSocket = Wrapped; } catch (e) {}
})();

// --- NO LOADING SKELETON ----------------------------------------------------
// The Tiles section paints grey heading/paragraph bars over a page while its
// zoom tiles are missing. On a fast zoom those bars flash and read as render
// corruption; keep the plain page background instead.
(function installNoLoadingSkeleton() {
	setInterval(function () {
		try {
			var a = window.app;
			if (!a || !a.sectionContainer || !a.CSections || !a.CSections.Tiles)
				return;
			var section = a.sectionContainer.getSectionWithName(a.CSections.Tiles.name);
			if (section && typeof section.drawWriterLoadingSkeleton === 'function' &&
				!section.__unityNoSkeleton) {
				section.__unityNoSkeleton = true;
				section.drawWriterLoadingSkeleton = function () {};
			}
		} catch (e) {}
	}, 1000);
})();

// Collabora CODE forces its welcome feature on in non-home mode. Branding loads
// before the deferred application bundle, so disable both the automatic modal
// and its "Latest Updates" menu entry without enabling connection-limited home mode.
window.enableWelcomeMessage = false;
window.autoShowWelcome = false;

// --- 0. ENVIRONMENT CLEANUP, AUTOFOCUS INTERCEPTION & CONSOLE FILTER ---
(function initConsoleAndEnvironmentCleanup() {
	// 0.1 Intercept autofocus attribute to eliminate Chromium cross-origin subframe autofocus warning
	try {
		var origSetAttribute = Element.prototype.setAttribute;
		Element.prototype.setAttribute = function(name, val) {
			if (name === 'autofocus') {
				return;
			}
			return origSetAttribute.apply(this, arguments);
		};
	} catch (e) {}

	// 0.2 Suppress internal debug/verbose logs from Collabora and Worker threads
	var noisyPatterns = [
		/^DEBUG:/i,
		/^debug:/i,
		/TaskWorker initialised/i,
		/Not a CODA app/i,
		/skipping backstage view initialization/i,
		/got sheetGeometry/i,
		/onStatusMsg:/i,
		/User doesn't exist/i
	];

	function isNoisy(args) {
		if (!args || !args.length) return false;
		for (var i = 0; i < args.length; i++) {
			var arg = args[i];
			if (typeof arg === 'string') {
				for (var p = 0; p < noisyPatterns.length; p++) {
					if (noisyPatterns[p].test(arg)) return true;
				}
			}
		}
		return false;
	}

	var methods = ['log', 'info', 'debug'];
	for (var m = 0; m < methods.length; m++) {
		(function(method) {
			var orig = console[method];
			if (typeof orig === 'function') {
				console[method] = function() {
					if (isNoisy(arguments)) return;
					return orig.apply(console, arguments);
				};
			}
		})(methods[m]);
	}

	// 0.3 Intercept WebWorker creation to silence worker-internal console.info logs
	try {
		var OrigWorker = window.Worker;
		if (typeof OrigWorker === 'function') {
			window.Worker = function(scriptUrl, options) {
				if (typeof scriptUrl === 'string' && scriptUrl.indexOf('TaskWorker') !== -1) {
					try {
						var bootstrap = 'self.console.info = (function(orig) { return function() { for (var i = 0; i < arguments.length; i++) { if (typeof arguments[i] === "string" && arguments[i].indexOf("TaskWorker initialised") !== -1) return; } return orig.apply(self.console, arguments); }; })(self.console.info); importScripts(' + JSON.stringify(scriptUrl) + ');';
						var blob = new Blob([bootstrap], { type: 'application/javascript' });
						var blobUrl = URL.createObjectURL(blob);
						return new OrigWorker(blobUrl, options);
					} catch (err) {
						return new OrigWorker(scriptUrl, options);
					}
				}
				return new OrigWorker(scriptUrl, options);
			};
			window.Worker.prototype = OrigWorker.prototype;
		}
	} catch (e) {}
})();

// The portal passes the deployment product name as ?unity_product_name=...
// so one editor image can serve multiple brands. Direct editor links without
// the parameter keep the neutral engine build name.
var unityRequestedProductName = (function () {
	try {
		var raw = new URLSearchParams(window.location.search).get('unity_product_name') || '';
		raw = raw.replace(/[\u0000-\u001F\u007F<>]/g, '').trim();
		return raw.slice(0, 64);
	} catch (e) {
		return '';
	}
})();
var brandProductName = unityRequestedProductName || 'Office Engine';
var brandProductURL = 'https://dric.gov.kh';
var brandProductFAQURL = 'https://dric.gov.kh';
var menuItems;

// --- 0. DIRECT EDITOR MODE ---------------------------------------------------
// The portal can open Collabora top-level (no iframe) instead of embedding it.
// In that mode this script owns the back/close navigation and cleans the
// address bar after Collabora has parsed the WOPISrc/access_token parameters.
var unityInitialParams = (function () {
	try { return new URLSearchParams(window.location.search); } catch (e) { return new URLSearchParams(); }
})();
var unityIsDirect = (function () {
	try { return window.parent === window; } catch (e) { return true; }
})();
var unityCleanUrl = unityInitialParams.get('unity_clean') || '';
var unityBackUrl = unityInitialParams.get('unity_back') || '';
var unityCleanupScheduled = false;

if (unityIsDirect) {
	try { document.documentElement.classList.add('unity-direct-editor'); } catch (e) {}
}

function unityResolveBackUrl() {
	if (!unityBackUrl) return '/';
	try {
		var target = new URL(unityBackUrl, window.location.origin);
		if (target.origin === window.location.origin) return target.href;
		var host = target.hostname || '';
		if (host === 'localhost' || host === '127.0.0.1' ||
			host === 'unity-workspace.com' || /\.unity-workspace\.com$/.test(host)) {
			return target.href;
		}
	} catch (e) {}
	return '/';
}

function unityGoBack() {
	// Embedded editor: ask the Next.js parent to navigate (it handles UI_Close).
	if (!unityIsDirect) {
		try {
			if (window.parent && window.parent !== window) {
				window.parent.postMessage(JSON.stringify({ MessageId: 'UI_Close' }), '*');
				return;
			}
		} catch (e) {}
	}

	// Prefer an explicit return target supplied by the portal.
	if (unityBackUrl) {
		try {
			window.location.href = unityResolveBackUrl();
			return;
		} catch (e) {}
	}

	// Otherwise behave like a browser back button.
	try {
		if (window.history && window.history.length > 1) {
			window.history.back();
			return;
		}
	} catch (e) {}

	try { window.location.href = '/'; } catch (e) {}
}

function unityCleanAddressBar() {
	if (!unityIsDirect || !unityCleanUrl) return;
	if (unityCleanUrl.charAt(0) !== '/' || unityCleanUrl.indexOf('//') === 0) return;
	try { history.replaceState({}, '', unityCleanUrl); } catch (e) {}
}

function unityScheduleAddressBarCleanup() {
	if (!unityIsDirect || !unityCleanUrl || unityCleanupScheduled) return;
	unityCleanupScheduled = true;

	// Wait until Collabora's global.js has consumed WOPISrc/access_token.
	var attempts = 0;
	var timer = setInterval(function () {
		attempts++;
		if (window.app && window.app.map) {
			clearInterval(timer);
			setTimeout(unityCleanAddressBar, 600);
		} else if (attempts > 40) {
			clearInterval(timer);
			unityCleanAddressBar();
		}
	}, 250);

	// Collabora exposes sendUnoCommand slightly after app.map appears.
	var hookTimer = setInterval(function () {
		unityHookDirectClose();
		if (window.app && window.app.map && window.app.map._unityDirectCloseHooked) {
			clearInterval(hookTimer);
		}
	}, 500);
	setTimeout(function () { clearInterval(hookTimer); }, 15000);

	window.addEventListener('load', function () {
		setTimeout(unityCleanAddressBar, 2500);
	});
}

function unityHookDirectClose() {
	if (!unityIsDirect) return;
	var map = window.app && window.app.map;
	if (!map || map._unityDirectCloseHooked) return;
	if (typeof map.sendUnoCommand !== 'function') return;
	map._unityDirectCloseHooked = true;

	var originalSendUno = map.sendUnoCommand;
	map.sendUnoCommand = function (cmd) {
		var value = String(cmd || '').toLowerCase();
		if (value === '.uno:closedoc' || value === '.uno:closewin' || value === 'closedoc') {
			unityGoBack();
			return;
		}
		return originalSendUno.apply(this, arguments);
	};
}

function unityInstallDirectNavigation() {
	if (!unityIsDirect) return;

	// Close document -> back to Drive / Workspace.
	document.addEventListener('click', function (e) {
		var el = e.target;
		while (el && el !== document.body && el !== document.documentElement) {
			if (typeof el.getAttribute !== 'function') {
				el = el.parentElement;
				continue;
			}
			var id = (el.id || '').toLowerCase();
			var cmd = (el.getAttribute('data-command') || el.getAttribute('command') || '').toLowerCase();
			var title = (el.getAttribute('title') || el.getAttribute('aria-label') || '').toLowerCase();
			var className = (el.className && typeof el.className === 'string') ? el.className.toLowerCase() : '';

			var isClose =
				cmd === '.uno:closedoc' || cmd === '.uno:closewin' || cmd === 'closedoc' ||
				id === 'close-document' || className.indexOf('close-document') !== -1 ||
				(title === 'close document' || title === 'close') && (className.indexOf('close') !== -1 || id.indexOf('close') !== -1);

			if (isClose) {
				e.preventDefault();
				e.stopPropagation();
				e.stopImmediatePropagation();
				unityGoBack();
				return false;
			}
			el = el.parentElement;
		}
	}, true);

	unityScheduleAddressBarCleanup();
}

unityInstallDirectNavigation();

// --- BOUNDED POLLING ---------------------------------------------------------
// Overlay maintenance tasks used to run on forever-intervals, waking the main
// thread every second even when the editor sat idle. Poll only while the tab is
// visible and stop once the startup window has passed. Permanent behaviour is
// installed by patching prototypes/handlers, not by polling.
function unityPoll(task, intervalMs, maxAttempts) {
	var attempts = 0;
	var id = setInterval(function () {
		if (document.hidden) return;
		attempts++;
		try {
			task();
		} catch (e) {}
		if (attempts >= maxAttempts) clearInterval(id);
	}, intervalMs);
	return id;
}

// --- ZOOM PERFORMANCE --------------------------------------------------------
// Collabora animates zoom through intermediate levels via zoomStep(); each
// step can request/render new tiles. Jump straight to the target level so one
// zoom action produces one tile render instead of several.
//
// Do NOT force animate=false on zoomIn/zoomOut: that bypasses Collabora's
// postZoomAnimation() finalisation, which recenters the document and fits the
// tiles, and leaves the view jumping/glitching afterwards.
function unityApplyPerformanceTuning() {
	var map = window.app && window.app.map;
	if (!map || map._unityPerfTuned) return;
	map._unityPerfTuned = true;
	try {
		map.options.zoomLevelStepSize = 1.0;
		map.options.wheelZoomStepEndAfter = 100;
	} catch (e) {}
}

// --- ZOOM HELPERS -----------------------------------------------------------
// No minimum zoom: a slide/document can be zoomed out as small as needed.
// Ctrl/Cmd+0 snaps back to 100%.
var UNITY_DEFAULT_ZOOM_PERCENT = 100;

function unityDefaultZoomIndex(map) {
	try {
		if (map && typeof map.getZoomIndex === 'function') {
			var idx = map.getZoomIndex(UNITY_DEFAULT_ZOOM_PERCENT);
			if (typeof idx === 'number' && isFinite(idx)) return idx;
		}
	} catch (e) {}
	return 10;
}

function unityResetZoom(map) {
	try {
		map.setZoom(unityDefaultZoomIndex(map), null, true);
	} catch (e) {}
}

function unityInstallZoomControls(map) {
	if (map._unityZoomControls) return;
	map._unityZoomControls = true;

	// Ctrl/Cmd+0 resets the editor zoom, not the browser page zoom.
	document.addEventListener(
		'keydown',
		function (e) {
			var isZero = e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0';
			if (!isZero || !(e.ctrlKey || e.metaKey) || e.altKey) return;
			e.preventDefault();
			e.stopPropagation();
			unityResetZoom(map);
		},
		true
	);

	// Ctrl/Cmd + wheel (and trackpad pinch) used to run Collabora's painter
	// interpolation: it scales the previous frame while new tiles are fetched,
	// so for a moment the page appears shrunk into a corner and then snaps
	// back. Route these gestures through the same discrete zoom the +/- buttons
	// use: one step, one tile render, no scaled preview.
	var lastWheelZoom = 0;
	window.addEventListener(
		'wheel',
		function (e) {
			if (!(e.ctrlKey || e.metaKey)) return;
			if (!window.app || !window.app.map) return;
			e.preventDefault();
			e.stopImmediatePropagation();
			var now = Date.now();
			if (now - lastWheelZoom < 160) return;
			lastWheelZoom = now;
			try {
				if (e.deltaY < 0) map.zoomIn(1, null, true);
				else map.zoomOut(1, null, true);
			} catch (err) {}
		},
		{ capture: true, passive: false }
	);

}

// --- SLIDE NAVIGATOR THUMBNAILS ---------------------------------------------
// Impress/Draw thumbnails never load in the Navigation sidebar, for two
// independent reasons:
//
//   1. The preview queue only requests parts it considers visible relative to
//      #slide-sorter. When the user works from the Navigation sidebar, every
//      queued preview is shifted off the queue and dropped without a request.
//   2. Several callers pass the 0-based tile index as the part id, but Impress
//      documents address parts by real ids (46, 217, 225 ...). The kit logs
//      "Skipping the render of the gone part N" and never answers, which also
//      deadlocks the preview queue (its in-flight counter never decrements).
//
// Fix both, then keep re-requesting the previews that were dropped.
// --- SLIDE PART ID RESOLUTION ------------------------------------------------
// Impress addresses slides by part id, not by position: once masters/notes take
// parts, ids are gapped (46, 217, 225 ...). Several UI paths pass the 0-based
// position instead, or do setPart(selected + 1) for next/previous, which lands
// on a part that does not exist and renders nothing.
//
// Resolve those to the real part id once, for previews, navigation and
// selection. Documents numbered 1..N keep their behaviour because their values
// are already valid part ids.
function unityPartList(map) {
	try {
		return (window.app && window.app.impress && window.app.impress.partList) || null;
	} catch (e) {
		return null;
	}
}

function unityPartIndex(map, list) {
	var current = map._docLayer && map._docLayer._selectedPart;
	for (var i = 0; i < list.length; i++) {
		if (list[i] && list[i].part === current) return i;
	}
	return -1;
}

function unityResolvePart(map, part) {
	var list = unityPartList(map);
	if (!list || !list.length) return part;

	if (part === 'next' || part === 'prev') {
		var current = unityPartIndex(map, list);
		if (current < 0) return part;
		var target = part === 'next' ? current + 1 : current - 1;
		if (target < 0) target = 0;
		if (target >= list.length) target = list.length - 1;
		return list[target] && typeof list[target].part === 'number' ? list[target].part : part;
	}

	if (typeof part !== 'number' || !isFinite(part)) return part;

	// UI callers (thumbnail click, arrows, PageUp/PageDown) pass a 0-based
	// slide index. Treat anything inside the slide range as an index first:
	// gapped documents can also have low part ids (masters), so "is this a
	// real id?" is not a reliable test and made some decks still go blank.
	if (part >= 0 && part < list.length && list[part] && typeof list[part].part === 'number') {
		return list[part].part;
	}
	for (var i = 0; i < list.length; i++) {
		if (list[i] && list[i].part === part) return part; // real part id
	}
	return part;
}

// Wrap setPart/selectPart so every navigation path (thumbnails, arrows,
// PageUp/PageDown, ctrl/shift selection) targets a real part.
function unityInstallPartNavigation(map) {
	if (map._unityPartNav) return;
	if (typeof map.isPresentationOrDrawing !== 'function') return;
	if (!map.isPresentationOrDrawing()) return;
	map._unityPartNav = true;

	if (typeof map.setPart === 'function' && !map._unityOrigSetPart) {
		map._unityOrigSetPart = map.setPart;
		map.setPart = function (part) {
			var layer = this._docLayer;
			var list = unityPartList(this);
			var id = unityResolvePart(this, part);
			if (!layer || !list || typeof id !== 'number') {
				return map._unityOrigSetPart.apply(this, arguments);
			}

			// Collabora validates `part < _parts`, where _parts is the *count*
			// of slides; with gapped part ids a real id (217) is always
			// rejected. Widen the bound for the call, then restore it so the
			// rest of the UI keeps seeing the real slide count.
			var savedParts = layer._parts;
			layer._parts = Math.max(savedParts, list[list.length - 1].part + 1);
			try {
				return map._unityOrigSetPart.call(this, id);
			} finally {
				layer._parts = savedParts;
			}
		};
	}
}

function unityInstallSlidePreviewFix(map) {
	if (map._unitySlidePreviewFix) return;
	if (typeof map.isPresentationOrDrawing !== 'function') return;
	if (!map.isPresentationOrDrawing()) return;
	var layer = map._docLayer;
	var preview = layer && layer._preview;
	if (!preview || !preview._previewTiles) return;
	map._unitySlidePreviewFix = true;

	// 1. Treat an open Navigation sidebar as a visible preview area.
	var origVisible = preview._isPreviewVisible;
	if (typeof origVisible === 'function' && !preview._unityOrigVisible) {
		preview._unityOrigVisible = origVisible;
		preview._isPreviewVisible = function (part) {
			try {
				if (origVisible.call(this, part)) return true;
			} catch (e) {}
			var nav = document.getElementById('navigation-sidebar');
			return !!nav && nav.getBoundingClientRect().width > 0;
		};
	}

	// 2. Translate a slide index (0, 1, 2 ...) to the document part id.
	// Real part ids are left untouched, so documents numbered 1..N keep working.
	if (!map._unityOrigGetPreview && typeof map.getPreview === 'function') {
		map._unityOrigGetPreview = map.getPreview;
		map.getPreview = function (id, part, width, height, options) {
			return map._unityOrigGetPreview.call(
				this,
				id,
				unityResolvePart(this, part),
				width,
				height,
				options
			);
		};
	}

	var lastFetched = -1;
	var stalls = 0;
	unityPoll(function () {
		var tiles = preview._previewTiles;
		if (!tiles || !tiles.length) return;

		var nav = document.getElementById('navigation-sidebar');
		var sorter = document.getElementById('slide-sorter');
		var open =
			(nav && nav.getBoundingClientRect().width > 0) ||
			(sorter && sorter.getBoundingClientRect().width > 0);
		if (!open) return;

		var fetched = 0;
		for (var i = 0; i < tiles.length; i++) {
			if (tiles[i] && tiles[i].fetched) fetched++;
		}
		if (fetched === tiles.length) return;
		if (fetched === lastFetched) {
			if (++stalls > 8) return; // give up instead of hammering
		} else {
			stalls = 0;
			lastFetched = fetched;
		}

		// Collabora's queue only advances when a preview arrives, so requests
		// that are refused ("gone part") leave its in-flight counter stuck and
		// the queue frozen. Clear the stale accounting ourselves, let the queue
		// drain, and re-request whatever is still missing.
		var queued = map._previewQueue && map._previewQueue.length > 0;
		if (map._previewRequestsOnFly > 0 || queued) {
			map._previewRequestsOnFly = 0;
			map._timeToEmptyQueue = new Date(0);
			try {
				map._processPreviewQueue();
			} catch (e) {}
			if (queued) return; // let this batch come back first
		}

		var options = preview.options || {};
		var budget = 6;
		for (var j = 0; j < tiles.length && budget > 0; j++) {
			if (!tiles[j] || tiles[j].fetched) continue;
			budget--;
			try {
				map.getPreview(j, j, options.maxWidth, options.maxHeight, {
					autoUpdate: !!options.autoUpdate
				});
			} catch (e) {}
		}
	}, 1500, 200);
}

// --- SHAPE DRAG FIDELITY -----------------------------------------------------
// Presentations and drawings open with Snap to Grid enabled, but no grid is
// drawn on the slide. Every handle drag is then quantised to a grid cell (~24px
// at 100%), so a small drag does nothing, and a drag that ends just short of a
// grid line can snap *back* the other way. Users read that as "I dragged left
// and it went right" / "I tried to make it smaller and it got bigger". Turn the
// snap off once per document so handles track the pointer exactly; users can
// still re-enable it from View > Snap to Grid.
function unityDisableGridSnap(map) {
	if (!map || map._unityGridSnapDisabled) return;
	var type = '';
	try {
		type = map.getDocType ? map.getDocType() : '';
	} catch (e) {}
	if (type !== 'presentation' && type !== 'drawing') return;
	map._unityGridSnapDisabled = true;
	try {
		map.sendUnoCommand('.uno:GridUse', {
			GridUse: { type: 'boolean', value: 'false' }
		});
	} catch (e) {}
}

// --- FIT SLIDE ON OPEN -------------------------------------------------------
// Browsers restore the previous zoom level, so a presentation can open at 100%
// on a viewport where the slide needs ~60-70%: the slide then renders cropped
// and looks "zoomed in" even though the status bar says 100%. If the current
// part is wider than the canvas, fit it once (the fit path is allowed below
// the 100% user-zoom floor).
function unityEnsureSlideFits(map) {
	try {
		if (!map || !map._docLayer) return;
		if (typeof map.isPresentationOrDrawing !== 'function') return;
		if (!map.isPresentationOrDrawing()) return;

		var layer = map._docLayer;
		var part = typeof layer._selectedPart === 'number' ? layer._selectedPart : 0;
		var partWidth = layer.getPartWidth ? layer.getPartWidth(part) : 0;
		if (!partWidth) return;

		var scale = map.getZoomScale ? map.getZoomScale(map.getZoom(), map.options.zoom) : 1;
		var divisor = window.app && window.app.twipsToPixels ? window.app.twipsToPixels : 1440;
		var renderedWidth = (partWidth * scale) / divisor;
		var availableWidth = map.getSize ? map.getSize().x : 0;
		if (!availableWidth || renderedWidth <= availableWidth * 0.97) return;

		var layout = window.app.activeDocument && window.app.activeDocument.activeLayout;
		if (!layout || typeof layout.adjustViewZoomLevel !== 'function') return;

		try {
			layout.adjustViewZoomLevel();
		} catch (e) {}
	} catch (e) {}
}

// --- CONTEXT MENU POSITION ---------------------------------------------------
// Collabora positions its jQuery context menu from page coordinates. With a
// zoomed canvas the computed point can land at the window corner instead of
// under the pointer, so we re-anchor the root list at the real pointer.
// Only the root list is ever touched: submenus are laid out by
// jQuery-contextMenu itself and forcing a positioning scheme on them makes them
// flow inside their parent item (visible as blank rows in the parent menu).
(function initContextMenuPosition() {
	var point = null;
	var tries = 0;
	var anchored = null;

	function resetAnchor(menu) {
		if (!menu) return;
		menu.style.position = '';
		menu.style.left = '';
		menu.style.top = '';
		menu.removeAttribute('data-unity-positioned');
		menu._unityContextRepositioned = false;
		if (anchored === menu) anchored = null;
	}

	function isRootMenu(menu) {
		if (!menu || menu.nodeType !== 1) return false;
		if (!menu.classList || !menu.classList.contains('context-menu-root')) return false;
		var parent = menu.parentElement;
		return !parent || !parent.closest('.context-menu-list');
	}

	function place() {
		if (!point) return true;
		var menus = document.querySelectorAll('.context-menu-list');
		for (var i = 0; i < menus.length; i++) {
			var menu = menus[i];
			if (!isRootMenu(menu)) continue;
			var style = window.getComputedStyle(menu);
			if (style.display === 'none') continue;
			var width = menu.offsetWidth || 0;
			var height = menu.offsetHeight || 0;
			if (!width || !height) continue;

			// Keep the plugin's coordinate space (the list's offsetParent) so
			// submenu offsets and collision handling stay correct.
			var offsetParent = menu.offsetParent || document.body;
			var origin = offsetParent.getBoundingClientRect();
			var originLeft = origin.left + window.pageXOffset;
			var originTop = origin.top + window.pageYOffset;

			var viewLeft = window.pageXOffset;
			var viewTop = window.pageYOffset;

			// Place at the pointer, clamped to the viewport. The first position
			// uses the plugin's coordinate space; the measured correction below
			// absorbs canvas zoom/offset-parent differences that previously made
			// the menu open a little down-left of the pointer.
			var desiredLeft = Math.max(4, Math.min(point.x, document.documentElement.clientWidth - width - 6));
			var desiredTop = Math.max(4, Math.min(point.y, document.documentElement.clientHeight - height - 6));
			var left = viewLeft + desiredLeft;
			var top = viewTop + desiredTop;

			if (anchored && anchored !== menu) resetAnchor(anchored);
			menu.style.position = 'absolute';
			menu.style.left = (left - originLeft) + 'px';
			menu.style.top = (top - originTop) + 'px';

			var placedRect = menu.getBoundingClientRect();
			var dx = desiredLeft - placedRect.left;
			var dy = desiredTop - placedRect.top;
			if (Math.abs(dx) > 0.5) {
				menu.style.left = (parseFloat(menu.style.left) + dx) + 'px';
			}
			if (Math.abs(dy) > 0.5) {
				menu.style.top = (parseFloat(menu.style.top) + dy) + 'px';
			}
			anchored = menu;

			var jQuery = window.jQuery;
			if (jQuery) {
				jQuery(menu)
					.off('contextmenu:hide.unityposition contextmenu:hidden.unityposition')
					.on('contextmenu:hide.unityposition contextmenu:hidden.unityposition', function () {
						resetAnchor(menu);
					});
			}

			point = null;
			// The plugin can re-position the menu after its content is measured
			// (for example flipping it upward near the bottom edge). Re-apply
			// the measured correction once, after that layout settles, then
			// reveal the root menu. Keeping it hidden until this pass prevents
			// the bottom-left flash before the final position is applied.
			if (!menu._unityContextRepositioned) {
				menu._unityContextRepositioned = true;
				var savedPoint = { x: desiredLeft, y: desiredTop };
				setTimeout(function () {
					if (!menu || !document.body.contains(menu)) return;
					point = savedPoint;
					tries = 0;
					place();
					menu.setAttribute('data-unity-positioned', '1');
					point = null;
				}, 120);
			} else {
				menu.setAttribute('data-unity-positioned', '1');
			}
			return true;
		}
		return false;
	}

	function poll() {
		if (!point) return;
		if (place()) return;
		if (++tries > 40) {
			point = null;
			return;
		}
		setTimeout(poll, 50);
	}

	function remember(e) {
		if (e.type !== 'contextmenu' && e.button !== 2) return;
		if (anchored) resetAnchor(anchored);
		point = { x: e.clientX, y: e.clientY };
		tries = 0;
		setTimeout(poll, 0);
	}

	document.addEventListener('contextmenu', remember, true);
	document.addEventListener('mousedown', remember, true);
})();

// --- CONTEXT MENU RUNTIME GUARD ---------------------------------------------
// CSS is not enough in every cached/zoom/LibreOfficeKit path. Enforce the two
// invariants directly on the live DOM: a root menu stays hidden until the
// position pass marks it, and a submenu is visible only while its own parent
// item is hovered.
(function initContextMenuGuard() {
	function guard() {
		var roots = document.querySelectorAll('.context-menu-list.context-menu-root');
		for (var i = 0; i < roots.length; i++) {
			var menu = roots[i];
			if (window.getComputedStyle(menu).display === 'none') continue;
			if (!menu.hasAttribute('data-unity-positioned')) {
				menu.style.setProperty('visibility', 'hidden', 'important');
			} else {
				menu.style.setProperty('visibility', 'visible', 'important');
			}
		}

		// Do not override submenu visibility here. jQuery-contextMenu opens
		// submenus on click and on hover; forcing visibility from this guard
		// made Anchor/Arrange and other submenus appear broken.
	}

	try {
		var observer = new MutationObserver(guard);
		observer.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ['style', 'class', 'data-unity-positioned']
		});
	} catch (e) {}
	document.addEventListener('mousemove', guard, true);
	document.addEventListener('mouseover', guard, true);
	setInterval(guard, 120);
})();

// --- SINGLE OPEN CONTEXT SUBMENU ---------------------------------------------
// Submenus are separate lists in the DOM (sometimes outside their parent item).
// Open only the chain belonging to the item the pointer is actually over.
(function initSingleContextSubmenu() {
	var activeSub = null;

	function submenuParent(sub) {
		try {
			var $ = window.jQuery;
			var opt = $ ? $(sub).data('contextMenu') : null;
			if (opt && opt.$node && opt.$node[0]) return opt.$node[0];
		} catch (e) {}
		return null;
	}

	function containingSub(item) {
		if (!item || !item.closest) return null;
		var sub = item.closest('.context-menu-list');
		if (!sub || sub.classList.contains('context-menu-root')) return null;
		return sub;
	}

	function childSub(item) {
		var subs = document.querySelectorAll('.context-menu-list:not(.context-menu-root)');
		for (var i = 0; i < subs.length; i++) {
			if (submenuParent(subs[i]) === item) return subs[i];
		}
		return null;
	}

	function hideAllSubmenus() {
		activeSub = null;
		var subs = document.querySelectorAll('.context-menu-list:not(.context-menu-root)');
		for (var i = 0; i < subs.length; i++) {
			subs[i].style.setProperty('display', 'none', 'important');
			subs[i].style.removeProperty('visibility');
			subs[i].style.removeProperty('pointer-events');
		}
		var open = document.querySelectorAll('.context-menu-item.context-menu-hover, .context-menu-item.context-menu-visible');
		for (var j = 0; j < open.length; j++)
			open[j].classList.remove('context-menu-hover', 'context-menu-visible');
	}

	function renderChain(sub) {
		var keep = [];
		var cur = sub;
		while (cur) {
			keep.push(cur);
			var parentItem = submenuParent(cur);
			cur = parentItem ? containingSub(parentItem) : null;
		}
		var subs = document.querySelectorAll('.context-menu-list:not(.context-menu-root)');
		for (var i = 0; i < subs.length; i++) {
			var active = keep.indexOf(subs[i]) !== -1;
			if (active) {
				subs[i].style.setProperty('display', 'block', 'important');
				subs[i].style.removeProperty('visibility');
				subs[i].style.removeProperty('pointer-events');
			} else {
				subs[i].style.setProperty('display', 'none', 'important');
				subs[i].style.removeProperty('visibility');
				subs[i].style.removeProperty('pointer-events');
			}
		}
	}

	function showChain(sub) {
		activeSub = sub;
		renderChain(sub);
		// The menu plugin rewrites display after the item event; re-assert once
		// after its handler has finished.
		setTimeout(function () {
			if (activeSub === sub) renderChain(sub);
		}, 0);
	}

	function hasVisibleRoot() {
		var roots = document.querySelectorAll('.context-menu-list.context-menu-root');
		for (var i = 0; i < roots.length; i++) {
			var style = window.getComputedStyle(roots[i]);
			if (style.display !== 'none' && style.visibility !== 'hidden') return true;
		}
		return false;
	}

	setInterval(function () {
		if (!document.querySelector('.context-menu-list')) return;
		if (!hasVisibleRoot()) { activeSub = null; return; }
		if (activeSub) renderChain(activeSub);
		else hideAllSubmenus();
	}, 60);

	function onPointer(e) {
		if (!e.target || !e.target.closest) return;
		var item = e.target.closest('.context-menu-item');
		if (!item) return;
		var sub = childSub(item) || containingSub(item);
		if (sub) showChain(sub);
		else hideAllSubmenus();
	}

	document.addEventListener('mouseover', onPointer, true);
	document.addEventListener('mousemove', onPointer, true);
	document.addEventListener('click', onPointer, true);
	document.addEventListener('focusin', onPointer, true);
	document.addEventListener('mouseout', function (e) {
		if (!e.target || !e.target.closest || !e.target.closest('.context-menu-list')) return;
		var to = e.relatedTarget;
		if (!to || !to.closest || !to.closest('.context-menu-list')) hideAllSubmenus();
	}, true);
})();

// --- START EDITABLE DOCUMENTS IN EDITING MODE --------------------------------
// Documents opened with edit permission sometimes start in Collabora's
// "Viewing" mode until the user picks Editing from the mode dropdown. For a
// normal writable document that is confusing, so switch to edit once the
// document has loaded. Read-only documents are left untouched.
(function initStartInEditMode() {
	var attempts = 0;
	var timer = setInterval(function () {
		var map = window.app && window.app.map;
		var file = window.app && window.app.file;
		if (!map || !map._docLoaded || !file) {
			if (++attempts > 40) clearInterval(timer);
			return;
		}
		if (file.permission === "readonly" || file.permission === "view" || file.permission === "read") {
			clearInterval(timer);
			return;
		}
		if (map.isEditMode && map.isEditMode()) {
			clearInterval(timer);
			return;
		}
		try {
			if (typeof map._switchToEditMode === "function") {
				map._switchToEditMode();
			} else if (typeof map.setPermission === "function") {
				map.setPermission("edit");
			}
		} catch (e) {}
		if (++attempts > 20) clearInterval(timer);
	}, 500);
})();

(function unitySchedulePerformanceTuning() {
	var attempts = 0;
	var timer = setInterval(function () {
		attempts++;
		unityApplyPerformanceTuning();
		var map = window.app && window.app.map;
		if (map && map._unityPerfTuned) {
			unityInstallZoomControls(map);
			unityInstallPartNavigation(map);
			unityInstallSlidePreviewFix(map);
		}
		var isPresentation = false;
		try {
			isPresentation = !!(map && map.isPresentationOrDrawing && map.isPresentationOrDrawing());
		} catch (e) {}
		var previewDone = !isPresentation || (map && map._unitySlidePreviewFix);
		if (map && map._docLoaded) unityDisableGridSnap(map);
		if (map && map._docLoaded && isPresentation && !map._unitySlideFitDone) {
			map._unitySlideFitDone = true;
			setTimeout(function () {
				unityEnsureSlideFits(map);
			}, 1200);
		}
		if ((map && map._docLoaded && map._unityZoomControls && previewDone) || attempts > 240)
			clearInterval(timer);
	}, 500);
})();

// --- 1. THEME SYNCHRONIZATION & DYNAMIC ICON THEME SWITCHING ---
(function initThemeSync() {
	function isSystemDark() {
		return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
	}

	function getUrlTheme() {
		try {
			var params = new URLSearchParams(window.location.search);
			var t = params.get('UITheme') || params.get('theme') || params.get('ui_theme');
			if (t === 'dark') return true;
			if (t === 'light') return false;
		} catch (e) {}
		return null;
	}

	function shouldBeDark() {
		if (window._customThemeOverride !== undefined) {
			return window._customThemeOverride;
		}
		var urlTheme = getUrlTheme();
		if (urlTheme !== null) return urlTheme;
		// next-themes (the portal) stores "light" | "dark" | "system" here.
		try {
			var portalTheme = localStorage.getItem('theme');
			if (portalTheme === 'dark') return true;
			if (portalTheme === 'light') return false;
		} catch (e) {}
		var saved = null;
		try { saved = localStorage.getItem('darkTheme'); } catch (e) {}
		if (saved === 'true') return true;
		if (saved === 'false') return false;
		return isSystemDark();
	}

	var _lastReportedDark = null;
	var _isApplyingFromParent = false;

	// Universal Icon Theme Swapper:
	// Automatically swaps toolbar & ribbon icons between /images/ (light charcoal #3a3a38)
	// and /images/dark/ (dark white #fafafa) to ensure perfect contrast in both themes.
	function ensureIconsMatchTheme(dark) {
		try {
			// Scope the query to icons whose src still needs switching. Scanning
			// every <img> on the page (hundreds, including document/canvas
			// artifacts) made theme sync a measurable main-thread cost.
			var selector = dark
				? 'img[src*="/images/"]:not([src*="/images/dark/"])'
				: 'img[src*="/images/dark/"]';
			var imgs = document.querySelectorAll(selector);
			for (var i = 0; i < imgs.length; i++) {
				var img = imgs[i];
				var src = img.getAttribute('src') || img.src || '';
				if (!src || src.indexOf('data:') === 0 || src.indexOf('blob:') === 0) continue;
				if (dark) {
					if (src.indexOf('/images/') !== -1 && src.indexOf('/images/dark/') === -1) {
						if (!img._themeFallbackHooked) {
							img._themeFallbackHooked = true;
							img.addEventListener('error', function() {
								if (this._themeFallbackSrc && this.src !== this._themeFallbackSrc) {
									var fb = this._themeFallbackSrc;
									this._themeFallbackSrc = null;
									this.src = fb;
								}
							});
						}
						img._themeFallbackSrc = src;
						img.src = src.replace('/images/', '/images/dark/');
					}
				} else {
					if (src.indexOf('/images/dark/') !== -1) {
						if (!img._themeFallbackHooked) {
							img._themeFallbackHooked = true;
							img.addEventListener('error', function() {
								if (this._themeFallbackSrc && this.src !== this._themeFallbackSrc) {
									var fb = this._themeFallbackSrc;
									this._themeFallbackSrc = null;
									this.src = fb;
								}
							});
						}
						img._themeFallbackSrc = src;
						img.src = src.replace('/images/dark/', '/images/');
					}
				}
			}

			var bgNodes = document.querySelectorAll('[style*="images/"]');
			for (var j = 0; j < bgNodes.length; j++) {
				var el = bgNodes[j];
				var bg = el.style.backgroundImage || '';
				if (!bg) continue;
				if (dark) {
					if (bg.indexOf('/images/') !== -1 && bg.indexOf('/images/dark/') === -1) {
						el.style.backgroundImage = bg.replace('/images/', '/images/dark/');
					}
				} else {
					if (bg.indexOf('/images/dark/') !== -1) {
						el.style.backgroundImage = bg.replace('/images/dark/', '/images/');
					}
				}
			}
		} catch (e) {}
	}

	function notifyParentTheme(dark) {
		if (_isApplyingFromParent) return;
		if (_lastReportedDark === dark) return;
		_lastReportedDark = dark;
		window._customThemeOverride = dark;
		try {
			localStorage.setItem('darkTheme', dark ? 'true' : 'false');
		} catch (err) {}
		if (window.prefs && typeof window.prefs.set === 'function') {
			window.prefs.set('darkTheme', dark);
			if (window.prefs._localStorageCache) {
				window.prefs._localStorageCache['darkTheme'] = dark ? 'true' : 'false';
			}
		}
		if (window.parent && window.parent !== window) {
			var themeName = dark ? 'dark' : 'light';
			window.parent.postMessage(JSON.stringify({
				MessageId: 'App_ThemeChanged',
				theme: themeName,
				isDark: dark
			}), '*');
			window.parent.postMessage(JSON.stringify({
				MessageId: 'Action_Theme_Resp',
				theme: themeName,
				isDark: dark
			}), '*');
		}
	}

	function applyThemeToCollabora(dark) {
		_lastReportedDark = dark;
		window._customThemeOverride = dark;
		try {
			localStorage.setItem('darkTheme', dark ? 'true' : 'false');
		} catch (err) {}

		if (window.prefs && typeof window.prefs.set === 'function') {
			window.prefs.set('darkTheme', dark);
			if (window.prefs._localStorageCache) {
				window.prefs._localStorageCache['darkTheme'] = dark ? 'true' : 'false';
			}
		}

		// Update root attributes
		if (dark) {
			document.documentElement.setAttribute('data-theme', 'dark');
			document.documentElement.setAttribute('data-bg-theme', 'dark');
		} else {
			document.documentElement.setAttribute('data-theme', 'light');
			document.documentElement.setAttribute('data-bg-theme', 'light');
		}

		// If Collabora UIManager is ready, invoke its native applyDarkMode method
		if (window.app && window.app.map && window.app.map.uiManager) {
			var uiManager = window.app.map.uiManager;
			if (typeof uiManager.applyDarkMode === 'function') {
				uiManager.applyDarkMode(dark, true);
			} else if (typeof uiManager.toggleDarkMode === 'function') {
				var cur = (window.prefs && typeof window.prefs.getBoolean === 'function')
					? window.prefs.getBoolean('darkTheme')
					: (document.documentElement.getAttribute('data-theme') === 'dark');
				if (cur !== dark) {
					uiManager.toggleDarkMode();
				}
			}
			try {
				window.app.map.fire('themechanged');
				window.app.map.fire('darkmodechanged');
			} catch (e) {}
		}

		// Update all icons immediately and with follow-up ticks to ensure lazy-rendered buttons update
		ensureIconsMatchTheme(dark);
		setTimeout(function() { ensureIconsMatchTheme(dark); }, 50);
		setTimeout(function() { ensureIconsMatchTheme(dark); }, 200);
		setTimeout(function() { ensureIconsMatchTheme(dark); }, 500);
	}

	// 1.1 Immediate attribute set on documentElement to prevent white flash
	var initialDark = shouldBeDark();
	_lastReportedDark = initialDark;
	if (initialDark) {
		document.documentElement.setAttribute('data-theme', 'dark');
		document.documentElement.setAttribute('data-bg-theme', 'dark');
	} else {
		document.documentElement.setAttribute('data-theme', 'light');
		document.documentElement.setAttribute('data-bg-theme', 'light');
	}

	// 1.2 Initialize uiDefaults and localStorage so Collabora's internal prefs match at boot
	if (!window.uiDefaults) {
		window.uiDefaults = {};
	}
	window.uiDefaults['darkTheme'] = initialDark ? 'true' : 'false';
	try {
		localStorage.setItem('darkTheme', initialDark ? 'true' : 'false');
	} catch (e) {}

	// 1.3 Hook Collabora UIManager & map events to keep Next.js parent in sync
	function hookCollaboraThemeIntegration() {
		if (window.app && window.app.map) {
			var map = window.app.map;
			var uiManager = map.uiManager;

			if (uiManager && !uiManager._unityThemeHooked) {
				uiManager._unityThemeHooked = true;

				var origLoadDark = uiManager.loadDarkMode;
				if (typeof origLoadDark === 'function') {
					uiManager.loadDarkMode = function() {
						var res = origLoadDark.apply(this, arguments);
						ensureIconsMatchTheme(true);
						notifyParentTheme(true);
						return res;
					};
				}

				var origLoadLight = uiManager.loadLightMode;
				if (typeof origLoadLight === 'function') {
					uiManager.loadLightMode = function() {
						var res = origLoadLight.apply(this, arguments);
						ensureIconsMatchTheme(false);
						notifyParentTheme(false);
						return res;
					};
				}
			}

			if (typeof map.on === 'function' && !map._unityThemeEventsHooked) {
				map._unityThemeEventsHooked = true;
				map.on('themechanged', function() {
					var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
					ensureIconsMatchTheme(isDark);
				});
				map.on('darkmodechanged', function() {
					var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
					ensureIconsMatchTheme(isDark);
					notifyParentTheme(isDark);
				});
				map.on('commandstatechanged', function(e) {
					if (e && e.commandName === 'toggledarktheme') {
						var isDark = (e.state === 'true' || e.state === true);
						ensureIconsMatchTheme(isDark);
						notifyParentTheme(isDark);
					}
				});
			}
		}
	}

	// Startup poll until Collabora map and uiManager are fully ready
	var attempts = 0;
	var startupInterval = setInterval(function() {
		attempts++;
		var dark = shouldBeDark();
		if (window.app && window.app.map && window.app.map.uiManager) {
			applyThemeToCollabora(dark);
			hookCollaboraThemeIntegration();
			hookNativeIntegration();
			clearInterval(startupInterval);
		}
		if (attempts > 60) {
			clearInterval(startupInterval);
		}
	}, 100);

	// 1.4 React dynamically when system theme changes
	if (window.matchMedia) {
		var mql = window.matchMedia('(prefers-color-scheme: dark)');
		var handleMediaChange = function(e) {
			var dark = e.matches;
			window._customThemeOverride = dark;
			applyThemeToCollabora(dark);
			notifyParentTheme(dark);
		};
		if (mql.addEventListener) {
			mql.addEventListener('change', handleMediaChange);
		} else if (mql.addListener) {
			mql.addListener(handleMediaChange);
		}
	}

	// 1.5 Listen for postMessage from parent Next.js application
	window.addEventListener('message', function(event) {
		if (!event || !event.data) return;
		try {
			var msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
			if (msg.MessageId === 'Action_ChangeTheme' || msg.type === 'change-theme' || msg.theme !== undefined || msg.isDark !== undefined) {
				var dark = (msg.theme === 'dark' || msg.isDark === true);
				_isApplyingFromParent = true;
				applyThemeToCollabora(dark);
				setTimeout(function() {
					_isApplyingFromParent = false;
				}, 300);
			}
		} catch (e) {}
	});

	// 1.6 Icons in dynamically rendered ribbon sections are handled by the
	// MutationObserver below. A document-wide click listener that re-scanned
	// every image on each click was removed: it ran on every editor click and
	// caused visible jank while typing/selecting.

	// 1.7 MutationObserver to instantly update any dynamically added DOM nodes (ribbon sections, dialogs)
	var iconSyncTimer = null;
	function scheduleIconSync() {
		clearTimeout(iconSyncTimer);
		iconSyncTimer = setTimeout(function() {
			var currentDark = document.documentElement.getAttribute('data-theme') === 'dark';
			ensureIconsMatchTheme(currentDark);
		}, 250);
	}
	if (typeof window.MutationObserver === 'function') {
		var iconObserver = new MutationObserver(function(mutations) {
			var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
			var hasNewImgs = false;
			for (var i = 0; i < mutations.length; i++) {
				var m = mutations[i];
				if (m.type === 'childList' && m.addedNodes.length > 0) {
					for (var j = 0; j < m.addedNodes.length; j++) {
						var n = m.addedNodes[j];
						if (n.nodeType === 1 && (n.tagName === 'IMG' || (n.querySelector && n.querySelector('img')))) {
							hasNewImgs = true;
							break;
						}
					}
				}
				if (hasNewImgs) break;
			}
			if (hasNewImgs) {
				scheduleIconSync();
			}
		});
		if (document.body) {
			iconObserver.observe(document.body, { childList: true, subtree: true });
		} else {
			window.addEventListener('DOMContentLoaded', function() {
				iconObserver.observe(document.body, { childList: true, subtree: true });
			});
		}
	}
})();

// --- 2. DRIC OFFICE BRANDING ---
function applyUnityBranding() {
	var titlebar = document.getElementById('document-titlebar');
	var docTitle = document.querySelector('.document-title');
	var logoHeader = document.getElementById('document-header');

	if (unityIsDirect) {
		// Direct mode is the real editor page: keep Collabora's own title bar and
		// header.
		if (titlebar) titlebar.style.removeProperty('display');
		if (docTitle) docTitle.style.removeProperty('display');
		if (logoHeader) logoHeader.style.removeProperty('display');
	} else {
		if (titlebar) titlebar.style.setProperty('display', 'none', 'important');
		if (docTitle) docTitle.style.setProperty('display', 'none', 'important');
		if (logoHeader) logoHeader.style.setProperty('display', 'none', 'important');
	}

	var logo = logoHeader && document.querySelector('#document-header > a');
	if (logo) {
		logo.setAttribute('data-cooltip', brandProductName);
		logo.setAttribute('aria-label', brandProductName);
		logo.setAttribute('href', unityIsDirect ? (unityBackUrl || '/') : brandProductURL);
		logo.style.setProperty('--doc-icon-url', "url('images/unity-icon.svg')", 'important');
		logo.style.setProperty('background-image', "url('images/unity-icon.svg')", 'important');
		logo.style.setProperty('background-size', '28px 28px', 'important');
		logo.style.setProperty('background-repeat', 'no-repeat', 'important');
		logo.style.setProperty('background-position', 'center', 'important');
	}
}

// --- 2.1 NATIVE DIALOG PRODUCT NAME ------------------------------------------
// LibreOffice substitutes %PRODUCTNAME with the build-time name ("Collabora
// Office") inside native dialogs such as the corrupt-document repair prompt.
// The dialog text is delivered as jsdialog JSON and/or rendered into the dialog
// DOM, so rewrite it in flight. Only dialog text nodes are touched; document
// content, comments and chat are never scanned.
var unityEngineName = brandProductName || 'Office Engine';
var unityProductNamePattern = /Collabora\s+Office(?:\s+\d+(?:\.\d+)*)?/g;
var unityProductOnlinePattern = /Collabora\s+Online(?:\s+Development\s+Edition)?/g;
var unityBuiltProductPattern = /\bOffice Engine\b/g;
var unityProductBarePattern = /\bCollabora\b/g;
var unityDialogTextKeys = {
	text: 1,
	title: 1,
	label: 1,
	caption: 1,
	message: 1,
	tooltip: 1,
	'aria-label': 1,
	accessibility: 1,
	placeholder: 1
};

function unityRebrandText(value) {
	if (typeof value !== 'string') return value;
	if (value.indexOf('Collabora') === -1 && value.indexOf('Office Engine') === -1) return value;
	return value
		.replace(unityProductNamePattern, unityEngineName)
		.replace(unityProductOnlinePattern, unityEngineName)
		.replace(unityBuiltProductPattern, unityEngineName)
		.replace(unityProductBarePattern, unityEngineName);
}

function unityRebrandDialogData(data) {
	if (!data || typeof data !== 'object') return;
	for (var key in data) {
		if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
		var value = data[key];
		if (typeof value === 'string' && unityDialogTextKeys[key]) {
			data[key] = unityRebrandText(value);
		} else if (value && typeof value === 'object') {
			unityRebrandDialogData(value);
		}
	}
}

(function initUnityDialogProductName() {
	// 1. Rewrite jsdialog payloads before the dialog builder renders them.
	var patched = false;
	function patchMessageRouter() {
		if (patched) return true;
		try {
			var router = window.JSDialog && window.JSDialog.MessageRouter;
			if (!router || typeof router.processMessage !== 'function') return false;
			var original = router.processMessage;
			router.processMessage = function (msgData, callbackFn) {
				try { unityRebrandDialogData(msgData); } catch (e) {}
				return original.call(this, msgData, callbackFn);
			};
			patched = true;
			return true;
		} catch (e) {
			return false;
		}
	}

	if (!patchMessageRouter()) {
		var routerTimer = setInterval(function () {
			if (patchMessageRouter()) clearInterval(routerTimer);
		}, 250);
		setTimeout(function () { clearInterval(routerTimer); }, 60000);
	}

	// 2. Fallback for dialogs already rendered (or rendered outside the JSON
	// router, e.g. the title bar of a tunneled dialog).
	function rebrandDialogDom(root) {
		if (!root || !document.createTreeWalker) return;
		try {
			var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
			var node;
			while ((node = walker.nextNode())) {
				var next = unityRebrandText(node.nodeValue);
				if (next !== node.nodeValue) node.nodeValue = next;
			}
		} catch (e) {}
	}

	function rebrandOpenDialogs() {
		var dialogs = document.querySelectorAll(
			'.jsdialog-container, .lokdialog-container, .lokdialog, .ui-dialog, #document-header'
		);
		for (var i = 0; i < dialogs.length; i++) rebrandDialogDom(dialogs[i]);
	}

	if (typeof window.MutationObserver === 'function') {
		var dialogSweepTimer = null;
		var dialogObserver = new MutationObserver(function () {
			if (dialogSweepTimer) return;
			dialogSweepTimer = setTimeout(function () {
				dialogSweepTimer = null;
				rebrandOpenDialogs();
			}, 50);
		});
		function observeDialogs() {
			if (document.body) {
				dialogObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
				rebrandOpenDialogs();
			}
		}
		if (document.body) observeDialogs();
		else document.addEventListener('DOMContentLoaded', observeDialogs);
	}
	setInterval(rebrandOpenDialogs, 1000);
})();

window.onload = function() {
	function setLogo() {
		var logoHeader = document.getElementById('document-header');
		var logo = logoHeader && document.querySelector('#document-header > a');
		if (!logo) {
			setTimeout(setLogo, 100);
		} else {
			applyUnityBranding();
			logo.addEventListener('click', function(e) {
				e.preventDefault();
				if (unityIsDirect) {
					unityGoBack();
					return;
				}
				window.open(brandProductURL, '_blank');
			});
			menuItems = document.querySelectorAll('#main-menu > li > a');
		}
	}
	setLogo();
};

document.onkeyup = function(e) {
	if (e.altKey && e.shiftKey && menuItems) {
		menuItems.forEach(function(menuItem) {
			menuItem.style.setProperty('text-decoration', 'underline', 'important');
		});
	}
};

// --- 3. UNITY OFFICE SAVE AS (Delegates to Next.js Tailwind Modal via UI_SaveAs) ---
function getUnityCurrentDocName() {
	var params = new URLSearchParams(window.location.search);
	var title = params.get('title');
	if (title) return title;
	if (window.app && window.app.map) {
		if (typeof window.app.map.getDocName === 'function') {
			var n = window.app.map.getDocName();
			if (n) return n;
		}
		if (window.app.map.options && window.app.map.options.doc) {
			return window.app.map.options.doc;
		}
	}
	var docNameInput = document.getElementById('document-name-input');
	if (docNameInput && docNameInput.value) return docNameInput.value;
	return 'Document 1.docx';
}

function getUnityFileId() {
	try {
		var params = new URLSearchParams(window.location.search);
		var wopiSrc = params.get('WOPISrc') ||
			(window.app && window.app.map && window.app.map.wopi && window.app.map.wopi.WOPISrc) || '';
		var match = String(wopiSrc).match(/\/wopi\/files\/([^/?#]+)/);
		if (match) return decodeURIComponent(match[1]);
		// Direct mode rewrites the address bar to the clean app URL
		// (`?id=udrive_...`) after the editor starts, so WOPISrc is not always
		// present by the time Save As is clicked.
		var idParam = params.get('id') || params.get('file') || params.get('doc') || '';
		if (idParam.indexOf('udrive_') === 0 || idParam.indexOf('draft_') === 0) {
			return decodeURIComponent(idParam);
		}
	} catch (e) {}
	return '';
}

function getUnityEditorApp() {
	try {
		var params = new URLSearchParams(window.location.search);
		var appName = (params.get('app') || '').toLowerCase();
		if (['word', 'sheet', 'slide', 'draw'].indexOf(appName) !== -1) return appName;
	} catch (e) {}
	var docType = '';
	try { docType = window.app.map.getDocType(); } catch (e) {}
	if (docType === 'spreadsheet') return 'sheet';
	if (docType === 'presentation') return 'slide';
	if (docType === 'drawing') return 'draw';
	return 'word';
}

// The WOPI file id is an opaque canonical id (spaces/<space>$<folder>!<file>)
// and does not contain the file name. The real WebDAV path is usually carried
// in the access_token extra parameters; when it is the opaque id, rebuild the
// path from the title (spaces/<space>$<folder>/<title>).
function getUnityWebdavPath() {
	try {
		var params = new URLSearchParams(window.location.search);
		var accessToken = params.get('access_token') || '';
		var path = '';
		var title = '';
		if (accessToken) {
			var parsed = new URLSearchParams(accessToken);
			path = parsed.get('webdavPath') || parsed.get('webdavpath') || '';
			title = parsed.get('title') || parsed.get('name') || '';
		}
		if (!path) path = params.get('webdavPath') || params.get('webdavpath') || '';
		if (!title) title = params.get('title') || params.get('name') || '';

		for (var i = 0; i < 4 && path.indexOf('%') !== -1; i++) {
			try {
				var next = decodeURIComponent(path);
				if (next === path) break;
				path = next;
			} catch (e) { break; }
		}

		if (path && path.indexOf('!') !== -1 && title) {
			var lastSegment = path.split('/').pop() || '';
			// The opaque id has no extension after the '!' marker.
			if (lastSegment.indexOf('.') === -1) {
				path = path.slice(0, path.lastIndexOf('!')) + '/' + title;
			}
		}
		return path;
	} catch (e) {}
	return '';
}

// Direct editor mode is a top-level Collabora page, so there is no React
// parent to host the Save As dialog. Ask for a name and use the same
// /api/documents/save-as endpoint the legacy editor uses.
function unityDownloadLocalCopy(currentName) {
	var download = window.confirm(
		'This document is still a local draft and is not in Drive yet.\n\n' +
		'Press OK to download a copy to your computer, or Cancel to wait until it has been saved to Drive.'
	);
	if (!download) return;
	try {
		var dotIdx = currentName.lastIndexOf('.');
		var dlFormat = dotIdx > 0 ? currentName.slice(dotIdx + 1).toLowerCase() : 'docx';
		window.app.map.downloadAs(currentName, dlFormat);
	} catch (e) {
		window.alert('Could not start the download. Use File > Export As or Download instead.');
	}
}

function unitySaveAsDrive(fileId, sourcePath, currentName, format, appName) {
	var dot = currentName.lastIndexOf('.');
	var ext = dot > 0 ? currentName.slice(dot) : '';
	var base = dot > 0 ? currentName.slice(0, dot) : currentName;
	var suggested = base + ' (Copy)' + ext;
	var newName = window.prompt('Save a copy in Drive as:', suggested);
	if (newName === null) return;
	newName = String(newName).trim();
	if (!newName) return;
	if (ext && newName.toLowerCase().indexOf('.') === -1) newName += ext;

	try { window.app.map.sendUnoCommand('.uno:Save'); } catch (e) {}

	// Give the WOPI bridge a moment to flush the current draft to UDrive
	// before COPY reads the source document.
	setTimeout(function () {
		fetch('/api/documents/save-as', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify({
				sourceFileId: fileId,
				sourcePath: sourcePath || getUnityWebdavPath(),
				sourceName: currentName,
				newName: newName,
				format: format || ''
			})
		}).then(function (res) {
			return res.json().catch(function () { return {}; }).then(function (data) {
				if (!res.ok) throw new Error(data.error || ('Save As failed (' + res.status + ')'));
				return data;
			});
		}).then(function (data) {
			if (!data || !data.newFileId) throw new Error('Save As did not return a new document');
			var url = '/' + appName +
				'?id=' + encodeURIComponent(data.newFileId) +
				'&title=' + encodeURIComponent(data.name || newName) +
				'&storage=udrive';
			window.location.href = url;
		}).catch(function (err) {
			window.alert(err && err.message ? err.message : 'Save As failed');
		});
	}, 900);
}

function unityDirectSaveAs(format) {
	var fileId = getUnityFileId();
	var appName = getUnityEditorApp();
	var currentName = getUnityCurrentDocName();

	if (fileId && fileId.indexOf('udrive_') === 0) {
		unitySaveAsDrive(fileId, getUnityWebdavPath(), currentName, format, appName);
		return;
	}

	// A fast template draft may already have been uploaded to Drive by the
	// WOPI bridge. Resolve its real udrive_ id before deciding whether this is
	// a local-only download.
	if (fileId && fileId.indexOf('draft_') === 0) {
		var statusUrl = '/api/documents/draft-status?file_id=' + encodeURIComponent(fileId) +
			'&webdavPath=' + encodeURIComponent(getUnityWebdavPath()) +
			'&title=' + encodeURIComponent(currentName);
		fetch(statusUrl, {
			credentials: 'same-origin',
			cache: 'no-store'
		}).then(function (res) {
			return res.json().catch(function () { return {}; });
		}).then(function (data) {
			if (data && data.upload_state === 'synced' && data.file_id) {
				unitySaveAsDrive(
					data.file_id,
					data.webdavPath || getUnityWebdavPath(),
					data.file_name || currentName,
					format,
					appName
				);
			} else {
				unityDownloadLocalCopy(currentName);
			}
		}).catch(function () {
			unityDownloadLocalCopy(currentName);
		});
		return;
	}

	unityDownloadLocalCopy(currentName);
}

var unitySaveAsPending = false;

function triggerUnitySaveAs(format) {
	if (unitySaveAsPending) return;
	unitySaveAsPending = true;
	setTimeout(function () { unitySaveAsPending = false; }, 2000);

	if (unityIsDirect) {
		unityDirectSaveAs(format);
		return;
	}
	if (window.parent && window.parent !== window) {
		window.parent.postMessage(JSON.stringify({
			MessageId: 'UI_SaveAs',
			format: format || '',
			title: getUnityCurrentDocName()
		}), '*');
	}
}

// Global capturing event listener to intercept notebookbar "Save As" button immediately
document.addEventListener('click', function(e) {
	var el = e.target;
	while (el && el !== document.body && el !== document.documentElement) {
		var id = (el.id || '').toLowerCase();
		var cmd = (el.getAttribute('data-command') || el.getAttribute('command') || '').toLowerCase();
		var title = (el.getAttribute('title') || el.getAttribute('aria-label') || '').toLowerCase();
		var text = (el.innerText || el.textContent || '').trim().toLowerCase();

		if (id === 'file-saveas' || id.indexOf('saveas') !== -1 ||
			cmd === '.uno:saveas' || cmd === 'saveas' ||
			(el.classList && (el.classList.contains('saveas') || el.classList.contains('save-as'))) ||
			title === 'save as' || title === 'save as...' ||
			(text === 'save as' && (el.tagName === 'BUTTON' || el.tagName === 'DIV' || el.tagName === 'A' || el.tagName === 'SPAN'))) {

			e.preventDefault();
			e.stopPropagation();
			e.stopImmediatePropagation();
			triggerUnitySaveAs();
			return false;
		}
		el = el.parentElement;
	}
}, true);

// Global keyboard shortcut: Cmd+Shift+S for Save As
document.addEventListener('keydown', function(e) {
	var isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
	var cmd = isMac ? e.metaKey : e.ctrlKey;
	if (cmd && e.shiftKey && (e.key === 's' || e.key === 'S')) {
		e.preventDefault();
		e.stopPropagation();
		e.stopImmediatePropagation();
		triggerUnitySaveAs();
	}
}, true);

function hookNativeIntegration() {
	if (!window.app || !window.app.map) return;

	// Hook openSaveAs
	window.app.map.openSaveAs = function(format) {
		if (unityIsDirect) {
			triggerUnitySaveAs(format);
			return;
		}
		if (format) {
			var wopi = window.app.map['wopi'];
			var fileName = (wopi && wopi.BaseFileName) || getUnityCurrentDocName();
			var dotIdx = fileName.lastIndexOf('.');
			var baseName = dotIdx !== -1 ? fileName.substr(0, dotIdx) : (fileName || 'document');
			var cleanFormat = String(format).replace(/^\./, '');
			if (typeof window.app.map.downloadAs === 'function') {
				window.app.map.downloadAs(baseName + '.' + cleanFormat, cleanFormat);
				return;
			}
		}
		triggerUnitySaveAs();
	};

	// Hook sendUnoCommand to catch .uno:SaveAs
	if (!window.app.map._unityOriginalSendUno && typeof window.app.map.sendUnoCommand === 'function') {
		window.app.map._unityOriginalSendUno = window.app.map.sendUnoCommand;
		window.app.map.sendUnoCommand = function(cmd, params) {
			if (cmd === '.uno:SaveAs' || cmd === 'SaveAs') {
				triggerUnitySaveAs();
				return;
			}
			return window.app.map._unityOriginalSendUno.apply(this, arguments);
		};
	}

	// Also listen for UI_SaveAs event from internal dispatchers
	if (typeof window.app.map.on === 'function') {
		window.app.map.on('postMessage', function(e) {
			if (e && (e.msgId === 'UI_SaveAs' || e.MessageId === 'UI_SaveAs')) {
				var fmt = e.args ? e.args.format : undefined;
				if (unityIsDirect) {
					triggerUnitySaveAs(fmt);
					return;
				}
				if (fmt) {
					var wopi = window.app.map['wopi'];
					var fileName = (wopi && wopi.BaseFileName) || getUnityCurrentDocName();
					var dotIdx = fileName.lastIndexOf('.');
					var baseName = dotIdx !== -1 ? fileName.substr(0, dotIdx) : (fileName || 'document');
					var cleanFormat = String(fmt).replace(/^\./, '');
					if (typeof window.app.map.downloadAs === 'function') {
						window.app.map.downloadAs(baseName + '.' + cleanFormat, cleanFormat);
						return;
					}
				}
				triggerUnitySaveAs();
			}
		});
	}
}

// Intercept postMessage events from parent or internal widgets
window.addEventListener('message', function(e) {
	var data = e.data;
	if (typeof data === 'string') {
		try { data = JSON.parse(data); } catch(err) { return; }
	}
	if (data && (data.MessageId === 'Action_SaveAs' || data.MessageId === 'UI_SaveAs')) {
		triggerUnitySaveAs();
	}
});

// --- 4. AUTO-RECOVERY & STORAGE ERROR INTERCEPTOR ---
(function initStorageErrorRecovery() {
	// Collabora shows "Unauthorized WOPI host" for any failed CheckFileInfo -
	// in practice an expired access token rather than a host allowlist problem.
	// Reloading the same URL reproduces it. Instead, hand the browser back to
	// the portal editor route, which mints a fresh token and reopens the file.
	function unityRecoverToPortal() {
		var target = '';
		try {
			if (unityCleanUrl && unityCleanUrl.charAt(0) === '/') target = unityCleanUrl;
		} catch (e) {}

		// One recovery attempt per tab per 30s, so a genuinely broken document
		// cannot put the browser in a redirect loop.
		try {
			var key = 'unity_editor_recovery_at';
			var last = parseInt(window.sessionStorage.getItem(key) || '0', 10);
			if (Date.now() - last < 30000) target = '';
			else window.sessionStorage.setItem(key, String(Date.now()));
		} catch (e) {}

		if (target) {
			window.location.replace(target);
			return;
		}
		try {
			if (unityBackUrl) {
				window.location.replace(unityResolveBackUrl());
				return;
			}
		} catch (e) {}
		window.location.replace('/');
	}

	function checkAndFixErrorDialog() {
		// Only inspect actual dialog containers. Scanning every div/p/span in a
		// large document was a significant main-thread cost during editing.
		var textNodes = document.querySelectorAll('.vex-content, .vex, .modal, .dialog, [role="dialog"], .cool-annotation, .jsdialog, .ui-dialog, .ui-dialog-content, .cool-dialog, .modal-dialog');
		for (var i = 0; i < textNodes.length; i++) {
			var node = textNodes[i];
			var text = (node.textContent || '').trim();
			if (
				text.indexOf('Unauthorized WOPI host') !== -1 ||
				text.indexOf('Failed to read document from storage') !== -1
			) {
				var modal = node.closest('.vex-content') || node.closest('.vex') || node.closest('.modal') || node.closest('[role="dialog"]') || node.closest('.jsdialog') || node.closest('.ui-dialog') || node.closest('.cool-dialog') || node;
				if (modal) {
					modal.remove();
					setTimeout(unityRecoverToPortal, 300);
					break;
				}
			}
		}
	}
	// Storage errors surface during load / first save, so a five-minute window
	// is plenty. Forever-polling cost ~1 querySelectorAll per second per tab.
	unityPoll(checkAndFixErrorDialog, 2000, 150);
})();

// --- 4.1 SUPPRESS COLLABORA FEEDBACK PROMPTS & SNACKBARS ---
(function initFeedbackSuppression() {
	window.autoShowFeedback = false;
	try {
		if (window.prefs) {
			window.prefs.set('WSDFeedbackEnabled', false);
			window.prefs.set('WSDFeedbackCount', 0);
		}
	} catch (e) {}

	function disableFeedbackHandlers() {
		try {
			if (window.L && window.L.Map && window.L.Map.Feedback) {
				window.L.Map.Feedback.prototype.onFeedback = function() {};
				window.L.Map.Feedback.prototype.askForFeedbackDialog = function() {};
				window.L.Map.Feedback.prototype.showFeedbackDialog = function() {};
				window.L.Map.Feedback.prototype.onDocLoaded = function() {};
			}
			if (window.app && window.app.map && window.app.map.feedback) {
				if (typeof window.app.map.feedback.removeHooks === 'function') {
					window.app.map.feedback.removeHooks();
				}
				window.app.map.feedback.onFeedback = function() {};
				window.app.map.feedback.askForFeedbackDialog = function() {};
			}
			if (window.JSDialog && window.JSDialog.SnackbarController && !window.JSDialog.SnackbarController._unityFeedbackHooked) {
				window.JSDialog.SnackbarController._unityFeedbackHooked = true;
				var origSnackbar = window.JSDialog.SnackbarController.showSnackbar;
				window.JSDialog.SnackbarController.showSnackbar = function(label) {
					if (typeof label === 'string' && label.toLowerCase().indexOf('feedback') !== -1) {
						return;
					}
					return origSnackbar.apply(this, arguments);
				};
			}
		} catch (e) {}
	}

	function purgeFeedbackElements() {
		try {
			var elements = document.querySelectorAll('.snackbar, [id*="snackbar"], [id*="feedback"]');
			for (var i = 0; i < elements.length; i++) {
				var el = elements[i];
				var txt = (el.textContent || '').toLowerCase();
				if (txt.indexOf('feedback') !== -1) {
					el.remove();
				}
			}
		} catch (e) {}
	}

	disableFeedbackHandlers();
	purgeFeedbackElements();

	// Behaviour is already disabled by the prototype patches above; this is
	// only cleanup for elements that appear during startup.
	unityPoll(function () {
		disableFeedbackHandlers();
		purgeFeedbackElements();
	}, 1000, 120);

	// The 1s interval below is enough; avoid a whole-document observer.
})();

// --- 4.2 PRESERVE STANDARD ENGLISH FORMATTING ICONS (B, I, U) ---
(function initStandardFormatIcons() {
	function patchLocalizedIcons() {
		try {
			if (window.app && window.app.LOUtil && window.app.LOUtil.localizedIcons) {
				if (window.app.LOUtil.localizedIcons.km) {
					delete window.app.LOUtil.localizedIcons.km;
				}
			}
			var imgs = document.querySelectorAll('img[src*="/km/lc_bold"], img[src*="/km/lc_italic"], img[src*="/km/lc_underline"], img[src*="/km/lc_underlinedouble"]');
			for (var i = 0; i < imgs.length; i++) {
				imgs[i].src = imgs[i].src.replace(/\/km\//g, '/');
			}
		} catch (e) {}
	}

	patchLocalizedIcons();
	// The km icon mapping is deleted permanently on first pass, so later
	// toolbar renders already use the neutral icons. Bounded poll covers the
	// startup window only.
	unityPoll(patchLocalizedIcons, 1000, 180);

	// The 1s interval below is enough; avoid a whole-document observer.
})();

// --- 5. COLLABORATIVE AUTHOR IDENTITY, LIVE CURSOR COLOR & CARET FLAG ---
(function initUserIdentity() {
	var currentAuthorName = 'Por Keat';
	var currentCursorColor = '#06b6d4';

	function normalizeColor(c) {
		if (!c) return '#06b6d4';
		c = c.trim();
		if (c.charAt(0) !== '#') c = '#' + c;
		return c;
	}

	function hexToRgbInt(hex) {
		hex = hex.replace('#', '');
		if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
		var num = parseInt(hex, 16);
		return isNaN(num) ? 440020 : num;
	}

	function readIdentityFromUrl() {
		try {
			var params = new URLSearchParams(window.location.search);
			var name = params.get('user_name') || params.get('author') || params.get('name');
			var color = params.get('user_color') || params.get('cursor_color') || params.get('color');

			if (!name || !color) {
				var wopiSrc = params.get('WOPISrc');
				if (wopiSrc && wopiSrc.indexOf('?') !== -1) {
					var subParams = new URLSearchParams(wopiSrc.substring(wopiSrc.indexOf('?') + 1));
					if (!name) name = subParams.get('user_name') || subParams.get('author') || subParams.get('name');
					if (!color) color = subParams.get('user_color') || subParams.get('cursor_color') || subParams.get('color');
				}
			}

			if (name) currentAuthorName = decodeURIComponent(name);
			if (color) currentCursorColor = normalizeColor(decodeURIComponent(color));
		} catch (e) {}
	}

	// 5.1 Dynamic CSS variable and style injection
	var styleEl = null;
	function updateDynamicStyles() {
		try {
			if (document.documentElement) {
				document.documentElement.style.setProperty('--unity-user-color', currentCursorColor);
				document.documentElement.style.setProperty('--color-cursor-blink-background', currentCursorColor);
				document.documentElement.style.setProperty('--color-cursor-blink-color', currentCursorColor);
			}
		} catch (e) {}

		if (!styleEl) {
			styleEl = document.createElement('style');
			styleEl.id = 'unity-dynamic-cursor-styles';
			(document.head || document.documentElement).appendChild(styleEl);
		}
		styleEl.textContent =
			':root {' +
			'  --unity-user-color: ' + currentCursorColor + ';' +
			'  --color-cursor-blink-background: ' + currentCursorColor + ';' +
			'  --color-cursor-blink-color: ' + currentCursorColor + ';' +
			'}' +
			'@keyframes cool-real-cursor-blink {' +
			'  0%, 49.9% { opacity: 1; visibility: visible; }' +
			'  50%, 100% { opacity: 0; visibility: hidden; }' +
			'}' +
			'.leaflet-cursor {' +
			'  background-color: ' + currentCursorColor + ' !important;' +
			'  border-left: 2px solid ' + currentCursorColor + ' !important;' +
			'  border-right: none !important;' +
			'  border-top: none !important;' +
			'  border-bottom: none !important;' +
			'  box-sizing: border-box !important;' +
			'  width: 2px !important;' +
			'  min-width: 2px !important;' +
			'  max-width: 2px !important;' +
			'  border-radius: 1px !important;' +
			'  box-shadow: none !important;' +
			'  -webkit-box-shadow: none !important;' +
			'  outline: none !important;' +
			'  filter: none !important;' +
			'  caret-color: ' + currentCursorColor + ' !important;' +
			'}' +
			'.leaflet-cursor.blinking-cursor, .blinking-cursor, div.leaflet-cursor-container > .leaflet-cursor {' +
			'  animation: cool-real-cursor-blink 1.05s steps(1) infinite !important;' +
			'}' +
			'.leaflet-cursor.blinking-suspended, .blinking-cursor.blinking-suspended {' +
			'  animation: none !important;' +
			'  opacity: 1 !important;' +
			'  visibility: visible !important;' +
			'}' +
			'.leaflet-cursor.blinking-cursor-hidden, .blinking-cursor-hidden {' +
			'  animation: none !important;' +
			'  opacity: 0 !important;' +
			'  visibility: hidden !important;' +
			'  display: none !important;' +
			'}' +
			'.leaflet-cursor-container:not(.leaflet-view-cursor):not(.leaflet-view-cursor-container) > .leaflet-cursor-header,' +
			'div.leaflet-cursor-container:not(.leaflet-view-cursor) > .leaflet-cursor-header {' +
			'  display: none !important;' +
			'  visibility: hidden !important;' +
			'  opacity: 0 !important;' +
			'  pointer-events: none !important;' +
			'}' +
			'.leaflet-view-cursor > .leaflet-cursor-header, .leaflet-view-cursor-container > .leaflet-cursor-header, .leaflet-cursor-container.leaflet-view-cursor > .leaflet-cursor-header {' +
			'  display: block !important;' +
			'  visibility: visible !important;' +
			'  opacity: 1 !important;' +
			'  pointer-events: auto !important;' +
			'  background-color: inherit !important;' +
			'  color: #ffffff !important;' +
			'  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif !important;' +
			'  font-size: 10.5px !important;' +
			'  font-weight: 500 !important;' +
			'  line-height: 14px !important;' +
			'  height: 16px !important;' +
			'  box-sizing: border-box !important;' +
			'  padding: 1px 6px !important;' +
			'  border-radius: 3px 3px 3px 0 !important;' +
			'  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25) !important;' +
			'  white-space: nowrap !important;' +
			'  position: absolute !important;' +
			'  left: 0 !important;' +
			'  top: -18px !important;' +
			'  z-index: 10001 !important;' +
			'  letter-spacing: 0.01em !important;' +
			'  transition: opacity 0.2s ease !important;' +
			'}' +
			'.leaflet-cursor-header::before, .leaflet-cursor-header::after {' +
			'  display: none !important;' +
			'  content: none !important;' +
			'  border: none !important;' +
			'}' +
			'div.leaflet-cursor-container.leaflet-view-cursor:hover > .leaflet-cursor-header,' +
			'div.leaflet-view-cursor-container:hover > .leaflet-cursor-header {' +
			'  visibility: visible !important;' +
			'  opacity: 1 !important;' +
			'}';
	}

	// 5.2 Hook Collabora internal view colors (app.LOUtil.getViewIdColor, app.map.getViewColor)
	function hookCollaboraColorInternals() {
		if (window.app && window.app.LOUtil && !window.app.LOUtil._unityOrigGetViewIdColor) {
			window.app.LOUtil._unityOrigGetViewIdColor = window.app.LOUtil.getViewIdColor;
			window.app.LOUtil.getViewIdColor = function(viewId) {
				var myViewId = null;
				try {
					if (window.app.map && window.app.map._docLayer && typeof window.app.map._docLayer._getViewId === 'function') {
						myViewId = window.app.map._docLayer._getViewId();
					} else if (window.app.viewId !== undefined) {
						myViewId = window.app.viewId;
					}
				} catch (e) {}

				if (myViewId === null || myViewId === undefined || parseInt(viewId) === parseInt(myViewId)) {
					return hexToRgbInt(currentCursorColor);
				}
				if (window.app.LOUtil._unityOrigGetViewIdColor) {
					return window.app.LOUtil._unityOrigGetViewIdColor.call(this, viewId);
				}
				return hexToRgbInt(currentCursorColor);
			};
		}

		if (window.app && window.app.map && !window.app.map._unityOrigGetViewColor && typeof window.app.map.getViewColor === 'function') {
			window.app.map._unityOrigGetViewColor = window.app.map.getViewColor;
			window.app.map.getViewColor = function(viewId) {
				var myViewId = null;
				try {
					if (this._docLayer && typeof this._docLayer._getViewId === 'function') {
						myViewId = this._docLayer._getViewId();
					} else if (window.app.viewId !== undefined) {
						myViewId = window.app.viewId;
					}
				} catch (e) {}

				if (myViewId === null || myViewId === undefined || parseInt(viewId) === parseInt(myViewId)) {
					return hexToRgbInt(currentCursorColor);
				}
				return this._unityOrigGetViewColor.call(this, viewId);
			};
		}
	}

	// 5.3 Sync viewInfo and views
	function syncViewProperties() {
		try {
			var rgbInt = hexToRgbInt(currentCursorColor);
			var myViewId = null;
			if (window.app && window.app.map && window.app.map._docLayer && typeof window.app.map._docLayer._getViewId === 'function') {
				myViewId = window.app.map._docLayer._getViewId();
			}

			if (window.app && window.app.map && window.app.map._viewInfo) {
				for (var vid in window.app.map._viewInfo) {
					if (myViewId === null || parseInt(vid) === parseInt(myViewId)) {
						window.app.map._viewInfo[vid].color = rgbInt;
						if (currentAuthorName) {
							window.app.map._viewInfo[vid].username = currentAuthorName;
						}
					}
				}
			}

			if (window.app && window.app.activeDocument && window.app.activeDocument.views) {
				window.app.activeDocument.views.forEach(function(view) {
					if (myViewId === null || parseInt(view.viewID) === parseInt(myViewId)) {
						view.color = currentCursorColor;
						if (view.selectionSection) {
							view.selectionSection.color = currentCursorColor;
						}
					}
				});
			}
		} catch (e) {}
	}

	// 5.4 Customize local cursor marker & ensure no name header blocks local typing
	function applyCursorMarkerIdentity(marker) {
		if (!marker) return;
		marker.header = false;
		marker.color = currentCursorColor;

		if (marker.container) {
			// Local user cursor: NEVER display any header pill (user requested: ourself no need)
			var allHdrs = marker.container.querySelectorAll('.leaflet-cursor-header');
			for (var h = 0; h < allHdrs.length; h++) {
				try { allHdrs[h].remove(); } catch (e) {}
			}
			marker.cursorHeader = null;

			if (marker.cursor) {
				marker.cursor.style.setProperty('background-color', currentCursorColor, 'important');
				marker.cursor.style.setProperty('border-left', '2px solid ' + currentCursorColor, 'important');
				marker.cursor.style.setProperty('border-right', 'none', 'important');
				marker.cursor.style.setProperty('border-top', 'none', 'important');
				marker.cursor.style.setProperty('border-bottom', 'none', 'important');
				marker.cursor.style.setProperty('box-shadow', 'none', 'important');
				marker.cursor.style.setProperty('-webkit-box-shadow', 'none', 'important');
				marker.cursor.style.setProperty('outline', 'none', 'important');
				if (!marker.cursor.classList.contains('blinking-cursor')) {
					marker.cursor.classList.add('blinking-cursor');
				}
			}
		}

		if (!marker._unityMarkerHooked) {
			marker._unityMarkerHooked = true;
			var origUpdate = marker.update;
			if (typeof origUpdate === 'function') {
				marker.update = function() {
					origUpdate.apply(this, arguments);
					applyCursorMarkerIdentity(this);
				};
			}
			// Suppress any header on local marker
			marker.showCursorHeader = function() {
				if (this.cursorHeader) {
					try { this.cursorHeader.remove(); } catch (e) {}
					this.cursorHeader = null;
				}
			};
			marker.hideCursorHeader = function() {};
		}
	}

	function hookCursorMarker() {
		if (window.app && window.app.map && window.app.map._docLayer) {
			var docLayer = window.app.map._docLayer;
			if (!docLayer._unityCursorHooked && typeof docLayer._updateCursorPos === 'function') {
				docLayer._unityCursorHooked = true;
				var origUpdateCursorPos = docLayer._updateCursorPos;
				docLayer._updateCursorPos = function() {
					origUpdateCursorPos.apply(this, arguments);
					if (this._cursorMarker) {
						applyCursorMarkerIdentity(this._cursorMarker);
					}
				};
			}
			if (docLayer._cursorMarker) {
				applyCursorMarkerIdentity(docLayer._cursorMarker);
			}
		}
	}

	// 5.5 Direct DOM synchronizer
	function syncCursorDOM() {
		try {
			var containers = document.querySelectorAll('.leaflet-cursor-container');
			for (var i = 0; i < containers.length; i++) {
				var container = containers[i];
				var isRemoteView = container.classList.contains('leaflet-view-cursor') ||
				                   container.classList.contains('leaflet-view-cursor-container') ||
				                   container.hasAttribute('data-view-id');
				var cursor = container.querySelector('.leaflet-cursor');
				var allHdrs = container.querySelectorAll('.leaflet-cursor-header');

				if (!isRemoteView) {
					// LOCAL CURSOR: Remove any header pill so typing caret is 100% clean
					for (var h = 0; h < allHdrs.length; h++) {
						try { allHdrs[h].remove(); } catch (e) {}
					}
					if (cursor) {
						cursor.style.setProperty('background-color', currentCursorColor, 'important');
						cursor.style.setProperty('border-left', '2px solid ' + currentCursorColor, 'important');
						cursor.style.setProperty('border-right', 'none', 'important');
						cursor.style.setProperty('border-top', 'none', 'important');
						cursor.style.setProperty('border-bottom', 'none', 'important');
						cursor.style.setProperty('box-shadow', 'none', 'important');
						cursor.style.setProperty('-webkit-box-shadow', 'none', 'important');
						cursor.style.setProperty('outline', 'none', 'important');
						if (!cursor.classList.contains('blinking-cursor')) {
							cursor.classList.add('blinking-cursor');
						}
					}
				} else {
					// REMOTE COLLABORATOR CURSOR: Keep header pill visible, deduplicate extras
					for (var h = 1; h < allHdrs.length; h++) {
						try { allHdrs[h].remove(); } catch (e) {}
					}
				}
			}
		} catch (e) {}
	}

	// 5.6 Suppress redundant Collabora inner document titlebar / rename inputs
	function purgeCollaboraTitlebar() {
		try {
			var tb = document.getElementById('document-titlebar');
			if (tb) {
				tb.style.setProperty('display', 'inline-block', 'important');
				tb.style.setProperty('width', '0px', 'important');
				tb.style.setProperty('max-width', '0px', 'important');
				tb.style.setProperty('height', '0px', 'important');
				tb.style.setProperty('overflow', 'hidden', 'important');
				tb.style.setProperty('opacity', '0', 'important');
				tb.style.setProperty('pointer-events', 'none', 'important');
			}
			var input = document.getElementById('document-name-input');
			if (input) {
				input.style.setProperty('display', 'none', 'important');
				input.style.setProperty('width', '0px', 'important');
				input.style.setProperty('height', '0px', 'important');
				input.style.setProperty('pointer-events', 'none', 'important');
				input.removeAttribute('title');
				input.removeAttribute('data-cooltip');
			}
			var titles = document.querySelectorAll('.document-title, label[for="document-name-input"], #document-header, #document-name-input-progress-bar, .loading-bar-container');
			for (var j = 0; j < titles.length; j++) {
				titles[j].style.setProperty('display', 'none', 'important');
				titles[j].style.setProperty('pointer-events', 'none', 'important');
			}
			alignOptionsSectionRight();
		} catch (e) {}
	}

	function alignOptionsSectionRight() {
		try {
			var opt = document.querySelector('.notebookbar-options-section');
			if (opt) {
				opt.style.setProperty('margin-left', 'auto', 'important');
				opt.style.setProperty('padding-right', '8px', 'important');
			}
			var nav = document.querySelector('.main-nav.hasnotebookbar');
			if (nav) {
				nav.style.setProperty('display', 'flex', 'important');
				nav.style.setProperty('justify-content', 'space-between', 'important');
				nav.style.setProperty('width', '100%', 'important');
			}
		} catch (e) {}
	}

	function applyAll() {
		applyUnityBranding();
		purgeCollaboraTitlebar();
		alignOptionsSectionRight();
		updateDynamicStyles();
		hookCollaboraColorInternals();
		syncViewProperties();
		hookCursorMarker();
		syncCursorDOM();
	}

	purgeCollaboraTitlebar();

	var titlebarPurgeTimer = null;
	function scheduleTitlebarPurge() {
		clearTimeout(titlebarPurgeTimer);
		titlebarPurgeTimer = setTimeout(purgeCollaboraTitlebar, 250);
	}

	if (typeof MutationObserver !== 'undefined') {
		try {
			new MutationObserver(scheduleTitlebarPurge).observe(document.documentElement, { childList: true, subtree: true });
		} catch (e) {}
	}

	readIdentityFromUrl();
	updateDynamicStyles();

	// Listen for postMessage from parent Next.js application
	window.addEventListener('message', function(event) {
		if (!event || !event.data) return;
		try {
			var msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
			if (msg.MessageId === 'Action_SetUserIdentity' || msg.type === 'set-user-identity') {
				if (msg.name) currentAuthorName = msg.name;
				if (msg.color) currentCursorColor = normalizeColor(msg.color);
				applyAll();
			}
		} catch (e) {}
	});

	// Polling loop to hook when Collabora layers become ready
	var count = 0;
	var poll = setInterval(function() {
		count++;
		applyAll();
		if (count > 100) {
			clearInterval(poll);
			// Low-frequency safety sync only; cursor updates are event-driven.
			setInterval(applyAll, 5000);
		}
	}, 150);

	// DOM interaction events. Do not run applyAll on keyup: it was executed on
	// every keystroke and interfered with typing/tile scheduling.
	document.addEventListener('click', function() { setTimeout(applyAll, 50); }, true);
	document.addEventListener('focus', function() { setTimeout(applyAll, 50); }, true);
})();

/* Font dropdown performance.
 *
 * With a large remote font library, the editor asks the core to render a preview
 * image for every visible font entry. Each preview is a round-trip to the kit,
 * which makes the font dropdown feel very slow to open. Keep the plain text
 * entries instead (font names are still shown); document rendering is
 * unaffected. Icons in other comboboxes keep their normal rendering.
 */
(function () {
	var attempts = 0;

	function installFastFontDropdown() {
		try {
			var J = window.JSDialog;
			if (J && typeof J.OnDemandRenderer === 'function') {
				if (J._unityFastFontDropdown)
					return;
				var originalOnDemandRenderer = J.OnDemandRenderer;
				J.OnDemandRenderer = function (builder, controlId, controlType, entryId, placeholder, parentContainer, entryText) {
					if (controlId === 'fontnamecombobox')
						return;
					return originalOnDemandRenderer.apply(this, arguments);
				};
				J._unityFastFontDropdown = true;
				return;
			}
		} catch (e) {}
		// JSDialog can be created during app startup; retry briefly.
		if (++attempts < 40)
			setTimeout(installFastFontDropdown, 500);
	}

	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', installFastFontDropdown);
	else
		installFastFontDropdown();
})();


/* Recent fonts in the font picker.
 *
 * Collabora builds the font dropdown from a flat list on every open. Wrap the
 * dropdown builder so previously applied fonts are shown first (Word-style),
 * followed by the full font list. The recent list is stored locally in the
 * browser and is only updated when a font is actually applied.
 */
(function () {
	var STORAGE_KEY = 'unity.recentFonts.v1';
	var COOKIE_KEY = 'unity_recent_fonts';
	var COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
	var MAX_RECENTS = 10;
	var attempts = 0;
	var memoryRecents = null;
	var validFonts = Object.create(null);
	var validFontsCount = 0;

	function cookieDomain() {
		try {
			var host = window.location.hostname || '';
			if (!host || host === 'localhost' || /^[\d.]+$/.test(host)) return '';
			var parts = host.split('.');
			if (parts.length < 2) return '';
			var two = parts.slice(-2).join('.');
			if (/^(?:co|com|org|net|gov|edu|ac)\.[a-z]{2}$/i.test(two))
				return '.' + parts.slice(-3).join('.');
			return '.' + two;
		} catch (e) {
			return '';
		}
	}

	function readCookieRecents() {
		try {
			var parts = document.cookie ? document.cookie.split(';') : [];
			for (var i = 0; i < parts.length; i++) {
				var part = parts[i].trim();
				if (part.indexOf(COOKIE_KEY + '=') !== 0) continue;
				var parsed = JSON.parse(decodeURIComponent(part.slice(COOKIE_KEY.length + 1)));
				if (Array.isArray(parsed)) return parsed;
			}
		} catch (e) {}
		return [];
	}

	function writeCookieRecents(list) {
		try {
			var domain = cookieDomain();
			var secure = window.location.protocol === 'https:' ? '; Secure' : '';
			document.cookie = COOKIE_KEY + '=' + encodeURIComponent(JSON.stringify(list)) +
				'; path=/; max-age=' + COOKIE_MAX_AGE + '; SameSite=Lax' +
				(domain ? '; domain=' + domain : '') + secure;
		} catch (e) {}
	}
	var FONT_ALIASES = {
		'khmer os battambang': 'Battambang',
		'khmer os siemreap': 'Siemreap',
		'khmer os muol light': 'Moul',
		'khmer os muol': 'Moul'
	};

	function normalizeFontName(font) {
		if (typeof font !== 'string')
			return '';
		font = font.trim();
		// Native callbacks may pass "position;font-name".
		var prefixed = /^\d+;(.*)$/.exec(font);
		if (prefixed)
			font = prefixed[1].trim();
		if (!font || font.length > 128)
			return '';
		var alias = FONT_ALIASES[font.toLowerCase()];
		return alias || font;
	}

	function translate(text) {
		try {
			return typeof window._ === 'function' ? window._(text) : text;
		} catch (e) {
			return text;
		}
	}

	function readRecents() {
		var out = [];
		var seen = Object.create(null);
		function add(list) {
			if (!Array.isArray(list)) return;
			for (var i = 0; i < list.length && out.length < MAX_RECENTS; i++) {
				var name = normalizeFontName(list[i]);
				var key = name.toLowerCase();
				if (name && !seen[key]) {
					seen[key] = true;
					out.push(name);
				}
			}
		}

		try {
			var raw = localStorage.getItem(STORAGE_KEY);
			if (raw) add(JSON.parse(raw));
		} catch (e) {}
		// localStorage is scoped to one origin. The editor and dashboard can run
		// on different subdomains, so merge the shared cookie copy as well.
		add(readCookieRecents());
		if (!out.length && memoryRecents) add(memoryRecents);

		if (out.length) {
			memoryRecents = out.slice();
			try {
				localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryRecents));
			} catch (e) {}
			writeCookieRecents(memoryRecents);
		}
		return out;
	}

	function writeRecents(list) {
		memoryRecents = list.slice(0, MAX_RECENTS);
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryRecents));
		} catch (e) {}
		writeCookieRecents(memoryRecents);
	}

	function rememberFont(font) {
		font = normalizeFontName(font);
		if (!font)
			return;
		// Never store CSS font stacks, comma lists, or names that are not in
		// the installed font list. Typing in the font box emits command-state
		// updates for every prefix ("cha", "chann", ...), which must not end
		// up in Recent Fonts.
		if (font.indexOf(';') !== -1 || font.indexOf(',') !== -1)
			return;
		if (validFontsCount >= 20 && !validFonts[font.toLowerCase()])
			return;
		var lower = font.toLowerCase();
		var list = readRecents().filter(function (item) {
			return item.toLowerCase() !== lower;
		});
		list.unshift(font);
		writeRecents(list);
	}

	function getCurrentFont(map) {
		try {
			var name = '';
			if (map._getCurrentFontName)
				name = map._getCurrentFontName() || '';
			else if (map.stateChangeHandler)
				name = map.stateChangeHandler.getItemValue('.uno:CharFontName') || '';
			return normalizeFontName(name);
		} catch (e) {
			return '';
		}
	}

	function makeHeader(text, extraClass) {
		var header = document.createElement('div');
		header.className = 'unity-font-picker-header' + (extraClass ? ' ' + extraClass : '');
		header.textContent = text;
		header.setAttribute('aria-hidden', 'true');
		return header;
	}

	// The native font picker resolves a click to a position in the original
	// (unshifted) font array in some toolbar layouts. Any list that we prepend
	// Recent Fonts to therefore applies the font that used to sit at that
	// position -- selecting Caprasimo applied Gentium Basic. Bind every font
	// entry and apply the clicked entry's own text instead.
	function bindFontEntry(entry) {
		if (!entry || entry._unityFontChooseBound)
			return;
		entry._unityFontChooseBound = true;
		function choose(event) {
			if (event) {
				event.preventDefault();
				event.stopImmediatePropagation();
			}
			var font = normalizeFontName((entry.textContent || '').trim());
			if (!font)
				return;
			// Apply before closing: the document selection is still active
			// here, and map.applyFont adds the complex-script command for
			// Khmer text as well.
			try {
				var map = window.app && window.app.map;
				if (map && map.applyFont &&
					(!map.isEditMode || map.isEditMode()))
					map.applyFont(font);
			} catch (e) {}
			try {
				window.JSDialog.CloseDropdown('fontnamecombobox');
			} catch (e) {}
			window.setTimeout(function () {
				try {
					var activeMap = window.app && window.app.map;
					if (activeMap && activeMap.focus)
						activeMap.focus();
				} catch (e) {}
			}, 0);
		}
		entry.addEventListener('click', choose, true);
		entry.addEventListener('keydown', function (event) {
			if (event.key === 'Enter' || event.key === ' ')
				choose(event);
		}, true);
	}

	function bindFontEntries(root) {
		var list = (root || document).querySelectorAll('.ui-combobox-entry');
		for (var i = 0; i < list.length; i++) {
			var entry = list[i];
			try {
				if (entry.closest && entry.closest('[id^="fontnamecombobox"]'))
					bindFontEntry(entry);
			} catch (e) {}
		}
	}

	function injectSectionHeaders(recentCount) {
		var grids = document.querySelectorAll('[id="fontnamecombobox-entries"]');
		var grid = grids.length ? grids[grids.length - 1] : null;
		if (!grid)
			return false;
		if (grid._unityFontHeaders)
			return true;

		var entries = grid.querySelectorAll('.ui-combobox-entry');
		if (!entries.length)
			return false;

		grid._unityFontHeaders = true;
		var first = entries[0];
		if (recentCount > 0) {
			grid.insertBefore(makeHeader(translate('Recent Fonts'), 'unity-font-picker-recent'), first);
			var firstAll = entries[recentCount] || null;
			if (firstAll)
				grid.insertBefore(makeHeader(translate('All Fonts'), 'unity-font-picker-all'), firstAll);

			// Recent entries are prepended to the native list. Apply them
			// directly so their position can never be confused with the
			// original (unshifted) native entry array.
			for (var r = 0; r < recentCount && r < entries.length; r++) {
				(function (entry) {
					function choose(event) {
						if (event) {
							event.preventDefault();
							event.stopImmediatePropagation();
						}
						var font = normalizeFontName((entry.textContent || '').trim());
						if (!font)
							return;
						try {
							window.JSDialog.CloseDropdown('fontnamecombobox');
						} catch (e) {}
						// Close the popup first and let the editor regain focus;
						// applying while the dropdown owns focus could change the
						// font box but not the selected text (the "two fonts"
						// mismatch). Do not write the input manually: the core
						// command state is the source of truth.
						window.setTimeout(function () {
							try {
								var map = window.app && window.app.map;
								if (!map || (map.isEditMode && !map.isEditMode()))
									return;
								if (map.focus)
									map.focus();
								if (map.applyFont)
									map.applyFont(font);
							} catch (e) {}
						}, 0);
					}
					entry.addEventListener('click', choose, true);
					entry.addEventListener('keydown', function (event) {
						if (event.key === 'Enter' || event.key === ' ')
							choose(event);
					}, true);
				})(entries[r]);
			}
		} else {
			grid.insertBefore(makeHeader(translate('All Fonts'), 'unity-font-picker-all'), first);
		}

		// The native search field is added asynchronously. Delegation keeps this
		// working no matter when it appears.
		grid.addEventListener('input', function (event) {
			var target = event.target;
			if (!target || !target.classList || !target.classList.contains('ui-combobox-search-input'))
				return;
			grid.classList.toggle('unity-font-picker-searching', !!target.value);
		});
		return true;
	}

	function scheduleHeaderInjection(recentCount) {
		// The native picker builds its grid in a layouting task that can take a
		// moment with a large remote font list. Watch for the grid instead of
		// assuming it exists after a fixed delay.
		var done = false;
		var tries = 0;
		var observer = null;
		function attempt() {
			if (done)
				return;
			if (injectSectionHeaders(recentCount)) {
				done = true;
				if (observer)
					observer.disconnect();
			}
		}
		try {
			observer = new MutationObserver(attempt);
			observer.observe(document.body, { childList: true, subtree: true });
		} catch (e) {}
		(function poll() {
			if (done)
				return;
			attempt();
			if (!done && ++tries < 120)
				setTimeout(poll, 100);
			else if (observer)
				observer.disconnect();
		})();
	}

	function hookFontState(map) {
		try {
			var stateHandler = map && map.stateChangeHandler;
			if (!stateHandler || typeof stateHandler.setItemValue !== 'function' || stateHandler._unityRecentFontsHooked)
				return;
			var originalSetItemValue = stateHandler.setItemValue;
			stateHandler.setItemValue = function (command, value) {
				try {
					if (command === '.uno:CharFontName' && typeof value === 'string' && value.trim() &&
						(!map.isEditMode || map.isEditMode())) {
						rememberFont(value);
					}
				} catch (e) {}
				return originalSetItemValue.apply(this, arguments);
			};
			stateHandler._unityRecentFontsHooked = true;
		} catch (e) {}
	}

	function install() {
		var J = window.JSDialog;
		var map = window.app && window.app.map;
		if (!J || !map || typeof J.OpenDropdown !== 'function' || typeof map.applyFont !== 'function') {
			if (++attempts < 80)
				setTimeout(install, 250);
			return;
		}
		if (J._unityRecentFontsInstalled)
			return;
		J._unityRecentFontsInstalled = true;

		// Surface the WebSocket close reason in the browser console. The stock
		// snackbar only says "server disconnected"; the close code tells us
		// whether the kit crashed (1006), the pod restarted (1001/1000) or the
		// token/route was rejected (1008/1011).
		if (!window._unitySocketCloseWatch) {
			window._unitySocketCloseWatch = setInterval(function () {
				try {
					var socket = window.app && window.app.socket;
					var ws = socket && socket.socket;
					if (!ws || ws._unityCloseReasonHooked)
						return;
					ws._unityCloseReasonHooked = true;
					ws.addEventListener('close', function (event) {
						try {
							console.warn(
								'[DRIC] editor socket closed code=' + event.code +
								' reason=' + (event.reason || '') +
								' clean=' + event.wasClean
							);
						} catch (e) {}
					});
					ws.addEventListener('error', function () {
						try { console.warn('[DRIC] editor socket error'); } catch (e) {}
					});
				} catch (e) {}
			}, 1000);
			window.addEventListener('offline', function () {
				try { console.warn('[DRIC] browser offline'); } catch (e) {}
			});
			window.addEventListener('online', function () {
				try { console.warn('[DRIC] browser online'); } catch (e) {}
			});
		}

		if (!map._unityRecentFontsApplyWrapped) {
			var originalApplyFont = map.applyFont;
			map.applyFont = function (font) {
				try {
					// A read-only editor silently ignores font commands. Do not
					// add a font to Recent Fonts when the change cannot apply.
					if (!map.isEditMode || map.isEditMode())
						rememberFont(font);
				} catch (e) {}
				var result = originalApplyFont.apply(this, arguments);
				// `.uno:CharFontName` only sets the Western font. Khmer (and
				// other CTL scripts) use the complex-script font, so selecting
				// a font while Khmer text is selected left the text in its old
				// font (users saw Caprasimo fall back to Gentium Basic). Send
				// the same family for the complex-script attribute as well.
				try {
					if (typeof font === 'string' && font.trim() &&
						(!map.isEditMode || map.isEditMode()) &&
						window.app && window.app.socket) {
						var complexArg = {};
						complexArg['CharFontNameComplex.FamilyName'] = {
							type: 'string',
							value: font.trim()
						};
						window.app.socket.sendMessage(
							'uno .uno:CharFontNameComplex ' + JSON.stringify(complexArg)
						);
					}
				} catch (e) {}
				return result;
			};
			map._unityRecentFontsApplyWrapped = true;
		}

		// Some font changes (sidebar, Format menu, keyboard, paste) update the
		// command state without going through map.applyFont. Capture those too
		// so Recent Fonts does not collapse to a single entry.
		hookFontState(map);

		// Clicking text that already has a different font does not necessarily
		// emit a font command. Poll the editor's current font so moving between
		// runs also builds the recent list.
		if (!map._unityRecentFontsPolling) {
			var lastSeenFont = '';
			map._unityRecentFontsPolling = setInterval(function () {
				try {
					var currentMap = window.app && window.app.map;
					if (!currentMap || (currentMap.isEditMode && !currentMap.isEditMode()))
						return;
					var font = getCurrentFont(currentMap);
					if (font && font !== lastSeenFont) {
						lastSeenFont = font;
						rememberFont(font);
					}
				} catch (e) {}
			}, 700);
		}

		var originalOpenDropdown = J.OpenDropdown;
		J.OpenDropdown = function (id, popupParent, entries, innerCallback, popupAnchor, isSubmenu) {
			if (id !== 'fontnamecombobox' || !entries || !entries.length)
				return originalOpenDropdown.apply(this, arguments);

			hookFontState(map);

			var originalEntries = entries.map(function (entry) {
				return entry && typeof entry === 'object' ? Object.assign({}, entry) : entry;
			});

			// The toolbar is first built with a single placeholder font. If the
			// picker is opened before the full font list arrives, use the
			// current command values so the user never sees a one-font list.
			var replacedEntries = false;
			try {
				var commandValues = map.getToolbarCommandValues && map.getToolbarCommandValues('.uno:CharFontName');
				if (commandValues && typeof commandValues === 'object') {
					var fontNames = Object.keys(commandValues);
					if (fontNames.length > originalEntries.length) {
						originalEntries = fontNames.map(function (name) {
							return { text: name, selected: false, customRenderer: false };
						});
						replacedEntries = true;
						// Positions now refer to the full list, not the toolbar's
						// original placeholder array.
						try {
							if (popupParent && typeof popupParent.onSelect === 'function')
								popupParent.onSelect = function () {};
						} catch (e) {}
					}
				}
			} catch (e) {}

			var available = Object.create(null);
			for (var i = 0; i < originalEntries.length; i++) {
				var text = originalEntries[i] && originalEntries[i].text;
				if (text)
					available[String(text).toLowerCase()] = String(text);
			}

			// The toolbar can hand us a short placeholder list while the full
			// font set is still loading. Merge the command values so a stored
			// recent font is never filtered out just because this snapshot is
			// incomplete.
			try {
				var cv = map.getToolbarCommandValues && map.getToolbarCommandValues('.uno:CharFontName');
				if (cv && typeof cv === 'object') {
					var missing = [];
					Object.keys(cv).forEach(function (name) {
						var key = String(name).toLowerCase();
						if (!available[key]) {
							available[key] = String(name);
							missing.push({ text: String(name), selected: false, customRenderer: false });
						}
					});
					if (missing.length) {
						originalEntries = originalEntries.concat(missing);
						replacedEntries = true;
						try {
							if (popupParent && typeof popupParent.onSelect === 'function')
								popupParent.onSelect = function () {};
						} catch (e) {}
					}
				}
			} catch (e) {}

			validFonts = available;
			validFontsCount = Object.keys(available).length;

			var seen = Object.create(null);
			var recentNames = [];
			readRecents().forEach(function (name) {
				var key = String(name).toLowerCase();
				if (seen[key])
					return;
				// Drop polluted entries (typed prefixes, CSS stacks) once the
				// full installed font list is available. Keep stored names while
				// the list is still an incomplete placeholder snapshot.
				if (validFontsCount >= 20 && !available[key])
					return;
				seen[key] = true;
				recentNames.push(available[key] || name);
			});
			recentNames = recentNames.slice(0, MAX_RECENTS);
			if (validFontsCount >= 20)
				writeRecents(recentNames);

			var currentFontName = getCurrentFont(map);
			var current = String(currentFontName || '').toLowerCase();
			// First run: show the font at the cursor so the Recent Fonts
			// section is visible immediately instead of being empty until a
			// font is changed.
			if (!recentNames.length && current && available[current]) {
				recentNames.push(available[current]);
				seen[current] = true;
			}
			for (var j = 0; j < originalEntries.length; j++) {
				var entry = originalEntries[j];
				if (!entry || !entry.text)
					continue;
				if (seen[String(entry.text).toLowerCase()])
					entry.selected = false;
				else if (replacedEntries && current && String(entry.text).toLowerCase() === current)
					entry.selected = true;
			}

			var modified = [];
			for (var r = 0; r < recentNames.length; r++) {
				modified.push({
					text: recentNames[r],
					selected: recentNames[r].toLowerCase() === current,
					customRenderer: false
				});
			}
			if (recentNames.length)
				modified.push({ type: 'separator' });
			for (var k = 0; k < originalEntries.length; k++)
				modified.push(originalEntries[k]);

			var result = originalOpenDropdown.call(this, id, popupParent, modified, innerCallback, popupAnchor, isSubmenu);
			scheduleHeaderInjection(recentNames.length);
			return result;
		};
	}

	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', install);
	else
		install();
})();

/* Theme-safe QR insertion.
 *
 * The core QR feature inserts a transparent SVG, which turns into black
 * modules on a dark page and is altered by dark-mode filters. Replace the
 * command with a small dialog that inserts a normal PNG: black modules on a
 * white card. The image then anchors, wraps and zooms like any other picture,
 * and keeps its contrast in both themes.
 */
(function () {
	var attempts = 0;
	var installed = false;
	var dialog = null;
	var suppressNextCommand = false;
	var coreFallback = false;
	var coreSendUnoCommand = null;
	var coreSendMessage = null;
	var coreMap = null;
	var coreSocket = null;

	function translate(text) {
		try {
			return typeof window._ === 'function' ? window._(text) : text;
		} catch (e) {
			return text;
		}
	}

	function closeDialog() {
		if (!dialog)
			return;
		dialog.style.display = 'none';
		suppressNextCommand = false;
	}

	function selectedText() {
		try {
			var layerText = window.app && window.app.map && window.app.map._docLayer &&
				window.app.map._docLayer._selectedTextContent;
			if (layerText)
				return String(layerText);
			var selection = window.getSelection && window.getSelection();
			return selection ? String(selection).trim() : '';
		} catch (e) {
			return '';
		}
	}

	function showError(message) {
		if (!dialog)
			return;
		var box = dialog.querySelector('.unity-qr-error');
		if (box)
			box.textContent = message || '';
	}

	function insertQrBlob(blob) {
		var input = document.getElementById('insertgraphic');
		if (!input || typeof DataTransfer === 'undefined') {
			showError(translate('The image insert control is not available.'));
			return;
		}
		try {
			var file = new File([blob], 'qr-code.png', { type: 'image/png' });
			var transfer = new DataTransfer();
			transfer.items.add(file);
			input.files = transfer.files;
			dialog.style.display = 'none';
			suppressNextCommand = false;
			try {
				if (window.app && window.app.map && window.app.map.focus)
					window.app.map.focus();
			} catch (e) {}
			input.dispatchEvent(new Event('change', { bubbles: true }));
		} catch (e) {
			showError(String(e));
		}
	}

	function makeQr() {
		if (!dialog)
			return;
		showError('');
		var textBox = dialog.querySelector('#unity-qr-text');
		var eccBox = dialog.querySelector('#unity-qr-ecc');
		var marginBox = dialog.querySelector('#unity-qr-margin');
		var typeBox = dialog.querySelector('#unity-qr-type');
		var text = textBox ? textBox.value.trim() : '';
		if (!text) {
			showError(translate('Enter a URL or text.'));
			return;
		}
		if (typeof window.qrcode !== 'function') {
			showError(translate('The QR generator is not available.'));
			return;
		}
		if (typeBox && typeBox.value === 'barcode') {
			dialog.style.display = 'none';
			suppressNextCommand = false;
			coreFallback = true;
			try {
				if (coreSendUnoCommand)
					coreSendUnoCommand.call(coreMap, '.uno:InsertQrCode');
				else if (coreSendMessage)
					coreSendMessage.call(coreSocket, 'uno .uno:InsertQrCode');
			} catch (e) {}
			return;
		}
		var ecc = eccBox ? eccBox.value : 'M';
		var margin = marginBox ? Math.max(1, Math.min(16, parseInt(marginBox.value, 10) || 4)) : 4;
		var qr;
		try {
			qr = window.qrcode(0, ecc);
			qr.addData(text);
			qr.make();
		} catch (e) {
			showError(translate('The text is too long for a QR code.'));
			return;
		}
		var count = qr.getModuleCount();
		var cell = Math.max(4, Math.min(8, Math.floor(320 / (count + margin * 2))));
		var size = (count + margin * 2) * cell;
		var canvas = document.createElement('canvas');
		canvas.width = size;
		canvas.height = size;
		var ctx = canvas.getContext('2d');
		if (!ctx) {
			showError(translate('Could not create the QR image.'));
			return;
		}
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, size, size);
		ctx.fillStyle = '#000000';
		for (var row = 0; row < count; row++) {
			for (var col = 0; col < count; col++) {
				if (qr.isDark(row, col))
					ctx.fillRect((col + margin) * cell, (row + margin) * cell, cell, cell);
			}
		}
		canvas.toBlob(function (blob) {
			if (blob)
				insertQrBlob(blob);
			else
				showError(translate('Could not create the QR image.'));
		}, 'image/png');
	}

	function createDialog() {
		if (dialog)
			return dialog;
		dialog = document.createElement('div');
		dialog.className = 'unity-qr-dialog';
		dialog.innerHTML =
			'<div class="unity-qr-dialog-card" role="dialog" aria-modal="true" aria-label="QR Code">' +
				'<div class="unity-qr-dialog-title">QR Code</div>' +
				'<label class="unity-qr-field"><span>URL or text</span>' +
					'<textarea id="unity-qr-text" class="ui-textarea jsdialog" rows="3" autocomplete="off"></textarea></label>' +
				'<label class="unity-qr-field"><span>Type</span>' +
					'<select id="unity-qr-type"><option value="qr" selected>QR Code</option><option value="barcode">Barcode (advanced)</option></select></label>' +
				'<div class="unity-qr-row">' +
					'<label class="unity-qr-field"><span>Error correction</span>' +
						'<select id="unity-qr-ecc"><option value="L">Low</option><option value="M" selected>Medium</option><option value="Q">Quartile</option><option value="H">High</option></select></label>' +
					'<label class="unity-qr-field unity-qr-margin"><span>Margin</span>' +
						'<input id="unity-qr-margin" type="number" min="1" max="16" value="4"></label>' +
				'</div>' +
				'<div class="unity-qr-error" role="alert"></div>' +
				'<div class="unity-qr-actions">' +
					'<button type="button" class="unity-qr-cancel">Cancel</button>' +
					'<button type="button" class="unity-qr-insert">Insert</button>' +
				'</div>' +
			'</div>';
		document.body.appendChild(dialog);

		// Collabora installs a document-wide paste/copy/cut handler for the
		// document canvas. Without this guard, Ctrl+V inside the dialog is
		// redirected to the document (the text landed in the page behind the
		// dialog). Keep clipboard events inside our own text fields, and mark
		// the textarea as an editor input so the core handler ignores it too.
		var keepClipboardInDialog = function (event) {
			var target = event.target;
			if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.tagName === 'SELECT'))
				event.stopPropagation();
		};
		['paste', 'copy', 'cut', 'beforepaste', 'beforecopy', 'beforecut'].forEach(function (type) {
			dialog.addEventListener(type, keepClipboardInDialog);
		});

		var cancel = dialog.querySelector('.unity-qr-cancel');
		var insert = dialog.querySelector('.unity-qr-insert');
		if (cancel)
			cancel.addEventListener('click', closeDialog);
		if (insert)
			insert.addEventListener('click', makeQr);
		dialog.addEventListener('click', function (event) {
			if (event.target === dialog)
				closeDialog();
		});
		dialog.addEventListener('keydown', function (event) {
			if (event.key === 'Escape') {
				event.preventDefault();
				closeDialog();
			} else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
				event.preventDefault();
				makeQr();
			}
		});
		return dialog;
	}

	function openDialog() {
		createDialog();
		var text = selectedText();
		var textBox = dialog.querySelector('#unity-qr-text');
		if (textBox && text)
			textBox.value = text;
		showError('');
		dialog.style.display = 'flex';
		suppressNextCommand = true;
		setTimeout(function () {
			if (textBox) {
				textBox.focus();
				textBox.select();
			}
		}, 30);
	}

	function install() {
		var map = window.app && window.app.map;
		var socket = window.app && window.app.socket;
		if (!map || !socket || typeof window.qrcode !== 'function') {
			if (++attempts < 100)
				setTimeout(install, 250);
			return;
		}
		if (installed)
			return;
		installed = true;

		coreMap = map;
		coreSocket = socket;
		if (typeof socket.sendMessage === 'function') {
			var originalSendMessage = socket.sendMessage;
			coreSendMessage = originalSendMessage;
			socket.sendMessage = function (message) {
				if (typeof message === 'string' && /^uno\s+\.uno:InsertQrCode(?:\s|$)/.test(message)) {
					if (suppressNextCommand) {
						suppressNextCommand = false;
						return;
					}
					openDialog();
					return;
				}
				return originalSendMessage.apply(socket, arguments);
			};
		}

		if (typeof map.sendUnoCommand === 'function') {
			var originalSendUnoCommand = map.sendUnoCommand;
			coreSendUnoCommand = originalSendUnoCommand;
			map.sendUnoCommand = function (command) {
				if (command === '.uno:InsertQrCode') {
					if (coreFallback) {
						coreFallback = false;
						return originalSendUnoCommand.apply(map, arguments);
					}
					if (suppressNextCommand) {
						suppressNextCommand = false;
						return;
					}
					openDialog();
					return;
				}
				return originalSendUnoCommand.apply(map, arguments);
			};
		}

		// Fallback for notebookbar/menu buttons that do not pass through the
		// two command paths above.
		document.addEventListener('click', function (event) {
			var target = event.target;
			if (!target || !target.closest)
				return;
			var button = target.closest('[id*="insert-QrCode" i], [modelid*="insert-QrCode" i], [data-command=".uno:InsertQrCode"]');
			if (!button)
				return;
			event.preventDefault();
			event.stopImmediatePropagation();
			if (!dialog || dialog.style.display !== 'flex')
				openDialog();
		}, true);
	}

	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', install);
	else
		install();
})();
/* Shape/image copy inside the document.
 *
 * Collabora's large-copy path requests text/html/text/plain from
 * /cool/clipboard. LibreOffice returns no text flavour for a graphic
 * selection, so the browser shows "Download Selection" and then reports
 * "Flavourless selection". The internal clipboard already has the shape
 * because .uno:Copy ran first. Skip the external download for graphic
 * selections so Ctrl+C/Ctrl+V works inside the document instead of opening
 * a dialog that cannot complete.
 */
(function installShapeClipboardFix() {
	var attempts = 0;
	var installed = false;

	function install() {
		var map = window.app && window.app.map;
		var clip = map && map._clip;
		if (!clip || typeof clip._getHtmlForClipboard !== 'function') {
			if (++attempts < 100)
				setTimeout(install, 250);
			return;
		}
		if (installed || clip.__unityShapeClipboardFix)
			return;
		installed = true;
		clip.__unityShapeClipboardFix = true;
		var originalGetHtml = clip._getHtmlForClipboard;
		clip._getHtmlForClipboard = function () {
			try {
				if (typeof GraphicSelection !== 'undefined' &&
					GraphicSelection.hasActiveSelection() &&
					this._selectionType !== 'text') {
					return this._getStubHtml();
				}
			} catch (e) {}
			return originalGetHtml.apply(this, arguments);
		};

		// The clipboard stub carries the document WOPISrc plus a rotating
		// clipboard Tag. The Tag changes between copy and paste, so the core
		// treats a paste in the same document as a transfer from another
		// server and tries to download it again (which can be CORS-blocked).
		// Compare the stable WOPI file id instead; if it matches, paste from
		// the internal clipboard.
		var originalPaste = clip.dataTransferToDocument;
		clip.dataTransferToDocument = function (dataTransfer, preferInternal, htmlText, usePasteKeyEvent) {
			if (preferInternal && htmlText) {
				try {
					var meta = this._getMetaOrigin(htmlText, '<div id="meta-origin" data-coolorigin="');
					if (meta) {
						var decodeLayers = function (value) {
							var current = String(value || '');
							for (var i = 0; i < 3; i++) {
								try {
									var next = decodeURIComponent(current);
									if (next === current) break;
									current = next;
								} catch (e) { break; }
							}
							return current;
						};
						var metaUrl = new URL(meta, window.location.href);
						var sourcePath = decodeLayers(metaUrl.searchParams.get('WOPISrc') || '');
						var currentPath = decodeLayers(this._map && this._map.options && this._map.options.doc || '');
						var sourceMatch = sourcePath.match(/wopi\/files\/([^?/]+)/);
						var currentMatch = currentPath.match(/wopi\/files\/([^?/]+)/);
						var sourceId = sourceMatch ? sourceMatch[1] : '';
						var currentId = currentMatch ? currentMatch[1] : '';
						if (sourceId && currentId && sourceId === currentId) {
							this._doInternalPaste(this._map, usePasteKeyEvent);
							return true;
						}
					}
				} catch (e) {}
			}
			return originalPaste.apply(this, arguments);
		};
	}

	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', install);
	else
		install();
})();

/* --- DIRECT-EDITOR RENAME SYNC -------------------------------------------
 * In direct mode this page *is* the editor (there is no Next.js wrapper), so
 * the React rename hook never runs here. The dashboard publishes a rename to
 * localStorage/BroadcastChannel; this listener updates the browser tab title
 * and, when the document has no unsaved changes, reloads onto the renamed id.
 * ------------------------------------------------------------------------ */
(function initUnityRenameSync() {
	var STORAGE_KEY = 'unity:file-renamed';
	var CHANNEL_NAME = 'unity:file-renames';
	var RELOAD_KEY = 'unity:file-rename-reloaded';
	var MAX_EVENT_AGE_MS = 24 * 60 * 60 * 1000;
	var lastTs = 0;
	var preferredTitle = '';
	var TITLE_EXTENSION_RE = /\.(?:docx?|docm|dotx?|xlsx?|xlsm|xltx?|pptx?|pptm|potx?|odt|ods|odp|odg|pdf|txt|rtf|csv)$/i;

	function displayTitleName(value) {
		return String(value || '').replace(TITLE_EXTENSION_RE, '');
	}

	function decodeIdPath(fileId) {
		if (!fileId || fileId.indexOf('udrive_') !== 0) return '';
		var raw = fileId.slice(7).replace(/_u[0-9a-f]{10}$/i, '');
		try {
			raw = raw.replace(/-/g, '+').replace(/_/g, '/');
			var padded = raw + new Array(((4 - (raw.length % 4)) % 4) + 1).join('=');
			return decodeURIComponent(escape(atob(padded)));
		} catch (e) {
			return '';
		}
	}

	function normalizePath(value) {
		if (!value) return '';
		var path = String(value);
		try { path = decodeURIComponent(path); } catch (e) {}
		return path
			.replace(/^\/+/, '')
			.replace(/^remote\.php\/webdav\//, '')
			.replace(/^remote\.php\/dav\//, '')
			.replace(/^webdav\//, '')
			.replace(/^dav\//, '')
			.replace(/\/+$/, '');
	}

	function currentPath() {
		var fromId = normalizePath(decodeIdPath(getUnityFileId()));
		if (fromId) return fromId;
		try { return normalizePath(getUnityWebdavPath()); } catch (e) { return ''; }
	}

	function matchesCurrentFile(payload) {
		var fileId = getUnityFileId();
		if (fileId && (payload.oldId === fileId || payload.newId === fileId)) return true;

		var current = currentPath();
		if (!current) return false;
		var oldPath = normalizePath(payload.oldPath) || normalizePath(decodeIdPath(payload.oldId));
		var newPath = normalizePath(payload.newPath) || normalizePath(decodeIdPath(payload.newId));
		return Boolean((oldPath && oldPath === current) || (newPath && newPath === current));
	}

	function isDocumentModified() {
		try {
			var save = document.getElementById('save');
			if (save) return save.classList.contains('savemodified');
			return Boolean(window.app && window.app.map && window.app.map._everModified);
		} catch (e) {
			return true;
		}
	}

	function applyPreferredTitle() {
		if (!preferredTitle) return;
		try {
			var current = document.title || '';
			var suffixIndex = current.indexOf(' - ');
			var suffix = suffixIndex >= 0 ? current.slice(suffixIndex) : ' - Unity Office';
			var next = displayTitleName(preferredTitle) + suffix;
			if (current !== next) document.title = next;
		} catch (e) {}
	}

	function installTitleGuard() {
		try {
			var titleEl = document.querySelector('title');
			if (titleEl && typeof MutationObserver === 'function' && !titleEl._unityTitleGuarded) {
				titleEl._unityTitleGuarded = true;
				new MutationObserver(applyPreferredTitle).observe(titleEl, {
					childList: true,
					characterData: true,
					subtree: true
				});
			}
		} catch (e) {}
		// The core can replace the title once more after WOPI info/docloaded.
		[100, 500, 1500, 3000].forEach(function (delay) {
			setTimeout(applyPreferredTitle, delay);
		});
	}

	function applyTitle(newName) {
		preferredTitle = newName;
		try {
			var map = window.app && window.app.map;
			if (map && map.wopi && typeof map.wopi.onRenameFile === 'function') {
				map.wopi.onRenameFile(newName);
			}
		} catch (e) {}
		applyPreferredTitle();
		try {
			var input = document.getElementById('document-name-input');
			if (input) input.value = newName;
			var title = document.querySelector('.document-title');
			if (title) title.textContent = displayTitleName(newName);
		} catch (e) {}
	}

	function readLatestEvent() {
		try {
			var raw = localStorage.getItem(STORAGE_KEY);
			if (!raw) return null;
			var payload = JSON.parse(raw);
			if (!payload || !payload.newName) return null;
			if (payload.ts && Date.now() - payload.ts > MAX_EVENT_AGE_MS) return null;
			return payload;
		} catch (e) {
			return null;
		}
	}

	function processEvent(payload) {
		if (!payload || !payload.newName) return;
		if (!matchesCurrentFile(payload)) return;

		var ts = Number(payload.ts) || 0;
		if (ts && ts <= lastTs) return;
		lastTs = ts || Date.now();

		applyTitle(payload.newName);

		if (isDocumentModified() || !payload.url) return;
		var current = window.location.pathname + window.location.search;
		if (payload.url === current) return;

		var marker = String(ts || payload.newName);
		var alreadyReloaded = false;
		try {
			alreadyReloaded = sessionStorage.getItem(RELOAD_KEY) === marker;
			if (!alreadyReloaded) sessionStorage.setItem(RELOAD_KEY, marker);
		} catch (e) {}
		if (!alreadyReloaded) {
			window.location.replace(payload.url);
		}
	}

	function processLatest() {
		processEvent(readLatestEvent());
	}

	function start() {
		try {
			var initial = (typeof unityInitialParams !== 'undefined' && unityInitialParams)
				? unityInitialParams
				: new URLSearchParams(window.location.search);
			preferredTitle = initial.get('title') || initial.get('name') || '';
		} catch (e) {}
		processLatest();
		installTitleGuard();

		window.addEventListener('storage', function (event) {
			if (event.key !== STORAGE_KEY || !event.newValue) return;
			try { processEvent(JSON.parse(event.newValue)); } catch (e) {}
		});

		try {
			var channel = new BroadcastChannel(CHANNEL_NAME);
			channel.onmessage = function (event) {
				processEvent(event.data);
			};
		} catch (e) {}

		window.addEventListener('focus', processLatest);
		document.addEventListener('visibilitychange', function () {
			if (document.visibilityState !== 'hidden') processLatest();
		});

		// The dashboard can be on a different origin (office.* -> editor.*).
		// Storage/BroadcastChannel cannot cross that boundary; accept the
		// rename message forwarded by lib/editor-windows.ts.
		window.addEventListener('message', function (event) {
			if (!event || !event.data) return;
			var data = event.data;
			try {
				if (typeof data === 'string') data = JSON.parse(data);
			} catch (e) {
				return;
			}
			if (data && data.type === 'unity:file-renamed') {
				processEvent(data.payload || data);
			}
		});

		// Safety net for backgrounded/discarded tabs that miss the storage event.
		setInterval(function () {
			if (document.visibilityState !== 'hidden') processLatest();
		}, 3000);
	}

	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', start);
	else
		start();
})();

/* Paint every body-level context popup with an opaque surface. This is a
 * class-agnostic fallback for menu implementations that are not using the
 * jQuery-contextMenu class names. */
(function initMenuSurfacePainter() {
	function paint() {
		var dark = document.documentElement.getAttribute('data-theme') === 'dark';
		var bg = dark ? '#242428' : '#ffffff';
		var hover = dark ? 'rgba(255, 255, 255, 0.08)' : '#f4f4f5';
		var border = dark ? 'rgba(255, 255, 255, 0.14)' : '#d4d4d8';
		var nodes = document.body ? document.body.children : [];
		for (var i = 0; i < nodes.length; i++) {
			var el = nodes[i];
			if (!el || el.nodeType !== 1) continue;
			var style = window.getComputedStyle(el);
			if (style.display === 'none' || style.position !== 'absolute' && style.position !== 'fixed')
				continue;
			var z = parseInt(style.zIndex, 10);
			if (!isFinite(z) || z < 500) continue;
			if (!el.querySelector('li, .context-menu-item, .ui-menu-item, [role="menuitem"]'))
				continue;
			el.setAttribute('data-unity-menu-surface', '1');
			el.style.setProperty('--unity-menu-bg', bg);
			el.style.setProperty('--unity-menu-hover', hover);
			el.style.setProperty('--unity-menu-border', border);
		}
	}
	setInterval(paint, 150);
	document.addEventListener('contextmenu', function () { setTimeout(paint, 0); setTimeout(paint, 100); }, true);
	document.addEventListener('click', function () { setTimeout(paint, 0); setTimeout(paint, 100); }, true);
})();

// --- SUPPRESS CONTEXT TOOLBAR ON RIGHT CLICK --------------------------------
// Collabora's quick ContextToolbar (font/size/format bar) is triggered by a
// right-click as well as by normal text selection. Keep it hidden for the whole
// context-menu session; re-enable it on the next left click.
(function () {
    function setSuppressed(suppressed) {
        var root = document.documentElement;
        if (suppressed) {
            root.classList.add('unity-context-toolbar-suppressed');
            var bar = document.getElementById('context-toolbar');
            if (bar) bar.classList.add('hidden');
        } else {
            root.classList.remove('unity-context-toolbar-suppressed');
        }
    }

    document.addEventListener('pointerdown', function (event) {
        if (event.button === 2) {
            setSuppressed(true);
        } else if (event.button === 0) {
            setSuppressed(false);
        }
    }, true);

    document.addEventListener('mousedown', function (event) {
        if (event.button === 2) {
            setSuppressed(true);
        } else if (event.button === 0) {
            setSuppressed(false);
        }
    }, true);

    document.addEventListener('contextmenu', function () {
        setSuppressed(true);
    }, true);

    // Keyboard navigation closes the menu without a left click.
    document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') setSuppressed(false);
    }, true);
})();

// --- PASTED IMAGE DOWNSCALE -------------------------------------------------
// Insert > Image is handled by Map.FileInserter, which downscales. Pasting an
// image bypasses that path and sends the full bitmap over the WebSocket, which
// can reset a large session. Downscale at the clipboard sink as well.
(function installPasteImageDownscale() {
	var MAX_DIM = 720;
	var MAX_BYTES = 10 * 1024 * 1024;
	var MAX_INPUT = 25 * 1024 * 1024;

	function loadImage(file) {
		return new Promise(function (resolve, reject) {
			if (window.createImageBitmap) {
				window.createImageBitmap(file).then(resolve, reject);
				return;
			}
			var url = URL.createObjectURL(file);
			var img = new Image();
			img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
			img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Could not read the image.')); };
			img.src = url;
		});
	}

	function prepare(file) {
		if (!file || !file.type || !/^image\//i.test(file.type) || /^image\/svg\+xml/i.test(file.type))
			return Promise.resolve(file);
		if (file.size > MAX_INPUT)
			return Promise.reject(new Error('The image is too large. Maximum size is 25 MB.'));
		return loadImage(file).then(function (image) {
			var width = image.width || image.naturalWidth;
			var height = image.height || image.naturalHeight;
			var largest = Math.max(width, height);
			var scale = Math.min(1, MAX_DIM / largest);
			if (scale >= 1 && file.size <= MAX_BYTES)
				return file;
			var canvas = document.createElement('canvas');
			canvas.width = Math.max(1, Math.round(width * scale));
			canvas.height = Math.max(1, Math.round(height * scale));
			var context = canvas.getContext('2d');
			if (!context)
				throw new Error('Could not resize the image.');
			context.drawImage(image, 0, 0, canvas.width, canvas.height);
			var type = /^image\/(jpeg|webp)$/i.test(file.type) ? file.type : 'image/png';
			return new Promise(function (resolve, reject) {
				canvas.toBlob(function (blob) {
					if (!blob) { reject(new Error('Could not resize the image.')); return; }
					if (blob.size > MAX_BYTES) { reject(new Error('The image is too large. Maximum size is 10 MB.')); return; }
					var name = (file.name || 'image').replace(/\.[^.]+$/, '') + (type === 'image/png' ? '.png' : type === 'image/webp' ? '.webp' : '.jpg');
					resolve(new File([blob], name, { type: type, lastModified: Date.now() }));
				}, type, 0.85);
			});
		});
	}

	window.unityPreparePasteImage = prepare;

	var attempts = 0;
	function install() {
		var clip = window.app && window.app.map && window.app.map._clip;
		if (!clip || typeof clip._pasteTypedBlob !== 'function') {
			if (++attempts < 240) setTimeout(install, 250);
			return;
		}
		if (clip.__unityPasteImageFix) return;
		clip.__unityPasteImageFix = true;
		var original = clip._pasteTypedBlob;
		clip._pasteTypedBlob = function (fileType, fileBlob) {
			if (!fileType || !/^image\//i.test(fileType))
				return original.call(this, fileType, fileBlob);
			var file = new File([fileBlob], 'pasted-image', { type: fileType });
			prepare(file).then(function (prepared) {
				return prepared.arrayBuffer().then(function (buffer) {
					original.call(clip, prepared.type, buffer);
				});
			}).catch(function (error) {
				try {
					window.app.map.fire('error', {
						msg: error && error.message ? error.message : 'Could not prepare the image.',
						critical: false
					});
				} catch (e) {}
			});
		};
	}
	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', install);
	else
		install();
})();

// --- INSERT IMAGE DOWNSCALE (FILE PICKER) -----------------------------------
// The toolbar file input can bypass Map.FileInserter's own prepare step in some
// editor paths. Patch the handler itself so every graphic insert is downscaled.
(function installInsertGraphicDownscale() {
	var attempts = 0;
	function install() {
		var FI = window.L && window.L.Map && window.L.Map.FileInserter;
		if (!FI || !FI.prototype || typeof FI.prototype._sendFile !== 'function' ||
			typeof window.unityPreparePasteImage !== 'function') {
			if (++attempts < 240) setTimeout(install, 250);
			return;
		}
		if (FI.prototype.__unityGraphicDownscale) return;
		FI.prototype.__unityGraphicDownscale = true;
		var original = FI.prototype._sendFile;
		FI.prototype._sendFile = function (name, file, type) {
			if (type !== 'graphic' || !file)
				return original.call(this, name, file, type);
			if (file && !file.type && /\.(png|jpe?g|webp|gif|bmp|tiff?|avif)$/i.test(file.name || '')) {
				var ext = (file.name.match(/\.([^.]+)$/) || [])[1].toLowerCase();
				var mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : ext === 'bmp' ? 'image/bmp' : 'image/png';
				file = new File([file], file.name, { type: mime, lastModified: file.lastModified || Date.now() });
			}
			window.unityPreparePasteImage(file).then(function (prepared) {
				original.call(this, name, prepared, type);
			}.bind(this)).catch(function (error) {
				try {
					this._map.fire('error', { msg: error && error.message ? error.message : 'Could not prepare the image.', critical: false });
				} catch (e) {}
			}.bind(this));
		};
	}
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install();
})();
