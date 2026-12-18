import { createApp } from './app';
import { loadConfigFromEnv } from './config';

async function main(): Promise<void> {
  const app = await createApp(loadConfigFromEnv());
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
