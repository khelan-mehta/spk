// Analytics router is exported from admin.routes.js
// This file re-exports it for the server route registration

const { analyticsRouter } = require('./admin.routes');
module.exports = analyticsRouter;
