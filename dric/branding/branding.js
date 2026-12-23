/* (C) Unity Office 2026, All Rights Reserved */

/* Upgrade legacy WebDAV-path editor tabs to the canonical UDrive room id.
 *
 * Collabora groups live collaborators by the WOPISrc file id. Older tabs or
 * links that used a WebDAV path (including folder-id paths such as
 * `spaces/<drive>!<folder>/File.docx`) opened a second Collabora room for the
 * same document, which breaks real-time editing and triggers storage-change
 * conflict dialogs. Reopen through the portal once to mint the canonical id;
 * sessionStorage prevents a loop if resolution is temporarily unavailable.
 */
(function () {
	try {
		var params = new URLSearchParams(window.location.search);
		var reopen = params.get('unity_reopen') || '';
		if (!reopen) return;
		var wopi = params.get('WOPISrc') || '';
		var match = /\/wopi\/files\/([^/?#]+)/.exec(wopi);
		if (!match) return;
		var fileId = decodeURIComponent(match[1]);
		if (fileId.indexOf('udrive_') !== 0) return;

		var b64 = fileId.slice(7).replace(/-/g, '+').replace(/_/g, '/');
		while (b64.length % 4) b64 += '=';
		var binary = atob(b64);
		var bytes = new Uint8Array(binary.length);
		for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		var decoded = typeof TextDecoder !== 'undefined'
			? new TextDecoder('utf-8').decode(bytes)
			: binary;
		var clean = decoded.replace(/^\/+/, '');
		var isLegacyPublic = clean.indexOf('remote.php/dav/public-files/') === 0 ||
			clean.indexOf('public-files/') === 0;
		if (clean.indexOf('spaces/') !== 0 && !isLegacyPublic) return;
		if (clean.indexOf('spaces/') === 0 && /^spaces\/[^/]+![^/]+$/.test(clean)) return;

		var portalOrigin = params.get('unity_portal_origin') || '';
		var target;
		try {
			target = new URL(reopen, window.location.href);
			if (portalOrigin && target.origin !== portalOrigin) return;
			if (target.pathname.replace(/\/+$/, '') !== '/api/editor/open') return;
		} catch (e) { return; }

		var retryKey = 'unity_room_canon_' + fileId.slice(-40);
		try {
			if (sessionStorage.getItem(retryKey)) return;
			sessionStorage.setItem(retryKey, '1');
		} catch (e) {}
		window.location.replace(target.toString());
	} catch (e) {}
})();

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
			if (typeof msg === 'string' && msg.indexOf('rendershapeselection') === 0) {
				// Bitmap selections embed the whole picture in the SVG and can
				// exceed the edge message budget. Text and vector shapes produce
				// a small SVG, and their live preview is what makes a text box
				// follow the pointer while moving/resizing.
				var info = null;
				try {
					info = window.app.definitions.graphicSelection.extraInfo;
				} catch (e) {}
				var mime = info && info.mimeType ? String(info.mimeType) : '';
				if (!mime || mime.indexOf('image/') !== 0)
					return original(msg);
				return;
			}
			return original(msg);
		};
	}
	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', install);
	else
		install();
})();

// --- VIDEO INSERT COMPATIBILITY --------------------------------------------
// The engine's multimedia import rewrites some videos (notably HEVC) into a
// file the browser cannot decode, which then appears as a black 0:00 player.
// Probe the selected file with an HTML5 media element. If this browser cannot
// play it, convert it to MP4/H.264 through the media transcoder before the
// editor sends it to the document.
(function installVideoInsertNormalizer() {
	function snack(message) {
		try {
			var map = window.app && window.app.map;
			if (map && map.uiManager && map.uiManager.showSnackbar)
				map.uiManager.showSnackbar(message);
		} catch (e) {}
	}

	function transcode(file) {
		return fetch('/cool/transcode', {
			method: 'POST',
			headers: { 'Content-Type': file.type || 'application/octet-stream' },
			body: file
		}).then(function (response) {
			if (!response.ok) {
				return response.text().then(function (text) {
					throw new Error(text || ('HTTP ' + response.status));
				});
			}
			var contentType = response.headers.get('content-type') || 'video/mp4';
			return response.blob().then(function (blob) {
				return { blob: blob, contentType: contentType.split(';')[0] };
			});
		});
	}

	function makeFile(result, original) {
		var base = String(original.name || 'video').replace(/\.[^.]+$/, '');
		var type = result.contentType || 'video/mp4';
		var ext = type.indexOf('webm') !== -1 ? '.webm' :
			type.indexOf('quicktime') !== -1 ? '.mov' : '.mp4';
		return new File([result.blob], base + ext, { type: type });
	}

	function isVideo(file) {
		var type = String(file && file.type || '');
		var name = String(file && file.name || '');
		return type.indexOf('video/') === 0 ||
			/\.(mp4|m4v|mov|avi|mkv|webm|wmv|flv|mpe?g|ts|m2ts|3gp)$/i.test(name);
	}

	function normalize(file) {
		return new Promise(function (resolve) {
			if (!file || file.__unitySkipVideoProbe || !isVideo(file)) {
				resolve(file);
				return;
			}
			file.__unitySkipVideoProbe = true;
			snack('Preparing video… this can take a moment.');
			transcode(file).then(function (result) {
				var converted = makeFile(result, file);
				converted.__unitySkipVideoProbe = true;
				snack('Video ready. Inserting…');
				resolve(converted);
			}).catch(function (error) {
				snack('This video could not be prepared: ' +
					(error && error.message ? error.message : 'unsupported format'));
				resolve(null);
			});
		});
	}

	function install() {
		// Intercept the map event itself: the file inserter registers its
		// listener with Leaflet at startup, so replacing the handler method
		// afterwards does not affect the already-bound callback.
		var map = window.app && window.app.map;
		if (!map || typeof map.fire !== 'function') {
			setTimeout(install, 500);
			return;
		}
		if (map.__unityVideoFire) return;
		map.__unityVideoFire = true;
		var fire = map.fire;
		map.fire = function (type, data) {
			if (type === 'insertmultimedia' && data && data.file &&
				!data.file.__unitySkipVideoProbe) {
				normalize(data.file).then(function (normalized) {
					if (normalized) fire.call(map, type, { file: normalized });
				}).catch(function () {});
				return this;
			}
			return fire.apply(this, arguments);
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
				a.map.on('graphicselection', function () {
					ensure();
					setTimeout(ensure, 0);
					setTimeout(ensure, 300);
				});
		} catch (e) {}
	}
	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', start);
	else
		start();
})();

