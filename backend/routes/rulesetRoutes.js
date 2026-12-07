const express = require('express');
const router = express.Router();
const rulesetController = require('../controllers/rulesetController');

const { authenticate, requirePermission } = require('../middleware/auth');
const validate = require('../middleware/validate');

// V2 is a separate, read-only foundation until migration and cutover are approved.
const v2=require('../services/rulesV2/service').makeService({...require('../database/db'),resolveAccessProfile:require('../services/accessProfileService').resolveAccessProfile});
const v2run=fn=>async(req,res)=>{try{res.set('Cache-Control','private, no-store');return res.json({success:true,data:await fn(req,req.user.Id||req.user._id)});}catch(e){const status=[400,401,403,409,503].includes(e.status)?e.status:500;return res.status(status).json({success:false,error:status===500?'Rule operation unavailable.':e.message});}};
router.get('/rulesets-v2/schema',authenticate,requirePermission('rules_view'),v2run((req,actorId)=>v2.schema({actorId})));
router.post('/rulesets-v2/preview',authenticate,requirePermission('rules_view'),v2run((req,actorId)=>v2.preview({actorId,input:req.body})));

router.get('/rulesets', authenticate, requirePermission('rules_view'), rulesetController.getAllRulesets);
router.get('/rulesets-stats', authenticate, requirePermission('rules_view'), rulesetController.getRulesetStats);
router.get('/rulesets/:id', authenticate, requirePermission('rules_view'), rulesetController.getRulesetById);
router.post('/rulesets', authenticate, requirePermission('rules_manage'), validate('createRuleset'), rulesetController.createRuleset);
router.put('/rulesets/:id', authenticate, requirePermission('rules_manage'), validate('updateRuleset'), rulesetController.updateRuleset);
router.delete('/rulesets/:id', authenticate, requirePermission('rules_manage'), rulesetController.deleteRuleset);
router.patch('/rulesets/:id/toggle', authenticate, requirePermission('rules_manage'), rulesetController.toggleRuleset);
router.post('/rulesets/:id/execute', authenticate, requirePermission('rules_manage'), rulesetController.executeRuleset);
router.post('/rulesets/execute-for-asins', authenticate, requirePermission('rules_manage'), rulesetController.executeAllRulesetsForAsins);
router.post('/rulesets/:id/preview', authenticate, requirePermission('rules_view'), rulesetController.previewRuleset);
router.get('/rulesets/:id/history', authenticate, requirePermission('rules_view'), rulesetController.getRulesetHistory);
router.get('/rulesets/history/:logId', authenticate, requirePermission('rules_view'), rulesetController.getExecutionDetails);
router.post('/rulesets/:id/duplicate', authenticate, requirePermission('rules_manage'), rulesetController.duplicateRuleset);

module.exports = router;