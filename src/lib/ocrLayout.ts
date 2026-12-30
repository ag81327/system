export type Field = 'dia'|'bc'|'ct'|'et1'|'et2'|'et3'|'et4'|'fc'
export type Token = {text:string,bbox:{x0:number,y0:number,x1:number,y1:number}}
export type Position = {field:Field,row:number}
const x = (w:Token)=>(w.bbox.x0+w.bbox.x1)/2
const y = (w:Token)=>(w.bbox.y0+w.bbox.y1)/2
const aliases:Record<string,Field> = {
  dia:'dia',diameter:'dia',直徑:'dia',鏡片直徑:'dia',bc:'bc',basecurve:'bc',基弧:'bc',
  ct:'ct',中心厚度:'ct',中厚:'ct',et1:'et1',et2:'et2',et3:'et3',et4:'et4',
  fc:'fc',pwr:'fc',power:'fc',屈光度:'fc'
}
const summary = /平均|極差|樣本數|判定|標準差|規格|^(avg|mean|range|sd|total|count|n|std)$/i
function clusters<T extends Token>(items:T[], axis:(a:Token)=>number, tolerance:number){
  const result:T[][]=[]
  for(const w of [...items].sort((a,b)=>axis(a)-axis(b))){
    const last=result.at(-1)
    if(last && axis(w)-axis(last[0])<=tolerance) last.push(w)
    else result.push([w])
  }
  return result
}

export function inferLayout<T extends Token>(labels:Token[], numbers:T[]){
  const positions=new Map<T,Position>()
  if(!numbers.length) return positions
  const heights=numbers.map(w=>w.bbox.y1-w.bbox.y0).sort((a,b)=>a-b)
  const h=Math.max(1,heights[Math.floor(heights.length/2)])
  const headers:(Token & {field:Field})[]=[]
  const stops:Token[]=[]
  for(const line of clusters(labels,y,h*.7)){
    line.sort((a,b)=>x(a)-x(b))
    for(let i=0;i<line.length;i++){
      const first=line[i]
      let name=''
      for(let j=i;j<Math.min(line.length,i+5);j++){
        const end=line[j]
        if(j>i && end.bbox.x0-line[j-1].bbox.x1>h*.85) break
        name+=end.text.toLowerCase().replace(/[.\s:_\-：]/g,'')
        const token={text:name,bbox:{...first.bbox,x1:end.bbox.x1}}
        if(summary.test(name)) stops.push(token)
        if(Object.hasOwn(aliases,name)){
          headers.push({...token,field:aliases[name]})
          i=j
          break
        }
      }
    }
  }
  const unique=headers.filter(a=>headers.filter(b=>a.field===b.field).length===1)
  // Stacked sections have a shared label column and a separate summary per section.
  const sections=unique.map(header=>{
    const next=Math.min(...unique.filter(b=>Math.abs(x(b)-x(header))<h*4 && y(b)>y(header)+h).map(y))
    const right=Math.min(...unique.filter(b=>x(b)>x(header)+h*5).map(x))
    const end=Math.min(...stops.filter(b=>Math.abs(x(b)-x(header))<h*4 && y(b)>y(header)+h && y(b)<next).map(y))
    const data=numbers.filter(n=>n.text.includes('.') && x(n)>x(header)+h*2 && x(n)<right-h*2 &&
      y(n)>y(header)+h && y(n)<end-h*.7)
    return {header,end,lines:clusters(data,y,h*.8),cols:clusters(data,x,h*2)}
  })
  if(sections.length>=2 && sections.every(s=>isFinite(s.end) && s.cols.length>=2 && s.lines.length>=2)){
    const reference=sections[0]
    if(sections.some(s=>s.cols.length!==reference.cols.length || s.lines.length!==reference.lines.length)) return positions
    let row=0
    for(let col=0;col<reference.cols.length;col++){
      for(let i=0;i<reference.lines.length;i++){
        const hits=sections.map(s=>s.lines[i].filter(n=>s.cols[col].includes(n)))
        if(hits.every(group=>!group.length)) continue
        hits.forEach((group,j)=>{
          if(group.length===1) positions.set(group[0],{field:sections[j].header.field,row})
        })
        row++
      }
    }
    return positions
  }
  const valid=numbers.filter(n=>!stops.some(s=>Math.abs(y(s)-y(n))<h*.75)
    && !headers.some(a=>x(n)>=a.bbox.x0 && x(n)<=a.bbox.x1 && Math.abs(y(a)-y(n))<h))
  for(const vertical of [true,false]){
    const along=vertical?y:x, across=vertical?x:y
    for(const group of clusters(unique,along,h*.8)){
      if(group.length<2) continue
      const gap=Math.min(...group.slice(1).map((a,i)=>Math.abs(across(a)-across(group[i]))))
      const limit=Math.min(...[...stops,...headers].filter(s=>along(s)>along(group[0])+h &&
        group.some(a=>Math.abs(across(s)-across(a))<gap*1.6)).map(along))
      const data=valid.filter(n=>along(n)>along(group[0])+h && along(n)<limit-h*.65 &&
        group.some(a=>Math.abs(across(n)-across(a))<Math.min(gap*.49,h*3)))
      const lines=clusters(data,along,vertical?h*.75:h*1.6)
      lines.forEach((line,row)=>{
        for(const a of group){
          const hits=line.filter(n=>Math.abs(across(n)-across(a))<Math.min(gap*.49,h*3))
          if(hits.length===1 && !positions.has(hits[0])) positions.set(hits[0],{field:a.field,row})
        }
      })
    }
    if(positions.size) break
  }
  return positions
}

export type Region={left:number,top:number,right:number,bottom:number,rows:number,cols:number,down:boolean,start:number,field:Field}
export function mapRegion<T extends Token>(items:T[],r:Region){
  const cells=new Map<number,T[]>()
  for(const w of items){
    const col=Math.floor((x(w)-r.left)*r.cols/(r.right-r.left))
    const row=Math.floor((y(w)-r.top)*r.rows/(r.bottom-r.top))
    if(!(col>=0 && col<r.cols && row>=0 && row<r.rows)) continue
    const index=r.start-1+(r.down?col*r.rows+row:row*r.cols+col)
    cells.set(index,[...(cells.get(index)??[]),w])
  }
  return [...cells].flatMap(([row,hits])=>hits.length===1?[{word:hits[0],row,field:r.field}]:[])
}
