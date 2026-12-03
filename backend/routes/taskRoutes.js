const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const {
    generateTasks,
    getTasks,
    updateTaskStatus,
    assignTask,
    deleteTask
} = require('../controllers/taskController');

const {legacyMutation}=require('../middleware/legacyTaskCutover');
router.post('/generate', auth, legacyMutation, generateTasks);
router.get('/', auth, getTasks);
router.put('/:id/status', auth, legacyMutation, updateTaskStatus);
router.put('/:id/assign', auth, legacyMutation, assignTask);
router.delete('/:id', auth, legacyMutation, deleteTask);

module.exports = router;
