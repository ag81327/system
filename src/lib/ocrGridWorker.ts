import type {Worker} from 'tesseract.js'
import {cropCell,findGrid,readGrid,sectionBands} from './ocrGrid'

export async function scanGrid(img:HTMLImageElement,worker:Worker,chinese:boolean,progress:(n:number)=>void){
  const canvas=document.createElement('canvas')
  canvas.width=img.naturalWidth
  canvas.height=img.naturalHeight
  if(canvas.width*canvas.height>15000000) return
  const ctx=canvas.getContext('2d')
  if(!ctx) return
  ctx.drawImage(img,0,0)
  const image=ctx.getImageData(0,0,canvas.width,canvas.height)
  if(!findGrid(image) && !sectionBands(image).length) return
  const t=await import('tesseract.js')
  const english=chinese?await t.createWorker('eng',1,{langPath:window.location.origin}):worker
  try{
    let paddle=await import("./paddleRuntime").then(m=>m.loadReader()).catch(err=>{console.warn("PaddleOCR 載入失敗",err);return undefined})
    const recognize=async(w:Worker,numeric:boolean,retry=false)=>{
      await w.setParameters({tessedit_pageseg_mode:retry?t.PSM.SINGLE_WORD:t.PSM.SINGLE_LINE,
        tessedit_char_whitelist:numeric?'0123456789.+-':''})
      const {data}=await w.recognize(canvas)
      return {text:data.text.trim().replace(/\s+/g,numeric?' ':'').replace(/−/g,'-'),confidence:data.confidence}
    }
    return await readGrid(image,async (box,mode)=>{
      if(mode==='paddle' || mode==='label' || mode==='header'){
        if(paddle){
          try{
            const p=await paddle(image,box,mode==='header')
            if(mode==='paddle'||(p.confidence>=85 && p.text && (mode==='label'||/^(DIA|BC|CT|PWR|FC|ET-?[1-4])$/i.test(p.text)))) return p
          }catch(error){
            console.warn('PaddleOCR 執行失敗',error)
            paddle=undefined
          }
        }
        if(mode==='paddle') return {text:'',confidence:-1}
      }
      const crop=cropCell(image,box,mode==='header',mode==='retry')
      canvas.width=crop.width
      canvas.height=crop.height
      const pixels=ctx.createImageData(canvas.width,canvas.height)
      pixels.data.set(crop.data)
      ctx.putImageData(pixels,0,0)
      if(mode==='header'){
        const result=await recognize(english,false)
        if(/^(DIA|BC|CT|PWR|FC|ET-?[1-4])$/i.test(result.text)) return result
      }
      if(mode==='header'||mode==='label') return recognize(worker,false)
      return recognize(english,true,mode==='retry')
    },progress)
  }finally{
    if(chinese) await english.terminate()
    else await worker.setParameters({tessedit_char_whitelist:''})
  }
}
