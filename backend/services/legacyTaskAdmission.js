'use strict';
const blocked=()=>Object.assign(new Error('Legacy task admission is paused; existing work remains available.'),{code:'TASKS_LEGACY_ADMISSION_PAUSED',status:409});
async function assertAllowed(tx){
 // Migration readiness is a deployment prerequisite for every legacy writer.
 // No environment switch may bypass the durable admission decision.
 const connection=tx||await require('../database/db').getPool();
 const row=(await connection.request().query("SELECT Mode FROM dbo.TasksLegacyAdmission WITH(HOLDLOCK) WHERE Id=1")).recordset[0];
 if(!row||row.Mode!=='COMPATIBLE')throw blocked();
}
module.exports={assertAllowed,blocked};
