'use strict';

// Marks are sent as compact design coordinates alongside the user's chat instruction.
const DesignSketch = (() => {
  const $ = id => document.getElementById(id);
  const ns = 'http://www.w3.org/2000/svg';
  const round = x => +x.toFixed(2);
  const point = p => p.map(round);
  const areaOf = ([a,b]) => [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])];
  const midpoint = ([x0,y0,x1,y1]) => [(x0+x1)/2,(y0+y1)/2];
  let active, stroke, tool = 'circle';
  const marks = [];

  function designKey(view) {
    const S = Model.S;
    return JSON.stringify([Pcb.activePcb(),S.board,S.components.map(c=>[c.ref,c.footprint,c.pcb]),S.lib,
      view === 'enc' ? S.enclosure : [S.nets,S.pcb.traces,S.pcb.vias]]);
  }

  function readFrame(view) {
    const r = $('designSketchInk').getBoundingClientRect();
    const sketch = view === 'enc' ? EncView.sketchFrame() : [Pcb.vp?.cx,Pcb.vp?.cy,Pcb.vp?.s,Pcb.vp?.xDirection,PcbView.ui.active];
    return JSON.stringify([r.left,r.top,r.width,r.height,sketch]);
  }

  const text = message => $('designSketchStatus').textContent = message;
  const hint = view => view === 'pcb' ? 'Choose a part and click its destination, or use numbered marks and say “move the IC from mark 1 to mark 2”.' :
    'Click a surface to place a point. Use Box for a sized area or Circle to mark a feature you want to change.';
  function selectTool(next) {
    tool=next;
    document.querySelectorAll('[data-sketch]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.sketch===next)));
  }

  function draw() {
    const e = $('designSketchInk'), frag = document.createDocumentFragment();
    const colors = {point:'#56e6dd',circle:'#56e6dd',arrow:'#fbd05c',box:'#8cc8ff',pen:'#f799d4'};
    function svg(tag, attrs, parent) {
      const item = document.createElementNS(ns,tag);
      for (const [k,v] of Object.entries(attrs)) item.setAttribute(k,v);
      parent.append(item);
      return item;
    }
    const list = stroke ? [...marks,stroke] : marks;
    list.forEach(({kind,points},i)=>{
      const a=points[0], b=points.at(-1), [x,y,right,bottom]=areaOf([a,b]);
      const ink=colors[kind], g=svg('g',{stroke:ink,fill:'none','stroke-width':2.5,'stroke-linecap':'round','stroke-linejoin':'round'},frag);
      if (kind === 'point') {
        svg('circle',{cx:b[0],cy:b[1],r:6},g);
        svg('path',{d:`M${b[0]-9} ${b[1]}h18 M${b[0]} ${b[1]-9}v18`},g);
      } else if (kind === 'circle') svg('ellipse',{cx:(x+right)/2,cy:(y+bottom)/2,rx:(right-x)/2,ry:(bottom-y)/2},g);
      else if (kind === 'box') svg('rect',{x,y,width:right-x,height:bottom-y,rx:2},g);
      else {
        svg('polyline',{points:points.map(p=>p.join(',')).join(' ')},g);
        if (kind === 'arrow') {
          const r=Math.atan2(b[1]-a[1],b[0]-a[0]), end=d=>[b[0]-11*Math.cos(r+d),b[1]-11*Math.sin(r+d)];
          svg('polyline',{points:[end(-.57),b,end(.57)].map(p=>p.join(',')).join(' ')},g);
        }
      }
      const label = [x+8, Math.max(11,y-11)];
      svg('circle',{cx:label[0],cy:label[1],r:9,fill:'#142231','stroke-width':1.5},g);
      svg('text',{x:label[0],y:label[1],fill:ink,stroke:'none','dominant-baseline':'central','text-anchor':'middle','font-size':11},g).textContent=i+1;
    });
    e.replaceChildren(frag);
    $('sketchUndo').disabled = $('sketchAttach').disabled = marks.length === 0;
  }

  function close() {
    if (!active) return;
    if (active.view === 'enc') EncView.freezeSketch(false);
    for (const id of ['pcbSketch','encSketch']) $(id).setAttribute('aria-pressed','false');
    for (const id of ['designSketchInk','designSketchBar']) $(id).classList.add('hidden');
    active = stroke = null;
    marks.length = 0;
    draw();
  }

  function open(view) {
    const same = active?.view === view;
    close();
    if (same) return;
    if (view === 'pcb' && !Model.S.board.w) { App.toast('Generate or open a PCB before drawing.'); return; }
    if (view === 'enc' && !EncView.sketchFrame()) { App.toast('Wait for the enclosure view to finish building.'); return; }
    if (view === 'pcb' && Pcb3D.ui.on) $('btn3d').click();
    if (view === 'enc') EncView.freezeSketch(true);
    for (const id of ['designSketchInk','designSketchBar']) $(id).classList.remove('hidden');
    $(view === 'pcb' ? 'pcbSketch' : 'encSketch').setAttribute('aria-pressed','true');
    active = {view,design:Model.S,frame:readFrame(view),key:designKey(view)};
    const picker=$('sketchMoveRef');
    $('sketchMoveRow').hidden=view!=='pcb';
    picker.replaceChildren(new Option('Choose reference…',''),...(view==='pcb' ? Pcb.placed().map(c=>new Option(c.ref+' · '+c.value+' · '+(Pcb.isBottom(c)?'bottom':'top'),c.ref)) : []));
    selectTool(view==='enc'?'point':'circle');
    text(hint(view));
  }

  function current() {
    return active && active.design === Model.S && active.key === designKey(active.view) && active.frame === readFrame(active.view);
  }

  function boardDetails(mark, r, previous) {
    const toWorld = p => {
      const q = Pcb.vp.toWorld(p[0]+r.left,p[1]+r.top);
      return point([q.x,q.y]);
    };
    const {kind,points}=mark, path = points.map(toWorld), start=path[0], end=path.at(-1);
    const bounds = kind === 'point' ? [...end,...end] : kind === 'pen' ? [Math.min(...path.map(p=>p[0])),Math.min(...path.map(p=>p[1])),
      Math.max(...path.map(p=>p[0])),Math.max(...path.map(p=>p[1]))] : areaOf([start,end]);
    const center=midpoint(bounds), layer=PcbView.ui.active;
    const side=c=>Pcb.isBottom(c) ? 'bottom' : 'top';
    const visible=Pcb.placed().filter(c=>PcbView.ui.layers[Pcb.isBottom(c) ? 'B' : 'F']?.on);
    const part=c=>({ref:c.ref,type:c.type,side:side(c),center:point([c.pcb.x,c.pcb.y])});
    const order=(a,b,p)=>Number((layer==='B')===Pcb.isBottom(b))-Number((layer==='B')===Pcb.isBottom(a)) ||
      Math.hypot(a.pcb.x-p[0],a.pcb.y-p[1])-Math.hypot(b.pcb.x-p[0],b.pcb.y-p[1]);
    const nearby = p => visible.filter(c=>{
      const [x,y,x1,y1]=Pcb.fpBox(c,.25);
      return p[0]>=x && p[0]<=x1 && p[1]>=y && p[1]<=y1;
    }).sort((a,b)=>order(a,b,p)).slice(0,8).map(part);
    const inside = (x,y) => kind === 'circle' ?
      ((x-center[0])/Math.max(.01,(bounds[2]-bounds[0])/2))**2+((y-center[1])/Math.max(.01,(bounds[3]-bounds[1])/2))**2 <= 1 :
      x>=bounds[0] && x<=bounds[2] && y>=bounds[1] && y<=bounds[3];
    if (kind==='arrow') {
      const from=nearby(start);
      const source=[...previous].reverse().find(m=>m.kind==='circle' && m.parts?.length===1 &&
        start[0]>=m.bounds[0]-.6 && start[0]<=m.bounds[2]+.6 && start[1]>=m.bounds[1]-.6 && start[1]<=m.bounds[3]+.6);
      return {from:start,to:end,to_inside_board:Pcb.inPoly(end[0],end[1],Pcb.boardPoly()),parts:source?.parts || from};
    }
    const parts=kind==='pen' || kind==='point' ? nearby(center) : visible.filter(c=>
      inside(c.pcb.x,c.pcb.y) || Pcb.padsOf(c,null).some(p=>inside(p.x,p.y)))
      .sort((a,b)=>order(a,b,center)).slice(0,8).map(part);
    const nets=new Set();
    const sampled = path.filter((_,i)=>i===path.length-1 || i % Math.max(1,Math.ceil(path.length/13))===0);
    const probes = [...sampled,center];
    for (const t of Model.S.pcb.traces) {
      if (t.layer !== layer || !t.net) continue;
      if (t.pts.some(p=>inside(...p)) || t.pts.slice(1).some((b,i)=>probes.some(p=>Pcb.geom.ptSeg(p,t.pts[i],b)<=t.w/2+.35))) nets.add(t.net);
      if (nets.size>=8) break;
    }
    return {center:point(center),bounds,parts:parts.length ? parts : nearby(center),center_parts:nearby(center),nearby_trace_nets:[...nets],
      ...(kind==='pen' ? {path:sampled}: {})};
  }

  function enclosureDetails({kind,points}, r) {
    const a=points[0], b=points.at(-1);
    const box=kind==='point' ? [...b,...b] : kind==='pen' ? [Math.min(...points.map(p=>p[0])),Math.min(...points.map(p=>p[1])),
      Math.max(...points.map(p=>p[0])),Math.max(...points.map(p=>p[1]))] : areaOf([a,b]);
    const hit=p=>EncView.sketchSurface(p[0]+r.left,p[1]+r.top,[box[0]+r.left,box[1]+r.top,box[2]+r.left,box[3]+r.top]);
    if (kind==='arrow') return {from:hit(a),to:hit(b)};
    return {surface:hit(midpoint(box))};
  }

  const numberWords=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
  function moveRequest(message) {
    const command=message.trim().replace(/^(?:(?:please\s+)?work on\s+(?:the\s+)?)?pcb only\s*[,.:;–—-]\s*/i,'');
    const pattern=/^(?:please\s+)?move(?:\s+(?:the\s+)?([A-Z]+\d+|IC|chip|component|part|footprint))?(?:\s+from\s+(?:(?:mark(?:er)?|place|point|position)\s*)?#?\s*([a-z]+|\d+))?\s+to\s+(?:(?:mark(?:er)?|place|point|position)\s*)?#?\s*([a-z]+|\d+)[.!]?$/i;
    const m=pattern.exec(command);
    if (!m || (!m[1] && !m[2])) return null;
    const number=s=>/^\d+$/.test(s) ? +s : numberWords.indexOf(s.toLowerCase());
    const source=m[2] ? number(m[2]) : null, destination=number(m[3]);
    if (destination<1 || (source!==null && source<1)) return null;
    return {name:m[1]||'',source,destination};
  }
  function resolveMove({name,source:from,destination:to},files) {
    const drawing=files.find(f=>f.sketchView==='pcb' && f.sketchMarks?.length);
    if (!drawing) throw new Error('Open PCB → Draw for AI, mark the locations, then send this move with the PCB drawing.');
    const marks=drawing.sketchMarks, dest=marks[to-1];
    if (!dest) throw new Error('There is no destination mark '+to+' in this drawing.');
    const source=from===null ? null : marks[from-1];
    if (from!==null && !source) throw new Error('There is no source mark '+from+' in this drawing.');
    const exact=/^[A-Z]+\d+$/i.test(name), ic=/^(ic|chip)$/i.test(name);
    const matches=p=>exact ? p.ref.toLowerCase()===name.toLowerCase() : !ic || /^U\d+/i.test(p.ref) || ['ic','opamp','regulator'].includes(p.type);
    const candidates=(source?.parts||[]).filter(matches), center=(source?.center_parts||[]).filter(matches);
    const part=source ? (center.length===1 ? center[0] : candidates.length===1 ? candidates[0] : null) : exact && Model.comp(name);
    if (!part) {
      if (!source) throw new Error('Name the part to move, for example “Move U1 to mark 2”.');
      if (!candidates.length && !center.length) throw new Error('The source mark does not identify that part. Try “Move U1 to mark 2” with the correct reference.');
      throw new Error('The source mark touches multiple parts ('+[...new Set([...center,...candidates].map(p=>p.ref))].join(', ')+'). Name the reference, for example “Move U1 to mark 2”.');
    }
    const [x,y]=dest.to || dest.center || [];
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('The destination mark has no PCB position. Draw it again.');
    return {ref:part.ref,x,y};
  }

  function applyMove({ref,x,y}) {
    return Model.mutate(()=>{
      const c=Model.comp(ref);
      if (!c?.pcb || !Pcb.onActivePcb(c)) throw new Error(ref+' is not placed on this PCB.');
      if (c.pcb.locked) throw new Error(ref+' is locked. Unlock it before moving it.');
      const result=Pcb.placeFootprint(ref,{x,y});
      const problem=Pcb.checkPlacement([ref]).find(p=>p.type!=='overlap' || !p.pads_clear);
      if (problem) throw new Error(problem.msg+'. Mark a clear location and try again.');
      Pcb.stockCheck();
      return result;
    });
  }

  function attach(quiet = false) {
    if (!marks.length) return false;
    if (!current()) { text('The view changed. Close drawing mode and draw the marks again.'); return false; }
    const {view,key,design}=active, r=$('designSketchInk').getBoundingClientRect(), list=[];
    for (const m of marks) {
      const details=view==='pcb' ? boardDetails(m,r,list) : enclosureDetails(m,r);
      list.push({mark:list.length+1,kind:m.kind,...details});
    }
    if (view==='enc' && !list.some(m=>m.surface || m.from || m.to)) {
      text('The drawing did not hit a printed surface. Mark the visible surface and try again.');
      return false;
    }
    const header=view==='pcb' ? 'PCB, millimetres from top-left, Y down. Active copper layer: '+PcbView.ui.active :
      'Enclosure, '+Enclosure.mode()+' mode. Millimetres in the model frame, Z up. A surface point is on the pictured printed part. Its normal gives the direction a perpendicular hole would follow. “cutout” contains exact positional arguments for add_enclosure_cutout in Box mode. “shape_index” identifies an editable custom design shape (zero-based).';
    const instructions=view==='pcb' ?
      'For “from mark A to mark B”, identify the part using A and use the center of B (or the tip if B is an arrow). Only follow another arrow if the user refers to it. Use place_footprint with the exact ref, x and y; omit side and rot to preserve them. Ask when the target is outside the board or the part is ambiguous. For a new part, add it to the schematic and update the PCB first.' :
      'Use the marked surface that corresponds to the user’s instruction. For a Box cutout, pass its cutout arguments plus the requested shape, width and height. For a round Custom 3D hole, use cut_enclosure_hole_at with the marked part as target, its point and normal, and the requested diameter and depth. To remove a design shape, use remove_enclosure_shape with shape_index and shape_name. Patch the saved script only for a scripted feature. A surface span is approximate. Use dimensions in the instruction or use the span if asked to use the drawn size. Ask if the mark or needed dimensions are unclear.';
    const ref=$('sketchMoveRef').value, dest=view==='pcb' && ref ? list.findLast(m=>m.kind==='point') : null;
    if (view==='pcb' && ref && !dest && !quiet) { text('Click Point and mark the destination for '+ref+'.'); return false; }
    App.attachSketch({kind:'text',name:(view==='pcb'?'PCB':'Enclosure')+' drawing ('+list.length+')',
      sketchView:view,sketchMarks:view==='pcb' ? list : undefined,
      sketchGuard:()=>Model.S===design && designKey(view)===key,
      text:header+'\n'+instructions+'\nOnly make edits requested in the user’s message. Marks by themselves are context.\n'+JSON.stringify(list)},
      dest && !quiet ? 'Move '+ref+' to mark '+dest.mark+'.' : '');
    close();
    if (!quiet) App.toast('Drawing attached. Tell the copilot what to change.');
    return true;
  }

  function init() {
    const ink=$('designSketchInk');
    $('pcbSketch').onclick=()=>open('pcb');
    $('encSketch').onclick=()=>open('enc');
    $('sketchClose').onclick=close;
    $('sketchUndo').onclick=()=>{marks.pop();draw();text(hint(active.view));};
    $('sketchAttach').onclick=()=>attach();
    document.querySelectorAll('[data-sketch]').forEach(b=>b.onclick=()=>selectTool(b.dataset.sketch));
    $('sketchMoveRef').onchange=e=>{ if (e.target.value) { selectTool('point'); text('Click the destination for '+e.target.value+', then attach the mark.'); } };
    const coordinate=e=>{
      const r=ink.getBoundingClientRect();
      return [e.clientX-r.left,e.clientY-r.top];
    };
    ink.addEventListener('wheel',e=>e.preventDefault(),{passive:false});
    ink.addEventListener('contextmenu',e=>e.preventDefault());
    ink.onpointerdown=e=>{
      if (!active || stroke || e.button!==0) return;
      if (!current()) { text('The view changed. Reopen drawing mode to make new marks.'); return; }
      if (marks.length>=12) { text('Attach these 12 marks before drawing more.'); return; }
      e.preventDefault();
      stroke={kind:tool,pointer:e.pointerId,points:[coordinate(e),coordinate(e)]};
      ink.setPointerCapture(e.pointerId);
      draw();
    };
    ink.onpointermove=e=>{
      if (stroke?.pointer!==e.pointerId) return;
      const p=coordinate(e), q=stroke.points.at(-1);
      if (stroke.kind==='pen' && Math.hypot(p[0]-q[0],p[1]-q[1])>=2 && stroke.points.length<256) stroke.points.push(p);
      else stroke.points[stroke.points.length-1]=p;
      draw();
    };
    ink.onpointerup=e=>{
      if (stroke?.pointer!==e.pointerId) return;
      stroke.points[stroke.points.length-1]=coordinate(e);
      if (stroke.kind==='point' || stroke.points.some(p=>Math.hypot(p[0]-stroke.points[0][0],p[1]-stroke.points[0][1])>=5)) marks.push(stroke);
      stroke=null;
      draw();
      text(marks.length ? marks.length+' '+(marks.length===1?'mark':'marks')+' ready to attach.' : hint(active.view));
    };
    ink.onpointercancel=()=>{stroke=null;draw();};
    document.addEventListener('keydown',e=>{
      if (active && e.key==='Escape') { e.stopImmediatePropagation();e.preventDefault();close(); }
    },true);
    Model.subscribe(kind=>{ if (kind==='load') close(); });
  }

  window.addEventListener('DOMContentLoaded',init);
  return {close,moveRequest,resolveMove,applyMove,attachPendingPcb:()=>active?.view==='pcb' && marks.length ? attach(true) : undefined,
    viewChanged: view=>{if (active?.view!==view) close();}};
})();
