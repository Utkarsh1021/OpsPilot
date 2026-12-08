const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');

const pool = require('../config/db');
const { getConfig } = require('../config/env');
const { recordAuditEvent } = require('../utils/audit');

const registerSchema = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(255),
    password: z.string().min(8).max(72)
});

const loginSchema = z.object({
    email: z.string().trim().email().max(255),
    password: z.string().min(1).max(72)
});

const refreshSchema = z.object({
    refreshToken: z.string().min(10).optional()
});

const REFRESH_COOKIE_NAME = 'opspilot_refresh_token';

function readCookie(req, name) {
    const header = req.headers?.cookie;
    if (!header || typeof header !== 'string') return null;
    for (const part of header.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        const key = part.slice(0, idx).trim();
        if (key === name) {
            return decodeURIComponent(part.slice(idx + 1).trim());
        }
    }
    return null;
}

function setRefreshCookie(res, refreshToken) {
    const { jwt: jwtConfig, auth } = getConfig();
    res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: auth.cookieSecure,
        path: '/api/auth',
        maxAge: jwtConfig.refreshExpiresInDays * 24 * 60 * 60 * 1000
    });
}

const updateRoleSchema = z.object({
    role: z.enum(['admin', 'devops', 'developer', 'viewer']),
    isActive: z.boolean().optional()
});

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function signAccessToken(user) {
    const { jwt: jwtConfig } = getConfig();
    if (!jwtConfig.secret) {
        throw new Error('JWT_SECRET is not configured.');
    }
    return jwt.sign(
        {
            sub: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            type: 'access'
        },
        jwtConfig.secret,
        { expiresIn: jwtConfig.accessExpiresIn }
    );
}

