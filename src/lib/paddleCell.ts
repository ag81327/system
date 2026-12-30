import type {Raster,Cell} from './ocrGrid'
import type {InferenceSession,Tensor} from 'onnxruntime-web'

// Preserve antialiased strokes and decimal points from the original cell.
export function prepareCell(image:Raster,box:Cell,invert=false){
  const {width:w,data}=image
  const inset=Math.max(1,Math.round((box.y1-box.y0)*.06))
  let left=box.x1,right=box.x0,top=box.y1,bottom=box.y0
  for(let y=box.y0+inset;y<box.y1-inset;y++){
    for(let x=box.x0+inset;x<box.x1-inset;x++){
      const value=data[(y*w+x)*4+1]
      if(invert?value<165:value>158) continue
      left=Math.min(left,x);right=Math.max(right,x)
      top=Math.min(top,y);bottom=Math.max(bottom,y)
    }
  }
  if(right<=left || bottom<top) return
  const pad=Math.max(2,Math.round((bottom-top+1)*.24))
  const height=bottom-top+1+2*pad
  const width=right-left+1+2*pad
  const cols=Math.min(640,Math.ceil(width*48/height))
  const pixels=new Float32Array(3*48*cols)
  for(let i=0;i<48;i++) for(let j=0;j<cols;j++){
    const x=left-pad+Math.floor(j*width/cols)
    const y=top-pad+Math.floor(i*height/48)
    const inside=x>=left&&x<=right&&y>=top&&y<=bottom
    for(let c=0;c<3;c++){
      const val=data[(y*w+x)*4+2-c]
      pixels[(c*48+i)*cols+j]=inside?(invert?255-val:val)/127.5-1:1
    }
  }
  return {pixels,cols}
}

export function decodeText(scores:Float32Array,classes:number,keys:string[]){
  if(classes!==keys.length) throw Error('PaddleOCR dictionary mismatch')
  let previous=-1,confidence=0,count=0,text=''
  for(let offset=0;offset<scores.length;offset+=classes){
    let best=0
    for(let k=1;k<classes;k++) if(scores[offset+k]>scores[offset+best]) best=k
    if(best && previous!==best){
      text+=keys[best]
      confidence+=scores[offset+best]
      count++
    }
    previous=best
  }
  return {text:text.normalize('NFKC').trim().replace(/−/g,'-'),confidence:count?Math.round(100*confidence/count):0}
}

export function makeReader(session:InferenceSession,TensorClass:typeof Tensor,dictionary:string){
  const keys=['',...dictionary.trimEnd().split(/\r?\n/),' ']
  return async(image:Raster,box:Cell,invert=false)=>{
    const input=prepareCell(image,box,invert)
    if(!input) return {text:'',confidence:0}
    const tensor=new TensorClass('float32',input.pixels,[1,3,48,input.cols])
    const output=(await session.run({[session.inputNames[0]]:tensor}))[session.outputNames[0]]
    return decodeText(output.data as Float32Array,output.dims[2],keys)
  }
}
