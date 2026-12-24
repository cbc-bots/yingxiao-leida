'use strict'
const T=THREE,$=s=>document.querySelector(s),id=s=>$('#'+s),V=T.Vector3,
[buildings,streets,areas,pois]=data,el=id('gl'),ctx=id('labels').getContext('2d'),
scene=new T.Scene(),perspective=new T.PerspectiveCamera(39,1,1,220000),renderer=new T.WebGLRenderer({canvas:el,antialias:true}),
C=c=>new T.Color(c),xy=([x,y])=>[(x-113.68)*91500,(34.77-y)*110930],clamp=(n,a,b)=>Math.max(a,Math.min(b,n))
scene.background=C('#e7ebed')
scene.add(new T.HemisphereLight(0xffffff,0xc7d4ed,1.55))
const sun=new T.DirectionalLight(0xfffbf7,1.84);sun.position.set(-.55,1,.38);scene.add(sun)
const base=(color,opts={})=>new T.MeshBasicMaterial({color,side:T.DoubleSide,...opts})
function mesh(v,m,col){
 const g=new T.BufferGeometry()
 g.setAttribute('position',new T.Float32BufferAttribute(v,3))
 if(col)g.setAttribute('color',new T.Float32BufferAttribute(col,3))
 if(m.isMeshLambertMaterial)g.computeVertexNormals()
 const o=new T.Mesh(g,m);scene.add(o);return o
}
const list=[],blocks=[],zones=[],roadLabels=[],roadIndex=new Map(),allRoads=[],batches={},boundaries=[],fills=[]
function feature(name,type,p,h=0,k=''){
 let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity
 for(const [x,z] of p){l=Math.min(x,l);r=Math.max(r,x);t=Math.min(t,z);b=Math.max(b,z)}
 const f={name,type,p,h,k,l,r,t,b,x:(l+r)/2,z:(t+b)/2,size:Math.max(r-l,b-t)}
 if(name)list.push(f)
 return f
}
const keyplaces=/千玺广场|河南艺术中心|如意湖$|郑州国际会展中心|二七纪念塔|郑州东站$|河南博物院|郑州站$/
function poly(p,holes,y,v){
 const q=ring=>ring.slice(0,-1).map(([x,z])=>new T.Vector2(x,z))
 const a=q(p),b=holes.map(q),faces=T.ShapeUtils.triangulateShape(a,b),points=a.concat(...b)
 for(const tri of faces)for(const i of tri)v.push(points[i].x,y,points[i].y)
}
function line(p,y,w,v){
 for(let i=1;i<p.length;i++){
 const [a,b]=p[i-1],[c,d]=p[i],s=w/(Math.hypot(c-a,d-b)||1),u=(d-b)*s,vv=(a-c)*s
 v.push(a-u,y,b-vv,a+u,y,b+vv,c+u,y,d+vv,a-u,y,b-vv,c+u,y,d+vv,c-u,y,d-vv)
 }}
