const jwt = require('jsonwebtoken');
const { getConfig } = require('../config/env');

const ROLES = ['viewer', 'developer', 'devops', 'admin'];

function authenticate(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
            success: false,
            error: {
                code: 'UNAUTHORIZED',
                message: 'Authentication token is required.'
            }
        });
    }

    const token = authHeader.slice(7).trim();
    const { jwt: jwtConfig } = getConfig();

    if (!jwtConfig.secret) {
        return res.status(500).json({
            success: false,
            error: {
                code: 'SERVER_MISCONFIGURED',
                message: 'JWT secret is not configured.'
            }
        });
    }

    try {
        const decoded = jwt.verify(token, jwtConfig.secret);
        if (decoded.type !== 'access') {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'INVALID_TOKEN_TYPE',
                    message: 'Invalid access token.'
                }
            });
        }

        req.user = {
            id: decoded.sub,
            email: decoded.email,
            name: decoded.name,
            role: decoded.role
        };
        return next();
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'TOKEN_EXPIRED',
                    message: 'Access token has expired.'
                }
            });
        }

        return res.status(401).json({
            success: false,
            error: {
                code: 'INVALID_TOKEN',
                message: 'Invalid access token.'
            }
        });
    }
}

function requireRole(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                error: {
                    code: 'UNAUTHORIZED',
                    message: 'Authentication required.'
                }
            });
        }

        if (!allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                error: {
                    code: 'FORBIDDEN',
                    message: `Role '${req.user.role}' is not authorized for this operation.`
                }
            });
        }

        return next();
    };
}

module.exports = {
    ROLES,
    authenticate,
    requireRole
};
