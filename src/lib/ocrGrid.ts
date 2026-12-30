import {compareReadings,checkStatistics,type Comparison} from './ocrConsensus.ts'
﻿import type { Field, Token } from './ocrLayout'

export type Raster = {width:number,height:number,data:Uint8ClampedArray}
export type Cell = Token['bbox']
export type GridTag = Token & {kind:'header'|'mark'|'summary'|'missing'|'label'|'warning'|'verified'}
type Read = (cell:Cell, mode:'header'|'label'|'number'|'retry'|'paddle')=>Promise<{text:string,confidence:number}>
type Band = {start:number,end:number}

function bands(count:number, dark:(i:number)=>boolean){
  const result:Band[]=[]
  for(let i=0;i<count;i++){
    if(!dark(i)) continue
    const last=result.at(-1)
    if(last && i-last.end<=2) last.end=i
    else result.push({start:i,end:i})
  }
  return result
}

export function findGrid(image:Raster){
  const {width:w,height:h,data}=image
  const dark=(x:number,y:number)=>data[(y*w+x)*4+1]<223
  const horizontal=bands(h,y=>{
    let hits=0
    for(let x=0;x<w;x+=2) if(dark(x,y)) hits++
    return hits>w*.29
  })
  const head=horizontal.find(b=>b.end-b.start>=Math.max(10,h*.022))
  if(!head) return
  const lines=horizontal.slice(horizontal.indexOf(head))
  if(lines.length<3 || lines.length>101) return
  const bottom=lines.at(-1)!.end
  const vertical=bands(w,x=>{
    let hits=0
    for(let y=head.end+1;y<bottom;y++) if(dark(x,y)) hits++
    return hits>(bottom-head.end)*.78
  })
  if(vertical.length<4 || vertical.length>41) return
  const columns=vertical.slice(1).map((b,i)=>({x0:vertical[i].end+1,x1:b.start}))
  const rows=lines.slice(1).map((b,i)=>({y0:lines[i].end+1,y1:b.start}))
  if(rows.some(r=>r.y1-r.y0<9)||columns.some(c=>c.x1-c.x0<10)) return
  return {columns,rows,head}
}

// Threshold only within cell interiors. Dark headers use white lettering.
export function cropCell(image:Raster,b:Cell,invert:boolean,retry=false){
  const inset=Math.max(1,Math.round((b.y1-b.y0)*.04))
  const w=b.x1-b.x0-2*inset,h=b.y1-b.y0-2*inset
  const scale=Math.max(1,Math.min(4,Math.round(88/h)))
  const width=w*scale+24,height=h*scale+24
  const data=new Uint8ClampedArray(width*height*4).fill(255)
  let ink=0
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    const value=image.data[((b.y0+y+inset)*image.width+b.x0+x+inset)*4+1]
    if(invert ? value<170 : value>(retry?185:152)) continue
    ink++
    for(let j=0;j<scale;j++) for(let i=0;i<scale;i++){
      const k=((12+y*scale+j)*width+12+x*scale+i)*4
      data[k]=data[k+1]=data[k+2]=0
    }
  }
  return {width,height,data,density:ink/(w*h)}
}

const fields:Record<string,Field>={DIA:'dia',BC:'bc',CT:'ct',PWR:'fc',FC:'fc',ET1:'et1',ET2:'et2',ET3:'et3',ET4:'et4',直徑:'dia',基弧:'bc',中心厚度:'ct',屈光度:'fc'}
async function readNumber(bbox:Cell,read:Read):Promise<{text:string,confidence:number,comparison?:Comparison}|undefined>{
  let result=await read(bbox,'number')
  const valid=(s:string)=>/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(s)
  if(!valid(result.text)||result.confidence<75||!result.text.includes('.')){
    const retry=await read(bbox,'retry')
    const disagree=retry.text!==result.text
    if(valid(retry.text) && (!valid(result.text)||retry.confidence>result.confidence)) result=retry
    if(disagree) result.confidence=Math.min(60,result.confidence)
  }
  const primary=await read(bbox,'paddle')
  const combined=primary.confidence>=0?compareReadings(primary,result):result
  return valid(combined.text)?combined:undefined
}

// A dark section title above a matrix of samples. Use the light dividers
// inside the title, since the outer border and body lines can be very faint.
export function sectionBands({width:w,height:h,data}:Raster){
  return bands(h,y=>{
    let count=0
    for(let x=0;x<w;x+=2) if(data[(y*w+x)*4+1]<128) count++
    return count>w*.31
  }).filter(b=>b.end-b.start>=10)
}

