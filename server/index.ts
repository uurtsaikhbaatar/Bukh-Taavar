/**
 * Веб сервер — эхлүүлэх цэг.
 *
 *   npm run web            локал: JSONL лог (data/web-events.jsonl) + файлд хадгалдаг бүртгэл
 *                          (data/web-auth.json), имэйл консол горим, порт 8787
 *   DATABASE_URL=… node server/index.ts   production: Neon Postgres (лог + бүртгэл)
 *
 * Орчны хувьсагч: PORT, DATABASE_URL, EMAIL_PROVIDER/EMAIL_API_KEY/EMAIL_FROM,
 * DEVJEE_FIREBASE_KEY (заавал биш), DEVJEE_DISABLED=1 (devjee холболтгүй),
 * DEVJEE_AUTO_IMPORT=0 (ойрын тэмцээнийг автоматаар оруулахгүй),
 * SECURE_COOKIES=1 (https-ийн ард), STATIC_DIR (анхдагч app/dist).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DevjeeClient } from '../src/devjee.ts';
import { Engine } from '../src/engine.ts';
import { JsonlLog, type EventLog } from '../src/store.ts';
import { Analytics } from './analytics.ts';
import { createRouter, devCors } from './api.ts';
import { MemoryAuthStore, type AuthSnapshot, type AuthStore } from './auth-store.ts';
import { Auth } from './auth.ts';
import { closePool, initSchema, PostgresAuthStore, PostgresLog, WriterFencedError } from './db.ts';
import { DevjeeSync } from './devjee-sync.ts';
import { emailProvider } from './email.ts';
import { SseHub, staticServer } from './http.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const PORT = Number(process.env.PORT ?? 8787);
const STATIC_DIR = process.env.STATIC_DIR ?? path.join(ROOT, 'app', 'dist');

/** Файлд хадгалдаг санах ойн бүртгэл — локал хөгжүүлэлтэд. */
function fileAuthStore(file: string): MemoryAuthStore {
  const store = new MemoryAuthStore();
  if (existsSync(file)) {
    try {
      store.restore(JSON.parse(readFileSync(file, 'utf8')) as AuthSnapshot);
    } catch (err) {
      console.error(`Бүртгэлийн файл уншигдсангүй (${file}):`, err instanceof Error ? err.message : err);
    }
  }
  store.onChange = () => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(store.snapshot(), null, 1), 'utf8');
  };
  return store;
}

