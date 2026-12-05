import { icon } from './core/icons.js';

function noise(seed){
  const number=Math.sin(seed*78.233+19.17)*43758.5453;
  return number-Math.floor(number);
}

function line(ctx,coords,color,alpha,width=.8){
  ctx.strokeStyle=color;
  ctx.globalAlpha=alpha;
  ctx.lineWidth=width;
  ctx.beginPath();
  coords.forEach(([x,y],index)=>index?ctx.lineTo(x,y):ctx.moveTo(x,y));
  ctx.stroke();
}

function point(ctx,x,y,radius,color,alpha){
  ctx.fillStyle=color;
  ctx.globalAlpha=alpha;
  ctx.beginPath();
  ctx.arc(x,y,radius,0,2*Math.PI);
  ctx.fill();
}

function light(ctx,x,y,radius,color,strength){
  const gradient=ctx.createRadialGradient(x,y,0,x,y,radius);
  gradient.addColorStop(0,color);
  gradient.addColorStop(1,color+'00');
  ctx.fillStyle=gradient;
  ctx.globalAlpha=strength;
  ctx.fillRect(x-radius,y-radius,radius*2,radius*2);
}

function fiberScene(back,w,h,palette){
  const {primary,secondary,signal}=palette;
  const emerald=palette.emerald;
  const colors=[primary,secondary,emerald,signal];
  const narrow=w<460;
  const ribbons=[
    {phase:.2, baseline:.47, amplitude:.261, breadth:.206, color:0, direction:1, count:narrow?850:1780},
    {phase:2.34, baseline:.53, amplitude:.273, breadth:.165, color:1, direction:1, count:narrow?670:1370},
    {phase:3.85, baseline:.59, amplitude:.232, breadth:.176, color:2, direction:-1, count:narrow?770:1560},
  ];
  const detail=ribbons.map(({count})=>Array.from({length:count},(_,index)=>{
    const u=(index+.56*noise(index+19))/count;
    const spread=2*noise(index+99)-1;
    return {
      u,
      v:Math.sign(spread)*Math.pow(Math.abs(spread),1.09),
      grain:noise(index+440),
      drift:(noise(index+254)-.5)*.022,
    };
  }));
  const TAU=2*Math.PI;
  light(back,w*.60,h*.44,h*.95,primary,.15);
  light(back,w*.83,h*.61,h*.77,secondary,.12);
  light(back,w*.68,h*.88,h*.72,emerald,.085);
  for(let index=0;index<132;index++){
    const x=(.20+.8*noise(index+113))*w;
    const y=noise(index+529)*h;
    const tint=colors[index%3];
    point(back,x,y,index%21===0?1:.51,tint,.10+noise(index+89)*.18);
  }
  const bands=[.14,.29,.43,.61,.77,.96];
  const renderOrder=[1,2,0];
  const batches=ribbons.map(()=>Array.from({length:12},()=>[]));
  return (ctx,time)=>{
    renderOrder.forEach(ribbonIndex=>{
      const ribbon=ribbons[ribbonIndex];
      const phase=ribbon.phase+time*(.173+ribbonIndex*.04);
      const activePoints=detail[ribbonIndex];
      const groups=batches[ribbonIndex];
      groups.forEach(group=>{group.length=0;});
      for(const sample of activePoints){
        const u=(1+sample.u+ribbon.direction*(time*.046%1))%1;
        const center=ribbon.baseline+
          ribbon.amplitude*Math.sin(u*TAU*.98+phase)+.061*Math.sin(u*TAU*1.85-phase*.51);
        const twist=1.26+u*TAU*1.43-phase*.86;
        const crossSection=Math.cos(twist)*sample.v;
        const curl=.106*Math.sin(twist)*sample.v*sample.v;
        const y=(center+ribbon.breadth*crossSection+curl+sample.drift)*h;
        const x=(.043+.995*u+.043*sample.v*Math.sin(twist))*w;
        const fade=Math.min(1,Math.max(0,(u-.045)*2.3),(1-u)*9);
        const ridge=.67+.33*Math.sin(u*TAU*2.4+phase-.4);
        const near=.5+.5*Math.sin(twist)*sample.v;
        const intensity=fade*(.40+.42*near+.23*sample.grain)*(.78+.22*ridge);
        if(intensity<.085)continue;
        const sparkle=sample.grain>.90&&near>.57;
        const band=Math.min(5,Math.floor(intensity*6));
        sample.x=x;
        sample.y=y;
        sample.radius=(sparkle?1.55:.62+sample.grain*.50)*(.78+near*.39);
        groups[band+(sparkle?6:0)].push(sample);
      }
      groups.forEach((group,index)=>{
        const sparkle=index>=6;
        ctx.fillStyle=sparkle&&ribbonIndex===0?signal:colors[ribbon.color];
        ctx.globalAlpha=bands[index%6]*(sparkle?1:.83);
        for(const {x,y,radius} of group){
          ctx.fillRect(x,y,radius*(sparkle?2.35:1.90),radius);
        }
      });
    });
  };
}

