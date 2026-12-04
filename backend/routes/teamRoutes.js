const express = require('express');
const router = express.Router();
const {
    getTeams,
    createTeam,
    getTeamMembers,
    addMember,
    removeMember,
    updateMember,
    updateTeam,
    deleteTeam
} = require('../controllers/teamController');
const { authenticate } = require('../middleware/auth');

router.use(authenticate);
const {sql,getPool}=require('../database/db');
function teamAccess(ownerOnly){
 return async(req,res,next)=>{
  const actor=req.user?.Id||req.user?._id||req.user?.id,teamId=req.params.id;
  if(typeof actor!=='string'||typeof teamId!=='string'||!teamId||teamId.length>50)return res.status(403).json({success:false,message:'Team access denied'});
  try{
   const pool=await getPool();
   const rows=(await pool.request().input('team',sql.VarChar(50),teamId).input('actor',sql.VarChar(50),actor).query(
    "SELECT t.Id,t.ManagerId FROM dbo.Teams t JOIN dbo.Users u ON u.Id=@actor AND u.IsActive=1 WHERE t.Id=@team AND (t.ManagerId=@actor"+(ownerOnly?"":" OR EXISTS(SELECT 1 FROM dbo.TeamMembers m WHERE m.TeamId=t.Id AND m.UserId=@actor)")+")")).recordset;
   if(!rows.some(r=>r.Id===teamId&&(!ownerOnly||r.ManagerId===actor)))return res.status(403).json({success:false,message:'Team access denied'});
   next();
  }catch{return res.status(500).json({success:false,message:'Team access unavailable'});}
 };
}
const owner=teamAccess(true),member=teamAccess(false);

router.route('/')
    .get(getTeams)
    .post(createTeam);

router.route('/:id')
    .put(owner,updateTeam)
    .delete(owner,deleteTeam);

router.route('/:id/members')
    .get(member,getTeamMembers)
    .post(owner,addMember);

router.route('/:id/members/:userId')
    .put(owner,updateMember)
    .delete(owner,removeMember);

module.exports = router;