async function main(): Promise<void> {
  let log: EventLog & { flush?: () => Promise<void> };
  let authStore: AuthStore;
  let mode: string;
  let pgLog: PostgresLog | undefined;
  if (process.env.DATABASE_URL) {
    await initSchema();
    // Бичих эрхийг авч (өмнөх instance-ийн бичилт зогсоно), дараа нь логийг уншина
    pgLog = await PostgresLog.load(undefined, { owner: `server:${process.env.RENDER_INSTANCE_ID ?? os.hostname()}:${process.pid}` });
    log = pgLog;
    console.log(`[log] бичих эрх #${pgLog.writerEpoch} авлаа`);
    authStore = new PostgresAuthStore();
    mode = 'Postgres';
  } else {
    mkdirSync(path.join(ROOT, 'data'), { recursive: true });
    log = new JsonlLog(path.join(ROOT, 'data', 'web-events.jsonl'));
    authStore = fileAuthStore(path.join(ROOT, 'data', 'web-auth.json'));
    mode = 'локал (JSONL + JSON файл)';
  }

  const engine = new Engine(log);
  const auth = new Auth(authStore);
  const hub = new SseHub();
  const flush = async () => {
    if (log.flush) await log.flush();
  };

  let devjee: DevjeeSync | undefined;
  if (process.env.DEVJEE_DISABLED !== '1') {
    const client = new DevjeeClient({ cacheDir: path.join(ROOT, 'data', 'cache', 'devjee') });
    devjee = new DevjeeSync({
      client,
      engine,
      onSynced: async (r) => {
        await flush();
        hub.broadcast('changed', { type: 'changed', marketIds: r.marketIds, at: new Date().toISOString() });
      },
      // devjee-ийн нүүр хуудсанд гарсан ойрын тэмцээнийг өөрөө оруулна (DEVJEE_AUTO_IMPORT=0 бол үгүй)
      autoImport: process.env.DEVJEE_AUTO_IMPORT !== '0',
      onImported: async () => {
        await flush();
        hub.broadcast('changed', { type: 'changed', at: new Date().toISOString() });
      },
      // Давталт бүрийн төгсгөлд хадгална (дараалал хоосон бол санд хандахгүй). Бичих эрх
      // алдсан бол `onFenced` devjee-г аль хэдийн зогсоосон — алдаа биш.
      persist: async () => {
        try {
          await flush();
        } catch (err) {
          if (err instanceof WriterFencedError) return;
          throw err;
        }
      },
    });
  }

  if (pgLog) {
    // Бичих эрх өөр процесст шилжвэл (шинэ deploy эсвэл admin-cli): зөвхөн уншдаг болж, автомат
    // sync-ийг зогсооно. Шинэ сервер бол Render удахгүй энэ процессыг унтраана — ачаалал шилжих
    // хүртэл уншилтад үйлчилнэ; CLI бол хурдан дахин асаж түүний бичсэнийг уншина.
    pgLog.onFenced = (owner) => {
      devjee?.stop();
      const wait = owner.startsWith('server:') ? 45 : 2;
      console.error(`[log] бичих эрх «${owner}»-д шилжлээ — энэ процесс зөвхөн уншина, ${wait} секундын дараа зогсоно.`);
      setTimeout(() => process.exit(1), wait * 1000).unref();
    };
  }

  let analytics: Analytics | undefined;
  try {
    analytics = Analytics.tryLoad(path.join(ROOT, 'data', 'devjee'));
  } catch (err) {
    console.error('Архивын шинжилгээ ачаалагдсангүй:', err instanceof Error ? err.message : err);
  }
  if (analytics) {
    // Таамгийн шинж (хурдан рейтинг, туршлага, огноо) дутуу бөхчүүдэд архиваас нөхнө — идемпотент
    const filled = analytics.backfillPredictive(engine);
    if (filled) {
      await flush();
      console.log(`[analytics] таамгийн шинж нөхөв: ${filled} бөх`);
    }
  }

  const router = createRouter({
    engine,
    auth,
    flush,
    hub,
    secureCookies: process.env.SECURE_COOKIES === '1',
    info: { storage: process.env.DATABASE_URL ? 'postgres' : 'jsonl', email: emailProvider() },
    // Бичих эрхээ алдсан үеийн flush-ийн алдаа «ноцтой» биш — onFenced зохицуулна
    onFatal: (err) => {
      if (err instanceof WriterFencedError) return;
      console.error('НОЦТОЙ: лог бичиж чадсангүй — процесс зогсоно.', err);
      setTimeout(() => process.exit(1), 100);
    },
    ...(pgLog ? { writer: () => ({ epoch: pgLog.writerEpoch ?? 0, fenced: pgLog.fenced }) } : {}),
    ...(devjee ? { devjee } : {}),
    ...(analytics ? { analytics } : {}),
  });
  const serveStatic = staticServer(STATIC_DIR);
  const isProd = process.env.NODE_ENV === 'production';

  const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
  const server = createServer(async (req, res) => {
    try {
      if (!isProd && devCors(req, res)) return;
      // Бичих эрхгүй болсон процесс өөрчлөх хүсэлтийг авахгүй (санах ойд л үлдэх «хий» өөрчлөлт үүсгэхгүй)
      if (pgLog?.fenced && !READ_METHODS.has(req.method ?? 'GET') && (req.url ?? '').startsWith('/api/')) {
        res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'retry-after': '10' });
        res.end(JSON.stringify({ error: 'Сервер шинэчлэгдэж байна. Хэдэн секундын дараа дахин оролдоно уу.', code: 'READ_ONLY' }));
        return;
      }
      if (await router.handle(req, res)) return;
      if ((req.method ?? 'GET') === 'GET' && (await serveStatic(req, res))) return;
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><meta charset="utf-8"><title>Бөхийн таавар</title><body style="font-family:system-ui;padding:24px"><h2>Бөхийн таавар — сервер ажиллаж байна</h2><p>Апп хараахан бүтээгдээгүй: <code>npm run build:web</code> ажиллуулна уу. API: <a href="/health">/health</a></p>`,
      );
    } catch (err) {
      console.error('Хүсэлт боловсруулахад алдаа:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Серверийн алдаа.', code: 'INTERNAL' }));
      } else res.end();
    }
  });

  const pingTimer = setInterval(() => hub.ping(), 25_000);
  pingTimer.unref();

  server.listen(PORT, () => {
    console.log(`Бөхийн таавар — сервер: http://localhost:${PORT}`);
    console.log(`  хадгалалт: ${mode} · имэйл: ${emailProvider()} · devjee: ${devjee ? 'идэвхтэй' : 'унтраалттай'} · архив: ${analytics ? `${analytics.archive.bouts.length} барилдаан` : 'байхгүй'} · статик: ${STATIC_DIR}${existsSync(STATIC_DIR) ? '' : ' (байхгүй)'}`);
    console.log(`  төлөв: ${engine.state.eventCount} үйл явдал, ${engine.state.users.size} хэрэглэгч, ${engine.state.markets.size} зах зээл`);
  });

  const shutdown = async (signal: string) => {
    console.log(`\n${signal} — зогсож байна…`);
    clearInterval(pingTimer);
    devjee?.stop();
    hub.closeAll();
    server.close();
    try {
      await flush();
      await closePool();
    } catch (err) {
      console.error('Хаахад алдаа:', err);
    }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Сервер эхэлж чадсангүй:', err);
  process.exit(1);
});
