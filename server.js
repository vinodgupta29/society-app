const { createApp } = require('./src/app');

(async () => {
  const { app, db, config } = await createApp();

  const server = app.listen(config.port, () => {
    console.log(`\n  ${config.society.name} is running at http://localhost:${config.port}`);
    console.log(`  Database: ${config.tursoUrl ? 'Turso (' + config.tursoUrl + ')' : config.dbPath}\n`);
  });

  function shutdown(signal) {
    console.log(`\n  ${signal} received, closing the society app...`);
    server.close(() => {
      try {
        db.close();
      } catch {
        // The database may already be closed.
      }
      process.exit(0);
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
})().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
