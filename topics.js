// Reproducible fictional monthly operating data. No customer records.
let topic=0
const num=n=>Math.round(n).toLocaleString('zh-CN'),percent=n=>(100*n).toFixed(1)+'%'
const compact=n=>n>=10000?+(n/10000).toFixed(2)+'万':num(n)
function randomFor(key){
 let x=2166136261
 for(const c of key)x=Math.imul(x^c.charCodeAt(0),16777619)
 return ()=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return x/4294967296}
}
const totals=['income','opening','lost','leads','gain','visits','promo','ports','free','fiber']
samples.forEach((a,i)=>{
 a.area=sqm[i]
 if(a.layer===3){for(const k of totals)a[k]=0;return}
 const r=randomFor(a.key)
 a.income=a.u*Math.round(a.layer===2?260+r()*980:59+r()*100)
 a.opening=Math.max(1,Math.round(a.u*(.96+r()*.10)))
 a.lost=Math.round(a.opening*(.003+.065*r()))
 a.leads=Math.round((a.total-a.u)*(.24+.66*r()))
 a.ports=Math.max(a.u,Math.round(a.total*(.52+.8*r())))
 a.free=Math.max(0,a.ports-a.u)
 a.fiber=Math.round(a.total*(.30+.70*r()))
 a.gain=Math.min(a.free,Math.round(Math.min(a.leads,a.fiber)*(.035+r()*.19)))
 a.visits=Math.floor(r()*11);a.promo=Math.floor(r()*8)
})
for(const a of samples)if(a.st>=0)for(const k of totals)samples[a.st][k]+=a[k]
const topics=[
 ['市场份额','#d80732','#ffced6',a=>a.rate,percent,'联通宽带账户 ÷ 三家宽带账户。',.8],
 ['用户密度','#165dd6','#bedcff',a=>a.u*10000/a.area,n=>+n.toFixed(2)+' 户/公顷','联通宽带账户数 ÷ 区域面积。独立楼宇按占地面积计算。'],
 ['收入贡献','#bc7400','#ffe397',a=>a.income,n=>compact(n)+' 元','本月联通模拟宽带收入。ARPU 为月收入除以联通账户数。'],
 ['用户流失','#ed510c','#ffd1ac',a=>a.lost/a.opening,percent,'本月流失户数 ÷ 月初联通账户数。',.08],
 ['营销潜力','#008353','#adf2c9',a=>a.gain,n=>compact(n)+' 户','按潜在客户、千兆可达户数及模拟转化率估算新增户数，上限为可用端口数。'],
 ['竞品活动','#7837ce','#e5ceff',a=>a.visits+a.promo,n=>num(n)+' 次','近 30 天模拟竞品驻点和促销活动次数合计。'],
 ['网络资源','#008399','#a5f3fa',a=>a.fiber/a.total,percent,'千兆可达账户 ÷ 三家宽带账户，另列联通端口余量。',1]
]
function metricValue(a){return a.total?topics[topic][4](topics[topic][3](a)):'无样本'}
const scales=topics.map((t,i)=>[0,...groups.slice(1).map(g=>{
 if(t[6])return t[6]
 const vals=g.filter(a=>a.total).map(t[3]).sort((a,b)=>a-b)
 const high=vals[Math.floor(.95*(vals.length-1))]||1
 const step=i===1?Math.pow(10,Math.floor(Math.log10(high))-1):Math.max(1,Math.pow(10,Math.floor(Math.log10(high))-1))
 return Math.ceil(high/(4*step))*4*step
})])
function updateTopic(){
 const [name,ink,light,get,format,desc]=topics[topic]
 const scale=scales[topic][mode||1]
 const root=document.documentElement.style
 root.setProperty('--ink',ink)
 for(const a of samples){
 const ratio=a.total?Math.min(1,get(a)/scales[topic][a.layer]):0
 a.color=topic?C(light).lerp(C(ink),Math.sqrt(ratio)):red(a)
 a.height=heightScale[a.layer]*ratio*.8
 if(a.total&&!a.height)a.height=heightScale[a.layer]*.004
 }
 id('metric').textContent=name+' · 模拟'
 id('explain').textContent=desc
 id('gradient').style.background=topic?'linear-gradient(90deg,'+light+','+ink+')':''
 const unit=['%','户/公顷','元','%','户','次','%'][topic]
 id('cap').textContent='单位 '+unit+'　'+(scale===1?'柱高按比例显示':'最高档封顶，点选看原值')
 id('ticks').replaceChildren()
 for(let j=0;j<=4;j++){
 const s=document.createElement('small'),v=scale*j/4
 s.textContent=([0,3,6].includes(topic)?Math.round(100*v)+'%':topic===1?+v.toFixed(2):compact(v))+(j===4&&scale!==1?'+':'')
 id('ticks').append(s)
 }
 document.querySelectorAll('#topics button').forEach((b,i)=>b.setAttribute('aria-pressed',i===topic))
}
function detail(a,box){
 const [name,ink,light,get,format]=topics[topic]
 const more=[
 '',
 '联通 '+num(a.u)+' 户 · 面积 '+(a.area/10000).toFixed(3)+' 公顷',
 '联通 '+num(a.u)+' 户 · 月均每户 '+(a.income/a.u).toFixed(1)+' 元',
 '月初 '+num(a.opening)+' 户 · 本月流失 '+num(a.lost)+' 户',
 '潜在 '+num(a.leads)+' 户 · 预计新增月收入 '+num(a.gain*a.income/a.u)+' 元',
 '竞品驻点 '+num(a.visits)+' 次 · 优惠促销 '+num(a.promo)+' 次',
 '千兆可达 '+num(a.fiber)+' / '+num(a.total)+' 户 · 空闲端口 '+num(a.free)+' / '+num(a.ports)
 ]
 const unit=topic===2?'元':topic===4?'户':''
 const value=unit?num(get(a))+' '+unit:format(get(a))
 const caption=['','联通用户密度','联通月收入','月流失率','预计新增','近 30 天活动','千兆覆盖率'][topic]
 box.innerHTML='<div><strong>'+value+'</strong>'+caption+'　<em>模拟</em></div>'
 const note=document.createElement('small')
 note.textContent=more[topic]
 box.append(note)
 const ref=document.createElement('small')
 ref.textContent=(a.layer===3?'汇总 '+a.count+' 个小区':'')+' 联通份额 '+pct(a)+' · '+(a.layer===2?'企业':'家庭')+'宽带'
 box.append(ref)
}
for(const [i,t] of topics.entries()){
 const b=document.createElement('button')
 b.textContent=t[0];b.style.setProperty('--dot',t[1]);b.title=t[5]
 b.onclick=()=>{
 topic=i
 if(!mode){switchMode(selected?.market?.layer||1);return}
 updateTopic();mountColumns();rise()
 if(highlight)highlight.material.color.set(t[1])
 if(selected)showMetrics(selected)
 draw()
 }
 id('topics').append(b)
}
