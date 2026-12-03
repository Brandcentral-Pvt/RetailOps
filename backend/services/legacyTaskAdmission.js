'use strict';
const blocked=()=>Object.assign(new Error('Legacy task admission is paused; existing work remains available.'),{code:'TASKS_LEGACY_ADMISSION_PAUSED',status:409});
async function assertAllowed(tx){
 if(process.env.TASKS_R15_LEGACY_FENCE_ENABLED!=='true')return;
 const connection=tx||await require('../database/db').getPool();
 const row=(await connection.request().query("SELECT Mode FROM dbo.TasksLegacyAdmission WITH(HOLDLOCK) WHERE Id=1")).recordset[0];
 if(!row||row.Mode!=='COMPATIBLE')throw blocked();
}
module.exports={assertAllowed,blocked};
