import React, {useState} from 'react'
import {mapRegion,type Region,type Field} from '../lib/ocrLayout'
import type {OCRWordResult} from '../lib/ocrService'

export type Match={word:OCRWordResult,field:Field,row:number}
export const initialRegion:Region={left:0,right:0,top:0,bottom:0,rows:6,cols:1,down:true,start:1,field:'dia'}
type Props={region:Region,setRegion:(r:Region)=>void,manual:boolean,toggle:()=>void,words:OCRWordResult[],width:number,height:number,apply:(matches:Match[])=>void}
export function OcrMapping({region:r,setRegion,manual,toggle,words,width,height,apply}:Props){
  const [note,setNote]=useState('')
  const patch=(changes:Partial<Region>)=>setRegion({...r,...changes})
  const matches=manual?mapRegion(words,{...r,left:r.left*width,right:r.right*width,top:r.top*height,bottom:r.bottom*height})
    :words.flatMap(word=>word.field && word.row!==undefined?[{word,field:word.field,row:word.row}]:[])
  const key='rd-ocr-region-v1'
  function template(save:boolean){
    try{
      if(save) localStorage.setItem(key,JSON.stringify(r))
      else {
        const data=localStorage.getItem(key)
        if(!data){setNote('尚未儲存框選設定');return}
        const parsed=JSON.parse(data)
        if(!['dia','bc','ct','fc','et1','et2','et3','et4'].includes(parsed.field) ||
          ![parsed.rows,parsed.cols,parsed.start].every(v=>Number.isInteger(v)&&v>0&&v<=500)) throw Error()
        setRegion(parsed)
      }
      setNote(save?'已儲存本機設定':'已套用，請核對格線')
    }catch{setNote('無法存取框選設定')}
  }
  return <div className="rounded-xl bg-indigo-50 p-2 text-xs text-indigo-950 space-y-2">
    <div className="flex flex-wrap gap-2 items-center">
      <button type="button" className="rounded border bg-white px-2 py-1" onClick={toggle}>{manual?'返回自動對應':'手動框選'}</button>
      <span>{manual?'拖曳框住等距數值區，排除標題和統計列':'依標題推算，請核對順序與缺測位置'}</span>
    </div>
    {manual && <div className="flex flex-wrap gap-2 items-center">
      <select aria-label="量測項目" value={r.field} onChange={e=>patch({field:e.target.value as Field})}>
        {['dia','bc','ct','et1','et2','et3','et4','fc'].map(k=><option key={k} value={k}>{k.toUpperCase()}</option>)}
      </select>
      {(['rows','cols','start'] as const).map((k,i)=><label key={k}>{['列數','欄數','起始片號'][i]} <input type="number" className="w-14 bg-white" min={1} max={500} value={r[k]||''} onChange={e=>patch({[k]:Math.max(0,Math.min(500,Math.floor(+e.target.value)))})}/></label>)}
      <select aria-label="填入方向" value={+r.down} onChange={e=>patch({down:e.target.value==='1'})}><option value="1">先往下</option><option value="0">先往右</option></select>
      <button type="button" disabled={!matches.length} onClick={()=>template(true)}>儲存框選</button>
      <button type="button" onClick={()=>template(false)}>套用上次框選</button>{note}
    </div>}
    <div className="flex flex-wrap gap-2 items-center">
      <button type="button" disabled={!matches.length || manual && (!r.start||!r.rows||!r.cols||r.cols*r.rows>500)}
        className="rounded bg-indigo-700 text-white px-2 py-1 disabled:opacity-40" onClick={()=>apply(matches)}>填入空白格（{matches.length} 筆候選）</button>
      {manual && <span>空白或多值格略過，保留片號，最多 500 格</span>}
      <span className="text-amber-800">橘色為信心低於 80，請核對</span>
    </div>
    {!!matches.length && <div className="max-h-16 overflow-auto flex flex-wrap gap-x-3 font-mono bg-white rounded p-1">
      {matches.map(({word,row,field})=><span key={word.id} className={word.confidence<80?'text-amber-700':''}>#{row+1} {field.toUpperCase()} {word.text}</span>)}
    </div>}
  </div>
}