async function readSections(image:Raster,read:Read,progress:(n:number)=>void){
  const {width:w,height:h,data}=image
  const green=(x:number,y:number)=>data[(y*w+x)*4+1]
  const bars=sectionBands(image)
  const tags:GridTag[]=[]
  const words:(Token & {field:Field,row:number,confidence:number,numericValue:number,comparison?:Comparison})[]=[]
  const seen=new Set<Field>()
  for(const [bi,bar] of bars.entries()){
    const size=bar.end-bar.start+1
    const mid=Math.floor((bar.start+bar.end)/2)
    const inside=bands(w,x=>{
      let count=0
      for(let y=bar.start+1;y<bar.end;y++) if(green(x,y)<145) count++
      return count>size*.48
    })
    if(!inside.length) continue
    const left=inside[0].start,right=inside.at(-1)!.end+1
    const separators=bands(w,x=>{
      if(x<=left+size*.2 || x>=right-size*.2) return false
      let count=0
      for(let y=bar.start+1;y<bar.end;y++) if(green(x,y)>green(left+3,mid)+24) count++
      return count>size*.68
    })
    const edges=[left,...separators.map(b=>Math.round((b.start+b.end)/2)),right]
    if(edges.length<3 || edges.length>42 || edges.some((x,i)=>i && x-edges[i-1]<size*.55)) continue
    const columns=edges.slice(1).map((x,i)=>({x0:edges[i]+1,x1:x-1}))
    const bbox={...columns[0],y0:bar.start,y1:bar.end+1}
    // A section bar labels only the first cell. A normal column header
    // contains other names, even if the first one happens to be DIA.
    if(columns.slice(1).some(c=>cropCell(image,{...c,y0:bar.start,y1:bar.end+1},true).density>.008)) continue
    const name=(await read(bbox,'header')).text.toUpperCase().replace(/[.\s:-]/g,'')
    if(!Object.hasOwn(fields,name)) continue
    const field=fields[name]
    if(seen.has(field)) return
    seen.add(field)
    const end=bars[bi+1]?.start??h
    // Locate local intensity dips across most of the table, including gray-on-gray rules.
    const radius=Math.max(2,Math.round(size*.09))
    const rules=bands(end,y=>{
      if(y<=bar.end+radius || y+radius>=end) return false
      let count=0
      for(let x=left;x<right;x+=2){
        if(green(x,y)+7<Math.min(green(x,y-radius),green(x,y+radius))) count++
      }
      return count>(right-left)*.26
    })
    const ys=[bar.end+1,...rules.map(b=>Math.round((b.start+b.end)/2)),end]
    const rows:{y0:number,y1:number}[]=[]
    let summaryIndex=-1
    tags.push({kind:'header',bbox,text:name})
    for(let i=1;i<ys.length && i<=101;i++){
      const r={y0:ys[i-1]+1,y1:ys[i]-1}
      if(r.y1-r.y0<size*.48 || r.y1-r.y0>size*1.8) break
      const label={...columns[0],...r}
      const text=(await read(label,'label')).text.replace(/\s/g,'')
      const tinted=columns.slice(1).filter(c=>{
        const k=(Math.floor((r.y0+r.y1)/2)*w+c.x0+3)*4
        return Math.abs(data[k]-data[k+1])>10
      }).length
      if(/平均|合計|總計|樣本|極差|判定|avg|mean|total|range/i.test(text) || tinted>(columns.length-1)*.6){
        summaryIndex=i
        tags.push({kind:'summary',bbox:label,text:text||'統計列'})
        break
      }
      tags.push({kind:'label',bbox:label,text:text||'片號待核對'})
      rows.push(r)
    }
    if(!rows.length || rows.length*(columns.length-1)>500) continue
    const top=bars[0]
    if(bi>0 && !tags.some(t=>t.bbox.y0===top.start)){
      for(const column of columns.slice(1)){
        const group={...column,y0:top.start,y1:top.end+1}
        const title=(await read(group,'header')).text
        if(title) tags.push({kind:'header',bbox:group,text:title})
      }
    }
    const checks:{range:boolean,y0:number,y1:number}[]=[]
    if(summaryIndex>0){
      for(let i=summaryIndex;i<=summaryIndex+1 && i<ys.length;i++){
        const r={y0:ys[i-1]+1,y1:ys[i]-1}
        if(r.y1-r.y0<9) continue
        const text=(await read({...columns[0],...r},'label')).text.replace(/\s/g,'')
        if(/平均|avg|mean|極差|range/i.test(text)) checks.push({...r,range:/極差|range/i.test(text)})
      }
    }
    for(let c=1;c<columns.length;c++){
      progress((bi+(c-1)/(columns.length-1))/bars.length)
      const start=words.length
      for(const [i,r] of rows.entries()){
        const cell={...columns[c],...r}
        const row=(c-1)*rows.length+i
        const result=await readNumber(cell,read)
        if(!result){
          tags.push({kind:'missing',bbox:cell,text:'缺測或待核對'})
          continue
        }
        words.push({...result,bbox:cell,field,row,numericValue:Number(result.text)})
      }
      for(const {range,y0,y1} of checks){
        const bbox={...columns[c],y0,y1}
        const expected=await readNumber(bbox,read)
        if(!expected || expected.comparison?.review) continue
        const group=words.slice(start)
        const ok=checkStatistics(group.map(v=>v.numericValue),expected.text,range)
        if(ok===undefined) continue
        tags.push({kind:ok?'verified':'warning',bbox,text:(range?'極差':'平均')+expected.text+(ok?' 一致':' 不符')})
        if(!ok) for(const w of group){
          w.confidence=Math.min(w.confidence,60)
          if(w.comparison) w.comparison.review=true
        }
      }
    }
  }
  if(words.length) return {words,tags}
}

