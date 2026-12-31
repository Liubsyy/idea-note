import { type ReactNode, useEffect, useRef, useState } from "react";
import { Copy, Download, Image, Paperclip, RefreshCw, Send, TextCursorInput, Trash2 } from "lucide-react";
import "./clipboard.css";

type Clip = { id:string; device:string; name:string; content:string; created:number; bytes:number };
type Page = { items?:Clip[]; version:string };
type Transport = (url:string, init:{method:string; headers:Record<string,string>; body?:string})=>Promise<Response>;
type Props = {
  ownerLabel?:string;
  tr?:(key:string)=>string;
  device:"desktop"|"mobile"|"admin";
  connect:()=>Promise<{url:string;key?:string}>;
  transport:Transport;
  copy?:(text:string)=>Promise<void>;
  insert?:(text:string)=>void|Promise<void>;
  windowActions?:ReactNode;
  refreshKey?:number;
  save:(name:string,bytes:Uint8Array)=>Promise<string>;
};
const imageType = (name:string) => /\.(png|jpg|jpeg|webp|gif)$/i.exec(name)?.[1].toLowerCase();
function encode(file:File) {
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result).split(",")[1]);
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(file);
  });
}
export function Clipboard({windowActions,refreshKey,ownerLabel,tr=(key)=>key,device,connect,transport,copy,insert,save}:Props) {
  const admin=device==="admin";
  const [items,setItems]=useState<Clip[]>([]);
  const [filter,setFilter]=useState(0);
  const [text,setText]=useState("");
  const [file,setFile]=useState<File>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [status,setStatus]=useState(tr("连接中…"));
  const [preview,setPreview]=useState({id:"",src:""});
  const version=useRef("");
  const serial=useRef(0);
  const input=useRef<HTMLInputElement>(null);
  const [pendingClear,setPendingClear]=useState<string[]>([]);
  const [refreshing,setRefreshing]=useState(false);
  const [deleting,setDeleting]=useState("");
  async function request<T>(suffix="",method="GET",body?:string):Promise<T>{
    const {url,key}=await connect();
    const headers:Record<string,string>={"Content-Type":"application/json"};
    if(admin) {
      headers["X-Share-CSRF"]="1";
    } else {
      if(!key) throw Error(tr("请先配置分享服务和发布密钥"));
      headers.Authorization="Bearer "+key;
    }
    const response=await transport(url+suffix,{method,headers,body});
    if(!response.ok) {
      if(response.status===401){setPendingClear([]);setItems([]);version.current="";setPreview({id:"",src:""});}
      throw Error(tr(({401:"授权失效，请检查登录或发布密钥",404:"记录不存在或服务需要升级",409:"容量已满，请删除旧记录",413:"内容超出大小限制"} as Record<number,string>)[response.status] || "请求失败")+" "+response.status);
    }
    return response.json();
  }
  async function refresh(manual=false){
    if(manual){setRefreshing(true);setMessage("");}
    const n=++serial.current;
    try {
      const result=await request<Page>(version.current ? "?version="+encodeURIComponent(version.current) : "");
      if(n!==serial.current)return;
      if(result.items){
        setItems(result.items);
        setPreview(old=>result.items?.some(item=>item.id===old.id)?old:{id:"",src:""});
      }
      version.current=result.version;
      setStatus(tr("已同步"));
      if(manual)setMessage(tr("已刷新"));
    } catch(e){if(n===serial.current)setStatus(String(e));}
    finally{if(manual)setRefreshing(false);}
  }
  useEffect(()=>{
    setPendingClear([]);setDeleting("");setMessage("");setRefreshing(false);
    void refresh();
    return () => { ++serial.current; };
  },[refreshKey]);
  async function act(fn:()=>Promise<string>){
    setBusy(true);setMessage("");
    try{setMessage(await fn());}catch(e){setMessage(String(e));}finally{setBusy(false);}
  }
  function clearAll(){
    // Freeze the confirmed IDs so later arrivals from other devices survive.
    const ids=pendingClear;
    if(busy || !ids.length)return;
    setPendingClear([]);
    void act(async()=>{
      const queue=ids.slice();
      const removed=new Set<string>();
      let completed=0;
      async function worker(){
        while(queue.length){
          const id=queue.shift()!;
          try {
            await request("/"+id,"DELETE");
            removed.add(id);
          } catch {
            // Keep failed records visible until the next successful refresh.
          }
          setMessage(tr("正在删除")+" "+(++completed)+" / "+ids.length);
        }
      }
      await Promise.all([worker(),worker(),worker()]);
      ++serial.current;
      version.current="";
      setItems(current=>current.filter(item=>!removed.has(item.id)));
      setPreview({id:"",src:""});
      await refresh();
      return removed.size===ids.length ? tr("已删除所选记录") : tr("部分记录未确认删除，请刷新后重试");
    });
  }
  function send(){
    if(busy||(!file&&!text.trim()))return;
    void act(async()=>{
      setPendingClear([]);
      if(file && file.size>5242880)throw Error(tr("单个文件最多 5 MB"));
      if(file && !file.size)throw Error(tr("不能发送空文件"));
      await request("","POST",JSON.stringify({device,content:text,name:file?.name,data:file?await encode(file):undefined}));
      setText("");setFile(undefined);setFilter(0);await refresh();return tr("已发送");
    });
  }
  function choose(accept:string){
    if(input.current){input.current.accept=accept;input.current.click();}
  }
  const composer=!admin&&<div className="clip-compose">
    <textarea aria-label={tr("发送内容")} placeholder={tr("输入文字或粘贴截图…")} value={text} disabled={busy}
      onChange={e=>setText(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)){e.preventDefault();send();}}}
      onPaste={e=>{const f=e.clipboardData.files[0];if(f){e.preventDefault();setFile(f);}}}/>
    <input hidden type="file" ref={input} onChange={e=>{setFile(e.target.files?.[0]);e.target.value="";}}/>
    {file&&<button disabled={busy} onClick={()=>setFile(undefined)}>{file.name} ×</button>}
    <div className="clip-actions">
      <button disabled={busy} aria-label={tr("添加文件")} onClick={()=>choose("")}><Paperclip size={17}/></button>
      <button disabled={busy} aria-label={tr("添加图片")} onClick={()=>choose("image/*")}><Image size={17}/></button>
      <button className="clip-send" disabled={busy||(!file&&!text.trim())} onClick={send}><Send size={15}/>{tr("发送")}</button>
    </div>
  </div>;
  const rows=items.filter(x=>!filter||filter===(!x.name?1:imageType(x.name)?2:3));
  return <div className={"cloud-clip clip-"+device}>
    <div className="clip-actions" data-clip-title data-tauri-drag-region={windowActions ? "" : undefined}>
      <b data-tauri-drag-region={windowActions ? "" : undefined}>{tr(admin?"记录":"云剪贴板")}</b>
      <button disabled={busy||refreshing} onClick={()=>void refresh(true)}>
        <RefreshCw size={15}/>{tr(refreshing?"刷新中…":"刷新")}
      </button>
      <button className="clip-danger" disabled={busy||refreshing||!items.length||!!pendingClear.length}
        onClick={()=>{setMessage("");setDeleting("");setPendingClear(items.map(item=>item.id));}}>
        <Trash2 size={15}/>{tr("全部删除")}
      </button>
      {windowActions}
    </div>
    {status!==tr("已同步")&&<small role="status">{status}</small>}
    {!!pendingClear.length&&<div className="clip-confirm" role="alert" aria-live="polite">
      <b>{ownerLabel && ownerLabel+" · "}{tr("全部删除")}（{pendingClear.length}）</b>
      <p>{tr("将从所有设备删除全部分类中的这些记录和附件，无法撤销。")}</p>
      <div className="clip-actions">
        <button onClick={()=>setPendingClear([])}>{tr("取消")}</button>
        <button className="clip-danger" disabled={busy} onClick={clearAll}>{tr("确认删除")}</button>
      </div>
    </div>}
    <small>{tr("本人设备和服务管理员可查看 · 保留 7 天")}</small>
    {device==="desktop"&&composer}
    <div className="clip-actions">{["全部","文本","图片","文件"].map((label,i)=><button key={i} aria-pressed={filter===i} onClick={()=>setFilter(i)}>{tr(label)}</button>)}</div>
    <small role="status">{message}</small>
    <div className="clip-list">
    {!rows.length&&status===tr("已同步")&&<p>{tr("暂无记录")}</p>}
    {rows.map(x=>{
      const mime=imageType(x.name);
      const data=async()=>(await request<{data:string}>("/"+x.id)).data;
      return <div key={x.id} className="clip-row">
        {x.content&&<div className="clip-content">{x.content}</div>}
        {x.name&&<div>{x.name} · {Math.ceil(x.bytes/1024)} KB</div>}
        {preview.id===x.id&&<img src={preview.src} alt={x.name}/>}
        <small>{tr(x.device==="mobile"?"手机":"电脑")} · {new Date(x.created).toLocaleString()}</small>
        <div className="clip-actions">
          {x.content&&copy&&<button disabled={busy} onClick={()=>void act(async()=>{await copy(x.content);return tr("已复制");})}><Copy size={15}/>{tr("复制")}</button>}
          {x.content&&insert&&<button disabled={busy} onClick={()=>void act(async()=>{await insert(x.content);return tr("已插入");})}><TextCursorInput size={15}/>{tr("插入")}</button>}
          {mime&&<button disabled={busy} onClick={()=>void act(async()=>{
            setPreview(preview.id===x.id?{id:"",src:""}:{id:x.id,src:"data:image/"+(mime==="jpg"?"jpeg":mime)+";base64,"+await data()});return "";
          })}>{tr(preview.id===x.id?"收起":"预览")}</button>}
          {x.name&&<button disabled={busy} onClick={()=>void act(async()=>{
            if(/[\\/:\x00-\x1f]/.test(x.name)||x.name.startsWith("."))throw Error(tr("文件名无效"));
            return save(x.name,Uint8Array.from(atob(await data()),c=>c.charCodeAt(0)));
          })}><Download size={15}/>{tr("保存")}</button>}
          {ownerLabel && deleting===x.id && <small>{ownerLabel}</small>}
          <button aria-label={tr("删除记录")} disabled={busy} onClick={()=>{
            setPendingClear([]);
            if(deleting!==x.id){setDeleting(x.id);return;}
            void act(async()=>{await request("/"+x.id,"DELETE");setDeleting("");await refresh();return tr("已删除");});
          }}>{deleting===x.id?tr("确认删除"):<Trash2 size={15}/>}</button>
          {deleting===x.id&&<button disabled={busy} onClick={()=>setDeleting("")}>{tr("取消")}</button>}
        </div>
      </div>;
    })}
    </div>
    {device==="mobile"&&composer}
  </div>;
}
