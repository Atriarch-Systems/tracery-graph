import { progress, easeOut, type Transition } from './motion.js';
import { box, isNodeActive, edgeWidth, intensity, opacity, type RuntimeNode, type RuntimeEdge } from './model.js';
import { DEFAULT_GRAPH_THEME, type GraphTheme } from './theme.js';
const isHex = (color?: string): color is string => /^#[0-9a-f]{6}$/i.test(color ?? '');
const accent = (color: string | undefined, fallback: string) => isHex(color) ? color : fallback;
const errorColor = (status: string | undefined, color: string | undefined, theme: GraphTheme) =>
  status === 'error' ? theme.errorBright : accent(color, theme.nodeAccentFallback);
const short = (s: string, n: number) => s.length > n ? `${s.slice(0, n - 1)}…` : s;
const blend = (gray: string, green: string, amount: number) => {
  const channels = [1, 3, 5].map(i => Math.round(parseInt(gray.slice(i, i + 2), 16) * (1 - amount) + parseInt(green.slice(i, i + 2), 16) * amount));
  return `rgb(${channels.join(',')})`;
};
/** `shadows: false` skips the glow (canvas `shadowBlur` is CPU-expensive); `ActivityGraph` turns it off on large graphs. */
export const drawNode = (node: RuntimeNode, ctx: CanvasRenderingContext2D, selected: string | null, reducedMotion: boolean, groupAlpha = 1, theme: GraphTheme = DEFAULT_GRAPH_THEME, shadows = true,
    now = Date.now(), exit?: Transition, separatePulse = false) => {
    const amount = intensity(node.spec.activity, reducedMotion ? Infinity : now), current = amount > 0;
    const active = isNodeActive(node.spec, now);
    const breath = active && !reducedMotion && !separatePulse ? (1 + Math.sin(now * Math.PI * 2 / 1800)) / 2 : 0;
    const hot = errorColor(node.spec.status, node.spec.presentation?.accent, theme);
    const error = node.spec.status === 'error';
    const idleMix = Math.min(1, Math.max(0, theme.nodeAccentIdleMix ?? 0));
    const color = error ? blend(theme.errorDim, theme.errorBright, amount) : blend(theme.nodeAccentIdle, accent(node.spec.presentation?.accent, theme.nodeAccentFallback), Math.max(amount, idleMix));
    const { w, h } = box(node), x = node.x - w / 2, y = node.y - h / 2;
    const entry = reducedMotion ? 1 : easeOut(progress(node.entry, now));
    const alpha = exit ? 1 - progress(exit, now) : 1;
    ctx.save(); ctx.globalAlpha = opacity(node.spec.activity, reducedMotion ? Infinity : now) * groupAlpha * entry * alpha;
    if (entry < 1 || exit) {
      const scale = .92 + .08 * entry * alpha;
      ctx.translate(node.x + (node.entry?.dx ?? 0) * (1-entry), node.y + (node.entry?.dy ?? 0) * (1-entry));
      ctx.scale(scale, scale);
      ctx.translate(-node.x, -node.y);
    }
    if (current && !reducedMotion && shadows) {
      ctx.shadowColor = active ? hot + 'aa' : hot + '35';
      ctx.shadowBlur = active ? 10 + 18 * breath : 8;
    }
    ctx.fillStyle = blend(theme.nodeFillIdle, theme.nodeFillActive, amount);
    ctx.strokeStyle = selected === node.id ? theme.nodeBorderSelected : active ? blend(theme.nodeBorderPulsing, hot, .45 + .55 * breath) : blend(theme.nodeBorderIdle, theme.nodeBorderActive, amount);
    ctx.lineWidth = active ? 1.6 + 1.4 * breath : selected === node.id ? 1.7 : 1;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, node.spec.presentation?.radius ?? 10); ctx.fill(); ctx.stroke();
    ctx.shadowBlur = 0;
    const flash = reducedMotion ? 1 : progress(node.flash, now);
    if (flash < 1 && !exit) {
      ctx.save();
      ctx.globalAlpha *= Math.sin(Math.PI * flash);
      ctx.strokeStyle = hot;
      ctx.lineWidth = error ? 3 : 2;
      ctx.stroke();
      if (!error) {
        ctx.clip();
        const shine = ctx.createLinearGradient(x + (w+44)*flash-44, y, x + (w+44)*flash, y);
        shine.addColorStop(0, 'transparent'); shine.addColorStop(.5, hot); shine.addColorStop(1, 'transparent');
        ctx.fillStyle = shine; ctx.globalAlpha *= .2; ctx.fillRect(x, y, w, h);
      }
      ctx.restore();
    }
    ctx.fillStyle = color; ctx.fillRect(x, y + 15, 2.5, h - 30);
    ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = blend(theme.labelSubIdle, theme.labelSubBright, amount);
    ctx.fillText(`${node.spec.presentation?.icon ?? ""}  ${node.spec.presentation?.badge ?? ""}`, x + 12, y + 14);
    ctx.font = '600 13px system-ui'; ctx.fillStyle = blend(theme.labelTitleIdle, theme.labelTitleBright, amount);
    ctx.fillText(short(node.spec.label, Math.floor((w - 24) / 7)), x + 12, y + 32);
    ctx.font = '10px system-ui'; ctx.fillStyle = color;
    const summary = active ? 'Working…' : node.spec.detail || 'Ready';
    ctx.fillText(short(summary, 23), x + 12, y + 49);
    if (node.spec.footer && h >= 74) { ctx.fillStyle = color; ctx.fillText(short(node.spec.footer, Math.floor((w - 24) / 6)), x + 12, y + 63); }
    if (node.spec.position?.anchored) { ctx.font = '9px system-ui'; ctx.fillText('●', x + w - 15, y + 14); }
    if (active) {
      ctx.beginPath(); ctx.arc(x + w - 13, y + 31, 3 + breath, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  };

export const drawLink = (link: RuntimeEdge, ctx: CanvasRenderingContext2D, selected: string | null, reducedMotion: boolean, theme: GraphTheme = DEFAULT_GRAPH_THEME, shadows = true, now = Date.now()) => {
    if (typeof link.source === 'string' || typeof link.target === 'string') return;
    const a = link.source, b = link.target;
    const kind = link.spec.kind ?? 'call';
    const amount = intensity(link.spec.activity, reducedMotion ? Infinity : now), current = amount > 0;
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length, ny = dx / length;
    // Curvature is consumer configuration; opposite directions bend to opposite sides.
    const bend = link.spec.curvature ?? 22;
    const cx = a.id === b.id ? a.x + box(a).w / 2 + Math.max(80, Math.abs(bend)) : (a.x + b.x) / 2 + nx * bend;
    const cy = a.id === b.id ? a.y : (a.y + b.y) / 2 + ny * bend;
    const boundary = (n: RuntimeNode, tx: number, ty: number) => {
      const { w, h } = box(n), vx = tx - n.x, vy = ty - n.y;
      const t = Math.min((w / 2 + 5) / Math.max(Math.abs(vx), .001), (h / 2 + 5) / Math.max(Math.abs(vy), .001));
      return { x: n.x + vx * t, y: n.y + vy * t };
    };
    const start = a.id === b.id ? { x: a.x + box(a).w / 2, y: a.y - 15 } : boundary(a, cx, cy);
    const finish = a.id === b.id ? { x: b.x + box(b).w / 2, y: b.y + 15 } : boundary(b, cx, cy);
    // Split the quadratic at the advancing tip. Its tangent also orients the arrowhead.
    const reveal = reducedMotion ? 1 : easeOut(progress(link.entry, now));
    const point = (t: number) => ({ x: (1-t)**2*start.x + 2*(1-t)*t*cx + t*t*finish.x, y: (1-t)**2*start.y + 2*(1-t)*t*cy + t*t*finish.y });
    const end = reveal === 1 ? finish : point(reveal);
    const controlX = start.x + (cx-start.x)*reveal, controlY = start.y + (cy-start.y)*reveal;
    ctx.save(); ctx.globalAlpha = opacity(link.spec.activity, reducedMotion ? Infinity : now) * reveal;
    const lineColor = kind === 'spawn' ? accent(link.spec.accent, theme.edgeAccentFallback) : blend(theme.edgeLineIdle, accent(link.spec.accent, theme.edgeAccentFallback), amount);
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = kind === 'spawn' ? edgeWidth(link.spec.count ?? 1) + 1 : edgeWidth(link.spec.count ?? 1);
    ctx.lineCap = 'round';
    ctx.setLineDash(kind === 'data' ? [6, 4] : []);
    ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.quadraticCurveTo(controlX, controlY, end.x, end.y); ctx.stroke();
    ctx.setLineDash([]);
    if (kind === 'spawn') {
      // Hollow circle marks the spawning (source) end.
      ctx.save(); ctx.fillStyle = 'transparent'; ctx.strokeStyle = lineColor; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(start.x, start.y, 4, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
    }
    const angle = Math.atan2(end.y - controlY, end.x - controlX), arrow = 6 + Math.min(3, (link.spec.count ?? 1));
    ctx.fillStyle = blend(theme.arrowIdle, theme.arrowBright, amount);
    ctx.beginPath(); ctx.moveTo(end.x, end.y);
    ctx.lineTo(end.x - arrow * Math.cos(angle - .45), end.y - arrow * Math.sin(angle - .45));
    ctx.lineTo(end.x - arrow * Math.cos(angle + .45), end.y - arrow * Math.sin(angle + .45)); ctx.closePath(); ctx.fill();
    const t = (now - (link.spec.activity?.updatedAt ?? 0)) / 850;
    if (current && t >= 0 && t <= reveal && !reducedMotion) {
      const p = point(t); ctx.fillStyle = theme.travelingDot; if (shadows) { ctx.shadowColor = theme.travelingDotGlow; ctx.shadowBlur = 10; }
      ctx.beginPath(); ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
    }
    if (reveal < .5) { ctx.restore(); return; }
    if ((link.spec.count ?? 1) > 1 || link.spec.showLabel || selected === a.id || selected === b.id) {
      // `invoke`, or `invoke ×3` for a repeated edge: a lone `×1` says nothing.
      const count = link.spec.count ?? 1, name = link.spec.label ?? '';
      const label = count > 1 ? (name ? `${name} ×${count}` : `×${count}`) : name;
      if (!label) { ctx.restore(); return; }
      const p = point(.5);
      ctx.font = '10px system-ui'; const width = ctx.measureText(label).width + 12;
      ctx.fillStyle = theme.edgeLabelBg; ctx.beginPath(); ctx.roundRect(p.x - width / 2, p.y - 9, width, 18, 5); ctx.fill();
      ctx.fillStyle = blend(theme.edgeLabelTextIdle, theme.edgeLabelTextBright, amount); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, p.x, p.y);
    }
    ctx.restore();
  };
