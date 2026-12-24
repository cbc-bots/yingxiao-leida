const {chromium}=require('playwright-core'),assert=require('node:assert/strict')
;(async()=>{
 const browser=await chromium.launch({channel:process.env.BROWSER||'msedge',args:['--enable-unsafe-swiftshader']})
 try{
 const page=await browser.newPage({offline:true,viewport:{width:1280,height:800},reducedMotion:'reduce'})
 const errors=[]
 page.on('pageerror',e=>{console.error(e);errors.push(e)})
 page.setDefaultTimeout(10000)
 await page.goto(require('url').pathToFileURL(require('path').resolve(__dirname,'frontend','index.html')).href)
 const wait=async()=>page.waitForFunction(()=>!flight&&!riseFrame)
 const click=async(s,i)=>{await page.locator(s+' button').nth(i).click();await wait()}
 const search=async s=>{await page.fill('#q',s);await page.press('#q','Enter');await wait()}
 await click('#topics',4)
 await page.screenshot({path:require('path').join(__dirname,'frontend','potential.png')})
 for(const [i,n] of ['浅水湾','正商博雅广场','未来路街道'].entries()){
 await click('#tabs',i+1);await search(n)
 for(let j=0;j<7;j++){
 await click('#topics',j)
 const result=await page.evaluate(()=>[mode,topic,selected?.name,id('metrics').innerText,bars.length,bars.every(o=>isFinite(o.a.height)&&o.a.height>0),id('metric').textContent])
 console.log(i,j,result[2],result[3],result[4])
 assert.equal(result[0],i+1);assert.equal(result[1],j);assert.ok(result[2].includes(n));assert.ok(result[3].length>0&&!result[3].includes('模拟')&&!/NaN|undefined|Infinity/.test(result[3]));assert.ok(result[5])
 if(i===1&&j===2)await page.screenshot({path:require('path').join(__dirname,'frontend','income.png')})
 }
 }
 console.log(await page.evaluate(()=>scales))
 await page.setViewportSize({width:390,height:844});await click('#topics',5);await page.screenshot({path:require('path').join(__dirname,'frontend','mobile.png')})
 await click('#tabs',0);assert.equal(errors.length,0)
 }finally{await browser.close()}
})()
