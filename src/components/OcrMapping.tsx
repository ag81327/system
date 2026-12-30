import React from 'react'
import {type Field} from '../lib/ocrLayout'
import type {OCRWordResult} from '../lib/ocrService'

export type Match={word:OCRWordResult,field:Field,row:number}
type Props={words:OCRWordResult[],apply:(matches:Match[])=>void}
export function OcrMapping({words,apply}:Props){
  const matches=words.flatMap(word=>word.field && word.row!==undefined?[{word,field:word.field,row:word.row}]:[])
  const ready=matches.filter(m=>!m.word.comparison?.review)
  const compared=words.filter(w=>w.comparison).length
  if(!words.length) return null
  return <div className="rounded-xl bg-indigo-50 p-2 text-xs text-indigo-950 space-y-2">
    <div>{compared?'PaddleOCR + Tesseract 已比對 '+compared+' 格':'Tesseract 全文或備援辨識'}
      {ready.length<matches.length && <strong className="text-amber-800"> · {matches.length-ready.length} 格待核對，批次略過</strong>}
    </div>
    <div className="flex flex-wrap gap-2 items-center">
      {!!matches.length && <button type="button" disabled={!ready.length}
        className="rounded bg-indigo-700 text-white px-2 py-1 disabled:opacity-40" onClick={()=>apply(ready)}>填入空白格（{ready.length} 筆候選）</button>}
      <span className="text-amber-800">橘色為信心低於 80，請核對</span>
    </div>
    {!!matches.length && <div className="max-h-16 overflow-auto flex flex-wrap gap-x-3 font-mono bg-white rounded p-1">
      {matches.map(({word,row,field})=><span key={word.id} className={word.confidence<80?'text-amber-700':''}>#{row+1} {field.toUpperCase()} {word.comparison?.review ? 'Paddle '+(word.comparison.paddle||'未讀出')+' / Tesseract '+(word.comparison.tesseract||'未讀出') : word.text}</span>)}
    </div>}
  </div>
}
