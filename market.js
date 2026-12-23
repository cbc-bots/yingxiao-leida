let mode=0,cam=perspective
const [rows,owner,address]=market,buildById=new Map(blocks.map(f=>[String(f.osm),f]))
const layerNames=['','小区','办公区','街道'],pct=a=>a.total?(a.rate*100).toFixed(1)+'%':'无样本'
const samples=rows.map(([layer,key,name,lon,lat,u,m,t,st,count])=>{
 const f=key==='tong'?tong:key[0]==='z'?zones[+key.slice(1)]:buildById.get(key.slice(1))
 const [x,z]=xy([lon,lat]),total=u+m+t
 const a={layer,key,name,u,m,t,st,count,f,x,z,total,rate:total?u/total:0}
 if(!f.name&&!f.osm)f.name=name
 f.market=a;return a
})
for(const [i,v] of Object.entries(address))zones[i].market=samples[v]
for(const b of blocks)b.market=samples[owner[b.osm]]
const groups=[[],...([1,2,3].map(i=>samples.filter(a=>a.layer===i).sort((a,b)=>Number(b.f.style==='tower')-Number(a.f.style==='tower')||Number(b.f===tong)-Number(a.f===tong)||Number(!!b.f.name)-Number(!!a.f.name)||b.total-a.total)))]
const streetsGeo=zones.filter(f=>f.k==='admin8')
function encloses(f,x,z){return x>=f.l&&x<=f.r&&z>=f.t&&z<=f.b&&inside({x,z},f.p)&&!(f.holes||[]).some(q=>inside({x,z},q))}
function regionAt(x,z,k){
 if(k===3)return streetsGeo.find(f=>encloses(f,x,z))?.market
 if(k===1&&Math.abs(x-tong.x)<135&&Math.abs(z-tong.z)<48)return tong.market
 return groups[k].find(a=>!a.f.osm&&encloses(a.f,x,z))
}
function activeRecord(f,k=mode){
 const a=f.market
 if(k===3)return a?.layer===3?a:a?.st>=0?samples[a.st]:regionAt(f.x,f.z,3)
 return !k||a?.layer===k?a:null
}
function inMode(f){return mode?activeRecord(f)?.f:null}
function labelText(a){return (a.f.name||'办公楼')+'  '+(mode?metricValue(a):pct(a))}
function showMetrics(f){
 const box=id('metrics'),a=activeRecord(f)
 box.replaceChildren();box.hidden=!mode&&!a
 if(!a){if(mode)box.textContent='当前对象没有'+layerNames[mode]+'样本，白色区域不计为 0%。';return}
 const info=a.layer===2?'企业宽带':'家庭宽带'
 if(!a.total){box.textContent='该街道暂无匹配的小区样本';return}
 if(mode&&topic){detail(a,box)}else{
 const shares=[a.u,a.m,a.t].map(n=>n/a.total*100)
 const colors=['#df0c35','#969aa0','#d4d7db']
 box.innerHTML='<div><strong>'+pct(a)+'</strong>联通'+info+'份额　<em>模拟</em></div>'+
 '<div class="bar">'+shares.map((n,i)=>'<div style="width:'+n+'%;background:'+colors[i]+'"></div>').join('')+'</div>'+
 '<div class="row">'+shares.map((n,i)=>'<span>'+['联通','移动','电信'][i]+' '+n.toFixed(1)+'%</span>').join('')+'</div>'
 const note=document.createElement('small')
 note.textContent=(a.f===f?'':a.name+' · ')+'联通 '+a.u.toLocaleString()+' / 三家 '+a.total.toLocaleString()+' 户'+(a.layer===3?' · 汇总 '+a.count+' 个小区':'')
 box.append(note)
 if(a.layer!==2){
 const ref=document.createElement('small')
 ref.textContent='调研参考　河南家庭宽带约 35%（2024.06，第三方）'
 box.append(ref)
 }
 }
 if(a.st>=0){const btn=document.createElement('button');btn.textContent='查看'+samples[a.st].name+'专题 ↗';btn.onclick=()=>switchMode(3,samples[a.st].f);box.append(btn)}
}
function red(a){
 const t=clamp(a.rate/.8,0,1),palette=[0xffe2e4,0xff99a4,0xf74a5c,0xce0026,0x940015],i=Math.min(3,Math.floor(4*t))
 return C(palette[i]).lerp(C(palette[i+1]),4*t-i)
}
for(const a of samples)a.color=red(a)
for(const o of basemap)o.tint=o.material.color.clone()

