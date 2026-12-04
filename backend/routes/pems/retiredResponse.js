'use strict';
const {retired}=require('../../services/tasks/r20Retirement');
function gone(req,res){
 const e=retired();
 return res.status(e.status).set('Cache-Control','private, no-store').json({success:false,code:e.code,error:e.message});
}
module.exports={gone};
