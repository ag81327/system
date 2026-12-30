/// <reference types="vite/client" />
import * as ort from 'onnxruntime-web/wasm'
import wasm from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url'
import model from '../../node_modules/@gutenye/ocr-models/assets/ch_PP-OCRv4_rec_infer.onnx?url'
import dictionary from '../../node_modules/@gutenye/ocr-models/assets/ppocr_keys_v1.txt?raw'
import {makeReader} from './paddleCell'

async function initialize(){
  ort.env.wasm.numThreads=1
  ort.env.wasm.wasmPaths={wasm:new URL(wasm,document.baseURI).href}
  const session=await ort.InferenceSession.create(model,{executionProviders:['wasm']})
  return makeReader(session,ort.Tensor,dictionary)
}

let pending:ReturnType<typeof initialize>|undefined
export function loadReader(){
  return pending??=initialize().catch(error=>{pending=undefined;throw error})
}
