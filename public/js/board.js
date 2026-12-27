// /js/board.js — interactive chess board (chess.com-style), vanilla ES module, no build step.
import { Chess } from '/js/vendor/chess.js';
import { h, pieceUrl, CLASSIFICATIONS } from '/js/ui.js';
import { sound } from '/js/sound.js';
import { store } from '/js/store.js';

let _board3dMod = null;
export function registerBoard3DModule(mod) { _board3dMod = mod; }

function wants3D(container) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  if (!container) return false;
  if (document.documentElement?.dataset?.boardTheme !== 'wood3d') return false;
  return typeof window.WebGLRenderingContext !== 'undefined';
}

/** Is the 3D board switched on? */
export const board3DOn = () => (store.get('settings.boardTheme') || 'wood3d') === 'wood3d';

/** Switch every board between 3D and the last 2D colours used. */
export function setBoard3D(on) {
  if (on === board3DOn()) return;
  if (on) store.set('settings.last2dBoardTheme', store.get('settings.boardTheme'));
  store.set('settings.boardTheme', on ? 'wood3d' : store.get('settings.last2dBoardTheme') || 'green');
}

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const PROMO_ORDER = ['q', 'n', 'r', 'b'];

function parseFenBoard(fen) {
  const placement = fen.split(' ')[0];
  const rows = placement.split('/');
  const map = new Map();
  for (let r = 0; r < 8; r++) {
    const rank = 8 - r;
    let file = 0;
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '8') { file += Number(ch); continue; }
      const color = ch === ch.toUpperCase() ? 'w' : 'b';
      const code = color + ch.toUpperCase();
      map.set(String.fromCharCode(97 + file) + rank, code);
      file++;
    }
  }
  return map;
}

function isLightSquare(square) {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return (file + rank) % 2 === 1;
}

function isKnightMove(from, to) {
  const df = Math.abs(from.charCodeAt(0) - to.charCodeAt(0));
  const dr = Math.abs(Number(from[1]) - Number(to[1]));
  return (df === 1 && dr === 2) || (df === 2 && dr === 1);
}

function squareDist(a, b) {
  return Math.abs(a.charCodeAt(0) - b.charCodeAt(0)) + Math.abs(Number(a[1]) - Number(b[1]));
}

function groupBy(arr, fn) {
  const out = {};
  for (const item of arr) (out[fn(item)] ||= []).push(item);
  return out;
}

