require('dotenv').config();
const globalTimezone = process.env.AUTOMATION_TIMEZONE || 'Asia/Kolkata';
process.env.TZ = globalTimezone;

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { getPool, sql } = require('./database/db');
const logger = require('./utils/logger');
const { v4: uuidv4 } = require('uuid');
const { errorHandler } = require('./utils/errors');

// ── Resilience: never let a transient infra failure (DB / Redis / network)
//    take the whole process down. Log loudly and keep serving. ──
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', {
    error: (reason && (reason.message || reason)) || 'Unknown rejection',
    stack: reason?.stack,
  });
});
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', {
    error: err?.message || String(err),
    stack: err?.stack,
  });
});

// Memory monitoring - reduced frequency to every 30 minutes
setInterval(() => {
  const mem = process.memoryUsage();
  const heapUsed = Math.round(mem.heapUsed / 1024 / 1024);
  const heapTotal = Math.round(mem.heapTotal / 1024 / 1024);
  const percent = Math.round((heapUsed / heapTotal) * 100);

  if (percent > 85) {
    logger.warn(`High memory usage: ${heapUsed}MB / ${heapTotal}MB (${percent}%)`);
    if (global.gc) {
      logger.info('Running emergency garbage collection...');
      global.gc();
    }
  }
}, 30 * 60 * 1000);

const asyncLocalStorage = require('./utils/asyncStorage');
const apiCallLogger = require('./middleware/apiCallLogger');

const app = express();
app.use((req, res, next) => {
  const requestId = req.headers['x-request-id'] || uuidv4();
  const store = { req, logged: false, requestId };
  asyncLocalStorage.run(store, () => {
    req.requestId = requestId;
    res.setHeader('x-request-id', requestId);
    next();
  });
});
app.set('trust proxy', 1); // Trust the first proxy (e.g. Nginx) to securely read X-Forwarded-For headers
// Allow localhost plus any device on the local network (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
function isLocalNetworkOrigin(origin) {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    const host = url.hostname;
    const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    const isPrivate =
      /^192\.168\./.test(host) ||
      /^10\./.test(host) ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host);
    return isLocalhost || isPrivate;
  } catch {
    return false;
  }
}

app.use(cors({
  origin: function (origin, callback) {
    // Allow non-browser clients (curl, mobile, etc.) that send no Origin header
    if (!origin) return callback(null, true);
    if (isLocalNetworkOrigin(origin)) return callback(null, true);
    const allowed = [
      process.env.FRONTEND_URL,
      /\.brandcentral\.in$/,
    ].filter(Boolean);
    const matches = allowed.some(a => (a instanceof RegExp ? a.test(origin) : a === origin));
    if (matches) return callback(null, true);
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true
}));
app.use(helmet({
  contentSecurityPolicy: false,
  hsts: process.env.NODE_ENV === 'production' ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
  crossOriginResourcePolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
const { createLimiter, TIERS } = require('./middleware/rateLimiter');
// Cheap per-request JWT identification (no DB) so the global limiter can key
// per user instead of per office IP. Route-level authenticate() still runs
// on every protected route and replaces req.user with the full user.
const identifyUser = require('./middleware/identifyUser');
app.use(identifyUser);
const globalLimiter = createLimiter('READ');
app.use(globalLimiter);

// HTTPS redirect in production
const httpsRedirect = require('./middleware/httpsRedirect');
app.use(httpsRedirect);

const strictLimiter = createLimiter('STRICT');
const bulkLimiter = createLimiter('BULK');

// 1000 users support: Shrink payload limit to save Memory
const {prepareResponse:prepareTaskWorkspaceResponse,workspaceError:taskWorkspaceError}=require('./services/tasks/httpContract');
app.use('/api/tasks-workspace',prepareTaskWorkspaceResponse);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));
// Populates req.cookies for the httpOnly accessToken/refreshToken cookies.
app.use(cookieParser());
app.use(apiCallLogger);
const path = require('path');
const requestGuard = require('./middleware/requestGuard');
app.use(requestGuard);
app.use('/uploads', require('./middleware/privateExportFiles'), express.static(path.join(__dirname, 'uploads')));
app.use('/tools', express.static(path.join(__dirname, 'public')));

async function loadAutomationSetting() {
  const isEnabled = process.env.AUTOMATION_ENABLED !== 'false';
  process.env.AUTOMATION_ENABLED = isEnabled ? 'true' : 'false';
  logger.info(`Automation is ${isEnabled ? 'ENABLED' : 'DISABLED'} globally`);
}

loadAutomationSetting();

// Structured Request Logging Middleware
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    logger.log(level, `${req.method} ${req.originalUrl} ${res.statusCode} ${duration}ms`, {
      method: req.method,
      url: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: duration,
      userId: req.user?.Id || req.user?._id || null,
      ip: req.ip || req.headers?.['x-forwarded-for'],
    });
  });
  next();
});