// --- SHAPE DRAG SVG GUARD ---------------------------------------------------
// rendershapeselection is skipped above, so the real drag SVG never arrives
// and the handles section may still have no SVG when a drag starts.
// ShapeHandleScalingSubSection.onMouseMove() dereferences it without a guard;
// a missing SVG then throws and freezes the drag mid-gesture. Patch the class
// prototype through a live handle instance (the class is not exposed on
// app.definitions) and install the placeholder before the original handler.
(function installShapeDragGuard() {
	var attempts = 0;

	function ensurePlaceholder(parent) {
		if (!parent || !parent.sectionProperties || parent.sectionProperties.svg)
			return;
		if (typeof parent.setSVG === 'function')
			parent.setSVG('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
	}

	function scalingProto() {
		try {
			var a = window.app;
			var gs = a && a.definitions && a.definitions.graphicSelection;
			var s = gs && gs.handlesSection;
			var subs = s && s.sectionProperties && s.sectionProperties.subSections;
			if (!subs) return null;
			for (var i = 0; i < subs.length; i++) {
				var kind = subs[i].sectionProperties &&
					subs[i].sectionProperties.ownInfo &&
					subs[i].sectionProperties.ownInfo.kind;
				if (!kind || kind === 'ShapeRotationHandle' || isNaN(Number(kind)))
					continue;
				var proto = Object.getPrototypeOf(subs[i]);
				if (proto && typeof proto.onMouseMove === 'function')
					return proto;
			}
		} catch (e) {}
		return null;
	}

	function install() {
		var proto = scalingProto();
		if (!proto) {
			if (++attempts < 240) setTimeout(install, 250);
			return;
		}
		if (proto.__unitySvgGuard) return;
		proto.__unitySvgGuard = true;
		var original = proto.onMouseMove;
		proto.onMouseMove = function (point, distance, e) {
			try {
				ensurePlaceholder(this.sectionProperties && this.sectionProperties.parentHandlerSection);
			} catch (err) {}
			return original.call(this, point, distance, e);
		};
	}

	function start() {
		install();
		try {
			var a = window.app;
			if (a && a.map && typeof a.map.on === 'function')
				a.map.on('graphicselection', function () { attempts = 0; install(); });
		} catch (e) {}
	}

	if (document.readyState === 'loading')
		document.addEventListener('DOMContentLoaded', start);
	else
		start();
})();

// --- PERSISTENT NATIVE SELECTION FRAME --------------------------------------
// The native frame is a rotated quad (v1..v4), but it is only repainted when
// the handles section happens to redraw. Keep the live quad on a transparent
// overlay so the frame stays visible after rotate/resize. The native frame
// method is silenced to avoid drawing the same quad twice.
//
// The quad is derived from the live corner handles whenever they exist. They
// are repositioned on every drag frame, so the dashed frame cannot lag behind
// a resize or stay locked to a stale aspect ratio. Body drags use the core
// rectangle plus the live drag distance, and rotation uses the core rectangle
// because the handles themselves do not move until the rotation is committed.
(function installPersistentSelectionFrame() {
	var section = null;
	var canvas = null;
	var context = null;
	var lastKey = '';
	var lastClear = false;

	function findSection() {
		try {
			var a = window.app;
			if (!a || !a.sectionContainer || !a.CSections || !a.CSections.ShapeHandlesSection)
				return null;
			return a.sectionContainer.getSectionWithName(a.CSections.ShapeHandlesSection.name);
		} catch (e) { return null; }
	}

	function ensureCanvas() {
		var host = document.getElementById('canvas-container');
		if (!host) return false;
		if (!canvas || !canvas.parentNode) {
			canvas = document.createElement('canvas');
			canvas.id = 'unity-selection-frame';
			canvas.style.position = 'absolute';
			canvas.style.left = '0';
			canvas.style.top = '0';
			canvas.style.width = '100%';
			canvas.style.height = '100%';
			canvas.style.pointerEvents = 'none';
			canvas.style.zIndex = '1200';
			host.appendChild(canvas);
			context = canvas.getContext('2d');
		}
		var dpr = window.devicePixelRatio || 1;
		var w = Math.max(1, Math.round(host.clientWidth * dpr));
		var h = Math.max(1, Math.round(host.clientHeight * dpr));
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
			lastKey = '';
		}
		context.setTransform(dpr, 0, 0, dpr, 0, 0);
		return true;
	}

	function setVisible(on) {
		if (!canvas) return;
		var value = on ? '' : 'none';
		if (canvas.style.display !== value) canvas.style.display = value;
	}

	function clear() {
		if (!context || !canvas) return;
		context.save();
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.clearRect(0, 0, canvas.width, canvas.height);
		context.restore();
		setVisible(false);
		lastClear = true;
		lastKey = '';
	}

	function dpi() {
		try {
			return (window.app && window.app.dpiScale) || window.devicePixelRatio || 1;
		} catch (e) {
			return 1;
		}
	}

	// Corner handles: kind 1 = top-left, 3 = top-right, 6 = bottom-left,
	// 8 = bottom-right. Their positions are already in canvas pixels and are
	// updated by ShapeHandleScalingSubSection.moveHandlesOnDrag() on every
	// pointer move.
	function liveCorners(s) {
		var subs = s.sectionProperties && s.sectionProperties.subSections;
		if (!subs || !subs.length) return null;
		var dpr = dpi();
		var found = {};
		for (var i = 0; i < subs.length; i++) {
			var sub = subs[i];
			var own = sub.sectionProperties && sub.sectionProperties.ownInfo;
			var kind = own && own.kind;
			if (kind !== '1' && kind !== '3' && kind !== '6' && kind !== '8')
				continue;
			var size = sub.size || [0, 0];
			var left = sub.myTopLeft ? sub.myTopLeft[0] : 0;
			var top = sub.myTopLeft ? sub.myTopLeft[1] : 0;
			found[kind] = [
				(left + size[0] * 0.5) / dpr,
				(top + size[1] * 0.5) / dpr
			];
		}
		if (!found['1'] || !found['3'] || !found['6'] || !found['8'])
			return null;
		return [found['1'], found['3'], found['8'], found['6']];
	}

	function boxCorners(s, r) {
		var cfg = window.app && window.app.definitions && window.app.definitions.graphicSelection;
		var sr = s.sectionProperties && s.sectionProperties.shapeRectangleProperties;
		var dpr = dpi();
		var cx = (r.v1X + r.v2X + r.v3X + r.v4X) / 4 / dpr;
		var cy = (r.v1Y + r.v2Y + r.v3Y + r.v4Y) / 4 / dpr;
		var width = sr && isFinite(sr.width) && sr.width > 0
			? sr.width / dpr
			: (r.v2X - r.v1X) / dpr;
		var height = sr && isFinite(sr.height) && sr.height > 0
			? sr.height / dpr
			: (r.v3Y - r.v1Y) / dpr;

		// While the shape body is dragged, the handles stay at the committed
		// position. Move the frame by the same live distance the native code
		// uses, so it follows the pointer instead of appearing frozen.
		try {
			var container = window.app && window.app.sectionContainer;
			if (container && typeof container.isDraggingSomething === 'function' &&
				container.isDraggingSomething() && container.targetSection === s.name) {
				var d = (s.sectionProperties && s.sectionProperties.lastDragDistance) || [0, 0];
				cx += d[0] / dpr;
				cy += d[1] / dpr;
			}
		} catch (e) {}

		var angle = cfg ? Number(cfg.selectionAngle || 0) / 100 : 0;
		var rad = angle * Math.PI / 180;
		var cos = Math.cos(rad);
		var sin = Math.sin(rad);
		var hw = width / 2;
		var hh = height / 2;
		var corners = [
			[cx - hw * cos + hh * sin, cy - hw * sin - hh * cos],
			[cx + hw * cos + hh * sin, cy + hw * sin - hh * cos],
			[cx + hw * cos - hh * sin, cy + hw * sin + hh * cos],
			[cx - hw * cos - hh * sin, cy - hw * sin + hh * cos]
		];
		corners.angle = angle;
		return corners;
	}

	function paint() {
		requestAnimationFrame(paint);
		if (!ensureCanvas()) return;
		var s = findSection();
		if (!s) { if (!lastClear) clear(); return; }
		if (s !== section) {
			section = s;
			try { s.drawSelectionFrame = function () {}; } catch (e) {}
		}
		var r = s.boundingRectangle;
		var visible = s.showSection !== false && s.isVisible !== false;
		if (!visible || !r || !isFinite(r.v1X) || !isFinite(r.v2X) ||
			!isFinite(r.v3X) || !isFinite(r.v4X)) {
			if (!lastClear) clear();
			return;
		}

		// The picture manipulator owns the selection chrome while an image is
		// selected (it draws its own Google-Docs-style frame and handles).
		if (window.__UNITY_IMAGE_MANIPULATOR_ACTIVE) {
			if (!lastClear) clear();
			return;
		}

		var target = '';
		try {
			target = (window.app.sectionContainer && window.app.sectionContainer.targetSection) || '';
		} catch (e) {}
		var angle = 0;
		var corners = null;
		if (target !== 'shape-handle-rotation')
			corners = liveCorners(s);
		if (!corners) {
			corners = boxCorners(s, r);
			angle = corners.angle;
		} else {
			try {
				var cfg = window.app.definitions.graphicSelection;
				angle = cfg ? Number(cfg.selectionAngle || 0) / 100 : 0;
			} catch (e) {}
			// A body drag does not move the corner handles. Apply the live drag
			// distance to the quad (the committed core rectangle is stale).
			try {
				var container = window.app.sectionContainer;
				if (container && typeof container.isDraggingSomething === 'function' &&
					container.isDraggingSomething() && container.targetSection === s.name) {
					var dpr = dpi();
					var d = (s.sectionProperties && s.sectionProperties.lastDragDistance) || [0, 0];
					for (var i = 0; i < corners.length; i++) {
						corners[i][0] += d[0] / dpr;
						corners[i][1] += d[1] / dpr;
					}
				}
			} catch (e) {}
		}

		var key = corners.join(';') + '|' + angle.toFixed(2);
		if (key === lastKey && !lastClear) return;
		lastKey = key;
		lastClear = false;
		setVisible(true);
		context.clearRect(0, 0, canvas.width, canvas.height);
		context.beginPath();
		context.moveTo(corners[0][0], corners[0][1]);
		context.lineTo(corners[1][0], corners[1][1]);
		context.lineTo(corners[2][0], corners[2][1]);
		context.lineTo(corners[3][0], corners[3][1]);
		context.closePath();
		context.strokeStyle = '#1a73e8';
		context.lineWidth = 1.5;
		context.setLineDash([4, 3]);
		context.stroke();
		context.setLineDash([]);

		if (Math.abs(angle) > 0.05) {
			var topMidX = (corners[0][0] + corners[1][0]) / 2;
			var topMidY = (corners[0][1] + corners[1][1]) / 2;
			context.font = '600 12px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
			context.fillStyle = '#1a73e8';
			context.fillText(angle.toFixed(1) + '\u00b0', topMidX + 6, topMidY - 10);
		}
	}

	requestAnimationFrame(paint);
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

// --- WRITER: MOVE PARAGRAPH UP/DOWN -----------------------------------------
// Collabora exposes .uno:MoveUp / .uno:MoveDown but does not put them in the
// Writer text context menu. Add them for editable Writer documents only.
(function installMoveParagraphMenu() {
	var attempts = 0;

	function install() {
		var map = window.app && window.app.map;
		var menu = map && map._contextMenu;
		if (!menu || !menu.options || typeof menu._amendContextMenuData !== 'function') {
			if (++attempts < 240) setTimeout(install, 250);
			return;
		}
		if (menu.__unityMoveParagraph) return;
		menu.__unityMoveParagraph = true;

		var allow = menu.options.allowlist;
		if (allow && Array.isArray(allow.text)) {
			['MoveUp', 'MoveDown'].forEach(function (command) {
				if (allow.text.indexOf(command) === -1) allow.text.push(command);
			});
		}
		// The legacy jQuery menu builds its icon from this allowlist. Add the
		// two commands so they get the same icon column as Cut/Copy/Paste.
		if (window.app && app.IconUtil && Array.isArray(app.IconUtil.commandsWithIcons)) {
			['MoveUp', 'MoveDown'].forEach(function (command) {
				if (app.IconUtil.commandsWithIcons.indexOf(command) === -1)
					app.IconUtil.commandsWithIcons.push(command);
			});
		}

		var originalAmend = menu._amendContextMenuData;
		menu._amendContextMenuData = function (obj) {
			originalAmend.call(this, obj);
			try {
				if (!map || map.getDocType() !== 'text') return;
				if (typeof map.isReadOnlyMode === 'function' && map.isReadOnlyMode()) return;
				var items = obj && obj.menu;
				if (!Array.isArray(items)) return;
				for (var i = 0; i < items.length; i++) {
					if (items[i] && (items[i].command === '.uno:MoveUp' ||
						items[i].command === '.uno:MoveDown')) return;
				}
				var index = -1;
				for (var j = 0; j < items.length; j++) {
					if (items[j] && items[j].command === '.uno:Paste') { index = j; break; }
				}
				if (index < 0) {
					for (var k = 0; k < items.length; k++) {
						if (items[k] && items[k].command === '.uno:Cut') { index = k; break; }
					}
				}
				if (index < 0) index = 0;
				items.splice(index + 1, 0,
					{ text: 'Move Paragraph Up', type: 'command', command: '.uno:MoveUp', enabled: 'true' },
					{ text: 'Move Paragraph Down', type: 'command', command: '.uno:MoveDown', enabled: 'true' });
			} catch (e) {}
		};

		// 26.04.3.2 uses the legacy jQuery menu (icons are HTML links).
		// Newer source builds use the JSDialog menu (icons are `img` fields).
		var jsdialogMenu = typeof menu._getMenuEntries === 'function';
		if (jsdialogMenu) {
			var originalEntries = menu._getMenuEntries;
			menu._getMenuEntries = function (contextMenu) {
				var entries = originalEntries.call(this, contextMenu);
				try {
					if (!entries || !window.app || !app.LOUtil) return entries;
					var up = app.LOUtil.getURL('images/lc_moveup.svg');
					var down = app.LOUtil.getURL('images/lc_movedown.svg');
					for (var i = 0; i < entries.length; i++) {
						if (entries[i].uno === '.uno:MoveUp' && up) entries[i].img = up;
						if (entries[i].uno === '.uno:MoveDown' && down) entries[i].img = down;
					}
				} catch (e) {}
				return entries;
			};
		}

		var originalCreate = menu._createContextMenuStructure;
		menu._createContextMenuStructure = function (obj) {
			var result = originalCreate.call(this, obj);
			try {
				if (jsdialogMenu) {
					if (result['.uno:MoveUp']) result['.uno:MoveUp'].name = 'Move Paragraph Up';
					if (result['.uno:MoveDown']) result['.uno:MoveDown'].name = 'Move Paragraph Down';
				} else if (window.app && app.IconUtil &&
					typeof app.IconUtil.createMenuItemLink === 'function') {
					if (result['.uno:MoveUp'])
						result['.uno:MoveUp'].name =
							app.IconUtil.createMenuItemLink('Move Paragraph Up', 'MoveUp');
					if (result['.uno:MoveDown'])
						result['.uno:MoveDown'].name =
							app.IconUtil.createMenuItemLink('Move Paragraph Down', 'MoveDown');
				}
			} catch (e) {}
			return result;
		};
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
//
// Also normalize the Unity scoped token URL contract before it reaches
// coolwsd: put the raw scoped JWT in the top-level access_token parameter,
// copy metadata (webdavPath/title/permission/user fields) to top-level query
// parameters, and remove access_token from WOPISrc. Collabora's DocumentBroker
// appends the top-level parameters to WOPISrc and only replaces a single
// access_token query parameter when a new session joins. Embedding the
// extra-parameters string inside WOPISrc made access_token decode empty and
// left a stale expanded token=... in the shared broker URI, so a read-only
// first session could make a later edit session lock with the old view token.
(function installSameOriginWebSocket() {
	var Native = window.WebSocket;
	if (!Native)
		return;

	function tokenFrom(url) {
		try {
			var u = new URL(url, window.location.href);
			var t = u.searchParams.get('access_token');
			if (t && t.indexOf('ey') === 0)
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

	function metadataFrom(extraString) {
		var out = {};
		if (!extraString || extraString.indexOf('ey') === 0)
			return out;
		try {
			var extra = new URLSearchParams(extraString);
			extra.forEach(function (value, key) {
				if (key === 'token' || key === 'access_token')
					return;
				out[key] = value;
			});
		} catch (e) {}
		return out;
	}

	function rewrite(raw) {
		try {
			if (typeof raw !== 'string' || raw.indexOf('/cool/') < 0)
				return raw;
			var u = new URL(raw, window.location.href);
			var wopiSrc = u.searchParams.get('WOPISrc');
			if (!wopiSrc)
				return raw;

			var srcUrl = null;
			try { srcUrl = new URL(wopiSrc, window.location.href); } catch (e) {}
			var srcAccess = srcUrl ? (srcUrl.searchParams.get('access_token') || '') : '';
			var topAccess = u.searchParams.get('access_token') || '';

			// Find the raw scoped JWT and its Unity metadata payload. The
			// top-level access_token wins after a token refresh; otherwise the
			// legacy URL carries <extra params> with token=<JWT>.
			var jwt = '';
			var metadataSource = '';
			if (topAccess.indexOf('ey') === 0) {
				jwt = topAccess;
				metadataSource = srcAccess;
			} else if (topAccess) {
				metadataSource = topAccess;
			} else if (srcAccess) {
				metadataSource = srcAccess;
			}
			var meta = metadataFrom(metadataSource);
			if (!jwt) {
				if (topAccess && topAccess.indexOf('ey') === 0) jwt = topAccess;
				if (!jwt && meta.token && meta.token.indexOf('ey') === 0) jwt = meta.token;
				if (!jwt && srcAccess.indexOf('ey') === 0) jwt = srcAccess;
				if (!jwt) {
					var m = /[?&]token=([^&#]+)/.exec(metadataSource || '');
					if (m) {
						try { jwt = decodeURIComponent(m[1]); } catch (e) { jwt = m[1]; }
					}
				}
			}
			if (!jwt && !metadataSource) {
				var fallback = tokenFrom(raw);
				if (fallback && fallback.indexOf('ey') === 0) jwt = fallback;
			}

			if (jwt && jwt.indexOf('ey') === 0) {
				u.searchParams.set('access_token', jwt);
				var keys = ['user_name', 'user_color', 'user_id', 'user_avatar',
					'webdavPath', 'title', 'name', 'permission', 'lang', 'app', 'theme',
					'no_auth_header'];
				for (var i = 0; i < keys.length; i++) {
					var key = keys[i];
					if (Object.prototype.hasOwnProperty.call(meta, key) && meta[key] !== '')
						u.searchParams.set(key, meta[key]);
				}
				// Keep any additional Unity metadata parameters, but never copy
				// token=<JWT> or access_token=<extra> as separate query params:
				// Go prefers token= over access_token= and a stale token= would
				// survive token rotation.
				for (var mk in meta) {
					if (!Object.prototype.hasOwnProperty.call(meta, mk))
						continue;
					if (mk === 'token' || mk === 'access_token' || keys.indexOf(mk) !== -1)
						continue;
					if (!u.searchParams.has(mk))
						u.searchParams.set(mk, meta[mk]);
				}
				u.searchParams.delete('token');
				if (srcUrl) {
					srcUrl.searchParams.delete('access_token');
					srcUrl.searchParams.delete('token');
					u.searchParams.set('WOPISrc', srcUrl.toString());
				}
			} else {
				var token = tokenFrom(raw);
				if (token && !u.searchParams.get('access_token'))
					u.searchParams.set('access_token', token);
			}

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
		var target = e.target;
		if (!target) return;

		// Dialog and sidebar close buttons (for example the Formula
		// "Elements" deck) only close their own panel. Their aria-label is
		// also "Close"; walking their ancestors below used to match it and
		// send the whole editor back to Drive.
		try {
			if (typeof target.closest === 'function' &&
				target.closest('.ui-panel-container, .sidebar, .jsdialog-window, .modalpopup, [role="dialog"], #mobile-wizard'))
				return;
		} catch (err) {}

		var el = target;
		while (el && el !== document.body && el !== document.documentElement) {
			if (typeof el.getAttribute !== 'function') {
				el = el.parentElement;
				continue;
			}
			var id = (el.id || '').toLowerCase();
			var cmd = (el.getAttribute('data-command') || el.getAttribute('command') || '').toLowerCase();
			var className = (el.className && typeof el.className === 'string') ? el.className.toLowerCase() : '';

			// Only the document close control: the topbar close button, an
			// explicit closedoc command, or a close-document marker. A generic
			// title/aria-label "Close" is a panel/dialog close, not the document.
			var isClose =
				cmd === '.uno:closedoc' || cmd === '.uno:closewin' || cmd === 'closedoc' ||
				id === 'close-document' || className.indexOf('close-document') !== -1 ||
				id === 'closebutton' || className.indexOf('closebuttonimage') !== -1;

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

// --- SIDEBAR DECK CLOSE ------------------------------------------------------
// The overlay-deck close button sends the deck's own UNO command. When the
// deck was opened while the sidebar was hidden (Insert > Formula opens the
// Math Elements deck), core re-opens the same deck instead of hiding the
// sidebar, so the X appears to do nothing. Close the client sidebar directly,
// and return to the Properties deck when that is where the user came from.
(function unityInstallSidebarClose() {
	document.addEventListener('click', function (e) {
		var target = e.target;
		if (!target || typeof target.closest !== 'function') return;
		var button = target.closest('.ui-panel-close-button');
		if (!button) return;

		var map = window.app && window.app.map;
		var sidebar = map && map.sidebar;
		if (!sidebar) return;

		e.preventDefault();
		e.stopPropagation();
		e.stopImmediatePropagation();

		try {
			var deckState = sidebar.deckState || {};
			var origin = deckState.openedFrom;
			if (origin && origin.deckId === 'PropertyDeck' &&
				origin.forCommand === deckState.targetDeckCommand &&
				typeof map.sendUnoCommand === 'function') {
				map.sendUnoCommand('.uno:SidebarDeck.PropertyDeck');
			} else if (typeof sidebar.closeSidebar === 'function') {
				sidebar.closeSidebar();
			}
		} catch (err) {}

		// The hovered button is removed with the deck, so its tooltip would
		// otherwise stay on screen over the Properties deck.
		try {
			var cooltip = document.getElementById('cooltip');
			if (cooltip) cooltip.style.visibility = 'hidden';
		} catch (err) {}
	}, true);
})();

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

// Previews are addressed by the document part id, so translate a 0-based
// slide index to `partList[index].part`. Real part ids are left untouched.
function unityResolvePart(map, part) {
	var list = unityPartList(map);
	if (!list || !list.length) return part;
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

// setPart is the opposite: `_selectedPart` is a 0-based slide index. Passing
// it a real part id (249) satisfies setPart's own bounds check only while
// `_parts` is temporarily widened, then leaves `_selectedPart=249`; the
// status bar and previews index `partList[249]`, so the canvas goes blank and
// the old slide stays visible. Convert real ids back to indexes instead.
function unitySetPartIndex(map, part) {
	var list = unityPartList(map);
	if (!list || !list.length || typeof part !== 'number' || !isFinite(part)) return part;
	if (part >= 0 && part < list.length) return part;
	for (var i = 0; i < list.length; i++) {
		if (list[i] && list[i].part === part) return i;
	}
	return part;
}

// Wrap setPart so navigation paths that pass a real part id still land on the
// matching slide index. `next`/`prev` and normal indexes are passed straight
// through to Collabora's implementation.
function unityInstallPartNavigation(map) {
	if (map._unityPartNav) return;
	if (typeof map.isPresentationOrDrawing !== 'function') return;
	if (!map.isPresentationOrDrawing()) return;
	map._unityPartNav = true;

	if (typeof map.setPart === 'function' && !map._unityOrigSetPart) {
		map._unityOrigSetPart = map.setPart;
		map.setPart = function (part) {
			var index = unitySetPartIndex(this, part);
			if (typeof index === 'number' && index !== part) {
				return map._unityOrigSetPart.call(this, index);
			}
			return map._unityOrigSetPart.apply(this, arguments);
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
			// Parts.getPreview() stores this value as the preview's slide
			// index and later calls getPartFromIndex() with it. Always pass an
			// index: real part ids from older callers are converted here.
			var index = part;
			var list = unityPartList(this);
			if (list && list.length && !(part >= 0 && part < list.length)) {
				var resolved = this._docLayer && this._docLayer.getIndexFromPart
					? this._docLayer.getIndexFromPart(part)
					: -1;
				if (resolved >= 0) index = resolved;
			}
			return map._unityOrigGetPreview.call(
				this,
				id,
				index,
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
// The rename controller keeps these in sync with the editor and WOPI registry
// after a native rename. Falling back to the URL keeps older shells working.
var unityCurrentDocName = '';
var unityCurrentWebdavPath = '';

function getUnityCurrentDocName() {
	if (unityCurrentDocName) return unityCurrentDocName;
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
	if (unityCurrentWebdavPath) return unityCurrentWebdavPath;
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

// The direct editor lives on the engine origin, but Save As/draft status are
// portal APIs on office.*. A relative fetch would hit the engine (and its auth
// gate redirects to the portal login), which Chrome reports as "Failed to
// fetch". Build the portal URL from the hand-off parameters instead.
function unityPortalApiUrl(path) {
	try {
		var params = new URLSearchParams(window.location.search);
		var portal = params.get('unity_portal_origin') || '';
		if (!portal) {
			var reopen = params.get('unity_reopen') || '';
			if (reopen) portal = new URL(reopen, window.location.href).origin;
		}
		if (portal) {
			var api = new URL(path, portal);
			if (api.protocol === 'https:' || api.protocol === 'http:') return api.toString();
		}
	} catch (e) {}
	return path;
}

function unitySaveAsFailureMessage(err) {
	var message = err && err.message ? String(err.message) : '';
	if (!message || /failed to fetch|networkerror|load failed/i.test(message)) {
		return 'Save a Copy is unavailable from this editor tab. Open the document from DRIC Office and try again.';
	}
	return message;
}

// Direct editor mode is a top-level Collabora page, so there is no React
// parent to host the Save As dialog. Ask for a name and use the same
// /api/documents/save-as endpoint the legacy editor uses.
// "Export As" formats are converted files; they must go through the editor's
// downloadAs path. They are not Save As copies in UDrive.
function unityExportExtension(format) {
	var value = String(format || '').replace(/^\./, '').toLowerCase();
	if (value === 'markdown') value = 'md';
	if (value === 'pdf' || value === 'epub' || value === 'md') return value;
	return '';
}

function unityDownloadExport(format) {
	var ext = unityExportExtension(format);
	if (!ext) return false;
	var map = window.app && window.app.map;
	if (!map || typeof map.downloadAs !== 'function') return false;
	var wopi = map['wopi'];
	var fileName = (wopi && wopi.BaseFileName) || getUnityCurrentDocName();
	var dot = String(fileName || '').lastIndexOf('.');
	var base = dot > 0 ? fileName.slice(0, dot) : (fileName || 'document');
	map.downloadAs(base + '.' + ext, ext);
	return true;
}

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
		fetch(unityPortalApiUrl('/api/documents/save-as'), {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			credentials: 'include',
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
			var url = unityPortalApiUrl('/' + appName +
				'?id=' + encodeURIComponent(data.newFileId) +
				'&title=' + encodeURIComponent(data.name || newName) +
				'&storage=udrive');
			window.location.href = url;
		}).catch(function (err) {
			window.alert(unitySaveAsFailureMessage(err));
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
		var statusUrl = unityPortalApiUrl('/api/documents/draft-status?file_id=' + encodeURIComponent(fileId) +
			'&webdavPath=' + encodeURIComponent(getUnityWebdavPath()) +
			'&title=' + encodeURIComponent(currentName));
		fetch(statusUrl, {
			credentials: 'include',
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
	if (unityDownloadExport(format)) return;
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

// Chrome can save an empty file when the converted export is fetched through
// the hidden download iframe. Fetch the same-origin download URL into a Blob
// and use a real anchor; fall back to the stock iframe if the fetch fails.
function installUnityDownloadHook() {
	if (window.__UNITY_DOWNLOAD_HOOK) return true;
	var map = window.app && window.app.map;
	var layer = map && map._docLayer;
	if (!layer || typeof layer._onDownloadAsMsg !== 'function') {
		if (!window.__UNITY_DOWNLOAD_HOOK_TIMER) {
			window.__UNITY_DOWNLOAD_HOOK_TIMER = setInterval(function () {
				if (installUnityDownloadHook()) {
					clearInterval(window.__UNITY_DOWNLOAD_HOOK_TIMER);
					window.__UNITY_DOWNLOAD_HOOK_TIMER = null;
				}
			}, 250);
		}
		return false;
	}
	window.__UNITY_DOWNLOAD_HOOK = true;
	var original = layer._onDownloadAsMsg;
	layer._onDownloadAsMsg = function (textMsg) {
		var command;
		try {
			command = window.app.socket.parseServerCmd(textMsg);
		} catch (e) {
			return original.call(this, textMsg);
		}
		if (!command || command.id !== 'export' || typeof fetch !== 'function') {
			return original.call(this, textMsg);
		}
		var layerRef = this;
		var mapRef = this._map || map;
		var url = window.makeHttpUrlWopiSrc(
			'/' + mapRef.options.urlPrefix + '/',
			mapRef.options.doc,
			'/download/' + command.downloadid
		);
		mapRef.hideBusy();
		fetch(url, { credentials: 'include' })
			.then(function (res) {
				if (!res.ok) throw new Error('export HTTP ' + res.status);
				return res.blob();
			})
			.then(function (blob) {
				if (!blob || !blob.size) throw new Error('empty export');
				var fileName = command.filename || 'export';
				try { fileName = decodeURIComponent(fileName); } catch (e) {}
				var anchor = document.createElement('a');
				var objectUrl = URL.createObjectURL(blob);
				anchor.href = objectUrl;
				anchor.download = fileName;
				anchor.rel = 'noopener';
				document.body.appendChild(anchor);
				anchor.click();
				anchor.remove();
				setTimeout(function () { URL.revokeObjectURL(objectUrl); }, 60000);
			})
			.catch(function () {
				original.call(layerRef, textMsg);
			});
	};
	return true;
}

// Keep the slide sorter thumbnail close to the canvas. The bitmap preview
// path waits for previewInvalidationTimeout before requesting a render; one
// second makes the thumbnail visibly lag. Prioritise the selected slide and
// shorten the debounce for presentations/drawings. The engine source carries
// the same defaults for future full builds; this runtime hook covers the
// currently deployed derived branding image.
function installImpressPreviewTuning() {
	var map = window.app && window.app.map;
	if (!map) return false;

	function apply() {
		var layer = map._docLayer;
		if (!layer || !layer.options) return false;
		var type = '';
		try { type = map.getDocType ? map.getDocType() : ''; } catch (e) {}
		if (type !== 'presentation' && type !== 'drawing') return false;
		layer.options.previewInvalidationTimeout = 120;
		if (!map._unityPreviewQueuePriority) {
			map._unityPreviewQueuePriority = true;
			var original = map._processPreviewQueue;
			map._processPreviewQueue = function () {
				try {
					var selected = this._docLayer ? this._docLayer._selectedPart : -1;
					if (selected >= 0 && this._previewQueue && this._previewQueue.length > 1) {
						this._previewQueue.sort(function (a, b) {
							return (a[0] === selected ? 0 : 1) - (b[0] === selected ? 0 : 1);
						});
					}
				} catch (e) {}
				return original.apply(this, arguments);
			};
		}
		return true;
	}

	if (apply()) return true;
	try { map.once('doclayerinit', apply); } catch (e) {}
	return false;
}

function hookNativeIntegration() {
	if (!window.app || !window.app.map) return;

	installImpressPreviewTuning();

	// Hook openSaveAs
	window.app.map.openSaveAs = function(format) {
		if (unityDownloadExport(format)) return;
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

	installUnityDownloadHook();
}

// Intercept postMessage events from parent or internal widgets
window.addEventListener('message', function(e) {
	var data = e.data;
	if (typeof data === 'string') {
		try { data = JSON.parse(data); } catch(err) { return; }
	}
	if (data && (data.MessageId === 'Action_SaveAs' || data.MessageId === 'UI_SaveAs')) {
		var requestedFormat = data.format ||
			(data.Values && (data.Values.format || data.Values.Format)) ||
			(data.args && data.args.format) || '';
		triggerUnitySaveAs(requestedFormat);
	}
});

// --- 4. AUTO-RECOVERY & STORAGE ERROR INTERCEPTOR ---
(function initStorageErrorRecovery() {
	// The Unity recovery shell loaded before this file owns disconnect/session
	// recovery. Keep this older interceptor only as a fallback for shells where
	// recovery.js could not be loaded.
	if (window.__UNITY_RECOVERY_ACTIVE) return;

	// Collabora surfaces storage/socket failures as blocking dialogs:
	// "Unauthorized WOPI host", "Failed to read document from storage",
	// "we cannot connect to your document", "server has been disconnected",
	// and "the document could not be locked".
	//
	// The bridge retries transient Drive/token failures, so anything that still
	// reaches this layer is handled here: remove the raw dialog, show a branded
	// reconnecting state, and reopen through the portal route that mints a fresh
	// scoped token.
	var RECOVERY_KEY = 'unity_editor_recovery_at';
	var COUNT_KEY = 'unity_editor_recovery_count';
	var LOCK_KEY = 'unity_editor_lock_recovered_at';
	var OVERLAY_ID = 'unity-reconnect-overlay';
	var STYLE_ID = 'unity-reconnect-style';

	function cleanUrl() {
		try {
			if (unityCleanUrl && unityCleanUrl.charAt(0) === '/') return unityCleanUrl;
		} catch (e) {}
		return '';
	}

	function backUrl() {
		try {
			if (unityBackUrl) return unityResolveBackUrl();
		} catch (e) {}
		return '/';
	}

	function appendReadonly(url) {
		return url + (url.indexOf('?') === -1 ? '?' : '&') + 'readonly=1';
	}

	function ensureOverlayStyles() {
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
		document.head.appendChild(style);
	}

	function overlayElement() {
		ensureOverlayStyles();
		var el = document.getElementById(OVERLAY_ID);
		if (!el) {
			el = document.createElement('div');
			el.id = OVERLAY_ID;
			document.body.appendChild(el);
		}
		return el;
	}

	function showReconnecting(message) {
		var el = overlayElement();
		el.innerHTML = '<div class="unity-reconnect-card">' +
			'<div class="unity-reconnect-spinner"></div>' +
			'<div class="unity-reconnect-title">Reconnecting\u2026</div>' +
			'<div class="unity-reconnect-text">' + message + '</div>' +
			'</div>';
	}

	function showRecoveryPanel(title, message, allowReadonly) {
		var el = overlayElement();
		el.innerHTML = '<div class="unity-reconnect-card">' +
			'<div class="unity-reconnect-title">' + title + '</div>' +
			'<div class="unity-reconnect-text">' + message + '</div>' +
			'<div class="unity-reconnect-actions">' +
			(allowReadonly ? '<button id="unity-open-readonly">Open read-only</button>' : '') +
			'<button id="unity-reload"' + (allowReadonly ? ' class="secondary"' : '') + '>Reload</button>' +
			'<button id="unity-back" class="secondary">Back to Drive</button>' +
			'</div></div>';

		var readonly = document.getElementById('unity-open-readonly');
		if (readonly) {
			readonly.onclick = function () {
				var url = cleanUrl();
				if (url) window.location.replace(appendReadonly(url));
				else window.location.replace(backUrl());
			};
		}
		var reload = document.getElementById('unity-reload');
		if (reload) reload.onclick = function () { window.location.reload(); };
		var back = document.getElementById('unity-back');
		if (back) back.onclick = function () { window.location.replace(backUrl()); };
	}

	function recover(reason) {
		var now = Date.now();
		var last = 0;
		var count = 0;
		try {
			last = parseInt(window.sessionStorage.getItem(RECOVERY_KEY) || '0', 10);
			count = parseInt(window.sessionStorage.getItem(COUNT_KEY) || '0', 10);
		} catch (e) {}
		if (now - last > 10 * 60 * 1000) count = 0;

		if (count >= 2) {
			showRecoveryPanel(
				'Still reconnecting',
				'We could not restore the editor session automatically. Your last saved version is safe in Drive.',
				reason === 'lock'
			);
			return;
		}

		try {
			window.sessionStorage.setItem(RECOVERY_KEY, String(now));
			window.sessionStorage.setItem(COUNT_KEY, String(count + 1));
		} catch (e) {}

		showReconnecting(
			reason === 'lock'
				? 'The document is busy in another session. Reopening\u2026'
				: 'Your last saved version is safe. Reopening the editor\u2026'
		);

		// Give the overlay one paint before leaving the page.
		window.setTimeout(function () {
			var target = cleanUrl();
			window.location.replace(target || backUrl());
		}, 800);
	}

	function recoverLock() {
		var now = Date.now();
		var lastLock = 0;
		try {
			lastLock = parseInt(window.sessionStorage.getItem(LOCK_KEY) || '0', 10);
		} catch (e) {}
		if (now - lastLock < 5 * 60 * 1000) {
			showRecoveryPanel(
				'Document is open elsewhere',
				'Another session is editing this document. Open it read-only to avoid conflicts.',
				true
			);
			return;
		}
		try { window.sessionStorage.setItem(LOCK_KEY, String(now)); } catch (e) {}
		recover('lock');
	}

	function checkAndFixErrorDialog() {
		// Only inspect actual dialog/toast containers. Scanning every div/p/span
		// in a large document was a significant main-thread cost during editing.
		var textNodes = document.querySelectorAll(
			'.vex-content, .vex, .modal, .dialog, [role="dialog"], .cool-annotation, .jsdialog, ' +
			'.ui-dialog, .ui-dialog-content, .cool-dialog, .modal-dialog, .toast, .snackbar, .notification'
		);
		for (var i = 0; i < textNodes.length; i++) {
			var node = textNodes[i];
			var text = (node.textContent || '').trim();
			if (!text) continue;

			var isStorage = /unauthori[sz]ed wopi host/i.test(text) ||
				text.indexOf('Failed to read document from storage') !== -1;
			var isConnect = text.indexOf('we cannot connect to your document') !== -1;
			var isLock = text.indexOf('could not be locked') !== -1 ||
				text.indexOf('opened in read-only mode') !== -1;
			var isSocket = text.indexOf('server has been disconnected') !== -1 ||
				text.indexOf('Failed to establish socket connection') !== -1;

			if (!isStorage && !isConnect && !isLock && !isSocket) continue;

			var modal = node.closest('.vex-content') || node.closest('.vex') || node.closest('.modal') ||
				node.closest('[role="dialog"]') || node.closest('.jsdialog') || node.closest('.ui-dialog') ||
				node.closest('.cool-dialog') || node.closest('.toast') || node.closest('.snackbar') ||
				node.closest('.notification') || node;
			if (modal && modal.parentNode) modal.parentNode.removeChild(modal);

			if (isSocket) {
				// Collabora reconnects the WebSocket itself. Remove the toast and
				// let it recover; the "cannot connect" dialog below is the
				// fallback if the socket never comes back.
				break;
			}
			if (isLock) {
				recoverLock();
				break;
			}
			recover(isStorage ? 'storage' : 'connect');
			break;
		}
	}
	// Storage/socket errors surface during load, reconnect and first save; a
	// five-minute window is plenty. Forever-polling cost one querySelectorAll
	// per 2 seconds per tab.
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
	var previewTitle = '';
	var renameBaseline = '';
	var renameTarget = '';
	var renameSubmitted = false;
	var renameDialog = null;
	var renameInput = null;
	var renameWatch = null;
	var lastHostRenameAt = 0;
	var initialTitleSeeded = false;
	var TITLE_EXTENSION_RE = /\.(?:docx?|docm|dotx?|xlsx?|xlsm|xltx?|pptx?|pptm|potx?|odt|ods|odp|odg|pdf|txt|rtf|csv)$/i;
	var RENAME_EXTENSION_RE = /\.(?:docx?|docm|dotx?|xls[xbm]?|xltx?|pptx?|pptm|ppsx?|potx?|odt|ott|ods|ots|odp|otp|odg|otg|pdf|txt|rtf|csv|md|markdown|epub|html?)$/i;

	function displayTitleName(value) {
		return String(value || '').replace(TITLE_EXTENSION_RE, '');
	}

	function splitDocumentName(value) {
		var name = String(value || '');
		var dot = name.lastIndexOf('.');
		if (dot > 0 && dot < name.length - 1) {
			return { base: name.slice(0, dot), ext: name.slice(dot) };
		}
		return { base: name, ext: '' };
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

	function isPlaceholderTitle(value) {
		var display = displayTitleName(value).trim().toLowerCase();
		if (!display) return true;
		return /^untitled document( \(\d+\))?$/.test(display) ||
			/^(document|spreadsheet|presentation|drawing) 1$/.test(display);
	}

	function applyPreferredTitle() {
		var titleValue = previewTitle || preferredTitle;
		if (!titleValue) return;
		try {
			var current = document.title || '';
			// The product suffix is the last " - " separator; a document name
			// may itself contain " - ".
			var suffixIndex = current.lastIndexOf(' - ');
			var suffix = suffixIndex >= 0 ? current.slice(suffixIndex) : ' - Unity Office';
			var next = displayTitleName(titleValue) + suffix;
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

	function setTitleSurfaces(newName) {
		try {
			var input = document.getElementById('document-name-input');
			if (input) {
				input.value = newName;
				input.setAttribute('data-cooltip', newName);
			}
			var title = document.querySelector('.document-title');
			if (title) title.textContent = displayTitleName(newName);
			var titlebar = document.getElementById('document-titlebar');
			if (titlebar) titlebar.setAttribute('data-unity-doc-name', newName);
		} catch (e) {}
	}

	function updateTitleUrl(newName, newPath) {
		if (typeof unityIsDirect === 'undefined' || !unityIsDirect) return;
		try {
			var url = new URL(window.location.href);
			url.searchParams.set('title', newName);
			url.searchParams.set('name', newName);
			// The recovery overlay reopens through /api/editor/open. Keep its
			// embedded id/title/path on the renamed document as well, otherwise
			// a socket recovery immediately after a rename resurrects the old
			// path and shows the branded reconnect fallback.
			var reopenRaw = url.searchParams.get('unity_reopen');
			if (reopenRaw) {
				var reopen = new URL(reopenRaw);
				var oldId = reopen.searchParams.get('id') || getUnityFileId();
				var nextId = fileIdForPath(oldId, newPath || newName);
				reopen.searchParams.set('id', nextId);
				reopen.searchParams.set('title', newName);
				if (newPath) reopen.searchParams.set('webdavPath', newPath);
				url.searchParams.set('unity_reopen', reopen.toString());
			}
			window.history.replaceState({}, '', url.toString());
		} catch (e) {}
	}

	function stopRenameWatch() {
		if (renameWatch) {
			clearInterval(renameWatch);
			renameWatch = null;
		}
	}

	function fileIdForPath(fileId, newPath) {
		if (!fileId || fileId.indexOf('udrive_') !== 0) return fileId;
		var decoded = decodeIdPath(fileId);
		// Canonical spaces ids are opaque room ids and do not encode the file
		// name, so the id is unchanged by a rename.
		if (decoded.indexOf('spaces/') === 0 && decoded.indexOf('!') !== -1) return fileId;
		var suffix = '';
		var suffixMatch = fileId.match(/(_u[0-9a-f]{10})$/i);
		if (suffixMatch) suffix = suffixMatch[1];
		try {
			var b64 = btoa(unescape(encodeURIComponent(newPath)))
				.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
			return 'udrive_' + b64 + suffix;
		} catch (e) {
			return fileId;
		}
	}

	function notifyOpenerRename(oldName, newName, oldPath, newPath) {
		if (typeof unityIsDirect === 'undefined' || !unityIsDirect) return;
		if (!window.opener || window.opener.closed) return;
		try {
			var oldId = getUnityFileId();
			var newId = fileIdForPath(oldId, newPath || newName);
			var appName = getUnityEditorApp();
			var url = '/' + appName +
				'?id=' + encodeURIComponent(newId) +
				'&title=' + encodeURIComponent(newName) +
				'&storage=udrive';
			if (newPath) url += '&webdavPath=' + encodeURIComponent(newPath);
			window.opener.postMessage({
				type: 'unity:file-renamed',
				payload: {
					oldId: oldId,
					newId: newId,
					oldName: oldName,
					newName: newName,
					oldPath: oldPath,
					newPath: newPath,
					url: url
				}
			}, '*');
		} catch (e) {}
	}

	function setCommittedTitle(newName, options) {
		if (!newName) return;
		options = options || {};
		var oldName = preferredTitle || '';
		var previousPath = unityCurrentWebdavPath || '';
		if (!previousPath && !options.path) {
			try { previousPath = getUnityWebdavPath(); } catch (e) { previousPath = ''; }
		}
		var nextPath = options.path || '';
		if (!nextPath && previousPath) {
			var slash = previousPath.lastIndexOf('/');
			nextPath = (slash >= 0 ? previousPath.slice(0, slash + 1) : '') + newName;
		}
		preferredTitle = newName;
		previewTitle = '';
		renameTarget = '';
		stopRenameWatch();
		applyPreferredTitle();
		setTitleSurfaces(newName);
		unityCurrentDocName = newName;
		if (nextPath) unityCurrentWebdavPath = nextPath;
		updateTitleUrl(newName, nextPath);
		if (options.notifyHost && oldName && displayTitleName(oldName) !== displayTitleName(newName)) {
			notifyOpenerRename(oldName, newName, previousPath, nextPath);
		}
		if (options.notifyWopi) {
			try {
				var map = window.app && window.app.map;
				if (map && map.wopi && typeof map.wopi.onRenameFile === 'function') {
					map.wopi.onRenameFile(newName);
				}
			} catch (e) {}
		}
	}

	function commitCoreTitle(newName) {
		if (!newName) return;
		// The dashboard rename can arrive before the core reload reports the old
		// name. Do not let that stale event undo the newer host-side rename.
		if (!previewTitle && lastHostRenameAt && Date.now() - lastHostRenameAt < 15000 &&
			displayTitleName(newName) !== displayTitleName(preferredTitle)) {
			return;
		}
		setCommittedTitle(newName, { notifyHost: Boolean(previewTitle) });
	}

	function startRenameWatch(target) {
		stopRenameWatch();
		var started = Date.now();
		renameWatch = setInterval(function () {
			if (!previewTitle || displayTitleName(previewTitle) !== displayTitleName(target)) {
				stopRenameWatch();
				return;
			}
			var base = '';
			try {
				var map = window.app && window.app.map;
				if (map && map.wopi) base = map.wopi.BreadcrumbDocName || map.wopi.BaseFileName || '';
			} catch (e) {}
			if (base && displayTitleName(base) === displayTitleName(target)) {
				setCommittedTitle(base, { notifyHost: true });
				return;
			}
			// A rename saves before it renames. Give large documents time to
			// finish; on failure, fall back to the last committed title.
			if (Date.now() - started > 60000) {
				previewTitle = '';
				applyPreferredTitle();
				setTitleSurfaces(preferredTitle);
				stopRenameWatch();
			}
		}, 500);
	}

	function onRenameInput() {
		if (!renameInput) return;
		var value = String(renameInput.value || '').trim();
		// The input holds only the base name. Do not let a typed extension
		// replace the tab title with an empty/suffix-only string.
		previewTitle = displayTitleName(value).trim() ? value : preferredTitle;
		applyPreferredTitle();
		setTitleSurfaces(previewTitle);
	}

	function onRenameDialogClosed() {
		if (!renameDialog) return;
		var submitted = renameSubmitted;
		var target = renameTarget || (renameInput && renameInput.value) || previewTitle;
		renameDialog = null;
		renameInput = null;
		renameSubmitted = false;
		renameTarget = '';
		if (!submitted || !target || !String(target).trim() ||
			!displayTitleName(target).trim() ||
			displayTitleName(target) === displayTitleName(renameBaseline)) {
			previewTitle = '';
			applyPreferredTitle();
			setTitleSurfaces(preferredTitle);
			renameBaseline = '';
			return;
		}
		renameBaseline = '';
		previewTitle = String(target).trim();
		applyPreferredTitle();
		setTitleSurfaces(previewTitle);
		startRenameWatch(previewTitle);
	}

	function attachRenameInput() {
		var dialog = document.getElementById('modal-dialog-rename-modal');
		if (!dialog) return;
		var input = dialog.querySelector('#input-modal-input');
		if (!input || input._unityRenameLive) return;
		input._unityRenameLive = true;
		stopRenameWatch();

		// The core dialog is seeded with the full filename. Split it so only
		// the base name is editable and the document format cannot be changed
		// by typing a different extension into the Rename box.
		var map = window.app && window.app.map;
		try { installRenameConfirmGuard(map && map.uiManager && map.uiManager.documentNameInput); } catch (e) {}
		var currentName = '';
		try {
			currentName = map && map.wopi && map.wopi.BaseFileName ? map.wopi.BaseFileName : '';
		} catch (e) {}
		if (!currentName) currentName = preferredTitle || '';
		var parts = splitDocumentName(currentName);
		var baseName = parts.base || currentName;
		input.value = baseName;
		try { input.setSelectionRange(0, baseName.length); } catch (e) {}
		var message = dialog.querySelector('#info-modal-label1');
		if (message) {
			message.textContent = parts.ext
				? 'Enter new name — file type stays ' + parts.ext
				: 'Enter new name';
		}
		if (parts.ext) input.setAttribute('placeholder', 'File name without extension');

		renameDialog = dialog;
		renameInput = input;
		renameBaseline = currentName;
		renameSubmitted = false;
		renameTarget = '';
		previewTitle = '';
		input.addEventListener('input', onRenameInput);
		input.addEventListener('keydown', function (event) {
			if (event.key === 'Enter' || event.keyCode === 13) {
				renameSubmitted = true;
				renameTarget = input.value;
			}
		});
		var closeTimer = setInterval(function () {
			if (document.body.contains(dialog)) return;
			clearInterval(closeTimer);
			onRenameDialogClosed();
		}, 250);
	}

	function openRenameWatcher() {
		var attempts = 0;
		function tryAttach() {
			attachRenameInput();
			if (!renameInput && attempts++ < 20) setTimeout(tryAttach, 50);
		}
		tryAttach();
	}

	function installRenameConfirmGuard(docNameInput) {
		if (!docNameInput || docNameInput._unityRenameConfirmGuarded ||
			typeof docNameInput.documentNameConfirm !== 'function') return;
		docNameInput._unityRenameConfirmGuarded = true;
		var originalConfirm = docNameInput.documentNameConfirm;
		docNameInput.documentNameConfirm = function (value) {
			var map = this.map || (window.app && window.app.map);
			var currentName = '';
			try {
				currentName = map && map.wopi && map.wopi.BaseFileName ? map.wopi.BaseFileName : '';
			} catch (e) {}
			var parts = splitDocumentName(currentName);
			var next = String(value == null ? '' : value).trim();
			if (parts.ext) {
				next = next.replace(RENAME_EXTENSION_RE, '').replace(/\.+$/, '').trim();
				if (!next) return originalConfirm.call(this, '');
				next += parts.ext;
			}
			return originalConfirm.call(this, next);
		};
	}

	function installCoreTitleEvents() {
		var map = window.app && window.app.map;
		if (!map) return false;
		if (!map._unityRenameTitleEvents) {
			map._unityRenameTitleEvents = true;
			if (typeof map.on === 'function') {
				map.on('postMessage', function (event) {
					if (!event) return;
					var id = event.msgId || event.MessageId;
					var args = event.args || event.Values || {};
					if (id === 'Doc_Title') {
						var name = args.DocName || args.Docname;
						if (!name && args.Title) {
							name = String(args.Title);
							var dash = name.lastIndexOf(' - ');
							if (dash > 0) name = name.slice(0, dash);
						}
						if (name) commitCoreTitle(name);
					} else if (id === 'File_Rename') {
						var newName = args.NewName || args.newName;
						if (newName) {
							try { newName = decodeURIComponent(newName); } catch (e) {}
							commitCoreTitle(newName);
						}
					}
				});
			}
		}
		var ui = map.uiManager;
		if (ui && ui.documentNameInput) installRenameConfirmGuard(ui.documentNameInput);
		if (ui && !ui._unityRenameModalHooked && typeof ui.showInputModal === 'function') {
			ui._unityRenameModalHooked = true;
			var originalShowInputModal = ui.showInputModal;
			ui.showInputModal = function (id) {
				var result = originalShowInputModal.apply(this, arguments);
				if (id === 'rename-modal') openRenameWatcher();
				return result;
			};
		}
		if (!initialTitleSeeded) {
			initialTitleSeeded = true;
			try {
				var wopi = map.wopi;
				var base = wopi && (wopi.BreadcrumbDocName || wopi.BaseFileName);
				if (base && (!preferredTitle || isPlaceholderTitle(preferredTitle) ||
					displayTitleName(base) === displayTitleName(preferredTitle))) {
					setCommittedTitle(base, {});
				}
			} catch (e) {}
		}
		return Boolean(ui);
	}

	function applyTitle(newName, newPath) {
		lastHostRenameAt = Date.now();
		setCommittedTitle(newName, { notifyWopi: true, path: newPath || '' });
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

		applyTitle(payload.newName, payload.newPath);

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

		// The rename dialog is a JSDialog created after showInputModal().
		// Remember an OK click before the dialog is removed so a submitted
		// rename keeps its live preview while Cancel/Escape restores it.
		document.addEventListener('click', function (event) {
			if (!renameDialog || !renameInput) return;
			var el = event.target;
			while (el && el !== renameDialog) {
				if (el.id === 'response-ok') {
					renameSubmitted = true;
					renameTarget = renameInput.value;
					return;
				}
				el = el.parentElement;
			}
		}, true);

		// Hook the map and UIManager once they exist. The core may have
		// already emitted the first Doc_Title, so installCoreTitleEvents()
		// also seeds the real BaseFileName over a placeholder URL title.
		var titleHookAttempts = 0;
		var titleHookTimer = setInterval(function () {
			titleHookAttempts++;
			var ready = false;
			try { ready = installCoreTitleEvents(); } catch (e) {}
			if (ready || titleHookAttempts > 60) clearInterval(titleHookTimer);
		}, 500);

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

// --- PASTED IMAGE DOWNSCALE / ANCHOR ----------------------------------------
// Insert > Image is handled by Map.FileInserter, which downscales and inserts
// a movable floating frame. Pasting an image through the WOPI paste command
// instead uses core's doc_paste, which forces Writer images to be anchored as
// characters (inline with text). That makes text selection highlight/delete
// the image and prevents moving it. Downscale at the clipboard sink and route
// Writer image pastes through FileInserter so they get a normal paragraph-
// anchored floating frame as well.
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
				var map = window.app && window.app.map;
				var layer = map && map._docLayer;
				var isWriter = !!(layer && (
					layer._docType === 'text' ||
					(layer._documentInfo && /"type"\s*:\s*"text"/.test(String(layer._documentInfo)))
				));
				if (isWriter && map && typeof map.fire === 'function' && map.fileInserter) {
					try { if (typeof map.focus === 'function') map.focus(); } catch (e) {}
					map.fire('insertgraphic', { file: prepared });
					return;
				}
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

// --- IMAGE CLIPBOARD HTML / CF_HTML ROUTING ---------------------------------
// Windows and Chromium clipboards often wrap a copied image in HTML, e.g.
// <html><body><!--StartFragment--><img src="..."><!--EndFragment--></body>.
// Sometimes an image File is supplied alongside that HTML, and sometimes only
// the HTML/data URL is present. Collabora's isHtmlImage() only recognizes a
// bare <img> at the start, so the wrapped HTML takes the normal .uno:Paste
// path and core doc_paste anchors the image as character (inline/selectable
// with text). Recognize image-only HTML wrappers and route Writer image
// pastes through FileInserter as well. Internal clipboard metadata and mixed
// rich HTML/text remain on the original path.
(function installImageClipboardHtmlRouting() {
	function isWriterMap(map) {
		var layer = map && map._docLayer;
		return !!(layer && (
			layer._docType === 'text' ||
			(layer._documentInfo && /"type"\s*:\s*"text"/.test(String(layer._documentInfo)))
		));
	}

	function collectImageFiles(dataTransfer) {
		var out = [];
		function add(file) {
			if (!file) return;
			var type = String(file.type || '');
			if (!/^image\//i.test(type)) {
				if (type !== '' || !/\.(png|jpe?g|webp|gif|bmp|tiff?|avif)$/i.test(String(file.name || '')))
					return;
				var ext = (String(file.name || '').toLowerCase().match(/\.([^.]+)$/) || [])[1];
				var mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' :
					ext === 'webp' ? 'image/webp' :
					ext === 'gif' ? 'image/gif' :
					ext === 'bmp' ? 'image/bmp' :
					ext === 'tif' || ext === 'tiff' ? 'image/tiff' :
					ext === 'avif' ? 'image/avif' : 'image/png';
				try {
					file = new File([file], file.name || 'pasted-image',
						{ type: mime, lastModified: file.lastModified || Date.now() });
				} catch (e) {}
				type = mime;
			}
			if (!/^image\//i.test(type)) return;
			for (var i = 0; i < out.length; i++) {
				if (out[i] === file) return;
			}
			out.push(file);
		}
		try {
			var files = dataTransfer.files;
			if (files) {
				for (var i = 0; i < files.length; i++) add(files[i]);
			}
		} catch (e) {}
		if (out.length) return out;
		try {
			var items = dataTransfer.items;
			if (items) {
				for (var j = 0; j < items.length; j++) {
					var item = items[j];
					if (!item || item.kind !== 'file' || !/^image\//i.test(item.type || '')) continue;
					if (typeof item.getAsFile === 'function') add(item.getAsFile());
				}
			}
		} catch (e) {}
		return out;
	}

	function analyzeHtmlImages(htmlText) {
		if (!htmlText || !String(htmlText).trim())
			return { empty: true, imageOnly: false, sources: [] };
		var doc = null;
		try {
			doc = new DOMParser().parseFromString(String(htmlText), 'text/html');
		} catch (e) {
			return { empty: false, imageOnly: false, sources: [] };
		}
		var body = doc && doc.body;
		if (!body) return { empty: true, imageOnly: false, sources: [] };
		var sources = [];
		var nonImage = false;
		var wrappers = { p: true, div: true, span: true, picture: true, source: true, a: true, br: true };
		function visit(node) {
			if (!node) return;
			if (node.nodeType === 3) {
				if (String(node.nodeValue || '').replace(/\s+/g, '') !== '') nonImage = true;
				return;
			}
			if (node.nodeType !== 1) return;
			var tag = String(node.tagName || '').toLowerCase();
			if (tag === 'img') {
				var src = node.getAttribute('src');
				if (src) sources.push(src);
				return;
			}
			if (!wrappers[tag]) {
				nonImage = true;
				return;
			}
			for (var child = node.firstChild; child; child = child.nextSibling) visit(child);
		}
		for (var child = body.firstChild; child; child = child.nextSibling) visit(child);
		if (nonImage) return { empty: false, imageOnly: false, sources: sources };
		if (!sources.length) {
			var hasContent = !!(body.textContent && body.textContent.replace(/\s+/g, '') !== '');
			return { empty: !hasContent, imageOnly: false, sources: sources };
		}
		return { empty: false, imageOnly: true, sources: sources };
	}

	function sourceToFile(src) {
		var imageSrc = String(src || '').trim();
		if (!imageSrc) return Promise.resolve(null);
		if (/^data:image\//i.test(imageSrc) || /^https?:/i.test(imageSrc) || /^blob:/i.test(imageSrc)) {
			return fetch(imageSrc, { credentials: 'include' }).then(function (response) {
				if (!response.ok) throw new Error('HTTP ' + response.status);
				return response.blob();
			}).then(function (blob) {
				if (!blob || !/^image\//i.test(blob.type || '')) throw new Error('Not an image');
				return new File([blob], 'pasted-image', { type: blob.type || 'image/png', lastModified: Date.now() });
			});
		}
		return Promise.resolve(null);
	}

	var attempts = 0;
	function install() {
		var clip = window.app && window.app.map && window.app.map._clip;
		if (!clip || typeof clip.dataTransferToDocument !== 'function' ||
			typeof clip._asyncReadPasteFile !== 'function') {
			if (++attempts < 240) setTimeout(install, 250);
			return;
		}
		if (clip.__unityImageClipboardRouting) return;
		clip.__unityImageClipboardRouting = true;

		var originalIsHtmlImage = clip.isHtmlImage;
		if (typeof originalIsHtmlImage === 'function') {
			clip.isHtmlImage = function (html) {
				if (originalIsHtmlImage.call(this, html)) return true;
				var info = analyzeHtmlImages(html);
				return !!(info.imageOnly && info.sources.length);
			};
		}

		var originalTransfer = clip.dataTransferToDocument;
		clip.dataTransferToDocument = function (dataTransfer, preferInternal, htmlText, usePasteKeyEvent) {
			try {
				var map = this._map || (window.app && window.app.map);
				if (dataTransfer && isWriterMap(map)) {
					var meta = '';
					if (htmlText && typeof this._getMetaOrigin === 'function') {
						meta = this._getMetaOrigin(htmlText, '<div id="meta-origin" data-coolorigin="');
					}
					if (!meta) {
						var info = analyzeHtmlImages(htmlText);
						var files = collectImageFiles(dataTransfer);
						if (files.length && (info.empty || info.imageOnly)) {
							for (var i = 0; i < files.length; i++) this._asyncReadPasteFile(files[i]);
							try {
								if (typeof this._checkAndDisablePasteSpecial === 'function')
									this._checkAndDisablePasteSpecial();
							} catch (e) {}
							return true;
						}
						if (!files.length && info.imageOnly && info.sources.length) {
							var self = this;
							var originalArgs = arguments;
							Promise.all(info.sources.map(sourceToFile)).then(function (results) {
								var images = results.filter(function (file) { return !!file; });
								if (!images.length) throw new Error('No pasteable image source');
								for (var i = 0; i < images.length; i++) self._asyncReadPasteFile(images[i]);
								try {
									if (typeof self._checkAndDisablePasteSpecial === 'function')
										self._checkAndDisablePasteSpecial();
								} catch (e) {}
							}).catch(function () {
								originalTransfer.apply(self, originalArgs);
							});
							return true;
						}
					}
				}
			} catch (e) {}
			return originalTransfer.apply(this, arguments);
		};

		// Windows desktop app (CODA/WebView): document.onpaste normally posts
		// 'uno .uno:Paste' straight to the native clipboard provider. If the
		// WebView exposes an image clipboard, route image-only pastes through
		// the same FileInserter path; other content keeps native handling.
		var originalOnPaste = document.onpaste;
		if (typeof originalOnPaste === 'function' && !document.__unityImageOnPasteHooked) {
			document.__unityImageOnPasteHooked = true;
			document.onpaste = function (ev) {
				try {
					if (window.ThisIsTheWindowsApp && ev && ev.clipboardData) {
						var map = window.app && window.app.map;
						if (isWriterMap(map)) {
							var htmlText = '';
							try { htmlText = ev.clipboardData.getData('text/html') || ''; } catch (e) {}
							var meta = htmlText && typeof clip._getMetaOrigin === 'function'
								? clip._getMetaOrigin(htmlText, '<div id="meta-origin" data-coolorigin="') : '';
							if (!meta) {
								var info = analyzeHtmlImages(htmlText);
								var files = collectImageFiles(ev.clipboardData);
								if ((files.length && (info.empty || info.imageOnly)) ||
									(!files.length && info.imageOnly && info.sources.length)) {
									return clip.paste(ev);
								}
							}
						}
					}
				} catch (e) {}
				return originalOnPaste.apply(this, arguments);
			};
		}

		// Toolbar / navigator.clipboard.read path: if an image-only CF_HTML
		// item also exposes image/png, prefer that image path.
		var originalGetType = clip._navigatorClipboardGetTypeCallback;
		if (typeof originalGetType === 'function') {
			clip._navigatorClipboardGetTypeCallback = function (clipboardContent, blob, type) {
				try {
					var map = this._map || (window.app && window.app.map);
					if (type === 'text/html' && clipboardContent &&
						Array.isArray(clipboardContent.types) &&
						clipboardContent.types.indexOf('image/png') !== -1 &&
						isWriterMap(map) && blob && typeof blob.text === 'function') {
						var clip = this;
						return blob.text().then(function (html) {
							var info = analyzeHtmlImages(html);
							if (info.imageOnly && info.sources.length) {
								return clipboardContent.getType('image/png').then(function (imgBlob) {
									return originalGetType.call(clip, clipboardContent, imgBlob, 'image/png');
								});
							}
							return originalGetType.call(clip, clipboardContent, blob, type);
						});
					}
				} catch (e) {}
				return originalGetType.apply(this, arguments);
			};
		}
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
/* Unity Office: apply the clicked font row by its name, not by its native
 * position. Recent Fonts are prepended to the native dropdown, so the native
 * click handler resolves the pre-shift index and applies a different font.
 * This capture handler runs first and applies the row's own text. */
(function () {
  function chooseFont(entry) {
    var font = (entry && entry.textContent ? entry.textContent : '').trim();
    if (!font) return;
    try {
      var map = window.app && window.app.map;
      if (map && map.applyFont) map.applyFont(font);
    } catch (e) {}
    try {
      if (window.JSDialog) window.JSDialog.CloseDropdown('fontnamecombobox');
    } catch (e) {}
    window.setTimeout(function () {
      try {
        var activeMap = window.app && window.app.map;
        if (activeMap && activeMap.focus) activeMap.focus();
      } catch (e) {}
    }, 0);
  }

  function entryFrom(event) {
    var target = event.target;
    return target && target.closest ? target.closest('.ui-combobox-entry') : null;
  }

  function bindGrid(grid) {
    if (!grid || grid._unityFontGridBound) return;
    grid._unityFontGridBound = true;
    grid.addEventListener('click', function (event) {
      var entry = entryFrom(event);
      if (!entry) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      chooseFont(entry);
    }, true);
    grid.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      var entry = entryFrom(event);
      if (!entry) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      chooseFont(entry);
    }, true);
  }

  function scan() {
    var grids = document.querySelectorAll('[id="fontnamecombobox-entries"]');
    for (var i = 0; i < grids.length; i++) bindGrid(grids[i]);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scan);
  } else {
    scan();
  }
  try {
    new MutationObserver(scan).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  } catch (e) {}
})();
/* Unity Office: Bookmark dialog polish.
 * The native dialog leaves the default name unselected, so typing appends to
 * "Bookmark 1" instead of replacing it. Select the name when the dialog opens
 * and after refocus. Also make Close deterministic: if the server-side Close
 * handler leaves the dialog on screen, close it via the title-bar button. */
(function () {
  function isBookmarkDialog(dialog) {
    var text = (dialog.textContent || '').replace(/\s+/g, ' ').trim();
    return text.indexOf('Bookmark') === 0 &&
      text.indexOf('Name:') !== -1 &&
      text.indexOf('Bookmarks:') !== -1;
  }

  function selectName(dialog) {
    var input = dialog.querySelector('input[type="text"], input:not([type])');
    if (!input) return false;
    try {
      if (document.activeElement !== input) input.focus();
      input.select();
      input.setSelectionRange(0, input.value.length);
    } catch (e) {}
    if (!input._unityBookmarkSelectBound) {
      input._unityBookmarkSelectBound = true;
      input.addEventListener('focus', function () {
        try {
          input.select();
          input.setSelectionRange(0, input.value.length);
        } catch (e) {}
      });
    }
    return true;
  }

  function bindClose(dialog) {
    if (dialog._unityBookmarkCloseBound) return;
    var buttons = dialog.querySelectorAll('button, .ui-pushbutton');
    for (var i = 0; i < buttons.length; i++) {
      var button = buttons[i];
      if ((button.textContent || '').trim() !== 'Close') continue;
      dialog._unityBookmarkCloseBound = true;
      button.addEventListener('click', function () {
        window.setTimeout(function () {
          if (!dialog.isConnected) return;
          var x = dialog.querySelector(
            'button[aria-label="Close dialog"], .ui-dialog-titlebar-close, [aria-label="Close dialog"]'
          );
          if (x) {
            try { x.click(); } catch (e) {}
          }
        }, 300);
      }, true);
      break;
    }
  }

  function fixDialog(dialog) {
    if (!dialog || !isBookmarkDialog(dialog)) return;
    if (!selectName(dialog)) return;
    bindClose(dialog);
    dialog._unityBookmarkFixed = true;
  }

  function scan() {
    var nodes = document.querySelectorAll(
      '.jsdialog, .ui-dialog, [role="dialog"]'
    );
    for (var i = 0; i < nodes.length; i++) {
      var dialog = nodes[i];
      if (dialog._unityBookmarkFixed) continue;
      fixDialog(dialog);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scan);
  } else {
    scan();
  }
  try {
    new MutationObserver(scan).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  } catch (e) {}
})();

// --- SLIDE TRANSITION DURATION ----------------------------------------------
// The notebookbar Transition tab is a client-side mirror of the core Slide
// Transition sidebar. Its Duration spinfield sends a dialog event for the
// notebookbar window, which the core transition pane does not handle, so the
// slide keeps its old duration. Bridge the value to the core sidebar control;
// it is created by opening the Slide Transition deck once per editor session.
(function () {
  var SIDEBAR_INPUT = 'input[id^="transition_duration"][id$="-input"]:not(#transition_duration-input)';
  var initializing = false;
  var ready = false;

  function durationInput() {
    return document.querySelector(SIDEBAR_INPUT);
  }

  function sidebarVisible() {
    try {
      var sidebar = window.app && window.app.map && window.app.map.sidebar;
      if (sidebar && typeof sidebar.isVisible === 'function') return sidebar.isVisible();
    } catch (e) {}
    var wrapper = document.getElementById('sidebar-dock-wrapper');
    if (!wrapper) return false;
    return window.getComputedStyle(wrapper).display !== 'none' &&
      wrapper.getBoundingClientRect().width > 0;
  }

  function openSidebar() {
    try {
      window.app.map.sendUnoCommand('.uno:SidebarDeck.PropertyDeck');
      return;
    } catch (e) {}
    try {
      var sidebar = window.app && window.app.map && window.app.map.sidebar;
      if (sidebar && typeof sidebar.showSidebar === 'function') {
        sidebar.showSidebar();
        return;
      }
    } catch (e) {}
    try { window.app.map.sendUnoCommand('.uno:Sidebar'); } catch (e) {}
  }

  function closeSidebar() {
    try {
      var sidebar = window.app && window.app.map && window.app.map.sidebar;
      if (sidebar && typeof sidebar.closeSidebar === 'function') {
        sidebar.closeSidebar();
        return;
      }
    } catch (e) {}
    try { window.app.map.sendUnoCommand('.uno:Sidebar'); } catch (e) {}
  }

  function applyDuration(value) {
    var input = durationInput();
    if (!input) return false;
    var control = input.id.replace(/-input$/, '');
    var data = String(value);
    try {
      window.app.socket.sendMessage('dialogevent -1 ' + JSON.stringify({
        id: control, cmd: 'change', data: data, type: 'spinfield'
      }));
      window.app.socket.sendMessage('dialogevent -1 ' + JSON.stringify({
        id: control, cmd: 'value', data: data, type: 'spinfield'
      }));
      return true;
    } catch (e) {
      return false;
    }
  }

  function initialize(value) {
    if (initializing) return;
    initializing = true;
    var wasVisible = sidebarVisible();
    var hadDeck = null;
    try {
      hadDeck = window.app.map.sidebar && window.app.map.sidebar.deckState
        ? window.app.map.sidebar.deckState.activeDeckId : null;
    } catch (e) {}
    var opened = false;
    var switched = false;
    var attempts = 0;

    if (!wasVisible || !hadDeck) {
      try {
        openSidebar();
        opened = true;
      } catch (e) {}
    }

    var timer = window.setInterval(function () {
      attempts++;
      var input = durationInput();

      if (!switched && (wasVisible || sidebarVisible())) {
        try { window.app.map.sendUnoCommand('.uno:SlideChangeWindow'); } catch (e) {}
        switched = true;
      }

      if (input) {
        window.clearInterval(timer);
        window.setTimeout(function () {
          if (applyDuration(value)) ready = true;
        }, 120);
        if (opened) {
          window.setTimeout(function () {
            try { closeSidebar(); } catch (e) {}
            initializing = false;
          }, 600);
        } else {
          initializing = false;
        }
      } else if (attempts > 40) {
        window.clearInterval(timer);
        if (opened) {
          try { closeSidebar(); } catch (e) {}
        }
        initializing = false;
      }
    }, 100);
  }

  function change(value) {
    var number = parseFloat(value);
    if (!isFinite(number) || number < 0) return;
    if (ready && durationInput()) {
      applyDuration(number);
    } else {
      initialize(number);
    }
  }

  document.addEventListener('input', function (event) {
    var target = event.target;
    if (!target || target.id !== 'transition_duration-input') return;
    window.clearTimeout(window.__unityTransitionDurationTimer);
    window.__unityTransitionDurationTimer = window.setTimeout(function () {
      change(target.value);
    }, 300);
  }, true);

  document.addEventListener('change', function (event) {
    var target = event.target;
    if (!target || target.id !== 'transition_duration-input') return;
    window.clearTimeout(window.__unityTransitionDurationTimer);
    change(target.value);
  }, true);
})();

/* Sparkline dialog bridge fix: core tracks the active RefEdit through focus
 * events which are not forwarded from the browser for regular dialogs. Track
 * the focused range field and range-picker buttons explicitly, and make sure a
 * blank range is not treated as the default A1 range by the core dialog. */
(function () {
  if (window.__unitySparklineDialogFix) return;
  window.__unitySparklineDialogFix = true;

  function sendDialogEvent(dialogId, payload) {
    try {
      if (!dialogId || !window.app || !app.socket || typeof app.socket.sendMessage !== 'function') return;
      app.socket.sendMessage('dialogevent ' + dialogId + ' ' + JSON.stringify(payload));
    } catch (e) {}
  }

  function dialogWindow(el) {
    return el && el.closest ? el.closest('.jsdialog-window') : null;
  }

  function isSparklineDialog(win) {
    return !!(win && win.querySelector('#edInputRange') && win.querySelector('#edOutputRange'));
  }

  function focusRangeEdit(editId) {
    var container = document.getElementById(editId);
    var win = dialogWindow(container);
    if (!win || !win.id) return;
    sendDialogEvent(win.id, { id: editId, cmd: 'grab_focus', data: '', type: 'edit' });
  }

  function sendRangeText(editId, value) {
    var container = document.getElementById(editId);
    var win = dialogWindow(container);
    if (!win || !win.id) return;
    sendDialogEvent(win.id, { id: editId, cmd: 'change', data: value, type: 'edit' });
  }

  function syncOkButton(win) {
    var input = win.querySelector('#edInputRange-input');
    var output = win.querySelector('#edOutputRange-input');
    var ok = win.querySelector('#ok-button');
    if (!input || !output || !ok) return;
    var ready = input.value.trim().length > 0 && output.value.trim().length > 0;
    if (!ready) {
      if (!ok.disabled) ok.disabled = true;
      if (ok.getAttribute('aria-disabled') !== 'true') ok.setAttribute('aria-disabled', 'true');
    }
  }

  document.addEventListener('focusin', function (e) {
    var t = e.target;
    if (!t || t.tagName !== 'INPUT') return;
    var container = t.closest ? t.closest('.ui-edit-container') : null;
    if (!container) return;
    if (container.id !== 'edInputRange' && container.id !== 'edOutputRange') return;
    var win = dialogWindow(container);
    if (!isSparklineDialog(win)) return;
    sendDialogEvent(win.id, { id: container.id, cmd: 'grab_focus', data: '', type: 'edit' });
  }, true);

  document.addEventListener('keydown', function (e) {
    var t = e.target;
    if (!t || t.tagName !== 'INPUT') return;
    var container = t.closest ? t.closest('.ui-edit-container') : null;
    if (!container) return;
    if (container.id !== 'edInputRange' && container.id !== 'edOutputRange') return;
    var win = dialogWindow(container);
    if (!isSparklineDialog(win)) return;
    sendDialogEvent(win.id, { id: container.id, cmd: 'grab_focus', data: '', type: 'edit' });
  }, true);

  document.addEventListener('click', function (e) {
    var t = e.target;
    var button = t && t.closest ? t.closest('button') : null;
    if (!button) return;
    var win = dialogWindow(button);
    if (!isSparklineDialog(win)) return;

    var wrapper = button.closest('.ui-pushbutton-wrapper');
    var wrapperId = wrapper ? wrapper.id : '';
    if (wrapperId === 'btnInputRange') {
      focusRangeEdit('edInputRange');
    } else if (wrapperId === 'btnOutputRange') {
      focusRangeEdit('edOutputRange');
    } else if (button.id === 'ok-button') {
      var input = win.querySelector('#edInputRange-input');
      var output = win.querySelector('#edOutputRange-input');
      if (!input || !output || !input.value.trim() || !output.value.trim()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }
  }, true);

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t || !t.tagName || t.tagName !== 'INPUT') return;
    var win = dialogWindow(t);
    if (!isSparklineDialog(win)) return;
    syncOkButton(win);
  }, true);

  var initialized = new WeakSet();

  function initSparklineDialog(win) {
    if (!isSparklineDialog(win) || initialized.has(win)) return;
    var input = win.querySelector('#edInputRange-input');
    var output = win.querySelector('#edOutputRange-input');
    if (!input || !output) return;
    initialized.add(win);

    // A blank field must be reported to core as an invalid range instead of
    // leaving its default ScRange (A1) marked valid.
    var blanks = [];
    if (!input.value.trim()) blanks.push('edInputRange');
    if (!output.value.trim()) blanks.push('edOutputRange');
    if (blanks.length) {
      syncOkButton(win);
      var step = function (index) {
        if (index >= blanks.length) return;
        var editId = blanks[index];
        focusRangeEdit(editId);
        window.setTimeout(function () {
          sendRangeText(editId, '');
          window.setTimeout(function () { step(index + 1); }, 80);
        }, 150);
      };
      window.setTimeout(function () { step(0); }, 60);
    }
  }

  function scanDialogs() {
    var dialogs = document.querySelectorAll('.jsdialog-window');
    for (var i = 0; i < dialogs.length; i++) {
      var win = dialogs[i];
      if (isSparklineDialog(win)) {
        initSparklineDialog(win);
        syncOkButton(win);
      }
    }
  }

  if (document.documentElement) {
    var observer = new MutationObserver(scanDialogs);
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }
  window.setInterval(scanDialogs, 300);
  scanDialogs();
})();
