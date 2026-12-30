export type Reading={text:string,confidence:number}
export type Comparison={paddle:string,tesseract:string,review:boolean}
export function compareReadings(paddle:Reading,tesseract:Reading){
  const number=(s:string)=>/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(s)
  const primary=number(paddle.text)
  const agree=primary && number(tesseract.text) && Number(paddle.text)===Number(tesseract.text)
  const result=primary?paddle:tesseract
  return {
    ...result,
    confidence:agree?Math.max(paddle.confidence,tesseract.confidence):Math.min(60,result.confidence),
    comparison:{paddle:paddle.text,tesseract:tesseract.text,review:!agree}
  }
}

export function checkStatistics(values:number[],text:string,range:boolean){
  if(!values.length || !/^[+-]?\d+(?:\.\d+)?$/.test(text)) return
  const computed=range?Math.max(...values)-Math.min(...values):values.reduce((a,b)=>a+b,0)/values.length
  const places=text.split('.')[1]?.length??0
  return Math.abs(computed-Number(text))<=.5*10**(-places)+1e-9
}
