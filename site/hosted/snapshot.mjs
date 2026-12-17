import factory from '@libav.js/variant-mediarecorder-transcoder/dist/libav-4.10.6.1.1-mediarecorder-transcoder.asm.js';
async function deflate(bytes) {
  const compressed = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(compressed).arrayBuffer());
}
import { Buffer } from 'node:buffer';
import { demux } from './media.mjs';

// One decoder per compact viewer, used only for an explicit still-image request.
// The statically compiled JS variant needs neither eval nor runtime WASM compilation.
let engine, queued=0, queue = Promise.resolve();
const crcTable = Uint32Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
const crc = b => { let n=0xffffffff;for(const x of b)n=crcTable[(n^x)&255]^(n>>>8);return(n^0xffffffff)>>>0; };
function chunk(kind, data) {
  const body=Buffer.concat([Buffer.from(kind),Buffer.from(data)]), header=Buffer.alloc(4), tail=Buffer.alloc(4);
  header.writeUInt32BE(data.length);tail.writeUInt32BE(crc(body));return Buffer.concat([header,body,tail]);
}
async function png(frame) {
  const width=Math.min(320,frame.width),height=Math.max(1,Math.round(frame.height*width/frame.width));
  if (![0,12].includes(frame.format) || frame.width>4096 || frame.height>2160) throw Error('Unsupported picture format.');
  const raw=Buffer.alloc(height*(1+width*3)), clamp=n=>Math.max(0,Math.min(255,Math.round(n)));
  const [Y,U,V]=frame.data, full=frame.format===12;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const sy=Math.min(frame.height-1,Math.floor(y*frame.height/height)),sx=Math.min(frame.width-1,Math.floor(x*frame.width/width));
    const l=full?Y[sy][sx]:(Y[sy][sx]-16)*1.164384,u=U[sy>>1][sx>>1]-128,v=V[sy>>1][sx>>1]-128;
    const at=y*(1+width*3)+1+x*3;
    raw[at]=clamp(l+(full?1.402:1.596027)*v);raw[at+1]=clamp(l-(full?.344136:.391762)*u-(full?.714136:.812968)*v);raw[at+2]=clamp(l+(full?1.772:2.017232)*u);
  }
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',await deflate(raw)),chunk('IEND',new Uint8Array())]);
}
export function decodeSnapshot(accessUnit) {
  if(queued>=8)return Promise.reject(Error('Picture service is busy.'));
  queued++;
  const pending=queue.then(async()=>{
    const lib=await(engine??=factory({print(){},printErr(){},noInitialRun:true}));
    const [,ctx,pkt,frame]=await lib.ff_init_decoder('h264');
    try {
      const pictures=await lib.ff_decode_multi(ctx,pkt,frame,[{data:accessUnit,pts:0,dts:0,flags:1}],true);
      if(!pictures.length)throw Error('No picture received.');
      return png(pictures[0]);
    } finally {await lib.ff_free_decoder(ctx,pkt,frame);}
  });
  queue=pending.then(()=>{queued--;},()=>{queued--;});return pending;
}
export async function cameraSnapshot({ticket,preview,connect,signal}) {
  let feed, settled=false,timer,total=0, headers=[];
  let resolve,reject;
  const picture=new Promise((r,j)=>{resolve=r;reject=j;});
  picture.catch(()=>{});
  const done=(bytes,error)=>{if(settled)return;settled=true;clearTimeout(timer);feed?.stop();error?reject(Error('Current picture unavailable.')):resolve(bytes);};
  const parser=demux(({data})=>{
    const starts=[];
    for(let i=2;i<data.length-1;i++)if(data[i]===1&&data[i-1]===0&&data[i-2]===0)starts.push(i-2);
    const types=starts.map(i=>data[i+3]&31);
    if(types.includes(5)){
      const full=Buffer.concat([...headers,Buffer.from(data)]);done(full);
    }else{
      for(let n=0;n<starts.length;n++)if([7,8].includes(types[n]))headers.push(Buffer.from(data.subarray(starts[n],starts[n+1]??data.length)));
      if(headers.reduce((n,b)=>n+b.length,0)>65536)done(null,true);
    }
  });
  timer=setTimeout(()=>done(null,true),12000);
  const abort=()=>done(null,true);
  if(signal?.aborted)throw Error('Request canceled.');
  signal?.addEventListener('abort',abort,{once:true});
  try {
    feed=await preview({ticket,connect,write(bytes){if((total+=bytes.length)>6_000_000)done(null,true);else parser.push(bytes);return !settled;},onClose:()=>done(null,true)});
    if(settled)feed.stop();
    return await decodeSnapshot(await picture);
  } finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);feed?.stop();}
}
