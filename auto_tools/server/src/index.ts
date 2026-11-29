import { restoreTemplateSeed } from './services/template-sync.js';
import { createApp } from './app.js';
import { bootstrap } from './bootstrap.js';
import { config } from './config/index.js';
import { getDb } from './db/index.js';
import { logger } from './util/logger.js';
import { publishJobService } from './services/publish-job-service.js';
import { joomVideoService } from './services/joom-video-service.js';
import { orderSyncService } from './orders/sync-service.js';
import { orderExportService } from './orders/export-service.js';
import { orderCloudSyncService } from './orders/cloud-sync-service.js';
import { miaoshouService } from './services/miaoshou-service.js';

function main() {
  const db = getDb(); // 初始化数据库 + 迁移
  const restored = restoreTemplateSeed(db);
  if (restored.length) logger.info('已从仓库恢复模板配置', { settings: restored });
  bootstrap(); // 注册扩展点
  publishJobService.start();
  miaoshouService.start();
  joomVideoService.start();
  orderSyncService.start();
  orderExportService.cleanupExpired();
  void orderCloudSyncService.sync(true).catch(() => logger.warn('云端导出标记尚未同步，请在订单页面检查连接状态。'));
  const app = createApp();
  app.listen(config.port, () => {
    logger.info(`server 已启动`, {
      url: `http://localhost:${config.port}`,
      joomEnv: config.joom.env,
      joomConfigured: config.joom.configured,
    });
  });
}

main();
