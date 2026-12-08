const pool = require('../config/db');
const { redactSecrets } = require('./redact');
const { logger } = require('./logger');

async function recordAuditEvent({
    userId = null,
    action,
    resourceType,
    resourceId = null,
    status = 'success',
    ipAddress = null,
    metadata = {},
    dbPool = pool
}) {
    try {
        await dbPool.query(
            `INSERT INTO audit_logs (user_id, action, resource_type, resource_id, status, ip_address, metadata)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
            [
                userId,
                action,
                resourceType,
                resourceId !== null && resourceId !== undefined ? String(resourceId) : null,
                status,
                ipAddress,
                JSON.stringify(redactSecrets(metadata))
            ]
        );
    } catch (error) {
        logger.error('Failed to persist audit log', {
            action,
            resourceType,
            error: error.message
        });
    }
}

module.exports = {
    recordAuditEvent
};
