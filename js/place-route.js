'use strict';

// Compare real routes from several legal placements inside the current outline.
const PlaceRoute = (() => {
  const fixedCopper = item => item.manual || item.locked || item.thermal;
  const better = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
    return false;
  };
  const snap = n => Math.round(n * 4) / 4;
  const offsets = [[1,0], [0,1], [-1,0], [0,-1], [1,1], [-1,1], [-1,-1], [1,-1]];

  function measure() {
    const conn = Pcb.connectivity(), st = Pcb.status(conn), drc = Pcb.drc();
    const errors = drc.violations.filter(v => v.severity === 'error' && v.type !== 'unrouted').length;
    const gaps = st.unrouted.reduce((sum, net) => sum + conn[net].groups.length - 1, 0);
    const quality = { routed: st.routed, total: st.nets, unrouted: st.unrouted.length, errors,
      warnings: drc.warnings, vias: st.vias, length: st.trace_length_mm };
    return { quality, conn, score: [errors, quality.unrouted, gaps, quality.warnings, Math.round((st.trace_length_mm + 1.5 * st.vias) * 10)] };
  }

  function candidateSpots(c, partners, lines, step, turn) {
    const { x, y, rot = 0 } = c.pcb;
    const distances = [step, step * 2, step * 4];
    const target = [...partners.values()].sort((a, b) => a.priority - b.priority || a.distance - b.distance)[0];
    const dirs = offsets.slice(turn % offsets.length).concat(offsets.slice(0, turn % offsets.length));
    const rotations = [rot, (rot + 90) % 360, (rot + 270) % 360, (rot + 180) % 360];
    const spots = [];
    if (target) {
      const dx = target.point.x - x, dy = target.point.y - y, len = Math.hypot(dx, dy) || 1;
      if (target.priority === 0) for (const f of [0.8, 0.55]) {
        for (const d of [0, step * 2, -step * 2, step * 3, -step * 3]) {
          const xx = snap(x + dx * f - dy * d / len), yy = snap(y + dy * f + dx * d / len);
          spots.push([xx, yy, rot], [xx, yy, rotations[1]]);
        }
      }
      for (const d of distances) spots.push([snap(x + dx * Math.min(0.75, d / len)), snap(y + dy * Math.min(0.75, d / len)), rot]);
      spots.push([snap(x + dx * 0.65), snap(y + dy * 0.65), rotations[1]]);
    }
    // If a footprint is blocking a missing connection, also try moving sideways away from its direct path.
    for (const { a, b } of lines.slice(0, 2)) {
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      for (const d of [-step * 2, step * 2]) spots.push([snap(x - dy * d / len), snap(y + dx * d / len), rot]);
    }
    for (const r of rotations.slice(1)) spots.push([x, y, r]);
    for (const d of distances) for (const [dx, dy] of dirs) {
      const xx = snap(x + dx * d), yy = snap(y + dy * d);
      spots.push([xx, yy, rot], [xx, yy, rotations[1 + turn % 3]]);
    }
    return spots.filter(([xx, yy, r]) => xx !== x || yy !== y || r !== rot);
  }

  function run(onProgress, onBest) {
    const S = Model.S, parts = Pcb.placed(), R = Pcb.rules();
    if (!(S.board.w > 0) || !parts.length || Pcb.pendingFootprints().length) throw new Error('Update from schematic and place the parts before using Place & Route.');
    Pcb.stockCheck();
    const started = Date.now(), seconds = Number(R.routeTime) || 90, deadline = started + seconds * 1000;
    const maxTrials = Math.min(40, Math.max(6, Math.ceil(seconds / 4)));
    const originalPcb = S.pcb, original = parts.map(c => ({ ...c.pcb }));
    const traces = originalPcb.traces.filter(fixedCopper), vias = originalPcb.vias.filter(fixedCopper);
    const layers = +R.layers === 1 ? ['F'] : +R.layers === 4 ? ['F', 'B', 'In1', 'In2'] : ['F', 'B'];
    const idx = Model.pinIndex();
    const regions = Pcb.boardRegions();
    const regionFor = c => regions.find(r => Pcb.inPoly(c.pcb.x, c.pcb.y, r.poly));
    const movable = parts.filter(c => {
      if (c.pcb.locked || c.pcbEdge || Pcb.edgeInfo(c)) return false;
      if (regions.length > 1 && !regionFor(c)) return false;
      return !Pcb.padsOf(c, idx).some(p => (S.board.stock && p.drill) ||
        traces.some(t => Pcb.padCu(p, layers).includes(t.layer) && Pcb.touchesPad(t, p)) ||
        vias.some(v => Pcb.touchesPad(v, p)));
    });
    const partRegions = new Map(movable.map(c => [c.ref, regions.length > 1 ? regionFor(c) : null]));
    const before = measure();
    let best = { ...before, pcb: originalPcb, positions: original };
    let trials = 0, stale = 0, baselineMs = 0;
    const seen = new Map(), visits = new Map();
    const step = Math.max(0.5, Math.min(4, Math.min(S.board.w, S.board.h) * 0.06));
    const restore = () => { parts.forEach((c, i) => { c.pcb = { ...best.positions[i] }; }); S.pcb = best.pcb; };
    const cleanCopper = () => ({ ...structuredClone(originalPcb), traces: structuredClone(traces), vias: structuredClone(vias), routed: {} });
    const result = () => ({ improved: best.pcb !== originalPcb, trials, maxTrials, before: before.quality, after: best.quality,
      moved: parts.filter((c, i) => ['x', 'y', 'rot'].some(k => (best.positions[i][k] ?? 0) !== (original[i][k] ?? 0))).map(c => c.ref) });
    const report = (stage, ref = null) => onProgress?.({ phase: 'place-route', stage, ref, trial: trials, maxTrials, best: best.quality });

    function tryRoute(refs = []) {
      trials++;
      report('routing', refs.join(' and ') || null);
      const start = Date.now(), available = deadline - start;
      // Leave time to try other placements, with more time per trial on naturally slower boards.
      const slice = refs.length ? Math.max(1000, Math.min(Math.max(3500, baselineMs * 2), available * 0.55)) : Math.max(1000, available * 0.38);
      Pcb.route({ preserveFixed: true, deadline: Math.min(deadline, start + slice), time_limit_s: slice / 1000 });
      if (!refs.length) baselineMs = Date.now() - start;
      const candidate = measure();
      if (!better(candidate.score, best.score)) { stale++; return; }
      best = { ...candidate, pcb: S.pcb, positions: parts.map(c => ({ ...c.pcb })) };
      stale = 0;
      seen.clear();
      onBest?.(result());
    }

    function moveCandidate(exclude = null) {
      const lines = Pcb.ratsnest(best.conn), missing = new Set(best.quality.unrouted ? Object.entries(best.conn).filter(([, c]) => !c.complete).map(([net]) => net) : []);
      const byNet = new Map(Object.entries(best.conn).map(([net, conn]) => [net, conn.pads]));
      const ranks = movable.filter(c => c.ref !== exclude).map(c => {
        const pt = [c.pcb.x, c.pcb.y], size = Pcb.fpBox(c);
        const nearby = lines.map(line => ({ ...line, distance: Pcb.geom.ptSeg(pt, [line.a.x, line.a.y], [line.b.x, line.b.y]) }))
          .filter(line => line.distance < Math.max(size[2] - size[0], size[3] - size[1]) / 2 + step)
          .sort((a, b) => a.distance - b.distance).slice(0, 2);
        const partners = new Map();
        for (const p of Pcb.padsOf(c, idx)) for (const q of byNet.get(p.net) || []) {
          if (q.ref === c.ref) continue;
          const distance = Math.hypot(p.x - q.x, p.y - q.y), priority = +!missing.has(p.net);
          if (!partners.has(p.net) || distance < partners.get(p.net).distance) partners.set(p.net, { point: q, distance, priority });
        }
        const turn = visits.get(c.ref) || 0, onOpen = [...partners.values()].some(p => p.priority === 0);
        return { c, turn, partners, nearby, rank: turn * 4 - (onOpen ? 9 : nearby.length ? 6 : partners.size ? 3 : 0) };
      }).sort((a, b) => a.rank - b.rank);
      for (const { c, turn, partners, nearby } of ranks) {
        if (Date.now() >= deadline) return null;
        const tested = exclude ? new Set() : seen.get(c.ref) || new Set();
        if (!exclude) seen.set(c.ref, tested);
        const spots = candidateSpots(c, partners, nearby, step, turn).filter(p => !tested.has(p.join(',')));
        if (!spots.length) continue;
        const r = Pcb.placeFree([c.ref], { only_overlapping: false, trial: { region: partRegions.get(c.ref), spots } });
        const p = r.placed[0], chosen = p ? [p.x, p.y, p.rot].join(',') : null;
        for (const spot of spots) { const key = spot.join(','); tested.add(key); if (key === chosen) break; }
        if (p) { visits.set(c.ref, turn + 1); return c.ref; }
      }
      return null;
    }

    if (!before.quality.total) return result();
    S.pcb = cleanCopper();
    tryRoute();
    while (trials < maxTrials && Date.now() < deadline && movable.length) {
      if (!best.quality.errors && !best.quality.unrouted && trials >= 5 && stale >= 4) break;
      restore();
      S.pcb = cleanCopper();
      report('placing');
      const ref = moveCandidate();
      if (!ref || Date.now() >= deadline) break;
      // Occasionally try two moves together. Either move on its own may leave the same bottleneck.
      const second = trials % 4 === 3 ? moveCandidate(ref) : null;
      if (Date.now() >= deadline) break;
      tryRoute(second ? [ref, second] : [ref]);
    }
    restore();
    return result();
  }

  return { run };
})();