export async function readGrid(image:Raster,read:Read,progress:(n:number)=>void){
  const sections=await readSections(image,read,progress)
  if(sections) return sections
  const grid=findGrid(image)
  if(!grid) return
  const {columns,rows,head}=grid
  const tags:GridTag[]=[]
  const mapped=new Map<number,Field>()
  const headers:string[]=[]
  for(const [i,c] of columns.entries()){
    // Merged defect heading above individual defect names.
    let y0=head.start
    for(let y=head.start+Math.floor((head.end-head.start)*.3);y<head.end-(head.end-head.start)*.3;y++){
      let light=0
      for(let x=c.x0;x<c.x1;x++) if(image.data[(y*image.width+x)*4+1]>155) light++
      if(light>(c.x1-c.x0)*.85) y0=y+1
    }
    const bbox={...c,y0,y1:head.end}
    const text=(await read(bbox,'header')).text.replace(/\s/g,'')
    headers.push(text)
    const key=text.toUpperCase().replace(/[.:-]/g,'')
    if(Object.hasOwn(fields,key)) mapped.set(i,fields[key])
    tags.push({kind:'header',bbox,text:text||'未辨識'})
  }
  if(mapped.size<2 || new Set(mapped.values()).size!==mapped.size) return
  const first=Math.min(...mapped.keys()),last=Math.max(...mapped.keys())
  const words:(Token & {field:Field,row:number,confidence:number,numericValue:number,comparison?:Comparison})[]=[]
  let row=0
  for(const [i,r] of rows.entries()){
    progress(i/rows.length)
    const indexCell={...columns[Math.max(first-1,0)],...r}
    const index=first?(await read(indexCell,'label')).text.replace(/\s/g,''):''
    // The report shades summary cells green/red; require a shared tint and no sample number.
    let tinted=0
    for(const col of mapped.keys()){
      const k=((r.y0+Math.floor((r.y1-r.y0)/2))*image.width+columns[col].x0+3)*4
      if(Math.abs(image.data[k]-image.data[k+1])>10) tinted++
    }
    if(/平均|合計|總計|樣本數|極差|判定|avg|mean|total/i.test(index) ||
       (first && !/^\d+$/.test(index) && tinted===mapped.size)){
      tags.push({text:index||'疑似統計列',kind:'summary',bbox:indexCell})
      continue
    }
    for(let col=0;col<first-1;col++){
      const bbox={...columns[col],...r}
      const text=(await read(bbox,'label')).text.trim()
      if(text) tags.push({kind:'label',bbox,text})
    }
    if(index) tags.push({text:index,kind:'label',bbox:indexCell})
    for(const [col,field] of mapped){
      const bbox={...columns[col],...r}
      const result=await readNumber(bbox,read)
      if(!result){
        tags.push({kind:'missing',bbox,text:'待核對'})
        continue
      }
      words.push({...result,field,row,bbox,numericValue:Number(result.text)})
    }
    for(let col=last+1;col<columns.length;col++){
      const bbox={...columns[col],...r}
      const {density}=cropCell(image,bbox,false)
      if(density>.003 && density<.075) tags.push({kind:'mark',bbox,text:headers[col]||'疑似勾選'})
    }
    row++
  }
  if(!words.length) return
  return {words,tags}
}
