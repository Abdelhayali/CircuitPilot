'use strict';

const PcbBlanks = (() => {
  const $ = id => document.getElementById(id);
  const presets = {
    small:[30,24], compact:[40,30], medium:[50,35], large:[70,45],
    ic:[80,55,40,26], wide:[95,45,32,20]
  };
  const libraryKey = 'cp.pcbBlanks.v1';
  const gap = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
  const activeParts = () => Model.S.components.filter(c=>Pcb.onActivePcb(c));
  const throughHole = c => Lib.footprint(c.footprint)?.pads.filter(p=>p.drill) || [];
  const headerName = {usb4:'1 × 4 / USB-C breakout', '1x8':'1 × 8', '2x6':'2 × 6'};
  const storedPattern = b => b?.headerPattern || (b?.port?'usb4':'');

  function template(size,pattern) {
    const [w,h,cw,ch] = presets[size];
    const clear = cw ? {x:(w-cw)/2,y:(h-ch)/2,w:cw,h:ch} : null;
    const blank = geometry(w,h,1.6,3,3,3,pattern);
    blank.sites = gridSites(blank,5,clear);
    const hCode=blank.headerPattern==='usb4' ? '-USB4' : blank.headerPattern ? '-H'+blank.headerPattern : '';
    return {...blank,preset:size,clear,id:'PB-'+w+'x'+h+(cw?'-IC':'')+hCode+'-R1'};
  }

  function geometry(w,h,thickness,ix,iy,diameter,pattern) {
    const headerPattern=pattern===true?'usb4':pattern;
    const holes = [{x:ix,y:h-iy,d:diameter},{x:w-ix,y:h-iy,d:diameter}];
    const port = headerPattern ? {x:w-(headerPattern==='usb4'?4:6.5),y:h/2,rot:0} : null;
    const rows=headerPattern==='2x6'?6:headerPattern==='1x8'?8:4;
    const header = !port ? [] : Array.from({length:rows*(headerPattern==='2x6'?2:1)},(_,i)=>({
      pin:String(i+1),x:+(port.x-(i>=rows?2.54:0)).toFixed(3),y:+(port.y+(i%rows-(rows-1)/2)*2.54).toFixed(3),d:1.7,drill:1
    }));
    return {version:1,w,h,thickness,copperInset:.35,header,port,holes,headerPattern:headerPattern||''};
  }

  function gridSites(blank,pitch,clear) {
    const {w,h,holes,header}=blank, sites=[];
    for(let j=0;4+j*pitch<=h-4;j++) for(let i=0;4+i*pitch<=w-4;i++) {
      const x=+(4+i*pitch).toFixed(3), y=+(4+j*pitch).toFixed(3), large=(i+j)%2===1;
      const p={x,y,d:large?1.3:.9,drill:large?.65:.4};
      if (holes.some(q=>gap(q,p)<q.d/2+p.d/2+.65) || header.some(q=>gap(q,p)<q.d/2+p.d/2+.8)) continue;
      if (clear && Math.hypot(Math.max(0,clear.x-x,x-clear.x-clear.w),Math.max(0,clear.y-y,y-clear.y-clear.h))<p.d/2+.5) continue;
      sites.push(p);
    }
    return sites;
  }

  function blankInputs(input) {
    const read=(value,min,max,label)=>{
      const n=+value;
      if (!Number.isFinite(n) || n<min || n>max) throw new Error(label+' must be '+min+'–'+max+' mm.');
      return +n.toFixed(3);
    };
    const w=read(input.w,18,100,'Width'), h=read(input.h,18,80,'Height');
    const t=read(input.thickness,.6,3.2,'Thickness'), d=read(input.hole,1.5,4,'Registration hole diameter');
    const x=read(input.insetX,d/2+.8,w/2-d/2-.8,'Registration inset from left and right');
    const y=read(input.insetY,d/2+.8,h-d/2-.8,'Registration inset from bottom');
    const blank=geometry(w,h,t,x,y,d,input.headerPattern||input.usb||'');
    if (blank.header.some(p=>Math.min(p.y,h-p.y)<p.d/2+.7)) throw new Error('Increase the height for this plated header.');
    if (blank.header.some(p=>blank.holes.some(q=>gap(p,q)<(p.d+q.d)/2+.8))) throw new Error('Move the registration holes away from the plated header.');
    return blank;
  }

  function readSites(value,blank) {
    const lines=String(value||'').split(/\r?\n/).filter(line=>line.trim());
    if (lines.length>500) throw new Error('Enter at most 500 plated holes.');
    const sites=[];
    for (const [i,line] of lines.entries()) {
      const numbers=line.trim().split(/[\s,]+/).map(Number);
      if (numbers.length!==4 || numbers.some(n=>!Number.isFinite(n))) throw new Error('Via row '+(i+1)+' needs X, Y, pad diameter and drill diameter.');
      const [x,y,d,drill]=numbers.map(n=>+n.toFixed(3));
      if (drill<.4 || drill>1.25 || d<.9 || d>2.5 || (d-drill)/2<.17-1e-6) throw new Error('Via row '+(i+1)+' needs a 0.40–1.25 mm drill, a 0.90–2.50 mm pad and at least 0.17 mm of copper around the drill.');
      if (Math.min(x,y,blank.w-x,blank.h-y)<d/2+.7) throw new Error('Via row '+(i+1)+' is outside the board or too close to the edge.');
      const p={x,y,d,drill};
      if ([...blank.holes,...blank.header,...sites].some(q=>gap(p,q)<(p.d+q.d)/2+.45-1e-6)) throw new Error('Via row '+(i+1)+' is too close to another hole.');
      sites.push(p);
    }
    return sites;
  }

  function customTemplate(input) {
    const name=String(input.name||'').trim().slice(0,48);
    if (!name) throw new Error('Enter a template name.');
    const blank=blankInputs(input), sites=readSites(input.sites,blank);
    if (!sites.length && !blank.header.length) throw new Error('Add at least one plated hole.');
    const design={...blank,sites};
    let hash=2166136261;
    for (const ch of JSON.stringify(design)) hash=Math.imul(hash^ch.charCodeAt(0),16777619);
    return {...design,name,id:'PB-CUSTOM-'+(hash>>>0).toString(16).toUpperCase()};
  }

  function insertFootprint(input,c) {
    const blank=blankInputs(input), sites=readSites(input.sites,blank), obstacles=[...blank.holes,...blank.header,...sites];
    const raw=throughHole(c), points=[[blank.w/2,blank.h/2]];
    for (let x=3;x<blank.w-2;x+=2) for (let y=3;y<blank.h-2;y+=2) points.push([x,y]);
    points.sort((a,b)=>Math.hypot(a[0]-blank.w/2,a[1]-blank.h/2)-Math.hypot(b[0]-blank.w/2,b[1]-blank.h/2));
    if (!raw.length || raw.some(p=>p.slot || p.drill>1.25 || p.drill<.4)) throw new Error('This footprint needs drills outside the custom blank limits of 0.40–1.25 mm round holes.');
    for (const [x,y] of points) {
      const footprint={...c,pcb:{x,y,rot:0}}, box=Pcb.fpBox(footprint);
      if (box[0]<.7 || box[1]<.7 || box[2]>blank.w-.7 || box[3]>blank.h-.7) continue;
      const holes=raw.map(p=>({x:+(p.x+x).toFixed(3),y:+(p.y+y).toFixed(3),d:+Math.min(p.w,p.h).toFixed(3),drill:p.drill}));
      if (holes.some(p=>obstacles.some(q=>gap(p,q)<(p.d+q.d)/2+.45))) continue;
      const list=[...sites,...holes].map(p=>[p.x,p.y,p.d,p.drill].join(', ')).join('\n');
      readSites(list,blank);
      return list;
    }
    throw new Error('No space for '+c.ref+'’s holes. Choose a larger template or insert its footprint before filling the surrounding via grid.');
  }

  // A new factory blank can put plated holes anywhere its parts and registration holes fit.
  function fitProjectDrills(blank,parts) {
    const list=parts.filter(c=>throughHole(c).length);
    if (!list.length) return {stock:blank,plan:null};
    const fixed=[...blank.holes,...blank.header], sortBySize=(a,b)=>{
      const area=c=>{const p=Lib.footprint(c.footprint).box;return (p[2]-p[0])*(p[3]-p[1]);};
      return area(b)-area(a);
    };
    const hits=(a,b)=>a[0]<b[2] && b[0]<a[2] && a[1]<b[3] && b[1]<a[3];
    function reserve(c,pcb,placed) {
      const at={...c,pcb}, box=Pcb.fpBox(at), pads=Pcb.padsOf(at,null);
      if (box[0]<.7 || box[1]<.7 || box[2]>blank.w-.7 || box[3]>blank.h-.7 || placed.some(p=>hits(box,p.box))) return null;
      if (fixed.some(p=>hits(box,[p.x-p.d/2-.45,p.y-p.d/2-.45,p.x+p.d/2+.45,p.y+p.d/2+.45]))) return null;
      const drilled=pads.filter(p=>p.drill);
      if (drilled.some(p=>!(p.drill>0) || p.slot)) throw new Error(c.ref+' requires a slotted hole. PCB Blanks supports round plated holes.');
      const holes=drilled.map(p=>({x:+p.x.toFixed(3),y:+p.y.toFixed(3),d:Math.min(p.w,p.h),drill:p.drill,pin:String(p.num)}));
      return {c,pcb,box,holes,pads};
    }
    let placed=[];
    if (list.every(c=>c.pcb)) {
      const boxes=list.map(c=>Pcb.fpBox(c)), dx=(blank.w-Math.min(...boxes.map(b=>b[0]))-Math.max(...boxes.map(b=>b[2])))/2;
      const dy=(blank.h-Math.min(...boxes.map(b=>b[1]))-Math.max(...boxes.map(b=>b[3])))/2;
      for (const c of list) {
        const p=reserve(c,{...c.pcb,x:+(c.pcb.x+dx).toFixed(3),y:+(c.pcb.y+dy).toFixed(3),locked:true},placed);
        if (!p) { placed=[]; break; }
        placed.push(p);
      }
    }
    if (!placed.length) {
      const center=[blank.w/2,blank.h/2], points=[center];
      for (let x=2;x<blank.w-1;x++) for (let y=2;y<blank.h-1;y++) points.push([x,y]);
      const distance=([x,y])=>Math.hypot(x-center[0],y-center[1]);
      points.sort((a,b)=>distance(a)-distance(b));
      for (const c of [...list].sort(sortBySize)) {
        let found;
        for (const [x,y] of points) {
          for (const rot of new Set([c.pcb?.rot||0,0,90,180,270])) {
            found=reserve(c,{x,y,rot,side:c.pcb?.side||'F',locked:true},placed);
            if (found) break;
          }
          if (found) break;
        }
        if (!found) throw new Error(c.ref+' does not fit with the other through-hole parts. Choose a larger blank.');
        placed.push(found);
      }
    }
    const pads=placed.flatMap(p=>p.pads), holes=placed.flatMap(p=>p.holes);
    const sites=blank.sites.filter(v=>!pads.some(p=>gap(v,p)<v.d/2+Math.hypot(p.w,p.h)/2+.45));
    let hash=2166136261;
    for (const ch of JSON.stringify(holes)) hash=Math.imul(hash^ch.charCodeAt(0),16777619);
    const stock={...blank,id:blank.id+'-FIT-'+(hash>>>0).toString(16).toUpperCase(),sites,header:[...blank.header,...holes],fitted:true};
    return {stock,plan:new Map(placed.map(p=>[p.c,p.pcb]))};
  }

  function fabFiles(b) {
    const xy=p=>'X'+Math.round(p.x*1e6)+'Y'+Math.round((b.h-p.y)*1e6);
    const rectangle=(e=0)=>[{x:e,y:e},{x:b.w-e,y:e},{x:b.w-e,y:b.h-e},{x:e,y:b.h-e},{x:e,y:e}];
    const line=ps=>ps.map((p,i)=>xy(p)+(i?'D01*':'D02*'));
    const gerber=(fn,body,apertures=[])=>['G04 CircuitPilot PCB Blank '+b.id+'*','%TF.FileFunction,'+fn+'*%',
      '%FSLAX46Y46*%','%MOMM*%','%LPD*%','%ADD10C,0.100000*%',...apertures,'G01*','D10*',...body,'M02*'].join('\n')+'\n';
    const region=e=>['G36*',...line(rectangle(e)),'G37*'];
    const copper=fn=>{
      const aps=b.holes.map((p,i)=>'%ADD'+(11+i)+'C,'+(p.d+2*b.copperInset).toFixed(6)+'*%');
      const remove=b.holes.flatMap((p,i)=>['D'+(11+i)+'*',xy(p)+'D03*']);
      return gerber(fn,[...region(b.copperInset),'%LPC*%',...remove,'%LPD*%'],aps);
    };
    const drills=(holes,kind)=>{
      const d=[...new Set(holes.map(h=>h.drill||h.d))].sort((a,b)=>a-b);
      const tools=d.map((n,i)=>'T'+(i+1)+'C'+n.toFixed(3));
      const hits=d.flatMap((n,i)=>['T'+(i+1),...holes.filter(p=>(p.drill||p.d)===n).map(p=>'X'+p.x.toFixed(3)+'Y'+(b.h-p.y).toFixed(3))]);
      return ['M48',';TYPE='+kind,'METRIC,TZ',...tools,'%','G90','G05',...hits,'M30',''].join('\n');
    };
    return {
      'board-F_Cu.gtl':copper('Copper,L1,Top'), 'board-B_Cu.gbl':copper('Copper,L2,Bot'),
      'board-F_Mask.gts':gerber('Soldermask,Top',region(0)), 'board-B_Mask.gbs':gerber('Soldermask,Bot',region(0)),
      'board-Edge_Cuts.gm1':gerber('Profile,NP',line(rectangle())),
      'board-PTH.drl':drills([...b.sites,...b.header],'PLATED'),
      'board-NPTH.drl':drills(b.holes,'NON_PLATED')
    };
  }

  function drillPlacement(blank,parts) {
    const available=[...blank.header,...(blank.id.startsWith('PB-CUSTOM-')?blank.sites:[])], claimed=new Set(), plan=new Map();
    for (const c of parts.slice().sort((a,b)=>throughHole(b).length-throughHole(a).length)) {
      const raw=throughHole(c);
      if (!raw.length) continue;
      let found;
      const side=c.pcb?.side==='B'?'B':'F', origins=c.pcb ? available.slice().sort((a,b)=>gap(a,c.pcb)-gap(b,c.pcb)) : available;
      if (c.pcb) {
        const pads=Pcb.padsOf(c,null).filter(p=>p.drill);
        const matches=pads.map(p=>available.find(q=>!claimed.has(q) && gap(p,q)<.005 && Math.abs(p.drill-q.drill)<.005 && Math.min(p.w,p.h)>=q.d-.005));
        if (matches.every(Boolean) && new Set(matches).size===matches.length) found={candidate:c,hits:matches};
      }
      for (const rot of new Set([c.pcb?.rot||0,0,90,180,270])) {
        if (found) break;
        const local=raw.map(p=>({...p,xy:Lib.rot(side==='B'?-p.x:p.x,p.y,rot)}));
        for (const origin of origins) {
          if (claimed.has(origin)) continue;
          const x=origin.x-local[0].xy[0], y=origin.y-local[0].xy[1];
          const candidate={...c,pcb:{x,y,rot,side,locked:true}}, box=Pcb.fpBox(candidate);
          if (box[0]<0 || box[1]<0 || box[2]>blank.w || box[3]>blank.h) continue;
          const pads=Pcb.padsOf(candidate,null).filter(p=>p.drill);
          const hits=pads.map(p=>available.find(q=>!claimed.has(q) && gap(p,q)<.005 && Math.abs(p.drill-q.drill)<.005 && Math.min(p.w,p.h)>=q.d-.005));
          if (hits.length && hits.every(Boolean) && new Set(hits).size===hits.length) { found={candidate,hits}; break; }
        }
        if (found) break;
      }
      if (!found) throw new Error(`${c.ref} (${c.footprint}) needs ${raw.length} matching plated holes. Try a compatible plated header, or use Add custom template → Insert footprint drills for a new factory blank.`);
      found.hits.forEach(q=>claimed.add(q));
      plan.set(c,{...found.candidate.pcb,locked:true});
    }
    const consumed=blank.sites.filter(p=>claimed.has(p));
    const stock=consumed.length ? {...blank,sites:blank.sites.filter(p=>!claimed.has(p)),
      header:[...blank.header,...consumed.map((p,i)=>({...p,pin:'P'+(i+1)}))]} : blank;
    return {stock,plan};
  }

  function apply(blank,prepared) {
    return Model.mutate(()=>{
      const S=Model.S, parts=activeParts();
      if (!parts.length) throw new Error('Add the circuit to its schematic before mapping it to a blank.');
      const {stock,plan}=prepared ? {stock:blank,plan:prepared} : drillPlacement(blank,parts);
      S.board = {w:blank.w,h:blank.h,stock};
      S.rules = {...S.rules,preset:'cnc3018',layers:2,cnc:true,traceWidth:.55,powerTraceWidth:.7,
        minTraceWidth:.36,clearance:.45,edgeClearance:.7,minEdgeClearance:.5,noViaInPad:true,viaInPad:false,
        minHoleSize:.4,minViaDrill:.4,viaDrill:.65,minViaDiameter:.9,viaDiameter:1.3,minAnnularRing:.17,
        minPthRing:.25,minHoleToHole:.4,neckDown:true,maskExpansion:0};
      S.pcb = {traces:[],vias:[],routed:{},holes:blank.holes.map(h=>({...h,locked:true}))};
      for (const [c,pcb] of plan) { delete c.pcbEdge; c.pcb=pcb; }
      const result = Pcb.autoPlace({w:blank.w,h:blank.h});
      if (result?.fits === false || Pcb.pendingFootprints().length) throw new Error('The parts do not fit this blank. Choose a larger size.');
      Pcb.stockCheck();
      return Pcb.status();
    });
  }

  function init() {
    const dialog=$('pcbBlanksDialog'), select=$('blankSize'), option=$('blankHeaderPattern'), partPicker=$('blankPartPattern'), fit=$('blankFitDrills');
    const editor=$('blankCustom'), details=$('blankDetails');
    const showEditor=on=>{editor.hidden=!on; details.hidden=on;};
    let saved=[];
    try { saved=JSON.parse(localStorage.getItem(libraryKey)||'[]'); } catch (e) { }
    if (!Array.isArray(saved)) saved=[];
    saved=saved.filter(b=>b?.id?.startsWith('PB-CUSTOM-') && Array.isArray(b.sites));
    const custom=()=>select.value==='current' ? Model.S.board.stock : saved.find(b=>b.id===select.value);
    const baseBlank=()=>custom()||template(select.value,option.value);
    const chosen=()=>{
      const blank=baseBlank();
      return fit.checked && !blank.fitted ? fitProjectDrills(blank,activeParts()) : {stock:blank,plan:null};
    };
    const updateOptions=()=>{
      [...select.options].filter(opt=>opt.hasAttribute('data-saved')).forEach(opt=>opt.remove());
      const stock=Model.S.board.stock;
      const items=saved.map(b=>[b.id,b.name+' · '+b.w+' × '+b.h+' mm']);
      if (stock && (stock.fitted || (!presets[stock.preset] && !Object.values(presets).some(p=>!p[2] && p[0]===stock.w && p[1]===stock.h && /^PB-\d/.test(stock.id)))) && !saved.some(b=>b.id===stock.id)) {
        items.push(['current',(stock.name||stock.id)+' · From this project']);
      }
      for (const [id,label] of items) {
        const opt=new Option(label,id); opt.setAttribute('data-saved',''); select.add(opt);
      }
    };
    const readCustom=()=>{
      const fields={name:'Name',w:'W',h:'H',thickness:'Thick',hole:'Hole',insetX:'InsetX',insetY:'InsetY',sites:'Sites'};
      return {...Object.fromEntries(Object.entries(fields).map(([key,id])=>[key,$('blank'+id).value])),headerPattern:$('blankCustomHeaderPattern').value};
    };
    const render=()=>{
      const base=baseBlank(), svg=$('blankMap');
      fit.disabled=!!base.fitted;
      if (fit.disabled) fit.checked=false;
      let b=base, plan=null, failure='';
      try { const mapped=chosen(); b=mapped.stock; plan=mapped.plan; } catch (e) { failure=e.message; }
      $('blankUsbRow').hidden=!!custom();
      svg.setAttribute('viewBox',[-1,-1,b.w+2,b.h+2].join(' '));
      svg.innerHTML='<rect x="0" y="0" rx=".4" width="'+b.w+'" height="'+b.h+'" fill="#16464a" stroke="#64bcaf" stroke-width=".2"/>'+
        (b.clear ? '<rect x="'+b.clear.x+'" y="'+b.clear.y+'" width="'+b.clear.w+'" height="'+b.clear.h+'" fill="#29595b" stroke="#7dd6c3" stroke-width=".2" stroke-dasharray="1 .6"/><text x="'+b.w/2+'" y="'+b.h/2+'" dominant-baseline="middle" text-anchor="middle" fill="#d8f7ef" font-size="2">IC workspace</text>' : '')+
        [...b.sites,...b.header,...b.holes].map(p=>{
          const ring=p.drill ? '<circle cx="'+p.x+'" cy="'+p.y+'" r="'+p.d/2+'" fill="'+(p.pin?'#ffc87a':'#7dd6c3')+'"/>' : '';
          return ring+'<circle cx="'+p.x+'" cy="'+p.y+'" r="'+(p.drill||p.d)/2+'" fill="#142434"/>';
        }).join('');
      $('blankSummary').textContent=b.id+' · '+b.sites.length+' plated via sites · two '+b.holes[0].d+' mm registration holes'+
        (b.clear?' · '+b.clear.w+' × '+b.clear.h+' mm IC workspace':'')+(b.port?' · '+headerName[storedPattern(b)]+' plated header':'');
      const parts=activeParts();
      let status=Model.S.board.stock ? 'Current board uses '+Model.S.board.stock.id+'.' : '';
      if (failure) status=failure;
      else if (parts.some(c=>throughHole(c).length)) {
        try {
          const mapping=plan || drillPlacement(b,parts).plan;
          status=(plan?'New plated holes prepared for ':'Matching plated holes for ')+[...mapping.keys()].map(c=>c.ref).join(', ')+'.';
        } catch (e) { status=e.message; }
      }
      $('blankOrderNote').textContent=plan?'These holes go into a new factory blank. Download its factory files before ordering.':'Use this template with a blank that has the same factory holes.';
      $('blankStatus').textContent=status;
      $('blankFab').disabled=!!failure;
      $('blankMapApply').disabled=!parts.length || !!failure;
      return b;
    };
    $('btnPcbBlanks').onclick=()=>{
      const stock=Model.S.board.stock;
      const previous=select.value;
      updateOptions();
      if (stock) {
        const legacy=/^PB-\d/.test(stock.id) && Object.keys(presets).find(s=>presets[s][0]===stock.w && presets[s][1]===stock.h);
        select.value=saved.some(b=>b.id===stock.id)?stock.id:stock.fitted?'current':stock.preset||legacy||'current';
        option.value=storedPattern(stock);
        fit.checked=false;
      } else {
        if ([...select.options].some(opt=>opt.value===previous)) select.value=previous;
        option.value='';
        fit.checked=!custom();
      }
      if (!select.value) select.value='small';
      showEditor(false);
      render();
      dialog.showModal();
    };
    $('blankClose').onclick=()=>dialog.close();
    select.onchange=()=>{ fit.checked=!custom(); render(); };
    option.onchange=fit.onchange=render;
    $('blankNew').onclick=()=>{
      const parts=activeParts().filter(c=>throughHole(c).length);
      partPicker.replaceChildren(new Option('Choose a footprint…',''),...parts.map(c=>new Option(c.ref+' · '+c.footprint,c.ref)));
      if (parts.length===1) partPicker.value=parts[0].ref;
      $('blankInsertPart').disabled=!partPicker.value;
      showEditor(true); $('blankCustomStatus').textContent=''; $('blankName').focus();
    };
    partPicker.onchange=()=>{ $('blankInsertPart').disabled=!partPicker.value; };
    $('blankInsertPart').onclick=()=>{
      try {
        const c=Model.comp(partPicker.value);
        if (!c) return;
        $('blankSites').value=insertFootprint(readCustom(),c);
        $('blankCustomStatus').textContent='Inserted '+c.ref+'’s drill pattern for a new factory blank.';
      } catch (e) { $('blankCustomStatus').textContent=e.message; }
    };
    $('blankCancel').onclick=()=>{ showEditor(false); $('blankNew').focus(); };
    $('blankGrid').onclick=()=>{
      try {
        const input=readCustom(), blank=blankInputs(input), existing=readSites(input.sites,blank);
        const sites=gridSites(blank,5).filter(p=>!existing.some(q=>gap(p,q)<(p.d+q.d)/2+.45));
        $('blankSites').value=[...existing,...sites].map(p=>[p.x,p.y,p.d,p.drill].join(', ')).join('\n');
        $('blankCustomStatus').textContent='Added '+sites.length+' via sites. Edit the list to match your blank.';
      } catch (e) { $('blankCustomStatus').textContent=e.message; }
    };
    $('blankSave').onclick=()=>{
      try {
        const b=customTemplate(readCustom());
        const next=[...saved.filter(p=>p.id!==b.id),b];
        localStorage.setItem(libraryKey,JSON.stringify(next));
        saved=next;
        updateOptions(); select.value=b.id; fit.checked=false; showEditor(false); render();
        $('blankStatus').textContent=b.name+' saved in this browser.';
      } catch (e) { $('blankCustomStatus').textContent=e.message; }
    };
    $('blankFab').onclick=()=>{
      const b=chosen().stock;
      const files=fabFiles(b);
      files['README-fabricator.txt']=[
        'Reusable plated PCB Blank '+b.id,
        b.w+' x '+b.h+' mm, two-layer, '+b.thickness+' mm FR-4. Both copper faces must be exposed for isolation milling.',
        'Order with plated vias open, no via filling or tenting, no solder mask on either face, and no silkscreen.',
        'Use the separate plated drill and non-plated registration drill files. Confirm both faces have continuous copper and review the drill count in the fabricator preview.',
        b.port ? 'The '+headerName[storedPattern(b)]+' plated header is at 2.54 mm pitch. Use a separate USB-C breakout if USB-C is needed.' : 'Any custom through-hole positions are included in the plated drill file.',
        'The raw blank has a continuous copper sheet on each face and the plated via holes join them. Finish both faces before applying power.',
      ].join('\n');
      App.download(b.id+'-factory.zip',makeZip(files),'application/zip');
      $('blankStatus').textContent='Factory files saved for '+b.id+'.';
    };
    $('blankMapApply').onclick=()=>{
      try {
        const {stock:b,plan}=chosen();
        apply(b,plan);
        App.showView('pcb'); Pcb.fit();
        dialog.close();
        App.toast('Mapped to '+b.id+'. Click Route, then CNC to export both sides.',8500);
      } catch (e) { $('blankStatus').textContent=e.message; }
    };
  }

  window.addEventListener('DOMContentLoaded',init);
  return {template,customTemplate,insertFootprint,fitProjectDrills,fabFiles,apply};
})();