// Routes (same as before)
const dataRoutes = require('./routes/dataRoutes');
const uploadRoutes = require('./routes/uploadRoutes');
const dailyInventoryRoutes = require('./routes/dailyInventoryRoutes');
const inventoryTaskContextRoutes = require('./routes/inventoryTaskContextRoutes');
const alertsRoutes = require('./routes/alertsRoutes');
const exportRoutes = require('./routes/exportRoutes');
const sellerRoutes = require('./routes/sellerRoutes');
const asinRoutes = require('./routes/asinRoutes');
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const roleRoutes = require('./routes/roleRoutes');
const seedRoutes = require('./routes/seedRoutes');
const revenueCalculatorRoutes = require('./routes/revenueCalculatorRoutes');
// DISABLED (2026-10-21): Legacy Actions module removed from the app.
// The /api/actions routes (incl. action templates & goal templates) are unmounted.
// Files kept in place for reference: routes/actionRoutes.js, controllers/actionController.js.
// const actionRoutes = require('./routes/actionRoutes');
const fileRoutes = require('./routes/fileRoutes');
const apiKeyRoutes = require('./routes/apiKeyRoutes');
const teamRoutes = require('./routes/teamRoutes');
const rulesetRoutes = require('./routes/rulesetRoutes');
const objectiveRoutes = require('./routes/objectiveRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const pushRoutes = require('./routes/pushRoutes');
const chatRoutes = require('./routes/chatRoutes');
const messagingRoutes = require('./routes/messagingRoutes');
const marketSyncRoutes = require('./routes/marketDataSyncRoutes');
const growthExecutionRoutes = require('./routes/growthExecutionRoutes');
const systemLogRoutes = require('./routes/systemLogRoutes');
const securityRoutes = require('./routes/securityRoutes');
const setupWizardRoutes = require('./routes/setupWizardRoutes');
const systemSettingRoutes = require('./routes/systemSettingRoutes');
const aiRoutes = require('./routes/aiRoutes');
const aiChatRoutes = require('./routes/aiChatRoutes');
const sellerAsinTrackerRoutes = require('./routes/sellerAsinTrackerRoutes');
const revenueRoutes = require('./routes/revenueRoutes');
const goalRoutes = require('./routes/goalRoutes');
const asinTableRoutes = require('./routes/asinTableRoutes');
const listingQualityRoutes = require('./routes/listingQualityRoutes');
const bulkRoutes = require('./routes/bulkRoutes');
const retirement=require('./services/tasks/r20Retirement');
const retiredTasksRuntime=retirement.enabled();
const taskRoutes=retiredTasksRuntime?require('./routes/retiredStandaloneTasksRoutes').makeRouter():require('./routes/taskRoutes');
const taskViewRoutes=retiredTasksRuntime?null:require('./routes/pems/taskViewRoutes');
const scheduledRunRoutes = require('./routes/scheduledRunRoutes');
const targetRoutes = require('./routes/targetRoutes');
const webhookRoutes = require('./routes/webhookRoutes');
const oosRoutes = require('./routes/oosRoutes');
const oosUploadRoutes = require('./routes/oosUploadRoutes');
const oosInventoryUploadRoutes = require('./routes/oosInventoryUploadRoutes');
const pemsRoutes=retiredTasksRuntime?require('./routes/pems/retiredPemsRoutes').makeRouter():require('./routes/pems/pemsRoutes');
const liveSyncTrackerRoutes = require('./routes/catalog/liveSyncTrackerRoutes');
const liveDataRoutes = require('./routes/catalog/liveDataRoutes');
const keywordRoutes = require('./routes/keywordRoutes');
const keywordAnalysisRoutes = require('./routes/keywordAnalysisRoutes');
const scraperRoutes = require('./routes/scraperRoutes');
const adsRoutes = require('./routes/adsRoutes');
const saleCostMarginRoutes = require('./routes/saleCostMarginRoutes');
const amazonCreatorsRoutes = require('./routes/amazonCreatorsRoutes');

// Maintenance mode — returns 503 for /api/* when MAINTENANCE_MODE=true
app.use(require('./middleware/maintenanceMode'));

// Exact public health endpoints must precede broad /api routers. HTTPS,
// global request protection and maintenance middleware still run first.
// Health check endpoints
app.get('/api/health', async (req, res) => {
  const mem = process.memoryUsage();
  const checks = {};

  // DB check
  try {
    const pool = await getPool();
    await pool.request().query('SELECT 1 as test');
    checks.database = { status: 'connected', poolSize: pool.size, poolAvailable: pool.available };
  } catch (err) {
    checks.database = { status: 'disconnected', error: err.message };
  }

  // Redis check — reuse the shared cacheService client instead of opening one per call
  try {
    const cacheService = require('./services/cacheService');
    const pong = await cacheService.ping();
    checks.redis = { status: pong ? 'connected' : 'disconnected' };
  } catch (err) {
    checks.redis = { status: 'disconnected', error: err.message };
  }

  const allOk = Object.values(checks).every(c => c.status === 'connected');
  res.status(allOk ? 200 : 503).json({
    status: allOk ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    memory: {
      heapUsed: Math.round(mem.heapUsed / 1024 / 1024) + 'MB',
      heapTotal: Math.round(mem.heapTotal / 1024 / 1024) + 'MB',
      rss: Math.round(mem.rss / 1024 / 1024) + 'MB',
    },
    env: process.env.NODE_ENV || 'development',
    nodeVersion: process.version,
    checks,
  });
});

app.get('/api/health/gms', async (_req,res) => {
  try {
    const { inspectGmsSchema } = require('./database/gmsSchema');
    const state = await inspectGmsSchema();
    return res.status(state.ready ? 200 : 503).json({ status: state.ready ? 'ready' : 'not-ready' });
  } catch (error) {
    logger.error('GMS schema health check failed', { error: error.message });
    return res.status(503).json({ status: 'not-ready' });
  }
});

// Feature readiness is separate from global health: older migration failures
// must not look like an empty Ads report.
app.get('/api/health/ads', async (_req,res) => {
  try {
    const state=await require('./database/adsSchema').inspectAdsSchema();
    return res.status(state.ready?200:503).json({status:state.ready?'ready':'not-ready'});
  } catch(error) {
    logger.error('Ads schema health check failed',{error:error.message});
    return res.status(503).json({status:'not-ready'});
  }
});
app.get('/api/health/ads-imports',async(_req,res)=>{
  try{
    const state=await require('./database/adsImportSchema').inspectAdsImportSchema();
    return res.status(state.ready?200:503).json({status:state.ready?'ready':'not-ready'});
  }catch(error){logger.error('Ads import schema health failed',{error:error.message});return res.status(503).json({status:'not-ready'});}
});
app.get('/api/health/liveness', (req, res) => {
  res.status(200).json({ status: 'alive', uptime: Math.floor(process.uptime()) });
});

app.get('/api/health/readiness', async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request().query('SELECT 1 as test');
    res.status(200).json({ status: 'ready' });
  } catch (err) {
    res.status(503).json({ status: 'not-ready', error: err.message });
  }
});

