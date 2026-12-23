'use strict';
// BreadPilot: the open schematic on a breadboard, in 3D, built one step at a time. The placement, the wires, the
// check and the step texts come from js/breadcore.js; this file draws them and leads the user through the steps.
const BreadPilot = (() => {
  const INK = { black: '#1b1b1d', brown: '#6b3a1e', red: '#c8281e', orange: '#ee7a1c', yellow: '#f2cf1d', green: '#2c8a3c', blue: '#2356b8', violet: '#7b3fa0', grey: '#8b8f94', white: '#f4f4f2', gold: '#b98f2f', silver: '#b9bcc0' };
  const LEDC = { red: 0xff3b30, green: 0x34c759, blue: 0x2f7dff, yellow: 0xffd60a, white: 0xf5f7ff, orange: 0xff9500 };
  const helpers = P => ({
    pins: P.pins, partText: P.partText, parseValue: P.parseValue, railVolts: P.railVolts, isGround: P.isGround, isPower: P.isPower,
    footprint: c => { const l = (Model.S.lib || {})[c.lcsc], f = l && l.footprint; return f && f.pads ? { pads: f.pads, box: f.body || null } : null; },
    package: c => { const l = (Model.S.lib || {})[c.lcsc]; return (l && (l.package || (l.footprint || {}).name)) || ''; }
  });
  // a short mark of the finished board: when the schematic changes, the saved step no longer belongs to it
  const mark = L => { let h = 5381; const t = JSON.stringify([L.type, L.count, L.wires.map(w => [w.a, w.b]), L.placed.map(p => [p.part.ref, p.part.value, p.legs.map(l => [l.col, l.y])]), L.leads.map(l => [l.x, l.y])]); for (let i = 0; i < t.length; i++) h = (h * 33 ^ t.charCodeAt(i)) >>> 0; return h.toString(36); };

  // ---------- the 3D scene: one group per step ----------
  // x = column, z = row (row a is nearest to the viewer), y = up. One unit = one hole = 2.54 mm. The board top is y = 0.
  function buildScene(T, L, scene) {
    const X = c => L.x(c), items = new Map(), pick = [], tags = [];
    const mat = (color, o = {}) => new T.MeshStandardMaterial(Object.assign({ color, roughness: 0.55, metalness: 0.05 }, o)), metal = () => mat(0xc9ccd1, { roughness: 0.3, metalness: 0.6 });
    const mesh = (g, geo, m, x = 0, y = 0, z = 0) => { const o = new T.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; g.add(o); return o; };
    const box = (g, w, h, d, m, x, y, z) => mesh(g, new T.BoxGeometry(w, h, d), m, x, y, z), cyl = (g, r, h, m, x, y, z) => mesh(g, new T.CylinderGeometry(r, r, h, 24), m, x, y, z);
    // a wire through points with rounded corners
    const tube = (g, pts, r, m) => {
      const path = new T.CurvePath(), v = pts.map(p => new T.Vector3(...p)); let from = v[0];
      for (let i = 1; i < v.length; i++) {
        const a = v[i - 1], b = v[i]; if (i === v.length - 1) { path.add(new T.LineCurve3(from, b)); break; }
        const c = v[i + 1], k = Math.min(0.45, a.distanceTo(b) / 2.1, b.distanceTo(c) / 2.1), p = b.clone().lerp(a, k / a.distanceTo(b)), q = b.clone().lerp(c, k / b.distanceTo(c));
        path.add(new T.LineCurve3(from, p)); path.add(new T.QuadraticBezierCurve3(p, b, q)); from = q;
      }
      return mesh(g, new T.TubeGeometry(path, Math.max(24, pts.length * 14), r, 8, false), m);
    };
    const texture = (w, h, draw) => { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new T.CanvasTexture(c); t.anisotropy = 8; return t; };
    // text lying on a surface, readable from the front
    const flat = (g, text, w, d, x, y, z, ink = '#e9ebee', sub = '') => {
      const W = Math.max(64, Math.round(w * 64)), H = Math.max(32, Math.round(d * 64));
      const t = texture(W, H, c => {
        c.fillStyle = ink; c.textAlign = 'center'; c.textBaseline = 'middle';
        const fit = (s, max, y0) => { let f = max; do { c.font = `600 ${f}px system-ui, sans-serif`; f -= 2; } while (f > 9 && c.measureText(s).width > W * 0.92); c.fillText(s, W / 2, y0); };
        if (sub && H > 60) { fit(text, H * 0.42, H * 0.34); fit(sub, H * 0.26, H * 0.72); } else fit(text, H * 0.7, H / 2);
      });
      const o = new T.Mesh(new T.PlaneGeometry(w, d), new T.MeshBasicMaterial({ map: t, transparent: true })); o.rotation.x = -Math.PI / 2; o.position.set(x, y, z); g.add(o); return o;
    };
    const sprite = (text, o = {}) => {
      const f = 44, c0 = document.createElement('canvas').getContext('2d'); c0.font = `600 ${f}px system-ui, sans-serif`; const w = Math.ceil(c0.measureText(text).width) + 30, h = 62;
      const t = texture(w, h, c => {
        const r = 14; c.fillStyle = o.bg || 'rgba(20,24,32,.86)'; c.beginPath(); c.moveTo(r, 0); c.arcTo(w, 0, w, h, r); c.arcTo(w, h, 0, h, r); c.arcTo(0, h, 0, 0, r); c.arcTo(0, 0, w, 0, r); c.fill();
        c.font = `600 ${f}px system-ui, sans-serif`; c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, w / 2, h / 2 + 2);
      });
      const s = new T.Sprite(new T.SpriteMaterial({ map: t, depthTest: false, transparent: true })), k = (o.size || 0.9) / h; s.scale.set(w * k, h * k, 1); s.renderOrder = o.order || 10; return s;
    };

    // ----- the breadboards -----
    const b = L.board, base = new T.Group(), RY = BreadCore.RAIL_Y; scene.add(base);
    const table = new T.Mesh(new T.PlaneGeometry(400, 400), new T.ShadowMaterial({ opacity: 0.18 })); table.rotation.x = -Math.PI / 2; table.position.y = -3.4; table.receiveShadow = true; base.add(table);
    for (let n = 0; n < L.count; n++) {
      const x0 = X(n * b.cols + 1) - 1, w = b.cols + 1, cx = x0 + w / 2, S = 36, body = mat(0xf3f1ea, { roughness: 0.8 });
      box(base, w, 3.4, 10.4, body, cx, -1.7, -0.25); box(base, w, 3.4, 10.4, body, cx, -1.7, 11.25); box(base, w, 2.4, 1.2, mat(0xd2cfc3, { roughness: 0.9 }), cx, -2.2, 5.5);
      const top = (z0, z1) => {
        const H = z1 - z0, t = texture(Math.round(w * S), Math.round(H * S), c => {
          c.fillStyle = '#f6f4ee'; c.fillRect(0, 0, w * S, H * S); const px = v => v * S, pz = z => (z - z0) * S;
          const hole = (i, z) => { c.fillStyle = '#d5d1c4'; c.fillRect(px(i) - 9, pz(z) - 9, 18, 18); c.fillStyle = '#2b2b2b'; c.fillRect(px(i) - 5.5, pz(z) - 5.5, 11, 11); };
          c.textAlign = 'center'; c.textBaseline = 'middle';
          for (let i = 1; i <= b.cols; i++) for (let z = Math.ceil(z0); z <= z1; z++) if (BreadCore.ROWS[z] || Object.values(RY).includes(z) && BreadCore.railHole(b, i)) hole(i, z);
          c.fillStyle = '#6d6d6d'; c.font = '600 15px system-ui, sans-serif';
          for (let i = 1; i <= b.cols; i++) if (i === 1 || i % 5 === 0) for (const z of [-1, 12]) if (z > z0 && z < z1) c.fillText(String(i), px(i), pz(z));
          c.font = '600 17px system-ui, sans-serif'; for (const [z, l] of Object.entries(BreadCore.ROWS)) if (+z > z0 && +z < z1) { c.fillText(l, px(0.36), pz(+z)); c.fillText(l, px(b.cols + 0.64), pz(+z)); }
          for (const [r, z] of Object.entries(RY)) if (z > z0 && z < z1) {
            const plus = r[1] === '+', zz = pz(z + (plus ? -0.62 : 0.62)); c.strokeStyle = c.fillStyle = plus ? '#d23b32' : '#2d62c4'; c.lineWidth = 3; c.beginPath(); c.moveTo(px(1), zz); c.lineTo(px(b.cols), zz); c.stroke();
            c.font = '700 24px system-ui, sans-serif'; c.fillText(plus ? '+' : '−', px(0.42), pz(z)); c.fillText(plus ? '+' : '−', px(b.cols + 0.58), pz(z));
          }
        });
        const o = new T.Mesh(new T.PlaneGeometry(w, H), new T.MeshStandardMaterial({ map: t, roughness: 0.85 })); o.rotation.x = -Math.PI / 2; o.position.set(cx, 0.012, (z0 + z1) / 2); o.receiveShadow = true; base.add(o);
      };
      top(-5.45, 4.95); top(6.05, 16.45);
    }
    // the net on each supply rail
    for (const [r, net] of Object.entries(L.rails)) if (net) { const s = sprite(net, { size: 0.95, bg: r[1] === '+' ? '#c4332b' : '#2458b4' }); s.position.set(X(1) - 2.6, 0.5, RY[r] + (r[1] === '+' ? -0.25 : 0.25)); base.add(s); }

    // ----- parts -----
    const P3 = (l, y) => [X(l.col), y, l.y], midX = p => { const xs = p.legs.map(l => X(l.col)); return (Math.min(...xs) + Math.max(...xs)) / 2; };
    const pins = (g, legs, y = 0.35) => legs.forEach(l => { if (l.pin.num !== '') box(g, 0.24, y + 1.6, 0.14, metal(), X(l.col), (y - 1.6) / 2, l.y); });
    const axial = (g, legs, o) => {
      const a = P3(legs[0], 0), z = P3(legs[1], 0), v = new T.Vector3(z[0] - a[0], 0, z[2] - a[2]), len = v.length(), y = 0.55, dir = v.clone().normalize(), mx = (a[0] + z[0]) / 2, mz = (a[2] + z[2]) / 2;
      tube(g, [[a[0], -1.2, a[2]], [a[0], y, a[2]], [z[0], y, z[2]], [z[0], -1.2, z[2]]], 0.1, metal());
      const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), dir), L0 = Math.min(o.len, len - 0.7);
      const seg = (r, h, m, at) => { const c = cyl(g, r, h, m, mx + dir.x * at, y, mz + dir.z * at); c.quaternion.copy(q); return c; };
      seg(o.r, L0, o.m, 0); if (o.ends) for (const s of [-1, 1]) seg(o.r * 1.18, L0 * 0.2, o.m, s * L0 * 0.4);
      (o.bands || []).forEach(([at, color, w]) => seg(o.r * (o.ends && Math.abs(at) > 0.3 ? 1.21 : 1.03), w || L0 * 0.07, mat(color, { roughness: 0.4 }), at * L0));
    };
    const make = {
      resistor(g, p) { const c = p.part.bands || [], at = c.length === 5 ? [-0.38, -0.2, -0.05, 0.1, 0.38] : c.length === 4 ? [-0.38, -0.16, 0.02, 0.38] : [0]; axial(g, p.legs, { len: 2.5, r: 0.42, ends: true, m: mat(c.length === 5 ? 0x7fb2d6 : 0xd9b98a), bands: c.map((k, i) => [at[i], INK[k]]) }); },
      diode(g, p) { const glass = /1N4148|1N914|BZX/i.test(p.part.value); axial(g, p.legs, { len: 1.7, r: 0.4, m: glass ? mat(0xc2622a) : mat(0x222226), bands: [[0.32, glass ? '#151515' : '#d8dade', 0.22]] }); },
      inductor(g, p) { axial(g, p.legs, { len: 2.3, r: 0.5, ends: true, m: mat(0x4f8f6d) }); },
      fuse(g, p) { axial(g, p.legs, { len: 2.4, r: 0.42, m: mat(0xe8eef2, { transparent: true, opacity: 0.6 }), bands: [[-0.42, '#c9ccd1', 0.4], [0.42, '#c9ccd1', 0.4]] }); },
      two(g, p) { axial(g, p.legs, { len: 2, r: 0.45, m: mat(0x5c6b80) }); },
      capacitor(g, p) {
        const [a, z] = p.legs.map(l => P3(l, 0)), mx = (a[0] + z[0]) / 2, mz = (a[2] + z[2]) / 2, ang = Math.atan2(z[2] - a[2], z[0] - a[0]), ux = Math.cos(ang), uz = Math.sin(ang);
        for (const [q, s] of [[a, -1], [z, 1]]) tube(g, [[q[0], -1.2, q[2]], [q[0], 0.35, q[2]], [mx + s * ux * 0.55, 0.9, mz + s * uz * 0.55], [mx + s * ux * 0.5, 1.5, mz + s * uz * 0.5]], 0.09, metal());
        const d = mesh(g, new T.SphereGeometry(1, 24, 16), mat(0xd98a2b), mx, 1.75, mz); d.scale.set(1, 0.95, 0.42); d.rotation.y = -ang;
      },
      electrolytic(g, p) {
        const [a, z] = p.legs.map(l => P3(l, 0)), x = (a[0] + z[0]) / 2, zz = (a[2] + z[2]) / 2; for (const q of [a, z]) tube(g, [[q[0], -1.2, q[2]], [q[0], 0.7, q[2]]], 0.09, metal());
        cyl(g, 1.15, 3, mat(0x23304f), x, 2, zz); cyl(g, 1.05, 0.06, mat(0xc4c8ce, { metalness: 0.4, roughness: 0.35 }), x, 3.52, zz);
        const ang = Math.atan2(z[0] - a[0], z[2] - a[2]), s = mesh(g, new T.CylinderGeometry(1.17, 1.17, 3.01, 12, 1, true, ang - 0.35, 0.7), mat(0xdfe4ee, { side: T.DoubleSide }), x, 2, zz); s.castShadow = false;
      },
      led(g, p) {
        const [a, z] = p.legs.map(l => P3(l, 0)), c = LEDC[p.part.color] || LEDC.red, x = (a[0] + z[0]) / 2, zz = (a[2] + z[2]) / 2, m = () => mat(c, { transparent: true, opacity: 0.85, roughness: 0.2, emissive: c, emissiveIntensity: 0.2 });
        for (const q of [a, z]) tube(g, [[q[0], -1.2, q[2]], [q[0], 2.1, q[2]]], 0.09, metal());
        cyl(g, 1.08, 0.35, m(), x, 2.1, zz); cyl(g, 0.95, 1.7, m(), x, 3.1, zz); mesh(g, new T.SphereGeometry(0.95, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), m(), x, 3.95, zz).castShadow = false;
      },
      crystal(g, p) { const x = midX(p), z = p.legs[0].y; pins(g, p.legs, 0.6); box(g, 3.2, 1.4, 1.3, metal(), x, 1.2, z); flat(g, p.part.value, 2.8, 1, x, 1.92, z, '#333'); },
      buzzer(g, p) { const x = midX(p), z = p.legs[0].y; pins(g, p.legs); cyl(g, 2.3, 3, mat(0x1d1d20), x, 1.8, z); cyl(g, 0.45, 0.06, mat(0x000000), x, 3.32, z); },
      button(g, p) { const x = midX(p); for (const l of p.legs) box(g, 0.2, 1.9, 0.12, metal(), X(l.col), -0.4, l.y); box(g, 2.4, 1.3, 2.4, mat(0x2a2c31), x, 0.85, 5.5); box(g, 2.3, 0.08, 2.3, metal(), x, 1.54, 5.5); cyl(g, 0.7, 0.8, mat(0xc6322b), x, 1.95, 5.5); },
      pot(g, p) { const x = midX(p), z = p.legs[0].y, s = p.body.flip ? 1 : -1; pins(g, p.legs); box(g, 3.8, 3.8, 1.9, mat(0x2b63b8), x, 2.2, z); cyl(g, 0.42, 0.3, mat(0xc9a54a, { metalness: 0.5, roughness: 0.3 }), x + s * 1.3, 4.2, z); flat(g, p.part.value, 2.2, 0.9, x - s * 0.5, 4.12, z); },
      header(g, p) { for (const l of p.legs) { box(g, 0.95, 1, 0.95, mat(0x1c1d21), X(l.col), 0.5, l.y); box(g, 0.25, 4.6, 0.25, mat(0xd2b054, { metalness: 0.5, roughness: 0.3 }), X(l.col), 1.5, l.y); } },
      to92(g, p) {
        const x = midX(p), z = p.legs[0].y; for (const l of p.legs) tube(g, [[X(l.col), -1.2, z], [X(l.col), 1.1, z]], 0.1, metal());
        const s = new T.Shape(); s.absarc(0, 0, 1, -0.55, Math.PI + 0.55, false); s.closePath();
        const o = mesh(g, new T.ExtrudeGeometry(s, { depth: 1.9, bevelEnabled: false, curveSegments: 20 }), mat(0x1e1e22), x, 1.05, z); o.rotation.x = -Math.PI / 2; if (p.body.flip) o.rotation.z = Math.PI; flat(g, p.part.value, 1.5, 0.6, x, 2.97, z);
      },
      to220(g, p) { const x = midX(p), z = p.legs[0].y, back = p.body.flip ? 1 : -1; for (const l of p.legs) tube(g, [[X(l.col), -1.2, z], [X(l.col), 1.6, z]], 0.14, metal()); box(g, 3.9, 3.6, 1.2, mat(0x1e1e22), x, 3.2, z); box(g, 3.9, 6, 0.4, metal(), x, 4.6, z + back * 0.75); flat(g, p.part.value, 3.4, 0.9, x, 5.02, z); },
      breakout(g, p) { const x = midX(p), z = p.legs[0].y; pins(g, p.legs, 0.9); box(g, 3.4, 0.35, 1.6, mat(0x2b5aa8), x, 1.05, z); box(g, 1, 0.4, 0.6, mat(0x1b1b1e), x, 1.4, z); }
    };
    // chips, adapters and modules across the channel
    const chip = (g, p) => {
      const q = p.part, c = p.body, legs = p.legs, xa = X(Math.min(...legs.map(l => l.col))) - 0.5 - q.over, xb = X(Math.max(...legs.map(l => l.col))) + 0.5 + q.over, zs = legs.map(l => l.y), za = Math.min(...zs), zb = Math.max(...zs), x = (xa + xb) / 2, z = (za + zb) / 2, w = xb - xa;
      if (q.kind === 'dip') {
        for (const l of legs) { box(g, 0.42, 1, 0.1, metal(), X(l.col), 0.6, l.y + (l.y < z ? 0.12 : -0.12)); box(g, 0.2, 1.8, 0.1, metal(), X(l.col), -0.7, l.y); }
        const d = zb - za - 0.45, e = c.turned ? xb - 0.1 : xa + 0.1; box(g, w - 0.1, 1.25, d, mat(0x232428), x, 0.95, z); cyl(g, 0.35, 0.03, mat(0x6b6e75), e, 1.58, z);
        cyl(g, 0.16, 0.03, mat(0xb9bcc2), c.turned ? xb - 0.55 : xa + 0.55, 1.59, c.turned ? z - d / 2 + 0.4 : z + d / 2 - 0.4); flat(g, q.ref, Math.max(1.6, w - 1.7), Math.min(2, d - 0.3), x, 1.6, z, '#e4e6ea', q.value);
      } else {
        const y = 1.15, gold = () => mat(0xd2b054, { metalness: 0.5, roughness: 0.35 }), mod = q.kind === 'module', dep = zb - za + 1, on = legs.filter(l => l.pin.num !== '');
        for (const l of on) { box(g, 0.95, 0.9, 0.95, mat(0x1b1c20), X(l.col), 0.47, l.y); box(g, 0.22, 2.6, 0.22, gold(), X(l.col), -0.05, l.y); }
        box(g, w, 0.35, dep, mat(mod ? 0x26304a : 0x1f7a4a), x, y, z); for (const l of legs) cyl(g, 0.3, 0.03, gold(), X(l.col), y + 0.19, l.y).castShadow = false;
        const one = legs.find(l => l.pin.num === '1'); if (one) box(g, 0.75, 0.03, 0.75, mat(0xffffff), X(one.col), y + 0.175, one.y).castShadow = false;
        const h = Math.max(0.9, dep - 2.3), ww = mod ? Math.max(2, w * 0.62) : Math.min(w - 0.4, Math.max(1.4, h)); box(g, ww, mod ? 0.75 : 0.45, h * (mod ? 0.9 : 1), mod ? metal() : mat(0x1b1b1e), x, y + 0.45, z);
        flat(g, q.ref, Math.max(1.2, ww - 0.2), Math.min(2.4, h * 0.85), x, y + (mod ? 0.85 : 0.7), z, mod ? '#22262e' : '#e4e6ea', q.value);
      }
    };
    const item = (key, g, holes, label, at) => { g.userData = { key, holes, label, at: new T.Vector3(...at) }; scene.add(g); items.set(key, g); g.traverse(o => { if (o.isMesh) { o.userData.key = key; pick.push(o); } }); return g; };
    const centre = pts => pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length, s[2] + p[2] / pts.length], [0, 0, 0]);
    const tall = { led: 5.6, electrolytic: 4.4, buzzer: 4.2, header: 4.6, to220: 8.4, to92: 3.9, pot: 5, capacitor: 3.5, dip: 0, adapter: 0, module: 0, button: 3.4 };
    for (const p of L.placed) {
      const g = new T.Group(); (p.part.shape === 'dip' ? chip : make[p.part.kind] || make.two)(g, p);
      const legs = p.legs.filter(l => l.pin.num !== ''), at = centre(legs.map(l => P3(l, 0))), y = tall[p.part.kind] == null ? 1.6 : tall[p.part.kind]; item('p:' + p.part.ref, g, legs.map(l => [l.col, l.y]), p.part.ref + (p.part.value ? '  ' + p.part.value : ''), at);
      if (y) { const s = sprite(p.part.ref, { size: 0.8, order: 7 }); s.position.set(at[0], y - 0.2, at[2]); g.add(s); tags.push(s); }
    }
    L.wires.forEach((w, i) => {
      const g = new T.Group(), a = [X(w.a.x), w.a.y], z = [X(w.b.x), w.b.y], up = Math.min(4.2, 1.1 + w.len * 0.13 + (i % 4) * 0.22), m = mat(w.color, { roughness: 0.45 }), mx = (z[0] - a[0]) * 0.12, mz = (z[1] - a[1]) * 0.12;
      tube(g, [[a[0], 0.25, a[1]], [a[0], up * 0.75, a[1]], [a[0] + mx, up, a[1] + mz], [z[0] - mx, up, z[1] - mz], [z[0], up * 0.75, z[1]], [z[0], 0.25, z[1]]], 0.19, m);
      for (const q of [a, z]) cyl(g, 0.09, 1.6, metal(), q[0], -0.5, q[1]); item('w:' + i, g, [[w.a.x, w.a.y], [w.b.x, w.b.y]], w.net, [(a[0] + z[0]) / 2, up, (a[1] + z[1]) / 2]);
    });
    // parts beside the board: on the side of the board where most of their wires go in
    const off = new Map(); for (const l of L.leads) { if (!off.has(l.part)) off.set(l.part, []); off.get(l.part).push(l); }
    const next = { back: X(1), front: X(1) }, G = [L.rails['T-'], L.rails['B-']], V = [L.rails['T+'], L.rails['B+']];
    for (const [part, ls] of off) {
      const g = new T.Group(), own = L.placed.find(p => p.part === part), color = l => { const w = L.wires.find(q => q.net === l.net); return w ? w.color : G.includes(l.net) ? '#23262b' : V.includes(l.net) ? '#e0322d' : '#8f9aa8'; };
      const feed = (l, f) => { const x = X(l.x), s = f[2] < l.y ? 1 : -1; tube(g, [f, [f[0], Math.max(f[1], 0) + 0.7, f[2] + s * 0.8], [x, 2.6, l.y - s * 1.6], [x, 2.3, l.y], [x, 0.25, l.y]], 0.17, mat(color(l))); cyl(g, 0.09, 1.6, metal(), x, -0.5, l.y); };
      if (own) { const c = own.body, x = X(Math.round((c.x0 + c.x1) / 2)), z = (c.y0 + c.y1) / 2; ls.forEach((l, i) => feed(l, [x + i * 0.8, 1.7, z])); item('l:' + part.ref, g, ls.map(l => [l.x, l.y]), part.ref + ' wires', [X(ls[0].x), 1, ls[0].y]); continue; }
      const back = ls.reduce((s, l) => s + l.y, 0) / ls.length < 5.5, side = back ? 'back' : 'front', bat = part.kind === 'battery', nine = bat && /^9 ?V/i.test(part.value), w = bat ? 8 : Math.max(6, ls.length * 1.3 + 1), mean = ls.reduce((s, l) => s + X(l.x), 0) / ls.length, x = Math.max(next[side] + w / 2, mean), z = back ? -11 : 22; next[side] = x + w / 2 + 1.5;
      if (nine) { box(g, 7, 3.4, 5, mat(0x24272d), x, -1.7, z); box(g, 2.2, 3.42, 5.02, mat(0xd08b2c), x - 2.4, -1.7, z); flat(g, part.ref, 4.4, 2.2, x + 1.1, 0.03, z, '#fff', part.value); }
      else if (bat) { box(g, 8, 1.8, 5.4, mat(0xc9ced6), x, -2.5, z); flat(g, part.ref, 6, 2.6, x, -1.58, z, '#20242c', part.value); }
      else { box(g, w, 0.4, 4.6, mat(0x2a6f97), x, -3.1, z); flat(g, part.ref, w - 0.6, 2.4, x, -2.88, z + (back ? -0.6 : 0.6), '#fff', part.value); }
      ls.forEach((l, i) => feed(l, [x + (i - (ls.length - 1) / 2) * 1.2, nine ? 0 : bat ? -1.6 : -2.8, z + (back ? 2 : -2)]));
      item('l:' + part.ref, g, ls.map(l => [l.x, l.y]), part.ref + (part.value ? '  ' + part.value : ''), centre(ls.map(l => [X(l.x), 0, l.y]).concat([[x, 0, z]])));
    }
    const keyOf = s => s.kind === 'part' ? 'p:' + s.ref : s.kind === 'wire' ? 'w:' + L.wires.indexOf(s.wire) : s.kind === 'lead' ? 'l:' + s.ref : null;
    return { items, pick, sprite, keyOf, tags };
  }

  // ---------- the screen ----------
  function open(root, P) {
    const $ = q => root.querySelector(q), esc = P.esc, D = P.design(), h = helpers(P), set = Object.assign({ board: 'auto', seed: 1, skip: {}, step: 0, sig: '', tab: 'build', labels: true, follow: true }, P.settings('bread'));
    root.innerHTML = `<div class="bb-view" id="bbView"><div class="bb-bar"><button data-v="iso">3D</button><button data-v="top">From above</button><button id="bbFollow" title="Turn the view to the holes of every step">Follow</button><button id="bbLabels">Labels</button><button id="bbAll" title="Show the finished circuit">Finished</button></div><div class="bb-msg" id="bbMsg"></div><div class="bb-tip hidden" id="bbTip"></div></div>
      <div class="bb-side"><div class="tabs2" id="bbTabs"></div><div id="bbOut" class="bb-out"></div></div>`;
    const HOME = { th: -Math.PI / 2 - 0.25, ph: 0.75 };
    let L = null, S3 = null, T = null, renderer, scene, camera, raf = 0, dead = false, dirty = true, all = false, mode = 'iso', marks = [], drop = 0, buildId = 0, saveT = null, tipT = 0;
    const cam = { th: HOME.th, ph: HOME.ph, r: 60, x: 15, y: 0, z: 5 }, goal = Object.assign({}, cam);
    const save = () => { clearTimeout(saveT); saveT = setTimeout(() => P.saveSettings('bread', set), 500); };
    const finished = () => set.step >= L.steps.length, step = () => (all || finished() ? null : L.steps[set.step]), current = () => { const s = S3 && step(); return s ? S3.items.get(S3.keyOf(s)) : null; };

    function arrange() {
      $('#bbMsg').textContent = 'Arranging the parts…'; $('#bbMsg').classList.remove('hidden'); const id = ++buildId;
      setTimeout(async () => {
        if (dead || id !== buildId) return;
        try { L = BreadCore.layout(D, h, { board: set.board, seed: set.seed, skip: set.skip }); } catch (e) { console.error(e); L = { ok: false, error: 'The arrangement stopped: ' + (e.message || e), left: [], parts: [] }; }
        if (!L.ok) { clear3d(); $('#bbMsg').textContent = L.error; show(); return; }
        const sig = mark(L); if (set.sig !== sig) { L.moved = !!set.sig && set.step > 0; set.step = 0; set.sig = sig; save(); }
        show();
        try { T = await Pcb3D.loadThree(); if (dead || id !== buildId) return; setup3d(); clear3d(); S3 = buildScene(T, L, scene); $('#bbMsg').classList.add('hidden'); go(set.step, true); }
        catch (e) { console.error(e); if (!dead) $('#bbMsg').textContent = 'The 3D picture could not be drawn (' + (e.message || e) + '). The steps work without it.'; }
      }, 30);
    }

    // ----- 3D -----
    function setup3d() {
      if (renderer) return;
      renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap; renderer.setClearColor(0, 0);
      renderer.domElement.className = 'bb-canvas'; $('#bbView').prepend(renderer.domElement); camera = new T.PerspectiveCamera(35, 1, 1, 900); scene = new T.Scene(); size(); controls(renderer.domElement); loop();
    }
    function clear3d() {
      if (!scene) return;
      for (const o of scene.children.slice()) { scene.remove(o); o.traverse(m => { if (m.geometry) m.geometry.dispose(); for (const x of [].concat(m.material || [])) { if (x.map) x.map.dispose(); x.dispose(); } if (m.shadow && m.shadow.map) m.shadow.map.dispose(); }); }
      S3 = null; marks = []; dirty = true; if (!L || !L.ok) return;
      scene.add(new T.HemisphereLight(0xffffff, 0xb8bcc6, 0.78)); const d = new T.DirectionalLight(0xffffff, 0.42), c = d.shadow.camera, mid = L.x(L.cols) / 2, n = Math.max(30, mid + 8);
      d.position.set(mid - 20, 60, 35); d.target.position.set(mid, 0, 5); d.castShadow = true; d.shadow.mapSize.set(2048, 2048); d.shadow.radius = 4; d.shadow.bias = -0.0006; c.left = -n; c.right = n; c.top = 30; c.bottom = -30; c.far = 260; scene.add(d); scene.add(d.target);
    }
    function size() { const v = $('#bbView'); if (!renderer || !v) return; const w = Math.max(50, v.clientWidth), hh = Math.max(50, v.clientHeight); renderer.setSize(w, hh); camera.aspect = w / hh; camera.updateProjectionMatrix(); dirty = true; }
    const place = k => { camera.position.set(k.x + k.r * Math.sin(k.ph) * Math.cos(k.th), k.y + k.r * Math.cos(k.ph), k.z - k.r * Math.sin(k.ph) * Math.sin(k.th)); camera.up.set(0, 1, 0); camera.lookAt(k.x, k.y, k.z); };
    function loop() {
      if (dead) return; raf = requestAnimationFrame(loop); let move = false;
      for (const k in cam) { const d = goal[k] - cam[k]; if (Math.abs(d) > 0.002) { cam[k] += d * 0.16; move = true; } else cam[k] = goal[k]; }
      const cur = L && L.ok && current(), now = performance.now();
      if (cur) { const t = Math.min(1, (now - drop) / 650), s = 1 + 0.16 * Math.sin(now / 260); cur.position.y = Math.pow(1 - t, 3) * 7; marks.forEach(m => { if (m.userData.ring) m.scale.set(s, s, 1); }); }
      if (move || cur || dirty) { place(cam); renderer.render(scene, camera); dirty = false; }
    }
    const clampR = r => Math.min(260, Math.max(9, r));
    function pan(dx, dy) { const k = cam.r * 0.0011, s = Math.sin(cam.th), c = Math.cos(cam.th); goal.x += (s * dx - c * dy) * k; goal.z += (c * dx + s * dy) * k; cam.x = goal.x; cam.z = goal.z; dirty = true; }
    function controls(el) {
      const ptr = new Map(); let moved = 0, pinch = 0;
      el.addEventListener('contextmenu', e => e.preventDefault());
      el.addEventListener('pointerdown', e => { try { el.setPointerCapture(e.pointerId); } catch (x) { } if (!ptr.size) moved = 0; ptr.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0; });
      el.addEventListener('pointermove', e => {
        const o = ptr.get(e.pointerId); if (!o) { tip(e); return; } const dx = e.clientX - o[0], dy = e.clientY - o[1]; moved += Math.abs(dx) + Math.abs(dy); ptr.set(e.pointerId, [e.clientX, e.clientY]);
        if (ptr.size === 2) { const [a, b] = [...ptr.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) goal.r = clampR(goal.r * pinch / d); pinch = d; pan(dx / 2, dy / 2); }
        else if (e.buttons === 2 || e.buttons === 4 || e.shiftKey) pan(dx, dy);
        else { goal.th = cam.th = goal.th - dx * 0.006; goal.ph = cam.ph = Math.min(1.5, Math.max(0.03, goal.ph - dy * 0.006)); dirty = true; }
      });
      el.addEventListener('pointerup', e => { if (ptr.delete(e.pointerId) && moved < 5 && !ptr.size) clicked(e); }); el.addEventListener('pointercancel', e => ptr.delete(e.pointerId)); el.addEventListener('pointerleave', () => $('#bbTip').classList.add('hidden'));
      el.addEventListener('wheel', e => { e.preventDefault(); goal.r = clampR(goal.r * Math.exp(e.deltaY * 0.0012)); }, { passive: false });
    }
    function hit(e) {
      if (!S3) return null; const r = renderer.domElement.getBoundingClientRect(), ray = new T.Raycaster(); ray.setFromCamera({ x: (e.clientX - r.left) / r.width * 2 - 1, y: -(e.clientY - r.top) / r.height * 2 + 1 }, camera);
      const o = ray.intersectObjects(S3.pick.filter(m => S3.items.get(m.userData.key).visible))[0]; return o ? o.object.userData.key : null;
    }
    function tip(e) {
      const now = performance.now(); if (now - tipT < 60) return; tipT = now; const k = hit(e), t = $('#bbTip'); if (!k) { t.classList.add('hidden'); return; }
      const g = S3.items.get(k), r = $('#bbView').getBoundingClientRect(), q = g.userData.holes; t.textContent = (k[0] === 'w' ? 'Wire, net ' : '') + g.userData.label + ' · ' + q.slice(0, 4).map(v => L.hole(v[0], v[1])).join(', ') + (q.length > 4 ? ' …' : '');
      t.style.left = Math.max(4, Math.min(r.width - 230, e.clientX - r.left + 14)) + 'px'; t.style.top = e.clientY - r.top + 14 + 'px'; t.classList.remove('hidden');
    }
    function clicked(e) { const k = hit(e), i = k ? L.steps.findIndex(s => S3.keyOf(s) === k) : -1; if (i >= 0) { set.tab = 'build'; go(i); } }

    // where the camera goes: the holes of the step, or the whole board
    function aim() {
      if (!camera) return; if (mode === 'top') { goal.th = -Math.PI / 2; goal.ph = 0.012; } else if (goal.ph < 0.02) Object.assign(goal, HOME);
      const g = set.follow ? current() : null, tan = Math.tan(17.5 * Math.PI / 180); goal.y = 0;
      if (!g) { const w = L.x(L.cols), out = L.leads.some(l => l.part.shape === 'off') ? 14 : 0; goal.x = w / 2 - 1; goal.z = 5.5; goal.r = clampR(Math.max((w + 8) / camera.aspect, 24 + out) / 2 / tan * 1.05); return; }
      const xs = g.userData.holes.map(q => L.x(q[0])), zs = g.userData.holes.map(q => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs), lead = step().kind === 'lead' && Math.abs(g.userData.at.z - (z0 + z1) / 2) > 1;
      goal.x = lead ? g.userData.at.x : (x0 + x1) / 2; goal.z = lead ? g.userData.at.z : (z0 + z1) / 2; goal.r = clampR(Math.max(lead ? 58 : 34, Math.max((x1 - x0) / camera.aspect, z1 - z0) * 1.25 / 2 / tan + 14));
    }
    // show what is built so far, light up the part of this step and mark its holes
    function paint() {
      if (!S3) return; marks.forEach(m => scene.remove(m)); marks = []; const now = step();
      L.steps.forEach((s, i) => {
        const g = S3.items.get(S3.keyOf(s)); if (!g) return; g.visible = !now || i <= set.step; g.position.y = 0;
        g.traverse(o => { const m = o.isMesh && o.material; if (!m || !m.emissive) return; if (o.userData.em == null) { o.userData.em = m.emissive.getHex(); o.userData.ei = m.emissiveIntensity; } const lit = s === now; m.emissive.setHex(lit && !o.userData.em ? m.color.getHex() : o.userData.em); m.emissiveIntensity = lit ? 0.3 : o.userData.ei; });
      });
      S3.tags.forEach(t => { t.visible = set.labels; });
      const g = current(); if (g) {
        const hs = g.userData.holes;
        hs.forEach((q, i) => {
          const r = new T.Mesh(new T.RingGeometry(0.42, 0.68, 28), new T.MeshBasicMaterial({ color: 0x14b86a, depthTest: false, transparent: true, side: T.DoubleSide })); r.rotation.x = -Math.PI / 2; r.position.set(L.x(q[0]), 0.05, q[1]); r.renderOrder = 8; r.userData.ring = true; scene.add(r); marks.push(r);
          if (hs.length > 6 && i && i !== hs.length - 1) return;
          const rail = q[1] < 0 || q[1] > 11, c = (q[0] - 1) % L.board.cols + 1, n = S3.sprite(rail ? (q[1] === -4 || q[1] === 14 ? '+ ' : '− ') + c : BreadCore.ROWS[q[1]] + c, { size: 1.05, bg: '#0f8f52' });
          // the label on the side that points away from the other legs
          const o = hs.length > 1 ? hs[i ? 0 : 1] : null, dx = o && o[1] === q[1] ? Math.sign(q[0] - o[0]) * 1.5 : 0, dz = dx ? 0 : (o ? Math.sign(q[1] - o[1]) || 1 : 1) * 1.35; n.position.set(L.x(q[0]) + dx, 0.4, q[1] + dz); scene.add(n); marks.push(n);
        });
      }
      dirty = true;
    }
    function buttons() { $('#bbAll').classList.toggle('on', all); $('#bbFollow').classList.toggle('on', !!set.follow); $('#bbLabels').classList.toggle('on', !!set.labels); root.querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === mode)); }
    function go(i, quiet) { set.step = Math.max(0, Math.min(L.steps.length, i)); all = false; drop = quiet ? 0 : performance.now(); save(); show(); paint(); aim(); buttons(); }

    // ----- the side panel -----
    const TABS = [['build', 'Build'], ['buy', 'Parts to buy'], ['check', 'Check'], ['set', 'Arrange']];
    function show() {
      $('#bbTabs').innerHTML = TABS.map(([id, n]) => `<button data-tab="${id}" class="${set.tab === id ? 'on' : ''}">${n}</button>`).join(''); $('#bbTabs').querySelectorAll('button').forEach(b => b.onclick = () => { set.tab = b.dataset.tab; save(); show(); });
      const o = $('#bbOut'); if (!L) return; if (!L.ok && set.tab !== 'set') { o.innerHTML = `<div class="card">${esc(L.error)}</div>${leftOut()}`; return; }
      ({ build: showBuild, buy: showBuy, check: showCheck, set: showSet }[set.tab] || showBuild)(o);
    }
    const leftOut = () => L.left.length ? `<div class="card"><h3>Not on the breadboard</h3><table class="pt">${L.left.map(x => `<tr><td><b>${esc(x.ref)}</b></td><td>${esc(x.value)}</td><td class="muted">${esc(x.why)}</td></tr>`).join('')}</table></div>` : '';
    const dot = s => s.wire ? `<i style="background:${s.wire.color}"></i>` : '';
    function showBuild(o) {
      const n = L.steps.length, i = set.step, s = L.steps[i]; let g = '', list = '';
      L.steps.forEach((x, k) => { if (x.group !== g) { g = x.group; list += `<div class="bb-group">${esc(g)}</div>`; } list += `<button class="bb-step${k === i ? ' on' : k < i ? ' done' : ''}" data-go="${k}"><span>${k < i ? '✓' : k + 1}</span>${dot(x)}${esc(x.title)}</button>`; });
      o.innerHTML = `${L.check.ok ? '' : `<div class="card bad"><b>This arrangement has a fault.</b> ${esc(L.check.opens.concat(L.check.shorts, L.check.bad)[0])}. Do not build it; choose another one in the Arrange tab.</div>`}${L.moved ? '<div class="warnbox">The holes are different from the last time you built this, because the schematic or the arrangement changed. The steps start again.</div>' : ''}
        <div class="card bb-now"><div class="bb-prog"><span id="bbCount">${s ? `Step ${i + 1} of ${n}` : `All ${n} steps done`}</span><span class="muted">${s ? esc(s.group) : ''}</span></div><div class="bb-line"><span style="width:${Math.round(i / n * 100)}%"></span></div>
        ${s ? `<h2>${dot(s)}${esc(s.title)}</h2>${s.text.map(t => `<p>${esc(t)}</p>`).join('')}` : '<h2>Your circuit is built</h2><p>If it does not work, open the Check tab. It lists the holes that must be connected, to test with a multimeter.</p>'}
        <div class="bb-nav"><button id="bbBack"${i ? '' : ' disabled'}>← Back</button>${s ? `<button id="bbNext" class="primary">${i ? 'Done, next' : 'Start'} →</button>` : '<button id="bbAgain">Start again</button>'}</div></div>
        <div class="bb-list" id="bbList">${list}</div>`;
      $('#bbBack').onclick = () => go(i - 1); if (s) $('#bbNext').onclick = () => { L.moved = false; go(i + 1); }; else $('#bbAgain').onclick = () => go(0);
      o.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(+b.dataset.go)); const on = o.querySelector('.bb-step.on'), li = $('#bbList'); if (on) li.scrollTop = on.offsetTop - li.offsetTop - li.clientHeight / 2 + 20;
    }
    const csv = v => '"' + String(v).replace(/"/g, '""') + '"', file = () => String(D.name || 'design').replace(/[\\/:*?"<>|]+/g, '_');
    function showBuy(o) {
      const rows = BreadCore.shopping(L), smd = L.parts.filter(p => p.kind === 'adapter' || p.kind === 'breakout').map(p => p.ref);
      o.innerHTML = `<div class="card"><h3>What you need</h3>${smd.length ? `<p class="note">Drawn as a small surface-mount chip: ${esc(smd.join(', '))}. Solder the chip on an adapter board, or buy the through-hole version when there is one.</p>` : ''}<table class="pt"><tr><th class="num">Qty</th><th>Part</th><th>For</th></tr>${rows.map(r => `<tr><td class="num">${r.qty}</td><td>${esc(r.what)}</td><td class="muted">${esc(r.refs.join(', '))}</td></tr>`).join('')}</table></div>${leftOut()}<div class="row" style="gap:8px;flex-wrap:wrap"><button id="bbCsv">Save the list (CSV)</button><button id="bbGuide">Save the build guide with pictures</button></div>`;
      $('#bbCsv').onclick = () => P.download(file() + '-breadboard-parts.csv', '\ufeffQty,Part,For\r\n' + rows.map(r => [r.qty, r.what, r.refs.join(' ')].map(csv).join(',')).join('\r\n'), 'text/csv'); $('#bbGuide').onclick = guide;
    }
    function showCheck(o) {
      const at = {}, put = (k, c, y) => { at[k] = at[k] || L.hole(c, y); }; for (const p of L.placed) for (const l of p.legs) if (l.pin.num !== '') put(p.part.ref + '.' + l.pin.num, l.col, l.y); for (const l of L.leads) put(l.part.ref + '.' + l.pin.num, l.x, l.y);
      const nets = Object.entries(D.nets || {}).map(([n, k]) => [n, k.filter(x => at[x])]).filter(x => x[1].length > 1), c = L.check;
      o.innerHTML = `<div class="card${c.ok ? '' : ' bad'}"><h3>Breadboard against schematic</h3><p>${c.ok ? `The connections were worked out again from the metal strips, the wires and the legs. They match the schematic: ${c.pins} pins, no missing connection, no short.` : 'These connections do not match the schematic:'}</p>${c.opens.concat(c.shorts, c.bad).map(x => `<div class="warnbox">${esc(x)}</div>`).join('')}</div>
        ${L.notes.length ? `<div class="card"><h3>Before you build</h3>${L.notes.map(x => `<p>${esc(x)}</p>`).join('')}</div>` : ''}
        <div class="card"><h3>Test with a multimeter</h3><p class="note">Power off, beep mode. All holes in one row of this table must beep with each other. Two different rows must not beep, except through a coil or a very small resistor.</p><table class="pt"><tr><th>Net</th><th>Holes</th></tr>${nets.map(([n, k]) => `<tr><td><b>${esc(n)}</b></td><td>${k.map(x => `${esc(at[x])} <span class="muted">${esc(x)}</span>`).join(', ')}</td></tr>`).join('')}</table></div>`;
      testCards(o);
    }
    // the test of the real board: a sketch for the microcontroller, and a photo for the AI
    const fwInfo = () => { try { return typeof Firmware !== 'undefined' ? Firmware.info() : null; } catch (e) { return null; } };
    let photo = null, photoRes = null, photoBusy = null;
    function testCards(o) {
      const X = BreadCheck.tests(D, h, L, fwInfo()), box = document.createElement('div'), upTo = finished() ? null : set.step;
      box.innerHTML = `<div class="card"><h3>Test with the microcontroller</h3>${X.error ? `<p class="note">${esc(X.error)}</p>` : `<p class="note">A small program for ${esc(X.mcu.name || X.mcu.ref)} tries every part it can reach and prints PASS or FAIL. Measure the supplies first: ${X.rails.map(r => `${esc(r.net)} ${r.volts} V`).join(', ') || 'none known'}.</p>
        ${X.list.length ? `<table class="pt"><tr><th>Net</th><th>Test</th></tr>${X.list.map(t => `<tr><td><b>${esc(t.net)}</b></td><td>${esc(t.text)}</td></tr>`).join('')}</table>` : '<p>No pin of the microcontroller goes to a part this test knows (LED, button, buzzer, transistor, I2C chip, or a voltage).</p>'}
        ${X.left.length ? `<details style="margin-top:6px"><summary class="small muted">${X.left.length} not tested</summary>${X.left.map(t => `<p class="small"><b>${esc(t.net)}</b>: ${esc(t.why)}</p>`).join('')}</details>` : ''}${X.list.length ? '<div class="row" style="gap:8px;margin-top:8px"><button class="primary" id="bbSketch">Download the test program (.ino)</button></div>' : ''}`}</div>
        <div class="card"><h3>Check with the camera</h3><p class="note">Take a sharp photo straight from above, with the column numbers visible. The AI model you have selected compares it with the drawing of ${upTo == null ? 'the finished board' : `the board up to step ${upTo}`}. It can miss mistakes: test with a multimeter before you switch on.</p>
        <div class="row" style="gap:8px;flex-wrap:wrap"><button id="bbPhoto">${photo ? 'Take another photo' : 'Take or choose a photo'}</button>${photo ? `<button class="primary" id="bbAsk">${photoBusy ? 'Stop' : 'Compare with the drawing'}</button>` : ''}<input type="file" id="bbPhotoFile" accept="image/*" capture="environment" hidden></div>
        ${photo ? `<img src="${photo}" alt="Your photo" style="max-width:100%;max-height:220px;border-radius:8px;margin-top:8px">` : ''}<div id="bbPhotoOut">${photoBusy ? '<p class="note">Looking at the photo…</p>' : photoHtml()}</div></div>`;
      o.prepend(box);
      if ($('#bbSketch')) $('#bbSketch').onclick = () => P.download(file().replace(/[^\w-]/g, '_') + '_test.ino', BreadCheck.sketch(X, D), 'text/plain');
      $('#bbPhoto').onclick = () => $('#bbPhotoFile').click(); $('#bbPhotoFile').onchange = e => { const x = e.target.files[0]; if (x) loadPhoto(x).then(() => show()).catch(() => P.toast('This picture could not be read.')); };
      if ($('#bbAsk')) $('#bbAsk').onclick = askPhoto; box.querySelectorAll('[data-step]').forEach(b => b.onclick = () => { set.tab = 'build'; go(+b.dataset.step - 1); });
    }
    function photoHtml() {
      const r = photoRes; if (!r) return ''; if (r.error) return `<div class="warnbox">${esc(r.error)}</div>`; if (!r.usable) return `<div class="warnbox">The photo cannot be used: ${esc(r.reason || 'the board is not clear enough')}.</div>`;
      return `<p style="margin-top:8px"><b>${r.problems.length ? `${r.problems.length} possible mistake${r.problems.length > 1 ? 's' : ''}` : 'No mistake seen'}</b>. ${r.found.length} of ${r.total} parts and wires were seen in the right place${r.unclear.length ? `, ${r.unclear.length} could not be judged` : ''}.</p>${r.problems.map(p => `<div class="warnbox"><b>${esc(p.title)}</b>${p.kind ? ` (${esc(p.kind)})` : ''}: ${esc(p.seen)} <span class="muted">Certainty: ${p.sure}.</span>${p.step ? ` <button data-step="${p.step}">Show step ${p.step}</button>` : ''}</div>`).join('')}
        ${r.unclear.length ? `<details><summary class="small muted">Look at these yourself</summary>${r.unclear.map(n => `<button class="bb-step" data-step="${n}"><span>${n}</span>${esc(L.steps[n - 1].title)}</button>`).join('')}</details>` : ''}`;
    }
    // the photo, at most 1800 pixels wide: enough to read the holes, small enough to send
    async function loadPhoto(blob) { const im = await createImageBitmap(blob, { imageOrientation: 'from-image' }), k = Math.min(1, 1800 / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); photo = c.toDataURL('image/jpeg', 0.9); photoRes = null; }
    // the board from above, with everything up to a step (null: all of it)
    function picture(upTo) {
      const keep = [set.step, all, mode, set.follow, set.labels], g0 = Object.assign({}, goal), pr = renderer.getPixelRatio();
      try {
        renderer.setPixelRatio(1); renderer.setSize(2400, 1200, false); camera.aspect = 2; camera.updateProjectionMatrix(); renderer.setClearColor(0xffffff, 1); all = upTo == null; if (upTo != null) set.step = Math.max(0, upTo - 1); mode = 'top'; set.follow = false; set.labels = true; paint();
        marks.forEach(m => { m.visible = false; }); S3.items.forEach(g => { g.position.y = 0; }); aim(); place(goal); renderer.render(scene, camera);
        // cut away the empty border: the board fills the picture
        const c = document.createElement('canvas'); c.width = 2400; c.height = 1200; const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, 2400, 1200); g.drawImage(renderer.domElement, 0, 0, 2400, 1200);
        const d = g.getImageData(0, 0, 2400, 1200).data; let x0 = 2400, y0 = 1200, x1 = 0, y1 = 0; for (let y = 0; y < 1200; y += 4) for (let x = 0; x < 2400; x += 4) { const i = (y * 2400 + x) * 4; if (d[i] + d[i + 1] + d[i + 2] < 700) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } }
        if (x1 <= x0) return c.toDataURL('image/jpeg', 0.9); x0 = Math.max(0, x0 - 24); y0 = Math.max(0, y0 - 24); const w = Math.min(2400, x1 + 24) - x0, h2 = Math.min(1200, y1 + 24) - y0, k = document.createElement('canvas'); k.width = w; k.height = h2; k.getContext('2d').drawImage(c, x0, y0, w, h2, 0, 0, w, h2); return k.toDataURL('image/jpeg', 0.9);
      } finally { [set.step, all, mode, set.follow, set.labels] = keep; Object.assign(goal, g0); renderer.setPixelRatio(pr); renderer.setClearColor(0, 0); size(); paint(); }
    }
    async function askPhoto() {
      if (photoBusy) { photoBusy.abort(); return; } if (!S3) { P.toast('The comparison needs the 3D view'); return; } if (typeof AI === 'undefined' || !AI.modelReady()) { P.toast('Connect an AI model that can read pictures first (AI settings)', 7000); return; }
      const upTo = finished() ? null : set.step; if (upTo === 0) { P.toast('Build at least one step first, or go to the end of the steps'); return; }
      const ctl = photoBusy = new AbortController(), img = (name, u) => ({ kind: 'image', name, mime: 'image/jpeg', data: u.split(',')[1] }); const drawing = picture(upTo); photoRes = null; show();
      try { photoRes = BreadCheck.photoAnswer(await AI.complete(BreadCheck.SYSTEM, BreadCheck.photoPrompt(L, upTo), { files: [img('drawing.jpg', drawing), img('photo.jpg', photo)], json: true, maxTokens: 6000, signal: ctl.signal, timeoutMs: 300000 }), L, upTo); }
      catch (e) { photoRes = ctl.signal.aborted ? null : { error: /image|vision|multimodal/i.test(e.message) ? 'The selected AI model cannot read pictures. Choose one that can.' : e.message }; }
      photoBusy = null; if (!dead) show();
    }
    function showSet(o) {
      o.innerHTML = `<div class="card"><h3>Arrange</h3><div class="field"><label>Breadboard</label><select id="bbBoard"><option value="auto">Smallest that fits</option><option value="half">Half size (30 columns)</option><option value="full">Full size (63 columns)</option></select></div><div class="row" style="gap:8px"><button id="bbSeed">Try another arrangement</button>${set.seed > 1 ? '<button id="bbSeed1">First arrangement</button>' : ''}</div><p class="note">${L.ok ? `${L.count} × ${esc(L.board.name)}, ${L.placed.length} parts, ${L.wires.length} wires. ` : ''}The steps start again when the holes change.</p></div>
        <div class="card"><h3>Parts</h3><p class="note">Untick what you do not need for the test, such as test points.</p><table class="pt">${(D.components || []).map(c => { const q = L.parts.find(p => p.ref === c.ref); return `<tr><td style="width:24px"><input type="checkbox" data-ref="${esc(c.ref)}"${set.skip[c.ref] ? '' : ' checked'} style="width:auto" aria-label="${esc(c.ref)}"></td><td><b>${esc(c.ref)}</b></td><td>${esc(c.value || '')}</td><td class="muted">${esc(q && q.buy || '')}</td></tr>`; }).join('')}</table></div>`;
      $('#bbBoard').value = set.board; $('#bbBoard').onchange = e => { set.board = e.target.value; save(); arrange(); }; $('#bbSeed').onclick = () => { set.seed++; save(); arrange(); }; if ($('#bbSeed1')) $('#bbSeed1').onclick = () => { set.seed = 1; save(); arrange(); };
      o.querySelectorAll('[data-ref]').forEach(b => b.onchange = () => { if (b.checked) delete set.skip[b.dataset.ref]; else set.skip[b.dataset.ref] = true; save(); arrange(); });
    }
    // the steps as one page to print, with a picture for each
    async function guidePage(tell = () => { }) {
      const keep = [set.step, all, mode, set.follow], g0 = Object.assign({}, goal), pr = renderer.getPixelRatio(), pics = []; cancelAnimationFrame(raf);
      try {
        renderer.setPixelRatio(1); renderer.setSize(900, 520, false); camera.aspect = 900 / 520; camera.updateProjectionMatrix(); renderer.setClearColor(0xffffff, 1); all = false; mode = 'iso'; set.follow = true;
        for (let i = 0; i <= L.steps.length; i++) { tell(i); set.step = i; Object.assign(goal, HOME); paint(); aim(); place(goal); renderer.render(scene, camera); pics.push(renderer.domElement.toDataURL('image/jpeg', 0.82)); if (i % 3 === 0) { await new Promise(r => setTimeout(r)); if (dead) return null; } }
      } finally { [set.step, all, mode, set.follow] = keep; Object.assign(goal, g0); if (!dead) { renderer.setPixelRatio(pr); renderer.setClearColor(0, 0); size(); paint(); loop(); } }
      const name = esc(D.name || 'design');
      return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${name}: breadboard build guide</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#1c2027}h1{font-size:24px}h2{font-size:18px;margin:0 0 4px}img{width:100%;border:1px solid #dde1e7;border-radius:8px;margin-top:6px}section{break-inside:avoid;margin:0 0 26px}p{margin:3px 0}td{padding:3px 10px 3px 0;border-bottom:1px solid #e4e7ec}table{margin:6px 0 20px}</style></head><body><h1>${name}: breadboard build guide</h1><img src="${pics[pics.length - 1]}" alt="The finished circuit"><h2 style="margin-top:20px">What you need</h2><table>${BreadCore.shopping(L).map(r => `<tr><td>${r.qty}</td><td>${esc(r.what)}</td><td>${esc(r.refs.join(', '))}</td></tr>`).join('')}</table>${L.notes.length ? `<h2>Before you build</h2>${L.notes.map(x => `<p>${esc(x)}</p>`).join('')}<br>` : ''}${L.steps.map((s, i) => `<section><h2>☐ ${i + 1}. ${esc(s.title)}</h2>${s.text.map(t => `<p>${esc(t)}</p>`).join('')}${S3.keyOf(s) ? `<img src="${pics[i]}" alt="Step ${i + 1}">` : ''}</section>`).join('')}</body></html>`;
    }
    async function guide() {
      if (!S3) { P.toast('The pictures need the 3D view'); return; } const b = $('#bbGuide'), t = b.textContent; b.disabled = true;
      try { const page = await guidePage(i => { b.textContent = `Drawing ${Math.min(i + 1, L.steps.length)} of ${L.steps.length}…`; }); if (page && window.PCBgoAndroid) await P.openPage(file() + '-breadboard-guide.html', () => page); else if (page) P.download(file() + '-breadboard-guide.html', page, 'text/html'); } finally { b.disabled = false; b.textContent = t; }
    }

    root.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { mode = b.dataset.v; if (L && L.ok) { if (mode === 'iso') Object.assign(goal, HOME); aim(); } buttons(); });
    $('#bbFollow').onclick = () => { set.follow = !set.follow; save(); if (L && L.ok) aim(); buttons(); }; $('#bbLabels').onclick = () => { set.labels = !set.labels; save(); paint(); buttons(); }; $('#bbAll').onclick = () => { if (!L || !L.ok) return; all = !all; paint(); aim(); buttons(); };
    const key = e => { if (!L || !L.ok || set.tab !== 'build' || /INPUT|SELECT|TEXTAREA/.test((e.target || {}).tagName || '')) return; const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); go(set.step + d); } };
    document.addEventListener('keydown', key); const ro = new ResizeObserver(size); ro.observe($('#bbView')); buttons(); show(); arrange();
    api.screen = { get layout() { return L; }, get ready() { return !!S3; }, guidePage, go, picture, usePhoto: async b => { await loadPhoto(b); show(); } };
    return () => { dead = true; api.screen = null; cancelAnimationFrame(raf); document.removeEventListener('keydown', key); ro.disconnect(); clearTimeout(saveT); P.saveSettings('bread', set); L = null; if (scene) clear3d(); if (renderer) { renderer.dispose(); if (renderer.forceContextLoss) renderer.forceContextLoss(); } };
  }

  const api = { open, mark, helpers, screen: null };
  if (typeof Pilots !== 'undefined') Pilots.register({ id: 'bread', name: 'BreadPilot', icon: '▦', blurb: 'Build the circuit on a breadboard, step by step', long: 'Turns the schematic into a 3D breadboard: it places the parts, adds the wires, and shows one step at a time which leg goes in which hole. With a shopping list and a multimeter check.', open });
  return api;
})();
if (typeof module !== 'undefined') module.exports = BreadPilot;
