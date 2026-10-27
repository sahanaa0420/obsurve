import { Storage, OTLPReceiver } from '@obsurve/core';

export async function serveCommand() {
  console.log('🚀 Starting obsurve OTLP receiver...\n');

  const storage = new Storage('./obsurve.db');
  const receiver = new OTLPReceiver(storage, 4318);

  await receiver.start();

  console.log('✨ Ready to receive OpenTelemetry data');
  console.log('   Configure your application to send OTLP data to:');
  console.log('   http://localhost:4318\n');

  // Keep process alive
  process.on('SIGINT', () => {
    console.log('\n👋 Shutting down...');
    receiver.stop();
    storage.close();
    process.exit(0);
  });
}