export class Board {
  constructor(el, opts = {}) {
    this.container = el;
    this.onMove = opts.onMove || null;
    this.onSquareTap = opts.onSquareTap || null;
    this.showCoords = opts.showCoords !== false;
    this.showLegal = opts.showLegal !== false;
    this.animationMs = opts.animationMs ?? 160;
    this.autoQueen = !!opts.autoQueen;
    this.interactive = opts.interactive || 'white';
    this._orientation = opts.orientation || 'white';

    this.game = new Chess(opts.fen || START_FEN);
    this.squareSize = 44;

    this._pieces = new Map();       // square -> {el, code}
    this._squareEls = new Map();    // square -> el
    this._selected = null;
    this._legalMoves = [];
    this._lastMove = null;
    this._checkSquare = null;
    this._marks = [];
    this._arrows = [];
    this._badge = null;
    this._busy = false;
    this._promoPending = false;
    this._timers = [];
    this._fadingOut = new Set();
    this._activeAnims = new Set();
    this._hoverSquare = null;
    this._dragRect = null;
    this._dropVisual = null; // { to, el, px, py } when user just dropped a piece onto `to`
    this._overlay = null;
    this._onPosition = null;

    this._onPointerDown = this._onPointerDown.bind(this);
    this.resize = this.resize.bind(this);

    this._buildDom();
    this._hardRebuild(parseFenBoard(this.game.fen()));
    this._afterPositionChange();
    this.layout();

    this._roRaf = 0;
    this._ro = (typeof ResizeObserver !== 'undefined') ? new ResizeObserver(() => {
      this._mountDimToggle(); // many screens build the board before it is in the page
      if (this._roRaf) return;
      this._roRaf = requestAnimationFrame(() => {
        this._roRaf = 0;
        if (!this._b3dDisposed) this.resize();
      });
    }) : null;
    if (this._ro) this._ro.observe(this.container);
    window.addEventListener('resize', this.resize);

    this.boardEl.addEventListener('pointerdown', this._onPointerDown);

    this._b3d = null;
    this._b3dSeq = 0;
    this._b3dDisposed = false;
    this._dimToggle = null;
    this._themeObs = (typeof MutationObserver !== 'undefined' && document.documentElement)
      ? new MutationObserver(() => this._sync3DMode())
      : null;
    if (this._themeObs) {
      this._themeObs.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-board-theme', 'data-board3d-angle'],
      });
    }
    this._mountDimToggle();
    this._sync3DMode();
  }

  /** The 2D | 3D switch in the screen header. Needs the board to be on its screen. */
  _mountDimToggle() {
    if (this._dimToggle || this._b3dDisposed) return;
    if (typeof document === 'undefined' || this.container.classList?.contains('plan-board')) return;
    if (typeof window === 'undefined' || typeof window.WebGLRenderingContext === 'undefined') return;
    const screen = this.container.closest?.('.screen');
    const right = screen?.querySelector?.('.screen-header-right');
    if (!right || right.querySelector('.board-dim-toggle')) return;
    this._dimToggle = h('button', {
      class: 'board-dim-toggle',
      type: 'button',
      role: 'switch',
      'aria-label': '3D board',
      onclick: () => setBoard3D(!board3DOn()),
    }, h('span', '2D'), h('span', '3D'));
    right.prepend(this._dimToggle);
    this._syncDimToggle();
  }

  _syncDimToggle() {
    if (!this._dimToggle) return;
    const on3d = board3DOn();
    this._dimToggle.classList.toggle('is-3d', on3d);
    this._dimToggle.setAttribute('aria-checked', String(on3d));
  }

  _sync3DMode() {
    if (this._b3dDisposed) return;
    this._syncDimToggle();
    const want = wants3D(this.container);
    const angle = document.documentElement?.dataset?.board3dAngle || 'seated';
    if (!want) {
      this._b3dSeq++;
      if (this._b3d) {
        this._b3d.destroy();
        this._b3d = null;
      }
      this.container.classList.remove('has-3d');
      this.layout();
      return;
    }
    if (this._b3d) {
      if (this._b3d.angle !== angle) this._b3d.setAngle(angle);
      return;
    }
    this.container.classList.add('has-3d');
    this.layout();
    const cached = _board3dMod?.getCached3D?.();
    if (cached) {
      try {
        this._b3d = new _board3dMod.Board3D(this, this.boardEl, { ...cached, angle });
        return;
      } catch (err) {
        console.warn('3D board sync init failed, falling back to 2D:', err);
        this.container.classList.remove('has-3d');
        this.layout();
        return;
      }
    }
    const seq = ++this._b3dSeq;
    (async () => {
      try {
        if (!_board3dMod) _board3dMod = await import('/js/board3d.js');
        const THREE = await _board3dMod.ensureThree();
        const assets = await _board3dMod.ensureStauntonTemplates(THREE);
        if (this._b3dDisposed || seq !== this._b3dSeq || !wants3D(this.container)) return;
        this.layout();
        this._b3d = new _board3dMod.Board3D(this, this.boardEl, { THREE, templates: assets.templates, cabinet: assets.cabinet, angle });
      } catch (err) {
        console.warn('3D board unavailable, staying on 2D:', err);
        this.container.classList.remove('has-3d');
        this.layout();
      }
    })();
  }

  /** Build the 3D board again on a fresh WebGL context. */
  restart3D() {
    this._b3d?.destroy();
    this._b3d = null;
    this._sync3DMode();
  }

  // ------------------------------------------------------------- dom ------

  _buildDom() {
    this.container.innerHTML = '';
    this.container.classList.add('board-host');
    this.boardEl = h('div', { class: 'board' });
    this.squaresLayer = h('div', { class: 'board-squares' });
    this.marksLayer = h('div', { class: 'board-marks-layer' });
    this.dotsLayer = h('div', { class: 'board-dots-layer' });
    this.piecesLayer = h('div', { class: 'board-pieces-layer' });
    this.hoverLayer = h('div', { class: 'board-hover-layer' });
    this.pulseLayer = h('div', { class: 'board-pulse-layer' });
    this.badgeLayer = h('div', { class: 'board-badge-layer' });
    this.overlaySvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.overlaySvg.setAttribute('class', 'board-overlay-svg');
    this.promoLayer = h('div', { class: 'board-promo-layer' });

    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const square = String.fromCharCode(97 + f) + (r + 1);
        const light = isLightSquare(square);
        const rankLabel = h('span', { class: `sq-coord sq-coord-rank ${light ? 'coord-on-light' : 'coord-on-dark'}` }, String(r + 1));
        const fileLabel = h('span', { class: `sq-coord sq-coord-file ${light ? 'coord-on-light' : 'coord-on-dark'}` }, String.fromCharCode(97 + f));
        const sqEl = h('div', { class: `square ${light ? 'square-light' : 'square-dark'}` }, rankLabel, fileLabel);
        sqEl._rankLabel = rankLabel;
        sqEl._fileLabel = fileLabel;
        this._squareEls.set(square, sqEl);
        this.squaresLayer.appendChild(sqEl);
      }
    }

    this.boardEl.appendChild(this.squaresLayer);
    this.boardEl.appendChild(this.marksLayer);
    this.boardEl.appendChild(this.dotsLayer);
    this.boardEl.appendChild(this.piecesLayer);
    this.boardEl.appendChild(this.hoverLayer);
    this.boardEl.appendChild(this.pulseLayer);
    this.boardEl.appendChild(this.badgeLayer);
    this.boardEl.appendChild(this.overlaySvg);
    this.boardEl.appendChild(this.promoLayer);
    this.container.appendChild(this.boardEl);
  }

  // ----------------------------------------------------------- layout -----

  _squareXY(square) {
    const file = square.charCodeAt(0) - 97;
    const rank = Number(square[1]) - 1;
    let col, row;
    if (this._orientation === 'white') { col = file; row = 7 - rank; }
    else { col = 7 - file; row = rank; }
    return { x: col * this.squareSize, y: row * this.squareSize, col, row };
  }

  _squareCenter(square) {
    const { x, y } = this._squareXY(square);
    return { x: x + this.squareSize / 2, y: y + this.squareSize / 2 };
  }

  _squareFromClientXY(clientX, clientY) {
    const rect = this.boardEl.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    const size = this.squareSize * 8;
    if (x < 0 || y < 0 || x >= size || y >= size) return null;
    const col = Math.min(7, Math.floor(x / this.squareSize));
    const row = Math.min(7, Math.floor(y / this.squareSize));
    let file, rank;
    if (this._orientation === 'white') { file = col; rank = 7 - row; }
    else { file = 7 - col; rank = row; }
    return String.fromCharCode(97 + file) + (rank + 1);
  }

  layout() {
    const w = this.container.clientWidth || this.container.getBoundingClientRect().width || 352;
    this.squareSize = Math.max(1, Math.floor(w / 8));
    const size = this.squareSize * 8;
    this.boardEl.style.width = size + 'px';
    this.boardEl.style.height = size + 'px';

    for (const [square, el] of this._squareEls) {
      const { x, y, col, row } = this._squareXY(square);
      el.style.transform = `translate3d(${x}px,${y}px,0)`;
      el.style.width = el.style.height = this.squareSize + 'px';
      const showRank = this.showCoords && col === 0;
      const showFile = this.showCoords && row === 7;
      el._rankLabel.style.display = showRank ? '' : 'none';
      el._fileLabel.style.display = showFile ? '' : 'none';
    }
    for (const anim of this._activeAnims) { try { anim.cancel(); } catch { /* done */ } }
    this._activeAnims.clear();
    for (const [square, info] of this._pieces) {
      const { x, y } = this._squareXY(square);
      info.el.style.transition = 'none';
      info.el.style.transform = `translate3d(${x}px,${y}px,0)`;
      info.el.style.width = info.el.style.height = this.squareSize + 'px';
    }
    this._renderMarksLayer();
    this._renderLegalDots();
    this._renderBadge();
    this._renderArrows();
    this._b3d?.resize();
  }

  resize(force = false) {
    const w = this.container.clientWidth || this.container.getBoundingClientRect().width;
    if (!w) return;
    const nextSize = Math.max(1, Math.floor(w / 8));
    if (!force && nextSize === this.squareSize) return;
    this.layout();
  }

  // -------------------------------------------------------- piece render --

  _createPieceEl(code) {
    const el = h('div', { class: 'piece' });
    el.style.width = el.style.height = this.squareSize + 'px';
    el.style.backgroundImage = `url(${pieceUrl(code)})`;
    el.dataset.code = code;
    this.piecesLayer.appendChild(el);
    return el;
  }

  _syncElImage(el, code) {
    if (el.dataset.code === code) return;
    el.style.backgroundImage = `url(${pieceUrl(code)})`;
    el.dataset.code = code;
  }

  /** Force every tracked element to its logical, final visual state with no transitions. Guarantees no ghosts. */
  _settleInstant() {
    for (const t of this._timers) clearTimeout(t);
    this._timers = [];
    for (const anim of this._activeAnims) {
      try { anim.cancel(); } catch { /* already finished */ }
    }
    this._activeAnims.clear();
    for (const el of this._fadingOut) el.remove();
    this._fadingOut.clear();
    for (const [square, info] of this._pieces) {
      const { x, y } = this._squareXY(square);
      info.el.style.transition = 'none';
      info.el.style.transform = `translate3d(${x}px,${y}px,0) scale(1)`;
      info.el.style.opacity = '1';
      info.el.style.zIndex = '';
      this._syncElImage(info.el, info.code);
    }
  }

  _runAnim(el, keyframes, opts, onDone) {
    if (typeof el.animate === 'function') {
      const anim = el.animate(keyframes, opts);
      this._activeAnims.add(anim);
      const cleanup = () => {
        this._activeAnims.delete(anim);
        onDone?.();
      };
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
      return anim;
    }
    onDone?.();
    return null;
  }

  _hardRebuild(newMap) {
    this.piecesLayer.innerHTML = '';
    this._pieces = new Map();
    for (const [square, code] of newMap) {
      const el = this._createPieceEl(code);
      const { x, y } = this._squareXY(square);
      el.style.transition = 'none';
      el.style.transform = `translate3d(${x}px,${y}px,0)`;
      this._pieces.set(square, { el, code });
    }
  }

  _diffRender(newMap) {
    const oldMap = this._pieces;
    const removed = [];
    const added = [];
    for (const [square, info] of oldMap) {
      if (newMap.get(square) !== info.code) removed.push({ square, code: info.code, el: info.el });
    }
    for (const [square, code] of newMap) {
      const info = oldMap.get(square);
      if (!info || info.code !== code) added.push({ square, code });
    }

    const slides = []; // {el, from, to, code, promoteTo?}
    const removedByCode = groupBy(removed, (r) => r.code);
    const addedByCode = groupBy(added, (a) => a.code);
    for (const code of Object.keys(removedByCode)) {
      const rs = removedByCode[code];
      const as = addedByCode[code];
      if (!as || !as.length) continue;
      while (rs.length && as.length) {
        let bi = 0, bj = 0, bd = Infinity;
        for (let i = 0; i < rs.length; i++) {
          for (let j = 0; j < as.length; j++) {
            const d = squareDist(rs[i].square, as[j].square);
            if (d < bd) { bd = d; bi = i; bj = j; }
          }
        }
        const r = rs.splice(bi, 1)[0];
        const a = as.splice(bj, 1)[0];
        slides.push({ el: r.el, from: r.square, to: a.square, code });
        removed.splice(removed.indexOf(r), 1);
        added.splice(added.indexOf(a), 1);
      }
    }
    // promotion pairing: leftover pawn removal -> leftover same-color piece appearing on the back rank nearby.
    for (const r of removed.slice()) {
      if (r.code[1] !== 'P') continue;
      const color = r.code[0];
      const match = added.find((a) => a.code[0] === color && a.code[1] !== 'P' &&
        (a.square[1] === '8' || a.square[1] === '1') &&
        Math.abs(a.square.charCodeAt(0) - r.square.charCodeAt(0)) <= 1);
      if (match) {
        slides.push({ el: r.el, from: r.square, to: match.square, code: r.code, promoteTo: match.code });
        removed.splice(removed.indexOf(r), 1);
        added.splice(added.indexOf(match), 1);
      }
    }

    const nextPieces = new Map();
    for (const [square, info] of oldMap) {
      if (newMap.get(square) === info.code) nextPieces.set(square, info);
    }
    for (const s of slides) nextPieces.set(s.to, { el: s.el, code: s.promoteTo || s.code });
    for (const a of added) {
      const el = this._createPieceEl(a.code);
      nextPieces.set(a.square, { el, code: a.code });
    }
    this._pieces = nextPieces;

    // Animate: slides via GPU-composited Web Animations API (zero rAF jitter / frame skips).
    const dropVis = this._dropVisual;
    this._dropVisual = null;
    for (const s of slides) {
      const from = this._squareXY(s.from);
      const to = this._squareXY(s.to);
      const el = s.el;
      const isJustDropped = dropVis && dropVis.el === el && dropVis.to === s.to;
      el.style.transition = 'none';
      el.style.opacity = '1';
      el.style.transform = `translate3d(${to.x}px,${to.y}px,0) scale(1)`;
      el.style.zIndex = '20';
      const startTransform = isJustDropped
        ? `translate3d(${dropVis.px}px,${dropVis.py}px,0) scale(1.08)`
        : `translate3d(${from.x}px,${from.y}px,0) scale(1)`;
      const dur = isJustDropped ? 75 : this.animationMs;
      this._runAnim(el, [
        { transform: startTransform },
        { transform: `translate3d(${to.x}px,${to.y}px,0) scale(1)` },
      ], { duration: dur, easing: 'cubic-bezier(.22, 1, .36, 1)' }, () => {
        el.style.zIndex = '';
      });
      if (s.promoteTo) {
        const t = setTimeout(() => {
          this._syncElImage(el, s.promoteTo);
          this._runAnim(el, [
            { transform: `translate3d(${to.x}px,${to.y}px,0) scale(1)` },
            { transform: `translate3d(${to.x}px,${to.y}px,0) scale(1.2)`, offset: 0.45 },
            { transform: `translate3d(${to.x}px,${to.y}px,0) scale(1)` },
          ], { duration: 220, easing: 'ease-out' });
        }, dur);
        this._timers.push(t);
      }
    }
    // Animate: unmatched removals (captures etc.) — crisp fade + shrink in place.
    for (const r of removed) {
      const { x, y } = this._squareXY(r.square);
      this._fadingOut.add(r.el);
      r.el.style.zIndex = '5';
      this._runAnim(r.el, [
        { transform: `translate3d(${x}px,${y}px,0) scale(1)`, opacity: 1 },
        { transform: `translate3d(${x}px,${y}px,0) scale(0.72)`, opacity: 0 },
      ], { duration: 130, easing: 'ease-out', fill: 'forwards' }, () => {
        r.el.remove();
        this._fadingOut.delete(r.el);
      });
    }
    // Animate: unmatched additions — smooth fade + pop in place.
    for (const a of added) {
      const info = this._pieces.get(a.square);
      const { x, y } = this._squareXY(a.square);
      info.el.style.transition = 'none';
      info.el.style.transform = `translate3d(${x}px,${y}px,0) scale(1)`;
      info.el.style.opacity = '1';
      this._runAnim(info.el, [
        { transform: `translate3d(${x}px,${y}px,0) scale(0.72)`, opacity: 0 },
        { transform: `translate3d(${x}px,${y}px,0) scale(1)`, opacity: 1 },
      ], { duration: 140, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    }
  }

  // ------------------------------------------------------------- public ---

  get fen() {
    return this.game.fen();
  }

  get orientation() {
    return this._orientation;
  }

  setPosition(fen, { animate = true, lastMove = null } = {}) {
    this._closePromotionPicker();
    this._settleInstant();
    this.game.load(fen);
    const newMap = parseFenBoard(this.game.fen());
    if (animate) this._diffRender(newMap);
    else this._hardRebuild(newMap);
    this._lastMove = lastMove;
    this._afterPositionChange();
    this._b3d?.setPosition(this.game.fen(), { animate });
  }

  playMove({ from, to, promotion }, { animate = true } = {}) {
    this._closePromotionPicker();
    let mv;
    try { mv = this.game.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return null;
    this._settleInstant();
    const newMap = parseFenBoard(this.game.fen());
    if (animate) this._diffRender(newMap);
    else this._hardRebuild(newMap);
    this._lastMove = [mv.from, mv.to];
    this._afterPositionChange();
    this._b3d?.setPosition(this.game.fen(), { animate });
    return mv;
  }

  setOrientation(color) {
    this._orientation = color;
    this.layout();
    this._overlay?.setOrientation(color);
    this._b3d?.setOrientation(color);
  }

  /**
   * Plan mode lays a scratch board over this one. This board keeps working underneath: the overlay follows
   * its orientation, and onPosition runs whenever its position changes. Call with null to take it off.
   */
  setOverlay(board, onPosition = null) {
    this._overlay = board;
    this._onPosition = onPosition;
  }

  flip() {
    this.setOrientation(this._orientation === 'white' ? 'black' : 'white');
  }

  setInteractive(mode) {
    this.interactive = mode;
    if (mode === 'none') this._closePromotionPicker();
    this._clearSelection();
  }

  setArrows(arrows) {
    this._arrows = arrows || [];
    this._renderArrows();
    this._b3d?.syncAnnotations();
    this._b3d?.renderOnce();
  }

  setMarks(marks) {
    this._marks = marks || [];
    this._renderMarksLayer();
    this._b3d?.syncAnnotations();
    this._b3d?.renderOnce();
  }

  setBadge(square, kind) {
    this._badge = (square && kind) ? { square, kind } : null;
    this._renderBadge();
    this._b3d?.syncAnnotations();
    this._b3d?.renderOnce();
  }

  setLastMove(from, to) {
    this._lastMove = (from && to) ? [from, to] : null;
    this._renderMarksLayer();
    this._b3d?.syncAnnotations();
    this._b3d?.renderOnce();
  }

  pulse(square) {
    if (this._b3d) { this._b3d.pulse(square); return; }
    const { x, y } = this._squareXY(square);
    const el = h('div', {
      class: 'sq-pulse',
      style: { transform: `translate3d(${x}px,${y}px,0)`, width: this.squareSize + 'px', height: this.squareSize + 'px' },
    });
    this.pulseLayer.appendChild(el);
    const done = () => el.remove();
    el.addEventListener('animationend', done, { once: true });
    this._timers.push(setTimeout(done, 1000));
  }

  clearAnnotations() {
    this._arrows = [];
    this._marks = [];
    this._badge = null;
    this._renderArrows();
    this._renderMarksLayer();
    this._renderBadge();
    this._b3d?.syncAnnotations();
    this._b3d?.renderOnce();
  }

  destroy() {
    this._b3dDisposed = true;
    this._b3dSeq++;
    this._themeObs?.disconnect();
    this._themeObs = null;
    this._dimToggle?.remove();
    this._dimToggle = null;
    this._b3d?.destroy();
    this._b3d = null;
    this.container.classList.remove('has-3d');
    this._closePromotionPicker();
    for (const t of this._timers) clearTimeout(t);
    this._timers = [];
    for (const anim of this._activeAnims) { try { anim.cancel(); } catch { /* done */ } }
    this._activeAnims.clear();
    if (this._roRaf) cancelAnimationFrame(this._roRaf);
    this._roRaf = 0;
    if (this._ro) this._ro.disconnect();
    window.removeEventListener('resize', this.resize);
    this.boardEl.removeEventListener('pointerdown', this._onPointerDown);
    this.container.innerHTML = '';
  }

  _closePromotionPicker() {
    this._b3d?.closePromo();
    if (!this._promoPending) return;
    this._promoScrim?.remove();
    this._promoCol?.remove();
    this._promoPending = false;
    this._promoScrim = null;
    this._promoCol = null;
  }

  // --------------------------------------------------------- annotations --

  _renderMarksLayer() {
    this.marksLayer.innerHTML = '';
    const addOverlay = (square, className) => {
      const { x, y } = this._squareXY(square);
      this.marksLayer.appendChild(h('div', {
        class: `sq-overlay ${className}`,
        style: { transform: `translate3d(${x}px,${y}px,0)`, width: this.squareSize + 'px', height: this.squareSize + 'px' },
      }));
    };
    if (this._lastMove) {
      for (const sq of this._lastMove) addOverlay(sq, isLightSquare(sq) ? 'sq-highlight-last-light' : 'sq-highlight-last-dark');
    }
    for (const m of this._marks) {
      addOverlay(m.square, m.color === 'sel' ? 'sq-mark-sel' : `sq-mark-${m.color}`);
    }
    if (this._selected) addOverlay(this._selected, 'sq-highlight-sel');
    if (this._checkSquare) addOverlay(this._checkSquare, 'sq-check');
  }

  _renderLegalDots() {
    this.dotsLayer.innerHTML = '';
    if (!this._selected || !this.showLegal) return;
    const seen = new Set();
    for (const m of this._legalMoves) {
      if (seen.has(m.to)) continue;
      seen.add(m.to);
      const isCapture = !!m.captured || (m.flags && m.flags.includes('e'));
      const { x, y } = this._squareXY(m.to);
      this.dotsLayer.appendChild(h('div', {
        class: isCapture ? 'move-dot move-dot-capture' : 'move-dot',
        style: { transform: `translate3d(${x}px,${y}px,0)`, width: this.squareSize + 'px', height: this.squareSize + 'px' },
      }));
    }
  }

  _renderBadge() {
    this.badgeLayer.innerHTML = '';
    if (!this._badge) return;
    const k = CLASSIFICATIONS[this._badge.kind];
    if (!k) return;
    const { x, y } = this._squareXY(this._badge.square);
    const size = this.squareSize;
    const bs = Math.max(16, Math.round(size * 0.46));
    const wide = k.glyph.length > 1;
    this.badgeLayer.appendChild(h('div', {
      class: 'sq-badge',
      style: {
        transform: `translate3d(${x + size - bs * 0.68}px,${y - bs * 0.22}px,0)`,
        width: bs + 'px', height: bs + 'px', background: k.color,
        fontSize: Math.round(bs * (wide ? 0.5 : 0.58)) + 'px',
        letterSpacing: wide ? '1px' : 'normal',
      },
    }, k.glyph));
  }

  _renderArrows() {
    const size = this.squareSize * 8;
    const svgNS = 'http://www.w3.org/2000/svg';
    this.overlaySvg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    this.overlaySvg.setAttribute('width', size);
    this.overlaySvg.setAttribute('height', size);
    this.overlaySvg.innerHTML = '';
    for (const a of this._arrows) {
      const color = `var(--arrow-${a.color || 'g'})`;
      const opacity = a.opacity ?? 0.85;
      const c1 = this._squareCenter(a.from);
      const c2 = this._squareCenter(a.to);
      const points = isKnightMove(a.from, a.to)
        ? [c1, Math.abs(c2.x - c1.x) > Math.abs(c2.y - c1.y) ? { x: c2.x, y: c1.y } : { x: c1.x, y: c2.y }, c2]
        : [c1, c2];
      const g = document.createElementNS(svgNS, 'g');
      g.setAttribute('opacity', String(opacity));
      const geo = this._arrowGeometry(points);
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', geo.pathD);
      path.setAttribute('stroke', color);
      path.setAttribute('stroke-width', String(geo.lineWidth));
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute('fill', 'none');
      const poly = document.createElementNS(svgNS, 'polygon');
      poly.setAttribute('points', geo.trianglePts.map((p) => `${p.x},${p.y}`).join(' '));
      poly.setAttribute('fill', color);
      g.appendChild(path);
      g.appendChild(poly);
      this.overlaySvg.appendChild(g);
    }
  }

  _arrowGeometry(points) {
    const lineWidth = this.squareSize * 0.18;
    const headLen = this.squareSize * 0.42;
    const headWidth = this.squareSize * 0.38;
    const last = points[points.length - 1];
    const prev = points[points.length - 2];
    const dx = last.x - prev.x, dy = last.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const shaftEnd = { x: last.x - ux * headLen * 0.9, y: last.y - uy * headLen * 0.9 };
    const linePts = [...points.slice(0, -1), shaftEnd];
    const pathD = 'M ' + linePts.map((p) => `${p.x} ${p.y}`).join(' L ');
    const baseCx = last.x - ux * headLen, baseCy = last.y - uy * headLen;
    const nx = -uy, ny = ux;
    const trianglePts = [
      { x: last.x, y: last.y },
      { x: baseCx + nx * headWidth / 2, y: baseCy + ny * headWidth / 2 },
      { x: baseCx - nx * headWidth / 2, y: baseCy - ny * headWidth / 2 },
    ];
    return { pathD, lineWidth, trianglePts };
  }

  _setHoverSquare(square) {
    if (square === this._hoverSquare) return;
    this._hoverSquare = square;
    this.hoverLayer.innerHTML = '';
    if (!square) return;
    const { x, y } = this._squareXY(square);
    this.hoverLayer.appendChild(h('div', {
      class: 'hover-square',
      style: { transform: `translate3d(${x}px,${y}px,0)`, width: this.squareSize + 'px', height: this.squareSize + 'px' },
    }));
  }

  // ----------------------------------------------------------- selection --

  _afterPositionChange() {
    this._selected = null;
    this._legalMoves = [];
    this._checkSquare = this.game.inCheck() ? (this.game.findPiece({ type: 'k', color: this.game.turn() })[0] || null) : null;
    this._renderMarksLayer();
    this._renderLegalDots();
    this._renderBadge();
    this._b3d?.syncAnnotations();
    this._b3d?.renderOnce();
    this._onPosition?.();
  }

  _selectSquare(square) {
    this._selected = square;
    this._legalMoves = this.game.moves({ square, verbose: true });
    this._renderMarksLayer();
    this._renderLegalDots();
  }

  _clearSelection() {
    this._selected = null;
    this._legalMoves = [];
    this._renderMarksLayer();
    this._renderLegalDots();
  }

  _canMoveColor(color) {
    return this.interactive === 'both' ||
      (this.interactive === 'white' && color === 'w') ||
      (this.interactive === 'black' && color === 'b');
  }

  // -------------------------------------------------------------- input ---

  _onPointerDown(e) {
    // Never handle 2D taps/drags while the 3D WebGL board owns pointer input!
    if (this._b3d || this.container.classList.contains('has-3d')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this._busy || this._promoPending) return;
    const square = this._squareFromClientXY(e.clientX, e.clientY);
    if (!square) return;
    if (this.onSquareTap) this.onSquareTap(square);
    if (this.interactive === 'none') return;

    const sideToMove = this.game.turn();
    const piece = this.game.get(square);

    if (this._selected) {
      if (square === this._selected) { this._clearSelection(); return; }
      const isLegalTarget = this._legalMoves.some((m) => m.to === square);
      if (isLegalTarget) { this._trySubmitMove(this._selected, square); return; }
      if (piece && this._canMoveColor(piece.color) && piece.color === sideToMove) {
        this._selectSquare(square);
        this._beginDragTracking(e, square);
        return;
      }
      this._clearSelection();
      return;
    }

    if (!piece || !this._canMoveColor(piece.color) || piece.color !== sideToMove) return;
    this._selectSquare(square);
    this._beginDragTracking(e, square);
  }

  _beginDragTracking(e, square) {
    const info = this._pieces.get(square);
    if (!info) return;
    const pointerId = e.pointerId;
    const startX = e.clientX, startY = e.clientY;
    const origin = this._squareXY(square);
    const rect = this.boardEl.getBoundingClientRect();
    const el = info.el;
    let dragging = false;
    let lastPx = origin.x;
    let lastPy = origin.y;

    const sqAt = (cx, cy) => {
      const x = cx - rect.left, y = cy - rect.top;
      const size = this.squareSize * 8;
      if (x < 0 || y < 0 || x >= size || y >= size) return null;
      const col = Math.min(7, Math.floor(x / this.squareSize));
      const row = Math.min(7, Math.floor(y / this.squareSize));
      let file, rank;
      if (this._orientation === 'white') { file = col; rank = 7 - row; }
      else { file = 7 - col; rank = row; }
      return String.fromCharCode(97 + file) + (rank + 1);
    };

    const onMove = (ev) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      if (!dragging) {
        if (Math.hypot(dx, dy) < 5) return;
        dragging = true;
        sound.pickup(info.code);
        el.classList.add('dragging');
        el.style.transition = 'none';
        el.style.zIndex = '50';
      }
      lastPx = ev.clientX - rect.left - this.squareSize / 2;
      lastPy = ev.clientY - rect.top - this.squareSize / 2;
      el.style.transform = `translate3d(${lastPx}px,${lastPy}px,0) scale(1.14)`;
      this._setHoverSquare(sqAt(ev.clientX, ev.clientY));
    };
    const onUp = (ev) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      this._setHoverSquare(null);
      if (dragging) {
        el.classList.remove('dragging');
        el.style.zIndex = '';
        const dropSquare = sqAt(ev.clientX, ev.clientY);
        if (dropSquare && dropSquare !== square && this._legalMoves.some((m) => m.to === dropSquare)) {
          // Settle directly from drop coordinates into dropSquare instead of snapping back to origin!
          this._dropVisual = { to: dropSquare, el, px: lastPx, py: lastPy };
          this._trySubmitMove(square, dropSquare);
          return;
        }
        el.style.transition = 'none';
        el.style.transform = `translate3d(${origin.x}px,${origin.y}px,0) scale(1)`;
        this._runAnim(el, [
          { transform: `translate3d(${lastPx}px,${lastPy}px,0) scale(1.12)` },
          { transform: `translate3d(${origin.x}px,${origin.y}px,0) scale(1)` },
        ], { duration: 120, easing: 'cubic-bezier(.22, 1, .36, 1)' });
        this._clearSelection();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  _trySubmitMove(from, to) {
    const candidates = this._legalMoves.filter((m) => m.to === to);
    if (!candidates.length) { this._clearSelection(); return; }
    const needsPromotion = candidates.some((m) => m.promotion);
    if (needsPromotion && !this.autoQueen) {
      this._showPromotionPicker(from, to, (piece) => {
        if (!piece) { this._dropVisual = null; this._settleInstant(); this._clearSelection(); return; }
        this._finalizeMove(from, to, piece);
      });
    } else {
      this._finalizeMove(from, to, needsPromotion ? 'q' : undefined);
    }
  }

  async _finalizeMove(from, to, promotion) {
    this._clearSelection();
    this._busy = true;
    let ok = true;
    try {
      if (this.onMove) {
        const res = this.onMove({ from, to, promotion });
        ok = (res && typeof res.then === 'function') ? await res : res;
      }
    } catch {
      ok = false;
    }
    this._busy = false;
    if (ok === false) {
      this._dropVisual = null;
      this._settleInstant();
      return;
    }
    this.playMove({ from, to, promotion }, { animate: true });
  }

  _showPromotionPicker(from, to, onChoose) {
    this._promoPending = true;
    const color = this.game.turn();
    const { x: colX, row } = this._squareXY(to);
    const goingDown = row === 0;
    const scrim = h('div', { class: 'promo-scrim' });
    const col = h('div', { class: 'promo-col' });
    this._promoScrim = scrim;
    this._promoCol = col;
    const cleanup = () => {
      scrim.remove();
      col.remove();
      this._promoPending = false;
      this._promoScrim = null;
      this._promoCol = null;
    };
    scrim.addEventListener('click', () => { cleanup(); onChoose(null); });
    PROMO_ORDER.forEach((p, i) => {
      const r = goingDown ? row + i : row - i;
      const y = r * this.squareSize;
      const code = color + p.toUpperCase();
      const opt = h('div', {
        class: 'promo-opt',
        style: {
          transform: `translate3d(${colX}px,${y}px,0)`,
          width: this.squareSize + 'px', height: this.squareSize + 'px',
          backgroundImage: `url(${pieceUrl(code)})`,
        },
        onclick: (e) => { e.stopPropagation(); cleanup(); onChoose(p); },
      });
      col.appendChild(opt);
    });
    this.promoLayer.appendChild(scrim);
    this.promoLayer.appendChild(col);
  }
}
