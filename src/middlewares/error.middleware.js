const env = require('../config/env');
const logger = require('../utils/logger');

function notFoundHandler(req, res) {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({
      success: false,
      message: `ไม่พบ API endpoint: ${req.method} ${req.originalUrl}`,
    });
  }
  return res.status(404).sendFile('index.html', { root: 'public' });
}

function errorHandler(err, req, res, _next) {
  const statusCode = err.statusCode || 500;

  if (statusCode >= 500) {
    logger.error(`${req.method} ${req.originalUrl}`, err);
  }

  // Handle MySQL duplicate key cleanly
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({
      success: false,
      message: 'ข้อมูลนี้มีอยู่ในระบบแล้ว (ข้อมูลซ้ำ)',
    });
  }

  const isProdServerErr = env.nodeEnv === 'production' && statusCode >= 500;

  return res.status(statusCode).json({
    success: false,
    message: isProdServerErr ? 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์' : (err.message || 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์'),
    ...(!isProdServerErr && err.details ? { details: err.details } : {}),
  });
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
