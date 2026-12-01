'use strict';
// 3D preview: the closed box (outside dimensions) with every face textured from the same panel artwork.
// three.js r128 from cdnjs (as pcb3d.js). Drag to turn, wheel to zoom, double-click to reset.
const Pack3D = (() => {
  let ro = null, T = null, renderer = null, scene = null, camera = null, box = null, host = null, raf = 0, cam = { th: -0.65, ph: 0.42, r: 3 }, size = 100, lastKey = '';
  const load = () => window.THREE ? Promise.resolve(window.THREE) : PackExport.load('https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js').then(() => window.THREE);
  function mount(el) {
    host = el;
    return load().then(t => {
      T = t;
      if (!renderer) {
        renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
        renderer.outputEncoding = T.sRGBEncoding;
        scene = new T.Scene();
        camera = new T.PerspectiveCamera(32, 1, 1, 100000);
        scene.add(new T.HemisphereLight(0xffffff, 0x8890a0, 0.75));
        const d = new T.DirectionalLight(0xffffff, 0.65); d.position.set(1, 2.2, 1.6); scene.add(d);
        const d2 = new T.DirectionalLight(0xffffff, 0.25); d2.position.set(-1.5, 0.6, -1); scene.add(d2);
        const c = renderer.domElement; let drag = null;
        c.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY }; c.setPointerCapture(e.pointerId); });
        c.addEventListener('pointermove', e => { if (!drag) return; cam.th -= (e.clientX - drag.x) * 0.008; cam.ph = Math.max(-1.45, Math.min(1.45, cam.ph + (e.clientY - drag.y) * 0.008)); drag = { x: e.clientX, y: e.clientY }; draw(); });
        c.addEventListener('pointerup', () => { drag = null; });
        c.addEventListener('wheel', e => { e.preventDefault(); cam.r = Math.max(1.3, Math.min(8, cam.r * (e.deltaY > 0 ? 1.1 : 0.9))); draw(); }, { passive: false });
        c.addEventListener('dblclick', () => { cam = { th: -0.65, ph: 0.42, r: 3 }; draw(); });
        c.style.touchAction = 'none';
        ro = new ResizeObserver(() => draw());
      }
      ro.disconnect(); ro.observe(el);
      if (renderer.domElement.parentNode !== el) el.appendChild(renderer.domElement);
      return true;
    });
  }
  async function texture(geo, art, res, name) {
    const q = geo.panels.find(p => p.name === name), base = (art && art.base) || '#ddd';
    const px = 6;   // px per mm (≈150 dpi) is plenty on screen
    let cv;
    if (q) cv = await PackArt.raster(PackArt.panelDoc((art.panels || {})[q.name], q.aw, q.ah, res), Math.min(2048, Math.round(q.aw * px)), Math.min(2048, Math.round(q.ah * px)));
    else {   // no printable panel (shipping-box flaps): base colour with the flap seam
      cv = document.createElement('canvas'); cv.width = 256; cv.height = 256; const g = cv.getContext('2d'); g.fillStyle = base; g.fillRect(0, 0, 256, 256);
      if (name === 'top' || name === 'bottom') { g.strokeStyle = '#0004'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, 128); g.lineTo(256, 128); g.stroke(); }
    }
    const t = new T.CanvasTexture(cv); t.encoding = T.sRGBEncoding; t.anisotropy = 4; return t;
  }
  async function show(geo, art, res) {
    if (!renderer) return;
    const key = JSON.stringify([geo.format.id, geo.params, art]);
    if (key === lastKey && box) { draw(); return; }
    lastKey = key;
    const o = geo.outer, faces = ['right', 'left', 'top', 'bottom', 'front', 'back'];   // BoxGeometry face order: +x −x +y −y +z −z
    const mats = await Promise.all(faces.map(async n => new T.MeshStandardMaterial({ map: await texture(geo, art, res, n), roughness: 0.62, metalness: 0 })));
    if (box) { scene.remove(box); box.geometry.dispose(); box.material.forEach(m => { m.map && m.map.dispose(); m.dispose(); }); }
    box = new T.Mesh(new T.BoxGeometry(o.L, o.D, o.W), mats);
    box.position.y = o.D / 2; scene.add(box);
    size = Math.max(o.L, o.W, o.D);
    if (!scene.userData.floor) {
      const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 4, 64, 64, 64); gr.addColorStop(0, 'rgba(0,0,0,0.32)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
      const f = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ map: new T.CanvasTexture(c), transparent: true, depthWrite: false }));
      f.rotation.x = -Math.PI / 2; scene.add(f); scene.userData.floor = f;
    }
    scene.userData.floor.scale.set(o.L * 1.9, o.W * 1.9, 1);
    draw();
  }
  function draw() {
    if (!renderer || !host) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const w = host.clientWidth || 400, h = host.clientHeight || 300;
      renderer.setSize(w, h, false); renderer.domElement.style.width = w + 'px'; renderer.domElement.style.height = h + 'px';
      camera.aspect = w / h; camera.updateProjectionMatrix();
      const r = size * cam.r, cy = (box ? box.position.y : 0);
      camera.position.set(r * Math.cos(cam.ph) * Math.sin(cam.th), cy + r * Math.sin(cam.ph), r * Math.cos(cam.ph) * Math.cos(cam.th));
      camera.lookAt(0, cy, 0);
      renderer.render(scene, camera);
    });
  }
  // renders now (requestAnimationFrame does not run while the page is in the background)
  function snapshot() {
    if (!renderer || !box) return '';
    const w = host.clientWidth || 800, h = host.clientHeight || 600;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    const r = size * cam.r, cy = box.position.y;
    camera.position.set(r * Math.cos(cam.ph) * Math.sin(cam.th), cy + r * Math.sin(cam.ph), r * Math.cos(cam.ph) * Math.cos(cam.th)); camera.lookAt(0, cy, 0);
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  }
  return { mount, show, draw, snapshot };
})();
