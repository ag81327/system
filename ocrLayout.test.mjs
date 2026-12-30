import {test} from 'node:test'
import assert from 'node:assert/strict'
import {inferLayout,dragRegion,cropBounds,shiftBox} from './src/lib/ocrLayout.ts'
const w=(text,x,y)=>({text,bbox:{x0:x-10,x1:x+10,y0:y-5,y1:y+5}})
for(const transpose of [false,true]) test(transpose?'rows':'columns',()=>{
  const t=(s,x,y)=>transpose?w(s,y,x):w(s,x,y)
  const labels=[t('直徑',50,30),t('PWR',110,30),t('平均值',0,140)]
  const nums=[t('14.00',50,70),t('0.00',110,70),t('-2.00',110,110),t('14.00',50,140)]
  const result=inferLayout(labels,nums)
  assert.equal(result.size,3)
  assert.deepEqual(result.get(nums[2]),{field:'fc',row:1})
})
test('reverse drag scales to original and restores local OCR coordinates',()=>{
  const region=dragRegion({x:.75,y:.8},{x:.125,y:.2})
  const box=cropBounds(region,1600,900)
  assert.deepEqual(box,{x:200,y:180,width:1000,height:540})
  assert.deepEqual(shiftBox({x0:10,y0:5,x1:60,y1:30},box.x,box.y),{x0:210,y0:185,x1:260,y1:210})
})
test('two panels with four sections and one missing sample',()=>{
  const labels=[],nums=[]
  for(const [name,x,y] of [['DIA',100,200],['BC',100,540],['CT',860,120],['PWR',860,460]]){
    labels.push(w(name,x,y),w('平均值',x,y+210))
    for(let c=1;c<=6;c++) for(let r=1;r<=6;r++){
      if(c!==2||r!==6) nums.push(w('1.00',x+c*100,y+r*30))
    }
  }
  const result=inferLayout(labels,nums)
  assert.equal(result.size,140)
  assert.deepEqual(result.get(nums.at(-1)),{field:'fc',row:34})
})
import {measurementText} from './src/lib/ocrLayout.ts'
test('exclude mixed labels and split sample identifiers',()=>{
  for(const text of ['直徑','BC','DIA','ET1','第2片','LOT123','0度','A1.25','2026/12/14','—']){
    assert.equal(measurementText(w(text,0,0),[]),undefined)
  }
  const digit=w('2',50,50)
  for(const adjacent of [w('第',27,50),w('片',73,50),w('ET',27,50),w('#',27,50)]){
    assert.equal(measurementText(digit,[digit,adjacent]),undefined)
  }
})
test('preserve signed measurements, zero and full-width digits',()=>{
  for(const [raw,expected] of [['−0.20','-0.20'],['0.00','0.00'],['０．０６２','0.062'],['.075','.075'],['+1.25','+1.25'],['8','8']]){
    assert.equal(measurementText(w(raw,50,50),[w('BC',10,50)]),expected)
  }
})

import {readGrid} from './src/lib/ocrGrid.ts'
test('ruled report skips embedded averages and keeps marks separate',async()=>{
  const width=640,height=330
  const data=new Uint8ClampedArray(width*height*4).fill(255)
  function paint(x,y,w,h,color){
    for(let j=y;j<y+h;j++) data.fill(color,4*(j*width+x),4*(j*width+x+w))
  }
  paint(10,20,600,40,70)
  for(let x=10;x<=610;x+=100) paint(x,60,2,242,196)
  for(let y=60;y<=300;y+=20) paint(10,y,602,2,196)
  paint(532,70,3,6,60)
  const result=await readGrid({data,width,height},async(b,m)=>{
    const col=Math.floor(b.x0/100)
    const row=Math.floor((b.y0-60)/20)
    const text=m==='header'?['片號','DIA','BC','CT','PWR','毛邊'][col]:
      m==='label'?([6,11].includes(row)?'平均':String(row+1)):
      ['','14.20','8.80','0.086','-0.22'][col]
    return {text,confidence:95}
  },()=>{})
  assert.equal(result.words.length,40)
  assert.equal(result.words.at(-1).row,9)
  assert.equal(result.tags.filter(t=>t.kind==='summary').length,2)
  assert.equal(result.tags.filter(t=>t.kind==='mark').length,1)
})

test('single measurement across groups with faint lines, missing sample and summary',async()=>{
  const width=740,height=410
  const data=new Uint8ClampedArray(width*height*4).fill(255)
  function paint(x,y,w,h,v){
    for(let j=y;j<y+h;j++) data.fill(v,4*(j*width+x),4*(j*width+x+w))
  }
  for(const y of [10,70]){
    paint(10,y,720,30,72)
    for(let x=130;x<730;x+=100)paint(x,y,1,30,170)
  }
  for(let y=130;y<410;y+=30)paint(10,y,720,1,233)
  const grid=await readGrid({width,height,data},async(b,m)=>{
    const i=Math.round((b.y0-100)/30)
    const c=Math.floor((b.x0-130)/100)
    const text=m==='header'?(b.y0===70?'DIA':'度數'):m==='label'?(i===6?'平均值':'第'+(i+1)+'片'):
      (c===1 && i===5?'—':'14.20')
    return {text,confidence:97}
  },()=>{})
  assert.equal(grid.words.length,35)
  assert.ok(grid.words.every(w=>w.field==='dia'))
  assert.equal(grid.words[11].row,12)
  assert.equal(grid.words.at(-1).row,35)
  assert.equal(grid.tags.filter(t=>t.kind==='missing').length,1)
})

import {compareReadings,checkStatistics} from './src/lib/ocrConsensus.ts'
test('engine disagreement requires review even with high scores',()=>{
  const compare=(a,b)=>compareReadings({text:a,confidence:99},{text:b,confidence:98})
  assert.equal(compare('+0.18','0.18').comparison.review,false)
  assert.equal(compare('-0.18','0.18').comparison.review,true)
  assert.equal(compare('','0.00').comparison.review,true)
  assert.equal(compare('14.20','1420').comparison.review,true)
})
test('reported precision determines mean and range tolerance',()=>{
  const values=[14.10,14.15,14.10,14.15,14.18,14.20]
  assert.equal(checkStatistics(values,'14.147',false),true)
  assert.equal(checkStatistics(values,'0.10',true),true)
  assert.equal(checkStatistics(values,'14.150',false),false)
  assert.equal(checkStatistics([],'0.00',false),undefined)
})