function batch(c){return batches[c]??=[]}
const areaStyles={water:['水域','#79c7e9',.9],industrial:['工业区','#d8dfe9',.1],commercial:['商务区','#e0e8f5',.15],retail:['商业区','#f8e5cf',.17],residential:['住宅区','#f4f1e9',.05],hospital:['医院','#ffdadc',.3],university:['高校','#f8e5c4',.3],college:['学院','#f8e5c4',.3],school:['学校','#f8e5c4',.3],admin6:['区县'],admin8:['街道']}
for(const [n,k,p0,holes] of areas){
 const p=p0.map(xy),[type,c,y]=areaStyles[k]||['绿地',k==='grass'?'#c7e7b9':'#abdcb3',.6],f=feature(n,type,p,0,k)
 f.holes=holes.map(r=>r.map(xy));zones.push(f)
 if(!c){const v=[];line(p,1,k==='admin6'?12:4,v);const o=mesh(v,base(k==='admin6'?0x6774aa:0x9285b9,{transparent:true,opacity:.63}));o.level=k;boundaries.push(o)}
 else poly(p,f.holes,y,batch(c))
}
for(const [c,v] of Object.entries(batches)){let o=mesh(v,base(c));if(c!=='#79c7e9')fills.push(o);delete batches[c]}
const roadClasses=['motorway','trunk','primary','secondary','tertiary','residential','unclassified']
for(const [,n,k,,raw] of streets){
 const p=raw.map(xy),rank=roadClasses.indexOf(k),w=[13,12,10,8,6,4,3][rank]||(/link/.test(k)?4:1.7),major=rank>=0&&rank<3,y=major?2:1.6
 if(w>=4)line(p,y-.2,w+1.3,batch(major?'#e9b975':'#d5dde1'))
 line(p,y,w,batch(major?'#ffdb86':'#ffffff'))
 if(!n)continue
 if(w>=4)for(let j=1;j<p.length;j++){
 const a=p[j-1],b=p[j],steps=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/155)
 for(let m=0;m<steps;m++){const t=(m+.5)/steps;roadLabels.push({name:n,x:a[0]+(b[0]-a[0])*t,z:a[1]+(b[1]-a[1])*t,a,b,w})}
 }
 if(!roadIndex.has(n))roadIndex.set(n,[])
 roadIndex.get(n).push(p)
 if(w>=3&&w<4){let i=Math.floor(p.length/2);roadLabels.push({name:n,x:p[i][0],z:p[i][1],a:p[i-1],b:p[i],w})}
}
for(const [n,parts] of roadIndex){
 const f=feature(n,'道路',parts.flat());f.parts=parts;allRoads.push(f)
}
roadLabels.sort((a,b)=>b.w-a.w)
for(const [c,v] of Object.entries(batches)){mesh(v,base(c));delete batches[c]}
const basemap=scene.children.filter(o=>o.isMesh);const grid=new Map(),cities=[],tileSize=1250
function tile(x,z){return Math.floor(x/tileSize)+','+Math.floor(z/tileSize)}
for(const b of buildings){
 const key=tile(...xy(b[4][0]))
 if(!grid.has(key))grid.set(key,[])
 grid.get(key).push(b)
}
const walls=new T.MeshLambertMaterial({vertexColors:true}),shade=base(0x506887,{transparent:true,opacity:.16,depthWrite:false})
for(const [key,rows] of grid){
const group=[],colors=[],verts=[],shadow=[]
for(const [osm,n,h,s,raw,k,style] of rows){
 const kind=style==='slab'?'住宅示意':k==='office'||/写字楼|大厦/.test(n)?'办公楼':k==='mall'?'商场':'建筑'
 const p=raw.map(xy),f=feature(n,kind,p,h,k);group.push(f);blocks.push(f);Object.assign(f,{osm,s,style,start:verts.length/3})
 const q=p.slice(0,-1).map(([x,z])=>new T.Vector2(x,-z))
 if(T.ShapeUtils.isClockWise(q))q.reverse()
 const c=C(kind==='办公楼'?'#83b6e6':style==='slab'?'#fffdf8':/hospital|clinic/.test(k)?'#ffc8cb':/school|university|college/.test(k)?'#ffe0a7':/retail|mall|supermarket/.test(k)?'#ffd5ae':/commercial|office|train_station|hotel/.test(k)||h>55?'#afd2f4':'#ffffff')
 const roof=kind==='办公楼'?C('#c6e5fa'):c
 const add=(a,y,paint=c)=>{verts.push(a.x,y,-a.y);colors.push(paint.r,paint.g,paint.b)}
 for(const [a,b,d] of T.ShapeUtils.triangulateShape(q,[])){
 add(q[a],h,roof);add(q[b],h,roof);add(q[d],h,roof)
 for(const i of [a,b,d])shadow.push(q[i].x+h*.27,2.1,-q[i].y-h*.19)
 }
 q.forEach((a,i)=>{const b=q[(i+1)%q.length];add(a,0);add(b,0);add(b,h);add(a,0);add(b,h);add(a,h)})
 f.end=verts.length/3
}
const city=mesh(verts,walls,colors)
city.group=group;cities.push(city)
for(const f of group)f.city=city
city.shadowMesh=mesh(shadow,shade)
city.geometry.computeBoundingSphere()
}
grid.clear();buildings.length=0
for(const [n,k,p] of pois){
 const type=/街道$/.test(n)?'街道地名':/district|suburb|city|town/.test(k)?'地区地名':({platform:'站台',station:'车站',stop:'站点',bus_station:'汽车站',school:'学校',hospital:'医院',university:'高校',square:'广场',museum:'博物馆',bank:'银行',restaurant:'餐饮',hotel:'酒店',mall:'商场'})[k]||'地点'
 feature(n,type,[xy(p)],0,k)
}
const tong=feature('通和盛世','电厂路35号 · 约位',[xy([113.60066,34.79516])])
const square=feature('二七广场','广场周边',[xy([113.65985,34.75348])])
const query=id('q'),results=id('results'),card=$('#map-screen article'),nav=id('map-shortcuts')
function priority(f){if(f.style==="tower")return 530;if(f===square||f===tong)return 500;return (keyplaces.test(f.name)?100:0)+(f.type==='建筑'?15:f.type==='道路'?5:f.size?25:0)+Math.min(14,Math.sqrt((f.r-f.l)*(f.b-f.t))/40)+(f.k==='train_station'&&f.size<100?-35:0)}
list.sort((a,b)=>priority(b)-priority(a))
const tower=list.find(f=>f.osm===728907520)
list.splice(list.indexOf(tower),1);list.unshift(tower)
for(const f of list)if(f.name==='二七广场'&&['station','train_station'].includes(f.k))f.type=f.osm?'车站建筑':'地铁站'
for(const f of zones)if(f.k==='commercial'&&f.name)f.type=/博物院|艺术中心|会展中心/.test(f.name)?'场馆':'商务区'
const offices=blocks.filter(f=>f.type==='办公楼')
const business=zones.filter(f=>f.type==='商务区'&&f.name)
function nearbyOffice(s){
 const lake=s.startsWith('龙子湖'),x=lake?10940:state.x,z=lake?-2620:state.z
 const source=/办公区|商务区/.test(s)?business:offices
 const dist=f=>Math.hypot(f.x-x,f.z-z)
 return source.filter(f=>!lake||dist(f)<1700).sort((a,b)=>dist(a)-dist(b))
}
const aliases={'电厂路通和盛世小区':'通和盛世','电厂路通和盛世':'通和盛世','通和盛世小区':'通和盛世','通和盛世社区':'通和盛世','电厂路35号':'通和盛世','大玉米':'绿地中心千玺广场','玉米楼':'绿地中心千玺广场','二七塔':'二七纪念塔','郑东新区CBD':'如意湖','郑东CBD':'如意湖','CBD':'如意湖'}
function find(s){
 s=s.trim().replace(/^郑州市/,'').replace(/\s+/g,'')||s.trim();s=(Object.hasOwn(aliases,s.trim())?aliases[s.trim()]:s.trim()).toLowerCase()
 if(!s)return []
 const towerQuery=s.normalize('NFKC').replace(/中央|广场|写字楼|办公楼|大厦|永和|平安大道197号/g,'').replace(/栋|塔|幢/,'座')
 if(/^(龙子湖)?[ab]座?$/.test(towerQuery)&&/龙子湖|永和|197号/.test(s))return offices.filter(f=>f.osm==='YH'+towerQuery.replace('龙子湖','')[0].toUpperCase())
 if(/^(永和龙子湖(中央)?广场|平安大道197号|永和龙子湖)$/.test(s))return offices.filter(f=>f.style==='tower')
 if(/^(龙子湖|附近)?(写字楼|办公楼|办公区|商务区)$/.test(s))return nearbyOffice(s)
 if(/^c\d+-\d+$/i.test(s))return blocks.filter(f=>String(f.osm).toLowerCase()===s)
 const hits=list.filter(f=>f.name.toLowerCase().includes(s)||f===tong&&s.length>2&&('电厂路35号'.includes(s)||'通和盛世小区'.includes(s))||f.osm&&String(f.osm).toLowerCase()===s)
 return hits.sort((a,b)=>Number(b.name.toLowerCase()===s)-Number(a.name.toLowerCase()===s)||Number(b.name.startsWith(s))-Number(a.name.startsWith(s)))
}
const initial={x:3660,z:-400,y:0,d:2740,a:.32,e:.86}
let state={...initial},W,H,ratio,selected=null,highlight,flight,labels=[],flat=false
const tan=Math.tan(perspective.fov*Math.PI/360),ray=new T.Raycaster(),project=(x,z,h=0)=>{
 const p=new V(x,h,z).project(cam)
 return [(p.x+1)*W/2,(1-p.y)*H/2,p.z]
}
function ground(x,y){
 ray.setFromCamera({x:x/W*2-1,y:1-y/H*2},cam)
 return ray.ray.at(-cam.position.y/Math.min(-.01,ray.ray.direction.y),new V())
}
function frame(f){
 if(mode)return lowFrame(f)
 const a=f.size>1500?0:.34
 let e=f.size>1500?1.3:f.h>f.size?1.03:1.16
 if(f.osm&&!flat){
 for(const b of blocks){
 if(b===f||b.h<f.h||Math.abs(b.x-f.x)>350||Math.abs(b.z-f.z)>350)continue
 const along=(b.x-f.x)*Math.sin(a)+(b.z-f.z)*Math.cos(a)
 const cross=(b.x-f.x)*Math.cos(a)-(b.z-f.z)*Math.sin(a)
 if(along>0&&Math.abs(cross)<b.size*.48&&b.h>f.h+along*Math.tan(e))e=Math.min(1.49,Math.atan2(b.h,along)+.16)
 }
 }
 let height=f.h
 if(!height&&f.size>0&&f.size<3500)for(const b of blocks)if(b.x>=f.l&&b.x<=f.r&&b.z>=f.t&&b.z<=f.b)height=Math.max(height,b.h)
 const mid=height/2,dx=Math.sin(a)*Math.cos(e),dz=Math.cos(a)*Math.cos(e)
 let d=(/地名/.test(f.type)?3100:Math.max(970,880+f.h*1.7))*Math.max(1,.78*H/W)
 if(f.osm){
 const nearby=roadLabels.filter(r=>r.w>=4&&Math.abs(r.x-f.x)<950&&Math.abs(r.z-f.z)<950)
 const nearest=new Map()
 for(const r of nearby){const dist=Math.hypot(r.x-f.x,r.z-f.z);nearest.set(r.name,Math.min(nearest.get(r.name)??Infinity,dist))}
 const distances=[...nearest.values()].sort((a,b)=>a-b)
 d=Math.max(d,Math.min(1780,(distances[1]||distances[0]||0)*3.3))
 }
 for(const x of [f.l-f.x,f.r-f.x])for(const z of [f.t-f.z,f.b-f.z])for(const y of [-mid,mid]){
 const right=x*Math.cos(a)-z*Math.sin(a),up=y*Math.cos(e)-(x*Math.sin(a)+z*Math.cos(a))*Math.sin(e)
 const depth=dx*x+dz*z+y*Math.sin(e)
 d=Math.max(d,depth+Math.max(Math.abs(right)*H/Math.max(100,W-150)/.83,Math.abs(up)/Math.max(.34,1-310/H)/.9)/tan)
 }
 return {x:f.x,z:f.z,y:mid,d:d*1.08,a,e}
}
function stop(){cancelAnimationFrame(flight);flight=0}
function fly(target,duration=1650){
 stop()
 const from={...state},dist=Math.hypot(from.x-target.x,from.z-target.z)
 from.a=target.a+Math.atan2(Math.sin(from.a-target.a),Math.cos(from.a-target.a))
 const peak=Math.min(28000,dist*.54),start=performance.now()
 if(matchMedia('(prefers-reduced-motion: reduce)').matches)duration=0
 function tick(now){
 const t=duration?clamp((now-start)/duration,0,1):1,s=t*t*(3-2*t)
 for(const k in target)state[k]=from[k]+(target[k]-from[k])*s
 state.d=Math.exp(Math.log(from.d)*(1-s)+Math.log(target.d)*s)+peak*4*s*(1-s)
 if(!flat&&!mode)state.e+=Math.min(.23,peak/7000)*Math.sin(Math.PI*s)*(1-state.e/1.58)
 draw();flight=t<1?requestAnimationFrame(tick):0
 }
 flight=requestAnimationFrame(tick)
}
function hideResults(){results.hidden=true;nav.hidden=false;id('tabs').hidden=false;id('key').hidden=!mode}
function clearSelection(){
 selected=null;card.hidden=true
 if(highlight){scene.remove(highlight);highlight.geometry.dispose();highlight.material.dispose();highlight=null}
}
function choose(f){
 if(!f)return
 if(mode&&f.market&&mode!==f.market.layer&&!(mode===3&&activeRecord(f,3))){switchMode(f.market.layer,f);return}
 if(mode===3&&f.market?.layer!==3&&activeRecord(f,3))f=activeRecord(f,3).f
 clearTimeout(hover);clearSelection();hideResults();query.blur();query.value=f.name||'';selected=f;id('tip').hidden=true
 const v=[]
 if(mode&&f.osm){/* Preserve quantitative fill. */}
 else if(f.osm){const arr=f.city.geometry.attributes.position.array;highlight=mesh(arr.slice(f.start*3,f.end*3),new T.MeshLambertMaterial({color:0xf53d52,polygonOffset:true,polygonOffsetFactor:-3,polygonOffsetUnits:-3}))}
 else if(f.size){
 if(f.parts)for(const p of f.parts)line(p,3,Math.max(9,f.size/320),v)
 else line(f.p,3,Math.max(3,f.size/420),v)
 highlight=mesh(v,base(mode?topics[topic][1]:0xe22c48))
 }
 card.hidden=false
 $('article b').textContent=f.name||f.type+' '+f.osm
 $('article small').textContent=f.style==='tower'?'平安大道197号 · 36层 · 塔楼位置示意':f===tong?'电厂路35号 · 近似位置，楼栋待核实':f.type+'  ·  '+(f.osm?f.h+' m '+({height:'标注高度',levels:'按楼层估算',default:'示意高度',estimate:'CMAB 估高'})[f.s]:f.size?(f.parts?'已收录路段':'已收录范围'):'仅有点位，展示周边')+'  ·  '+(f.x/91500+113.68).toFixed(4)+', '+(34.77-f.z/110930).toFixed(4)
 showMetrics(f);fly(frame(f))
}
function annotate(){
 ctx.clearRect(0,0,W,H);labels=[]
 const boxes=[[0,0,Math.min(450,W),182]],seen=new Set()
 if(selected)boxes.push([W/2-card.offsetWidth/2-10,H-card.offsetHeight-55,W/2+card.offsetWidth/2+10,H])
 function label(f,x,y,size,color,dot=false,angle=0,active=false){
 if(!active&&(seen.has(f.name)||x<24||x>W-24||y<22||y>H-32))return
 const text=mode&&f.market?.layer===mode?labelText(f.market):f.name||'选中建筑'
 ctx.font=(size>14?'bold ':'500 ')+size+'px "Microsoft YaHei UI"'
 const w=Math.min(W-20,ctx.measureText(text).width+20+(dot?16:0))
 const u=(Math.abs(Math.cos(angle))*w+Math.abs(Math.sin(angle))*size)/2+6,v=(size+Math.abs(Math.sin(angle))*w)/2+7
 if(!active&&(x<u||x>W-u||boxes.some(([a,b,c,d])=>x+u>a&&x-u<c&&y+v>b&&y-v<d)))return
 seen.add(f.name);boxes.push([x-u,y-v,x+u,y+v]);labels.push({x,y,u,v,f})
 ctx.save();ctx.translate(x,y);ctx.rotate(angle)
 ctx.textAlign='center';ctx.textBaseline='middle';ctx.font=(size>14?'bold ':'500 ')+size+'px "Microsoft YaHei UI"'
 if(active){
 ctx.fillStyle=mode?topics[topic][1]:'#df2443';ctx.beginPath();ctx.roundRect(-w/2,-15,w,30,8);ctx.fill();ctx.beginPath();ctx.moveTo(-6,14);ctx.lineTo(0,22);ctx.lineTo(6,14);ctx.fill()
 }else{
 ctx.strokeStyle='#fff';ctx.lineWidth=3.6;ctx.lineJoin='round';ctx.strokeText(text,dot?7:0,0,w-6)
 if(dot){ctx.fillStyle=color;ctx.beginPath();ctx.arc(-w/2+9,-1,5,0,Math.PI*2);ctx.fill();ctx.lineWidth=2;ctx.stroke()}
 }
 ctx.fillStyle=color;ctx.fillText(text,dot?7:0,0,w-6);ctx.restore()
 }
 if(selected&&(!mode||!activeRecord(selected)?.total)){
 let [x,y,z]=project(selected.x,selected.z,selected.h)
 if(selected.osm){
 const pts=selected.p.flatMap(([a,b])=>[project(a,b,0),project(a,b,selected.h)])
 const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1])
 if(pts.every(p=>p[2]<1)){
 y=Math.min(...ys)
 boxes.push([Math.min(...xs),y,Math.max(...xs),Math.max(...ys)])
 }
 }
 if(z<1&&x>0&&x<W&&y>0&&y<H)label(selected,x,Math.max(mode&&W<680?275:28,y-24),14,'white',false,0,true)
 }
 const d=state.d
 if(mode){markShares(label,boxes);return}
 if(selected&&d<3200){
 const roads=roadLabels.filter(r=>Math.abs(r.x-state.x)<d&&Math.abs(r.z-state.z)<d)
 roads.sort((a,b)=>Math.hypot(a.x-state.x,a.z-state.z)-Math.hypot(b.x-state.x,b.z-state.z))
 for(const f of roads){
 if(seen.has(f.name))continue
 const [x,y,z]=project(f.x,f.z);if(z>1)continue
 const [a,b]=project(...f.a);let angle=Math.atan2(y-b,x-a)
 if(angle>Math.PI/2)angle-=Math.PI;if(angle< -Math.PI/2)angle+=Math.PI
 label(f,x,y,13,mode?'#63666c':'#68523b',false,angle)
 if(seen.size>=6)break
 }
 }
 if(!mode)for(const f of list){
 const district=f.k==='admin6',street=f.k==='admin8'||f.type==='街道地名',big=f.style==='tower'||f===tong||f===square||keyplaces.test(f.name)&&f.size>30
 if(selected?.style==='tower'&&f.style==='tower')continue
 if(f===selected||f.parts||seen.has(f.name)||Math.abs(f.x-state.x)>d*3||Math.abs(f.z-state.z)>d*2)continue
 if(district||street){
 if(d<(district?10500:3200)||street&&d>20000)continue
 }else if(d>(big?16000:f.size>350?6700:f.size>100?4200:f.size?2500:f.k==='station'?3900:1350))continue
 let [x,y,z]=project(f.x,f.z,f.h)
 if(f.name==='如意湖'&&d>1500)x-=48
 if(z>=1||z<=-1)continue
 const col=district||street?'#524c78':f.type==='水域'?'#007dad':f.type==='绿地'?'#167d52':/学校|高校/.test(f.type)?'#94602f':f.type==='医院'?'#c33a55':big?'#144b80':'#3c5674'
 label(f,x,y-(f===tower?18:5),district?21:street?16:big?16:13,col,!district&&!street&&f.type!=='水域')
 }
 if(!mode&&d<25000)for(const f of roadLabels){
 if(seen.has(f.name)||d>f.w*1450||Math.abs(state.x-f.x)>d*2||Math.abs(state.z-f.z)>d)continue
 const [x,y,z]=project(f.x,f.z)
 if(z>=1||x<0||y<0||x>W||y>H)continue
 const [a,b]=project(...f.a)
 let angle=Math.atan2(y-b,x-a)
 if(angle>Math.PI/2)angle-=Math.PI;if(angle< -Math.PI/2)angle+=Math.PI
 label(f,x,y,12,mode?'#69696c':f.w>=10?'#915627':'#596977',false,angle)
 }
}
function draw(){
 const {x,y,z,a,e,d}=state
 if(mode){
 const span=tan*d
 cam.left=-span*W/H;cam.right=-cam.left;cam.top=span;cam.bottom=-span;cam.near=1;cam.far=180000;cam.updateProjectionMatrix()
 cam.position.set(x+88000*Math.sin(a)*Math.cos(e),y+88000*Math.sin(e),z+88000*Math.cos(a)*Math.cos(e))
 cam.lookAt(x,y,z);cam.updateMatrixWorld()
 mist.near=88000+d*.15;mist.far=88000+d*1.65
 buildBars()
 }else{
 cam.near=Math.max(.2,d*.04);cam.far=Math.max(65000,d*3);cam.updateProjectionMatrix()
 cam.position.set(x+d*Math.sin(a)*Math.cos(e),y+d*Math.sin(e),z+d*Math.cos(a)*Math.cos(e));cam.lookAt(x,y,z);cam.updateMatrixWorld()
 }
 for(const o of boundaries)o.visible=mode?mode===3&&o.level==='admin8':d>(o.level==='admin6'?1800:4500)
 const frustum=new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse))
 for(const city of cities){
 city.visible=frustum.intersectsSphere(city.geometry.boundingSphere)
 city.shadowMesh.visible=city.visible&&d<5800
 }
 renderer.render(scene,cam);annotate()
 const m=2*tan*d/H,n=10**Math.floor(Math.log10(105*m)),len=[5,2,1].find(k=>k*n<=105*m)*n
 id('scale').textContent=len>=1000?len/1000+' km':len+' m';id('scale').style.width=len/m+'px'
}
function resize(){
 stop();const rect=id('map-screen').getBoundingClientRect();W=rect.width||innerWidth;H=rect.height||innerHeight;ratio=Math.min(devicePixelRatio,1.7)
 cam.aspect=W/H;renderer.setPixelRatio(ratio);renderer.setSize(W,H)
 const c=id('labels');c.width=W*ratio;c.height=H*ratio;c.style.width=W+'px';c.style.height=H+'px';ctx.setTransform(ratio,0,0,ratio,0,0)
 if(selected)state=frame(selected)
 draw()
}
function search(){
 const hits=find(query.value);results.replaceChildren()
 if(!query.value.trim()){hideResults();return}
 results.hidden=false;nav.hidden=true;id('tabs').hidden=true;id('key').hidden=true
 const seen=new Set()
 for(const f of hits){
 const key=f.osm||f.name+f.type+Math.round(f.x/150)+','+Math.round(f.z/150)
 if(seen.has(key))continue;seen.add(key)
 const b=document.createElement('button'),s=document.createElement('small')
 const meters=Math.round(Math.hypot(f.x-state.x,f.z-state.z))
 s.textContent=f.style==='tower'?'写字楼 · 示意':f.type+' · '+(meters<1000?meters+' m':(meters/1000).toFixed(1)+' km')
 b.append(s,document.createTextNode(f.name||f.type+' '+f.osm));b.onclick=()=>choose(f);results.append(b)
 if(seen.size>=30)break
 }
 if(!hits.length){results.textContent='　离线数据未收录，试试较短的关键词';results.style.lineHeight='50px'}else results.style.lineHeight=''
}
query.oninput=query.onfocus=search
id('map-search-form').onsubmit=e=>{e.preventDefault();search();results.querySelector('button')?.click()}
function reset(full=false){stop();clearSelection();query.value='';hideResults();if(mode){fly({...lowFrame(),x:0,z:0,d:Math.max(35500,53500*H/W),e:.36});return}fly(full?{x:0,y:0,z:0,d:Math.max(52500,54000*H/W),a:0,e:1.56}:{...initial})}
for(const b of document.querySelectorAll('#map-shortcuts button'))b.onclick=()=>b.textContent==='全城'?reset(true):choose(find(b.textContent)[0])
id('close').onclick=()=>{stop();clearSelection();query.value='';hideResults();draw()}
id('again').onclick=()=>fly(frame(selected))
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&id('dashboard').classList.contains('active')&&id('map-screen').classList.contains('active')){if(!results.hidden)hideResults();else id('close').click();query.blur()}})
function zoom(f,x=W/2,y=H/2){
 stop();const factor=clamp(state.d*f,80,Math.max(105000,55000*H/W))/state.d,p=ground(x,y)
 state.x+=(p.x-state.x)*(1-factor);state.z+=(p.z-state.z)*(1-factor);state.y*=factor;state.d*=factor;draw()
}
const pointerPoint=e=>{const rect=el.getBoundingClientRect();return{x:e.clientX-rect.left,y:e.clientY-rect.top}}
el.onwheel=e=>{e.preventDefault();const p=pointerPoint(e);zoom(Math.exp(e.deltaY*.0012),p.x,p.y)}
function hit(x,y){
 const m=labels.find(l=>Math.abs(x-l.x)<l.u&&Math.abs(y-l.y)<l.v)
 if(m)return m.f.w?list.find(f=>f.parts&&f.name===m.f.name):m.f
 ray.setFromCamera({x:x/W*2-1,y:1-y/H*2},cam)
 const columnHit=mode&&columnLayer.visible?ray.intersectObject(columnLayer,false)[0]:null
 const h=ray.intersectObjects(cities.filter(o=>o.visible),false)[0]
 if(columnHit&&(!h||columnHit.distance<h.distance))return bars[columnHit.instanceId].a.f
 if(h){const b=h.object.group.find(f=>f.end>h.faceIndex*3);return mode?inMode(b)||regionAt(b.x,b.z,mode)?.f:b}
 const p=ground(x,y)
 if(mode)return regionAt(p.x,p.z,mode)?.f
 return zones.filter(f=>f.name&&!f.k.startsWith('admin')&&p.x>f.l&&p.x<f.r&&p.z>f.t&&p.z<f.b&&inside(p,f.p)&&!f.holes.some(q=>inside(p,q))).sort((a,b)=>a.size-b.size)[0]
}
function inside({x,z},p){let yes=false
 for(let i=1;i<p.length;i++){let [a,b]=p[i-1],[c,d]=p[i];if((b>z)!==(d>z)&&x<a+(c-a)*(z-b)/(d-b))yes=!yes}
 return yes}
