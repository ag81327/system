import {test} from 'node:test'
import assert from 'node:assert/strict'
import {inferLayout,mapRegion} from './src/lib/ocrLayout.ts'
const w=(text,x,y)=>({text,bbox:{x0:x-10,x1:x+10,y0:y-5,y1:y+5}})
for(const transpose of [false,true]) test(transpose?'rows':'columns',()=>{
  const t=(s,x,y)=>transpose?w(s,y,x):w(s,x,y)
  const labels=[t('直徑',50,30),t('PWR',110,30),t('平均值',0,140)]
  const nums=[t('14.00',50,70),t('0.00',110,70),t('-2.00',110,110),t('14.00',50,140)]
  const result=inferLayout(labels,nums)
  assert.equal(result.size,3)
  assert.deepEqual(result.get(nums[2]),{field:'fc',row:1})
})
test('manual region leaves gaps and rejects ambiguous cells',()=>{
  const region={left:0,right:100,top:0,bottom:100,cols:2,rows:2,start:3,field:'ct',down:true}
  const nums=[w('0',25,25),w('1',75,25),w('2',75,75),w('3',80,75)]
  assert.deepEqual(mapRegion(nums,region).map(m=>m.row),[2,4])
  assert.deepEqual(mapRegion(nums,{...region,down:false}).map(m=>m.row),[2,3])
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
