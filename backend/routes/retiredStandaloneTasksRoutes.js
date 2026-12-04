'use strict';
const express=require('express');
const {gone}=require('./pems/retiredPemsRoutes');
// The global dashboard still consumes the Tasks-table read contract.
// Keep that one scoped history reader explicitly, not the old write router.
function makeRouter({auth=require('../middleware/auth').auth,read=(req,res,next)=>require('../controllers/taskController').getTasks(req,res,next)}={}){
 const router=express.Router();
 router.get('/',auth,(req,res,next)=>{res.set('Cache-Control','private, no-store');res.set('X-Tasks-Data-Scope','historical');return read(req,res,next);});
 router.use(auth,gone);
 return router;
}
module.exports={makeRouter};