let drag,hover
el.oncontextmenu=e=>e.preventDefault()
el.onpointerdown=e=>{
 stop();hideResults();clearTimeout(hover);id('tip').hidden=true
 const p=pointerPoint(e);el.setPointerCapture(e.pointerId);drag=[p.x,p.y,e.button,0]
}
el.onpointermove=e=>{
 const point=pointerPoint(e),x=point.x,y=point.y,tip=id('tip');tip.hidden=true;clearTimeout(hover)
 if(!drag){if(!flight)hover=setTimeout(()=>{if(flight)return;const f=hit(x,y);el.style.cursor=f?'pointer':'grab';if(f){tip.textContent=f.market?labelText(f.market):f.name||'未命名建筑';tip.style.left=Math.min(W-165,x+14)+'px';tip.style.top=y+14+'px';tip.hidden=false}},140);return}
 const dx=x-drag[0],dy=y-drag[1]
 if(drag[2]){state.a-=dx*.006;state.e=clamp(state.e+dy*.005,mode?.10:.46,mode?1.49:1.5707)}
 else{const p=ground(drag[0],drag[1]),q=ground(x,y);state.x+=p.x-q.x;state.z+=p.z-q.z}
 drag=[x,y,drag[2],drag[3]+Math.abs(dx)+Math.abs(dy)];draw()
}
el.onpointercancel=()=>drag=null
el.onpointerup=e=>{const p=pointerPoint(e),ok=drag&&!drag[2]&&drag[3]<5;drag=null;if(ok)choose(hit(p.x,p.y))}
/*MARKET*/
window.addEventListener('resize',resize)
const mapSizeObserver=new ResizeObserver(()=>requestAnimationFrame(resize))
mapSizeObserver.observe(id('map-screen'))
resize();id('load').hidden=true
window.YingxiaoMap={
 selectLayer(name){
   const index=['城市底图','小区','办公区','街道'].indexOf(String(name||''));
   if(index<0)return false;
   switchMode(index);return true
 },
 getLayer(){return ['城市底图','小区','办公区','街道'][mode]||'城市底图'},
 navigateTo(value){
   const hits=find(String(value||''));
   if(!hits.length)return false;
   choose(hits[0]);return true
 },
 selectTopic(name){
   const index=topics.findIndex(item=>item[0]===String(name||''));
   if(index<0)return false;
   topic=index;
   if(!mode)switchMode(1);
   else{updateTopic();mountColumns();rise();draw()}
   return true
 },
 reset(){reset(true)},
 resize
}