function branchSample(points){
  const segments=[];
  let distance=0;
  for(let i=1;i<points.length;i++){
    const [x,y]=points[i-1];
    const dx=points[i][0]-x;
    const dy=points[i][1]-y;
    const length=Math.hypot(dx,dy);
    segments.push({x,y,dx,dy,length,offset:distance});
    distance+=length;
  }
  return t=>{
    const travel=t*distance;
    const edge=segments.find(segment=>travel<segment.offset+segment.length)??segments.at(-1);
    const k=Math.min(1,(travel-edge.offset)/edge.length);
    return [edge.x+edge.dx*k,edge.y+edge.dy*k];
  };
}

function flowScene(back,w,h,palette){
  const {primary,secondary,signal,field}=palette;
  const position=(x,y)=>[x*w,y*h];
  light(back,w*.66,h*.50,h*.85,secondary,.15);
  const root=position(.29,.53);
  const branches=[];
  for(let i=0;i<6;i++){
    const endY=.16+i*.135;
    const bendX=.39+Math.abs(2.5-i)*.028;
    const railY=.51+(i-2.5)*.044;
    const endpoint=position(.81+(i%2)*.09,endY);
    const coords=[root,position(.345,railY),position(bendX,railY),position(bendX+.075,endY),endpoint];
    branches.push(branchSample(coords));
    line(back,coords,i%2===0?primary:secondary,.46,1);
    point(back,...endpoint,3.15,i%2===0?primary:secondary,.82);
    point(back,...endpoint,1.7,field,1);
    const nodeLength=w*(.022+noise(i+700)*.038);
    line(back,[position(.92,endY),[w*.92+nodeLength,endY*h]],secondary,.38,1.15);
  }
  for(let i=0;i<4;i++){
    const y=.34+i*.118;
    const coords=[position(.16,y),position(.21,y),position(.25,.53),root];
    branches.push(branchSample(coords));
    line(back,coords,primary,.38,1);
    point(back,...coords[0],1.7,primary,.62);
  }
  back.strokeStyle=primary;
  back.globalAlpha=.76;
  back.lineWidth=1;
  back.strokeRect(root[0]-8,root[1]-8,16,16);
  point(back,...root,2.85,primary,.97);
  for(let i=0;i<90;i++){
    const x=w*(.16+.81*noise(i+130));
    const y=h*noise(i+212);
    point(back,x,y,.65,i%4===0?secondary:primary,.09+noise(i+410)*.20);
  }
  return (ctx,time)=>{
    branches.forEach((sample,index)=>{
      for(let repeat=0;repeat<2;repeat++){
        const t=(time*(.18+noise(index+503)*.10)+index*.143+repeat*.46)%1;
        const color=index%5===0?signal:index%2===0?primary:secondary;
        const [x,y]=sample(t);
        const tail=[sample(Math.max(0,t-.06)),sample(Math.max(0,t-.03)),[x,y]];
        line(ctx,tail,color,.5,1.5);
        point(ctx,x,y,1.65,color,.96);
      }
    });
    light(ctx,...root,13,secondary,.13+.16*(.5+.5*Math.sin(time*3)));
  };
}

function scanScene(back,w,h,palette){
  const {primary,secondary,signal}=palette;
  const coords=[];
  const rows=18;
  const columns=43;
  const position=(u,v)=>{
    const wave=.18*Math.exp(-(((u-.52)*4)**2+((v-.44)*3)**2))*(1+.42*Math.sin(14*u+5*v));
    const x=(.10+.76*u+.14*v)*w;
    const y=(.56+.41*v-.33*u-wave)*h;
    return [x,y];
  };
  light(back,w*.66,h*.54,h*.78,primary,.17);
  for(let row=0;row<rows;row++){
    const v=row/(rows-1);
    const rowPath=[];
    for(let col=0;col<columns;col++){
      const u=col/(columns-1);
      const [x,y]=position(u,v);
      rowPath.push([x,y]);
      const sample={u,x,y,size:(.54+.61*v),color:(col+row)%11===0?secondary:primary};
      coords.push(sample);
      point(back,x,y,sample.size,sample.color,.24+.28*v);
    }
    if(row%4===0)line(back,rowPath,primary,.20,.72);
  }
  for(const u of [0,.24,.48,.72,1]){
    const span=Array.from({length:rows},(_,index)=>position(u,index/(rows-1)));
    line(back,span,secondary,.19,.65);
  }
  for(let index=0;index<92;index++){
    const x=w*(.18+.8*noise(index+50));
    const y=h*noise(index+370)*.77;
    point(back,x,y,index%12===0?1.2:.56,index%7===0?signal:primary,.14+noise(index+891)*.29);
  }
  return (ctx,time)=>{
    const scan=(time*.15+.13)%1;
    for(const sample of coords){
      const delta=scan-sample.u;
      if(delta<-.025||delta>.11)continue;
      const glow=Math.max(0,1-Math.abs(delta)*11);
      point(ctx,sample.x,sample.y,sample.size+glow*.76,delta<.015?signal:sample.color,.13+glow*.73);
    }
    const scanline=Array.from({length:rows},(_,index)=>position(scan,index/(rows-1)));
    line(ctx,scanline,secondary,.43,1.05);
    point(ctx,...scanline.at(-1),2.3,signal,.90);
  };
}


