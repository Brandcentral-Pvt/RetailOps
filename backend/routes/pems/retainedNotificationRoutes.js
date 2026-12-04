'use strict';
const express=require('express');
const {auth}=require('../../middleware/auth');
const {gone}=require('./retiredPemsRoutes');
// Acknowledgement is not a task business write. Keep account-local historical
// notifications without loading the full legacy PEMS controller. No userId override.
function makeRouter({authenticate=auth,database=()=>require('../../database/db'),merged=()=>require('../../services/pems/notificationMergeService').getMergedNotifications}={}){
 const router=express.Router();
 router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();},authenticate);
 const run=fn=>async(req,res)=>{
  const id=req.user?.Id||req.user?.id;
  if(!id)return res.status(401).json({success:false,code:'TASKS_UNAUTHENTICATED',error:'Authentication required.'});
  try{return await fn(req,res,id);}
  catch{return res.status(503).json({success:false,code:'TASKS_NOTIFICATION_HISTORY_UNAVAILABLE',error:'Notification history unavailable.'});}
 };
 const unexpected=(req,res)=>res.status(400).json({success:false,code:'TASKS_CONTRACT_INVALID',error:'Unexpected notification request.'});
 router.get('/merged',run(async(req,res,id)=>{
  if(Object.keys(req.query||{}).length)return unexpected(req,res);
  const rows=await merged()(id,20);
  return res.json({success:true,data:rows,unreadCount:rows.filter(n=>!n.IsRead).length});
 }));
 router.get('/',run(async(req,res,id)=>{
  const q=req.query||{};
  if(Object.keys(q).some(k=>!['unreadOnly','userId'].includes(k))||
   q.userId!==undefined&&q.userId!==id||q.unreadOnly!==undefined&&!['true','false'].includes(q.unreadOnly))return unexpected(req,res);
  const {sql,getPool}=database(),pool=await getPool();
  const r=await pool.request().input('user',sql.VarChar,id).input('unread',sql.Bit,q.unreadOnly==='true').query(
   "SELECT TOP(100) * FROM dbo.PemsNotifications WHERE UserId=@user AND (@unread=0 OR IsRead=0) ORDER BY CreatedAt DESC,Id;"+
   "SELECT COUNT(*) count FROM dbo.PemsNotifications WHERE UserId=@user AND IsRead=0;");
  return res.json({success:true,data:r.recordsets[0],unreadCount:r.recordsets[1][0].count});
 }));
 router.post('/read-all',run(async(req,res,id)=>{
  if(Object.keys(req.query||{}).length||Object.keys(req.body||{}).length)return unexpected(req,res);
  const {sql,getPool}=database(),pool=await getPool();
  await pool.request().input('user',sql.VarChar,id).query("UPDATE dbo.PemsNotifications SET IsRead=1 WHERE UserId=@user AND IsRead=0");
  return res.json({success:true});
 }));
 router.post('/:id/read',run(async(req,res,id)=>{
  if(Object.keys(req.query||{}).length||Object.keys(req.body||{}).length)return unexpected(req,res);
  const {sql,getPool}=database(),pool=await getPool();
  const r=await pool.request().input('user',sql.VarChar,id).input('id',sql.VarChar,req.params.id).query("UPDATE dbo.PemsNotifications SET IsRead=1 WHERE Id=@id AND UserId=@user;SELECT @@ROWCOUNT n;");
  if(!r.recordset[0].n)return res.status(404).json({success:false,code:'TASKS_CORE_NOT_FOUND',error:'Notification not found.'});
  return res.json({success:true});
 }));
 router.use(gone);
 return router;
}
module.exports=makeRouter();module.exports.makeRouter=makeRouter;