async function issueRefreshToken(userId, dbPool = pool) {
    const { jwt: jwtConfig } = getConfig();
    if (!jwtConfig.refreshSecret) {
        throw new Error('JWT_REFRESH_SECRET is not configured.');
    }

    const tokenId = crypto.randomUUID();
    const refreshToken = jwt.sign(
        {
            sub: userId,
            jti: tokenId,
            type: 'refresh'
        },
        jwtConfig.refreshSecret,
        { expiresIn: `${jwtConfig.refreshExpiresInDays}d` }
    );

    const expiresAt = new Date(
        Date.now() + jwtConfig.refreshExpiresInDays * 24 * 60 * 60 * 1000
    );

    await dbPool.query(
        `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [tokenId, userId, hashToken(refreshToken), expiresAt]
    );

    return refreshToken;
}

async function register(req, res, next) {
    try {
        const { name, email, password } = req.validatedBody;
        const normalizedEmail = email.toLowerCase();

        const existing = await pool.query(
            'SELECT id FROM users WHERE email = $1',
            [normalizedEmail]
        );
        if (existing.rows.length > 0) {
            return res.status(409).json({
                success: false,
                error: {
                    code: 'EMAIL_EXISTS',
                    message: 'An account with this email already exists.'
                }
            });
        }

        // Bootstrap: first user in an empty platform database becomes admin
        const countRes = await pool.query('SELECT COUNT(*)::int AS total FROM users');
        const totalUsers = countRes.rows[0].total;
        const { auth } = getConfig();

        if (totalUsers > 0 && !auth.allowSelfRegistration) {
            return res.status(403).json({
                success: false,
                error: {
                    code: 'REGISTRATION_DISABLED',
                    message: 'Public self-registration is disabled. Contact an administrator.'
                }
            });
        }

        const assignedRole = totalUsers === 0 ? 'admin' : 'developer';

        const passwordHash = await bcrypt.hash(password, 12);
        const userId = crypto.randomUUID();

        const inserted = await pool.query(
            `INSERT INTO users (id, name, email, password_hash, role)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, name, email, role, is_active, created_at`,
            [userId, name, normalizedEmail, passwordHash, assignedRole]
        );

        const user = inserted.rows[0];
        const accessToken = signAccessToken(user);
        const refreshToken = await issueRefreshToken(user.id);

        await recordAuditEvent({
            userId: user.id,
            action: 'auth.register',
            resourceType: 'user',
            resourceId: user.id,
            ipAddress: req.ip,
            metadata: { role: user.role }
        });

        setRefreshCookie(res, refreshToken);

        return res.status(201).json({
            success: true,
            user,
            accessToken,
            refreshToken
        });
    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({
                success: false,
                error: {
                    code: 'EMAIL_EXISTS',
                    message: 'An account with this email already exists.'
                }
            });
        }
        return next(error);
    }
}

async function login(req, res, next) {
    try {
        const { email, password } = req.validatedBody;
        const normalizedEmail = email.toLowerCase();

        const result = await pool.query(
            `SELECT id, name, email, password_hash, role, is_active, created_at
             FROM users
             WHERE email = $1`,
            [normalizedEmail]
        );

        if (result.rows.length === 0) {
            await recordAuditEvent({
                action: 'auth.login_failed',
                resourceType: 'user',
                status: 'failure',
                ipAddress: req.ip,
                metadata: { email: normalizedEmail }
            });
            return res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_CREDENTIALS',
                    message: 'Invalid email or password.'
                }
            });
        }

        const user = result.rows[0];
        if (!user.is_active) {
            return res.status(403).json({
                success: false,
                error: {
                    code: 'ACCOUNT_DISABLED',
                    message: 'User account is disabled.'
                }
            });
        }

        const passwordValid = await bcrypt.compare(password, user.password_hash);
        if (!passwordValid) {
            await recordAuditEvent({
                userId: user.id,
                action: 'auth.login_failed',
                resourceType: 'user',
                resourceId: user.id,
                status: 'failure',
                ipAddress: req.ip
            });
            return res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_CREDENTIALS',
                    message: 'Invalid email or password.'
                }
            });
        }

        const accessToken = signAccessToken(user);
        const refreshToken = await issueRefreshToken(user.id);

        await recordAuditEvent({
            userId: user.id,
            action: 'auth.login',
            resourceType: 'user',
            resourceId: user.id,
            ipAddress: req.ip
        });

        setRefreshCookie(res, refreshToken);

        return res.status(200).json({
            success: true,
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role,
                is_active: user.is_active,
                created_at: user.created_at
            },
            accessToken,
            refreshToken
        });
    } catch (error) {
        return next(error);
    }
}

async function refresh(req, res, next) {
    try {
        const refreshToken = req.validatedBody?.refreshToken || readCookie(req, REFRESH_COOKIE_NAME);
        if (!refreshToken || refreshToken.length < 10) {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_REFRESH_TOKEN',
                    message: 'Refresh token is required.'
                }
            });
        }
        const { jwt: jwtConfig } = getConfig();

        let decoded;
        try {
            decoded = jwt.verify(refreshToken, jwtConfig.refreshSecret);
        } catch {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_REFRESH_TOKEN',
                    message: 'Refresh token is invalid or expired.'
                }
            });
        }

        if (decoded.type !== 'refresh') {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_REFRESH_TOKEN',
                    message: 'Invalid token type.'
                }
            });
        }

        const tokenHash = hashToken(refreshToken);
        const stored = await pool.query(
            `SELECT rt.id, rt.user_id, rt.expires_at, rt.revoked_at,
                    u.name, u.email, u.role, u.is_active
             FROM refresh_tokens rt
             JOIN users u ON u.id = rt.user_id
             WHERE rt.token_hash = $1`,
            [tokenHash]
        );

        if (stored.rows.length === 0) {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_REFRESH_TOKEN',
                    message: 'Refresh token not recognized.'
                }
            });
        }

        const record = stored.rows[0];
        if (record.revoked_at || new Date(record.expires_at) <= new Date() || !record.is_active) {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'REVOKED_REFRESH_TOKEN',
                    message: 'Refresh token is revoked or expired.'
                }
            });
        }

        await pool.query(
            'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE id = $1',
            [record.id]
        );

        const user = {
            id: record.user_id,
            name: record.name,
            email: record.email,
            role: record.role
        };

        const nextAccessToken = signAccessToken(user);
        const nextRefreshToken = await issueRefreshToken(user.id);
        setRefreshCookie(res, nextRefreshToken);

        return res.status(200).json({
            success: true,
            accessToken: nextAccessToken,
            refreshToken: nextRefreshToken
        });
    } catch (error) {
        return next(error);
    }
}

async function logout(req, res, next) {
    try {
        const refreshToken = req.body?.refreshToken || readCookie(req, REFRESH_COOKIE_NAME);
        if (typeof refreshToken === 'string' && refreshToken.trim()) {
            await pool.query(
                'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE token_hash = $1',
                [hashToken(refreshToken.trim())]
            );
        }

        res.clearCookie(REFRESH_COOKIE_NAME, { path: '/api/auth' });

        await recordAuditEvent({
            userId: req.user?.id || null,
            action: 'auth.logout',
            resourceType: 'user',
            resourceId: req.user?.id || null,
            ipAddress: req.ip
        });

        return res.status(200).json({
            success: true,
            message: 'Logged out successfully.'
        });
    } catch (error) {
        return next(error);
    }
}

async function me(req, res, next) {
    try {
        const result = await pool.query(
            'SELECT id, name, email, role, is_active, created_at FROM users WHERE id = $1',
            [req.user.id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'User not found.' }
            });
        }
        return res.status(200).json({
            success: true,
            user: result.rows[0]
        });
    } catch (error) {
        return next(error);
    }
}

async function listUsers(req, res, next) {
    try {
        const result = await pool.query(
            'SELECT id, name, email, role, is_active, created_at FROM users ORDER BY created_at ASC'
        );
        return res.status(200).json({
            success: true,
            users: result.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function updateUserRole(req, res, next) {
    try {
        const { id } = req.params;
        const { role, isActive } = req.validatedBody;

        const result = await pool.query(
            `UPDATE users
             SET role = $1,
                 is_active = COALESCE($2, is_active),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $3
             RETURNING id, name, email, role, is_active, created_at, updated_at`,
            [role, isActive ?? null, id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'User not found.' }
            });
        }

        await recordAuditEvent({
            userId: req.user.id,
            action: 'user.role_updated',
            resourceType: 'user',
            resourceId: id,
            ipAddress: req.ip,
            metadata: { role, isActive }
        });

        return res.status(200).json({
            success: true,
            user: result.rows[0]
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    registerSchema,
    loginSchema,
    refreshSchema,
    updateRoleSchema,
    register,
    login,
    refresh,
    logout,
    me,
    listUsers,
    updateUserRole
};
