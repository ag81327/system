export type Field = 'dia'|'bc'|'ct'|'et1'|'et2'|'et3'|'et4'|'fc'
export type Token = {text:string,bbox:{x0:number,y0:number,x1:number,y1:number}}

// Keep the original word boundaries so labels such as BC, ET1 and 第2片
// cannot become measurements by discarding their letters.
export function measurementText(token:Token, tokens:Token[]):string | undefined {
  const text=token.text.normalize('NFKC').replace(/^−/,'-')
  if(!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) || !Number.isFinite(Number(text))) return
  const a=token.bbox
  const h=a.y1-a.y0
  for(const other of tokens){
    if(other===token) continue
    const b=other.bbox
    if(Math.min(a.y1,b.y1)-Math.max(a.y0,b.y0)<h*.5) continue
    const gap=Math.max(a.x0-b.x1,b.x0-a.x1)
    if(gap>h*.45) continue
    const label=other.text.normalize('NFKC')
    if(b.x0<a.x0 && /(?:第|#|ET-?|No\.?|LOT|[+−-])$/i.test(label)) return
    if(b.x0>=a.x1 && /^(片|度|號|組|次|\/|%)/.test(label)) return
    if(gap<h*.16 && /[\p{L}#\/]/u.test(label)) return
  }
  return text
}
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

type Point={x:number,y:number}
export function dragRegion(a:Point,b:Point){
  return {left:Math.min(a.x,b.x),top:Math.min(a.y,b.y),right:Math.max(a.x,b.x),bottom:Math.max(a.y,b.y)}
}
export type Region=ReturnType<typeof dragRegion>
export function cropBounds(region:Region,width:number,height:number){
  const x=Math.floor(region.left*width),y=Math.floor(region.top*height)
  return {x,y,width:Math.ceil(region.right*width)-x,height:Math.ceil(region.bottom*height)-y}
}
export function shiftBox(b:Token['bbox'],x:number,y:number){
  return {x0:b.x0+x,y0:b.y0+y,x1:b.x1+x,y1:b.y1+y}
}
