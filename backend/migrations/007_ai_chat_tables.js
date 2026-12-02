/**
 * Migration 007: AI chat persistence
 * Adds AIConversations + AIChatMessages for the RetailOps AI chat workspace.
 */
const { sql, getPool } = require('../database/db');

async function up() {
    const pool = await getPool();

    await pool.request().query(`
        IF OBJECT_ID(N'dbo.AIConversations', N'U') IS NULL
        BEGIN
            CREATE TABLE dbo.AIConversations (
                Id VARCHAR(50) PRIMARY KEY,
                UserId VARCHAR(50) NOT NULL,
                Title NVARCHAR(500) NOT NULL DEFAULT N'New Conversation',
                Metadata NVARCHAR(MAX) NULL,
                CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate(),
                UpdatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate()
            );
            CREATE INDEX IX_AIConversations_UserId ON dbo.AIConversations(UserId);
            CREATE INDEX IX_AIConversations_UpdatedAt ON dbo.AIConversations(UpdatedAt);
        END
    `);
    console.log('[Migration 007] ✅ AIConversations table ensured');

    await pool.request().query(`
        IF OBJECT_ID(N'dbo.AIChatMessages', N'U') IS NULL
        BEGIN
            CREATE TABLE dbo.AIChatMessages (
                Id VARCHAR(50) PRIMARY KEY,
                ConversationId VARCHAR(50) NOT NULL,
                Role VARCHAR(20) NOT NULL,
                Content NVARCHAR(MAX) NULL,
                ModelId VARCHAR(100) NULL,
                TokensUsed INT NOT NULL DEFAULT 0,
                Metadata NVARCHAR(MAX) NULL,
                CreatedAt DATETIME2 NOT NULL DEFAULT dbo.GetEnvDate()
            );
            CREATE INDEX IX_AIChatMessages_ConversationId ON dbo.AIChatMessages(ConversationId);
            CREATE INDEX IX_AIChatMessages_CreatedAt ON dbo.AIChatMessages(CreatedAt);
        END
    `);
    console.log('[Migration 007] ✅ AIChatMessages table ensured');

    // Another released migration (031) uses a different constraint name
    // for this exact relationship. Check the actual endpoints and columns,
    // not only our own name, to avoid duplicate ON DELETE CASCADE paths.
    // Older installations may also contain historical orphaned messages.
    // Keep those records, but enforce the relationship for future writes.
    await pool.request().query(`
        IF NOT EXISTS (
            SELECT 1
            FROM sys.foreign_key_columns fkc
            JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
            WHERE fkc.parent_object_id = OBJECT_ID(N'dbo.AIChatMessages', N'U')
              AND fkc.referenced_object_id = OBJECT_ID(N'dbo.AIConversations', N'U')
              AND COL_NAME(fkc.parent_object_id, fkc.parent_column_id) = N'ConversationId'
              AND COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) = N'Id'
        )
        BEGIN
            IF EXISTS (
                SELECT 1 FROM dbo.AIChatMessages m
                LEFT JOIN dbo.AIConversations c ON c.Id = m.ConversationId
                WHERE c.Id IS NULL
            )
            BEGIN
                -- Existing orphaned messages must not be deleted to make
                -- a startup migration pass. WITH NOCHECK validates future
                -- writes but leaves existing rows untrusted for later repair.
                ALTER TABLE dbo.AIChatMessages WITH NOCHECK
                ADD CONSTRAINT FK_AIChatMessages_Conversation
                FOREIGN KEY (ConversationId) REFERENCES dbo.AIConversations(Id) ON DELETE CASCADE;
            END
            ELSE
            BEGIN
                ALTER TABLE dbo.AIChatMessages WITH CHECK
                ADD CONSTRAINT FK_AIChatMessages_Conversation
                FOREIGN KEY (ConversationId) REFERENCES dbo.AIConversations(Id) ON DELETE CASCADE;
            END
        END
    `);
    console.log('[Migration 007] ✅ AIChatMessages FK ensured');
}

module.exports = { up };