app.use('/api/tasks-workspace', require('./routes/tasksWorkspaceRoutes'));
app.use('/api', dataRoutes);
app.use('/api/ads', adsRoutes);
// ✅ Route precedence fix: taskRoutes is the SINGLE owner of /api/tasks.
// It must be mounted before the wildcard /api routers below; the duplicate
// GET /tasks route was removed from growthExecutionRoutes entirely.
app.use('/api/tasks', taskRoutes);
if(taskViewRoutes)app.use('/api/pems',taskViewRoutes);
// In retirement terminate this namespace before general /api routers can match it.
if(retiredTasksRuntime)app.use('/api/pems',pemsRoutes);
app.use('/api/oos', oosRoutes);
app.use('/api/oos', oosUploadRoutes);
app.use('/api/oos', oosInventoryUploadRoutes);
app.use('/api/inventory/daily', dailyInventoryRoutes);
app.use('/api/inventory/task-context', inventoryTaskContextRoutes);
app.use('/api', uploadRoutes);
app.use('/api/sale-cost-margin', saleCostMarginRoutes);
app.use('/api', alertsRoutes);
app.use('/api/export', exportRoutes);
app.use('/api', rulesetRoutes);
app.use('/api/sellers', sellerRoutes);
app.use('/api/asins', asinRoutes);
app.use('/api/auth', createLimiter('AUTH'), authRoutes);
app.use('/api/users', strictLimiter, userRoutes);
app.use('/api/roles', strictLimiter, roleRoutes);
app.use('/api/seed', seedRoutes);
app.use('/api/revenue', revenueCalculatorRoutes);
// DISABLED (2026-10-21): Legacy Actions module unmounted (actions, action templates,
// goal templates, workflow/review endpoints, analysis endpoints, reports, SSE stream).
// app.use('/api/actions', actionRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/keys', apiKeyRoutes);
app.use('/api/teams', teamRoutes);
app.use('/api/objectives', objectiveRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/messaging', messagingRoutes);
app.use('/api/market-sync', marketSyncRoutes);
app.use('/api/live-data', liveDataRoutes);
app.use('/api/scraper', scraperRoutes);
app.use('/api/logs', systemLogRoutes);
app.use('/api/security', securityRoutes);
app.use('/api/setup-wizard', setupWizardRoutes);
app.use('/api/settings', systemSettingRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/strategy', aiRoutes);
app.use('/api/ai/chat', aiChatRoutes);
// AI chat router also owns the top-level /api/ai/models, /api/ai/usage and
// /api/ai/stats endpoints (see the router's header docs). Mounting it here as
// well keeps the documented paths working while /api/ai/chat/* stays canonical.
app.use('/api/ai', aiChatRoutes);
app.use('/api/seller-tracker', sellerAsinTrackerRoutes);
app.use('/api/revenue-engine', revenueRoutes);
app.use('/api/goals', goalRoutes);
app.use('/api/asins-table', asinTableRoutes);
app.use('/api/listing-quality', listingQualityRoutes);
app.use('/api/bulk', bulkLimiter, bulkRoutes);
app.use('/api/scheduled-runs', scheduledRunRoutes);
app.use('/api/targets', targetRoutes);
app.use('/api/webhooks', webhookRoutes);
if(!retiredTasksRuntime)app.use('/api/pems',pemsRoutes);
app.use('/api/live-sync-tracker', liveSyncTrackerRoutes);
app.use('/api/keywords', keywordRoutes);
app.use('/api/keyword-analysis', keywordAnalysisRoutes);
app.use('/api/amazon-creators', amazonCreatorsRoutes);

// ✅ Mount LAST: growthExecutionRoutes registers wildcard /api routes
// (GET /tasks, /goals/current, /analytics/performance, /insights). Mounted
// any earlier it would shadow the specific routers above — most critically
// GET /api/tasks (taskRoutes, mounted at the top of this block).
app.use('/api', growthExecutionRoutes);

// Error handling
// Workspace parser/URI errors must not expose rejected input or private SQL details.
app.use(taskWorkspaceError);
app.use(async (err, req, res, next) => {
  // Parse failures occur before controllers. Avoid logging raw rejected input.
  if(err.type==='entity.parse.failed'&&(err.status===400||err.statusCode===400))return errorHandler(err,req,res,next);
  try {
    const SystemLogService = require('./services/SystemLogService');
    await SystemLogService.log({
      type: 'SYSTEM_ERROR',
      entityType: 'SERVER',
      user: req.userId || null,
      description: err.isOperational ? err.message : 'Unhandled server error',
      metadata: {
        code: err.code || 'INTERNAL_ERROR',
        url: req.originalUrl,
        method: req.method,
        ip: req.ip || req.headers?.['x-forwarded-for'],
        userId: req.userId || req.user?.Id || null,
      },
    });
  } catch (_) {}

  errorHandler(err, req, res, next);
});

const PORT = process.env.PORT || 3001;
const http = require('http');
// Server Initialization
const server = http.createServer(app);

// Increase timeouts for large data uploads (Octoparse ingestion)
server.timeout = 600000; // 10 minutes
server.keepAliveTimeout = 610000;
server.headersTimeout = 620000;

// Scheduled jobs are registered only after the migration gate succeeds.

// --- Socket.io Integration ---
const { Server } = require('socket.io');
const io = new Server(server, {
  cors: {
    origin: function (origin, callback) {
      if (!origin) return callback(null, true);
      if (isLocalNetworkOrigin(origin)) return callback(null, true);
      const allowed = [
        process.env.FRONTEND_URL,
        /\.brandcentral\.in$/,
      ].filter(Boolean);
      const matches = allowed.some(a => (a instanceof RegExp ? a.test(origin) : a === origin));
      if (matches) return callback(null, true);
      callback(new Error('Not allowed by Socket.IO CORS'));
    },
    credentials: true
  },
  pingTimeout: 60000,
  pingInterval: 25000
});

// Initialize global SocketService
const SocketService = require('./services/socketService');
SocketService.init(io);

// Redis adapter for Socket.IO cluster mode (PM2 multi-instance)
try {
  const { createAdapter } = require('@socket.io/redis-adapter');
  const { createClient } = require('redis');
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const pubClient = createClient({ url: redisUrl });
  const subClient = pubClient.duplicate();
  Promise.all([pubClient.connect(), subClient.connect()]).then(() => {
    io.adapter(createAdapter(pubClient, subClient));
    logger.info('Socket.IO Redis adapter connected');
  }).catch(err => {
    logger.warn('Socket.IO Redis adapter failed (falling back to in-memory)', { error: err.message });
  });
} catch (err) {
  logger.warn('Socket.IO Redis adapter not available (falling back to in-memory)', { error: err.message });
}

if (!io) logger.fatal('Socket.io failed to initialize');

app.set('io', io);

const onlineUsers = new Map();
// Tracks mobile WebRTC calls for offer/answer/ICE relay: callId -> { callerId, receiverId }
const callPeers = new Map();

io.on('connection', async (socket) => {
  // Validate JWT token from handshake
  const token = socket.handshake.auth?.token;
  if (!token) {
    socket.disconnect(true);
    return;
  }
  
  let decoded;
  try {
    const jwt = require('jsonwebtoken');
    const config = require('./config/env');
    if (!config.jwt?.secret) {
      socket.disconnect(true);
      return;
    }
    decoded = jwt.verify(token, config.jwt.secret);
  } catch (err) {
    socket.disconnect(true);
    return;
  }
  
  const userId = decoded.userId;
  if (!userId) {
    socket.disconnect(true);
    return;
  }

  socket.userId = userId;
  onlineUsers.set(userId, socket.id);

  // Fire-and-forget presence write — the connect path must not stall on SQL;
  // the disconnect handler restores IsOnline = 0 (best-effort either way).
  updatePresence(userId, true);

  // Get user's assigned sellers to join rooms
  const pool = await getPool();
  const sellersResult = await pool.request()
    .input('userId', sql.VarChar, userId)
    .query("SELECT SellerId FROM UserSellers WHERE UserId = @userId");

  // Join personal room
  socket.join(userId);

  // Join rooms for each seller
  sellersResult.recordset.forEach(row => {
    socket.join(`seller:${row.SellerId}`);
  });

  io.emit('user_status_change', { userId, status: 'online' });

  socket.on('join_room',async(roomId)=>{
    if(typeof roomId!=='string'||roomId.length>120||!roomId)return;
    try{
      if(roomId===userId)return;
      if(roomId.startsWith('seller:')){
        const allowed=await pool.request().input('roomUser',sql.VarChar,userId).input('roomSeller',sql.VarChar,roomId.slice(7)).query('SELECT 1 FROM dbo.UserSellers WHERE UserId=@roomUser AND SellerId=@roomSeller');
        if(allowed.recordset.length)socket.join(roomId);
        return;
      }
      const allowed=await pool.request().input('roomUser',sql.VarChar,userId).input('conversationId',sql.VarChar,roomId).query('SELECT 1 FROM dbo.ConversationParticipants WHERE UserId=@roomUser AND ConversationId=@conversationId');
      if(allowed.recordset.length)socket.join(roomId);
    }catch(err){logger.warn('Socket room authorization failed');}
  });

  // Role changes must use the authenticated, permission-checked HTTP route.
  // The legacy socket event duplicated the write without authorization.
  socket.on('update_role_permissions',()=>{ /* intentionally disabled */ });

  socket.on('typing', ({ conversationId, senderId, isTyping }) => {
    socket.to(conversationId).emit('typing', { conversationId, senderId, isTyping });
  });

  socket.on('send_message', async (data) => {
    try {
      const { conversationId, senderId, content, type, fileUrl, replyTo } = data;
      const pool = await getPool();

      // Check participant
      const partCheck = await pool.request()
        .input('convId', sql.VarChar, conversationId)
        .input('userId', sql.VarChar, senderId)
        .query(`SELECT 1 FROM ConversationParticipants WHERE ConversationId = @convId AND UserId = @userId`);

      if (partCheck.recordset.length === 0) {
        return; // Not authorized
      }

      const messageId = require('crypto').randomUUID().replace(/-/g, '').substring(0, 24);

      await pool.request()
        .input('Id', sql.VarChar, messageId)
        .input('ConversationId', sql.VarChar, conversationId)
        .input('SenderId', sql.VarChar, senderId)
        .input('Type', sql.NVarChar, type || 'TEXT')
        .input('Content', sql.NVarChar, content)
        .input('FileUrl', sql.NVarChar, fileUrl || null)
        .input('ReplyToId', sql.VarChar, replyTo || null)
        .query(`
          INSERT INTO Messages (Id, ConversationId, SenderId, Type, Content, FileUrl, ReplyToId, CreatedAt)
          VALUES (@Id, @ConversationId, @SenderId, @Type, @Content, @FileUrl, @ReplyToId, dbo.GetEnvDate())
        `);

      await pool.request()
        .input('convId', sql.VarChar, conversationId)
        .input('msgId', sql.VarChar, messageId)
        .query(`UPDATE Conversations SET LastMessageId = @msgId, UpdatedAt = dbo.GetEnvDate() WHERE Id = @convId`);

      const msgResult = await pool.request()
        .input('msgId', sql.VarChar, messageId)
        .query(`
          SELECT m.*, u.FirstName, u.LastName, u.Avatar
          FROM Messages m
          JOIN Users u ON m.SenderId = u.Id
          WHERE m.Id = @msgId
        `);

      const populatedMessage = msgResult.recordset[0];
      io.to(conversationId).emit('receive_message', populatedMessage);
    } catch (err) {
      logger.error('Socket send_message error', { error: err.message });
    }
  });

  socket.on('add_reaction', async ({ messageId, emoji, userId }) => {
    try {
      const pool = await getPool();
      const { sql } = require('./database/db');

      await pool.request()
        .input('msgId', sql.VarChar, messageId)
        .input('uid', sql.VarChar, userId)
        .input('emoji', sql.NVarChar, emoji)
        .query(`
          IF NOT EXISTS (
            SELECT 1 FROM MessageReactions WHERE MessageId = @msgId AND UserId = @uid AND Emoji = @emoji
          )
          BEGIN
            INSERT INTO MessageReactions (MessageId, UserId, Emoji, CreatedAt)
            VALUES (@msgId, @uid, @emoji, dbo.GetEnvDate())
          END
        `);

      const reactionsResult = await pool.request()
        .input('msgId', sql.VarChar, messageId)
        .query(`SELECT Emoji, COUNT(*) as count FROM MessageReactions WHERE MessageId = @msgId GROUP BY Emoji`);

      const convId = await conversationIdFromMessage(messageId);
      if (convId) {
        io.to(convId).emit('message_reaction_updated', {
          messageId,
          reactions: reactionsResult.recordset
        });
      }
    } catch (err) {
      logger.error('Socket add_reaction error', { error: err.message });
    }
  });

  socket.on('message_read', async ({ messageId, userId }) => {
    try {
      const pool = await getPool();
      await pool.request()
        .input('msgId', sql.VarChar, messageId)
        .input('userId', sql.VarChar, userId)
        .query(`
          IF NOT EXISTS (
            SELECT 1 FROM MessageStatus WHERE MessageId = @msgId AND UserId = @userId
          )
          BEGIN
            INSERT INTO MessageStatus (MessageId, UserId, IsRead, ReadAt)
            VALUES (@msgId, @userId, 1, dbo.GetEnvDate())
          END
        `);
    } catch (err) {
      logger.error('Socket message_read error', { error: err.message });
    }
  });

  socket.on('invite_to_call', async ({ conversationId, callerId, type, receiverId }) => {
    try {
      const pool = await getPool();
      const { sql, generateId } = require('./database/db');
      const callId = generateId();

      await pool.request()
        .input('Id', sql.VarChar, callId)
        .input('ConversationId', sql.VarChar, conversationId)
        .input('CallerId', sql.VarChar, callerId)
        .input('ReceiverId', sql.VarChar, receiverId)
        .input('Type', sql.NVarChar, type)
        .input('Status', sql.NVarChar, 'INITIATED')
        .query(`
          INSERT INTO CallLogs (Id, ConversationId, CallerId, ReceiverId, Type, Status, StartedAt)
          VALUES (@Id, @ConversationId, @CallerId, @ReceiverId, @Type, @Status, dbo.GetEnvDate())
        `);

      io.to(receiverId).emit('incoming_call', { callId, conversationId, callerId, type, status: 'INITIATED' });
      socket.emit('call_initiated', { callId, conversationId, callerId, type, status: 'INITIATED' });
    } catch (err) {
      logger.error('Socket invite_to_call error', { error: err.message });
    }
  });

  socket.on('accept_call', async ({ callId }) => {
    try {
      const pool = await getPool();
      await pool.request()
        .input('callId', sql.VarChar, callId)
        .query(`UPDATE CallLogs SET Status = 'ONGOING', StartedAt = dbo.GetEnvDate() WHERE Id = @callId AND Status = 'INITIATED'`);

      const callResult = await pool.request()
        .input('callId', sql.VarChar, callId)
        .query(`
          SELECT cl.*, u1.FirstName + ' ' + u1.LastName as callerName, u2.FirstName + ' ' + u2.LastName as receiverName
          FROM CallLogs cl
          JOIN Users u1 ON cl.CallerId = u1.Id
          JOIN Users u2 ON cl.ReceiverId = u2.Id
          WHERE cl.Id = @callId
        `);

      const call = callResult.recordset[0];
      if (call) {
        io.to(call.CallerId).emit('call_accepted', call);
        io.to(call.ReceiverId).emit('call_accepted', call);
      }
    } catch (err) {
      logger.error('Socket accept_call error', { error: err.message });
    }
  });

  socket.on('reject_call', async ({ callId }) => {
    try {
      const pool = await getPool();
      await pool.request()
        .input('callId', sql.VarChar, callId)
        .query(`UPDATE CallLogs SET Status = 'REJECTED' WHERE Id = @callId AND Status = 'INITIATED'`);

      const callResult = await pool.request()
        .input('callId', sql.VarChar, callId)
        .query(`SELECT CallerId FROM CallLogs WHERE Id = @callId`);

      if (callResult.recordset.length > 0) {
        io.to(callResult.recordset[0].CallerId).emit('call_rejected', { callId });
      }
    } catch (err) {
      logger.error('Socket reject_call error', { error: err.message });
    }
  });

  socket.on('end_call', async ({ callId }) => {
    try {
      const pool = await getPool();
      const callResult = await pool.request()
        .input('callId', sql.VarChar, callId)
        .query(`SELECT * FROM CallLogs WHERE Id = @callId AND Status = 'ONGOING'`);

      if (callResult.recordset.length === 0) return;

      const call = callResult.recordset[0];
      const endedAt = new Date();
      const duration = call.StartedAt ? Math.floor((endedAt - new Date(call.StartedAt)) / 1000) : 0;

      await pool.request()
        .input('callId', sql.VarChar, callId)
        .input('duration', sql.Int, duration)
        .query(`UPDATE CallLogs SET Status = 'ENDED', EndedAt = dbo.GetEnvDate(), Duration = @duration WHERE Id = @callId`);

      io.to(call.CallerId).emit('call_ended', { callId, duration });
      if (call.ReceiverId) {
        io.to(call.ReceiverId).emit('call_ended', { callId, duration });
      }
    } catch (err) {
      logger.error('Socket end_call error', { error: err.message });
    }
  });

// --- Mobile call signaling relay (WebRTC offer/answer/ICE) ---
  // The mobile app uses these event names; see src/services/socketService.ts.
  socket.on('call:invite', async (data) => {
    try {
      const { callId, callerId, calleeId, callType, offer } = data || {};
      if (!callId || !calleeId) return;

      callPeers.set(callId, { callerId, receiverId: calleeId });

      // Enrich the caller's public profile for the incoming-call screen.
      const pool = await getPool();
      const callerResult = await pool.request()
        .input('id', sql.VarChar, callerId)
        .query('SELECT Id, FirstName, LastName, Avatar FROM Users WHERE Id = @id');
      const callerRow = callerResult.recordset[0];
      const caller = {
        _id: callerId,
        name: callerRow ? `${callerRow.FirstName || ''} ${callerRow.LastName || ''}`.trim() || callerId : callerId,
        avatar: callerRow?.Avatar || null,
      };

      if (!onlineUsers.has(calleeId)) {
        io.to(callerId).emit('call:busy', { callId });
        callPeers.delete(callId);
        return;
      }

      io.to(calleeId).emit('call:incoming', { callId, caller, callType, offer });

      // Device push so the callee is notified even when the app is backgrounded.
      try {
        const pushService = require('./services/pushService');
        await pushService.sendPush(calleeId, {
          title: caller.name || 'Incoming call',
          body: `${callType === 'video' ? 'Video call' : 'Audio call'} from ${caller.name || 'a team member'}`,
          data: { type: 'call', callId, callerId },
        });
      } catch (pushErr) {
        logger.warn('Call push failed', { error: pushErr.message });
      }
    } catch (err) {
      logger.error('Socket call:invite relay error', { error: err.message });
    }
  });

  socket.on('call:answer', (data) => {
    const { callId, answer } = data || {};
    const peer = callPeers.get(callId);
    if (peer) {
      io.to(peer.callerId).emit('call:answered', { callId, answer });
    }
  });

  socket.on('call:ice', (data) => {
    const { callId, candidate } = data || {};
    const peer = callPeers.get(callId);
    if (!peer) return;
    const target = socket.userId === peer.callerId ? peer.receiverId : peer.callerId;
    io.to(target).emit('call:ice', { callId, candidate });
  });

  socket.on('call:reject', (data) => {
    const { callId } = data || {};
    const peer = callPeers.get(callId);
    if (peer) {
      io.to(peer.callerId).emit('call:rejected', { callId });
      callPeers.delete(callId);
    }
  });

  socket.on('call:busy', (data) => {
    const { callId } = data || {};
    const peer = callPeers.get(callId);
    if (peer) {
      io.to(peer.callerId).emit('call:busy', { callId });
      callPeers.delete(callId);
    }
  });

  socket.on('call:end', (data) => {
    const { callId } = data || {};
    const peer = callPeers.get(callId);
    if (peer) {
      io.to(peer.callerId).emit('call:ended', { callId, reason: 'ended' });
      io.to(peer.receiverId).emit('call:ended', { callId, reason: 'ended' });
      callPeers.delete(callId);
    }
  });

socket.on('disconnect', async () => {
  logger.debug('Socket disconnected:', socket.id);
  if (socket.userId) {
    onlineUsers.delete(socket.userId);
      updatePresence(socket.userId, false);
      io.emit('user_status_change', { userId: socket.userId, status: 'offline' });
    }
  });
});

// One restart performs all pending numbered migrations before accepting HTTP,
// WebSocket traffic or starting scheduled consumers. Every PM2 cluster worker
// takes the same SQL application lock in the migration runner. An error stops
// this worker; it must not advertise readiness on an outdated schema.
async function bootWithMigrations() {
  if (process.env.RUN_MIGRATIONS_ON_STARTUP === 'false') {
    logger.warn('Ignoring RUN_MIGRATIONS_ON_STARTUP=false: migrations are mandatory on server restart');
  }
  process.env.RUN_MIGRATIONS_ON_STARTUP = 'true';
  const { runMigrationsAtStartup } = require('./database/migrate');
  await runMigrationsAtStartup();
  // Explicit opt-in cannot start a retired runtime before the reviewed archive
  // exists. Never take a compatibility environment offline automatically.
  await retirement.assertStartup();
  server.listen(PORT, '0.0.0.0', () => {
  logger.info(`Backend running on port ${PORT}`);
  require('./jobs/otpCleanup');

  const isPrimaryWorker = process.env.NODE_APP_INSTANCE === undefined || process.env.NODE_APP_INSTANCE === '0';

  if (isPrimaryWorker) {
    const recurringTaskScheduler = require('./services/recurringTaskScheduler');
    recurringTaskScheduler.start({objectiveOnly:retiredTasksRuntime});

    const schedulerService = require('./services/schedulerService');
    schedulerService.init();
    require('./services/rulesV2/automaticWorker').startWorker({ logger });
    require('./services/rulesV2/recoveryWorker').startRecoveryWorker({ logger });

    logger.info('Primary Node Worker [0] — initialized schedulers and background tasks');
  } else {
    logger.info(`Secondary Node Worker [${process.env.NODE_APP_INSTANCE}] — API request handler only`);
  }

  logger.info(`Automation: ${process.env.AUTOMATION_ENABLED === 'true' ? 'ENABLED' : 'DISABLED'}`);

  // Initialize Redis cache
  const cacheService = require('./services/cacheService');
  cacheService.connect();

  // Initialize job queues
  const { initializeQueues } = require('./jobs/queueDefinitions');
  initializeQueues();
  const { registerProcessors, registerTaskProcessors } = require('./jobs/processors');
  registerProcessors();

  // Shared handlers and queues remain available if Tasks needs schema repair.
  const { registerEventHandlers, registerTaskEventHandlers } = require('./jobs/eventHandlers');
  registerEventHandlers();

  // Create the runtime-owned event table before migration120 inspects tables.
  // Task consumers stay unregistered until the migration and live guards are
  // verified, preserving queued work during a slow or failed schema upgrade.
  const eventStore = require('./services/pems/eventStore');
  const { migrationStartup } = require('./services/taskRuntimeStartup').initialize({
    ensureEventStore: () => eventStore.ensureEventStoreTable(),
    // All numbered migrations are complete before server.listen.
    runMigrations: async () => ({ applied: 0, skipped: 0, failed: 0 }),
    onReady: () => {
      if(!retiredTasksRuntime){
        registerTaskEventHandlers();
        registerTaskProcessors();
        if(isPrimaryWorker)require('./services/schedulerService').enableTaskSchedules();
      }else logger.info('R20 retired legacy recurrence, SLA producers and task event/job handlers; historical queue entries retained.');
      // The verified startup migration gate has already completed here.
      // Only PM2 primary starts the durable R5 verification loop; SQL leases
      // still fence retries and recovery after a crash or worker restart.
      if (isPrimaryWorker && process.env.TASKS_R5_BUY_BOX_ENABLED === 'true') {
        require('./services/tasks/r5VerificationWorker').startWorker({ logger });
      }
      // R6 verifier is a separate, opt-in job loop. Only the PM2 primary
      // starts it after all numbered migrations and runtime checks are ready.
      if (isPrimaryWorker && process.env.TASKS_R6_OOS_ENABLED === 'true' &&
          process.env.TASKS_R6_VERIFICATION_ENABLED === 'true') {
        require('./services/tasks/r6VerificationWorker').startWorker({ logger });
      }
      if(isPrimaryWorker&&process.env.TASKS_R18_RECURRENCE_ENABLED==='true')require('./services/tasks/r18ScheduleService').startWorker({logger});
       if(isPrimaryWorker&&process.env.TASKS_R26_ATTENTION_ENABLED==='true')require('./services/tasks/r26AttentionService').startWorker({logger});
    },
    logger,
  });
  migrationStartup.then(async () => {
    if (!isPrimaryWorker) return;
    const { ensureGmsSchema } = require('./database/gmsSchema');
    // Repair only the independent additive GMS schema, even if an older
    // unrelated migration stopped the main chain. Honor the operator's
    // explicit migration opt-out. Never run DDL in request handlers.
    const state = await ensureGmsSchema({
      apply: process.env.RUN_MIGRATIONS_ON_STARTUP !== 'false',
    });
    if (!state.ready) {
      logger.error('GMS schema is not ready; import worker not started', state);
      return;
    }
    require('./services/gmsImportService').startWorker();
    logger.info('GMS schema verified; import worker started');
    const gmsExports=require('./services/gmsExportJobs');
    try{if(await gmsExports.ensureSchema(await getPool(),process.env.RUN_MIGRATIONS_ON_STARTUP!=='false')){gmsExports.startWorker(getPool);logger.info('GMS export worker started');}else logger.error('GMS export job schema not ready');}catch(error){logger.error('GMS export job startup failed',{error:error.message});}
  }).catch(err => logger.error('GMS schema/worker startup failed', { error: err.message }));
  // Registration is independent of Ads facts and older migration failures.
  // Do not call the broad role seed: it can replace existing role grants.
  migrationStartup.then(async()=>{
    if(!isPrimaryWorker)return;
    const state=await require('./database/adsPermissions').ensureAdsPermissions({apply:process.env.RUN_MIGRATIONS_ON_STARTUP!=='false'});
    if(!state.ready)logger.error('Ads permission registry is not ready',state);
    else logger.info('Ads permission registry verified');
    logger.info('Ads import activation: '+(require('./services/adsImportConfirmation').importsEnabled()?'enabled for authorized users':'paused by server configuration'));
  }).catch(err=>logger.error('Ads permission startup failed',{error:err.message}));
  // Independent of the GMS worker, and honors the operator migration opt-out.
  migrationStartup.then(async()=>{
    if(!isPrimaryWorker)return;
    const state=await require('./database/adsSchema').ensureAdsSchema({apply:process.env.RUN_MIGRATIONS_ON_STARTUP!=='false'});
    if(!state.ready)logger.error('Ads schema is not ready',state);
    else {
      logger.info('Ads canonical schema verified');
      const exportJobs=require('./services/adsExportJobs');
      try{if(await exportJobs.ensureSchema(await getPool(),process.env.RUN_MIGRATIONS_ON_STARTUP!=='false')){exportJobs.startWorker(require('./database/db').getAdsWorkerPool);logger.info('Ads export worker started');}else logger.error('Ads export job schema not ready');}catch(error){logger.error('Ads export job startup failed',{error:error.message});}
      const imports=await require('./database/adsImportSchema').ensureAdsImportSchema({apply:process.env.RUN_MIGRATIONS_ON_STARTUP!=='false'});
      if(!imports.ready)logger.error('Ads import job schema is not ready',imports);
      else {require('./services/adsImportJobs').startExpirySweep(getPool);require('./services/adsImportWorker').startWorker({getPool:require('./database/db').getAdsWorkerPool,sql,resolveProfile:require('./services/accessProfileService').resolveAccessProfile});logger.info('Ads import job schema verified; background worker started');}
    }
  }).catch(err=>logger.error('Ads schema startup failed',{error:err.message}));
  });
}
bootWithMigrations().catch(error => {
  logger.error('Fatal startup migration failure; refusing to listen', { error: error.message });
  process.exit(1);
});

// Make getPool available globally for socket handlers
global.getPool = getPool;
global.sql = sql;

// Async, best-effort presence update (fire-and-forget on connect/disconnect)
function updatePresence(userId, online) {
  return getPool()
    .then(pool => pool.request()
      .input('id', sql.VarChar, userId)
      .query(`UPDATE Users SET IsOnline = ${online ? 1 : 0}, LastSeen = dbo.GetEnvDate() WHERE Id = @id`))
    .catch((e) => logger.debug('Presence update failed', { error: e.message }));
}

// Helper to get conversation ID from message ID
async function conversationIdFromMessage(messageId) {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('msgId', sql.VarChar, messageId)
      .query('SELECT ConversationId FROM Messages WHERE Id = @msgId');
    return result.recordset[0]?.ConversationId || '';
  } catch (err) {
    console.error('Failed to get conversationId from messageId:', err.message);
    return '';
  }
}