const ortho=new T.OrthographicCamera(),mist=new T.Fog(0xf4f6f8,60000,65000)
const barGeom=new T.BoxGeometry(1,1,1),bars=[]
const plain=new T.MeshLambertMaterial({color:0xffffff})
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
let riseStart=0,riseFrame=0
function rise(){
 cancelAnimationFrame(riseFrame)
 riseStart=performance.now()-(reduced.matches?2000:0)
 function animate(t){
  if(!mode)return
  if(!flight)draw()
  riseFrame=t-riseStart<1400?requestAnimationFrame(animate):0
 }
 if(!reduced.matches&&mode)riseFrame=requestAnimationFrame(animate)
}
function paint(){
 scene.background=C(mode?'#e2e6ea':'#e7ebed')
 scene.fog=mode?mist:null
 cam=mode?ortho:perspective
 for(const o of basemap){
 if(!mode)o.material.color.copy(o.tint)
 else o.material.color.set(o.level?'#adb2bc':o.tint.getHex()===0x79c7e9?'#c6ced8':o.tint.getHex()===0xffffff||o.tint.getHex()===0xffdb86?'#ffffff':'#e7eaee')
 }
 for(const city of cities){city.material=mode?plain:walls;city.scale.y=mode?.35:1}
 mountColumns()
 rise()
}
const heightScale=[0,920,640,5100]
const columnLayer=new T.InstancedMesh(barGeom,new T.MeshLambertMaterial(),Math.max(...groups.map(g=>g.length)))
columnLayer.frustumCulled=false
columnLayer.visible=false
scene.add(columnLayer)
samples.forEach((a,i)=>{
 const [x,z,width]=dimensions[i]
 Object.assign(a,{x,z,width:Math.max(.5,width),height:heightScale[a.layer]*a.rate})
})
/*TOPICS*/
updateTopic()
function mountColumns(){
 bars.length=0
 columnLayer.visible=!!mode
 if(!mode)return
 const matrix=new T.Matrix4()
 for(const a of groups[mode]){
 if(!a.total)continue
 const i=bars.length
 matrix.makeScale(a.width,a.height,a.width).setPosition(a.x,a.height*.5,a.z)
 columnLayer.setMatrixAt(i,matrix)
 columnLayer.setColorAt(i,a.color)
 bars.push({a,i})
 }
 columnLayer.count=bars.length
 columnLayer.instanceMatrix.needsUpdate=columnLayer.instanceColor.needsUpdate=true
 columnLayer.boundingSphere=null
}
function buildBars(){
 const t=clamp((performance.now()-riseStart-140)/950,0,1)
 const v=Math.max(.00001,t*t*(3-2*t))
 columnLayer.scale.y=v
 columnLayer.visible=t>0
 const focus=selected&&activeRecord(selected),m=2*tan*state.d/H
 const side=(Math.abs(Math.sin(state.a))+Math.abs(Math.cos(state.a)))/m
 for(const o of bars){
 const a=o.a
 const [x,y,z]=project(a.x,a.z)
 const h=a.height*v*Math.cos(state.e)/m,w=a.width*side
 const tip=y-h-w*Math.sin(state.e)*.5
 o.visible=t>0&&x+w/2>0&&x-w/2<W&&y>0&&tip<H&&z>-1&&z<1
 if(!o.visible)continue
 Object.assign(o,{sx:x,sy:y,top:tip,main:focus===a,depth:z,w})
 }
}
function markShares(label,boxes){
 boxes.push([0,165,Math.min(446,W),id('key').getBoundingClientRect().bottom+8])
 const shown=bars.filter(o=>o.visible&&(o.main||o.w>2.4)&&o.top>12&&o.top<H-10)
 shown.sort((a,b)=>a.depth-b.depth)
 const candidates=[]
 for(const o of shown){
 const x=o.sx,y=o.top
 if(x<15||x>W-15)continue
 if(!o.main&&shown.some(q=>q.depth<o.depth&&Math.abs(q.sx-x)<q.w/2+1&&q.top<y&&q.sy>y))continue
 if(o.w>=6)boxes.push([x-o.w/2,y-2,x+o.w/2,o.sy])
 candidates.push(o)
 }
 candidates.sort((p,q)=>Number(q.main)-Number(p.main)||Number(!!q.a.f.name)-Number(!!p.a.f.name)||q.w-p.w)
 let count=0
 for(const o of candidates){
 const {a,sx:x,top:y,main}=o
 const before=labels.length
 const f={name:a.name,market:a}
 const safeTop=x<560?id('key').getBoundingClientRect().bottom+22:24
 const labelY=main?Math.max(safeTop,y-29):y-20
 label(f,x,labelY,main?15:13,main?'white':topics[topic][1],false,0,main)
 if(labels.length>before){labels.at(-1).f=a.f;count++}
 else if(metricValue(a).length<=6&&y>30&&!boxes.some(([l,t,r,b])=>x+24>l&&x-24<r&&y-4>t&&y-24<b)){
 labels.push({x,y:y-15,u:24,v:10,f:a.f});boxes.push([x-26,y-26,x+26,y-4])
 ctx.save();ctx.font='bold 13px Arial';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='#fff'
 ctx.strokeText(metricValue(a),x,y-10);ctx.fillStyle=topics[topic][1];ctx.fillText(metricValue(a),x,y-10);ctx.restore()
 count++
 }
 if(count>=Math.min(22,Math.floor(W/55)))break
 }
}
// Select a clear initial bearing without ever relocating a column.
function clearBearing(focus,d){
 if(!focus)return .41
 const base=state.a,unit=2*tan*d/H
 let best=Infinity,bearing=base
 const near=groups[mode].filter(q=>q.total&&q!==focus&&Math.hypot(q.x-focus.x,q.z-focus.z)<d*2)
 for(let step=-20;step<=20;step++){
 const angle=base+step*Math.PI/20,c=Math.cos(angle),s=Math.sin(angle)
 let score=Math.abs(step)*.13
 for(const q of near){
 const dx=q.x-focus.x,dz=q.z-focus.z
 const depth=dx*s+dz*c,side=Math.abs(dx*c-dz*s)
 const gap=side-(q.width+focus.width)*.5*(Math.abs(c)+Math.abs(s))
 const bottom=depth*Math.tan(.285)
 if(bottom>q.height||bottom+focus.height<0)continue
 const margin=unit*65
 if(gap<margin)score+=(depth>0?6:2)*(1-gap/margin)**2
 }
 if(score<best){best=score;bearing=angle}
 }
 return bearing
}
function lowFrame(f){
 const a=f&&activeRecord(f)
 const d=f?Math.max([0,1550,1050,9200][mode],heightScale[mode]*(W<680?7.2:3.3),(a?.width||0)*14,(f.size||0)*1.18*H/W):[0,4100,2700,20800][mode]
 return {x:a?.x??f?.x??state.x,z:a?.z??f?.z??state.z,d,y:f?d*(W<680?.078:.036):d*.095,a:clearBearing(a,d),e:.285}
}
function switchMode(k,target){
 stop();hideResults()
 const prev=selected
 mode=k
 document.querySelectorAll('#tabs button').forEach((b,i)=>{b.classList.toggle('chosen',i===k);b.setAttribute('aria-pressed',i===k)})
 id('key').hidden=!k;if(!k)topic=0;updateTopic()
 clearSelection();paint()
 if(target){choose(target);return}
 if(prev&&(!mode||activeRecord(prev))){choose(inMode(prev)||prev);return}
 query.value=''
 fly(mode?lowFrame():{...state,y:0,e:.86,d:clamp(state.d,1700,18000)},1100)
}
document.querySelectorAll('#tabs button').forEach((b,i)=>b.onclick=()=>switchMode(i))
$('#tabs button').classList.add('chosen')
id('source').onclick=()=>id('about').showModal()
