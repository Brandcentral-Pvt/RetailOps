import React,{useEffect,useId,useMemo,useRef,useState} from 'react';
import {Alert,Button,Card as AntCard,Drawer as AntDrawer,Empty,Grid,Select as AntSelect,Space,Table as AntTable,Typography} from 'antd';
import {ChevronLeft,ChevronRight} from 'lucide-react';
import {cleanTasksWorkspace} from '../utils/cleanWorkspace';
import tasksApi from '../services/tasksApi';
import './taskWorkspaceUi.css';
import {useTaskDetailLock} from './taskDetailContext';

export const taskLabel=value=>value==null||value===''?'Not recorded':String(value).replaceAll('_',' ');
export const taskCount=value=>value==null||!Number.isFinite(Number(value))?'Not recorded':Number(value).toLocaleString('en-IN');
export const taskStamp=value=>{
 if(!value)return 'Not recorded';
 const date=new Date(value);
 return Number.isFinite(date.getTime())?date.toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})+' IST':'Not recorded';
};
const append=(a,b)=>[a,b].filter(Boolean).join(' ');
const widthOf=c=>typeof c.width==='number'?c.width:140;

// Only the clean workspace opts into the new shared treatment. Existing
// historical browser paths retain their old component props and behavior.
export function TaskTable({columns=[],scroll,className,locale,pagination,...props}){
 const screens=Grid.useBreakpoint();
 if(!cleanTasksWorkspace)return <AntTable columns={columns} scroll={scroll} className={className} locale={locale} pagination={pagination} {...props}/>;
 const wide=Boolean(scroll?.x)||columns.length>4;
 const mobile=screens.md===false;
 const prepared=columns.map((col,i)=>{
  // Preserve business-specific render, sort and selection callbacks. Do not
  // pin a guessed checkbox/action column or squeeze the entire phone viewport.
  const first=i===0&&wide&&!col.children&&col.fixed===undefined&&typeof col.title==='string'&&col.title!=='Action'&&col.title!=='Actions';
  const fixed=mobile&&['right','end'].includes(col.fixed)?undefined:col.fixed||(first?'left':undefined);
  const width=fixed?(mobile?Math.min(widthOf(col),160):col.width||200):col.width;
  return {...col,...(width?{width}:{}),fixed,className:append(col.className,fixed?'r19-pinned-cell':'')};
 });
 const x=wide?Math.max(typeof scroll?.x==='number'?scroll.x:0,prepared.reduce((n,c)=>n+widthOf(c),0),600):scroll?.x;
 const pager=pagination===false?false:pagination?{showTotal:total=>taskCount(total)+' records',...pagination}:undefined;
 return <div className="r19-table-viewport" data-testid="task-table-viewport">
  <AntTable {...props} columns={prepared} className={append(className,'r19-table')} scroll={wide?{...scroll,x}:scroll}
   pagination={pager} locale={{emptyText:<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No records in this view"/>,...locale}}/>
 </div>;
}

export function TaskDrawer({rootClassName,styles,maskClosable,keyboard,children,width,locked=false,closable,onClose,...props}){
 useTaskDetailLock(props.open===true,'drawer');
 if(!cleanTasksWorkspace)return <AntDrawer {...props} width={width} rootClassName={rootClassName} styles={styles} maskClosable={maskClosable} keyboard={keyboard} closable={closable} onClose={onClose}>{children}</AntDrawer>;
 return <AntDrawer {...props} width={width||'min(720px, 100vw)'} rootClassName={append(rootClassName,'r19-drawer')}
  maskClosable={false} keyboard={!locked&&keyboard!==false} closable={locked?false:closable} onClose={locked?undefined:onClose}
  styles={{...styles,body:{...styles?.body,minWidth:0,overflowY:'auto',overscrollBehavior:'contain'}}}>
  {locked&&<Alert className="r19-drawer-lock" type="warning" showIcon message="Command confirmation required" description="Resolve or retry the original command before closing this action."/>}
  {children}
 </AntDrawer>;
}

// Existing specialist queues use clickable cards. Supply keyboard activation
// only for those exact cards; ordinary containers remain noninteractive.
export function TaskCard({onClick,hoverable,className,children,...props}){
 if(!cleanTasksWorkspace||!onClick||!hoverable)return <AntCard {...props} className={className} onClick={onClick} hoverable={hoverable}>{children}</AntCard>;
 const activate=e=>{if(e.currentTarget!==e.target)return;if(e.key==='Enter'||e.key===' '){e.preventDefault();onClick(e);}};
 return <AntCard {...props} className={append(className,'r19-clickable-card')} hoverable role="button" tabIndex={0} onClick={onClick} onKeyDown={activate}>{children}</AntCard>;
}

TaskCard.Meta=AntCard.Meta;
TaskCard.Grid=AntCard.Grid;

export function mergeTaskSellers(previous,rows,mapper){
 const next=new Map(previous.map(s=>[s.id??s.value,s]));
 for(const row of rows){const v=mapper(row);if(v&&(v.id??v.value))next.set(v.id??v.value,v);}
 return [...next.values()];
}

function RemoteSellerSelect({options=[],value,onChange,onRecords,onDenied,allowIds,marketplace='amazon.in',maxCount,disabled,mode='multiple',...props}){
 const [open,setOpen]=useState(false),[search,setSearch]=useState(''),[page,setPage]=useState(1),[attempt,setAttempt]=useState(0);
 const [result,setResult]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const latest=useRef(0);
 const [labelCache,setLabelCache]=useState(()=>new Map());
 const id=useId(),limit=50;
 const queryKey=JSON.stringify([search,page,attempt,marketplace]);
 const current=result?.key===queryKey?result:null;
 const selected=Array.isArray(value)?value:value?[value]:[];
 const permitted=useMemo(()=>allowIds?new Set(allowIds):null,[allowIds]);
 useEffect(()=>{
  if(!open||disabled||marketplace!=='amazon.in')return;
  const n=++latest.current,c=new AbortController();
  setLoading(true);setError('');
  const timer=setTimeout(async()=>{
   try{
    const r=await tasksApi.getSellers({page,limit,search},{signal:c.signal});
    if(n!==latest.current||c.signal.aborted)return;
    const rows=r.data?.sellers;
    if(!Array.isArray(rows)||!r.data?.pagination)throw Error('Seller directory did not return a paginated response.');
    setLabelCache(previous=>{const next=new Map(previous);for(const row of rows){const key=row.Id??row.id;if(key)next.set(key,row.Name??row.name??key);}return next;});
    setResult({key:queryKey,rows,total:r.data.pagination.total,more:r.data.pagination.hasMore});
   }catch(e){
    if(n!==latest.current||c.signal.aborted)return;
    setResult(null);setError(e.message||'Seller directory unavailable.');
    if([401,403].includes(e?.status)){setLabelCache(new Map());onDenied?.();}
   }finally{if(n===latest.current&&!c.signal.aborted)setLoading(false);}
  },search?250:0);
  return()=>{latest.current++;clearTimeout(timer);c.abort();};
 },[open,disabled,marketplace,search,page,attempt,queryKey,onDenied]);
 const visible=(loading?[]:current?.rows||[]).filter(row=>String(row.Marketplace??row.marketplace).toLowerCase()===marketplace&&(!permitted||permitted.has(row.Id??row.id)));
 // Selected labels survive page changes, but only fresh directory rows are
 // offered for new choices. Server-side assignment still rechecks all scope.
 const optionMap=new Map();
 for(const selectedId of selected){
  const old=options.find(o=>o.value===selectedId);
  optionMap.set(selectedId,{value:selectedId,label:labelCache.get(selectedId)||old?.label||selectedId});
 }
 for(const row of visible){const key=row.Id??row.id;if(key)optionMap.set(key,{value:key,label:(row.Name??row.name??key)+' ('+key+')'});}
 const change=(ids,option)=>{
  const chosen=Array.isArray(ids)?ids:[ids].filter(Boolean);
  if(onRecords)onRecords(visible.filter(row=>chosen.includes(row.Id??row.id)));
  onChange?.(ids,option);
 };
 const footer=<div className="r19-directory-footer" onMouseDown={e=>e.preventDefault()}>
  {error?<Alert type="error" showIcon message={error} action={<Button size="small" onClick={()=>setAttempt(v=>v+1)}>Retry</Button>}/>:
   <Space size={8} wrap><Typography.Text type="secondary">{current?('Page '+page+' / '+Math.max(1,Math.ceil(Number(current.total||0)/limit))):'Loading current directory'}</Typography.Text>
    <Button aria-label="Previous seller page" size="small" icon={<ChevronLeft size={14}/>} disabled={page===1||loading} onClick={()=>setPage(p=>p-1)}/>
    <Button aria-label="Next seller page" size="small" icon={<ChevronRight size={14}/>} disabled={loading||!current?.more} onClick={()=>setPage(p=>p+1)}/>
   </Space>}
  {permitted&&current&&!visible.length&&<Typography.Text type="secondary">No permitted mapped sellers on this page. Search or continue to the next page.</Typography.Text>}
 </div>;
 return <AntSelect {...props} id={props.id||id} mode={mode} maxCount={maxCount??20} maxTagCount="responsive"
  disabled={disabled||marketplace!=='amazon.in'} open={open} onOpenChange={next=>{if(next&&!open){setResult(null);setAttempt(v=>v+1);}setOpen(next);}}
  value={value} options={[...optionMap.values()]} showSearch filterOption={false} searchValue={search}
  onSearch={v=>{setPage(1);setSearch(v.slice(0,100));}} onChange={change} loading={open&&(loading||!current&&!error)}
  popupRender={menu=><>{menu}{footer}</>} notFoundContent={error?'Directory unavailable':loading?'Searching sellers':'No eligible sellers on this page'}/>;
}

export function TaskSellerSelect({onRecords,onDenied,allowIds,marketplace,maxCount,...props}){
 if(!cleanTasksWorkspace)return <AntSelect {...props} maxCount={maxCount}/>;
 return <RemoteSellerSelect {...props} onRecords={onRecords} onDenied={onDenied} allowIds={allowIds} marketplace={marketplace} maxCount={maxCount}/>;
}