export function mountParticles(particleCanvas, motionButton, paused) {
  const particleContext=particleCanvas.getContext('2d');
  const motionPreference=window.matchMedia('(prefers-reduced-motion: reduce)');
  let motionPaused=paused;
  let sceneVisible=false;
  let scene=null;
  let frameHandle=0;
  let lastFrame=null;
  let sceneTime=0;

  const particleScenes={fiber:fiberScene,flow:flowScene,scan:scanScene};

  function drawParticleField(){
    if(!particleContext||!document.body.hasAttribute('data-tech')){
      scene=null;
      syncMotion();
      return;
    }
    const {width,height}=particleCanvas.getBoundingClientRect();
    if(!width||!height){
      scene=null;
      syncMotion();
      return;
    }
    const ratio=Math.min(window.devicePixelRatio||1,1.75);
    const style=getComputedStyle(particleCanvas);
    const palette={
      primary:style.getPropertyValue('--particle-core').trim(),
      secondary:style.getPropertyValue('--particle-secondary').trim(),
      signal:style.getPropertyValue('--particle-accent').trim(),
      field:style.getPropertyValue('--tone-field').trim(),
      emerald:style.getPropertyValue('--ribbon-emerald').trim(),
    };
    particleCanvas.width=Math.round(width*ratio);
    particleCanvas.height=Math.round(height*ratio);
    particleContext.setTransform(ratio,0,0,ratio,0,0);
    const background=document.createElement('canvas');
    background.width=particleCanvas.width;
    background.height=particleCanvas.height;
    const back=background.getContext('2d');
    back.setTransform(ratio,0,0,ratio,0,0);
    const family=document.body.dataset.themeFamily||'fiber';
    const draw=particleScenes[family](back,width,height,palette);
    scene={width,height,background,draw};
    paintScene();
    syncMotion();
  }

  function paintScene(){
    const {width,height,background,draw}=scene;
    const ctx=particleContext;
    ctx.globalAlpha=1;
    ctx.clearRect(0,0,width,height);
    ctx.drawImage(background,0,0,width,height);
    draw(ctx,sceneTime);
    ctx.globalAlpha=1;
  }

  function canAnimate(){
    return Boolean(scene)&&sceneVisible&&!document.hidden&&document.hasFocus()&&!motionPaused&&!motionPreference.matches;
  }

  function advanceScene(now){
    frameHandle=0;
    if(!canAnimate()){
      syncMotion();
      return;
    }
    if(lastFrame===null||now-lastFrame>=32){
      if(lastFrame!==null)sceneTime+=Math.min(now-lastFrame,67)/1000;
      lastFrame=now;
      paintScene();
    }
    frameHandle=requestAnimationFrame(advanceScene);
  }

  function syncMotion(){
    const pause=motionPaused||motionPreference.matches;
    if(motionButton.getAttribute('aria-pressed')!==String(pause)){
      motionButton.innerHTML=icon(pause?'play':'pause');
      motionButton.setAttribute('aria-pressed',String(pause));
    }
    motionButton.setAttribute('aria-label',pause?'播放粒子':'暂停粒子');
    motionButton.disabled=motionPreference.matches;
    motionButton.title=motionPreference.matches?'系统已开启减少动态效果':pause?'播放粒子':'暂停粒子';
    if(canAnimate()){
      if(!frameHandle)frameHandle=requestAnimationFrame(advanceScene);
    }else{
      cancelAnimationFrame(frameHandle);
      frameHandle=0;
      lastFrame=null;
    }
  }

  const abort = new AbortController();
  const { signal } = abort;
  window.addEventListener('focus', syncMotion, { signal });
  window.addEventListener('blur', syncMotion, { signal });
  motionPreference.addEventListener('change', syncMotion, { signal });
  document.addEventListener('visibilitychange', syncMotion, { signal });
  const size = new ResizeObserver(drawParticleField);
  size.observe(particleCanvas);
  const visible = new IntersectionObserver(([entry]) => {
    sceneVisible = entry.isIntersecting;
    syncMotion();
  });
  visible.observe(particleCanvas);
  syncMotion();
  return () => {
    abort.abort();
    size.disconnect();
    visible.disconnect();
    cancelAnimationFrame(frameHandle);
    particleCanvas.width = 0;
    scene = null;
  };
}
